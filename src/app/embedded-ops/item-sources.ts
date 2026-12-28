/**
 * Media reach the timeline only from Media, whatever calls the operations
 * engine. Every operation is read whole by the bridge's rule first
 * (`assertNoAddresses`: no source field and no address anywhere in it, see
 * `features/embedded/services/op-addresses.ts`), when it is prepared and again
 * when it is applied. On top of that, the two operations that write an item's
 * fields as they are given:
 * - `addItem { item }`: an item of a type the editor plays from Media
 *   (`MEDIA_ITEM_TYPES`) names its file by `item.mediaId`, or by the
 *   operation's `ref` (which the bridge reads to `mediaId`), and that file is
 *   in Media. It is stored with no source of its own (`src: ''`): the editor
 *   finds its file in Media, as for every clip it places itself.
 * - `updateItem { id, updates }`: a change of `mediaId` or of `type` leaves a
 *   media item naming a file in Media, never none. A change of `mediaId` or
 *   of `isReversed` drops a reversed clip's prepared reverse, as the editor's
 *   own Reverse and relink do: the clip plays by the editor's live reverse
 *   until the editor's own reverse conform makes a new one.
 *
 * Both hold a composition's colour controls to colours (`checkControlColours`).
 *
 * Items already on the timeline keep what they hold: a project saved with a
 * clip that has only a `src` still opens and plays, and can still be edited.
 */
import type { EditOp } from '@/features/embedded/services/edit-ops-bridge'
import {
  isColour,
  opsAddressProblem,
  opsAddressReason,
} from '@/features/embedded/services/op-addresses'
import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import { useCompositionsStore } from '@/features/timeline/stores/compositions-store'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import { withoutKeptMediaId } from '@/shared/projects/kept-media-id'
import type { TimelineItem } from '@/types/timeline'
import { readMediaMetadata } from './media-prep'
import { fail } from './op-fields'

/** The item types the editor plays from a file in Media, found by the item's `mediaId`. */
const MEDIA_ITEM_TYPES: ReadonlySet<string> = new Set<TimelineItem['type']>([
  'video',
  'audio',
  'image',
  'lottie',
])

const isMediaItemType = (type: unknown): boolean =>
  typeof type === 'string' && MEDIA_ITEM_TYPES.has(type)

/** Refuses an operation with a source field or an address anywhere in it. */
export function assertNoAddresses(op: EditOp): void {
  const problem = opsAddressProblem([op])
  if (problem) throw new Error(`${op.op} ${opsAddressReason(problem)}`)
}

/** The media ids `prepare` found in Media, by the prepared operation. */
const inMedia = new WeakMap<EditOp, string>()

/** A media id found in Media by storage (never the media store alone, which refreshes late). */
async function checkedInMedia(op: EditOp, mediaId: string): Promise<EditOp> {
  await readMediaMetadata(mediaId)
  const checked = { ...op }
  inMedia.set(checked, mediaId)
  return checked
}

/**
 * The media id, when it names a file in Media: the one `prepare` found, or,
 * for an operation applied without being prepared, one the media store holds.
 */
function mediaIdInMedia(op: EditOp, mediaId: unknown, field: string): string {
  if (typeof mediaId !== 'string' || mediaId.length === 0) {
    fail(op, `\`${field}\` must name a file in Media`)
  }
  if (inMedia.get(op) === mediaId) return mediaId
  if (Object.hasOwn(useMediaLibraryStore.getState().mediaById, mediaId)) return mediaId
  fail(op, `media ${mediaId} is not in Media`)
}

function readObject(op: EditOp, field: string, shape: string): Record<string, unknown> {
  const value = op[field]
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(op, `requires \`${field}\`, ${shape}`)
  }
  return value as Record<string, unknown>
}

/**
 * A composition's colour controls are written into a text's colour or a
 * shape's fill or stroke: an override of one holds a colour, as those fields
 * do. The other overrides are text (`compositionControlOverrides` is read as
 * every string is, never as on-screen text).
 */
