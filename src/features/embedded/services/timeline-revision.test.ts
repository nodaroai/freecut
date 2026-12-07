import { beforeEach, describe, expect, it } from 'vitest'

// The revision watches the real stores here, so a store that changes for
// something other than content (a selection kept in a content store, say)
// would show up as a spurious rise.
import { usePlaybackStore } from '@/shared/state/playback'
import { useSelectionStore } from '@/shared/state/selection'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'
import {
  useCompositionsStore,
  useItemsStore,
  useKeyframesStore,
  useMarkersStore,
  useSequencesStore,
  useTimelineCommandStore,
  useTimelineSettingsStore,
  useTimelineViewportStore,
  useTransitionsStore,
} from '../deps/timeline-contract'
import { useProjectStore } from '../deps/projects-contract'
import { getTimelineRevision } from './timeline-revision'

const track = (id: string): TimelineTrack =>
  ({ id, name: id, kind: 'video', order: 0, items: [] }) as unknown as TimelineTrack
const clip = (id: string, from = 0): TimelineItem =>
  ({
    id,
    type: 'video',
    trackId: 'v1',
    from,
    durationInFrames: 30,
    label: id,
    mediaId: 'm1',
  }) as unknown as TimelineItem

const project = (width: number, backgroundColor = '#000000') =>
  ({
    id: 'p1',
    name: 'Cut',
    metadata: { width, height: 1080, fps: 30, backgroundColor },
  }) as unknown as NonNullable<ReturnType<typeof useProjectStore.getState>['currentProject']>

/** How far the revision moved while `change` ran. */
function rise(change: () => void): number {
  const before = getTimelineRevision()
  change()
  return getTimelineRevision() - before
}

beforeEach(() => {
  useItemsStore.getState().setTracks([track('v1')])
  useItemsStore.getState().setItems([clip('a')])
  useProjectStore.setState({ currentProject: project(1920) })
  getTimelineRevision()
})

describe('timeline revision', () => {
  it('rises once per content change (items, tracks, transitions, keyframes, markers, compositions and edits inside one, canvas)', () => {
    const changes: Record<string, () => void> = {
      items: () => useItemsStore.getState().setItems([clip('a'), clip('b', 30)]),
      tracks: () => useItemsStore.getState().setTracks([track('v1'), track('v2')]),
      transitions: () =>
        useTransitionsStore.getState().setTransitions([
          {
            id: 't1',
            type: 'crossfade',
            leftClipId: 'a',
            rightClipId: 'b',
            trackId: 'v1',
            durationInFrames: 10,
          } as never,
        ]),
      keyframes: () =>
        useKeyframesStore.getState().setKeyframes([{ itemId: 'a', properties: [] } as never]),
      markers: () =>
        useMarkersStore.getState().setMarkers([{ id: 'mk', frame: 12, color: '#ff0000' }]),
      'in point': () => useMarkersStore.getState().setInPoint(5),
      compositions: () =>
        useCompositionsStore.getState().setCompositions([
          {
            id: 'c1',
            name: 'Seq',
            items: [],
            tracks: [],
            transitions: [],
            keyframes: [],
            fps: 30,
            width: 1920,
            height: 1080,
            durationInFrames: 0,
          },
        ]),
      'nested composition edit': () =>
        useCompositionsStore
          .getState()
          .updateComposition('c1', { items: [clip('n')], durationInFrames: 30 }),
      sequences: () => useSequencesStore.getState().setTopLevelSequenceIds(['c1']),
      'frame rate': () => useTimelineSettingsStore.getState().setFps(25),
      canvas: () => useProjectStore.setState({ currentProject: project(1080) }),
      background: () => useProjectStore.setState({ currentProject: project(1080, '#ffffff') }),
      'master bus': () => usePlaybackStore.getState().setMasterBusDb(-3),
    }

    for (const [name, change] of Object.entries(changes)) {
      expect(rise(change), name).toBe(1)
    }
  })

  it('does not move for the playhead, scroll, zoom, snapping or selection', () => {
    const others: Record<string, () => void> = {
      playhead: () => usePlaybackStore.getState().setCurrentFrame(42),
      scroll: () => useTimelineSettingsStore.getState().setScrollPosition(300),
      viewport: () =>
        useTimelineViewportStore.getState().setViewportImmediate({
          scrollLeft: 120,
          scrollTop: 0,
          viewportWidth: 800,
          viewportHeight: 200,
        }),
      'zoom and selection kept per sequence': () =>
        useSequencesStore.setState({
          sequenceViewById: {
            c1: { currentFrame: 3, zoomLevel: 2, scrollPosition: 40, selectedItemIds: ['a'] },
          },
        }),
      snapping: () => useTimelineSettingsStore.getState().setSnapEnabled(false),
      selection: () => useSelectionStore.getState().selectItems(['a']),
      // A save gives the project a new identity with the same canvas.
      'a project save': () =>
        useProjectStore.setState({
          currentProject: { ...useProjectStore.getState().currentProject!, updatedAt: 99 },
        }),
    }

    for (const [name, change] of Object.entries(others)) {
      expect(rise(change), name).toBe(0)
    }
  })

  it('rises on undo and redo', () => {
    const history = useTimelineCommandStore.getState()
    history.clearHistory()
    history.execute({ type: 'ADD_ITEM' }, () =>
      useItemsStore.getState().setItems([clip('a'), clip('c', 60)]),
    )

    expect(rise(() => useTimelineCommandStore.getState().undo())).toBeGreaterThan(0)
    expect(rise(() => useTimelineCommandStore.getState().redo())).toBeGreaterThan(0)
  })

  it('is read synchronously, with no debounce', () => {
    const before = getTimelineRevision()
    useItemsStore.getState().setItems([clip('d')])
    const between = getTimelineRevision()
    useItemsStore.getState().setItems([clip('e')])

    expect(between).toBe(before + 1)
    expect(getTimelineRevision()).toBe(before + 2)
  })
})
