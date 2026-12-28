// @vitest-environment node

import { describe, expect, it } from 'vite-plus/test'

import { fieldOf, opsAddressMessage, opsAddressProblem } from './op-addresses'

type Op = Record<string, unknown> & { op: string }

const problemOf = (op: Op) => opsAddressProblem([op])
const codeOf = (op: Op) => problemOf(op)?.code ?? null
/** One string at a field no other rule reads: only the loadable reading decides. */
const inLabelFree = (value: unknown): Op => ({ op: 'moveItem', id: 'clip-1', from: 0, note: value })

describe('source fields', () => {
  it.each([
    'src',
    'audioSrc',
    'thumbnailUrl',
    'thumbnail',
    'reverseConformSrc',
    'reverseConformPath',
    'reverseConformPreviewSrc',
    'reverseConformPreviewPath',
    'reverseConformStatus',
    'reverseConformLocalStart',
    'srcset',
    'imageSrcSet',
    'url',
    'urls',
    'uri',
    'href',
    'fileHref',
    'filePath',
    'paths',
    'SRC',
    'Audio_Src',
    'thumbnail-url',
    'thumb.nail',
    's\u200brc',
    'ｓｒｃ',
  ])('refuses source field %# whatever its value, at any depth', (key) => {
    for (const value of ['', 'blob:x', 0, null, { inner: 1 }]) {
      expect(codeOf({ op: 'updateItem', id: 'a', updates: { [key]: value } }), key).toBe(
        'source_field',
      )
      expect(
        codeOf({ op: 'addItem', item: { effects: [{ effect: { params: { [key]: value } } }] } }),
      ).toBe('source_field')
    }
  })

  it.each([
    'sourceStart',
    'sourceEnd',
    'sourceStartSeconds',
    'mediaId',
    'ref',
    'toRef',
    'pathVertices',
    'pathClosed',
    'trimPathStart',
    'label',
    'trackId',
  ])('lets the editor’s own field %j through', (key) => {
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { [key]: 'clip-1' } })).toBeNull()
  })

  it('names the field, never its value', () => {
    const problem = problemOf({
      op: 'addItem',
      item: { type: 'image', src: 'https://example.invalid/p.png' },
    })
    expect(problem).toEqual({ index: 0, path: ['item', 'src'], code: 'source_field' })
    expect(opsAddressMessage(problem!)).toMatch(
      /^Operation 0 sets item\.src, a field no operation sets/,
    )
    expect(opsAddressMessage(problem!)).not.toContain('example')
  })
})

describe('strings', () => {
  it.each([
    'https://example.invalid/x.png',
    'HTTPS://EXAMPLE.INVALID',
    'blob:https://editor.invalid/0b0c',
    'data:image/png;base64,AAAA',
    'data: text',
    'javascript:alert(1)',
    'JavaScript: x',
    'vbscript:x',
    'foo:bar',
    '//example.invalid/x.png',
    'a//b',
    '\\\\server\\share',
    'c:\\file',
    'url(https://example.invalid/x.png)',
    'URL (x)',
    'h\u200bttps://example.invalid',
    'ht\ttps://example.invalid',
    'https\n://x',
    '  https://x  ',
    'ｈｔｔｐｓ：／／example.invalid',
    'https%3A%2F%2Fexample.invalid',
    '%2f%2fexample.invalid',
    'https&#58;//example.invalid',
    'https&colon;&sol;&sol;example.invalid',
    'https&#x3a;x',
    'a&bsol;b',
    'u&#114;l(x)',
    // Only once an invisible character, a tab or a line break is dropped does it hold a form.
    'foo\u200b:bar',
    'foo\t:bar',
    'foo\n:bar',
    'url\u200d(x)',
    '/\u2060/x',
    '/\r/x',
  ])('refuses string %#', (value) => {
    expect(codeOf(inLabelFree(value)), value).toBe('address')
  })

  it.each([
    'Welcome to the show',
    'Starts at 10:00',
    '16:9',
    '1:30:05',
    'Note: this is fine',
    'Ends with a colon:',
    'and/or',
    'A/B',
    '50%',
    '#FFB020',
    'oklch(0.7 0.1 200)',
    'rgba(255, 0, 115, 0.5)',
    'cubic-bezier(0.4, 0, 0.2, 1)',
    'Inter',
    'Noto Sans JP',
    'intro.mov',
    'v1.2.3',
    'ברוכים הבאים',
    '第1章：はじめに',
    'effect:gpu-saturation:abc123:amount',
    'pathVertex:3:inX',
    's:Title text',
    'b_86a43ead-aeab-458b-a932-1ed2df0c2b50',
    'agent-media-3f1c2b9e',
  ])('lets %j through', (value) => {
    expect(codeOf(inLabelFree(value)), value).toBeNull()
  })

  it('reads an editor id with a colon as an id only when it is whole', () => {
    expect(codeOf(inLabelFree('effect:gpu-saturation:abc123:amount'))).toBeNull()
    expect(codeOf(inLabelFree('effect:gpu-saturation:abc123:amount https:x'))).toBe('address')
    expect(codeOf(inLabelFree('pathVertex:3:https'))).toBe('address')
    expect(codeOf(inLabelFree('effect:a:b:c//x'))).toBe('address')
  })

  it('refuses a key holding an address, naming only the object that holds it', () => {
    const problem = problemOf({
      op: 'updateItem',
      id: 'a',
      updates: { textOverrides: { 'https://x': 'y' } },
    })
    expect(problem).toEqual({
      index: 0,
      path: ['updates', 'textOverrides'],
      code: 'address_in_key',
    })
    expect(opsAddressMessage(problem!)).not.toContain('https')
  })
})

