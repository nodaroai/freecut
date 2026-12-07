import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Every file resolves to nothing, as when its bytes are gone from storage.
const media = vi.hoisted(() => ({
  resolveMediaUrl: vi.fn(async (_id: string, _options?: { reportBroken?: boolean }) => ''),
}))
vi.mock('./deps/media-library-contract', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./deps/media-library-contract')>()),
  resolveMediaUrl: media.resolveMediaUrl,
  resolveProxyUrl: () => null,
}))

import type { CompositionInputProps } from '@/types/export'
import type { CompositionItem, ImageItem, TimelineTrack } from '@/types/timeline'
import { createCompositionRenderer } from './client-render-engine'
import { useCompositionsStore } from './deps/timeline-compositions-contract'
import { usePlaybackStore } from '@/shared/state/playback'

const IMAGE: ImageItem = {
  id: 'still',
  type: 'image',
  trackId: 't1',
  from: 0,
  durationInFrames: 30,
  label: 'Still',
  mediaId: 'gone-image',
  src: '',
}
const COMPOSITION = {
  fps: 30,
  width: 640,
  height: 360,
  durationInFrames: 30,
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
      items: [IMAGE],
    },
  ] as TimelineTrack[],
} as CompositionInputProps

const track = (id: string, items: TimelineTrack['items']): TimelineTrack => ({
  id,
  name: 'Video',
  order: 0,
  height: 64,
  locked: false,
  visible: true,
  muted: false,
  solo: false,
  items,
})

// A nested composition whose only clip is a file that is gone.
const NESTED_IMAGE: ImageItem = {
  ...IMAGE,
  id: 'nested-still',
  trackId: 'n1',
  mediaId: 'gone-nested',
}
const NESTED: CompositionItem = {
  id: 'nest',
  type: 'composition',
  trackId: 't1',
  from: 0,
  durationInFrames: 30,
  label: 'Nest',
  compositionId: 'comp-1',
  compositionWidth: 640,
  compositionHeight: 360,
}

function stubCanvas() {
  const ctx = new Proxy(
    {},
    { get: (_target, key) => (key === 'canvas' ? undefined : () => undefined) },
  ) as unknown as OffscreenCanvasRenderingContext2D
  class StubCanvas {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}
    getContext() {
      return ctx
    }
  }
  vi.stubGlobal('OffscreenCanvas', StubCanvas)
  return { canvas: new StubCanvas(640, 360) as unknown as OffscreenCanvas, ctx }
}

// Frames for a parent page use the comparison renderer, which opens only what
// the asked frames show; export opens everything up front. Both stay quiet.
const MODES = [
  { mode: 'export', preload: {} },
  { mode: 'comparison', preload: { priorityFrame: 0, priorityFrames: [0, 20] } },
] as const

describe.each(MODES)('a $mode renderer that does not report missing files', ({ mode, preload }) => {
  beforeEach(() => media.resolveMediaUrl.mockClear())
  afterEach(() => vi.unstubAllGlobals())

  it('resolves media quietly when asked', async () => {
    const { canvas, ctx } = stubCanvas()
    const renderer = await createCompositionRenderer(COMPOSITION, canvas, ctx, {
      mode,
      reportBrokenMedia: false,
    })
    await renderer.preload(preload)
    await renderer.renderFrame(0)
    renderer.dispose()

    expect(media.resolveMediaUrl).toHaveBeenCalledWith('gone-image', { reportBroken: false })
  })

  it('drawing frames leaves the playhead and playback alone', async () => {
    usePlaybackStore.setState({ currentFrame: 42, isPlaying: false })
    const changed = vi.fn()
    const unsubscribe = usePlaybackStore.subscribe(changed)
    const { canvas, ctx } = stubCanvas()
    const renderer = await createCompositionRenderer(COMPOSITION, canvas, ctx, {
      mode,
      reportBrokenMedia: false,
    })
    await renderer.preload(preload)
    await renderer.renderFrame(0)
    await renderer.renderFrame(20)
    renderer.dispose()
    unsubscribe()

    expect(changed).not.toHaveBeenCalled()
    expect(usePlaybackStore.getState()).toMatchObject({ currentFrame: 42, isPlaying: false })
  })

  it('reports them by default, as before', async () => {
    const { canvas, ctx } = stubCanvas()
    const renderer = await createCompositionRenderer(COMPOSITION, canvas, ctx, { mode })
    await renderer.preload(preload)
    await renderer.renderFrame(0)
    renderer.dispose()

    expect(media.resolveMediaUrl).toHaveBeenCalledWith('gone-image', { reportBroken: true })
  })

  it('resolves the media of a nested composition quietly too', async () => {
    useCompositionsStore.setState({
      compositionById: {
        'comp-1': {
          id: 'comp-1',
          name: 'Nest',
          items: [NESTED_IMAGE],
          tracks: [track('n1', [])],
          transitions: [],
          keyframes: [],
          fps: 30,
          width: 640,
          height: 360,
          durationInFrames: 30,
        },
      },
    } as never)
    const { canvas, ctx } = stubCanvas()
    const renderer = await createCompositionRenderer(
      { ...COMPOSITION, tracks: [track('t1', [NESTED])] } as CompositionInputProps,
      canvas,
      ctx,
      { mode, reportBrokenMedia: false },
    )
    await renderer.preload(preload)
    await renderer.renderFrame(0).catch(() => undefined)
    renderer.dispose()

    const nested = media.resolveMediaUrl.mock.calls.filter(([id]) => id === 'gone-nested')
    expect(nested.length).toBeGreaterThan(0)
    for (const [, options] of nested) expect(options).toEqual({ reportBroken: false })
  })
})
