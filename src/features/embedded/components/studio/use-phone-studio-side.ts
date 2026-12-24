import { postToParent } from '../../services/studio-message'
import { useStudioStore } from '../../stores/studio-store'

/**
 * Whether the parent's side panel covers the work area, and a way to close it:
 * the press its own button sends. It counts as closed at once, so a second tap
 * before the parent answers cannot open it again; what the parent says next wins.
 */
export function usePhoneStudioSide(): { sideOpen: boolean; closeSide: () => void } {
  const sideOpen = useStudioStore((s) => s.on && s.sideOpen)
  return { sideOpen, closeSide }
}

function closeSide(): void {
  const { on, sideOpen } = useStudioStore.getState()
  if (!on || !sideOpen) return
  postToParent('FREECUT_STUDIO_ACTION', { action: 'toggle-side' })
  useStudioStore.setState({ sideOpen: false })
}
