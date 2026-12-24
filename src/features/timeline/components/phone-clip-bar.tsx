import { memo, useEffect, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  Copy,
  ListChecks,
  MoreHorizontal,
  Settings2,
  SquareSplitHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import { usePlaybackStore } from '@/shared/state/playback'
import { useSelectionStore } from '@/shared/state/selection'
import { dispatchMouse } from '@/shared/ui/touch-mouse'
import { useItemsStore } from '../stores/items-store'
import { usePhoneMultiSelectStore } from '../stores/phone-multi-select-store'
import {
  duplicateItems,
  removeItems,
  removeMarker,
  removeTransition,
  splitAllItemsAtFrame,
} from '../stores/timeline-actions'
import { getDuplicatePositions } from '../utils/duplicate-positions'

function BarButton({
  icon: Icon,
  label,
  onClick,
  destructive = false,
  pressed,
}: {
  icon: ComponentType<{ className?: string }>
  label: string
  onClick: () => void
  destructive?: boolean
  /** Set for a button that stays on. */
  pressed?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      className={`flex h-full min-w-11 flex-[1_0_auto] flex-col items-center justify-center gap-0.5 whitespace-nowrap px-0.5 text-xs active:bg-secondary ${
        destructive ? 'text-destructive' : pressed ? 'text-primary' : 'text-foreground'
      }`}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span className="leading-none">{label}</span>
    </button>
  )
}

/** Open the clip's own menu, the one a right click opens, over the clip. */
function openClipMenu(itemId: string) {
  const clip = document.querySelector(
    `[data-timeline-scroll-container] [data-item-id="${CSS.escape(itemId)}"]`,
  )
  if (!clip) return
  const rect = clip.getBoundingClientRect()
  const view = clip.closest('[data-timeline-scroll-container]')!.getBoundingClientRect()
  const left = Math.max(rect.left, view.left)
  const right = Math.min(rect.right, view.right)
  dispatchMouse(clip, 'contextmenu', {
    clientX: right > left ? (left + right) / 2 : (view.left + view.right) / 2,
    clientY: rect.top + rect.height / 2,
  })
}

/**
 * What the phone layout can do to the selected clips, transition or marker,
 * always in view: the work that on a computer sits on keys and a right click.
 */
export const PhoneClipBar = memo(function PhoneClipBar({
  onOpenProperties,
}: {
  onOpenProperties?: () => void
}) {
  const { t } = useTranslation()
  const selectedItemIds = useSelectionStore((s) => s.selectedItemIds)
  const selectedTransitionId = useSelectionStore((s) => s.selectedTransitionId)
  const selectedMarkerId = useSelectionStore((s) => s.selectedMarkerId)
  const clearSelection = useSelectionStore((s) => s.clearSelection)
  const hasClips = selectedItemIds.length > 0
  const selectingMore = usePhoneMultiSelectStore((s) => s.active)
  const setSelectingMore = usePhoneMultiSelectStore((s) => s.setActive)

  // It lasts as long as there are selected clips to add to.
  useEffect(() => {
    if (!hasClips) return
    return () => setSelectingMore(false)
  }, [hasClips, setSelectingMore])

  const handleSplit = () => {
    const frame = usePlaybackStore.getState().currentFrame
    const isUnderPlayhead = useItemsStore
      .getState()
      .items.some(
        (item) =>
          selectedItemIds.includes(item.id) &&
          frame > item.from &&
          frame < item.from + item.durationInFrames,
      )
    if (!isUnderPlayhead) {
      toast.info(t('phone.splitHint'))
      return
    }
    splitAllItemsAtFrame(frame, selectedItemIds)
    // A split keeps its clip's id on the first half: the whole selection stays.
    useSelectionStore.getState().selectItems(selectedItemIds)
  }

  const handleDuplicate = () => {
    const copy = getDuplicatePositions(useItemsStore.getState().items, selectedItemIds)
    const copies = duplicateItems(copy.itemIds, copy.positions)
    if (copies.length > 0) {
      useSelectionStore.getState().selectItems(copies.map((item) => item.id))
    }
  }

  const handleDelete = () => {
    if (selectedTransitionId) removeTransition(selectedTransitionId)
    else if (selectedMarkerId) removeMarker(selectedMarkerId)
    else removeItems(selectedItemIds)
    clearSelection()
  }

  return (
    <div
      role="toolbar"
      aria-label={t('phone.clipActions')}
      data-phone-clip-bar
      className="flex h-12 shrink-0 items-stretch overflow-x-auto border-b border-border bg-secondary/40"
    >
      <button
        type="button"
        aria-label={t('phone.deselect')}
        onClick={() => clearSelection()}
        className="flex w-11 shrink-0 items-center justify-center border-r border-border text-muted-foreground active:bg-secondary"
      >
        <X className="h-4 w-4" />
      </button>
      {hasClips && (
        <>
          <BarButton
            icon={ListChecks}
            label={t('phone.selectMore')}
            pressed={selectingMore}
            onClick={() => setSelectingMore(!selectingMore)}
          />
          <BarButton icon={SquareSplitHorizontal} label={t('phone.split')} onClick={handleSplit} />
          <BarButton icon={Copy} label={t('phone.duplicate')} onClick={handleDuplicate} />
        </>
      )}
      <BarButton icon={Trash2} label={t('common.delete')} onClick={handleDelete} destructive />
      {onOpenProperties && (
        <BarButton
          icon={Settings2}
          label={t('editor.propertiesSidebar.title')}
          onClick={onOpenProperties}
        />
      )}
      {hasClips && (
        <BarButton
          icon={MoreHorizontal}
          label={t('phone.more')}
          onClick={() => openClipMenu(selectedItemIds[0]!)}
        />
      )}
    </div>
  )
})
