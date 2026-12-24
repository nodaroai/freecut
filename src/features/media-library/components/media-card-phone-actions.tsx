import type { MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal, Plus } from 'lucide-react'
import { dispatchMouse } from '@/shared/ui/touch-mouse'

const BUTTON =
  'flex h-11 min-w-11 flex-1 items-center justify-center text-foreground active:bg-secondary disabled:opacity-40'

/** Add to the timeline, and the card's own right-click menu, as buttons a finger can press. */
export function MediaCardPhoneActions({
  name,
  canAdd,
  onAdd,
}: {
  name: string
  canAdd: boolean
  onAdd: () => void
}) {
  const { t } = useTranslation()
  const openMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    const { left, top } = event.currentTarget.getBoundingClientRect()
    dispatchMouse(event.currentTarget, 'contextmenu', { clientX: left, clientY: top })
  }

  return (
    <>
      <button
        type="button"
        className={BUTTON}
        disabled={!canAdd}
        aria-label={`${name}: ${t('media.card.addToTimelineAtPlayhead')}`}
        onClick={(event) => {
          event.stopPropagation()
          onAdd()
        }}
      >
        <Plus className="h-5 w-5" />
      </button>
      <button
        type="button"
        className={BUTTON}
        aria-label={t('phone.mediaActions', { name })}
        aria-haspopup="menu"
        onClick={openMenu}
      >
        <MoreHorizontal className="h-5 w-5" />
      </button>
    </>
  )
}
