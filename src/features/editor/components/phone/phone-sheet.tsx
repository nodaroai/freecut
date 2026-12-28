import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, X } from 'lucide-react'

/** How far a finger drags the sheet's bar before it counts. */
const SHEET_DRAG_PX = 40

/** Long enough for the click a press ends in to land before the sheet moves. */
const TYPING_SETTLE_MS = 120

const TYPING_FIELD =
  'textarea, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"])'

/**
 * Whether a field in the sheet is being typed in. Focus moves at the start of a
 * press, so the answer changes only once the press is over: a sheet that moved
 * between press and click would put another control, or none, under the finger.
 */
function useTyping(open: boolean) {
  const [typing, setTyping] = useState(false)
  const inField = useRef(false)

  useEffect(() => {
    if (!open) return
    let pressed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = () => {
      clearTimeout(timer)
      if (!pressed) timer = setTimeout(() => setTyping(inField.current), TYPING_SETTLE_MS)
    }
    const onDown = () => {
      pressed = true
      clearTimeout(timer)
    }
    const onUp = () => {
      pressed = false
      settle()
    }
    const listeners = [
      ['pointerdown', onDown],
      ['pointerup', onUp],
      ['pointercancel', onUp],
      ['focusin', settle],
      ['focusout', settle],
    ] as const
    // Captured: a control may keep its own pointer events from bubbling.
    for (const [name, listener] of listeners) window.addEventListener(name, listener, true)
    return () => {
      clearTimeout(timer)
      for (const [name, listener] of listeners) window.removeEventListener(name, listener, true)
      inField.current = false
      setTyping(false)
    }
  }, [open])

  return {
    typing,
    onFocusCapture: (event: FocusEvent<HTMLElement>) => {
      inField.current = event.target.matches(TYPING_FIELD)
    },
    onBlurCapture: () => {
      inField.current = false
    },
  }
}

interface PhoneSheetProps {
  open: boolean
  title: string
  /** Open over the preview too: for a panel that is browsed, not tuned while watching. */
  startsExpanded?: boolean
  onClose: () => void
  children: ReactNode
}

/**
 * A panel over the phone layout's timeline. The preview stays in view above it;
 * the bar's arrow, or a drag up, gives the panel the preview's room too, and so
 * does typing in it, when the keyboard has taken the lower half of the screen.
 * Closed, its content stays mounted but hidden, so a panel keeps its state.
 */
export function PhoneSheet({
  open,
  title,
  startsExpanded = false,
  onClose,
  children,
}: PhoneSheetProps) {
  const { t } = useTranslation()
  // What the person last chose, for the panel shown under this title.
  const [choice, setChoice] = useState<{ title: string; expanded: boolean } | null>(null)
  const expanded = choice?.title === title ? choice.expanded : startsExpanded
  const setExpanded = (next: boolean) => setChoice({ title, expanded: next })
  const { typing, onFocusCapture, onBlurCapture } = useTyping(open)
  const dragStartY = useRef<number | null>(null)
  const isFull = expanded || typing

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      // A menu or dialog opened from the panel closes first.
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="menu"], [role="dialog"][data-state="open"]')) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, open])

  const finishDrag = (y: number) => {
    const start = dragStartY.current
    dragStartY.current = null
    if (start === null) return
    const delta = y - start
    if (delta < -SHEET_DRAG_PX) setExpanded(true)
    else if (delta > SHEET_DRAG_PX) {
      if (expanded) setExpanded(false)
      else onClose()
    }
  }

  return (
    <section
      data-phone-sheet
      data-expanded={isFull ? 'true' : undefined}
      aria-label={title}
      hidden={!open}
      inert={!open}
      className={`phone-sheet absolute inset-x-0 bottom-0 z-30 flex-col border-t border-border bg-background ${
        open ? 'flex' : 'hidden'
      }`}
      // The browser's own drag and drop would swallow a long press on a tile.
      onDragStartCapture={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onFocusCapture={onFocusCapture}
      onBlurCapture={onBlurCapture}
    >
      <div
        className="phone-sheet-bar flex h-11 shrink-0 touch-none items-center border-b border-border pl-3"
        onPointerDown={(event) => {
          dragStartY.current = event.clientY
        }}
        onPointerUp={(event) => finishDrag(event.clientY)}
        onPointerCancel={() => {
          dragStartY.current = null
        }}
      >
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
        <button
          type="button"
          className="flex h-11 w-11 items-center justify-center text-muted-foreground active:bg-secondary"
          aria-label={expanded ? t('phone.shrinkPanel') : t('phone.expandPanel')}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDown className="h-5 w-5" /> : <ChevronUp className="h-5 w-5" />}
        </button>
        <button
          type="button"
          className="flex h-11 w-11 items-center justify-center text-muted-foreground active:bg-secondary"
          aria-label={t('phone.closePanel')}
          onClick={onClose}
        >
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="phone-sheet-body min-h-0 flex-1 overflow-hidden">{children}</div>
    </section>
  )
}
