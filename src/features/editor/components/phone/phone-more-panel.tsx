import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  BookOpen,
  FolderArchive,
  Languages,
  ListVideo,
  Settings,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import { PhoneStudioActions, useEmbeddedMode } from '@/features/editor/deps/embedded-contract'
import { LanguageSwitcher } from '@/shared/ui/language-switcher'
import { SettingsDialog } from '../settings-dialog'
import { WhatsNewDialog } from '../whats-new-dialog'

const ROW =
  'flex min-h-12 w-full items-center gap-3 border-b border-border/60 px-4 text-left text-sm active:bg-secondary'

function Row({
  icon: Icon,
  label,
  onClick,
  children,
}: {
  icon: LucideIcon
  label: string
  onClick: () => void
  children?: ReactNode
}) {
  return (
    <button type="button" className={ROW} onClick={onClick}>
      <Icon className="h-4 w-4 text-muted-foreground" />
      <span className="flex-1">{label}</span>
      {children}
    </button>
  )
}

interface PhoneMorePanelProps {
  onExportBundle: () => void
  onOpenRenderQueue: () => void
  renderQueueCount: number
}

/** What the desktop toolbar holds beside save and export, as a list. */
export function PhoneMorePanel({
  onExportBundle,
  onOpenRenderQueue,
  renderQueueCount,
}: PhoneMorePanelProps) {
  const { t } = useTranslation()
  const embedded = useEmbeddedMode()
  const [dialog, setDialog] = useState<'settings' | 'whats-new' | null>(null)

  return (
    <div className="h-full overflow-y-auto">
      <PhoneStudioActions rowClassName={ROW} />
      {!embedded && (
        <>
          <Row
            icon={FolderArchive}
            label={t('toolbar.downloadProjectZip')}
            onClick={onExportBundle}
          />
          <Row icon={ListVideo} label={t('toolbar.renderQueue')} onClick={onOpenRenderQueue}>
            {renderQueueCount > 0 && <span className="font-mono text-xs">{renderQueueCount}</span>}
          </Row>
          <Row
            icon={Settings}
            label={t('toolbar.settings')}
            onClick={() => setDialog('settings')}
          />
          <Row
            icon={Sparkles}
            label={t('toolbar.whatsNew')}
            onClick={() => setDialog('whats-new')}
          />
        </>
      )}
      <a href="/docs" target="_blank" rel="noopener noreferrer" className={ROW}>
        <BookOpen className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1">{t('toolbar.userGuide')}</span>
      </a>
      <div className={ROW}>
        <Languages className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1">{t('language.label')}</span>
        <LanguageSwitcher size="md" align="end" side="top" />
      </div>
      <SettingsDialog
        open={dialog === 'settings'}
        onOpenChange={(open) => setDialog(open ? 'settings' : null)}
      />
      <WhatsNewDialog
        open={dialog === 'whats-new'}
        onOpenChange={(open) => setDialog(open ? 'whats-new' : null)}
      />
    </div>
  )
}
