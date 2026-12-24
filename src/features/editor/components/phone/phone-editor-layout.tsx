import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type LazyExoticComponent,
  Suspense,
} from 'react'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal, Settings2, type LucideIcon } from 'lucide-react'
import { ErrorBoundary } from '@/components/error-boundary'
import { PhoneStudioSlot, usePhoneStudioSide } from '@/features/editor/deps/embedded-contract'
import { useItemsStore } from '@/features/editor/deps/timeline-store'
import { useEditorStore } from '@/shared/state/editor'
import { usePhoneLayoutPage, usePhoneSideways } from '@/shared/ui/phone-layout'
import { InteractionLockRegion } from '../interaction-lock-region'
import { MediaSidebar } from '../media-sidebar'
import { MEDIA_SIDEBAR_TABS } from '../media-sidebar-tabs'
import { PreviewArea } from '../preview-area'
import { PropertiesSidebar } from '../properties-sidebar'
import { usePhoneBack } from '@/shared/ui/phone-back'
import { PhoneMorePanel } from './phone-more-panel'
import { PhoneSheet } from './phone-sheet'
import { PhoneTopBar } from './phone-top-bar'

type Panel = 'library' | 'properties' | 'more'

/** Panels browsed for something to add, not tuned against the preview. */
const BROWSED_TABS = new Set(['media', 'lottie'])

/** Panels a tap adds a clip from: they make way for the timeline once it lands. */
const ADDING_TABS = new Set(['media', 'text', 'shapes', 'effects', 'lottie'])

interface PhoneEditorLayoutProps {
  project: { id: string; name: string; width: number; height: number; fps: number }
  Timeline: LazyExoticComponent<ComponentType<{ duration: number; onOpenProperties?: () => void }>>
  timelineDuration: number
  /** A mask or a path is being drawn on the preview: everything else waits. */
  locked: boolean
  onSave: () => Promise<void>
  onExport: () => void
  onExportBundle: () => void
  onOpenRenderQueue: () => void
  renderQueueCount: number
}

/**
 * The editor on a phone: the preview, the transport under it, the timeline, and
 * one row at the bottom that opens every other panel as a sheet over the
 * timeline. The panels, the stores and the timeline are the desktop's own.
 */
