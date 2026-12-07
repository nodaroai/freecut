/**
 * Draws frames for a parent page with a renderer of their own, off-screen, as
 * JPEG bytes. It is the renderer the preview's frame comparison uses: it draws
 * export-quality pixels with decoders of its own (never the preview's), and
 * opens only the files the asked frames show.
 */
import type { CompositionInputProps } from '@/types/export'
import { downscaleCanvas, importCompositionRenderer } from '../deps/renderer-contract'

/** One request's render, as its deadline sees it. */
export interface RenderRun {
  /** Set at the deadline: stop at the next step, and free the renderer. */
  cancelled: boolean
  /** Aborted at the deadline: stops the renderer opening files. */
  readonly controller: AbortController
  /** Frees the renderer, once it exists; safe to call twice. */
  dispose: (() => void) | null
  /** The timeline drawn, as the answer names it. */
  revision: number
  sequenceId: string | null
  /** When the render last moved on; a hidden tab with none for a while gives up. */
  progressAt: number
}

const GIVEN_UP = 'Given up at the deadline'

export function stopIfCancelled(run: RenderRun): void {
  if (run.cancelled) throw new Error(GIVEN_UP)
}

export interface FrameSize {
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
export async function drawFrames(
  composition: CompositionInputProps,
  frames: readonly number[],
  size: FrameSize,
  run: RenderRun,
  stillCurrent: () => boolean,
): Promise<Map<number, ArrayBuffer> | null> {
  const { createCompositionRenderer } = await importCompositionRenderer()
  stopIfCancelled(run)
  const canvas = new OffscreenCanvas(size.canvasWidth, size.canvasHeight)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Failed to get 2d context')
  // As export draws: scaled media stays sharp.
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  const renderer = await createCompositionRenderer(composition, canvas, ctx, {
    mode: 'comparison',
    reportBrokenMedia: false,
  })
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    renderer.dispose()
  }
  run.dispose = dispose

  const ordered = [...new Set(frames)].sort((a, b) => a - b)
  const encoded = new Map<number, ArrayBuffer>()
  try {
    stopIfCancelled(run)
    // Opens what these frames show; the renderer reads nested compositions
    // from the editor up to here.
    await renderer.preload({
      priorityFrame: ordered[0],
      priorityFrames: ordered,
      signal: run.controller.signal,
    })
    run.progressAt = Date.now()
    if (!stillCurrent()) return null
    for (const frame of ordered) {
      stopIfCancelled(run)
      await renderer.renderFrame(frame)
      const { canvasWidth, canvasHeight, width, height } = size
      const scaled = downscaleCanvas(canvas, canvasWidth, canvasHeight, width, height)
      const blob = await scaled.convertToBlob({ type: 'image/jpeg', quality: size.quality })
      encoded.set(frame, await blob.arrayBuffer())
      run.progressAt = Date.now()
    }
  } finally {
    dispose()
  }
  return encoded
}
