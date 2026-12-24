import { useEffect, useSyncExternalStore } from 'react'

/**
 * One rule for the phone layout, everywhere: a window under 768 px wide, or a
 * touch screen whose SHORT side is under 500 px (a phone held sideways, as wide
 * as a small tablet). The short side is the device's, never the window's, so
 * an on-screen keyboard that shrinks the window cannot flip the layout, and it
 * means the same inside an iframe.
 */
const PHONE_LAYOUT_QUERY = [
  '(max-width: 767.98px)',
  '(pointer: coarse) and (max-device-width: 499.98px)',
  '(pointer: coarse) and (max-device-height: 499.98px)',
].join(', ')

/** A window a mouse made low and wide. */
const LOW_WINDOW_QUERY = '(orientation: landscape) and (max-height: 499.98px)'
/** A phone's own screen, with room for two columns (not half of a split screen). */
const PHONE_SCREEN_QUERY = [
  '(pointer: coarse) and (max-device-width: 499.98px) and (min-width: 500px)',
  '(pointer: coarse) and (max-device-height: 499.98px) and (min-width: 500px)',
].join(', ')

const PHONE_VIEWPORT =
  'width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content'

function useMediaMatch(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia?.(query)
      list?.addEventListener?.('change', onChange)
      return () => list?.removeEventListener?.('change', onChange)
    },
    () => window.matchMedia?.(query)?.matches ?? false,
    () => false,
  )
}

export function usePhoneLayout(): boolean {
  return useMediaMatch(PHONE_LAYOUT_QUERY)
}

/** How the device is held. `screen`, unlike the window, is the same with the keyboard up. */
function isScreenLandscape(): boolean {
  const type = window.screen?.orientation?.type
  if (type) return type.startsWith('landscape')
  // Safari before 16.4, whose screen size does not turn with the phone.
  const angle = (window as { orientation?: number }).orientation
  if (typeof angle === 'number') return Math.abs(angle) === 90
  return window.screen.width > window.screen.height
}

function useScreenLandscape(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const orientation = window.screen?.orientation
      orientation?.addEventListener?.('change', onChange)
      window.addEventListener('resize', onChange)
      return () => {
        orientation?.removeEventListener?.('change', onChange)
        window.removeEventListener('resize', onChange)
      }
    },
    isScreenLandscape,
    () => false,
  )
}

/**
 * The phone layout with more width than height: preview and timeline side by
 * side. On a touch screen the device decides, never the window: the on-screen
 * keyboard leaves an upright phone a window that is wider than it is high.
 */
export function usePhoneSideways(): boolean {
  const isLandscape = useScreenLandscape()
  const isPhoneScreen = useMediaMatch(PHONE_SCREEN_QUERY)
  const isTouch = useMediaMatch('(pointer: coarse)')
  const isLowWindow = useMediaMatch(LOW_WINDOW_QUERY)
  return isTouch ? isPhoneScreen && isLandscape : isLowWindow
}

/**
 * Mark the page while the phone layout is shown: `data-phone-layout` on the
 * html element for `styles/phone.css` (menus and dialogs are portalled outside
 * the editor), a viewport that reaches the screen's edges, and
 * `--phone-viewport-height`, the height the on-screen keyboard leaves.
 */
export function usePhoneLayoutPage(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const root = document.documentElement
    const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    const previousViewport = viewportMeta?.content
    root.dataset.phoneLayout = ''
    if (viewportMeta) viewportMeta.content = PHONE_VIEWPORT

    const viewport = window.visualViewport
    const syncHeight = () => {
      // A pinch-zoomed page also shrinks the visual viewport; only the keyboard counts.
      if (!viewport || viewport.scale > 1.01) return
      root.style.setProperty('--phone-viewport-height', `${Math.round(viewport.height)}px`)
    }
    syncHeight()
    viewport?.addEventListener('resize', syncHeight)

    return () => {
      viewport?.removeEventListener('resize', syncHeight)
      root.style.removeProperty('--phone-viewport-height')
      delete root.dataset.phoneLayout
      if (viewportMeta && previousViewport !== undefined) viewportMeta.content = previousViewport
    }
  }, [active])
}
