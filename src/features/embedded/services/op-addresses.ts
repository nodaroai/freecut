/**
 * No address and no source field in the operations a parent sends
 * (NODARO_APPLY_OPS). Media reach the timeline only from the editor's own
 * Media: an operation names a file by its media id, or by the `ref` of an
 * import the parent started, and never by where the file lives. The bridge
 * reads every operation whole, at every depth, every key and every string,
 * before anything is prepared or applied, and refuses the whole batch at the
 * first part that breaks the rule. A batch is refused, never cleaned. The
 * operations engine reads each operation again (`src/app/embedded-edit-ops.ts`),
 * so the rule holds for whatever calls it.
 *
 * SOURCE KEYS, refused whatever their value (`isSourceKey`), read lower-cased
 * without "_", "-", ".", spaces and invisible characters: any key that begins
 * with `reverseconform`, `src`, `url`, `uri` or `href`, ends in `src`,
 * `srcset`, `url`, `uri`, `href` or `path` (with or without a plural "s"), or
 * is `thumbnail`.
 *
 * RESERVED NAMES: `__proto__`, `constructor` and `prototype` are refused as a
 * key anywhere and as the value of an id field (the editor indexes items,
 * media and compositions by id in plain objects).
 *
 * LOADABLE STRINGS, refused in every string and every key (`isLoadable`), read
 * as a URL parser reads them (compatibility forms undone, invisible
 * characters, tabs and line breaks dropped, the ends trimmed, lower-cased) and
 * again with ASCII percent escapes and character references decoded: a scheme
 * (a letter-led word straight before a colon with something other than a
 * space after it: `https:`, `blob:x`, `data:…`, any `xxx:y`), a string that
 * starts `javascript:`, `vbscript:`, `livescript:` or `data:` whatever
 * follows, `//` anywhere, any backslash, and a CSS function that loads
 * (`url(`, `image-set(`, `image(`, `cross-fade(`, `element(`, `src(`, with or
 * without a vendor prefix) or `@import`. The editor's own ids written with a
 * colon (`EDITOR_COLON_IDS`: an effect's keyframe property, a path vertex's, a
 * lottie slot's override key), matched whole, are no scheme. Times and ratios
 * ("12:30", "16:9") are not either: a scheme starts with a letter.
 *
 * ON-SCREEN TEXT (`ON_SCREEN_TEXT_PATHS`): the texts the editor only ever
 * draws or lists as text (a text item's text and spans, caption and subtitle
 * cues and their words, an item's or a marker's label, a lottie's text
 * overrides) are not given the loadable reading: a title may name a web
 * address. Exact paths per operation (`ITEM_TEXT` says what the editor does
 * with each), so a field of the same name anywhere else is read as every
 * string is; a `<font color>` inside one still holds a colour.
 *
 * SHAPES, for the fields whose value the editor writes into a style or a
 * selector (`fieldShape`): a colour field (a key that begins or ends with
 * "color", and every value of a lottie's `colorOverrides`) holds a colour (hex,
 * a colour function of numbers, or a colour's name); a gradient map's
 * `customStops` holds hex colours separated by commas; `fontFamily` holds a
 * font's name; an id field (`id`, `ids`, and keys ending in `Id` or `Ids`)
 * holds an id: no "(", ")", ",", quotes, "#", "[", "]", "{", "}", "<", ">",
 * ";", "=", backslash, whitespace or control character.
 *
 * INLINE DATA (`INLINE_DATA_PATHS`): a LUT effect carries its colour table as
 * base64 text (`params.lutData`), whose alphabet holds "/". At exactly those
 * paths a whole base64 value that does not start with "/" passes, up to
 * `INLINE_DATA_MAX_CHARS` characters.
 *
 * JSON ONLY: every value is a string, a number, a boolean, null, a list or a
 * plain object. Anything else a message can carry (a Map, a Blob, a Date…) is
 * refused, so no part of an operation is out of the walk's reach.
 *
 * LIMITS (`OPS_WALK_LIMITS`): 32 levels of nesting (an operation is level 0;
 * the deepest field an operation has is about 7 down) and 250,000 values in a
 * batch. Past either, the batch is refused before anything more is read.
 *
 * A refusal has a fixed `code` and a message naming the operation's index and
 * the field's path, never a value: a key that is itself refused for holding an
 * address or a reserved name is named by the path of the object holding it,
 * and a key that is not a plain name is shown as `[…]`.
 *
 * The platform that relays agents' batches holds them to the same rule where
 * the two overlap; this module is the editor's own copy and depends on nothing.
 */

