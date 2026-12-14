/**
 * The rule for what a parent may hand the editor: media come only from the
 * editor's own Media, named by media id or by the ref of an import, and every
 * value keeps the shape of its field. The bridge reads every operation whole,
 * before anything is prepared or applied, and refuses the whole batch at the
 * first part that breaks the rule; the operations engine reads each operation
 * again, so the rule holds for whatever calls it; and a project a parent hands
 * the editor is read by the same rule, part by part (`project-values.ts`).
 *
 * - Fields that name where a file lives are never taken (`isSourceKey`).
 * - Strings are read as a browser would read them before any is taken, except
 *   the texts the editor only draws or lists as text, at their exact paths.
 * - Fields the editor writes into a style or a selector keep their field's
 *   shape (`shapeOfKey`).
 * - Only plain JSON values are read, to a bounded depth and size.
 *
 * A refusal has a fixed `code` and a message naming the operation's index and
 * the field's path, never a value. The platform that relays agents' batches
 * holds them to the same rule where the two overlap; this module is the
 * editor's own copy and depends on nothing.
 */

/** The most the walk reads before it refuses a batch. */
export const OPS_WALK_LIMITS = { depth: 32, values: 250_000 } as const

/** The longest inline LUT data that passes as data. */
const INLINE_DATA_MAX_CHARS = 262_144

/** Why a batch is refused, as `error.code` of FREECUT_OPS_RESULT names it. */
export type OpsAddressCode =
  | 'source_field'
  | 'address'
  | 'address_in_key'
  | 'reserved_name'
  | 'not_a_colour'
  | 'not_a_font'
  | 'not_an_id'
  | 'not_json'
  | 'too_deep'
  | 'too_many_values'

/** Where media come from instead, said in every refusal of an address. */
const MEDIA_FROM_LIBRARY =
  "media come only from the editor's Media, named by mediaId or by the ref of an import"

// ── Keys ────────────────────────────────────────────────────────────────────

/** How a key is read before it is compared: these characters dropped, then lower-cased. */
const KEY_SPELLING = /[\s_.\-\p{Default_Ignorable_Code_Point}]/gu
const SOURCE_KEY_PREFIXES: readonly string[] = ['reverseconform', 'src', 'url', 'uri', 'href']
const SOURCE_KEY_SUFFIXES: readonly string[] = ['src', 'srcset', 'url', 'uri', 'href', 'path']
const SOURCE_KEY_NAMES: readonly string[] = ['thumbnail']

/** A key as it is compared: compatibility forms undone, these characters dropped, lower-cased. */
const keyReading = (key: string): string =>
  key.normalize('NFKC').replace(KEY_SPELLING, '').toLowerCase()

/** Whether a key is a source key, refused whatever its value. */
function isSourceKey(key: string): boolean {
  const read = keyReading(key)
  return (
    SOURCE_KEY_NAMES.includes(read) ||
    SOURCE_KEY_PREFIXES.some((prefix) => read.startsWith(prefix)) ||
    SOURCE_KEY_SUFFIXES.some((suffix) => read.endsWith(suffix) || read.endsWith(`${suffix}s`))
  )
}

// ── Strings ─────────────────────────────────────────────────────────────────

const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu
const TAB_OR_LINE_BREAK = /[\t\n\r]/g

/** What a URL parser trims off both ends: C0 controls and spaces. */
function trimmedForUrl(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && text.charCodeAt(start) <= 0x20) start++
  while (end > start && text.charCodeAt(end - 1) <= 0x20) end--
  return text.slice(start, end)
}

/** The editor's own ids written with a colon, matched whole. */
const EDITOR_COLON_IDS: readonly RegExp[] = [
  /^effect:[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{1,64}$/,
  /^pathVertex:\d{1,6}:(?:positionX|positionY|inX|inY|outX|outY)$/,
  /^s:[\p{L}\p{N} _.-]{1,128}$/u,
]

/** Forms a browser or a URL parser reads as an address. */
const SCHEME = /(?:^|[^a-z0-9+.-])[a-z][a-z0-9+.-]*:(?!\s|$)/
const LEADING_SCRIPT_OR_DATA = /^(?:javascript|vbscript|livescript|data):/
const CSS_LOADING =
  /(?:^|[^a-z0-9_-])(?:-webkit-|-moz-|-o-|-ms-)?(?:url|image-set|image|cross-fade|element|src)\s*\(|@import/
/** Escapes decoded once, to read a string again. */
const PERCENT_ASCII = /%([0-7][0-9a-f])/gi
const CHARACTER_REFERENCE =
  /&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));?|&(colon|sol|bsol|lpar|period|commat);/gi
