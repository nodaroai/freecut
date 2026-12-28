import { describe, expect, it } from 'vite-plus/test'
import { getPinch, resolveTouchClipPart } from './timeline-touch-target'

const wide = { left: 100, right: 300, top: 10, bottom: 70 }

describe('resolveTouchClipPart', () => {
  it('gives each edge a 44 px target and the rest to the body', () => {
    expect(resolveTouchClipPart(wide, 78, 40)).toBe('start')
    expect(resolveTouchClipPart(wide, 122, 40)).toBe('start')
    expect(resolveTouchClipPart(wide, 123, 40)).toBe('body')
    expect(resolveTouchClipPart(wide, 277, 40)).toBe('body')
    expect(resolveTouchClipPart(wide, 322, 40)).toBe('end')
    expect(resolveTouchClipPart(wide, 323, 40)).toBeNull()
  })

  it('leaves a narrow clip a body to drag', () => {
    const narrow = { ...wide, right: 130 }
    expect(resolveTouchClipPart(narrow, 105, 40)).toBe('start')
    expect(resolveTouchClipPart(narrow, 115, 40)).toBe('body')
    expect(resolveTouchClipPart(narrow, 125, 40)).toBe('end')
  })

  it('ignores a finger on another row', () => {
    expect(resolveTouchClipPart(wide, 100, 71)).toBeNull()
  })
})

describe('getPinch', () => {
  it('reports the distance and the middle of two fingers', () => {
    expect(getPinch({ clientX: 10, clientY: 0 }, { clientX: 40, clientY: 40 })).toEqual({
      distance: 50,
      centerX: 25,
    })
  })
})
