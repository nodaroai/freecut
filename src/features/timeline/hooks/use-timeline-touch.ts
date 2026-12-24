import { useEffect, useRef, type RefObject } from 'react'
import { beginMouseDrag, dispatchMouse, type MouseDrag } from '@/shared/ui/touch-mouse'
import { usePhoneLayout } from '@/shared/ui/phone-layout'
import { useZoomStore } from '../stores/zoom-store'
import { getPinch, resolveTouchClipPart } from '../utils/timeline-touch-target'

/** Finger wobble allowed before a press becomes a drag. */
const DRAG_SLOP_PX = 6
/** A press held still this long opens the clip's menu. */
const LONG_PRESS_MS = 480
const DOUBLE_TAP_MS = 300
/** The ruler answers a finger over a full 44 px, taller than it is drawn. */
const RULER_REACH_PX = 44

interface Press {
  target: Element
  /** Where the mouse press goes once the finger moves; null leaves the browser to scroll. */
  dragTarget: Element | null
  startX: number
  startY: number
  moved: boolean
}

function findClipDragTarget(container: Element, x: number, y: number): Element | null {
  const selected = container.querySelectorAll<HTMLElement>('[data-timeline-item][data-selected]')
  for (const clip of selected) {
    const part = resolveTouchClipPart(clip.getBoundingClientRect(), x, y)
    if (!part) continue
    if (part === 'body') return clip
    return clip.querySelector(`[data-trim-handle="${part}"]`) ?? clip
  }
  return null
}

/** The playhead or the ruler under a finger, else null. */
function findScrubTarget(container: Element, target: Element, y: number): Element | null {
  const handle = target.closest('[data-playhead-handle]')
  if (handle) return handle
  const canvas = container.querySelector('[data-main-timeline-ruler-canvas]')
  const ruler = canvas?.parentElement?.parentElement
  // Markers and in/out handles sit in the ruler and have drags of their own.
  if (ruler?.contains(target)) return target
  return y < container.getBoundingClientRect().top + RULER_REACH_PX ? (canvas ?? null) : null
}

/**
 * Fingers on the timeline, in the phone layout only. A tap selects; a drag on a
 * selected clip moves it and one on its edges trims it; a drag on the ruler or
 * the playhead scrubs; two fingers zoom; any other drag is the browser's own
 * scroll. Each gesture is played as the mouse sequence the timeline already
 * handles, and the browser's own emulated mouse events are cancelled so they
 * leave no hover state behind.
 */
