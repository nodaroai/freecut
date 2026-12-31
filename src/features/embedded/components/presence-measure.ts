import { useItemsStore } from '../deps/timeline-contract'
import type { PresenceCursor, PresenceHighlight, PresencePlace } from '../stores/presence-store'
import { attr, boxOf, targetBox, targetPoint, type Box } from './presence-targets'

export interface Point {
  x: number
  y: number
}

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

/**
 * Where things are on screen right now. The timeline has no fixed frame-to-pixel
 * origin a feature can read, so it is measured from any item the timeline is
 * showing: its box and its `from` / `durationInFrames` give both the scale and
 * the origin, whatever the zoom and scroll.
 */
// The item the last frame measured the scale from, tried first: the scan over
// every item runs only when that one is gone or off screen.
let anchorItemId: string | null = null

export function measure() {
  const timeline = document.querySelector('[data-timeline-scroll-container]')
  const timelineBox = boxOf(timeline)
  const itemOf = (id: string) => timeline?.querySelector(attr('data-item-id', id))
  const trackOf = (id: string) => timeline?.querySelector(attr('data-track-id', id))
  const itemBox = (id: string) => boxOf(itemOf(id))
  const trackBox = (id: string) => boxOf(trackOf(id))
  // The tracks scroll up and down inside their own section, under the ruler.
  const viewOf = (el: Element | null | undefined) =>
    boxOf(el?.closest('[data-track-section-scroll]')) ?? timelineBox

  const { items, itemById } = useItemsStore.getState()
  const scaleFrom = (item: (typeof items)[number] | undefined) => {
    if (!item || item.durationInFrames <= 0) return null
    const box = itemBox(item.id)
    if (!box) return null
    const perFrame = box.width / item.durationInFrames
    return { origin: box.left - item.from * perFrame, perFrame }
  }
  let scale = anchorItemId ? scaleFrom(itemById[anchorItemId]) : null
  if (!scale) {
    anchorItemId = null
    for (const item of items) {
      scale = scaleFrom(item)
      if (scale) {
        anchorItemId = item.id
        break
      }
    }
  }
  const frameX = (frame: number) => (scale ? scale.origin + frame * scale.perFrame : null)

  return {
    timelineBox,
    itemBox,
    trackBox,
    /** The part of the screen an item, or a track, can be seen in. */
    itemView: (id: string) => viewOf(itemOf(id)),
    trackView: (id: string) => viewOf(trackOf(id)),
    frameX,
    previewBox: boxOf(document.querySelector('[data-player-container]')),
  }
}

export type Measured = ReturnType<typeof measure>

/** The part of a box inside a view, or null when none of it shows. */
function within(box: Box, view: Box | null): Box | null {
  if (!view) return null
  const left = Math.max(box.left, view.left)
  const top = Math.max(box.top, view.top)
  const width = Math.min(box.left + box.width, view.left + view.width) - left
  const height = Math.min(box.top + box.height, view.top + view.height) - top
  return width > 0 && height > 0 ? { left, top, width, height } : null
}

/** The middle of a box's height, kept inside the view: at its edge while the box is scrolled away. */
function middleIn(box: Box, view: Box | null): number {
  const y = box.top + box.height / 2
  return view ? clamp(y, view.top, view.top + view.height) : y
}

/** A frame of the timeline, on a track when given (else just under the ruler). */
function framePoint(frame: number, trackId: string | undefined, m: Measured): Point | null {
  const lane = m.timelineBox
  const x = m.frameX(frame)
  if (!lane || x === null) return null
  const track = trackId ? m.trackBox(trackId) : null
  return {
    x: clamp(x, lane.left, lane.left + lane.width),
    y: track && trackId ? middleIn(track, m.trackView(trackId)) : lane.top + 28,
  }
}

function namedPoint(name: string): Point | null {
  const box = targetBox(name)
  return box ? targetPoint(name, box) : null
}

/** Where a cursor points now, or null when its place is not on screen. */
export function cursorPoint(cursor: PresenceCursor, m: Measured): Point | null {
  if (cursor.target) return namedPoint(cursor.target)
  if (cursor.preview && m.previewBox) {
    return {
      x: m.previewBox.left + cursor.preview.x * m.previewBox.width,
      y: m.previewBox.top + cursor.preview.y * m.previewBox.height,
    }
  }
  const lane = m.timelineBox
  if (!lane) return null
  if (cursor.item) {
    const box = m.itemBox(cursor.item)
    if (!box) return null
    return {
      x: clamp(box.left + Math.min(24, box.width / 2), lane.left, lane.left + lane.width),
      y: middleIn(box, m.itemView(cursor.item)),
    }
  }
  return cursor.frame === undefined ? null : framePoint(cursor.frame, cursor.trackId, m)
}

/** Where a drag ends. */
export function placePoint(place: PresencePlace, m: Measured): Point | null {
  return 'target' in place ? namedPoint(place.target) : framePoint(place.frame, place.trackId, m)
}

/** The box a cursor's own place covers: its target or its item. */
export function cursorBox(cursor: PresenceCursor, m: Measured): Box | null {
  if (cursor.target) return targetBox(cursor.target)
  return cursor.item ? m.itemBox(cursor.item) : null
}

/** Frames `from`..`to` of a track, cut to the part of the timeline on screen. */
export function spanBox(trackId: string, from: number, to: number, m: Measured): Box | null {
  const track = m.trackBox(trackId)
  const x1 = m.frameX(from)
  const x2 = m.frameX(to)
  if (!m.timelineBox || !track || x1 === null || x2 === null) return null
  const span = { left: x1, top: track.top, width: Math.max(x2 - x1, 2), height: track.height }
  const shown = within(span, m.timelineBox)
  return shown && within(shown, m.trackView(trackId))
}

export function highlightBox(highlight: PresenceHighlight, m: Measured): Box | null {
  if (highlight.trackId && highlight.from !== undefined && highlight.to !== undefined) {
    return spanBox(highlight.trackId, highlight.from, highlight.to, m)
  }
  const box = highlight.item ? m.itemBox(highlight.item) : null
  const shown = box && within(box, m.timelineBox)
  return shown && highlight.item ? within(shown, m.itemView(highlight.item)) : null
}
