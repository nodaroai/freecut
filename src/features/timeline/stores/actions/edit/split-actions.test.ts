import { beforeEach, describe, expect, it } from 'vite-plus/test'
import type { VideoItem } from '@/types/timeline'
import { useEditorStore } from '@/shared/state/editor'
import { useItemsStore } from '../../items-store'
import { useTimelineCommandStore } from '../../timeline-command-store'
import { splitAllItemsAtFrame } from './split-actions'

const clip = (id: string, trackId: string): VideoItem => ({
  id,
  type: 'video',
  trackId,
  from: 0,
  durationInFrames: 60,
  label: id,
  src: `${id}.mp4`,
})

describe('splitAllItemsAtFrame', () => {
  beforeEach(() => {
    useTimelineCommandStore.getState().clearHistory()
    useItemsStore.getState().setItems([clip('a', 't1'), clip('b', 't2'), clip('c', 't3')])
  })

  it('splits only the given clips, in one undo step', () => {
    expect(splitAllItemsAtFrame(30, ['a', 'b'])).toBe(2)
    const { items } = useItemsStore.getState()
    expect(items).toHaveLength(5)
    expect(items.find((item) => item.id === 'c')?.durationInFrames).toBe(60)
    useTimelineCommandStore.getState().undo()
    expect(useItemsStore.getState().items).toHaveLength(3)
  })

  it('splits each linked clip it was given while linked selection is off', () => {
    const linked = [clip('a', 't1'), clip('b', 't2')].map((item) => ({
      ...item,
      linkedGroupId: 'g',
    }))
    useItemsStore.getState().setItems(linked)
    useEditorStore.getState().setLinkedSelectionEnabled(false)
    expect(splitAllItemsAtFrame(30, ['a', 'b'])).toBe(2)
    expect(useItemsStore.getState().items).toHaveLength(4)
    useEditorStore.getState().setLinkedSelectionEnabled(true)
  })

  it('splits every clip under the frame when none are named', () => {
    expect(splitAllItemsAtFrame(30)).toBe(3)
  })
})
