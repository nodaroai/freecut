// @vitest-environment node

// The rule against addresses read on the editor's real vocabulary: every
// operation the page itself builds, every effect with every one of its
// parameters, and random operations made of real fields pass; the same
// operations with a source field or a loading string planted anywhere in them
// do not.
import { describe, expect, it } from 'vite-plus/test'

import { opsAddressProblem } from '@/features/embedded/services/op-addresses'
import { GPU_EFFECT_REGISTRY, getGpuEffectDefaultParams } from '@/infrastructure/gpu-effects'
import { OPERATION_CATALOG } from './embedded-ops/catalog'

type Op = Record<string, unknown> & { op: string }

/** Titles, captions and labels as a person, a model or speech-to-text writes them. */
const SAID = [
  'Visit https://nodaro.ai',
  'AI：すごい',
  'Q&A:Live',
  'Chapter1:Intro',
  'URL(s)',
  'Data: results',
]

const TITLE_ITEM = (text: string) => ({
  id: 'ai-title-1734000000000-0',
  type: 'text',
  trackId: 'track-1',
  from: 30,
  durationInFrames: 90,
  label: text,
  text,
  textSpans: [{ text, color: '#ffffff', fontSize: 96, fontFamily: 'Inter', fontWeight: 'bold' }],
  spanLayout: 'inline',
  color: '#ffffff',
  fontSize: 96,
  fontFamily: 'Inter',
  fontWeight: 'bold',
  fontStyle: 'normal',
  underline: false,
  letterSpacing: 0,
  lineHeight: 1.1,
  textAlign: 'center',
  verticalAlign: 'middle',
  stroke: { width: 4, color: '#000000' },
  textShadow: { offsetX: 0, offsetY: 4, blur: 12, color: 'rgba(0, 0, 0, 0.55)' },
  backgroundColor: '#00000080',
  backgroundRadius: 12,
  textPadding: 24,
  textMotion: {
    in: {
      intensity: 1,
      order: 'forward',
      seed: 7,
      presetId: 'fade-up',
      durationFrames: 12,
      staggerFrames: 2,
      easing: 'ease-out',
      unit: 'word',
    },
    out: {
      intensity: 1,
      order: 'forward',
      seed: 7,
      presetId: 'fade-out',
      durationFrames: 10,
      staggerFrames: 0,
      easing: 'ease-in',
      unit: 'whole-clip',
    },
  },
  transform: { x: 0, y: 320, width: 1600, height: 240, rotation: 0, opacity: 1 },
})

/** Every operation shape the embedding page's own edit runs build, with the texts they carry. */
const PAGE_OPERATIONS = (text: string): Op[] => [
  { op: 'removeItems', ids: ['clip-1', 'ai-title-1734000000000-0'] },
  { op: 'removeKeyframes', itemId: 'clip-1', property: 'x' },
  {
    op: 'addKeyframe',
    itemId: 'clip-1',
    property: 'opacity',
    frame: 12,
    value: 0.5,
    easing: 'ease-in-out',
  },
  {
    op: 'addKeyframe',
    itemId: 'clip-1',
    property: 'volume',
    frame: 30,
    value: -12,
    easing: 'hold',
  },
  {
    op: 'setTransform',
    id: 'clip-1',
    transform: { x: -480, y: 0, width: 960, height: 1080, cornerRadius: 24 },
  },
  // The editor's own transform, sent back with a new y.
  {
    op: 'setTransform',
    id: 'cap-1',
    transform: {
      x: 0,
      y: 700,
      width: 1600,
      height: 200,
      rotation: 0,
      opacity: 1,
      anchorX: 0.5,
      anchorY: 0.5,
      cornerRadius: 0,
      aspectRatioLocked: true,
    },
  },
  {
    op: 'updateItem',
    id: 'clip-1',
    updates: { crop: { left: 0.1, right: 0.1, top: 0, bottom: 0 }, label: 'One person' },
  },
  {
    op: 'updateItem',
    id: 'clip-1',
    updates: { crop: { left: 0, right: 0, top: 0, bottom: 0 }, label: 'Interview:Final.mp4' },
  },
  { op: 'updateItem', id: 'cam-2', updates: { volume: -60 } },
  {
    op: 'updateItem',
    id: 'ai-title-1734000000000-0',
    updates: (({ type: _type, ...fields }) => fields)(TITLE_ITEM(text)),
  },
  { op: 'addItem', item: TITLE_ITEM(text) },
  { op: 'addTrack', kind: 'video' },
  {
    op: 'addTranscriptCaptions',
    mediaId: 'media-1',
    cues: [
      {
        text,
        start: 1,
        end: 2.5,
        words: [{ text: text.split(' ')[0] ?? text, start: 1, end: 1.4 }],
      },
    ],
    highlight: { color: '#FFD400' },
  },
  { op: 'removeSourceRanges', mediaId: 'media-1', ranges: [{ start: 3.2, end: 4.1 }] },
  { op: 'applyLook', mediaId: 'media-1', look: 'warm', amount: 0.6 },
  { op: 'removeEffects', effects: [{ itemId: 'clip-1', effectId: 'effect-1' }] },
  {
    op: 'placeMedia',
    ref: 'ai-music-k3j2',
    from: 0,
    durationInFrames: 900,
    syncLock: true,
    volumeDb: -18,
    fadeOutSeconds: 2,
    sourceStartSeconds: 4,
  },
  {
    op: 'placeMedia',
    ref: 'ai-broll-mine-1734000000000-1',
    from: 120,
    durationInFrames: 90,
    fit: 'cover',
  },
  { op: 'placeMedia', mediaId: 'media-2', from: 0, trackId: 'track-2' },
  { op: 'placeMedia', mediaId: 'media-2', from: 0, newTrack: 'above' },
  { op: 'fitItem', id: 'music-1', durationInFrames: 600, fadeOutSeconds: 1.5 },
  { op: 'splitItems', ids: ['clip-1'], frames: [120, 240] },
  { op: 'duplicateItems', ids: ['clip-1'] },
  { op: 'blurItems', ids: ['clip-1-copy'], radius: 30 },
  { op: 'setCanvas', width: 1080, height: 1920 },
  {
    op: 'createSequence',
    name: 'Clip 1',
    width: 1080,
    height: 1920,
    pieces: [
      {
        mediaId: 'media-1',
        sourceStart: 3,
        sourceEnd: 9,
        transform: { x: -420, y: 0, width: 1920, height: 1080 },
      },
    ],
  },
  { op: 'addMarkers', markers: [{ frame: 300, label: text, color: '#f08c3a' }] },
  { op: 'removeMarkers', ids: ['marker-1'] },
]