describe('inline LUT data', () => {
  // Base64 holds "/", and "//" as often: read as any other string it would be refused.
  const lut = 'AAAA//8/AAAAAAAA'
  it('passes as data at its own field only', () => {
    expect(
      codeOf({ op: 'addEffect', itemId: 'a', gpuEffectType: 'gpu-lut', params: { lutData: lut } }),
    ).toBeNull()
    expect(
      codeOf({
        op: 'addEffect',
        itemId: 'a',
        effect: { type: 'gpu-effect', gpuEffectType: 'gpu-lut', params: { lutData: lut } },
      }),
    ).toBeNull()
    expect(
      codeOf({
        op: 'addItem',
        item: { effects: [{ id: 'e', effect: { params: { lutData: lut } } }] },
      }),
    ).toBeNull()
    expect(
      codeOf({
        op: 'updateItem',
        id: 'a',
        updates: { effects: [{ id: 'e', effect: { params: { lutData: lut } } }] },
      }),
    ).toBeNull()
    // The same text anywhere else is read as every string is.
    expect(codeOf({ op: 'addEffect', itemId: 'a', params: { other: lut } })).toBe('address')
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { lutData: lut } })).toBe('address')
  })

  it('is only whole base64 that does not start with a slash', () => {
    const at = (lutData: string) => codeOf({ op: 'addEffect', itemId: 'a', params: { lutData } })
    expect(at('//AAAAAAAAAA')).toBe('address')
    expect(at('AAA//https://x')).toBe('address')
    expect(at('AAA/')).toBeNull()
  })
})

describe('values that are not JSON', () => {
  it.each([
    ['a map', new Map([['src', 'https://x']])],
    ['a set', new Set(['https://x'])],
    ['a date', new Date(0)],
    ['a typed array', new Uint8Array(4)],
    ['a class instance', new (class Holder {})()],
  ])('refuses %s', (_name, value) => {
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { textOverrides: value } })).toBe(
      'not_json',
    )
  })
})

describe('limits', () => {
  it('refuses nesting past 32 levels, and reads up to it', () => {
    const nested = (levels: number) => {
      let value: unknown = 1
      for (let i = 0; i < levels; i++) value = { a: value }
      return value
    }
    // The operation is level 0, `deep` level 1: 30 more objects keep the deepest at level 31.
    expect(codeOf({ op: 'updateItem', id: 'a', deep: nested(31) })).toBeNull()
    expect(codeOf({ op: 'updateItem', id: 'a', deep: nested(32) })).toBe('too_deep')
  })

  it('refuses a batch past 250,000 values', () => {
    const half = new Array(125_000).fill(0)
    expect(opsAddressProblem([{ op: 'splitItems', ids: ['a'], frames: half }])).toBeNull()
    const problem = opsAddressProblem([
      { op: 'splitItems', ids: ['a'], frames: half },
      { op: 'splitItems', ids: ['a'], frames: half },
    ])
    expect(problem).toMatchObject({ index: 1, code: 'too_many_values' })
  })
})

