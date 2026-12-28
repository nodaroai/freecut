import { useEffect, useRef, type RefObject } from 'react'
import { beginMouseDrag, dispatchMouse, type MouseDrag } from '@/shared/ui/touch-mouse'
import { usePhoneLayout } from '@/shared/ui/phone-layout'
import { useEditorStore } from '@/shared/state/editor'
import { useSelectionStore } from '@/shared/state/selection'
import { useItemsStore } from '../stores/items-store'
import { usePhoneMultiSelectStore } from '../stores/phone-multi-select-store'
import { useZoomStore } from '../stores/zoom-store'
import { getLinkedItemIds } from '../utils/linked-items'
import { getPinch, resolveTouchClipPart } from '../utils/timeline-touch-target'

/** Finger wobble allowed before a press becomes a drag. */
const DRAG_SLOP_PX = 6
/** A press held still this long picks the clip up: let go for its menu, or move it. */
const LONG_PRESS_MS = 480
const DOUBLE_TAP_MS = 300
const LIFT_VIBRATION_MS = 12
/** The ruler answers a finger over a full 44 px, taller than it is drawn. */
const RULER_REACH_PX = 44

interface Press {
  target: Element
  clip: Element | null
  /** An edge or a divider: it follows the finger at once. */
  grip: Element | null
  startX: number
  startY: number
  moved: boolean
  /** Held long enough for the clip's menu, or for moving it. */
  held: boolean
  /** The clips a held press has picked up. */
  lifted: Element[]
}

/** The edge of a selected clip under a finger, else null. */
function findTrimGrip(container: Element, x: number, y: number): Element | null {
  const selected = container.querySelectorAll<HTMLElement>('[data-timeline-item][data-selected]')
  for (const clip of selected) {
    const part = resolveTouchClipPart(clip.getBoundingClientRect(), x, y)
    if (!part) continue
    return part === 'body' ? null : clip.querySelector(`[data-trim-handle="${part}"]`)
  }
  return null
}

/**
 * Show that a held clip can now be moved, with whatever moves along with it: the
 * selection it is in, else the clip and its linked sound. Empty on a locked track.
 */