const NAMED_REFERENCES: Readonly<Record<string, string>> = {
  colon: ':',
  sol: '/',
  bsol: '\\',
  lpar: '(',
  period: '.',
  commat: '@',
}

/** A string with none of the characters any of those forms needs: read no further. */
const PLAIN = /^[A-Za-z0-9 _#,!?'"+*;=<>[\]{}|~^$\t\n\r-]*$/

/** A compatibility-folded string as a URL parser reads it. */
const urlReadingOf = (folded: string): string =>
  trimmedForUrl(folded.replace(IGNORABLE, '').replace(TAB_OR_LINE_BREAK, '')).toLowerCase()

const urlReading = (text: string): string => urlReadingOf(text.normalize('NFKC'))

function decodedReferences(read: string): string {
  return read.replace(
    CHARACTER_REFERENCE,
    (
      _whole: string,
      hex: string | undefined,
      decimal: string | undefined,
      name: string | undefined,
    ) => {
      if (name !== undefined) return NAMED_REFERENCES[name.toLowerCase()] ?? ''
      const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(decimal)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    },
  )
}

const isEditorColonId = (text: string): boolean => EDITOR_COLON_IDS.some((id) => id.test(text))

/** Whether one reading holds one of those forms. */
const loadableIn = (read: string, colonId: boolean): boolean =>
  (!colonId && SCHEME.test(read)) ||
  LEADING_SCRIPT_OR_DATA.test(read) ||
  read.includes('//') ||
  read.includes('\\') ||
  CSS_LOADING.test(read)

/** Whether a string holds a form a browser or a URL parser loads or resolves, read as they read it. */
function isLoadable(text: string): boolean {
  if (PLAIN.test(text)) return false
  const folded = text.normalize('NFKC')
  // An editor id as written and as folded.
  const colonId = isEditorColonId(text.trim()) && isEditorColonId(folded.trim())
  const read = urlReadingOf(folded)
  if (loadableIn(read, colonId)) return true
  if (read.includes('%')) {
    const unescaped = read.replace(PERCENT_ASCII, (_whole: string, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    if (loadableIn(unescaped.toLowerCase(), colonId)) return true
  }
  return read.includes('&') && loadableIn(urlReading(decodedReferences(read)), colonId)
}

// ── Where the rule reads otherwise ──────────────────────────────────────────

/** A field's path inside an operation: keys, with `*` for any list index or record key. */
export type FieldPattern = readonly string[]

export const atPath = (
  patterns: readonly FieldPattern[] | undefined,
  path: readonly (string | number)[],
): boolean =>
  patterns !== undefined &&
  patterns.some(
    (pattern) =>
      pattern.length === path.length &&
      pattern.every((segment, i) => segment === '*' || segment === path[i]),
  )

/**
 * The texts of a timeline item the editor only draws or lists as text (a
 * name used for a file is cleaned where the file is named).
 */
export const ITEM_TEXT = (item: string): FieldPattern[] => [
  [item, 'text'],
  [item, 'label'],
  [item, 'textSpans', '*', 'text'],
  [item, 'textLayoutDrafts', 'single', 'text'],
  [item, 'textLayoutDrafts', 'twoSpans', '*', 'text'],
  [item, 'textLayoutDrafts', 'threeSpans', '*', 'text'],
  [item, 'cues', '*', 'text'],
  [item, 'transcriptCaptions', 'cues', '*', 'text'],
  [item, 'textOverrides', '*'],
  [item, 'sourceLabel'],
  [item, 'captionSource', 'fileName'],
]

/**
 * On-screen text, by operation: read for every rule but the loadable reading
 * (the module's header). Exact paths: a field of the same name anywhere else
 * is read as every string is.
 */
const ON_SCREEN_TEXT_PATHS: Readonly<Record<string, readonly FieldPattern[]>> = {
  addText: [['text'], ['label']],
  addItem: ITEM_TEXT('item'),
  updateItem: ITEM_TEXT('updates'),
  addTranscriptCaptions: [
    ['cues', '*', 'text'],
    ['cues', '*', 'words', '*', 'text'],
  ],
  addMarkers: [['markers', '*', 'label']],
  placeMedia: [['label']],
  placeAudio: [['label']],
  createSequence: [['name']],
  addTrack: [['name']],
}

/** Where a LUT effect's colour table sits, as base64 text, by operation. */
const INLINE_DATA_PATHS: Readonly<Record<string, readonly FieldPattern[]>> = {
  addEffect: [
    ['effect', 'params', 'lutData'],
    ['params', 'lutData'],
  ],
  addItem: [['item', 'effects', '*', 'effect', 'params', 'lutData']],
  updateItem: [['updates', 'effects', '*', 'effect', 'params', 'lutData']],
}

/** Whole base64 text that does not start with "/". */
const BASE64 = /^(?:[A-Za-z0-9+][A-Za-z0-9+/]*={0,2})?$/

const isInlineData = (text: string): boolean =>
  text.length <= INLINE_DATA_MAX_CHARS && text.length % 4 === 0 && BASE64.test(text)

// ── Shapes ──────────────────────────────────────────────────────────────────

/** The shape a field's value is held to, from its key, or from the key of the record holding it. */
export type Shape = 'colour' | 'colour-stops' | 'font' | 'id' | 'ids' | 'lottie-id' | null

/** The field a project's open keeps a missing file's saved id in (`project-values.ts`). */
export const SAVED_MEDIA_ID_FIELD = 'missingMediaId'

/** Names the editor's indexes would read as their own machinery. */
const RESERVED_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/** The shape of a key's value, as its key reads. */
export function shapeOfKey(key: string): Shape {
  const read = keyReading(key)
  if (read === 'customstops') return 'colour-stops'
  if (read === 'fontfamily') return 'font'
  if (/^colou?r|colou?r$/.test(read)) return 'colour'
  // A lottie's own ids are the names its file gives its themes and animations.
  if (read === 'themeid' || read === 'animationid') return 'lottie-id'
  if (key === 'ids' || /Ids$/.test(key)) return 'ids'
  if (key === 'id' || /Id$/.test(key)) return 'id'
  return null
}

/** The shape of each value of a record, as the record's key reads: a lottie's colour overrides hold colours. */
export const shapeOfRecord = (key: string): Shape =>
  keyReading(key) === 'coloroverrides' ? 'colour' : null

/** A number as a colour function writes one: a sign, digits, an exponent and a unit. */
const COLOUR_NUMBER = String.raw`(?:[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?(?:%|deg|rad|grad|turn)?|none)`
const COLOUR_FUNCTION = new RegExp(
  String.raw`^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*(?:${COLOUR_NUMBER}\s*[,/]?\s*){1,5}\)$`,
  'i',
)
const HEX_COLOUR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
/** A colour's name ("white", "transparent", "currentColor"): letters only, so nothing can follow it. */
const NAMED_COLOUR = /^[a-z]{3,32}$/i

/** Whether a value is a colour as the editor writes one: hex, a colour function of numbers, or a colour's name. */
export const isColour = (value: string): boolean => {
  const trimmed = value.trim()
  return (
    trimmed === '' ||
    HEX_COLOUR.test(trimmed) ||
    COLOUR_FUNCTION.test(trimmed) ||
    NAMED_COLOUR.test(trimmed)
  )
}

/** A gradient map's own stops: hex colours separated by commas. */
const isColourStops = (value: string): boolean =>
  value
    .split(',')
    .map((stop) => stop.trim())
    .every((stop) => stop === '' || HEX_COLOUR.test(stop))

/** A font's name: letters, digits, spaces, "_", "-", "." and "'" (it is put in a selector and a query). */
const FONT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} _.'-]{0,99}$/u

/** An id: none of the characters that end or join a CSS value, a selector or a reference. */
const NOT_IN_AN_ID = /[\s\p{Cc}()[\]{}<>,;='"`#\\]/u
const isId = (value: string): boolean =>
  value.length > 0 && !NOT_IN_AN_ID.test(value) && !RESERVED_NAMES.has(value)

/** A lottie theme or animation id: any name its file gives, without control characters. */
const LOTTIE_ID = /^[^\p{Cc}]{1,256}$/u
const isLottieId = (value: string): boolean => LOTTIE_ID.test(value) && !RESERVED_NAMES.has(value)

/** Why a string does not hold its field's shape, or null. */
function shapeProblem(shape: Shape, value: string): OpsAddressCode | null {
  switch (shape) {
    case 'colour':
      return isColour(value) ? null : 'not_a_colour'
    case 'colour-stops':
      return isColourStops(value) ? null : 'not_a_colour'
    case 'font':
      return FONT_NAME.test(value) ? null : 'not_a_font'
    case 'id':
      return isId(value) ? null : 'not_an_id'
    case 'ids':
      // A list of ids is a list, never one string.
      return 'not_an_id'
    case 'lottie-id':
      return isLottieId(value) ? null : 'not_an_id'
    case null:
      return null
  }
}

/**
 * Why a value that is not a string does not hold its field's shape, or null:
 * an id field holds a string, a list of ids a list (`null` clears an id in an
 * operation where `nullClears`).
 */
export function nonStringShapeProblem(
  shape: Shape,
  value: unknown,
  nullClears: boolean,
): OpsAddressCode | null {
  // An absent value is no value.
  if (value === undefined) return null
  if (shape === 'id' || shape === 'lottie-id') {
    return value === null && nullClears ? null : 'not_an_id'
  }
  if (shape === 'ids') return Array.isArray(value) ? null : 'not_an_id'
  return null
}

/** The shape of a list's entries: every entry of a list of ids is an id. */
export const entryShape = (shape: Shape): Shape => (shape === 'ids' ? 'id' : shape)

// ── The walk ────────────────────────────────────────────────────────────────

export interface OpsAddressProblem {
  /** The operation's index in the batch. */
  readonly index: number
  /** The keys and list indexes from the operation down to the field. */
  readonly path: ReadonlyArray<string | number>
  readonly code: OpsAddressCode
}

/** One value waiting to be read: its parent, the key or index it sits under, its depth and its shape. */
interface Frame {
  readonly value: unknown
  readonly parent: Frame | null
  readonly segment: string | number | null
  readonly depth: number
  readonly shape: Shape
}

const pathOf = (frame: Frame | null): Array<string | number> => {
  const path: Array<string | number> = []
  for (let at = frame; at !== null && at.segment !== null; at = at.parent) path.push(at.segment)
  return path.reverse()
}

/** A plain object as a message or JSON carries one. */
export function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value) as unknown
  return proto === Object.prototype || proto === null
}

/** A caption's own colour markup, read as the editor reads it (`subtitle-cue-format.ts`). */
const FONT_TAG = /<font\b[^>]*>/gi
const FONT_COLOUR = /color\s*=\s*"?([^"\s>]+)"?/i

