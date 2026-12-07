import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'

// The renderer is a recorder: it notes each frame drawn, and a "JPEG" says
// what was encoded, at what size and quality. The timeline is the editor's
// own stores: Main, a sequence tab, or a composition drilled into.
const render = vi.hoisted(() => {
  const renderer = {
    preload: vi.fn(async (_options?: { signal?: AbortSignal }) => {}),
    renderFrame: vi.fn(async (_frame: number) => {}),
    dispose: vi.fn(),
  }
  return {
    renderer,
    canvases: [] as Array<{ width: number; height: number }>,
    create: vi.fn(async (..._args: unknown[]) => renderer),
    fonts: vi.fn(async (_families: readonly string[]): Promise<string[]> => []),
    resolve: vi.fn(async (tracks: unknown[], _options: unknown) =>
      (tracks as Array<{ items: Array<{ mediaId?: string; src?: string }> }>).map((track) => ({
        ...track,
        items: track.items.map((item) => ({
          ...item,
          src: item.mediaId === 'gone' ? '' : `blob:${item.mediaId}`,
        })),
      })),
    ),
  }
})
vi.mock('../deps/renderer-contract', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../deps/renderer-contract')>()),
  importCompositionRenderer: async () => ({ createCompositionRenderer: render.create }),
  downscaleCanvas: (_source: unknown, _w: number, _h: number, width: number, height: number) => ({
    convertToBlob: async ({ type, quality }: { type: string; quality: number }) => ({
      arrayBuffer: async () =>
        new TextEncoder().encode(`${type} ${quality} ${width}x${height}`).buffer,
    }),
  }),
}))
vi.mock('@/shared/typography/font-gate', () => ({ loadFontsForRender: render.fonts }))
vi.mock('../deps/media-library-contract', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../deps/media-library-contract')>()),
  resolveMediaUrls: render.resolve,
  resolveMediaUrl: async (id: string) => (id.startsWith('gone') ? '' : `blob:${id}`),
}))
const unreadable = vi.hoisted(() => ({ error: null as Error | null }))
vi.mock('../deps/timeline-contract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../deps/timeline-contract')>()
  return {
    ...actual,
    getExportableSequence: (id: string | null) => {
      if (unreadable.error) throw unreadable.error
      return actual.getExportableSequence(id)
    },
  }
})
const revision = vi.hoisted(() => ({ value: 7 }))
vi.mock('./timeline-revision', () => ({ getTimelineRevision: () => revision.value }))

import { useProjectStore } from '../deps/projects-contract'
import { useMediaLibraryStore } from '../deps/media-library-contract'
import {
  useCompositionNavigationStore,
  useCompositionsStore,
  useItemsStore,
  useTimelineSettingsStore,
} from '../deps/timeline-contract'
import { usePlaybackStore } from '@/shared/state/playback'
import {
  enqueueRequest,
  handleApplyOps,
  handleGetTimeline,
  setEditOpsLoader,
} from './edit-ops-bridge'
import { handleRenderFrames } from './frame-render-bridge'

const ORIGIN = 'http://localhost:5173'
const send = (payload: Record<string, unknown>) =>
  handleRenderFrames(
    new MessageEvent('message', {
      origin: ORIGIN,
      data: { type: 'NODARO_RENDER_FRAMES', payload: { requestId: 'f1', ...payload } },
    }),
  )
const message = (type: string, payload: Record<string, unknown>) =>
  new MessageEvent('message', { data: { type, payload }, origin: ORIGIN })

const TRACK = {
  id: 't1',
  name: 'Video',
  order: 0,
  height: 64,
  locked: false,
  visible: true,
  muted: false,
  solo: false,
  items: [],
}

/** A picture clip on the track, `durationInFrames` long from `from`. */
const still = (mediaId = 'still', durationInFrames = 90, from = 0) => ({
  id: `clip-${mediaId}-${from}`,
  type: 'image',
  trackId: 't1',
  from,
  durationInFrames,
  label: 'Still',
  mediaId,
  src: '',
})