export function useTimelineTouch(
  containerRef: RefObject<HTMLElement | null>,
  onPinchZoom: (clientX: number, factor: number) => void,
): void {
  const enabled = usePhoneLayout()
  const onPinchZoomRef = useRef(onPinchZoom)
  useEffect(() => {
    onPinchZoomRef.current = onPinchZoom
  }, [onPinchZoom])

  useEffect(() => {
    const container = containerRef.current
    if (!container || !enabled) return

    let press: Press | null = null
    let drag: MouseDrag | null = null
    let pinchDistance: number | null = null
    let touching = false
    let longPress: ReturnType<typeof setTimeout> | undefined
    let lastTap: { target: Element; at: number } | null = null

    const endPinch = () => {
      if (pinchDistance === null) return
      pinchDistance = null
      useZoomStore.getState().endZoomGesture()
    }
    const endDrag = (at?: Touch) => {
      drag?.end(at)
      drag = null
    }

    const onStart = (event: TouchEvent) => {
      touching = true
      clearTimeout(longPress)
      const [first, second] = [event.touches[0], event.touches[1]]
      if (first && second) {
        event.preventDefault()
        endDrag()
        press = null
        if (pinchDistance === null) useZoomStore.getState().beginZoomGesture()
        pinchDistance = getPinch(first, second).distance
        return
      }
      if (!first) return

      const target = event.target as Element
      press = {
        target,
        dragTarget: null,
        startX: first.clientX,
        startY: first.clientY,
        moved: false,
      }

      const scrubTarget = findScrubTarget(container, target, first.clientY)
      if (scrubTarget) {
        event.preventDefault()
        press = null
        drag = beginMouseDrag(scrubTarget, first)
        return
      }
      press.dragTarget =
        target.closest('[data-track-section-divider]') ??
        findClipDragTarget(container, first.clientX, first.clientY)

      if (!target.closest('[data-item-id]')) return
      const at = { clientX: first.clientX, clientY: first.clientY }
      longPress = setTimeout(() => {
        // The finger has done its work: lifting it is no tap, moving it no drag.
        press = null
        dispatchMouse(target, 'contextmenu', at)
      }, LONG_PRESS_MS)
    }

    const onMove = (event: TouchEvent) => {
      const [first, second] = [event.touches[0], event.touches[1]]
      if (pinchDistance !== null) {
        event.preventDefault()
        if (!first || !second) return
        const { distance, centerX } = getPinch(first, second)
        onPinchZoomRef.current(centerX, distance / pinchDistance)
        pinchDistance = distance
        return
      }
      if (!first) return
      if (drag) {
        event.preventDefault()
        drag.move(first)
        return
      }
      if (!press) return
      if (press.dragTarget) event.preventDefault()
      if (press.moved) return
      const distance = Math.hypot(first.clientX - press.startX, first.clientY - press.startY)
      if (distance < DRAG_SLOP_PX) return
      press.moved = true
      clearTimeout(longPress)
      if (!press.dragTarget) return
      drag = beginMouseDrag(press.dragTarget, { clientX: press.startX, clientY: press.startY })
      drag.move(first)
    }

    const onEnd = (event: TouchEvent) => {
      touching = event.touches.length > 0
      clearTimeout(longPress)
      if (pinchDistance !== null) {
        event.preventDefault()
        if (event.touches.length < 2) endPinch()
        return
      }
      const touch = event.changedTouches[0]
      if (drag) {
        event.preventDefault()
        endDrag(touch)
        press = null
        return
      }
      const ended = press
      press = null
      if (!ended || !touch || ended.moved) {
        // No emulated click after a long press: it would close the menu just opened.
        if (!ended) event.preventDefault()
        return
      }
      // Controls drawn over the timeline keep the browser's own click.
      if (ended.target.closest('button, [role="menuitem"], input')) return
      event.preventDefault()
      dispatchMouse(ended.target, 'click', touch)
      const isDoubleTap =
        lastTap?.target === ended.target && event.timeStamp - lastTap.at < DOUBLE_TAP_MS
      if (isDoubleTap) dispatchMouse(ended.target, 'dblclick', touch)
      lastTap = isDoubleTap ? null : { target: ended.target, at: event.timeStamp }
    }

    const onCancel = () => {
      touching = false
      clearTimeout(longPress)
      endPinch()
      endDrag()
      press = null
    }

    // The browser's own long press comes at its own moment, or never (iOS), and
    // brings a mouse move that would leave the hover preview behind.
    const dropWhileTouching = (event: MouseEvent) => {
      if (!event.isTrusted || !touching) return
      event.preventDefault()
      event.stopPropagation()
    }

    container.addEventListener('contextmenu', dropWhileTouching, true)
    container.addEventListener('mousemove', dropWhileTouching, true)
    container.addEventListener('touchstart', onStart, { passive: false })
    container.addEventListener('touchmove', onMove, { passive: false })
    container.addEventListener('touchend', onEnd, { passive: false })
    container.addEventListener('touchcancel', onCancel)
    return () => {
      onCancel()
      container.removeEventListener('contextmenu', dropWhileTouching, true)
      container.removeEventListener('mousemove', dropWhileTouching, true)
      container.removeEventListener('touchstart', onStart)
      container.removeEventListener('touchmove', onMove)
      container.removeEventListener('touchend', onEnd)
      container.removeEventListener('touchcancel', onCancel)
    }
  }, [containerRef, enabled])
}
