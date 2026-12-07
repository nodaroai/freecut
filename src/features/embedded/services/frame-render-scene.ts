/**
 * What frames for a parent page are drawn from: the timeline the person has
 * open, the one NODARO_GET_TIMELINE reads (the drilled-into composition when
 * they are inside a compound clip), as one composition read in one tick with
 * the revision it is at; and what it needs before it is drawn (its files, read
 * without marking any broken, and its fonts), nested compositions included.
 */
import type { CompositionInputProps } from '@/types/export'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import { loadFontsForRender } from '@/shared/typography/font-gate'
import { convertTimelineToComposition } from '../deps/export-contract'
import { resolveMediaUrl, resolveMediaUrls } from '../deps/media-library-contract'
import { collectVisibleTextFontFamilies } from '../deps/renderer-contract'
import {
  getExportableSequence,
  useCompositionNavigationStore,
  useCompositionsStore,
} from '../deps/timeline-contract'
import { timelineLength } from './timeline-length'
import { getTimelineRevision } from './timeline-revision'

export interface FrameScene {
  /** The timeline drawn: null for Main, else the open sequence's or composition's id. */
  sequenceId: string | null
  composition: CompositionInputProps
  /** The timeline revision the scene was read at. */
  revision: number
  fps: number
  durationFrames: number
  /** The canvas the timeline is drawn on. */
  width: number
  height: number
}

type Sequence = ReturnType<typeof getExportableSequence>

/**
 * How long the timeline is: where its live items end (a stored copy's length
 * is only rewritten on navigation), unless it is a layer composition.
 */
function lengthOf(sequence: Sequence): number {
  const itemsEnd = sequence.items.reduce(
    (end, item) => Math.max(end, item.from + item.durationInFrames),
    0,
  )
  return timelineLength(sequence.id, itemsEnd)
}

/** The open timeline, whole (no in/out range), read with its revision in one tick. */
export function readScene(): FrameScene {
  const sequence = getExportableSequence(
    useCompositionNavigationStore.getState().activeCompositionId,
  )
  const revision = getTimelineRevision()
  const composition = convertTimelineToComposition(
    structuredClone(sequence.tracks),
    structuredClone(sequence.items),
    structuredClone(sequence.transitions),
    sequence.fps,
    sequence.width,
    sequence.height,
    null,
    null,
    structuredClone(sequence.keyframes),
    sequence.backgroundColor,
    sequence.busAudioEq,
    sequence.masterBusDb,
  )
  return {
    sequenceId: sequence.id,
    composition,
    revision,
    fps: sequence.fps,
    durationFrames: lengthOf(sequence),
    width: sequence.width,
    height: sequence.height,
  }
}

// The clip types that draw a file; a missing one is drawn without it.
const PICTURE_TYPES = new Set(['video', 'image', 'lottie'])
const pictureMediaId = (item: TimelineItem): string | null =>
  item.mediaId && PICTURE_TYPES.has(item.type) ? item.mediaId : null

/** The clips of every composition the tracks reach, however deep. */
function nestedItems(tracks: readonly TimelineTrack[]): TimelineItem[] {
  const { compositionById } = useCompositionsStore.getState()
  const seen = new Set<string>()
  const items: TimelineItem[] = []
  const visit = (from: readonly TimelineItem[]) => {
    for (const item of from) {
      if (item.type !== 'composition' || seen.has(item.compositionId)) continue
      seen.add(item.compositionId)
      const nested = compositionById[item.compositionId]
      if (!nested) continue
      items.push(...nested.items)
      visit(nested.items)
    }
  }
  visit(tracks.flatMap((track) => track.items))
  return items
}

/** The nested files that cannot be read, read now so the renderer finds the rest cached. */
async function missingNestedMedia(items: readonly TimelineItem[]): Promise<string[]> {
  const ids = [...new Set(items.map(pictureMediaId).filter((id): id is string => id !== null))]
  const urls = await Promise.all(ids.map((id) => resolveMediaUrl(id, { reportBroken: false })))
  return ids.filter((_, index) => !urls[index])
}

/** `work`, or a rejection as soon as `signal` aborts (the work goes on, unheard). */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/**
 * Reads the scene's files (without marking any broken) and waits for its
 * fonts to apply. Answers a warning for what will be drawn without them.
 * Stops waiting as soon as `signal` aborts.
 */
export async function prepareScene(scene: FrameScene, signal: AbortSignal): Promise<string[]> {
  const { composition } = scene
  composition.tracks = await unlessAborted(
    resolveMediaUrls(composition.tracks, { useProxy: false, reportBroken: false }),
    signal,
  )
  const nested = nestedItems(composition.tracks)
  const missing = new Set<string>()
  for (const track of composition.tracks) {
    for (const item of track.items) {
      const id = pictureMediaId(item)
      if (id && !(item as { src?: string }).src) missing.add(id)
    }
  }
  for (const id of await unlessAborted(missingNestedMedia(nested), signal)) missing.add(id)

  // The nested clips ride along as one more track: only their text is read.
  const nestedTrack = { items: nested } as unknown as TimelineTrack
  const unapplied = await unlessAborted(
    loadFontsForRender(collectVisibleTextFontFamilies([...composition.tracks, nestedTrack])),
    signal,
  )

  const warnings: string[] = []
  if (missing.size > 0)
    warnings.push(`Media not found, drawn without it: ${[...missing].join(', ')}`)
  if (unapplied.length > 0) {
    warnings.push(`Fonts not applied, drawn with a fallback: ${unapplied.join(', ')}`)
  }
  return warnings
}