/** A text's `<font color>` that is not a colour: the one style an on-screen text reaches. */
function fontColourProblem(text: string): OpsAddressCode | null {
  if (!/<font/i.test(text)) return null
  for (const [tag] of text.matchAll(FONT_TAG)) {
    const colour = FONT_COLOUR.exec(tag)?.[1]
    if (colour !== undefined && !isColour(colour)) return 'not_a_colour'
  }
  return null
}

/** Where a string sits, as the rule reads it: its field's shape, and whether it is on-screen text or inline data. */
export interface StringPlace {
  readonly shape: Shape
  readonly onScreenText: boolean
  readonly inlineData: boolean
}

/** Why one string may not stand where it sits, or null. */
export function valueProblem(value: string, place: StringPlace): OpsAddressCode | null {
  const shaped = shapeProblem(place.shape, value)
  if (shaped) return shaped
  if (place.onScreenText) return fontColourProblem(value)
  if (!isLoadable(value)) return null
  if (place.inlineData && isInlineData(value)) return null
  return 'address'
}

/** Why one string of an operation may not stand where it is, or null. */
function stringProblem(kind: string, frame: Frame, value: string): OpsAddressCode | null {
  const path = pathOf(frame)
  return valueProblem(value, {
    shape: frame.shape,
    onScreenText: atPath(ON_SCREEN_TEXT_PATHS[kind], path),
    inlineData: atPath(INLINE_DATA_PATHS[kind], path),
  })
}