/** The most the walk reads before it refuses a batch. */
const OPS_WALK_LIMITS = { depth: 32, values: 250_000 } as const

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
export function isSourceKey(key: string): boolean {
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

/**
 * The editor's own ids written with a colon, matched whole: an effect's
 * keyframe property (`effect:<effect type>:<effect id>:<parameter>`), a path
 * vertex's (`pathVertex:<n>:<component>`), and a lottie slot's override key
 * (`s:<slot id>`). Only the scheme reading is waived for them.
 */
const EDITOR_COLON_IDS: readonly RegExp[] = [
  /^effect:[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{1,64}$/,
  /^pathVertex:\d{1,6}:(?:positionX|positionY|inX|inY|outX|outY)$/,
  /^s:[\p{L}\p{N} _.-]{1,128}$/u,
]

/** A scheme: a letter-led word straight before a colon with something other than a space after it. */
const SCHEME = /(?:^|[^a-z0-9+.-])[a-z][a-z0-9+.-]*:(?!\s|$)/
/** A string a browser runs or decodes as an address whatever follows the colon. */
const LEADING_SCRIPT_OR_DATA = /^(?:javascript|vbscript|livescript|data):/
/** A CSS function that loads what it names, with or without a vendor prefix, and `@import`. */
const CSS_LOADING =
  /(?:^|[^a-z0-9_-])(?:-webkit-|-moz-|-o-|-ms-)?(?:url|image-set|image|cross-fade|element|src)\s*\(|@import/
/** ASCII percent escapes and character references, decoded once to read the forms again. */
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

/**
 * A string with no character a loadable form needs: ASCII letters, digits,
 * spaces and punctuation that cannot start, join or hide one (no ".", ":",
 * "/", "\\", "@", "%", "&", "(", nothing outside ASCII). Read no further.
 */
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

/** Whether one reading holds a loadable form. */
const loadableIn = (read: string, colonId: boolean): boolean =>
  (!colonId && SCHEME.test(read)) ||
  LEADING_SCRIPT_OR_DATA.test(read) ||
  read.includes('//') ||
  read.includes('\\') ||
  CSS_LOADING.test(read)

/**
 * Whether a string holds a form a browser or a URL parser loads or resolves: a
 * scheme, `//`, a backslash or a CSS function that loads; read as a URL parser reads it, and
 * again with its ASCII percent escapes and character references decoded.
 */
function isLoadable(text: string): boolean {
  if (PLAIN.test(text)) return false
  const folded = text.normalize('NFKC')
  // An editor id as written and as folded: no character folds into a scheme past the check.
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
type FieldPattern = readonly string[]

const atPath = (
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
 * The texts of a timeline item the editor only draws or lists as text: in the
 * preview, the renderer and the panels it is drawn (React text, canvas
 * `fillText`, glyphs), shown as a `title` or `aria-label`, used as a React key
 * or a render-cache key, written into exported subtitles, and, for a label, in
 * a file name the workspace cleans of every character a path needs
 * (`sanitizeWorkspaceFileName`) and as a file-name ending that picks a GIF or
 * WebP decoder. A lottie's text override is written only into its text
 * layer's string (`lottie-text.ts`). None of it is fetched, run, or written
 * into a style or a selector; the one style a text reaches, a caption's
 * `<font color>`, is held to a colour (`fontColourProblem`).
 */
const ITEM_TEXT = (item: string): FieldPattern[] => [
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
type Shape = 'colour' | 'colour-stops' | 'font' | 'id' | null

/** Names the editor's indexes would read as their own machinery. */
const RESERVED_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/** The shape of a key's value, as its key reads. */
function shapeOfKey(key: string): Shape {
  const read = keyReading(key)
  if (read === 'customstops') return 'colour-stops'
  if (read === 'fontfamily') return 'font'
  if (/^colou?r|colou?r$/.test(read)) return 'colour'
  if (key === 'id' || key === 'ids' || /Ids?$/.test(key)) return 'id'
  return null
}

/** The shape of each value of a record, as the record's key reads: a lottie's colour overrides hold colours. */
const shapeOfRecord = (key: string): Shape =>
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
const isId = (value: string): boolean => !NOT_IN_AN_ID.test(value) && !RESERVED_NAMES.has(value)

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
    case null:
      return null
  }
}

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
function isPlainObject(value: object): value is Record<string, unknown> {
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

/** Why one string may not stand where it is, or null. */
function stringProblem(kind: string, frame: Frame, value: string): OpsAddressCode | null {
  const shaped = shapeProblem(frame.shape, value)
  if (shaped) return shaped
  const path = pathOf(frame)
  if (atPath(ON_SCREEN_TEXT_PATHS[kind], path)) return fontColourProblem(value)
  if (!isLoadable(value)) return null
  if (atPath(INLINE_DATA_PATHS[kind], path) && isInlineData(value)) return null
  return 'address'
}

/** Why one key may not stand in an operation, and whether the key itself is named, or null. */
function keyProblem(key: string): { code: OpsAddressCode; named: boolean } | null {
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
      shape: frame.shape,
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
