/**
 * NODARO_RENDER_FRAMES { requestId, seconds: number[], width?: 320 | 480 | 640,
 * quality?: number } → FREECUT_FRAMES { requestId, ok, revision, sequenceId,
 * frames: [{ seconds, frame, width, height, buffer }], warnings?, error?,
 * message?, durationSeconds? }, the JPEG buffers transferred.
 *
 * What the open timeline shows at each time, so a parent's agent can look at
 * its edit: its items drawn as export draws them, each video frame decoded at
 * the time asked (never taken from the preview's cache of decoded frames, which
 * is left untouched). The timeline is the one
 * NODARO_GET_TIMELINE reads, named by the same `sequenceId` (null for Main,
 * else the open sequence's or the drilled-into composition's id). It renders
 * off-screen with its own renderer: the playhead does not move, playback is
 * not touched, and a file that cannot be read (nested compositions included)
 * is left out, named in `warnings`, without marking it broken or opening the
 * missing-media dialog. Text is drawn only once its fonts apply; a family that
 * never does is named in `warnings`. When the timeline changes before the
 * renderer has read it, the frames are prepared again from the new timeline
 * (up to 3 times; after that they are drawn, with a warning).
 *
 * - `seconds`: 1 to FRAMES_MAX times, each at least 0; a time maps to frame
 *   floor(seconds × fps). One at or past the timeline's end answers
 *   `out_of_range` with `durationSeconds`, and nothing is drawn. The end is
 *   where its items end; a layer composition's is the length it was given,
 *   which a NODARO_GET_TIMELINE request with `withOperations` is answered too.
 * - `width`: 320, 480 or 640 (default 640); the height follows the canvas.
 * - `quality`: JPEG quality above 0 and at most 1 (default 0.8).
 * - `revision`: the timeline revision the frames show.
 * - `error`: 'invalid_request' (a field above out of bounds), 'out_of_range',
 *   'tab_hidden' (the tab is hidden and the request's own render made no
 *   progress for 10 s, not counting its wait for another render: the browser
 *   holds it back until the tab is shown), or 'render_failed' (no project
 *   open, a render error, or no answer within 35 s), with a `message`.
 *
 * The timeline is read in turn with the parent's other requests, so it is what
 * their edits left; the drawing then runs apart from them, one render at a
 * time, so an edit, a timeline read or a save never waits for frames. A render
 * given up holds the next one until it has stopped, 5 s at most.
 */
import { createLogger } from '@/shared/logging/logger'
import { useProjectStore } from '../deps/projects-contract'
import { useCompositionNavigationStore } from '../deps/timeline-contract'
import { enqueueRequest } from './edit-ops-bridge'
import { drawFrames, stopIfCancelled, type RenderRun } from './frame-render-draw'
import { prepareScene, readScene, type FrameScene } from './frame-render-scene'
import { getTimelineRevision } from './timeline-revision'

const log = createLogger('embedded-frames')

/**
 * The most frames one request may ask for. Measured at 1080p: a renderer's
 * first frame takes 96-318 ms and a warm one draws 12 in about 362 ms.
 */
const FRAMES_MAX = 12
const FRAME_WIDTHS: readonly number[] = [320, 480, 640]
const DEFAULT_WIDTH = 640
const DEFAULT_QUALITY = 0.8
/** A render not done by then is given up, so the request queue moves on. */
const RENDER_TIMEOUT_MS = 35_000
/** How many times frames are prepared again when the timeline changes meanwhile. */
const ATTEMPTS = 3
/** A hidden tab's render with no progress for this long is given up as held back. */
const HIDDEN_STALL_MS = 10_000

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

/** The timeline an answer is about. */
interface Drawn {
  revision: number
  sequenceId: string | null
}

type FramesAnswer = Drawn &
  (
    | { ok: true; frames: RenderedFrame[]; warnings?: string[] }
    | {
        ok: false
        frames: []
        error: 'invalid_request' | 'out_of_range' | 'tab_hidden' | 'render_failed'
        message: string
        durationSeconds?: number
      }
  )

type Failure = Extract<FramesAnswer, { ok: false }>

/** The open timeline as it is now, for an answer given before it was read. */
const openTimeline = (): Drawn => ({
  revision: getTimelineRevision(),
  sequenceId: useCompositionNavigationStore.getState().activeCompositionId,
})

function failure(error: Failure['error'], message: string, drawn: Drawn = openTimeline()): Failure {
  return { ok: false, ...drawn, frames: [], error, message }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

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

const CHANGED_WHILE_DRAWN =
  'The timeline kept changing while these frames were prepared: they may show edits newer than their revision'

/** The timeline, read in turn with the parent's requests; null when no project is open. */
function readInTurn(): Promise<FrameScene | null> {
  return new Promise((resolve, reject) => {
    void enqueueRequest(() => {
      try {
        resolve(useProjectStore.getState().currentProject ? readScene() : null)
      } catch (error) {
        reject(error)
      }
    })
  })
}

const NO_PROJECT = 'No project is open'

/** The frames of `first`, read again (in turn) while the timeline changes before the renderer read it. */
async function renderFrames(
  request: FrameRequest,
  first: FrameScene,
  run: RenderRun,
): Promise<FramesAnswer> {
  let scene = first
  for (let attempt = 1; ; attempt += 1) {
    stopIfCancelled(run)
    const drawn = { revision: scene.revision, sequenceId: scene.sequenceId }
    Object.assign(run, drawn)
    const frames = request.seconds.map((s) => Math.floor(s * scene.fps + 1e-6))
    if (frames.some((frame) => frame >= scene.durationFrames)) {
      return {
        ...failure('out_of_range', 'A time is past the end of the timeline', drawn),
        durationSeconds: scene.durationFrames / scene.fps,
      }
    }
    const warnings = await prepareScene(scene, run.controller.signal)
    run.progressAt = Date.now()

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
      changed = getTimelineRevision() !== drawn.revision
      return !changed || attempt === ATTEMPTS
    })
    if (!encoded) {
      const next = await readInTurn()
      if (!next) return failure('render_failed', NO_PROJECT)
      scene = next
      continue
    }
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
    return { ok: true, ...drawn, frames: rendered, ...(warnings.length > 0 ? { warnings } : {}) }
  }
}

