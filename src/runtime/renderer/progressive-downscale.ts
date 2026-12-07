/**
 * Scaling a rendered frame down to a small size without aliasing or moiré on
 * high-frequency content (halftone fine lines, say): halve repeatedly until
 * within 2× of the target, then draw at the target size, smoothing at high
 * quality at every step. The single-frame thumbnail and the frames a parent
 * asks for (NODARO_RENDER_FRAMES) both scale this way.
 */

interface Size {
  width: number
  height: number
}

/** The intermediate sizes between `width`×`height` and the target, in order. */
export function downscaleSteps(
  width: number,
  height: number,
  targetWidth: number,
  targetHeight: number,
): Size[] {
  const steps: Size[] = []
  let srcW = width
  let srcH = height
  while (srcW > targetWidth * 2 || srcH > targetHeight * 2) {
    const nextW = Math.max(Math.ceil(srcW / 2), targetWidth)
    const nextH = Math.max(Math.ceil(srcH / 2), targetHeight)
    steps.push({ width: nextW, height: nextH })
    srcW = nextW
    srcH = nextH
  }
  return steps
}

function drawScaled(source: OffscreenCanvas, size: Size): OffscreenCanvas {
  const canvas = new OffscreenCanvas(size.width, size.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Failed to get thumbnail 2d context')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, size.width, size.height)
  return canvas
}

/**
 * A new canvas of `targetWidth`×`targetHeight` holding `source` (whose drawn
 * size is `width`×`height`) scaled down progressively. `source` is not changed.
 */
export function downscaleCanvas(
  source: OffscreenCanvas,
  width: number,
  height: number,
  targetWidth: number,
  targetHeight: number,
): OffscreenCanvas {
  let current = source
  for (const step of downscaleSteps(width, height, targetWidth, targetHeight)) {
    current = drawScaled(current, step)
  }
  return drawScaled(current, { width: targetWidth, height: targetHeight })
}
