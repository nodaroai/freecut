import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./font-loader', () => ({ ensureFontsLoaded: vi.fn(async () => {}) }))

import { awaitFontsApplied, loadFontsForRender } from './font-gate'
import { ensureFontsLoaded } from './font-loader'

// A canvas whose text measures like the generic fallback until a family is
// "applied", which happens after a set number of measurements of it.
function stubMeasuringCanvas(
  appliedAfter: Record<string, number>,
  appliedNow: (family: string) => boolean = () => false,
) {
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
      const applied = (after !== undefined && count > after) || appliedNow(family)
      return { width: applied ? 550 : generic }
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
    expect(await loadFontsForRender(['Bebas Neue'], { timeoutMs: 100 })).toEqual(
      expect.arrayContaining(['Bebas Neue:400', 'Bebas Neue:800']),
    )
    expect(ensureFontsLoaded).toHaveBeenCalledWith(['Bebas Neue'], [400, 500, 600, 700, 800])
  })

  it('checks every family and weight in the same passes: one wait between passes', async () => {
    const applied = { Inter: 0, Lora: 0, 'Bebas Neue': 0 }
    stubMeasuringCanvas(applied)
    const timers = vi.spyOn(globalThis, 'setTimeout')

    expect(await awaitFontsApplied(Object.keys(applied), [400, 500, 600, 700, 800], 2000)).toEqual(
      [],
    )
    // Fifteen faces, two passes, one wait: a hidden tab's slow timers are paid once.
    expect(timers.mock.calls.filter(([, ms]) => ms === 60)).toHaveLength(1)
  })

  it('a face measured applied only once when the budget runs out is still named', async () => {
    // "Late" falls back until the budget is spent, then measures applied once:
    // one pass is not two in a row, so the raster path may still be behind.
    const start = Date.now()
    stubMeasuringCanvas({}, (family) => family === 'Late' && Date.now() - start >= 100)
    expect(await awaitFontsApplied(['Late'], [400], 100)).toEqual(['Late:400'])
  })

  it('with a settle per face, checks one face at a time and waits that long for each', async () => {
    // The headless harness's gate: every face waits its own settle between its
    // two passes, and the page's other font loads are not waited on.
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: new Promise(() => {}) },
    })
    const applied = { Inter: 0, Lora: 0 }
    stubMeasuringCanvas(applied)
    const timers = vi.spyOn(globalThis, 'setTimeout')
    try {
      expect(
        await awaitFontsApplied(Object.keys(applied), [400, 700], 2000, { minSettlePerFaceMs: 60 }),
      ).toEqual([])
    } finally {
      delete (document as unknown as { fonts?: unknown }).fonts
    }
    expect(
      timers.mock.calls.map(([, ms]) => ms).filter((ms) => ms !== 0 && ms !== undefined),
    ).toEqual([60, 60, 60, 60])
  })

  it('with a settle per face, the budget is shared: a face reached after it is spent is named', async () => {
    stubMeasuringCanvas({ Inter: 0 })
    expect(
      await awaitFontsApplied(['Missing Sans', 'Inter'], [400], 150, { minSettlePerFaceMs: 60 }),
    ).toEqual(['Missing Sans:400', 'Inter:400'])
  })

  it('does not let font loads elsewhere in the page hold it up', async () => {
    // The page is loading some other font that never settles: fonts.ready stays pending.
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: new Promise(() => {}) },
    })
    stubMeasuringCanvas({ Inter: 0 })
    const start = Date.now()
    try {
      expect(await awaitFontsApplied(['Inter'], [400], 5000)).toEqual([])
    } finally {
      delete (document as unknown as { fonts?: unknown }).fonts
    }
    expect(Date.now() - start).toBeLessThan(1000)
  })

  it('has nothing to wait for without text', async () => {
    expect(await loadFontsForRender([])).toEqual([])
  })
})
