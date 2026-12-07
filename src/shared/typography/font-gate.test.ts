import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./font-loader', () => ({ ensureFontsLoaded: vi.fn(async () => {}) }))

import { awaitFontsApplied, loadFontsForRender } from './font-gate'
import { ensureFontsLoaded } from './font-loader'

// A canvas whose text measures like the generic fallback until a family is
// "applied", which happens after a set number of measurements of it.
function stubMeasuringCanvas(appliedAfter: Record<string, number>) {
  const seen = new Map<string, number>()
  let font = ''
  const ctx = {
    set font(value: string) {
      font = value
    },
    get font() {
      return font
    },
    measureText() {
      const family = /"([^"]+)"/.exec(font)?.[1]
      const generic = font.includes('monospace') ? 600 : 500
      if (!family) return { width: generic }
      const count = (seen.get(family) ?? 0) + 1
      seen.set(family, count)
      const after = appliedAfter[family]
      return { width: after !== undefined && count > after ? 550 : generic }
    },
  }
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
    tag === 'canvas'
      ? ({ getContext: () => ctx } as unknown as HTMLCanvasElement)
      : create(tag)) as typeof document.createElement)
}

describe('the font gate', () => {
  beforeEach(() => vi.mocked(ensureFontsLoaded).mockClear())
  afterEach(() => vi.restoreAllMocks())

  it('waits until each family measures unlike both generics, twice in a row', async () => {
    stubMeasuringCanvas({ Inter: 6 })
    expect(await awaitFontsApplied(['Inter'], [400], 2000)).toEqual([])
  })

  it('names each family and weight that never applies within the budget', async () => {
    stubMeasuringCanvas({ Inter: 0 })
    expect(await awaitFontsApplied(['"Inter"', 'Missing Sans'], [400, 700], 150)).toEqual([
      'Missing Sans:400',
      'Missing Sans:700',
    ])
  })

  it('loads the families first, then answers what is still not applied', async () => {
    stubMeasuringCanvas({})
    expect(await loadFontsForRender(['Bebas Neue'], 100)).toEqual(
      expect.arrayContaining(['Bebas Neue:400', 'Bebas Neue:800']),
    )
    expect(ensureFontsLoaded).toHaveBeenCalledWith(['Bebas Neue'], [400, 500, 600, 700, 800])
  })

  it('has nothing to wait for without text', async () => {
    expect(await loadFontsForRender([])).toEqual([])
  })
})
