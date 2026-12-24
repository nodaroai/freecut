import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Download, Loader2, Redo2, Save, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PhoneStudioToggle, useEmbeddedMode } from '@/features/editor/deps/embedded-contract'
import {
  useTimelineCommandStore,
  useTimelineSettingsStore,
} from '@/features/editor/deps/timeline-store'
import { ProjectNameEditor } from '../project-name-editor'
import { SendBackButton } from '../send-back-button'
import { UnsavedChangesDialog } from '../unsaved-changes-dialog'

const ICON_BUTTON = 'h-11 w-11 shrink-0'

interface PhoneTopBarProps {
  project: { id: string; name: string }
  onSave: () => Promise<void>
  onExport: () => void
}

/** The phone layout's top bar: leave, the project, undo, redo, save and export. */
export function PhoneTopBar({ project, onSave, onExport }: PhoneTopBarProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const embedded = useEmbeddedMode()
  const canUndo = useTimelineCommandStore((s) => s.canUndo)
  const canRedo = useTimelineCommandStore((s) => s.canRedo)
  const isDirty = useTimelineSettingsStore((s) => s.isDirty)
  const [isSaving, setIsSaving] = useState(false)
  const [leaving, setLeaving] = useState(false)

  const save = async () => {
    setIsSaving(true)
    try {
      await onSave()
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div
      role="toolbar"
      aria-label={t('toolbar.ariaLabel')}
      className="panel-header flex h-12 shrink-0 items-center border-b border-border px-0.5"
    >
      {!embedded && (
        <>
          <Button
            variant="ghost"
            size="icon"
            className={ICON_BUTTON}
            aria-label={t('toolbar.backToProjectsAria')}
            onClick={() => {
              if (useTimelineSettingsStore.getState().isDirty) setLeaving(true)
              else void navigate({ to: '/projects' })
            }}
          >
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <UnsavedChangesDialog
            open={leaving}
            onOpenChange={setLeaving}
            onSave={onSave}
            projectName={project.name}
          />
        </>
      )}

      <div className="min-w-0 flex-1 px-1.5" data-phone-project-name>
        <ProjectNameEditor project={project} />
      </div>

      <Button
        variant="ghost"
        size="icon"
        className={ICON_BUTTON}
        disabled={!canUndo}
        aria-label={t('timeline.header.undo')}
        onClick={() => useTimelineCommandStore.getState().undo()}
      >
        <Undo2 className="h-5 w-5" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className={ICON_BUTTON}
        disabled={!canRedo}
        aria-label={t('timeline.header.redo')}
        onClick={() => useTimelineCommandStore.getState().redo()}
      >
        <Redo2 className="h-5 w-5" />
      </Button>
      <PhoneStudioToggle className={ICON_BUTTON} />
      {!embedded && (
        <Button
          variant="ghost"
          size="icon"
          className={`relative ${ICON_BUTTON}`}
          disabled={isSaving}
          aria-label={t('toolbar.saveAria')}
          onClick={() => void save().catch(() => {})}
        >
          {isSaving ? <Loader2 className="h-5 w-5 animate-spin" /> : <Save className="h-5 w-5" />}
          {isDirty && !isSaving && (
            <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-primary" />
          )}
        </Button>
      )}
      <Button
        variant={embedded ? 'ghost' : 'default'}
        size="icon"
        className={ICON_BUTTON}
        aria-label={t('toolbar.export')}
        onClick={onExport}
      >
        <Download className="h-5 w-5" />
      </Button>
      {embedded && <SendBackButton className="ml-0.5 h-11 shrink-0 px-2.5" />}
    </div>
  )
}
