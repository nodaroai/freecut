import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

type MouseEventName = 'mousedown' | 'mousemove' | 'mouseup' | 'click' | 'dblclick' | 'contextmenu'
type Point = Pick<Touch, 'clientX' | 'clientY'>

/**
 * The editor's drags are written for a mouse (mousedown on an element, then
 * mousemove and mouseup on the window). These helpers play a finger's gesture
 * as that same mouse sequence, so a touch runs the code a mouse does.
 */
export function dispatchMouse(
  target: EventTarget,
  name: MouseEventName,
  at: Point,
  modifiers: Pick<MouseEventInit, 'ctrlKey'> = {},
): void {
  target.dispatchEvent(
    new MouseEvent(name, {
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      buttons: name === 'mousedown' || name === 'mousemove' ? 1 : 0,
      detail: name === 'dblclick' ? 2 : 1,
      clientX: at.clientX,
      clientY: at.clientY,
      ...modifiers,
    }),
  )
}

export interface MouseDrag {
  move: (at: Point) => void
  end: (at?: Point) => void
}

/** Press on `target` and hand back the rest of the drag. */
export function beginMouseDrag(target: EventTarget, at: Point): MouseDrag {
  let last: Point = { clientX: at.clientX, clientY: at.clientY }
  let open = true
  dispatchMouse(target, 'mousedown', last)
  return {
    move: (next) => {
      if (!open) return
      last = { clientX: next.clientX, clientY: next.clientY }
      // From the document, so listeners on the document and on the window hear it.
      dispatchMouse(document, 'mousemove', last)
    },
    end: (next) => {
      if (!open) return
      open = false
      dispatchMouse(document, 'mouseup', next ?? last)
    },
  }
}

/**
 * Handlers for one element a finger drags from the moment it lands, played as
 * the mouse drag it already answers. It needs `touch-action: none`. A mouse is
 * left to its own events.
 */
export function useTouchDragHandle() {
  const drag = useRef<MouseDrag | null>(null)
  const end = (event: ReactPointerEvent) => {
    drag.current?.end(event)
    drag.current = null
  }
  return {
    onPointerDown: (event: ReactPointerEvent) => {
      if (event.pointerType !== 'touch' || !event.isPrimary) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = beginMouseDrag(event.currentTarget, event)
    },
    onPointerMove: (event: ReactPointerEvent) => drag.current?.move(event),
    onPointerUp: end,
    onPointerCancel: end,
  }
}

/**
 * Make every one-finger drag inside `ref` a mouse drag from where it began.
 * For a surface that never scrolls (the preview and its handles). Buttons,
 * inputs and sliders keep their own touch behaviour.
 */
export function useTouchAsMouse(ref: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const element = ref.current
    if (!element || !enabled) return
    let drag: MouseDrag | null = null
    let start: { target: EventTarget; x: number; y: number } | null = null
    let moved = false

    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (event.touches.length !== 1 || !touch) {
        drag?.end()
        drag = null
        return
      }
      const target = event.target as Element
      if (target.closest('button, input, textarea, select, a, [role="slider"]')) return
      event.preventDefault()
      moved = false
      start = { target, x: touch.clientX, y: touch.clientY }
      drag = beginMouseDrag(target, touch)
    }
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!drag || !touch || !start) return
      event.preventDefault()
      if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 4) moved = true
      if (moved) drag.move(touch)
    }
    const onEnd = (event: TouchEvent) => {
      if (!drag) return
      const touch = event.changedTouches[0]
      drag.end(touch)
      if (touch && start && !moved && event.type === 'touchend') {
        dispatchMouse(start.target, 'click', touch)
      }
      drag = null
      start = null
    }

    element.addEventListener('touchstart', onStart, { passive: false })
    element.addEventListener('touchmove', onMove, { passive: false })
    element.addEventListener('touchend', onEnd)
    element.addEventListener('touchcancel', onEnd)
    return () => {
      drag?.end()
      element.removeEventListener('touchstart', onStart)
      element.removeEventListener('touchmove', onMove)
      element.removeEventListener('touchend', onEnd)
      element.removeEventListener('touchcancel', onEnd)
    }
  }, [enabled, ref])
}
