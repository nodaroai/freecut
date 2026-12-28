import type { TimelineItem } from '@/types/timeline'

type Placed = Pick<TimelineItem, 'id' | 'from' | 'durationInFrames' | 'trackId'>

/**
 * Where copies of the given clips go: right after them, all moved by the same
 * amount so a linked picture and sound stay together, and further along when
 * another clip is in the way on any of their tracks.
 */
export function getDuplicatePositions(
  items: readonly Placed[],
  itemIds: readonly string[],
): { itemIds: string[]; positions: Array<{ from: number; trackId: string }> } {
  const wanted = new Set(itemIds)
  const originals = items.filter((item) => wanted.has(item.id))
  if (originals.length === 0) return { itemIds: [], positions: [] }

  const start = Math.min(...originals.map((item) => item.from))
  let offset = Math.max(...originals.map((item) => item.from + item.durationInFrames)) - start

  for (;;) {
    let needed = offset
    for (const original of originals) {
      const from = original.from + offset
      const end = from + original.durationInFrames
      for (const item of items) {
        const itemEnd = item.from + item.durationInFrames
        if (item.trackId !== original.trackId || item.from >= end || itemEnd <= from) continue
        needed = Math.max(needed, itemEnd - original.from)
      }
    }
    if (needed === offset) break
    offset = needed
  }

  return {
    itemIds: originals.map((item) => item.id),
    positions: originals.map((item) => ({ from: item.from + offset, trackId: item.trackId })),
  }
}