describe('the page’s own operations', () => {
  it('names only operations the editor runs', () => {
    const known = new Set(OPERATION_CATALOG.map((entry) => entry.op))
    for (const op of PAGE_OPERATIONS('Title')) expect(known.has(op.op), op.op).toBe(true)
  })

  it.each(SAID)('pass whole, with titles, captions and labels saying %j', (text) => {
    const ops = PAGE_OPERATIONS(text)
    expect(opsAddressProblem(ops)).toBeNull()
    for (const op of ops) expect(opsAddressProblem([op]), op.op).toBeNull()
  })
})

describe('every effect the editor has', () => {
  const effects = [...GPU_EFFECT_REGISTRY.keys()]

  it('is in the registry', () => {
    expect(effects.length).toBeGreaterThan(40)
  })

  it.each(effects)('%s passes with every parameter at its default', (gpuEffectType) => {
    const params = getGpuEffectDefaultParams(gpuEffectType)
    const effect = { type: 'gpu-effect', gpuEffectType, params }
    expect(
      opsAddressProblem([{ op: 'addEffect', itemId: 'clip-1', gpuEffectType, params }]),
    ).toBeNull()
    expect(opsAddressProblem([{ op: 'addEffect', itemId: 'clip-1', effect }])).toBeNull()
    expect(
      opsAddressProblem([
        {
          op: 'updateItem',
          id: 'clip-1',
          updates: { effects: [{ id: 'effect-1', enabled: true, effect }] },
        },
      ]),
    ).toBeNull()
  })
})

// ── Random operations from the real vocabulary ─────────────────────────────

/** A small seeded generator, so a failure names the seed that made it. */
function generator(seed: number) {
  let state = seed >>> 0 || 1
  const next = () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 0x1_0000_0000
  }
  const int = (n: number) => Math.floor(next() * n)
  const pick = <T>(list: readonly T[]): T => list[int(list.length)]!
  return { next, int, pick }
}