function liftClips(container: Element, itemId: string): Element[] {
  const { items, itemById, tracks } = useItemsStore.getState()
  const trackId = itemById[itemId]?.trackId
  if (!trackId || tracks.find((track) => track.id === trackId)?.locked) return []

  const { selectedItemIds, selectItems } = useSelectionStore.getState()
  let ids = selectedItemIds
  if (!ids.includes(itemId)) {
    const { linkedSelectionEnabled } = useEditorStore.getState()
    ids = linkedSelectionEnabled ? getLinkedItemIds(items, itemId) : [itemId]
    if (usePhoneMultiSelectStore.getState().active) {
      ids = [...selectedItemIds, ...ids]
      selectItems(ids)
    }
  }
  const lifted = [...container.querySelectorAll<HTMLElement>('[data-timeline-item]')].filter(
    (clip) => ids.includes(clip.dataset.itemId ?? ''),
  )
  for (const clip of lifted) clip.setAttribute('data-touch-lifted', '')
  navigator.vibrate?.(LIFT_VIBRATION_MS)
  return lifted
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
 * selected clip's edges trims it; a clip held still is picked up, to be moved or,
 * let go where it is, to open its menu; a drag on the ruler or the playhead
 * scrubs; two fingers zoom; any other drag, over a selected clip too, is the
 * browser's own scroll. Each gesture is played as the mouse sequence the
 * timeline already handles, and the browser's own emulated mouse events are
 * cancelled so they leave no hover state behind.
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
    const endPress = () => {
      clearTimeout(longPress)
      for (const clip of press?.lifted ?? []) clip.removeAttribute('data-touch-lifted')
      press = null
    }

    const onStart = (event: TouchEvent) => {
      touching = true
      endPress()
      const [first, second] = [event.touches[0], event.touches[1]]
      if (first && second) {
        event.preventDefault()
        endDrag()
        if (pinchDistance === null) useZoomStore.getState().beginZoomGesture()
        pinchDistance = getPinch(first, second).distance
        return
      }
      if (!first) return

      const target = event.target as Element
      const scrubTarget = findScrubTarget(container, target, first.clientY)
      if (scrubTarget) {
        event.preventDefault()
        drag = beginMouseDrag(scrubTarget, first)
        return
      }

      const started: Press = {
        target,
        clip: target.closest('[data-timeline-item]'),
        grip:
          target.closest('[data-track-section-divider]') ??
          findTrimGrip(container, first.clientX, first.clientY),
        startX: first.clientX,
        startY: first.clientY,
        moved: false,
        held: false,
        lifted: [],
      }
      press = started

      const itemId = target.closest<HTMLElement>('[data-item-id]')?.dataset.itemId
      if (!itemId) return
      longPress = setTimeout(() => {
        started.held = true
        if (!started.grip) started.lifted = liftClips(container, itemId)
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
      // Until the finger holds something, its move is the browser's, to scroll.
      const dragTarget = press.grip ?? (press.lifted.length > 0 ? press.clip : null)
      if (dragTarget) event.preventDefault()
      if (press.moved) return
      const distance = Math.hypot(first.clientX - press.startX, first.clientY - press.startY)
      if (distance < DRAG_SLOP_PX) return
      press.moved = true
      clearTimeout(longPress)
      if (!dragTarget) return
      drag = beginMouseDrag(dragTarget, { clientX: press.startX, clientY: press.startY })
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
        endPress()
        return
      }
      const ended = press
      endPress()
      if (!ended || !touch || ended.moved) return
      if (ended.held) {
        // No emulated click either: it would close the menu just opened.
        event.preventDefault()
        dispatchMouse(ended.target, 'contextmenu', touch)
        return
      }
      const control = ended.target.closest('button, [role="menuitem"], input')
      const clip = ended.target.closest('[data-item-id], [data-timeline-density-bucket]')
      if (usePhoneMultiSelectStore.getState().active && (clip || !control)) {
        // Only clips count: a tap beside them must not drop what was gathered. A control drawn on a clip
        // (the volume line across its sound) is the clip here.
        event.preventDefault()
        if (clip) dispatchMouse(control ? clip : ended.target, 'click', touch, { ctrlKey: true })
        return
      }
      // Controls drawn over the timeline keep the browser's own click.
      if (control) return
      event.preventDefault()
      dispatchMouse(ended.target, 'click', touch)
      const isDoubleTap =
        lastTap?.target === ended.target && event.timeStamp - lastTap.at < DOUBLE_TAP_MS
      if (isDoubleTap) dispatchMouse(ended.target, 'dblclick', touch)
      lastTap = isDoubleTap ? null : { target: ended.target, at: event.timeStamp }
    }

    const onCancel = () => {
      touching = false
      endPinch()
      endDrag()
      endPress()
    }

    // A mounted clip menu has a long press of its own, which would open it under
    // a finger that is about to move the clip; it stands down for a handled press.
    const claimPress = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') return
      if ((event.target as Element).closest('[data-item-id]')) event.preventDefault()
    }

    // The browser's own long press comes at its own moment, or never (iOS), and
    // brings a mouse move that would leave the hover preview behind.
    const dropWhileTouching = (event: MouseEvent) => {
      if (!event.isTrusted || !touching) return
      event.preventDefault()
      event.stopPropagation()
    }

    container.addEventListener('pointerdown', claimPress, true)
    container.addEventListener('contextmenu', dropWhileTouching, true)
    container.addEventListener('mousemove', dropWhileTouching, true)
    container.addEventListener('touchstart', onStart, { passive: false })
    container.addEventListener('touchmove', onMove, { passive: false })
    container.addEventListener('touchend', onEnd, { passive: false })
    container.addEventListener('touchcancel', onCancel)
    return () => {
      onCancel()
      container.removeEventListener('pointerdown', claimPress, true)
      container.removeEventListener('contextmenu', dropWhileTouching, true)
      container.removeEventListener('mousemove', dropWhileTouching, true)
      container.removeEventListener('touchstart', onStart)
      container.removeEventListener('touchmove', onMove)
      container.removeEventListener('touchend', onEnd)
      container.removeEventListener('touchcancel', onCancel)
    }
  }, [containerRef, enabled])
}
