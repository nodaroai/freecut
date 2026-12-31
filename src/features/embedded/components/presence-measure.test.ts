import { describe, expect, it } from 'vitest'
import { cursorPoint, highlightBox, spanBox, type Measured } from './presence-measure'

const TIMELINE = { left: 200, top: 400, width: 1000, height: 300 }
/** The picture tracks' own section: it scrolls under the ruler, above the sound tracks. */
const SECTION = { left: 200, top: 440, width: 1000, height: 100 }

/** One track with one item, its top at `top`; 10 px per frame from the timeline's left edge. */
const scrolledTo = (top: number): Measured => {
  const box = { left: 300, top, width: 400, height: 40 }
  return {
    timelineBox: TIMELINE,
    itemBox: () => box,
    trackBox: () => ({ ...box, left: 200, width: 5000 }),
    itemView: () => SECTION,
    trackView: () => SECTION,
    frameX: (frame) => 200 + frame * 10,
    previewBox: null,
  }
}
const highlight = { id: 'h', color: '#0d9488', item: 'i' }
const cursor = { id: 'c', name: 'C', color: '#0d9488' }

describe('what a collaborator points at stays inside the tracks on screen', () => {
  it('tints a whole item in view', () => {
    expect(highlightBox(highlight, scrolledTo(450))).toEqual({
      left: 300,
      top: 450,
      width: 400,
      height: 40,
    })
  })

  it('tints only the part of an item that shows under the ruler', () => {
    expect(highlightBox(highlight, scrolledTo(420))).toEqual({
      left: 300,
      top: 440,
      width: 400,
      height: 20,
    })
  })

  it('tints nothing for an item or a span scrolled out of view', () => {
    for (const top of [380, 560]) {
      expect(highlightBox(highlight, scrolledTo(top))).toBeNull()
      expect(spanBox('t', 0, 50, scrolledTo(top))).toBeNull()
    }
  })

  it('keeps a cursor at the edge of the tracks while its place is scrolled away', () => {
    expect(cursorPoint({ ...cursor, item: 'i' }, scrolledTo(300))?.y).toBe(440)
    expect(cursorPoint({ ...cursor, frame: 5, trackId: 't' }, scrolledTo(700))?.y).toBe(540)
    expect(cursorPoint({ ...cursor, item: 'i' }, scrolledTo(450))?.y).toBe(470)
  })
})