describe('fieldOf', () => {
  it('shows plain names and indexes, and nothing of any other key', () => {
    expect(fieldOf(['item', 'effects', 0, 'effect', 'params'])).toBe(
      'item.effects[0].effect.params',
    )
    expect(fieldOf(['textOverrides', 'a key with spaces'])).toBe('textOverrides[…]')
    expect(fieldOf([])).toBe('(the operation)')
  })
})

describe('style functions', () => {
  it.each([
    'image-set("pixel?who=app" 1x)',
    '-webkit-image-set("pixel" 1x)',
    'red, image("pixel")',
    'cross-fade(red, blue)',
    '-webkit-cross-fade(a, b, 50%)',
    'element(#x)',
    '-moz-element(#x)',
    'src("pixel")',
    '@import "x"',
    'IMAGE-SET("x" 1x)',
    'image-set&#40;"x" 1x)',
    'image%2Dset("x" 1x)',
  ])('refuses style string %# where it is not on-screen text', (value) => {
    expect(codeOf(inLabelFree(value)), value).toBe('address')
  })

  it.each([
    'linear-gradient(90deg, #fff, #000)',
    'blur(4px)',
    'cubic-bezier(0.4, 0, 0.2, 1)',
    'my-image-set',
  ])('lets %j through', (value) => {
    expect(codeOf(inLabelFree(value)), value).toBeNull()
  })
})

describe('on-screen text', () => {
  const titles = [
    'Visit https://nodaro.ai',
    'AI：すごい',
    'URL(s)',
    'Q&A:Live',
    'Data: results',
    'image-set("x" 1x) is a CSS function',
  ]

  it.each(titles)('a title may say anything (case %#)', (text) => {
    expect(codeOf({ op: 'addText', text, label: text })).toBeNull()
    expect(
      codeOf({
        op: 'addItem',
        item: {
          type: 'text',
          text,
          label: text,
          textSpans: [{ text }],
          textLayoutDrafts: { single: { text }, twoSpans: [{ text }], threeSpans: [{ text }] },
        },
      }),
    ).toBeNull()
    expect(
      codeOf({ op: 'updateItem', id: 'a', updates: { text, label: text, textSpans: [{ text }] } }),
    ).toBeNull()
    expect(
      codeOf({
        op: 'addItem',
        item: {
          type: 'subtitle',
          cues: [{ id: 'c1', text }],
          sourceLabel: text,
          captionSource: { fileName: text },
        },
      }),
    ).toBeNull()
    expect(
      codeOf({
        op: 'updateItem',
        id: 'a',
        updates: {
          transcriptCaptions: { cues: [{ id: 'c1', text }] },
          textOverrides: { 's:Title': text, title_0: text },
        },
      }),
    ).toBeNull()
    expect(
      codeOf({
        op: 'addTranscriptCaptions',
        mediaId: 'm',
        cues: [{ text, start: 0, end: 1, words: [{ text, start: 0, end: 1 }] }],
      }),
    ).toBeNull()
    expect(codeOf({ op: 'addMarkers', markers: [{ frame: 0, label: text }] })).toBeNull()
    expect(codeOf({ op: 'placeMedia', mediaId: 'm', from: 0, label: text })).toBeNull()
    expect(codeOf({ op: 'placeAudio', mediaId: 'm', from: 0, label: text })).toBeNull()
  })

  it('is exempt only at its own paths: the same field anywhere else is read as every string', () => {
    const text = 'Visit https://nodaro.ai'
    for (const op of [
      { op: 'moveItem', id: 'a', from: 0, text },
      { op: 'addItem', item: { type: 'text', effects: [{ text }] } },
      { op: 'addItem', label: text, item: { type: 'text' } },
      { op: 'updateItem', id: 'a', label: text, updates: {} },
      { op: 'addTranscriptCaptions', mediaId: 'm', cues: [{ label: text, start: 0, end: 1 }] },
      {
        op: 'addItem',
        item: { type: 'text', textSpans: [{ text: 'ok', fontFamily: 'Inter', label: text }] },
      },
      { op: 'updateItem', id: 'a', updates: { compositionControlOverrides: { control: text } } },
    ] as Op[]) {
      expect(codeOf(op), JSON.stringify(op)).toBe('address')
    }
  })

  it('holds a caption’s colour markup to a colour', () => {
    const cue = (text: string) => ({
      op: 'addItem',
      item: { type: 'subtitle', cues: [{ id: 'c1', text }] },
    })
    expect(codeOf(cue('Here is <font color="#FFD400">how</font>'))).toBeNull()
    expect(codeOf(cue('<FONT size=2 color=red>x</FONT>'))).toBeNull()
    expect(codeOf(cue('<font color="image-set(x)">x</font>'))).toBe('not_a_colour')
    expect(codeOf(cue('<font color=url(x)>x</font>'))).toBe('not_a_colour')
  })
})

