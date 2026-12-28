import { useEffect, useRef } from 'react'

/** Marks the history entry that stands for whatever is open over the editor. */
const LAYER_STATE = 'phoneLayer'

/** Menus, lists and dialogs, drawn outside the editor by whatever opened them. */
const OPEN_LAYER = ['menu', 'listbox', 'dialog', 'alertdialog']
  .map((role) => `[role="${role}"][data-state="open"]`)
  .join(', ')

/** Long enough for a layer to close after Back asked it to, or to say no. */
const CLOSE_SETTLE_MS = 300

const isLayerEntry = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && LAYER_STATE in state

/** Close the topmost menu or dialog, as Escape does, without the editor's own Escape. */
function pressEscapeOnLayer(): void {
  document.addEventListener('keydown', (event) => event.stopImmediatePropagation(), {
    capture: true,
    once: true,
  })
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
}

/**
 * The phone's Back closes what is open, a menu or a dialog before the sheet
 * under it, instead of leaving the editor. While something is open there is one
 * history entry more, at the same address, which Back uses up; it goes when the
 * last thing closes. The router never hears of it: the entry is added past the
 * router's own `pushState`, and its `popstate` stops here.
 *
 * Only for the editor as a page of its own. In a frame, entries would join the
 * parent page's history, whose Back is not ours to change.
 */
export function usePhoneBack(sheetOpen: boolean, closeSheet: () => void): void {
  const current = useRef({ sheetOpen, closeSheet })
  const syncRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (window.parent !== window) return
    let timer: ReturnType<typeof setTimeout> | undefined
    /** Our own `history.back()` is on its way. */
    let removing = false
    const hasLayer = () => document.querySelector(OPEN_LAYER) !== null

    const sync = () => {
      if (removing) return
      const isOpen = current.current.sheetOpen || hasLayer()
      const hasEntry = isLayerEntry(window.history.state)
      if (isOpen && !hasEntry) {
        const state = { ...window.history.state, [LAYER_STATE]: true }
        History.prototype.pushState.call(window.history, state, '')
      } else if (!isOpen && hasEntry) {
        removing = true
        window.history.back()
      }
    }
    const schedule = (delay = 0) => {
      clearTimeout(timer)
      timer = setTimeout(sync, delay)
    }

    const onPopState = (event: PopStateEvent) => {
      if (removing) {
        removing = false
        event.stopImmediatePropagation()
        schedule()
        return
      }
      const isOpen = current.current.sheetOpen || hasLayer()
      if (!isOpen && !isLayerEntry(event.state)) return
      event.stopImmediatePropagation()
      if (hasLayer()) pressEscapeOnLayer()
      else if (isOpen) current.current.closeSheet()
      schedule(CLOSE_SETTLE_MS)
    }

    syncRef.current = schedule
    schedule()
    window.addEventListener('popstate', onPopState, true)
    // Every menu and dialog is a child of the body while it is there.
    const observer = new MutationObserver(() => schedule())
    observer.observe(document.body, { childList: true })
    return () => {
      clearTimeout(timer)
      observer.disconnect()
      window.removeEventListener('popstate', onPopState, true)
      syncRef.current = null
      // Left open as the layout went: its entry goes too, unless the page moved on.
      if (isLayerEntry(window.history.state)) window.history.back()
    }
  }, [])

  useEffect(() => {
    current.current = { sheetOpen, closeSheet }
    syncRef.current?.()
  }, [closeSheet, sheetOpen])
}
