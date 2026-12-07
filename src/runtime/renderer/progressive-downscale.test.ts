import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The single-frame path renders one frame with the real export renderer; here
// it is a stand-in, and canvases are recorders, so what is checked is exactly
// which canvases are made and what is drawn onto each.
const renderer = vi.hoisted(() => ({
  preload: vi.fn(async () => {}),
  renderFrame: vi.fn(async () => {}),
  dispose: vi.fn(),
}))
vi.mock('./client-render-engine', () => ({
  createCompositionRenderer: vi.fn(async () => renderer),
}))

import type { CompositionInputProps } from '@/types/export'
import { renderSingleFrame } from './canvas-render-orchestrator'
import { downscaleSteps } from './progressive-downscale'

/** The loop renderSingleFrame ran before the helper, kept here as the reference. */
function referenceSteps(width: number, height: number, targetW: number, targetH: number) {
  const steps: Array<{ width: number; height: number }> = []
  let srcW = width
  let srcH = height
  while (srcW > targetW * 2 || srcH > targetH * 2) {
    const nextW = Math.max(Math.ceil(srcW / 2), targetW)
    const nextH = Math.max(Math.ceil(srcH / 2), targetH)
    steps.push({ width: nextW, height: nextH })
    srcW = nextW
    srcH = nextH
  }
  return steps
}

const SIZES: Array<[number, number, number, number]> = [
  [1920, 1080, 320, 180],
  [1920, 1080, 640, 360],
  [3840, 2160, 480, 270],
  [1080, 1920, 320, 569],
  [7680, 4320, 640, 360],
  [1281, 721, 320, 180],
  [640, 360, 640, 360],
  [500, 300, 320, 180],
]

describe('progressive downscale', () => {
  it('halves through the same sizes as the loop it replaced', () => {
    for (const [w, h, tw, th] of SIZES) {
      expect(downscaleSteps(w, h, tw, th), `${w}x${h} to ${tw}x${th}`).toEqual(
        referenceSteps(w, h, tw, th),
      )
    }
  })
})

interface Recorded {
  width: number
  height: number
  smoothing: string | undefined
  draws: Array<{ from: number; width: number; height: number }>
}

describe('renderSingleFrame', () => {
  let canvases: Recorded[]

  beforeEach(() => {
    canvases = []
    class RecordingCanvas {
      readonly index: number
      constructor(
        readonly width: number,
        readonly height: number,
      ) {
        this.index = canvases.length
        canvases.push({ width, height, smoothing: undefined, draws: [] })
      }
      getContext() {
        const record = canvases[this.index]!
        return {
          set imageSmoothingQuality(value: string) {
            record.smoothing = value
          },
          set imageSmoothingEnabled(_value: boolean) {},
          drawImage: (source: RecordingCanvas, _x: number, _y: number, w: number, h: number) =>
            record.draws.push({ from: source.index, width: w, height: h }),
        }
      }
      async convertToBlob(options: { type: string; quality: number }) {
        return {
          type: options.type,
          quality: options.quality,
          from: `${this.width}x${this.height}`,
        }
      }
    }
    vi.stubGlobal('OffscreenCanvas', RecordingCanvas)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('renderSingleFrame output is unchanged by the downscale helper', async () => {
    const blob = await renderSingleFrame({
      composition: {
        width: 1920,
        height: 1080,
        fps: 30,
        tracks: [],
      } as unknown as CompositionInputProps,
      frame: 12,
      width: 320,
      height: 180,
      format: 'image/jpeg',
      quality: 0.8,
    })

    // The full-size render, the halving steps, then the target size, each
    // drawn from the one before with high-quality smoothing.
    const expected = [
      { width: 1920, height: 1080 },
      ...referenceSteps(1920, 1080, 320, 180),
      { width: 320, height: 180 },
    ]
    expect(canvases.map(({ width, height }) => ({ width, height }))).toEqual(expected)
    canvases.slice(1).forEach((canvas, i) => {
      expect(canvas.smoothing).toBe('high')
      expect(canvas.draws).toEqual([{ from: i, width: canvas.width, height: canvas.height }])
    })
    expect(renderer.renderFrame).toHaveBeenCalledWith(12)
    expect(renderer.dispose).toHaveBeenCalledTimes(1)
    expect(blob).toEqual({ type: 'image/jpeg', quality: 0.8, from: '320x180' })
  })
})