/** The live timeline the person has open (Main unless navigated elsewhere): these items. */
function openItems(items: object[]) {
  useItemsStore.getState().setTracks([TRACK] as unknown as TimelineTrack[])
  useItemsStore.getState().setItems(items as unknown as TimelineItem[])
}

/** A stored composition (a sequence tab or a compound clip), its items as last saved. */
function storedComposition(id: string, fields: Record<string, unknown>) {
  return {
    id,
    name: id,
    items: [],
    tracks: [TRACK],
    transitions: [],
    keyframes: [],
    fps: 30,
    width: 1920,
    height: 1080,
    durationInFrames: 0,
    ...fields,
  }
}

/** Opens `id` with these live items: a sequence tab (`tab`) or a composition drilled into from Main. */
function navigateTo(id: string, kind: 'tab' | 'drilled', items: object[]) {
  useCompositionNavigationStore.setState({
    breadcrumbs:
      kind === 'tab'
        ? [{ compositionId: id, label: id }]
        : [
            { compositionId: null, label: 'Main Timeline' },
            { compositionId: id, label: id },
          ],
    activeCompositionId: id,
  } as never)
  openItems(items)
}

interface Posted {
  type: string
  payload: Record<string, unknown> & {
    frames: Array<{
      seconds: number
      frame: number
      width: number
      height: number
      buffer: ArrayBuffer
    }>
  }
}
let post: ReturnType<typeof vi.spyOn>
const answers = () =>
  (
    post.mock.calls as unknown as Array<[Posted, { targetOrigin: string; transfer: ArrayBuffer[] }]>
  ).filter(([posted]) => posted.type === 'FREECUT_FRAMES')
const lastAnswer = () => answers().at(-1)!
const lastOf = (type: string) =>
  (post.mock.calls as unknown as Array<[Posted]>).filter(([posted]) => posted.type === type).at(-1)!
const text = (buffer: ArrayBuffer) => new TextDecoder().decode(buffer)
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const textClip = (fontFamily: string) => ({
  id: `text-${fontFamily}`,
  type: 'text',
  trackId: 't1',
  from: 0,
  durationInFrames: 90,
  label: 'Title',
  text: 'Hello',
  fontFamily,
})

/** Never resolves; rejects once `signal` aborts, as the renderer's preload does. */
const untilAborted = (signal?: AbortSignal) =>
  new Promise<void>((_, reject) =>
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
  )

/** A promise the test settles by hand. */
function held<T = void>() {
  let release!: (value: T) => void
  const promise = new Promise<T>((resolve) => (release = resolve))
  return { promise, release }
}

beforeEach(() => {
  vi.clearAllMocks()
  render.renderer.preload.mockImplementation(async () => {})
  render.renderer.renderFrame.mockImplementation(async () => {})
  revision.value = 7
  unreadable.error = null
  useCompositionsStore.getState().setCompositions([])
  useCompositionNavigationStore.setState({
    breadcrumbs: [{ compositionId: null, label: 'Main Timeline' }],
    activeCompositionId: null,
    stashStack: [],
    mainHolder: null,
  } as never)
  useProjectStore.setState({
    currentProject: { id: 'p1', name: 'Cut', metadata: { width: 1920, height: 1080, fps: 30 } },
  } as never)
  useTimelineSettingsStore.setState({ isTimelineLoading: false })
  openItems([still()])
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  class RecordingCanvas {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {
      render.canvases.push({ width, height })
    }
    getContext() {
      return {}
    }
  }
  render.canvases.length = 0
  vi.stubGlobal('OffscreenCanvas', RecordingCanvas)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  setEditOpsLoader(null)
})

