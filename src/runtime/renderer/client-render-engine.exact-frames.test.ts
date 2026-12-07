import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The preview's cache of decoded frames holds a bitmap near every time asked.
const cache = vi.hoisted(() => ({
  getCachedPredecodedBitmap: vi.fn(
    (_src: string, _time: number, _tolerance?: number) =>
      ({ width: 320, height: 180, close: () => {} }) as unknown as ImageBitmap,
  ),
  waitForInflightPredecodedBitmap: vi.fn(async () => null),
}))
vi.mock('./deps/preview-contract', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./deps/preview-contract')>()),
  getCachedPredecodedBitmap: cache.getCachedPredecodedBitmap,
  waitForInflightPredecodedBitmap: cache.waitForInflightPredecodedBitmap,
}))
// No file decodes in this test environment: the decoder says so at once,
// unless a test makes opening a file hang.
const decoder = vi.hoisted(() => ({ open: async (): Promise<boolean> => false }))
vi.mock('./shared-video-extractor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./shared-video-extractor')>()
  class UndecodablePool extends actual.SharedVideoExtractorPool {
    override initSource(): Promise<boolean> {
      return decoder.open()
    }
  }
  return { ...actual, SharedVideoExtractorPool: UndecodablePool }
})
vi.mock('./deps/media-library-contract', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./deps/media-library-contract')>()),
  resolveMediaUrl: async (id: string) => `blob:${id}`,
  resolveProxyUrl: () => null,
}))

import type { CompositionInputProps } from '@/types/export'
import type { TimelineTrack, VideoItem } from '@/types/timeline'
import { createCompositionRenderer } from './client-render-engine'

const VIDEO: VideoItem = {
  id: 'clip',
  type: 'video',
  trackId: 't1',
  from: 0,
  durationInFrames: 30,
  label: 'Clip',
  mediaId: 'clip-media',
  src: 'blob:clip-media',
  sourceStart: 0,
  sourceEnd: 30,
  sourceDuration: 30,
  sourceFps: 30,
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
      items: [VIDEO],
    },
  ] as TimelineTrack[],
} as CompositionInputProps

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

async function drawFrame(options: { usePredecodedVideoFrames?: boolean }) {
  const { canvas, ctx } = stubCanvas()
  const renderer = await createCompositionRenderer(COMPOSITION, canvas, ctx, {
    mode: 'comparison',
    reportBrokenMedia: false,
    ...options,
  })
  await renderer.preload({ priorityFrame: 12, priorityFrames: [12] }).catch(() => undefined)
  await renderer.renderFrame(12).catch(() => undefined)
  renderer.dispose()
}

describe('a comparison renderer and the preview cache of decoded frames', () => {
  beforeEach(() => {
    cache.getCachedPredecodedBitmap.mockClear()
    cache.waitForInflightPredecodedBitmap.mockClear()
    // The fallback video element reports its first frame at once.
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4)
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('draws a video from a cached decoded frame near the time, by default', async () => {
    await drawFrame({})

    expect(cache.getCachedPredecodedBitmap).toHaveBeenCalled()
  })

  it('never reads that cache when told not to use decoded frames', async () => {
    await drawFrame({ usePredecodedVideoFrames: false })

    expect(cache.getCachedPredecodedBitmap).not.toHaveBeenCalled()
    expect(cache.waitForInflightPredecodedBitmap).not.toHaveBeenCalled()
  })
})

describe('a comparison renderer told to stop', () => {
  afterEach(() => {
    decoder.open = async () => false
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('stops preloading as soon as it is aborted, even while a file is being opened', async () => {
    decoder.open = () => new Promise<boolean>(() => {})
    const { canvas, ctx } = stubCanvas()
    const renderer = await createCompositionRenderer(COMPOSITION, canvas, ctx, {
      mode: 'comparison',
      reportBrokenMedia: false,
    })
    const controller = new AbortController()
    const preload = renderer.preload({
      priorityFrame: 12,
      priorityFrames: [12],
      signal: controller.signal,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()

    await expect(preload).rejects.toThrow()
    renderer.dispose()
  })
})
