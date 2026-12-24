import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Lock, PowerOff, Radio } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { TimelineTrack } from '@/types/timeline'
import { isTrackDisabled } from '../utils/classic-tracks'
import { isTrackSyncLockActive } from '../utils/track-sync-lock'

interface PhoneTrackHeaderProps {
  track: TimelineTrack
  isActive: boolean
  canDeleteTrack: boolean
  canDeleteEmptyTracks: boolean
  onSelect: () => void
  onToggleLock: () => void
  onToggleSyncLock: () => void
  onToggleDisabled: () => void
  onToggleSolo: () => void
  onCloseGaps?: () => void
  onAddVideoTrack: () => void
  onAddAudioTrack: () => void
  onDeleteTrack: () => void
  onDeleteEmptyTracks: () => void
}

/**
 * A track's header in the phone layout: its name in a narrow column, and every
 * switch the full header draws as buttons in one menu it opens.
 */
export function PhoneTrackHeader({
  track,
  isActive,
  canDeleteTrack,
  canDeleteEmptyTracks,
  onSelect,
  onToggleLock,
  onToggleSyncLock,
  onToggleDisabled,
  onToggleSolo,
  onCloseGaps,
  onAddVideoTrack,
  onAddAudioTrack,
  onDeleteTrack,
  onDeleteEmptyTracks,
}: PhoneTrackHeaderProps) {
  const { t } = useTranslation()
  const disabled = isTrackDisabled(track)
  const [open, setOpen] = useState(false)
  const changeOpen = (next: boolean) => {
    setOpen(next)
    if (next) onSelect()
  }

  return (
    <DropdownMenu open={open} onOpenChange={changeOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          // The menu's own trigger opens on touch-down, which a swipe starts with too.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => changeOpen(!open)}
          data-track-id={track.id}
          data-track-kind={track.kind ?? 'video'}
          data-track-disabled={disabled ? 'true' : undefined}
          aria-label={t('phone.trackOptions', { name: track.name })}
          style={{ height: `${track.height}px` }}
          className={`flex w-full flex-col items-center justify-center gap-1 overflow-hidden border-l-3 px-0.5 active:bg-secondary ${
            isActive ? 'border-l-primary' : 'border-l-transparent'
          } ${disabled ? 'bg-muted/30 text-muted-foreground' : 'text-foreground'}`}
        >
          <span className="max-w-full truncate font-mono text-xs font-semibold">{track.name}</span>
          <span className="flex items-center gap-1">
            {disabled && <PowerOff className="h-3 w-3" />}
            {track.solo && <Radio className="h-3 w-3" />}
            {track.locked && <Lock className="h-3 w-3" />}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="right" className="min-w-52">
        <DropdownMenuCheckboxItem checked={disabled} onSelect={onToggleDisabled}>
          {t('timeline.trackHeader.disableTrack')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={track.solo} onSelect={onToggleSolo}>
          {t('timeline.trackHeader.soloTrack')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={track.locked} onSelect={onToggleLock}>
          {t('timeline.trackHeader.lockTrack')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={isTrackSyncLockActive(track)}
          onSelect={onToggleSyncLock}
        >
          {t('timeline.trackHeader.enableSyncLock')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuItem onSelect={onCloseGaps}>
          {t('timeline.trackHeader.closeAllGaps')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onAddVideoTrack}>
          {t('timeline.trackHeader.addVideoTrack')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onAddAudioTrack}>
          {t('timeline.trackHeader.addAudioTrack')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!canDeleteTrack} onSelect={onDeleteTrack}>
          {t('timeline.trackHeader.deleteTrack')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canDeleteEmptyTracks} onSelect={onDeleteEmptyTracks}>
          {t('timeline.trackHeader.deleteEmptyTracks')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
