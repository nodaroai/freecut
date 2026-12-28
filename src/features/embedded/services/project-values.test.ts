// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const toast = vi.hoisted(() => ({ warning: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import type { ProjectTimeline } from '@/types/project'
import { noticePartsLeftOut, readParentProject } from './project-values'

const ADDRESS = 'https://elsewhere.example/p.png'

/** Every key anywhere in a value, with its path. */
function keysIn(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((entry, i) => keysIn(entry, `${path}[${i}]`))
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, inner]) => [
    `${path}.${key}`,
    ...keysIn(inner, `${path}.${key}`),
  ])
}

const read = (timeline: unknown, mediaId: (id: string) => string | null = (id) => id) =>
  readParentProject({ timeline: timeline as ProjectTimeline }, mediaId)

const clip = (fields: Record<string, unknown> = {}) => ({
  id: 'clip',
  type: 'video',
  trackId: 'v1',
  from: 0,
  durationInFrames: 30,
  label: 'take.mp4',
  mediaId: 'm1',
  ...fields,
})

describe('a project a parent hands the editor', () => {
  it('keeps no field naming where a file lives, at any depth', () => {
    const { timeline, left } = read({
      tracks: [],
      items: [
        clip({
          src: ADDRESS,
          transcriptCaptions: {
            type: 'transcript',
            enabled: true,
            mediaId: 'm1',
            cues: [{ id: 'c1', startSeconds: 0, endSeconds: 1, text: 'hi' }],
            style: {
              type: 'image',
              src: ADDRESS,
              mediaId: '',
              fontSize: 40,
              nested: { thumbnailUrl: ADDRESS },
            },
          },
          effects: [
            {
              id: 'e1',
              effect: {
                type: 'gpu-effect',
                gpuEffectType: 'gpu-blur',
                params: { imageUrl: ADDRESS },
              },
            },
          ],
        }),
      ],
      compositions: [
        { id: 'seq', name: 'Seq', items: [clip({ id: 'inner', audioSrc: ADDRESS })], tracks: [] },
      ],
      transitions: [
        {
          id: 't1',
          leftClipId: 'a',
          rightClipId: 'b',
          properties: { reverseConformPath: 'x', amount: 1 },
        },
      ],
    })
    const keys = keysIn(timeline)
    expect(
      keys.filter((key) => /src|url|path$|reverseconform/i.test(key.split('.').at(-1) ?? '')),
    ).toEqual([])
    expect(JSON.stringify(timeline)).not.toContain('elsewhere.example')
    expect(
      (timeline!.items[0] as { transcriptCaptions?: { style?: object } }).transcriptCaptions!.style,
    ).toMatchObject({ fontSize: 40 })
    expect(left).toBeGreaterThan(0)
  })

  it('leaves out a value that is not of its field’s shape, and keeps the rest of the item', () => {
    const { timeline } = read({
      tracks: [],
      items: [
        {
          id: 'shape-1',
          type: 'shape',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: 'Shape',
          shapeType: 'unknown',
          fillColor: 'image-set("/p-fill" 1x)',
          strokeColor: '#fff',
        },
        {
          id: 'title',
          type: 'text',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: 'T',
          text: 'Hi',
          color: '#fff',
          fontFamily: 'Inter"]',
          backgroundColor: 'red), image-set("/p" 1x',
        },
      ],
      compositions: [
        { id: 'seq', name: 'Seq', items: [], tracks: [], backgroundColor: 'image-set("/p" 1x)' },
      ],
      markers: [{ id: 'k1', frame: 0, color: 'url(/p)' }],
    })
    const [shape, title] = timeline!.items as Array<Record<string, unknown>>
    expect(shape).toMatchObject({ id: 'shape-1', strokeColor: '#fff' })
    expect(shape).not.toHaveProperty('fillColor')
    expect(title).toMatchObject({ id: 'title', text: 'Hi', color: '#fff' })
    expect(title).not.toHaveProperty('fontFamily')
    expect(title).not.toHaveProperty('backgroundColor')
    expect(timeline!.compositions![0]).not.toHaveProperty('backgroundColor')
    expect(timeline!.markers![0]).toEqual({ id: 'k1', frame: 0 })
  })

  it('leaves out an entry whose own id is not an id', () => {
    const { timeline, left } = read({
      tracks: [],
      items: [
        {
          id: 'x),image-set("/p-mask" 1x',
          type: 'shape',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: 'Mask',
          shapeType: 'rectangle',
          isMask: true,
          fillColor: '#fff',
        },
        {
          id: '__proto__',
          type: 'text',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: 'T',
          text: 'x',
          color: '#fff',
        },
        clip(),
      ],
    })
    expect(timeline!.items.map((item) => item.id)).toEqual(['clip'])
    expect(left).toBe(2)
  })

  it('keeps on-screen texts and names whatever they say, at their exact places only', () => {
    const said = 'Visit https://nodaro.ai — Intro:Setup // Live'
    const { timeline, left } = read({
      tracks: [{ id: 'v1', name: said }],
      items: [
        {
          id: 'title',
          type: 'text',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: said,
          text: said,
          color: '#fff',
          textSpans: [{ text: said }],
        },
        {
          id: 'sub',
          type: 'subtitle',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: said,
          cues: [{ id: 'c1', startSeconds: 0, endSeconds: 1, text: said }],
          color: '#fff',
          source: { type: 'subtitle-import', fileName: 'a.srt', format: 'srt', importedAt: 1 },
        },
        {
          id: 'anim',
          type: 'lottie',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: 'A',
          mediaId: 'm1',
          frameRate: 30,
          totalFrames: 30,
          themeId: 'Dark mode',
          animationId: 'Main loop',
          textOverrides: { 's:Title': said },
        },
      ],
      compositions: [{ id: 'seq', name: said, items: [], tracks: [{ id: 'cv1', name: said }] }],
      markers: [{ id: 'k1', frame: 0, label: said, color: '#f08c3a' }],
    })
    expect(left).toBe(0)
    expect(JSON.stringify(timeline).split(said)).toHaveLength(11)
  })

  it('reads a value one level below an on-screen text as every other value', () => {
    const { timeline, left } = read({
      tracks: [],
      items: [
        {
          id: 'anim',
          type: 'lottie',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: 'A',
          mediaId: 'm1',
          frameRate: 30,
          totalFrames: 30,
          textOverrides: { 's:Title': { inner: ADDRESS } },
        },
        {
          id: 'title',
          type: 'text',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: { inner: ADDRESS },
          text: 'Hi',
          color: '#fff',
        },
      ],
    })
    expect(JSON.stringify(timeline)).not.toContain('elsewhere.example')
    expect(left).toBe(2)
  })

  it('reads every media id through the open project, and keeps aside one the project has no file for', () => {
    const arrived = new Map([['m1', 'new-m1']])
    const timeline0 = {
      tracks: [],
      items: [
        clip({ captionSource: { type: 'transcript', clipId: 'clip', mediaId: 'm1' } }),
        clip({ id: 'gone-1', mediaId: 'gone' }),
      ],
      compositions: [
        { id: 'seq', name: 'S', items: [clip({ id: 'inner', mediaId: 'gone' })], tracks: [] },
      ],
    }
    const { timeline } = read(timeline0, (id) => arrived.get(id) ?? null)
    const [first, second] = timeline!.items as Array<Record<string, unknown>>
    expect(first!.mediaId).toBe('new-m1')
    expect((first!.captionSource as { mediaId: string }).mediaId).toBe('new-m1')
    expect(first).not.toHaveProperty('missingMediaId')
    // The project has no file for "gone": a new live id no file has, the saved id kept beside it.
    expect(second!.mediaId).not.toBe('gone')
    expect(second!.missingMediaId).toBe('gone')
    const inner = timeline!.compositions![0]!.items[0] as Record<string, unknown>
    expect(inner).toMatchObject({ mediaId: second!.mediaId, missingMediaId: 'gone' })

    // Opened again once the file arrives, the kept id is read first.
    arrived.set('gone', 'new-gone')
    const again = read(timeline, (id) => arrived.get(id) ?? null).timeline!
    expect(again.items[1]).toMatchObject({ mediaId: 'new-gone' })
    expect(again.items[1]).not.toHaveProperty('missingMediaId')
  })

  it('reads a clip’s own media id before the saved id kept for it, so a file it was given since wins', () => {
    const { timeline, unowned } = read(
      { tracks: [], items: [clip({ mediaId: 'R', missingMediaId: 'S' })] },
      (id) => (id === 'R' ? 'R2' : null),
    )
    expect(timeline!.items[0]).toMatchObject({ mediaId: 'R2' })
    expect(timeline!.items[0]).not.toHaveProperty('missingMediaId')
    expect(unowned).toEqual([])
  })

  it('never reads another project’s media id as a live media id, wherever it is named', () => {
    const victim = 'other-project-file'
    const { timeline } = read(
      {
        tracks: [],
        items: [
          clip({
            mediaId: victim,
            transcriptCaptions: {
              type: 'transcript',
              mediaId: victim,
              enabled: true,
              updatedAt: 1,
            },
          }),
          clip({ id: 'c2', missingMediaId: victim, mediaId: victim }),
        ],
        compositions: [
          { id: 'seq', name: 'S', items: [clip({ id: 'inner', mediaId: victim })], tracks: [] },
        ],
      },
      () => null,
    )
    const live = JSON.stringify(timeline).match(/"mediaId":"[^"]*"/g) ?? []
    expect(live.length).toBeGreaterThan(0)
    expect(live.filter((entry) => entry.includes(victim))).toEqual([])
  })

  it('keeps an empty id as the editor writes it for none, and leaves nothing out for it', () => {
    const { timeline, left } = read({
      tracks: [],
      items: [
        {
          id: 'cap',
          type: 'text',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: 'Caption',
          text: 'Hi',
          color: '#fff',
          mediaId: '',
          captionSource: {
            type: 'subtitle-import',
            clipId: '',
            mediaId: '',
            fileName: 'a.srt',
            format: 'srt',
            importedAt: 1,
          },
        },
      ],
    })
    expect(left).toBe(0)
    expect(timeline!.items[0]).toMatchObject({
      mediaId: '',
      captionSource: { clipId: '', mediaId: '' },
    })
  })

  it.each([[['m1']], [{ id: 'm1' }], [7], ['a b']])(
    'leaves out an id field that does not hold an id (case %#)',
    (value) => {
      const seen: string[] = []
      const { timeline, left } = read(
        { tracks: [], items: [clip({ mediaId: value, trackId: value })] },
        (id) => {
          seen.push(id)
          return id
        },
      )
      expect(timeline!.items[0]).not.toHaveProperty('mediaId')
      expect(timeline!.items[0]).not.toHaveProperty('trackId')
      expect(seen).toEqual([])
      expect(left).toBe(2)
    },
  )

  it('keeps a list of ids as a list of ids only', () => {
    const { timeline, left } = read({
      tracks: [],
      items: [],
      topLevelSequenceIds: ['seq', 'x),y', 7],
      compositions: [{ id: 'seq', name: 'S', items: [], tracks: [] }],
    })
    expect((timeline as { topLevelSequenceIds?: string[] }).topLevelSequenceIds).toEqual(['seq'])
    expect(left).toBe(2)
  })

  it('holds a sequence’s colour controls to colours', () => {
    const { timeline, left } = read({
      tracks: [],
      items: [
        {
          id: 'use',
          type: 'composition',
          trackId: 'v1',
          from: 0,
          durationInFrames: 30,
          label: 'L',
          compositionId: 'seq',
          compositionWidth: 1920,
          compositionHeight: 1080,
          compositionControlOverrides: { fill: 'Big red', name: 'Jane' },
        },
      ],
      compositions: [
        {
          id: 'seq',
          name: 'Lower third',
          items: [],
          tracks: [],
          compositionControls: {
            version: 1,
            controls: [
              {
                id: 'fill',
                name: 'Fill',
                targetItemId: 'bar',
                property: 'shape.fillColor',
                kind: 'color',
                defaultValue: '#fff',
              },
              {
                id: 'stroke',
                name: 'Stroke',
                targetItemId: 'bar',
                property: 'shape.strokeColor',
                kind: 'color',
                defaultValue: 'Not a colour',
              },
              {
                id: 'name',
                name: 'Name',
                targetItemId: 't',
                property: 'text.text',
                kind: 'text',
                defaultValue: 'Name',
              },
            ],
          },
        },
      ],
    })
    expect(
      timeline!.compositions![0]!.compositionControls!.controls.map((control) => control.id),
    ).toEqual(['fill', 'name'])
    expect(
      (timeline!.items[0] as { compositionControlOverrides?: object }).compositionControlOverrides,
    ).toEqual({ name: 'Jane' })
    expect(left).toBe(2)
  })

  it('reads the project’s settings by the same rule', () => {
    const { metadata, left } = readParentProject(
      {
        metadata: {
          width: 1920,
          height: 1080,
          fps: 30,
          backgroundColor: 'image-set("/p" 1x)',
        } as never,
      },
      (id) => id,
    )
    expect(metadata).toEqual({ width: 1920, height: 1080, fps: 30 })
    expect(left).toBe(1)
  })

  it('reads only plain values, to a bounded depth', () => {
    let deep: unknown = 1
    for (let i = 0; i < 40; i++) deep = { a: deep }
    const { timeline, left } = read({ tracks: [], items: [clip({ deep, when: new Date(0) })] })
    expect(timeline!.items[0]).not.toHaveProperty('when')
    expect(JSON.stringify(timeline).split('"a"').length - 1).toBeLessThan(32)
    expect(left).toBeGreaterThanOrEqual(2)
  })

  it('tells the person once that parts were left out, and nothing when none were', () => {
    noticePartsLeftOut(0)
    expect(toast.warning).not.toHaveBeenCalled()
    noticePartsLeftOut(3)
    expect(toast.warning).toHaveBeenCalledTimes(1)
  })
})
