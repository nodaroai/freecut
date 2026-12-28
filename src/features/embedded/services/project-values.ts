/**
 * A project a parent hands the editor (opened from the parent's storage, or
 * loaded beside a video) is read by the rule the parent's operations are held
 * to (`op-addresses.ts`), part by part, through every level of its timeline:
 * items, sequences and their items, tracks, markers, transitions, keyframes
 * and effects. Media come only from Media, every value keeps its field's
 * shape, and a part that breaks the rule is left out while the project still
 * opens: a field is removed, and an entry whose own id breaks the rule is
 * removed whole. Every media id is read through `mediaId`: one the open
 * project has no file for is kept aside for the next open, never resolved.
 */
import {
  ITEM_TEXT,
  OPS_WALK_LIMITS,
  isColour,
  atPath,
  entryShape,
  isPlainObject,
  keyProblem,
  nonStringShapeProblem,
  shapeOfKey,
  shapeOfRecord,
  valueProblem,
  type FieldPattern,
  type Shape,
} from './op-addresses'
import { toast } from 'sonner'
import { KEPT_MEDIA_ID_FIELD } from '@/shared/projects/kept-media-id'
import { i18n } from '@/i18n'
import type { Project, ProjectTimeline } from '@/types/project'

/** An item's own patterns, under every place a timeline keeps items. */
const itemPatterns = (patterns: readonly FieldPattern[]): FieldPattern[] => [
  ...patterns.map((pattern) => ['items', '*', ...pattern]),
  ...patterns.map((pattern) => ['compositions', '*', 'items', '*', ...pattern]),
]

/** The texts of a timeline the editor only draws or lists as text. */
const TEXT_PATHS: readonly FieldPattern[] = [
  ...itemPatterns(ITEM_TEXT('item').map((pattern) => pattern.slice(1))),
  ['markers', '*', 'label'],
  ['compositions', '*', 'markers', '*', 'label'],
  ['tracks', '*', 'name'],
  ['compositions', '*', 'tracks', '*', 'name'],
  ['compositions', '*', 'name'],
]

/** Where a LUT effect's colour table sits, as base64 text. */
const DATA_PATHS: readonly FieldPattern[] = itemPatterns([
  ['effects', '*', 'effect', 'params', 'lutData'],
])

/**
 * What a saved media id reads as in the open project: the id of the project's
 * own file, or null when the project has no file for it.
 */
export type MediaIdReading = (saved: string) => string | null

/** What reading a project left out, and where its texts and data sit. */
interface Reading {
  left: number
  readonly mediaId: MediaIdReading
  readonly text: readonly FieldPattern[]
  readonly data: readonly FieldPattern[]
  /** The live id given to each saved id the project has no file for. */
  readonly unowned: Map<string, string>
}

const LEFT_OUT = Symbol('left out')
type Read = unknown

/**
 * The field that keeps the saved id of a file the open project does not have.
 * It is written back on save, so the project still names the file, and it is
 * read only here, by the next open: no resolver reads it.
 */
const SAVED_MEDIA_ID = KEPT_MEDIA_ID_FIELD

const isIdString = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== '' &&
  valueProblem(value, { shape: 'id', onScreenText: false, inlineData: false }) === null

/**
 * The live media id of an object that names one, and the saved id it keeps
 * when the open project has no file for it. The object's own media id is read
 * first, so a file it was given since an earlier open wins; a saved id kept by
 * that open is read next. A live id is always the project's own file, or a new
 * id no file has: a media id is never read as another project's file.
 */
function mediaIdsOf(value: Record<string, unknown>, reading: Reading) {
  const own = isIdString(value.mediaId) ? reading.mediaId(value.mediaId) : null
  if (own !== null) return { live: own, saved: undefined }
  const saved = isIdString(value[SAVED_MEDIA_ID])
    ? value[SAVED_MEDIA_ID]
    : isIdString(value.mediaId)
      ? value.mediaId
      : undefined
  if (saved === undefined) return null
  const owned = reading.mediaId(saved)
  if (owned !== null) return { live: owned, saved: undefined }
  let live = reading.unowned.get(saved)
  if (!live) {
    live = crypto.randomUUID()
    reading.unowned.set(saved, live)
  }
  return { live, saved }
}

function readObject(
  value: Record<string, unknown>,
  path: readonly (string | number)[],
  depth: number,
  reading: Reading,
): Read {
  const recordShape = path.length > 0 ? shapeOfRecord(String(path.at(-1))) : null
  const media = mediaIdsOf(value, reading)
  const kept: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value)) {
    if (keyProblem(key)) {
      reading.left += 1
      continue
    }
    if (media && key === SAVED_MEDIA_ID) continue
    const shape = recordShape ?? shapeOfKey(key)
    const named = media && key === 'mediaId' ? media.live : inner
    const read = readValue(named, [...path, key], shape, depth + 1, reading)
    if (read === LEFT_OUT) {
      // An entry is known by its id: one whose id breaks the rule is left out whole.
      if (key === 'id') return LEFT_OUT
      reading.left += 1
      continue
    }
    kept[key] = read
  }
  if (media?.saved !== undefined) {
    kept.mediaId = media.live
    kept[SAVED_MEDIA_ID] = media.saved
  }
  return kept
}