/** Why one key may not stand in an operation, and whether the key itself is named, or null. */
export function keyProblem(key: string): { code: OpsAddressCode; named: boolean } | null {
  // A key holding an address or a reserved name is never named back: the path stops at its holder.
  if (RESERVED_NAMES.has(key)) return { code: 'reserved_name', named: false }
  if (isLoadable(key)) return { code: 'address_in_key', named: false }
  if (isSourceKey(key)) return { code: 'source_field', named: true }
  return null
}

/** The children of a list or a plain object, in the order written, each with its shape. */
function childrenOf(
  frame: Frame,
  value: object,
): Frame[] | { problem: Frame | null; code: OpsAddressCode } {
  const depth = frame.depth + 1
  if (Array.isArray(value)) {
    // A list's entries keep the list's shape: every entry of `ids` is an id.
    return value.map((entry, i) => ({
      value: entry,
      parent: frame,
      segment: i,
      depth,
      shape: entryShape(frame.shape),
    }))
  }
  const children: Frame[] = []
  const recordShape = frame.segment === null ? null : shapeOfRecord(String(frame.segment))
  for (const [key, inner] of Object.entries(value)) {
    const child = {
      value: inner,
      parent: frame,
      segment: key,
      depth,
      shape: recordShape ?? shapeOfKey(key),
    }
    const problem = keyProblem(key)
    if (problem) return { problem: problem.named ? child : frame, code: problem.code }
    // The saved id of a missing file is the editor's own, kept by a project's open.
    if (key === SAVED_MEDIA_ID_FIELD) return { problem: child, code: 'source_field' }
    children.push(child)
  }
  return children
}

