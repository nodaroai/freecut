import { usePlaybackStore } from '@/shared/state/playback'
import {
  useCompositionsStore,
  useItemsStore,
  useKeyframesStore,
  useMarkersStore,
  useSequencesStore,
  useTimelineSettingsStore,
  useTransitionsStore,
} from '../deps/timeline-contract'
import { useProjectStore } from '../deps/projects-contract'

/**
 * A counter that rises in the same tick as any change to the timeline's
 * content, so a parent can apply an edit only if nothing changed since it read
 * the timeline (NODARO_APPLY_OPS `expectRevision`).
 *
 * Content is what an undo entry restores, less the view: items and tracks,
 * transitions, keyframes, markers and the in/out range, compositions and the
 * timeline tabs, the frame rate, the audio bus, and the project canvas. The
 * playhead, scroll, zoom, snapping, selection and the media library never move
 * it. It is not the cloud-project revision (debounced, and restarted per
 * project): it only ever rises, from 0 when the editor loads.
 */
let revision = 0
let watching = false

interface Watchable<S> {
  getState: () => S
  subscribe: (listener: (state: S, previous: S) => void) => () => void
}

/** Rise whenever one of `keys` of the store takes another value (by identity). */
function watchFields<S>(store: Watchable<S>, keys: readonly (keyof S)[]): void {
  store.subscribe((state, previous) => {
    if (keys.some((key) => state[key] !== previous[key])) revision += 1
  })
}

type Project = ReturnType<typeof useProjectStore.getState>['currentProject']

/** The open project and its canvas, compared by value: a save gives the project a new identity. */
function canvasOf(project: Project): string {
  if (!project) return ''
  const { width, height, fps, backgroundColor } = project.metadata
  return [project.id, width, height, fps, backgroundColor ?? '#000000'].join('|')
}

function watchContent(): void {
  if (watching) return
  watching = true
  watchFields(useItemsStore, ['items', 'tracks'])
  watchFields(useTransitionsStore, ['transitions'])
  watchFields(useKeyframesStore, ['keyframes'])
  watchFields(useMarkersStore, ['markers', 'inPoint', 'outPoint'])
  watchFields(useCompositionsStore, ['compositions'])
  watchFields(useSequencesStore, ['topLevelSequenceIds'])
  watchFields(useTimelineSettingsStore, ['fps'])
  watchFields(usePlaybackStore, ['busAudioEq', 'masterBusDb'])
  useProjectStore.subscribe((state, previous) => {
    if (canvasOf(state.currentProject) !== canvasOf(previous.currentProject)) revision += 1
  })
}

/** The timeline's revision now. The first read starts the count. */
export function getTimelineRevision(): number {
  watchContent()
  return revision
}
