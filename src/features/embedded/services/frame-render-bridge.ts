/**
 * NODARO_RENDER_FRAMES { requestId, seconds: number[], width?: 320 | 480 | 640,
 * quality?: number } → FREECUT_FRAMES { requestId, ok, revision, frames:
 * [{ seconds, frame, width, height, buffer }], warnings?, error?, message?,
 * durationSeconds? }, the JPEG buffers transferred.
 *
 * What the open timeline tab shows at each time, composited the way export
 * draws it, so a parent's agent can look at its edit. It renders off-screen
 * with its own renderer: the playhead does not move, playback is not touched,
 * and a file that cannot be read is left out (named in `warnings`) without
 * marking it broken or opening the missing-media dialog. Text is drawn only
 * once its fonts apply; a family that never does is named in `warnings`.
 *
 * - `seconds`: 1 to FRAMES_MAX times, each at least 0; a time maps to frame
 *   floor(seconds × fps). One past the timeline's end answers `out_of_range`
 *   with `durationSeconds`, and nothing is drawn.
 * - `width`: 320, 480 or 640 (default 640); the height follows the canvas.
 * - `quality`: JPEG quality above 0 and at most 1 (default 0.8).
 * - `revision`: the timeline revision the frames show.
 * - `error`: 'invalid_request' (a field above out of bounds), 'out_of_range',
 *   or 'render_failed' (no project open, a render error, or no answer within
 *   35 s), with a `message`.
 *
 * It waits its turn behind the parent's edit requests, so it draws what they left.
 */
import type { CompositionInputProps } from '@/types/export'
import type { TimelineTrack } from '@/types/timeline'
import { createLogger } from '@/shared/logging/logger'
import { loadFontsForRender } from '@/shared/typography/font-gate'
import { convertTimelineToComposition } from '../deps/export-contract'
import { resolveMediaUrls } from '../deps/media-library-contract'
import { useProjectStore } from '../deps/projects-contract'
import {
  collectVisibleTextFontFamilies,
  downscaleCanvas,
  importCompositionRenderer,
} from '../deps/renderer-contract'
import { getActiveExportSequenceId, getExportableSequence } from '../deps/timeline-contract'
import { enqueueRequest } from './edit-ops-bridge'
import { getTimelineRevision } from './timeline-revision'

const log = createLogger('embedded-frames')

/** The most frames one request may ask for: a warm renderer draws 12 at 1080p in well under a second. */
const FRAMES_MAX = 12
const FRAME_WIDTHS: readonly number[] = [320, 480, 640]
const DEFAULT_WIDTH = 640
const DEFAULT_QUALITY = 0.8
/** A render not done by then is given up, so the request queue moves on. */
const RENDER_TIMEOUT_MS = 35_000

interface FrameRequest {
  seconds: number[]
  width: number
  quality: number
}

interface RenderedFrame {
  seconds: number
  frame: number
  width: number
  height: number
  buffer: ArrayBuffer
}

type FramesAnswer =
  | { ok: true; revision: number; frames: RenderedFrame[]; warnings?: string[] }
  | {
      ok: false
      revision: number
      frames: []
      error: 'invalid_request' | 'out_of_range' | 'render_failed'
      message?: string
      durationSeconds?: number
    }

type Failure = Extract<FramesAnswer, { ok: false }>

function failure(
  error: Failure['error'],
  message: string,
  revision = getTimelineRevision(),
): Failure {
  return { ok: false, revision, frames: [], error, message }
}

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

/** The times asked for, or why they are refused. */
function readSeconds(seconds: unknown): number[] | string {
  if (!Array.isArray(seconds) || seconds.length === 0 || seconds.length > FRAMES_MAX) {
    return `seconds must list 1 to ${FRAMES_MAX} times`
  }
  return seconds.every(isTime) ? seconds : 'each time must be a number of seconds of at least 0'
}

/** The request, or why it is refused. */
function readRequest(payload: Record<string, unknown>): FrameRequest | string {
  const { width = DEFAULT_WIDTH, quality = DEFAULT_QUALITY } = payload
  const seconds = readSeconds(payload.seconds)
  if (typeof seconds === 'string') return seconds
  if (typeof width !== 'number' || !FRAME_WIDTHS.includes(width)) {
    return `width must be one of ${FRAME_WIDTHS.join(', ')}`
  }
  if (typeof quality !== 'number' || !(quality > 0 && quality <= 1)) {
    return 'quality must be above 0 and at most 1'
  }
  return { seconds, width, quality }
}

// The clip types that draw a file; a missing one is drawn without it.
const PICTURE_TYPES = new Set(['video', 'image', 'lottie'])

/** The media ids whose files did not resolve: those clips are drawn without them. */
function missingMedia(tracks: readonly TimelineTrack[]): string[] {
  const missing = new Set<string>()
  for (const track of tracks) {
    for (const item of track.items) {
      const { src } = item as { src?: string }
      if (item.mediaId && PICTURE_TYPES.has(item.type) && !src) missing.add(item.mediaId)
    }
  }
  return [...missing]
}

interface RenderRun {
  /** Set when the deadline passed: stop, and free the renderer. */
  cancelled: boolean
  /** Frees the renderer, once it exists; safe to call twice. */
  dispose: (() => void) | null
}

const GIVEN_UP = 'Given up at the deadline'

interface FrameSize {
  /** The canvas the timeline is drawn on. */
  canvasWidth: number
  canvasHeight: number
  /** The JPEG it is scaled down to. */
  width: number
  height: number
  quality: number
}

