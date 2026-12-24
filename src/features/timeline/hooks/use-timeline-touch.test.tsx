import { useRef } from 'react'
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { useTimelineTouch } from './use-timeline-touch'

const events: string[] = []
const onPinch = vi.fn()

function Harness() {
  const ref = useRef<HTMLDivElement>(null)
  useTimelineTouch(ref, onPinch)
  const log = (part: string) => ({
    onMouseDown: () => events.push(`${part} down`),
    onClick: () => events.push(`${part} click`),
    onContextMenu: () => events.push(`${part} menu`),
  })
  return (
    <div ref={ref}>
      <div data-testid="clip" data-timeline-item data-item-id="a" data-selected {...log('clip')} />
      <div data-testid="other" data-timeline-item data-item-id="b" {...log('other')} />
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
  return { clip, other }
}

describe('useTimelineTouch', () => {
  beforeEach(() => {
    events.length = 0
    onPinch.mockClear()
    vi.useFakeTimers()
    setPhone(true)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('clicks what is tapped', () => {
    const { other } = setup()
    touch(other, [at(450, 120)])
    expect(events).toEqual(['other click'])
  })

  it('drags a selected clip and leaves a drag on any other to the scroll', () => {
    const { clip, other } = setup()
    touch(clip, [at(200, 120), at(230, 120)])
    touch(other, [at(450, 120), at(480, 120)])
    expect(events).toEqual(['clip down'])
  })

  it('opens the menu of a clip held still, and reads nothing into the lift', () => {
    const { other } = setup()
    fireEvent.touchStart(other, { touches: [at(450, 120)] })
    act(() => vi.advanceTimersByTime(600))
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
