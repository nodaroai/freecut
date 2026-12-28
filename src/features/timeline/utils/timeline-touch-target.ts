/** Half a finger each side of an edge: a 44 px target around a clip's edge. */
const TRIM_REACH_PX = 22
/** A clip's middle always stays free to be dragged, however narrow the clip. */
const TRIM_MAX_SHARE = 1 / 3

export interface TouchClipRect {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * Which part of a selected clip a finger is on: an edge to trim, its body to
 * move, or nothing. An edge reaches outside the clip too, so a clip a few
 * pixels wide can still be trimmed.
 */
export function resolveTouchClipPart(
  rect: TouchClipRect,
  x: number,
  y: number,
): 'start' | 'end' | 'body' | null {
  if (y < rect.top || y > rect.bottom) return null
  const inside = Math.min(TRIM_REACH_PX, (rect.right - rect.left) * TRIM_MAX_SHARE)
  if (x >= rect.left - TRIM_REACH_PX && x <= rect.left + inside) return 'start'
  if (x <= rect.right + TRIM_REACH_PX && x >= rect.right - inside) return 'end'
  if (x > rect.left && x < rect.right) return 'body'
  return null
}

/** How far a two-finger pinch has scaled, and where its middle is. */
export function getPinch(
  a: { clientX: number; clientY: number },
  b: { clientX: number; clientY: number },
): { distance: number; centerX: number } {
  return {
    distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    centerX: (a.clientX + b.clientX) / 2,
  }
}