describe('NODARO_RENDER_FRAMES', () => {
  it('renders each asked time once with one renderer and answers JPEG buffers', async () => {
    await send({ seconds: [2, 0.5, 2], width: 320 })

    expect(render.create).toHaveBeenCalledTimes(1)
    // The comparison renderer's narrow preload, never the preview's decoded frames.
    expect(render.create.mock.calls[0]![3]).toEqual({
      mode: 'comparison',
      reportBrokenMedia: false,
      usePredecodedVideoFrames: false,
    })
    expect(render.renderer.preload).toHaveBeenCalledWith({
      priorityFrame: 15,
      priorityFrames: [15, 60],
      signal: expect.any(AbortSignal),
    })
    expect(render.renderer.renderFrame.mock.calls.map(([frame]) => frame)).toEqual([15, 60])
    expect(render.renderer.dispose).toHaveBeenCalledTimes(1)
    // Drawn at the canvas's full size, then scaled down.
    expect(render.canvases).toEqual([{ width: 1920, height: 1080 }])

    const [message, options] = lastAnswer()
    expect(options.targetOrigin).toBe(ORIGIN)
    expect(message.payload).toMatchObject({
      requestId: 'f1',
      ok: true,
      revision: 7,
      sequenceId: null,
    })
    expect(message.payload).not.toHaveProperty('warnings')
    const frames = message.payload.frames
    expect(
      frames.map(({ seconds, frame, width, height }) => ({ seconds, frame, width, height })),
    ).toEqual([
      { seconds: 2, frame: 60, width: 320, height: 180 },
      { seconds: 0.5, frame: 15, width: 320, height: 180 },
      { seconds: 2, frame: 60, width: 320, height: 180 },
    ])
    expect(frames.map((frame) => text(frame.buffer))).toEqual([
      'image/jpeg 0.8 320x180',
      'image/jpeg 0.8 320x180',
      'image/jpeg 0.8 320x180',
    ])
    // Every buffer is its own, and all of them are transferred.
    expect(new Set(frames.map((frame) => frame.buffer)).size).toBe(3)
    expect(options.transfer).toEqual(frames.map((frame) => frame.buffer))
  })

  it('is 640 wide by default, with the height of the canvas shape', async () => {
    useProjectStore.setState({
      currentProject: { id: 'p1', name: 'Cut', metadata: { width: 1080, height: 1920, fps: 30 } },
    } as never)
    await send({ seconds: [0] })

    const { frames } = lastAnswer()[0].payload
    expect(frames[0]).toMatchObject({ width: 640, height: 1138 })
    expect(text(frames[0]!.buffer)).toBe('image/jpeg 0.8 640x1138')
  })

  it('does not move the playhead or start playback', async () => {
    usePlaybackStore.setState({ currentFrame: 42, isPlaying: false })
    const changed = vi.fn()
    const unsubscribe = usePlaybackStore.subscribe(changed)

    await send({ seconds: [0, 1, 2] })
    unsubscribe()

    expect(changed).not.toHaveBeenCalled()
    expect(usePlaybackStore.getState()).toMatchObject({ currentFrame: 42, isPlaying: false })
    expect(lastAnswer()[0].payload.ok).toBe(true)
  })

  it('never marks media broken, and names a missing file in warnings', async () => {
    openItems([still('gone')])
    const markBroken = vi.fn()
    useMediaLibraryStore.setState({ markMediaBroken: markBroken } as never)

    await send({ seconds: [1] })

    expect(render.resolve).toHaveBeenCalledWith(expect.any(Array), {
      useProxy: false,
      reportBroken: false,
    })
    expect(render.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      { mode: 'comparison', reportBrokenMedia: false, usePredecodedVideoFrames: false },
    )
    expect(markBroken).not.toHaveBeenCalled()
    expect(lastAnswer()[0].payload).toMatchObject({
      ok: true,
      warnings: ['Media not found, drawn without it: gone'],
    })
  })

  it('names fonts that never applied in warnings', async () => {
    openItems([textClip('Inter'), still()])
    render.fonts.mockResolvedValueOnce(['Inter:700'])
    await send({ seconds: [1] })

    expect(render.fonts).toHaveBeenCalledWith(['Inter'])
    expect(lastAnswer()[0].payload).toMatchObject({
      ok: true,
      warnings: ['Fonts not applied, drawn with a fallback: Inter:700'],
    })
  })

  it('reads the files and fonts of nested compositions too', async () => {
    const nest = {
      id: 'nest',
      type: 'composition',
      trackId: 't1',
      from: 0,
      durationInFrames: 90,
      label: 'Nest',
      compositionId: 'c1',
      compositionWidth: 1920,
      compositionHeight: 1080,
    }
    useCompositionsStore.setState({
      compositionById: {
        c1: {
          id: 'c1',
          items: [textClip('Bebas Neue'), { ...nest, id: 'deeper', compositionId: 'c2' }],
        },
        c2: {
          id: 'c2',
          items: [{ id: 'logo', type: 'image', mediaId: 'gone-logo', trackId: 'n' }],
        },
      },
    } as never)
    openItems([nest, still()])

    await send({ seconds: [0] })

    expect(render.fonts).toHaveBeenCalledWith(['Bebas Neue'])
    expect(lastAnswer()[0].payload).toMatchObject({
      ok: true,
      warnings: ['Media not found, drawn without it: gone-logo'],
    })
  })

  it('prepares the frames again when the timeline changed before the renderer read it', async () => {
    render.renderer.preload.mockImplementationOnce(async () => {
      revision.value += 1 // the person edited a nested composition meanwhile
    })

    await send({ seconds: [1] })

    expect(render.create).toHaveBeenCalledTimes(2)
    expect(render.renderer.dispose).toHaveBeenCalledTimes(2)
    expect(render.renderer.renderFrame).toHaveBeenCalledTimes(1)
    expect(lastAnswer()[0].payload).toMatchObject({ ok: true, revision: 8 })
    expect(lastAnswer()[0].payload).not.toHaveProperty('warnings')
  })

  it('draws after three changes in a row, and says the frames may be newer', async () => {
    render.renderer.preload.mockImplementation(async () => {
      revision.value += 1
    })

    await send({ seconds: [1] })
    render.renderer.preload.mockImplementation(async () => {})

    expect(render.create).toHaveBeenCalledTimes(3)
    expect(lastAnswer()[0].payload).toMatchObject({
      ok: true,
      revision: 9,
      warnings: [expect.stringContaining('kept changing')],
    })
  })

  it('answers render_failed when the timeline cannot be read', async () => {
    unreadable.error = new Error('no such tab')
    await send({ seconds: [0] })
    expect(lastAnswer()[0].payload).toMatchObject({
      ok: false,
      frames: [],
      error: 'render_failed',
      message: 'no such tab',
    })
  })

  it('a time past the end answers out_of_range and the length', async () => {
    await send({ seconds: [1, 3] })

    expect(render.create).not.toHaveBeenCalled()
    expect(lastAnswer()[0].payload).toEqual({
      requestId: 'f1',
      ok: false,
      revision: 7,
      sequenceId: null,
      frames: [],
      error: 'out_of_range',
      message: 'A time is past the end of the timeline',
      durationSeconds: 3,
    })

    openItems([])
    await send({ seconds: [0] })
    expect(lastAnswer()[0].payload).toMatchObject({ error: 'out_of_range', durationSeconds: 0 })
  })

  it('answers more than FRAMES_MAX or another width with a refusal', async () => {
    const refusals: Array<Record<string, unknown>> = [
      { seconds: Array.from({ length: 13 }, (_, i) => i / 10) },
      { seconds: [0], width: 500 },
      { seconds: [] },
      { seconds: [-1] },
      { seconds: ['1'] },
      { seconds: 1 },
      { seconds: [0], quality: 2 },
    ]
    for (const payload of refusals) {
      await send(payload)
      expect(lastAnswer()[0].payload, JSON.stringify(payload)).toMatchObject({
        ok: false,
        frames: [],
        error: 'invalid_request',
      })
    }
    expect(render.create).not.toHaveBeenCalled()

    await send({ seconds: Array.from({ length: 12 }, (_, i) => i / 10), width: 480, quality: 0.5 })
    expect(lastAnswer()[0].payload.frames).toHaveLength(12)
    expect(text(lastAnswer()[0].payload.frames[0]!.buffer)).toBe('image/jpeg 0.5 480x270')
  })

  it('answers nothing without a requestId', async () => {
    await handleRenderFrames(
      new MessageEvent('message', {
        origin: ORIGIN,
        data: { type: 'NODARO_RENDER_FRAMES', payload: { seconds: [0] } },
      }),
    )
    expect(answers()).toHaveLength(0)
    expect(render.create).not.toHaveBeenCalled()
  })

  it('answers render_failed when no project is open', async () => {
    useProjectStore.setState({ currentProject: null } as never)
    await send({ seconds: [0] })
    expect(lastAnswer()[0].payload).toMatchObject({ ok: false, frames: [], error: 'render_failed' })
  })

  it('a render that fails answers render_failed and frees the renderer', async () => {
    render.renderer.renderFrame.mockRejectedValueOnce(new Error('decoder lost'))
    await send({ seconds: [0] })
    expect(lastAnswer()[0].payload).toMatchObject({ ok: false, frames: [], error: 'render_failed' })
    expect(render.renderer.dispose).toHaveBeenCalledTimes(1)
  })

  it('a render that never finishes answers render_failed after 35 s, its file opening aborted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let signal: AbortSignal | undefined
    render.renderer.preload.mockImplementationOnce(async (options) => {
      signal = options?.signal
      await untilAborted(signal)
    })

    const stuck = send({ seconds: [0] })
    await vi.advanceTimersByTimeAsync(34_999)
    expect(answers()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    await stuck

    expect(lastAnswer()[0].payload).toMatchObject({
      ok: false,
      frames: [],
      error: 'render_failed',
      revision: 7,
      sequenceId: null,
    })
    expect(signal?.aborted).toBe(true)
    expect(render.renderer.dispose).toHaveBeenCalledTimes(1)
  })

  it('a render given up keeps the next one waiting until it has really stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const drawing = held()
    render.renderer.renderFrame.mockImplementationOnce(() => drawing.promise)

    const first = send({ seconds: [0, 1] })
    await vi.advanceTimersByTimeAsync(35_000)
    await first
    expect(lastAnswer()[0].payload).toMatchObject({ ok: false, error: 'render_failed' })

    const second = send({ seconds: [2] })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(render.create).toHaveBeenCalledTimes(1) // the first renderer is still drawing

    drawing.release()
    await vi.advanceTimersByTimeAsync(0)
    await second
    expect(render.renderer.renderFrame.mock.calls.map(([frame]) => frame)).toEqual([0, 60])
    expect(render.create).toHaveBeenCalledTimes(2)
    expect(lastAnswer()[0].payload).toMatchObject({ ok: true })
  })

  it('a render given up that never stops holds the next one 5 s at most', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // A draw that ignores the abort and never ends.
    render.renderer.renderFrame.mockImplementationOnce(() => new Promise(() => {}))

    const first = send({ seconds: [0] })
    await vi.advanceTimersByTimeAsync(35_000)
    await first
    expect(lastAnswer()[0].payload).toMatchObject({ ok: false, error: 'render_failed' })

    const second = send({ seconds: [1] })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(render.create).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await second
    expect(render.create).toHaveBeenCalledTimes(2)
    expect(lastAnswer()[0].payload).toMatchObject({ ok: true })
  })

  it('a render given up while its fonts load stops there: the next one starts at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    render.fonts.mockImplementationOnce(() => new Promise(() => {}))

    const first = send({ seconds: [0] })
    await vi.advanceTimersByTimeAsync(35_000)
    await first
    expect(lastAnswer()[0].payload).toMatchObject({ ok: false, error: 'render_failed' })

    const second = send({ seconds: [1] })
    await vi.advanceTimersByTimeAsync(0)
    await second
    expect(render.create).toHaveBeenCalledTimes(1)
    expect(lastAnswer()[0].payload).toMatchObject({ ok: true })
  })

  it('a request given up while it waited for the renderer never makes one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const drawing = held()
    render.renderer.renderFrame.mockImplementationOnce(() => drawing.promise)

    const first = send({ seconds: [0] })
    await vi.advanceTimersByTimeAsync(1_000)
    const second = send({ seconds: [1] })
    await vi.advanceTimersByTimeAsync(35_000)
    await Promise.all([first, second])
    expect(answers().map(([posted]) => posted.payload.error)).toEqual([
      'render_failed',
      'render_failed',
    ])

    drawing.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(render.create).toHaveBeenCalledTimes(1)
  })

  it('frees a renderer that arrives after the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    render.create.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(render.renderer), 40_000)),
    )

    const late = send({ seconds: [0] })
    await vi.advanceTimersByTimeAsync(35_000)
    await late
    expect(lastAnswer()[0].payload).toMatchObject({ ok: false, error: 'render_failed' })
    expect(render.renderer.dispose).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(render.renderer.preload).not.toHaveBeenCalled()
    expect(render.renderer.dispose).toHaveBeenCalledTimes(1)
    expect(answers()).toHaveLength(1)
  })

  it('a hidden tab whose render makes no progress answers tab_hidden after 10 s, not 35', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    let signal: AbortSignal | undefined
    render.renderer.preload.mockImplementationOnce(async (options) => {
      signal = options?.signal
      await untilAborted(signal)
    })

    const stalled = send({ seconds: [0] })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(answers()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    await stalled
    visibility.mockRestore()

    expect(lastAnswer()[0].payload).toMatchObject({
      ok: false,
      error: 'tab_hidden',
      message: expect.stringContaining('show the tab'),
    })
    expect(signal?.aborted).toBe(true)
  })

  it('in a hidden tab, the 10 s count from when this request starts to draw, not its wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    // The first render draws three frames, 4 s each: slow, but never stalled.
    for (let n = 0; n < 3; n += 1) {
      render.renderer.renderFrame.mockImplementationOnce(
        () => new Promise<void>((resolve) => setTimeout(resolve, 4_000)),
      )
    }

    const first = send({ seconds: [0, 1, 2] })
    const second = send({ seconds: [0] })
    await vi.advanceTimersByTimeAsync(12_000)
    await Promise.all([first, second])
    visibility.mockRestore()

    expect(answers().map(([posted]) => posted.payload.ok)).toEqual([true, true])
  })

  it('a visible tab is not given up as hidden', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const loading = held()
    render.renderer.preload.mockImplementationOnce(() => loading.promise)

    const slow = send({ seconds: [0] })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(answers()).toHaveLength(0)
    loading.release()
    await vi.advanceTimersByTimeAsync(0)
    await slow
    expect(lastAnswer()[0].payload).toMatchObject({ ok: true })
  })
})