/** How long the next render waits, at most, for one given up to stop. */
const STOP_WAIT_MS = 5_000

// Renders run one at a time, apart from the request queue. A render given up
// keeps this until it has really stopped, or for STOP_WAIT_MS after it was
// given up, whichever comes first: a step that does not hear the abort cannot
// hold every later render back.
let renderLock: Promise<unknown> = Promise.resolve()

function oneRenderAtATime<T>(work: () => Promise<T>, stopWaitOver: Promise<void>): Promise<T> {
  const turn = renderLock
  const result = turn.then(work)
  renderLock = turn.then(() => Promise.race([result.catch(() => undefined), stopWaitOver]))
  return result
}

const GIVEN_UP_MESSAGE = 'The render was given up'

/** The timeline a render draws, as its answer names it. */
const drawnBy = (run: RenderRun): Drawn => ({ revision: run.revision, sequenceId: run.sequenceId })

const HIDDEN =
  'The editor tab is hidden and the browser is holding this render back: show the tab, then ask again'

/**
 * Gives up (through `giveUp`) on a render that made no progress for
 * HIDDEN_STALL_MS while the tab is hidden; answers how to stop watching.
 */
function watchHiddenStall(run: RenderRun, giveUp: () => void): () => void {
  if (typeof document === 'undefined') return () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    timer = undefined
    if (document.visibilityState !== 'hidden') return
    const idle = Date.now() - run.progressAt
    if (idle >= HIDDEN_STALL_MS) giveUp()
    else timer = setTimeout(check, HIDDEN_STALL_MS - idle)
  }
  const onVisibility = () => {
    if (document.visibilityState === 'hidden' && timer === undefined) {
      timer = setTimeout(check, HIDDEN_STALL_MS)
    }
  }
  document.addEventListener('visibilitychange', onVisibility)
  onVisibility()
  return () => {
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', onVisibility)
  }
}

/** Stops a render: at its next step, its file opening, and its renderer. */
function stop(run: RenderRun): void {
  run.cancelled = true
  run.controller.abort()
  try {
    run.dispose?.()
  } catch (error) {
    log.warn('Could not free the frame renderer:', error)
  }
}

/**
 * The frames of `first`, one render at a time; given up (the render stopped)
 * when not done within RENDER_TIMEOUT_MS of the request, or when its own
 * render stalls in a hidden tab.
 */
async function renderWithinDeadline(
  request: FrameRequest,
  first: FrameScene,
): Promise<FramesAnswer> {
  const run: RenderRun = {
    cancelled: false,
    controller: new AbortController(),
    dispose: null,
    revision: first.revision,
    sequenceId: first.sequenceId,
    progressAt: Date.now(),
  }
  let answerGivenUp!: (answer: FramesAnswer) => void
  const givenUp = new Promise<FramesAnswer>((resolve) => (answerGivenUp = resolve))
  let endStopWait!: () => void
  const stopWaitOver = new Promise<void>((resolve) => (endStopWait = resolve))
  let stopWaitTimer: ReturnType<typeof setTimeout> | undefined
  const giveUp = (answer: FramesAnswer) => {
    answerGivenUp(answer)
    stopWaitTimer ??= setTimeout(endStopWait, STOP_WAIT_MS)
  }
  const timer = setTimeout(
    () =>
      giveUp(
        failure('render_failed', `No frames within ${RENDER_TIMEOUT_MS / 1000} s`, drawnBy(run)),
      ),
    RENDER_TIMEOUT_MS,
  )
  let unwatch = () => {}
  const work = oneRenderAtATime(() => {
    // The hidden-tab clock starts with this request's own render, not its turn.
    if (!run.cancelled) {
      run.progressAt = Date.now()
      unwatch = watchHiddenStall(run, () => giveUp(failure('tab_hidden', HIDDEN, drawnBy(run))))
    }
    return renderFrames(request, first, run)
  }, stopWaitOver).catch((error: unknown): FramesAnswer => {
    if (run.cancelled) return failure('render_failed', GIVEN_UP_MESSAGE, drawnBy(run))
    log.warn('Could not render frames for the parent:', error)
    return failure('render_failed', messageOf(error), drawnBy(run))
  })
  try {
    return await Promise.race([work, givenUp])
  } finally {
    clearTimeout(timer)
    unwatch()
    stop(run)
  }
}

/** The scene read in turn, then the frames; every path answers. */
async function framesFor(request: FrameRequest): Promise<FramesAnswer> {
  let first: FrameScene | null
  try {
    first = await readInTurn()
  } catch (error) {
    log.warn('Could not read the timeline for frames:', error)
    return failure('render_failed', messageOf(error))
  }
  if (!first) return failure('render_failed', NO_PROJECT)
  return renderWithinDeadline(request, first)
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
  // Read now, in turn with the parent's requests; drawn apart from them.
  return framesFor(request).then(answer)
}
