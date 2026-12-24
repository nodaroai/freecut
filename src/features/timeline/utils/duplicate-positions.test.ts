import { describe, expect, it } from 'vite-plus/test'
import { getDuplicatePositions } from './duplicate-positions'

const clip = (id: string, trackId: string, from: number, durationInFrames: number) => ({
  id,
  trackId,
  from,
  durationInFrames,
})

describe('getDuplicatePositions', () => {
  it('puts the copy right after the clip', () => {
    expect(getDuplicatePositions([clip('a', 'v', 10, 50)], ['a'])).toEqual({
      itemIds: ['a'],
      positions: [{ from: 60, trackId: 'v' }],
    })
  })

  it('moves a linked pair together, past whatever is in the way on either track', () => {
    const items = [
      clip('v1', 'v', 0, 50),
      clip('a1', 'a', 0, 50),
      clip('music', 'a', 60, 100),
      clip('v2', 'v', 170, 30),
    ]
    expect(getDuplicatePositions(items, ['v1', 'a1']).positions).toEqual([
      { from: 200, trackId: 'v' },
      { from: 200, trackId: 'a' },
    ])
  })

  it('does nothing for clips that are gone', () => {
    expect(getDuplicatePositions([clip('a', 'v', 0, 5)], ['x']).itemIds).toEqual([])
  })
})