/**
 * The first part of a batch that may not reach the editor, or null: every
 * operation read whole, in order, stopping at the first problem or at either
 * of `OPS_WALK_LIMITS`.
 */
export function opsAddressProblem(ops: readonly unknown[]): OpsAddressProblem | null {
  let values = 0
  for (let index = 0; index < ops.length; index++) {
    const op = ops[index]
    const kind =
      typeof op === 'object' && op !== null && typeof (op as { op?: unknown }).op === 'string'
        ? (op as { op: string }).op
        : ''
    const refused = (frame: Frame | null, code: OpsAddressCode): OpsAddressProblem => ({
      index,
      path: pathOf(frame),
      code,
    })
    const stack: Frame[] = [{ value: op, parent: null, segment: null, depth: 0, shape: null }]
    while (stack.length > 0) {
      const frame = stack.pop()!
      const { value } = frame
      values += 1
      if (values > OPS_WALK_LIMITS.values) return refused(null, 'too_many_values')
      if (typeof value === 'string') {
        const code = stringProblem(kind, frame, value)
        if (code) return refused(frame, code)
        continue
      }
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        return refused(frame, 'not_json')
      }
      const shaped = nonStringShapeProblem(frame.shape, value, true)
      if (shaped) return refused(frame, shaped)
      if (typeof value !== 'object' || value === null) continue
      if (!Array.isArray(value) && !isPlainObject(value)) return refused(frame, 'not_json')
      if (frame.depth >= OPS_WALK_LIMITS.depth) return refused(frame, 'too_deep')
      const children = childrenOf(frame, value)
      if (!Array.isArray(children)) return refused(children.problem, children.code)
      // Read in the order written: the first problem in the batch is the one named.
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!)
    }
  }
  return null
}

// ── The refusal ─────────────────────────────────────────────────────────────

/** A key shown in a message as written only when it is a plain name. */
const PLAIN_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/

/** A field's path as a message shows it (`item.effects[0].effect.params`), never a value. */
export function fieldOf(path: ReadonlyArray<string | number>): string {
  let shown = ''
  for (const segment of path) {
    if (typeof segment === 'number') shown += `[${segment}]`
    else if (PLAIN_NAME.test(segment)) shown += shown ? `.${segment}` : segment
    else shown += '[…]'
  }
  return shown || '(the operation)'
}

const REFUSALS: Readonly<Record<OpsAddressCode, (field: string) => string>> = {
  source_field: (field) => `sets ${field}, a field no operation sets: ${MEDIA_FROM_LIBRARY}`,
  reserved_name: (field) =>
    `has a key named __proto__, constructor or prototype in ${field}, which no field is named`,
  not_a_colour: (field) =>
    `sets ${field} to something other than a colour (a hex colour, a colour function of numbers, or a colour's name)`,
  not_a_font: (field) =>
    `sets ${field} to something other than a font's name (letters, digits, spaces, "_", "-", "." and "'")`,
  not_an_id: (field) =>
    `sets ${field} to something other than an id (no spaces, brackets, commas, quotes, "#", ";", "=" or "<>", and never __proto__, constructor or prototype)`,
  address: (field) => `holds an address, link or file path in ${field}: ${MEDIA_FROM_LIBRARY}`,
  address_in_key: (field) =>
    `has a key holding an address, link or file path in ${field}: ${MEDIA_FROM_LIBRARY}`,
  not_json: (field) => `holds a value that is not JSON in ${field}`,
  too_deep: (field) => `is nested more than ${OPS_WALK_LIMITS.depth} levels deep in ${field}`,
  too_many_values: () =>
    `takes the batch past ${OPS_WALK_LIMITS.values} values; send the rest as another batch`,
}

/** Why one operation is refused, naming its field: the fixed words after the operation. */
export function opsAddressReason(problem: OpsAddressProblem): string {
  return REFUSALS[problem.code](fieldOf(problem.path))
}

/** The fixed words of a refusal: the operation's index, its field, and why. */
export function opsAddressMessage(problem: OpsAddressProblem): string {
  return `Operation ${problem.index} ${opsAddressReason(problem)}`
}