/** Each distinct frame drawn once, in timeline order, as JPEG bytes. */
async function drawFrames(
  composition: CompositionInputProps,
  frames: readonly number[],
  size: FrameSize,
  run: RenderRun,
): Promise<Map<number, ArrayBuffer>> {
  const { createCompositionRenderer } = await importCompositionRenderer()
  const canvas = new OffscreenCanvas(size.canvasWidth, size.canvasHeight)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Failed to get 2d context')
  // As export draws: scaled media stays sharp.
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  const renderer = await createCompositionRenderer(composition, canvas, ctx, {
    reportBrokenMedia: false,
  })
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    renderer.dispose()
  }
  run.dispose = dispose

  const encoded = new Map<number, ArrayBuffer>()
  try {
    if (run.cancelled) throw new Error(GIVEN_UP)
    await renderer.preload()
    for (const frame of [...new Set(frames)].sort((a, b) => a - b)) {
      if (run.cancelled) throw new Error(GIVEN_UP)
      await renderer.renderFrame(frame)
      const { canvasWidth, canvasHeight, width, height } = size
      const scaled = downscaleCanvas(canvas, canvasWidth, canvasHeight, width, height)
      const blob = await scaled.convertToBlob({ type: 'image/jpeg', quality: size.quality })
      encoded.set(frame, await blob.arrayBuffer())
    }
  } finally {
    dispose()
  }
  return encoded
}

/** The frames, read from the timeline as it is when the request's turn comes. */
async function renderFrames(request: FrameRequest, run: RenderRun): Promise<FramesAnswer> {
  if (!useProjectStore.getState().currentProject) {
    return failure('render_failed', 'No project is open')
  }
  // Read together, before any await: the frames show this revision.
  const sequence = getExportableSequence(getActiveExportSequenceId())
  const revision = getTimelineRevision()
  const { fps } = sequence
  const frames = request.seconds.map((s) => Math.floor(s * fps + 1e-6))
  if (frames.some((frame) => frame >= sequence.durationFrames)) {
    return {
      ...failure('out_of_range', 'A time is past the end of the timeline', revision),
      durationSeconds: sequence.durationFrames / fps,
    }
  }
  // The whole timeline (no in/out range), at the open tab's canvas size.
  const composition = convertTimelineToComposition(
    structuredClone(sequence.tracks),
    structuredClone(sequence.items),
    structuredClone(sequence.transitions),
    fps,
    sequence.width,
    sequence.height,
    null,
    null,
    structuredClone(sequence.keyframes),
    sequence.backgroundColor,
    sequence.busAudioEq,
    sequence.masterBusDb,
  )

  try {
    const warnings: string[] = []
    composition.tracks = await resolveMediaUrls(composition.tracks, {
      useProxy: false,
      reportBroken: false,
    })
    const missing = missingMedia(composition.tracks)
    if (missing.length > 0) {
      warnings.push(`Media not found, drawn without it: ${missing.join(', ')}`)
    }
    const unapplied = await loadFontsForRender(collectVisibleTextFontFamilies(composition.tracks))
    if (unapplied.length > 0) {
      warnings.push(`Fonts not applied, drawn with a fallback: ${unapplied.join(', ')}`)
    }

    const width = request.width
    const height = Math.round((width * sequence.height) / sequence.width)
    const encoded = await drawFrames(
      composition,
      frames,
      {
        canvasWidth: sequence.width,
        canvasHeight: sequence.height,
        width,
        height,
        quality: request.quality,
      },
      run,
    )

    // In the order asked; a time asked twice gets its own copy, as each buffer is transferred.
    const handedOut = new Set<number>()
    const rendered = request.seconds.map((seconds, index): RenderedFrame => {
      const frame = frames[index]!
      const buffer = encoded.get(frame)!
      const first = !handedOut.has(frame)
      handedOut.add(frame)
      return { seconds, frame, width, height, buffer: first ? buffer : buffer.slice(0) }
    })
    return { ok: true, revision, frames: rendered, ...(warnings.length > 0 ? { warnings } : {}) }
  } catch (error) {
    log.warn('Could not render frames for the parent:', error)
    return failure(
      'render_failed',
      error instanceof Error ? error.message : String(error),
      revision,
    )
  }
}

/** `renderFrames`, given up (renderer freed) when it is not done within RENDER_TIMEOUT_MS. */
async function renderWithinDeadline(request: FrameRequest): Promise<FramesAnswer> {
  const run: RenderRun = { cancelled: false, dispose: null }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), RENDER_TIMEOUT_MS)
  })
  try {
    const answer = await Promise.race([renderFrames(request, run), deadline])
    if (answer) return answer
    run.cancelled = true
    try {
      run.dispose?.()
    } catch (error) {
      log.warn('Could not free the frame renderer:', error)
    }
    return failure('render_failed', `No frames within ${RENDER_TIMEOUT_MS / 1000} s`)
  } finally {
    clearTimeout(timer)
  }
}

export function handleRenderFrames(event: MessageEvent): Promise<void> {
  const payload = (event.data?.payload ?? {}) as Record<string, unknown>
  const { requestId } = payload
  if (typeof requestId !== 'string') return Promise.resolve()
  const answer = (result: FramesAnswer) =>
    window.parent.postMessage(
      { type: 'FREECUT_FRAMES', payload: { requestId, ...result } },
      { targetOrigin: event.origin, transfer: result.frames.map((frame) => frame.buffer) },
    )

  const request = readRequest(payload)
  if (typeof request === 'string') {
    answer(failure('invalid_request', request))
    return Promise.resolve()
  }
  return enqueueRequest(async () => answer(await renderWithinDeadline(request)))
}
