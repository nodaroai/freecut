import { Bot, FilePlus2, SquareArrowOutUpRight, X } from 'lucide-react'
import { postToParent, pressHostButton } from '../../services/studio-message'
import { useStudioStore } from '../../stores/studio-store'
import { StudioSideSlot } from './studio-columns'
import { studioWord } from './studio-strings'

/**
 * The studio a parent asks for (NODARO_STUDIO), on a phone: none of its
 * columns, only what the parent needs back, its side panel's button and slot
 * and its own buttons.
 */
export function PhoneStudioToggle({ className }: { className: string }) {
  const offered = useStudioStore((s) => s.on && s.sideLabel !== '')
  const sideOpen = useStudioStore((s) => s.sideOpen)
  const sideLabel = useStudioStore((s) => s.sideLabel)
  if (!offered) return null
  return (
    <button
      type="button"
      aria-label={sideLabel}
      aria-pressed={sideOpen}
      className={`flex items-center justify-center rounded-md active:bg-secondary ${className} ${
        sideOpen ? 'text-primary' : 'text-foreground'
      }`}
      onClick={() => postToParent('FREECUT_STUDIO_ACTION', { action: 'toggle-side' })}
    >
      <Bot className="h-5 w-5" />
    </button>
  )
}

/** The slot for the parent's side panel: the whole work area while it is open. */
export function PhoneStudioSlot() {
  const on = useStudioStore((s) => s.on)
  const sideOpen = useStudioStore((s) => s.sideOpen)
  if (!on) return null
  return (
    <div
      className={`absolute inset-0 z-40 flex bg-background ${
        sideOpen ? '' : 'pointer-events-none invisible'
      }`}
    >
      <StudioSideSlot fill />
    </div>
  )
}

/** The parent's own buttons, New project and Close, as rows of the More panel. */
export function PhoneStudioActions({ rowClassName }: { rowClassName: string }) {
  const on = useStudioStore((s) => s.on)
  const hostButtons = useStudioStore((s) => s.hostButtons)
  if (!on) return null
  return (
    <>
      {hostButtons.map((button) => (
        <button
          key={button.id}
          type="button"
          className={rowClassName}
          data-host-button={button.id}
          onClick={(event) => pressHostButton(button.id, event.currentTarget)}
        >
          <SquareArrowOutUpRight className="h-4 w-4 text-muted-foreground" />
          <span className="flex-1">{button.label}</span>
        </button>
      ))}
      <button
        type="button"
        className={rowClassName}
        onClick={() => postToParent('FREECUT_STUDIO_ACTION', { action: 'new-project' })}
      >
        <FilePlus2 className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1">{studioWord('newProject')}</span>
      </button>
      <button
        type="button"
        className={rowClassName}
        onClick={() => postToParent('FREECUT_STUDIO_ACTION', { action: 'close' })}
      >
        <X className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1">{studioWord('close')}</span>
      </button>
    </>
  )
}