function checkControlColours(op: EditOp, compositionId: unknown, overrides: unknown): void {
  if (!overrides || typeof overrides !== 'object' || typeof compositionId !== 'string') return
  const compositions = useCompositionsStore.getState().compositionById
  if (!Object.hasOwn(compositions, compositionId)) return
  const controls = compositions[compositionId]?.compositionControls?.controls ?? []
  for (const control of controls) {
    if (control.kind !== 'color' || !Object.hasOwn(overrides, control.id)) continue
    const value = (overrides as Record<string, unknown>)[control.id]
    if (typeof value !== 'string' || !isColour(value)) {
      fail(op, `the override of colour control "${control.name}" must be a colour`)
    }
  }
}

// ── addItem ─────────────────────────────────────────────────────────────────

/** The file an added item names: its own `mediaId`, or the one the bridge read from the operation's `ref`. */
function addedMediaId(op: EditOp, item: Record<string, unknown>): unknown {
  if (typeof item.mediaId === 'string' && item.mediaId.length > 0) return item.mediaId
  return op.mediaId
}

export async function prepareAddItem(op: EditOp): Promise<EditOp> {
  const item = readObject(op, 'item', 'a timeline item')
  if (!isMediaItemType(item.type)) return op
  const mediaId = addedMediaId(op, item)
  if (typeof mediaId !== 'string' || mediaId.length === 0) {
    fail(op, `a ${String(item.type)} item names its file in Media by \`item.mediaId\` or \`ref\``)
  }
  return checkedInMedia(op, mediaId)
}

/** The operation the headless engine adds: a media item names its file in Media and no source. */
export function checkedAddItem(op: EditOp): EditOp {
  const item = readObject(op, 'item', 'a timeline item')
  checkControlColours(op, item.compositionId, item.compositionControlOverrides)
  if (!isMediaItemType(item.type)) return op
  const mediaId = mediaIdInMedia(op, addedMediaId(op, item), 'item.mediaId')
  return { ...op, item: { ...item, mediaId, src: '' } }
}

// ── updateItem ──────────────────────────────────────────────────────────────

export async function prepareUpdateItem(op: EditOp): Promise<EditOp> {
  const updates = op.updates
  if (!updates || typeof updates !== 'object') return op
  const { mediaId } = updates as { mediaId?: unknown }
  return typeof mediaId === 'string' && mediaId.length > 0 ? checkedInMedia(op, mediaId) : op
}

/** Every prepared-reverse field an item holds, emptied: a clip whose file or reverse changes keeps none. */
export function withoutPreparedReverse(item: TimelineItem): Partial<TimelineItem> {
  return Object.fromEntries(
    Object.keys(item)
      .filter((key) => key.startsWith('reverseConform'))
      .map((key) => [key, undefined]),
  ) as Partial<TimelineItem>
}

/** The operation the headless engine applies: its media checked, a stale prepared reverse dropped. */
export function checkedUpdateItem(op: EditOp): EditOp {
  const id = op.id
  const updates = op.updates
  if (typeof id !== 'string' || !updates || typeof updates !== 'object') return op
  const byId = useItemsStore.getState().itemById
  // The headless engine refuses an unknown item in its own words.
  if (!Object.hasOwn(byId, id)) return op
  const item = byId[id]!
  const changes = updates as Record<string, unknown>
  checkControlColours(
    op,
    Object.hasOwn(changes, 'compositionId') ? changes.compositionId : item.compositionId,
    changes.compositionControlOverrides,
  )
  const changesMedia = Object.hasOwn(changes, 'mediaId') && changes.mediaId !== item.mediaId
  const changesType = Object.hasOwn(changes, 'type') && changes.type !== item.type
  const type = changesType ? changes.type : item.type
  if ((changesMedia || changesType) && isMediaItemType(type)) {
    mediaIdInMedia(op, changesMedia ? changes.mediaId : item.mediaId, 'updates.mediaId')
  }
  const changesReverse =
    Object.hasOwn(changes, 'isReversed') &&
    (changes.isReversed === true) !== (item.isReversed === true)
  if (!changesMedia && !changesReverse) return op
  const reverseDropped = { ...withoutPreparedReverse(item), ...changes }
  return { ...op, updates: changesMedia ? withoutKeptMediaId(reverseDropped) : reverseDropped }
}