describe('NODARO_RENDER_FRAMES draws the timeline the person has open', () => {
  it('the open sequence tab: its canvas, its live items and its id', async () => {
    useCompositionsStore
      .getState()
      .setCompositions([
        storedComposition('seq-1', { width: 1080, height: 1080, durationInFrames: 90 }),
      ] as never)
    navigateTo('seq-1', 'tab', [still('take', 90)])

    await send({ seconds: [1] })

    expect(render.canvases).toEqual([{ width: 1080, height: 1080 }])
    const composition = render.create.mock.calls[0]![0] as {
      tracks: Array<{ items: Array<{ mediaId: string }> }>
    }
    expect(composition.tracks.flatMap((track) => track.items.map((item) => item.mediaId))).toEqual([
      'take',
    ])
    expect(lastAnswer()[0].payload).toMatchObject({ ok: true, sequenceId: 'seq-1' })
    expect(lastAnswer()[0].payload.frames[0]).toMatchObject({ width: 640, height: 640 })
  })

  it('a composition drilled into, named as NODARO_GET_TIMELINE names it', async () => {
    useCompositionsStore
      .getState()
      .setCompositions([
        storedComposition('nest-1', { width: 720, height: 1280, durationInFrames: 30 }),
      ] as never)
    navigateTo('nest-1', 'drilled', [still('inside', 90)])

    await send({ seconds: [2] })
    await handleGetTimeline(
      message('NODARO_GET_TIMELINE', { requestId: 't1', withOperations: false }),
    )

    expect(render.canvases).toEqual([{ width: 720, height: 1280 }])
    expect(lastAnswer()[0].payload).toMatchObject({ ok: true, sequenceId: 'nest-1' })
    expect(lastOf('FREECUT_TIMELINE')[0].payload).toMatchObject({ sequenceId: 'nest-1' })
  })

  it('a timeline lengthened since its stored copy draws past the old end', async () => {
    useCompositionsStore
      .getState()
      .setCompositions([storedComposition('seq-1', { durationInFrames: 30 })] as never)
    navigateTo('seq-1', 'tab', [still('a', 30), still('b', 60, 30)])

    await send({ seconds: [2.5] })

    expect(lastAnswer()[0].payload).toMatchObject({ ok: true })
    expect(render.renderer.renderFrame).toHaveBeenCalledWith(75)
  })

  it('a timeline shortened since its stored copy answers out_of_range at the live end', async () => {
    useCompositionsStore
      .getState()
      .setCompositions([storedComposition('seq-1', { durationInFrames: 300 })] as never)
    navigateTo('seq-1', 'tab', [still('a', 60)])

    await send({ seconds: [5] })

    expect(render.create).not.toHaveBeenCalled()
    expect(lastAnswer()[0].payload).toMatchObject({
      ok: false,
      error: 'out_of_range',
      durationSeconds: 2,
      sequenceId: 'seq-1',
    })
  })

  it('a layer composition keeps the length it was given', async () => {
    useCompositionsStore
      .getState()
      .setCompositions([
        storedComposition('layers-1', { editorKind: 'composite-2d', durationInFrames: 150 }),
      ] as never)
    navigateTo('layers-1', 'tab', [still('a', 60)])

    await send({ seconds: [4] })

    expect(lastAnswer()[0].payload).toMatchObject({ ok: true, sequenceId: 'layers-1' })
    expect(render.renderer.renderFrame).toHaveBeenCalledWith(120)
  })
})

