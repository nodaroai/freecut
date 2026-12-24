import {
  Blend,
  Captions,
  Film,
  Layers,
  Pentagon,
  Sticker,
  Type,
  WandSparkles,
  type LucideIcon,
} from 'lucide-react'
import type { useEditorStore } from '@/shared/state/editor'

type SidebarTab = ReturnType<typeof useEditorStore.getState>['activeTab']

/** The media sidebar's panels, in the order its rail and the phone's bottom row show them. */
export const MEDIA_SIDEBAR_TABS: ReadonlyArray<{
  id: SidebarTab
  icon: LucideIcon
  labelKey: string
}> = [
  { id: 'media', icon: Film, labelKey: 'editor.mediaSidebar.media' },
  { id: 'text', icon: Type, labelKey: 'editor.mediaSidebar.text' },
  { id: 'shapes', icon: Pentagon, labelKey: 'editor.mediaSidebar.shapes' },
  { id: 'effects', icon: Layers, labelKey: 'editor.mediaSidebar.effects' },
  { id: 'transitions', icon: Blend, labelKey: 'editor.mediaSidebar.transitions' },
  { id: 'lottie', icon: Sticker, labelKey: 'lottieBrowser.tabLabel' },
  { id: 'transcript', icon: Captions, labelKey: 'transcript.tabLabel' },
  { id: 'ai', icon: WandSparkles, labelKey: 'editor.mediaSidebar.ai' },
]
