/**
 * What frames for a parent page are drawn from: the open timeline tab as one
 * composition, read in one tick with the revision it is at, and what it needs
 * before it is drawn (its files, read without marking any broken, and its
 * fonts), nested compositions included.
 */
import type { CompositionInputProps } from '@/types/export'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import { loadFontsForRender } from '@/shared/typography/font-gate'
import { convertTimelineToComposition } from '../deps/export-contract'
import { resolveMediaUrl, resolveMediaUrls } from '../deps/media-library-contract'
import { collectVisibleTextFontFamilies } from '../deps/renderer-contract'
import {
  getActiveExportSequenceId,
  getExportableSequence,
  useCompositionsStore,
} from '../deps/timeline-contract'
import { getTimelineRevision } from './timeline-revision'

export interface FrameScene {
  composition: CompositionInputProps
  /** The timeline revision the scene was read at. */
  revision: number
  fps: number
  durationFrames: number
  /** The canvas the timeline is drawn on. */
  width: number
  height: number
}

/** The open tab's whole timeline (no in/out range), read with its revision in one tick. */
export function readScene(): FrameScene {
  const sequence = getExportableSequence(getActiveExportSequenceId())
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
    composition,
    revision,
    fps: sequence.fps,
    durationFrames: sequence.durationFrames,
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

/**
 * Reads the scene's files (without marking any broken) and waits for its
 * fonts to apply. Answers a warning for what will be drawn without them.
 */
export async function prepareScene(scene: FrameScene): Promise<string[]> {
  const { composition } = scene
  composition.tracks = await resolveMediaUrls(composition.tracks, {
    useProxy: false,
    reportBroken: false,
  })
  const nested = nestedItems(composition.tracks)
  const missing = new Set<string>()
  for (const track of composition.tracks) {
    for (const item of track.items) {
      const id = pictureMediaId(item)
      if (id && !(item as { src?: string }).src) missing.add(id)
    }
  }
  for (const id of await missingNestedMedia(nested)) missing.add(id)

  // The nested clips ride along as one more track: only their text is read.
  const nestedTrack = { items: nested } as unknown as TimelineTrack
  const unapplied = await loadFontsForRender(
    collectVisibleTextFontFamilies([...composition.tracks, nestedTrack]),
  )

  const warnings: string[] = []
  if (missing.size > 0)
    warnings.push(`Media not found, drawn without it: ${[...missing].join(', ')}`)
  if (unapplied.length > 0) {
    warnings.push(`Fonts not applied, drawn with a fallback: ${unapplied.join(', ')}`)
  }
  return warnings
}