describe('NODARO_RENDER_FRAMES leaves the request queue free while it draws', () => {
  it('a timeline read, an edit and a save asked during a render are answered at once', async () => {
    const loading = held()
    render.renderer.preload.mockImplementationOnce(() => loading.promise)
    const apply = vi.fn(() => ({}))
    setEditOpsLoader(async () => ({ prepare: async (op) => op, apply }))

    const frames = send({ seconds: [0] })
    await vi.waitFor(() => expect(render.renderer.preload).toHaveBeenCalled())

    await handleGetTimeline(message('NODARO_GET_TIMELINE', { requestId: 'read' }))
    expect(lastOf('FREECUT_TIMELINE')[0].payload).toMatchObject({ requestId: 'read' })
    await handleApplyOps(message('NODARO_APPLY_OPS', { requestId: 'edit', ops: [{ op: 'split' }] }))
    expect(lastOf('FREECUT_OPS_RESULT')[0].payload).toMatchObject({ requestId: 'edit', ok: true })
    // NODARO_GET_PROJECT and the other cloud requests take the same queue.
    const saved = vi.fn()
    await enqueueRequest(saved)
    expect(saved).toHaveBeenCalledTimes(1)
    expect(answers()).toHaveLength(0)

    loading.release()
    await frames
    expect(lastAnswer()[0].payload).toMatchObject({ ok: true })
  })

  it('reads the timeline in turn: after the edits sent before it', async () => {
    const edit = held()
    void enqueueRequest(() => edit.promise)

    const frames = send({ seconds: [0] })
    await flush()
    expect(render.create).not.toHaveBeenCalled()

    openItems([still('after-edit')])
    edit.release()
    await frames
    const composition = render.create.mock.calls[0]![0] as {
      tracks: Array<{ items: Array<{ mediaId: string }> }>
    }
    expect(composition.tracks[0]!.items[0]!.mediaId).toBe('after-edit')
  })
})