export function PhoneEditorLayout({
  project,
  Timeline,
  timelineDuration,
  locked,
  onSave,
  onExport,
  onExportBundle,
  onOpenRenderQueue,
  renderQueueCount,
}: PhoneEditorLayoutProps) {
  const { t } = useTranslation()
  usePhoneLayoutPage(true)
  const sideways = usePhoneSideways()
  const activeTab = useEditorStore((s) => s.activeTab)
  const setActiveTab = useEditorStore((s) => s.setActiveTab)
  const workspace = useEditorStore((s) => s.workspace)
  const setWorkspace = useEditorStore((s) => s.setWorkspace)
  const [panel, setPanel] = useState<Panel | null>(null)
  // Panels are built on first use and then kept, so they hold their state.
  const [opened, setOpened] = useState<ReadonlySet<Panel>>(new Set())

  const { sideOpen, closeSide } = usePhoneStudioSide()

  const openPanel = useCallback(
    (next: Panel) => {
      setOpened((current) => (current.has(next) ? current : new Set(current).add(next)))
      setPanel(next)
      // The parent's panel covers the same area.
      closeSide()
    },
    [closeSide],
  )
  const closePanel = useCallback(() => setPanel(null), [])
  const openProperties = useCallback(() => openPanel('properties'), [openPanel])

  // The Color and Motion workspaces are laid out for a wide screen only: Edit
  // stands in while the window is narrow, and the one chosen comes back after.
  const chosenWorkspace = useRef(workspace)
  useEffect(() => {
    if (workspace === 'edit') return
    chosenWorkspace.current = workspace
    setWorkspace('edit', { remember: false })
  }, [setWorkspace, workspace])
  useLayoutEffect(() => () => setWorkspace(chosenWorkspace.current), [setWorkspace])

  // Drawing happens on the preview, with its own controls under it.
  const shownPanel = locked ? null : panel
  // The panel in view, for the row: a sheet under the parent's panel is not.
  const visiblePanel = sideOpen ? null : shownPanel
  usePhoneBack(shownPanel !== null, closePanel)

  useEffect(() => {
    if (shownPanel !== 'library' || !ADDING_TABS.has(activeTab)) return
    let count = useItemsStore.getState().items.length
    return useItemsStore.subscribe((state) => {
      const next = state.items.length
      if (next > count) setPanel(null)
      count = next
    })
  }, [activeTab, shownPanel])

  const libraryTab = MEDIA_SIDEBAR_TABS.find((tab) => tab.id === activeTab)

  return (
    <div data-phone-editor data-sideways={sideways ? 'true' : undefined} className="phone-editor">
      <InteractionLockRegion locked={locked} className="shrink-0">
        <PhoneTopBar project={project} onSave={onSave} onExport={onExport} />
      </InteractionLockRegion>

      <div className="phone-work">
        <div className="phone-preview flex min-h-0 min-w-0">
          <ErrorBoundary level="feature">
            <PreviewArea project={project} />
          </ErrorBoundary>
        </div>
        <InteractionLockRegion locked={locked} className="phone-timeline min-w-0">
          <ErrorBoundary level="feature">
            <Suspense fallback={null}>
              <Timeline duration={timelineDuration} onOpenProperties={openProperties} />
            </Suspense>
          </ErrorBoundary>
        </InteractionLockRegion>

        <PhoneSheet
          open={shownPanel === 'library'}
          title={t(libraryTab?.labelKey ?? 'editor.mediaSidebar.media')}
          startsExpanded={BROWSED_TABS.has(activeTab)}
          onClose={closePanel}
        >
          {opened.has('library') && (
            <ErrorBoundary level="feature">
              <MediaSidebar surface="sheet" />
            </ErrorBoundary>
          )}
        </PhoneSheet>
        <PhoneSheet
          open={shownPanel === 'properties'}
          title={t('editor.propertiesSidebar.title')}
          onClose={closePanel}
        >
          {opened.has('properties') && (
            <ErrorBoundary level="feature">
              <PropertiesSidebar surface="sheet" />
            </ErrorBoundary>
          )}
        </PhoneSheet>
        <PhoneSheet open={shownPanel === 'more'} title={t('phone.more')} onClose={closePanel}>
          <PhoneMorePanel
            onExportBundle={onExportBundle}
            onOpenRenderQueue={onOpenRenderQueue}
            renderQueueCount={renderQueueCount}
          />
        </PhoneSheet>
        <PhoneStudioSlot />
      </div>

      <InteractionLockRegion locked={locked} className="shrink-0">
        <nav aria-label={t('phone.panels')} className="phone-panels panel-header">
          {MEDIA_SIDEBAR_TABS.map(({ id, icon, labelKey }) => {
            const active = visiblePanel === 'library' && activeTab === id
            return (
              <PanelButton
                key={id}
                icon={icon}
                label={t(labelKey)}
                active={active}
                presenceTarget={`rail.${id}`}
                onClick={() => {
                  if (active) return closePanel()
                  setActiveTab(id)
                  openPanel('library')
                }}
              />
            )
          })}
          <PanelButton
            icon={Settings2}
            label={t('editor.propertiesSidebar.title')}
            active={visiblePanel === 'properties'}
            onClick={() => (visiblePanel === 'properties' ? closePanel() : openProperties())}
          />
          <PanelButton
            icon={MoreHorizontal}
            label={t('phone.more')}
            active={visiblePanel === 'more'}
            onClick={() => (visiblePanel === 'more' ? closePanel() : openPanel('more'))}
          />
        </nav>
      </InteractionLockRegion>
    </div>
  )
}

function PanelButton({
  icon: Icon,
  label,
  active,
  presenceTarget,
  onClick,
}: {
  icon: LucideIcon
  label: string
  active: boolean
  presenceTarget?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      data-presence-target={presenceTarget}
      onClick={onClick}
      className={`phone-panel-button ${active ? 'text-primary' : 'text-muted-foreground'}`}
    >
      <Icon className="h-5 w-5 shrink-0" />
      <span className="whitespace-nowrap text-xs leading-none">{label}</span>
    </button>
  )
}
