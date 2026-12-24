import { useRef } from 'react'
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import type { VideoItem } from '@/types/timeline'
import { useSelectionStore } from '@/shared/state/selection'
import { useItemsStore } from '../stores/items-store'
import { usePhoneMultiSelectStore } from '../stores/phone-multi-select-store'
import { useTimelineTouch } from './use-timeline-touch'

const events: string[] = []
const onPinch = vi.fn()

function Harness() {
  const ref = useRef<HTMLDivElement>(null)
  useTimelineTouch(ref, onPinch)
  const log = (part: string) => ({
    onMouseDown: () => events.push(`${part} down`),
    onClick: (event: { ctrlKey: boolean }) =>
      events.push(`${part} ${event.ctrlKey ? 'ctrl ' : ''}click`),
    onContextMenu: () => events.push(`${part} menu`),
  })
  return (
    <div ref={ref}>
      <div data-testid="clip" data-timeline-item data-item-id="a" data-selected {...log('clip')}>
        <div data-trim-handle="end" {...log('trim')} />
      </div>
      <div data-testid="other" data-timeline-item data-item-id="b" {...log('other')}>
        <button type="button" aria-label="volume" {...log('volume')} />
      </div>
      <div data-testid="empty" {...log('empty')} />
    </div>
  )
}

const at = (clientX: number, clientY: number, identifier = 0) => ({ identifier, clientX, clientY })

function touch(element: Element, path: Array<{ clientX: number; clientY: number }>) {
  fireEvent.touchStart(element, { touches: [path[0]!] })
  for (const point of path.slice(1)) fireEvent.touchMove(element, { touches: [point] })
  fireEvent.touchEnd(element, { touches: [], changedTouches: [path.at(-1)!] })
}

function setPhone(matches: boolean) {
  vi.stubGlobal('matchMedia', () => ({
    matches,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

function setup() {
  const view = render(<Harness />)
  const clip = view.getByTestId('clip')
  const other = view.getByTestId('other')
  clip.getBoundingClientRect = () => new DOMRect(100, 100, 200, 60)
  other.getBoundingClientRect = () => new DOMRect(400, 100, 200, 60)
  return { clip, other, empty: view.getByTestId('empty') }
}

const clipItem = (id: string, from: number): VideoItem => ({
  id,
  type: 'video',
  trackId: 'track-1',
  from,
  durationInFrames: 60,
  label: id,
  src: `${id}.mp4`,
})

/** Hold a finger on `element` until it has picked the clip up. */
function hold(element: Element, x: number) {
  fireEvent.touchStart(element, { touches: [at(x, 120)] })
  act(() => vi.advanceTimersByTime(600))
}

describe('useTimelineTouch', () => {
  beforeEach(() => {
    events.length = 0
    onPinch.mockClear()
    vi.useFakeTimers()
    setPhone(true)
    useItemsStore.getState().setItems([clipItem('a', 0), clipItem('b', 100)])
    useSelectionStore.getState().selectItems(['a'])
  })
  afterEach(() => {
    usePhoneMultiSelectStore.getState().setActive(false)
    useSelectionStore.getState().clearSelection()
    useItemsStore.getState().setItems([])
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('clicks what is tapped', () => {
    const { other } = setup()
    touch(other, [at(450, 120)])
    expect(events).toEqual(['other click'])
  })

  it('leaves a drag to the scroll, over a selected clip too', () => {
    const { clip, other } = setup()
    touch(clip, [at(200, 120), at(230, 120)])
    touch(other, [at(450, 120), at(480, 120)])
    expect(events).toEqual([])
  })

  it("trims from a selected clip's edge at once", () => {
    const { clip } = setup()
    touch(clip, [at(297, 120), at(270, 120)])
    expect(events[0]).toBe('trim down')
  })

  it('lifts a held clip, then moves it with the finger', () => {
    const { clip } = setup()
    hold(clip, 200)
    expect(clip.hasAttribute('data-touch-lifted')).toBe(true)
    expect(events).toEqual([])
    fireEvent.touchMove(clip, { touches: [at(230, 120)] })
    expect(events).toEqual(['clip down'])
    fireEvent.touchEnd(clip, { touches: [], changedTouches: [at(230, 120)] })
    expect(clip.hasAttribute('data-touch-lifted')).toBe(false)
    expect(events).toEqual(['clip down'])
  })

  it('takes a tap on a control drawn on a clip as the clip while selecting more', () => {
    const { other } = setup()
    usePhoneMultiSelectStore.getState().setActive(true)
    touch(other.querySelector('button')!, [at(450, 120)])
    expect(events).toEqual(['other ctrl click'])
  })

  it('adds to the selection with a tap while selecting more', () => {
    const { other, empty } = setup()
    usePhoneMultiSelectStore.getState().setActive(true)
    touch(other, [at(450, 120)])
    touch(empty, [at(700, 120)])
    expect(events).toEqual(['other ctrl click'])
  })

  it('opens the menu of a clip held still, once it is let go', () => {
    const { other } = setup()
    hold(other, 450)
    expect(events).toEqual([])
    fireEvent.touchEnd(other, { touches: [], changedTouches: [at(450, 120)] })
    expect(events).toEqual(['other menu'])
  })

  it('zooms by how far two fingers spread, around their middle', () => {
    const { clip } = setup()
    fireEvent.touchStart(clip, { touches: [at(100, 120), at(200, 120, 1)] })
    fireEvent.touchMove(clip, { touches: [at(50, 120), at(250, 120, 1)] })
    fireEvent.touchEnd(clip, { touches: [] })
    expect(onPinch).toHaveBeenCalledExactlyOnceWith(150, 2)
    expect(events).toEqual([])
  })

  it('does nothing outside the phone layout', () => {
    setPhone(false)
    const { clip } = setup()
    touch(clip, [at(200, 120), at(230, 120)])
    expect(events).toEqual([])
  })
})