describe('colours', () => {
  it.each([
    '#fff',
    '#FFB020',
    '#3b82f6cc',
    '#0000',
    'rgba(0, 0, 0, 0.55)',
    'rgb(255 0 115 / 50%)',
    'oklch(0.65 0.20 250)',
    'hsl(200deg 50% 40%)',
    'white',
    'transparent',
    'currentColor',
    '',
  ])('accepts %j', (colour) => {
    for (const key of [
      'color',
      'fillColor',
      'strokeColor',
      'backgroundColor',
      'gradientStartColor',
      'gradientEndColor',
      'glowColor',
      'colorBack',
      'textColor',
    ]) {
      expect(
        codeOf({ op: 'updateItem', id: 'a', updates: { [key]: colour } }),
        `${key}: ${colour}`,
      ).toBeNull()
    }
    expect(
      codeOf({
        op: 'updateItem',
        id: 'a',
        updates: { textShadow: { color: colour }, stroke: { color: colour } },
      }),
    ).toBeNull()
  })

  it.each([
    'image-set("pixel?who=app" 1x)',
    'red), image-set("x" 1x',
    'red, blue',
    'red;background:red',
    'rgb(1,2,3) x',
    'var(--x)',
    'rgb(calc(1),2,3)',
    '#ggg',
  ])('refuses value %# in a colour field', (value) => {
    expect(codeOf({ op: 'addItem', item: { type: 'shape', fillColor: value } })).toBe(
      'not_a_colour',
    )
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { gradientEndColor: value } })).toBe(
      'not_a_colour',
    )
    expect(
      codeOf({
        op: 'addEffect',
        itemId: 'a',
        gpuEffectType: 'gpu-glow',
        params: { glowColor: value },
      }),
    ).toBe('not_a_colour')
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { colorOverrides: { '0': value } } })).toBe(
      'not_a_colour',
    )
  })

  it('reads colour-named fields that hold no colour by their value: numbers and flags pass', () => {
    expect(
      codeOf({
        op: 'addEffect',
        itemId: 'a',
        params: { colorBoost: 1.2, originalColors: true, matchSourceColor: false },
      }),
    ).toBeNull()
  })

  it('holds a gradient map’s own stops to hex colours', () => {
    const stops = (customStops: string) =>
      codeOf({
        op: 'addEffect',
        itemId: 'a',
        gpuEffectType: 'gpu-gradient-map',
        params: { preset: 'custom', customStops },
      })
    expect(stops('#000004, #420a68, #fca50a')).toBeNull()
    expect(stops('#000, red), image-set("x" 1x')).toBe('not_a_colour')
    expect(stops('red')).toBe('not_a_colour')
  })
})

describe('font names', () => {
  it.each([
    'Inter',
    'Noto Sans JP',
    'Playfair Display SC',
    'M PLUS 1p',
    "Gilda's Serif",
    'Font_2.0',
  ])('accepts %j', (fontFamily) => {
    expect(codeOf({ op: 'addText', text: 'x', fontFamily })).toBeNull()
    expect(
      codeOf({ op: 'updateItem', id: 'a', updates: { textSpans: [{ text: 'x', fontFamily }] } }),
    ).toBeNull()
  })

  it.each(['Inter"]', 'Inter&display=x', 'Inter#x', 'Inter, serif', '"Inter"', ' Inter', ''])(
    'refuses font name %#',
    (fontFamily) => {
      expect(codeOf({ op: 'addText', text: 'x', fontFamily })).toBe('not_a_font')
    },
  )
})