function readValue(
  value: unknown,
  path: readonly (string | number)[],
  shape: Shape,
  depth: number,
  reading: Reading,
): Read {
  // An empty id is the editor's own "none".
  if (value === '' && (shape === 'id' || shape === 'lottie-id')) return value
  if (typeof value === 'string') {
    const place = {
      shape,
      onScreenText: atPath(reading.text, path),
      inlineData: atPath(reading.data, path),
    }
    return valueProblem(value, place) ? LEFT_OUT : value
  }
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    return LEFT_OUT
  }
  // An id field holds an id, a list of ids a list: anything else is left out.
  if (nonStringShapeProblem(shape, value, false)) return LEFT_OUT
  if (typeof value !== 'object' || value === null) return value
  if (depth >= OPS_WALK_LIMITS.depth) return LEFT_OUT
  if (Array.isArray(value)) {
    const kept: unknown[] = []
    value.forEach((entry, index) => {
      const read = readValue(entry, [...path, index], entryShape(shape), depth + 1, reading)
      if (read === LEFT_OUT) reading.left += 1
      else kept.push(read)
    })
    return kept
  }
  if (!isPlainObject(value)) return LEFT_OUT
  return readObject(value, path, depth, reading)
}

type Item = ProjectTimeline['items'][number]
type Composition = NonNullable<ProjectTimeline['compositions']>[number]

/**
 * A sequence's colour controls write into a colour: a control whose default is
 * not a colour, and an override of one that is not a colour, are left out.
 */
function holdControlColours(timeline: ProjectTimeline): {
  timeline: ProjectTimeline
  left: number
} {
  let left = 0
  const colourControls = new Map<string, Set<string>>()
  const compositions = timeline.compositions?.map((composition): Composition => {
    const schema = composition.compositionControls
    if (!schema || !Array.isArray(schema.controls)) return composition
    const controls = schema.controls.filter(
      (control) => control.kind !== 'color' || isColour(String(control.defaultValue)),
    )
    left += schema.controls.length - controls.length
    colourControls.set(
      composition.id,
      new Set(controls.filter((control) => control.kind === 'color').map((control) => control.id)),
    )
    return { ...composition, compositionControls: { ...schema, controls } }
  })
  const holdItem = (item: Item): Item => {
    const overrides = (item as { compositionControlOverrides?: Record<string, string> })
      .compositionControlOverrides
    const colours = item.compositionId ? colourControls.get(item.compositionId) : undefined
    if (!overrides || !colours) return item
    const kept = Object.fromEntries(
      Object.entries(overrides).filter(
        ([id, value]) => !colours.has(id) || isColour(String(value)),
      ),
    )
    left += Object.keys(overrides).length - Object.keys(kept).length
    return { ...item, compositionControlOverrides: kept } as Item
  }
  return {
    timeline: {
      ...timeline,
      items: (timeline.items ?? []).map(holdItem),
      ...(compositions && {
        compositions: compositions.map((composition) => ({
          ...composition,
          items: (composition.items ?? []).map(holdItem),
        })),
      }),
    },
    left,
  }
}

/** What a project's parts read as, and how many were left out. */
export interface ReadProject {
  readonly timeline: ProjectTimeline | undefined
  readonly metadata: Project['metadata'] | undefined
  readonly left: number
  /** The saved ids of the files the project does not have, kept aside. */
  readonly unowned: readonly string[]
}

/**
 * A parent's project as the editor takes it: its timeline and its settings,
 * and how many parts were left out. `mediaId` answers what each saved media
 * id reads as in the open project.
 */
export function readParentProject(
  project: { timeline?: ProjectTimeline; metadata?: Project['metadata'] },
  mediaId: MediaIdReading,
): ReadProject {
  const reading: Reading = {
    left: 0,
    mediaId,
    text: TEXT_PATHS,
    data: DATA_PATHS,
    unowned: new Map(),
  }
  const timeline =
    project.timeline === undefined ? LEFT_OUT : readValue(project.timeline, [], null, 0, reading)
  const settings: Reading = { ...reading, left: 0, text: [], data: [] }
  const metadata =
    project.metadata === undefined ? LEFT_OUT : readValue(project.metadata, [], null, 0, settings)
  const absent = (part: unknown, given: unknown) =>
    part === LEFT_OUT && given !== undefined ? 1 : 0
  const held = timeline === LEFT_OUT ? undefined : holdControlColours(timeline as ProjectTimeline)
  return {
    unowned: [...reading.unowned.keys()],
    timeline: held?.timeline,
    metadata: metadata === LEFT_OUT ? undefined : (metadata as Project['metadata']),
    left:
      (held?.left ?? 0) +
      reading.left +
      settings.left +
      absent(timeline, project.timeline) +
      absent(metadata, project.metadata),
  }
}

/** Tells the person, once, that some parts of a project could not be loaded. */
export function noticePartsLeftOut(left: number): void {
  if (left > 0) toast.warning(i18n.t('embedded.project.partsLeftOut'))
}
