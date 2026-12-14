/**
 * A project a parent hands the editor (opened from the parent's storage, or
 * loaded beside a video) is read by the rule the parent's operations are held
 * to (`op-addresses.ts`), part by part, through every level of its timeline:
 * items, sequences and their items, tracks, markers, transitions, keyframes
 * and effects. Media come only from Media, every value keeps its field's
 * shape, and a part that breaks the rule is left out while the project still
 * opens: a field is removed, and an entry whose own id breaks the rule is
 * removed whole. Every media id is read through `mediaId`, so a clip whose
 * file did not come in shows as missing and never reads another project's.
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

/** What reading a project left out, and where its texts and data sit. */
interface Reading {
  left: number
  readonly mediaId: (saved: string) => string
  readonly text: readonly FieldPattern[]
  readonly data: readonly FieldPattern[]
}

const LEFT_OUT = Symbol('left out')
type Read = unknown

function readObject(
  value: Record<string, unknown>,
  path: readonly (string | number)[],
  depth: number,
  reading: Reading,
): Read {
  const recordShape = path.length > 0 ? shapeOfRecord(String(path.at(-1))) : null
  const kept: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value)) {
    if (keyProblem(key)) {
      reading.left += 1
      continue
    }
    const shape = recordShape ?? shapeOfKey(key)
    // A media id is read through the open project only once it holds the id shape.
    const named =
      key === 'mediaId' &&
      typeof inner === 'string' &&
      valueProblem(inner, { shape, onScreenText: false, inlineData: false }) === null
        ? reading.mediaId(inner)
        : inner
    const read = readValue(named, [...path, key], shape, depth + 1, reading)
    if (read === LEFT_OUT) {
      // An entry is known by its id: one whose id breaks the rule is left out whole.
      if (key === 'id') return LEFT_OUT
      reading.left += 1
      continue
    }
    kept[key] = read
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
}

/**
 * A parent's project as the editor takes it: its timeline and its settings,
 * and how many parts were left out. `mediaId` answers what each saved media
 * id reads as in the open project.
 */
export function readParentProject(
  project: { timeline?: ProjectTimeline; metadata?: Project['metadata'] },
  mediaId: (saved: string) => string,
): ReadProject {
  const reading: Reading = { left: 0, mediaId, text: TEXT_PATHS, data: DATA_PATHS }
  const timeline =
    project.timeline === undefined ? LEFT_OUT : readValue(project.timeline, [], null, 0, reading)
  const settings: Reading = { ...reading, left: 0, text: [], data: [] }
  const metadata =
    project.metadata === undefined ? LEFT_OUT : readValue(project.metadata, [], null, 0, settings)
  const absent = (part: unknown, given: unknown) =>
    part === LEFT_OUT && given !== undefined ? 1 : 0
  const held = timeline === LEFT_OUT ? undefined : holdControlColours(timeline as ProjectTimeline)
  return {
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

/**
 * A media id for each saved one whose file did not come in: new, so it reads
 * no file in this browser and the clip shows as missing.
 */
export function missingMediaIds(): (saved: string) => string {
  const named = new Map<string, string>()
  return (saved) => {
    let id = named.get(saved)
    if (!id) {
      id = crypto.randomUUID()
      named.set(saved, id)
    }
    return id
  }
}

/** Tells the person, once, that some parts of a project could not be loaded. */
export function noticePartsLeftOut(left: number): void {
  if (left > 0) toast.warning(i18n.t('embedded.project.partsLeftOut'))
}