describe('ids', () => {
  it.each([
    'clip-1',
    'e2366239-9f75-4779-9273-602749030af1',
    'ai-title-1734000000000-2',
    'b_86a43ead',
  ])('accepts %j', (id) => {
    expect(codeOf({ op: 'addItem', item: { id, type: 'text', trackId: id } })).toBeNull()
    expect(codeOf({ op: 'removeItems', ids: [id, id] })).toBeNull()
    expect(codeOf({ op: 'removeEffects', effects: [{ itemId: id, effectId: id }] })).toBeNull()
  })

  it.each([
    'x),image-set("pixel" 1x)',
    'a b',
    'a,b',
    'a"b',
    "a'b",
    'a#b',
    'a[b]',
    'a;b',
    'a=b',
    'a<b>',
    'a\u0000b',
    'a\tb',
    '__proto__',
    'constructor',
    'prototype',
  ])('refuses id %#', (id) => {
    expect(codeOf({ op: 'addItem', item: { id, type: 'shape', isMask: true } })).toBe('not_an_id')
    expect(codeOf({ op: 'removeItems', ids: ['ok', id] })).toBe('not_an_id')
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { linkedGroupId: id } })).toBe('not_an_id')
    expect(codeOf({ op: 'addItem', item: { type: 'video', mediaId: id } })).toBe('not_an_id')
  })
})

describe('reserved names', () => {
  it.each(['__proto__', 'constructor', 'prototype'])(
    'refuses reserved name %# as a key anywhere, naming only its holder',
    (key) => {
      const updates = JSON.parse(`{"textOverrides": {"${key}": "x"}}`) as Record<string, unknown>
      const problem = problemOf({ op: 'updateItem', id: 'a', updates })
      expect(problem).toEqual({
        index: 0,
        path: ['updates', 'textOverrides'],
        code: 'reserved_name',
      })
      expect(codeOf(JSON.parse(`{"op": "moveItem", "${key}": 1}`) as Op)).toBe('reserved_name')
    },
  )
})

describe('names and a lottie’s own ids', () => {
  it('lets a sequence’s or a track’s name say anything, as on-screen text', () => {
    expect(codeOf({ op: 'createSequence', name: 'Intro:Setup // Live', pieces: [] })).toBeNull()
    expect(codeOf({ op: 'addTrack', kind: 'video', name: 'Live//Studio' })).toBeNull()
  })

  it('lets a lottie name its themes and animations as its file does', () => {
    expect(
      codeOf({
        op: 'updateItem',
        id: 'a',
        updates: { themeId: 'Dark mode', animationId: 'Main loop (v2)' },
      }),
    ).toBeNull()
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { themeId: 'a\u0000b' } })).toBe(
      'not_an_id',
    )
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { animationId: '__proto__' } })).toBe(
      'not_an_id',
    )
  })
})

describe('the places of on-screen text', () => {
  it('are exact: a value one level below one is read as every other value', () => {
    expect(codeOf({ op: 'addText', text: { inner: 'https://x.example' } })).toBe('address')
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { label: ['https://x.example'] } })).toBe(
      'address',
    )
    expect(
      codeOf({ op: 'addMarkers', markers: [{ frame: 0, label: { inner: 'https://x.example' } }] }),
    ).toBe('address')
  })
})

describe('id fields', () => {
  it.each([[['m1']], [{ id: 'm1' }], [7], ['']])(
    'hold an id and nothing else (case %#)',
    (value) => {
      expect(
        codeOf({ op: 'addItem', item: { type: 'video', trackId: 'v1', mediaId: value } }),
      ).toBe('not_an_id')
      expect(codeOf({ op: 'moveItem', id: 'a', from: 0, trackId: value })).toBe('not_an_id')
    },
  )

  it('hold a list of ids where they name several, and a null where an operation clears one', () => {
    expect(codeOf({ op: 'removeItems', ids: ['a', 'b'] })).toBeNull()
    expect(codeOf({ op: 'removeItems', ids: 'a' })).toBe('not_an_id')
    expect(codeOf({ op: 'removeItems', ids: [['a']] })).toBe('not_an_id')
    expect(codeOf({ op: 'setTransformParent', id: 'a', parentItemId: null })).toBeNull()
  })
})

describe('the saved id a project keeps for a missing file', () => {
  it('is never set by an operation', () => {
    expect(codeOf({ op: 'updateItem', id: 'a', updates: { missingMediaId: 'm1' } })).toBe(
      'source_field',
    )
    expect(
      codeOf({ op: 'addItem', item: { type: 'video', mediaId: 'm1', missingMediaId: 'm2' } }),
    ).toBe('source_field')
  })
})