/** Fields of the editor's items and operations that hold no text, colour, font or id. */
const PLAIN_KEYS = [
  'from',
  'durationInFrames',
  'volume',
  'speed',
  'opacity',
  'rotation',
  'x',
  'y',
  'width',
  'height',
  'fadeIn',
  'fadeOut',
  'amount',
  'radius',
  'frame',
  'frames',
  'start',
  'end',
  'value',
  'easing',
  'transform',
  'crop',
  'params',
  'properties',
  'timing',
  'presentation',
  'direction',
  'blendMode',
  'textAlign',
  'verticalAlign',
  'fontWeight',
  'fontSize',
  'isReversed',
  'loop',
  'look',
  'kind',
  'sourceStart',
  'sourceEnd',
  'sourceStartSeconds',
  'pathVertices',
  'motionModifiers',
  'audioEqLowGainDb',
] as const
const PLAIN_STRINGS = [
  'ease-in-out',
  'center',
  'normal',
  'multiply',
  'fade',
  'from-left',
  'warm',
  'video',
  'hold',
  '16:9',
  '10:00',
  '1:30:05',
  'Note: kept',
  'and/or',
  '50%',
  'gpu-saturation',
  'effect:gpu-saturation:abc123:amount',
  'pathVertex:3:inX',
  's:Title',
  'cubic-bezier(0.4, 0, 0.2, 1)',
  'linear-gradient(90deg, #fff, #000)',
  'v1.2.3',
] as const

function plainValue(random: ReturnType<typeof generator>, depth: number): unknown {
  const roll = random.next()
  if (depth > 0 && roll < 0.2) return plainObject(random, depth - 1)
  if (depth > 0 && roll < 0.3)
    return Array.from({ length: random.int(4) }, () => plainValue(random, depth - 1))
  if (roll < 0.55) return random.pick(PLAIN_STRINGS)
  if (roll < 0.85) return Math.round(random.next() * 2000 - 1000) / 10
  if (roll < 0.95) return random.next() < 0.5
  return null
}

function plainObject(random: ReturnType<typeof generator>, depth: number): Record<string, unknown> {
  const object: Record<string, unknown> = {}
  for (let i = random.int(5); i >= 0; i--)
    object[random.pick(PLAIN_KEYS)] = plainValue(random, depth)
  return object
}

function randomOperation(random: ReturnType<typeof generator>): Op {
  return { ...plainObject(random, 5), op: random.pick(OPERATION_CATALOG).op }
}

/** Every object inside a value (the value itself included), where something can be planted. */
function objectsIn(value: unknown, into: Array<Record<string, unknown>> = []) {
  if (Array.isArray(value)) for (const entry of value) objectsIn(entry, into)
  else if (value && typeof value === 'object') {
    into.push(value as Record<string, unknown>)
    for (const inner of Object.values(value)) objectsIn(inner, into)
  }
  return into
}

const SOURCE_KEYS = [
  'src',
  'audioSrc',
  'thumbnailUrl',
  'thumbnail',
  'reverseConformSrc',
  'reverseConformPath',
  'reverseConformPreviewSrc',
  'reverseConformStatus',
  'href',
  'url',
  'imageUri',
  'filePath',
  'Src',
  'thumbnail_url',
  'audio-src',
  's​rc',
] as const
const LOADING_STRINGS = [
  'https://example.invalid/p.png',
  'HTTP://example.invalid',
  'blob:https://example.invalid/0',
  'data:image/png;base64,AAAA',
  '//example.invalid/p.png',
  '\\\\host\\share',
  'url(p.png)',
  'image-set("p" 1x)',
  '-webkit-image-set("p" 1x)',
  'h​ttps://example.invalid',
  'https%3A%2F%2Fexample.invalid',
  'https&#58;//example.invalid',
  'ｈｔｔｐｓ：／／x',
  'javascript:x',
] as const

describe('random operations from the real vocabulary', () => {
  const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1)

  it('pass when nothing is planted in them', () => {
    for (const seed of SEEDS) {
      const random = generator(seed)
      const batch = Array.from({ length: 1 + random.int(4) }, () => randomOperation(random))
      expect(opsAddressProblem(batch), `seed ${seed}`).toBeNull()
    }
  })

  it('are refused with a source field planted anywhere, whatever its value', () => {
    for (const seed of SEEDS) {
      const random = generator(seed)
      const batch = Array.from({ length: 1 + random.int(4) }, () => randomOperation(random))
      const where = random.pick(objectsIn(batch))
      where[random.pick(SOURCE_KEYS)] = random.pick([...LOADING_STRINGS, '', 0, null, { inner: 1 }])
      expect(opsAddressProblem(batch)?.code, `seed ${seed}`).toBe('source_field')
    }
  })

  it('are refused with a loading string planted anywhere, as a value or as a key', () => {
    for (const seed of SEEDS) {
      const random = generator(seed)
      const batch = Array.from({ length: 1 + random.int(4) }, () => randomOperation(random))
      const where = random.pick(objectsIn(batch))
      const loading = random.pick(LOADING_STRINGS)
      if (random.next() < 0.75)
        where[random.pick(PLAIN_KEYS)] = random.next() < 0.5 ? loading : [1, loading]
      else where[loading] = 1
      expect(['address', 'address_in_key'], `seed ${seed}`).toContain(
        opsAddressProblem(batch)?.code,
      )
    }
  })
})
