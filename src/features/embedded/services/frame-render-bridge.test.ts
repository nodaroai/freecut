import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The renderer is a recorder: it notes each frame drawn, and a "JPEG" says
// what was encoded, at what size and quality.
const render = vi.hoisted(() => {
  const renderer = {
    preload: vi.fn(async () => {}),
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
const timeline = vi.hoisted(() => ({ sequence: null as unknown }))
vi.mock('../deps/timeline-contract', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../deps/timeline-contract')>()),
  getActiveExportSequenceId: () => null,
  getExportableSequence: () => {
    if (timeline.sequence instanceof Error) throw timeline.sequence
    return timeline.sequence
  },
}))
const revision = vi.hoisted(() => ({ value: 7 }))
vi.mock('./timeline-revision', () => ({ getTimelineRevision: () => revision.value }))

import { useProjectStore } from '../deps/projects-contract'
import { useMediaLibraryStore } from '../deps/media-library-contract'
import { useCompositionsStore } from '../deps/timeline-contract'
import { usePlaybackStore } from '@/shared/state/playback'
import { enqueueRequest } from './edit-ops-bridge'
import { handleRenderFrames } from './frame-render-bridge'

const ORIGIN = 'http://localhost:5173'
const send = (payload: Record<string, unknown>) =>
  handleRenderFrames(
    new MessageEvent('message', {
      origin: ORIGIN,
      data: { type: 'NODARO_RENDER_FRAMES', payload: { requestId: 'f1', ...payload } },
    }),
  )

/** A 3 s timeline at 30 fps on a 1920×1080 canvas, holding one picture clip (and `more`). */
function sequenceOf(mediaId = 'still', durationFrames = 90, more: object[] = []) {
  const items =
    durationFrames > 0
      ? [
          ...more,
          {
            id: 'clip',
            type: 'image',
            trackId: 't1',
            from: 0,
            durationInFrames: durationFrames,
            label: 'Still',
            mediaId,
            src: '',
          },
        ]
      : []
  return {
    id: null,
    name: 'Main Timeline',
    tracks: [
      {
        id: 't1',
        name: 'Video',
        order: 0,
        height: 64,
        locked: false,
        visible: true,
        muted: false,
        solo: false,
        items: [],
      },
    ],
    items,
    transitions: [],
    keyframes: [],
    fps: 30,
    width: 1920,
    height: 1080,
    backgroundColor: '#000000',
    masterBusDb: 0,
    durationFrames,
    inPoint: null,
    outPoint: null,
    markers: [],
  }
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
  ).filter(([message]) => message.type === 'FREECUT_FRAMES')
const lastAnswer = () => answers().at(-1)!
const text = (buffer: ArrayBuffer) => new TextDecoder().decode(buffer)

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

beforeEach(() => {
  vi.clearAllMocks()
  revision.value = 7
  useCompositionsStore.setState({ compositionById: {} } as never)
  timeline.sequence = sequenceOf()
  useProjectStore.setState({
    currentProject: { id: 'p1', name: 'Cut', metadata: { width: 1920, height: 1080, fps: 30 } },
  } as never)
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
})

describe('NODARO_RENDER_FRAMES', () => {
  it('renders each asked time once with one renderer and answers JPEG buffers', async () => {
    await send({ seconds: [2, 0.5, 2], width: 320 })

    expect(render.create).toHaveBeenCalledTimes(1)
    expect(render.renderer.preload).toHaveBeenCalledTimes(1)
    expect(render.renderer.renderFrame.mock.calls.map(([frame]) => frame)).toEqual([15, 60])
    expect(render.renderer.dispose).toHaveBeenCalledTimes(1)
    // Drawn at the canvas's full size, then scaled down.
    expect(render.canvases).toEqual([{ width: 1920, height: 1080 }])

    const [message, options] = lastAnswer()
    expect(options.targetOrigin).toBe(ORIGIN)
    expect(message.payload).toMatchObject({ requestId: 'f1', ok: true, revision: 7 })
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
    timeline.sequence = { ...sequenceOf(), width: 1080, height: 1920 }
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
    timeline.sequence = sequenceOf('gone')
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
      { reportBrokenMedia: false },
    )
    expect(markBroken).not.toHaveBeenCalled()
    expect(lastAnswer()[0].payload).toMatchObject({
      ok: true,
      warnings: ['Media not found, drawn without it: gone'],
    })
  })

  it('names fonts that never applied in warnings', async () => {
    timeline.sequence = sequenceOf('still', 90, [textClip('Inter')])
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
    timeline.sequence = sequenceOf('still', 90, [nest])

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
    timeline.sequence = new Error('no such tab')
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
      frames: [],
      error: 'out_of_range',
      message: 'A time is past the end of the timeline',
      durationSeconds: 3,
    })

    timeline.sequence = sequenceOf('still', 0)
    await send({ seconds: [0] })
    expect(lastAnswer()[0].payload).toMatchObject({ error: 'out_of_range', durationSeconds: 0 })
  })

  it('runs through the request queue after pending edits', async () => {
    let release!: () => void
    void enqueueRequest(() => new Promise<void>((resolve) => (release = resolve)))

    const rendered = send({ seconds: [0] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(render.create).not.toHaveBeenCalled()

    release()
    await rendered
    expect(render.create).toHaveBeenCalledTimes(1)
    expect(lastAnswer()[0].payload.ok).toBe(true)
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

  it('a render that never finishes answers render_failed after 35 s and frees the queue', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    render.renderer.renderFrame.mockImplementationOnce(() => new Promise<void>(() => {}))

    const stuck = send({ seconds: [0] })
    const after = vi.fn()
    const next = enqueueRequest(after)

    await vi.advanceTimersByTimeAsync(34_999)
    expect(answers()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    await stuck
    await next

    expect(lastAnswer()[0].payload).toMatchObject({ ok: false, frames: [], error: 'render_failed' })
    expect(render.renderer.dispose).toHaveBeenCalledTimes(1)
    expect(after).toHaveBeenCalledTimes(1)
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
})
