/**
 * NODARO_RENDER_FRAMES { requestId, seconds: number[], width?: 320 | 480 | 640,
 * quality?: number } → FREECUT_FRAMES { requestId, ok, revision, frames:
 * [{ seconds, frame, width, height, buffer }], warnings?, error?, message?,
 * durationSeconds? }, the JPEG buffers transferred.
 *
 * What the open timeline tab shows at each time, composited the way export
 * draws it, so a parent's agent can look at its edit. It renders off-screen
 * with its own renderer: the playhead does not move, playback is not touched,
 * and a file that cannot be read (nested compositions included) is left out,
 * named in `warnings`, without marking it broken or opening the missing-media
 * dialog. Text is drawn only once its fonts apply; a family that never does is
 * named in `warnings`. When the timeline changes while the frames are being
 * prepared, they are prepared again from the new timeline (up to 3 times;
 * after that they are drawn, with a warning).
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
import { createLogger } from '@/shared/logging/logger'
import { useProjectStore } from '../deps/projects-contract'
import { downscaleCanvas, importCompositionRenderer } from '../deps/renderer-contract'
import { enqueueRequest } from './edit-ops-bridge'
import { prepareScene, readScene } from './frame-render-scene'
import { getTimelineRevision } from './timeline-revision'

const log = createLogger('embedded-frames')

/**
 * The most frames one request may ask for. Measured at 1080p: a renderer's
 * first frame takes 96-318 ms and a warm one draws 12 in about 362 ms. Each
 * request makes its own renderer, which opens every file before the first
 * frame, so a large timeline takes longer.
 */
const FRAMES_MAX = 12
const FRAME_WIDTHS: readonly number[] = [320, 480, 640]
const DEFAULT_WIDTH = 640
const DEFAULT_QUALITY = 0.8
/** A render not done by then is given up, so the request queue moves on. */
const RENDER_TIMEOUT_MS = 35_000
/** How many times frames are prepared again when the timeline changes meanwhile. */
const ATTEMPTS = 3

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

interface RenderRun {
  /** Set when the deadline passed: stop, and free the renderer. */
  cancelled: boolean
  /** Frees the renderer, once it exists; safe to call twice. */
  dispose: (() => void) | null
  /** The revision of the timeline being drawn. */
  revision: number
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

/**
 * Each distinct frame drawn once, in timeline order, as JPEG bytes; or null
 * when `stillCurrent` says, once the renderer has read the timeline, that it
 * changed since the composition was read.
 */
async function drawFrames(
  composition: CompositionInputProps,
  frames: readonly number[],
  size: FrameSize,
  run: RenderRun,
  stillCurrent: () => boolean,
): Promise<Map<number, ArrayBuffer> | null> {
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
    // The renderer reads nested compositions from the editor up to here.
    await renderer.preload()
    if (!stillCurrent()) return null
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

const CHANGED_WHILE_DRAWN =
  'The timeline kept changing while these frames were prepared: they may show edits newer than their revision'

/** The frames, read from the timeline as it is when the request's turn comes. */
async function renderFrames(request: FrameRequest, run: RenderRun): Promise<FramesAnswer> {
  if (!useProjectStore.getState().currentProject) {
    return failure('render_failed', 'No project is open')
  }
  try {
    for (let attempt = 1; ; attempt += 1) {
      const scene = readScene()
      run.revision = scene.revision
      const frames = request.seconds.map((s) => Math.floor(s * scene.fps + 1e-6))
      if (frames.some((frame) => frame >= scene.durationFrames)) {
        return {
          ...failure('out_of_range', 'A time is past the end of the timeline', scene.revision),
          durationSeconds: scene.durationFrames / scene.fps,
        }
      }
      const warnings = await prepareScene(scene)

      const width = request.width
      const height = Math.round((width * scene.height) / scene.width)
      const size = {
        canvasWidth: scene.width,
        canvasHeight: scene.height,
        width,
        height,
        quality: request.quality,
      }
      let changed = false
      const encoded = await drawFrames(scene.composition, frames, size, run, () => {
        changed = getTimelineRevision() !== scene.revision
        return !changed || attempt === ATTEMPTS
      })
      if (!encoded) continue
      if (changed) warnings.push(CHANGED_WHILE_DRAWN)

      // In the order asked; a time asked twice gets its own copy, as each buffer is transferred.
      const handedOut = new Set<number>()
      const rendered = request.seconds.map((seconds, index): RenderedFrame => {
        const frame = frames[index]!
        const buffer = encoded.get(frame)!
        const first = !handedOut.has(frame)
        handedOut.add(frame)
        return { seconds, frame, width, height, buffer: first ? buffer : buffer.slice(0) }
      })
      const extra = warnings.length > 0 ? { warnings } : {}
      return { ok: true, revision: scene.revision, frames: rendered, ...extra }
    }
  } catch (error) {
    log.warn('Could not render frames for the parent:', error)
    const message = error instanceof Error ? error.message : String(error)
    return failure('render_failed', message, run.revision)
  }
}

/** `renderFrames`, given up (renderer freed) when it is not done within RENDER_TIMEOUT_MS. */
async function renderWithinDeadline(request: FrameRequest): Promise<FramesAnswer> {
  const run: RenderRun = { cancelled: false, dispose: null, revision: getTimelineRevision() }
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
    return failure('render_failed', `No frames within ${RENDER_TIMEOUT_MS / 1000} s`, run.revision)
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
