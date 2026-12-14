import { describe, expect, it, vi } from 'vitest'

// A saved project's media come in through Media, fetched only from where the
// parent keeps its media; nothing the file says about where an item's file
// lived survives the open.
vi.mock('../deps/media-library-contract', () => {
  let next = 0
  return {
    mediaLibraryService: {
      importMediaBlob: vi.fn(async () => {
        next += 1
        return { id: `new-${next}` }
      }),
    },
  }
})

import type { ProjectTimeline } from '@/types/project'
import { importMedia, readOpenedProject } from './cloud-project-media'
import { takeMediaOrigins } from './media-origins'

const entry = (mediaId: string, url: string) => ({
  mediaId,
  ref: `ref-${mediaId}`,
  url,
  name: `${mediaId}.mp4`,
  type: 'video/mp4',
})
const fetched = () => vi.mocked(fetch).mock.calls.map((call) => String(call[0]))

const stubFetch = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(new Blob(['bytes'], { type: 'video/mp4' }))),
  )

describe('fetching a saved project’s media', () => {
  // The module keeps the parent's list for the page's life: these run in order.
  it('follows its own fetch rule until the parent names its media origins', async () => {
    stubFetch()
    const { imported } = await importMedia(
      [
        entry('a', 'https://media.example/a.mp4'),
        entry('b', 'https://elsewhere.example/b.mp4'),
        entry('c', 'http://elsewhere.example/c.mp4'),
        entry('d', 'data:video/mp4;base64,AAAA'),
        entry('e', 'blob:https://elsewhere.example/0b0c'),
      ],
      'p1',
    )
    expect([...imported.keys()].sort()).toEqual(['a', 'b'])
    expect(fetched().sort()).toEqual([
      'https://elsewhere.example/b.mp4',
      'https://media.example/a.mp4',
    ])
  })

  it('fetches only from the origins the parent named, once it named them', async () => {
    stubFetch()
    takeMediaOrigins([
      'https://media.example',
      'not an origin',
      'https://cdn.example/path',
      'https://*.example',
    ])
    const { imported } = await importMedia(
      [
        entry('a', 'https://media.example/a.mp4'),
        entry('b', 'https://elsewhere.example/b.mp4'),
        entry('c', 'https://cdn.example/c.mp4'),
        entry('d', 'https://media.example.elsewhere.example/d.mp4'),
        entry('e', 'https://media.example:8443/e.mp4'),
      ],
      'p1',
    )
    expect([...imported.keys()]).toEqual(['a'])
    expect(fetched()).toEqual(['https://media.example/a.mp4'])
  })

  it('fetches nothing once the parent named none', async () => {
    stubFetch()
    takeMediaOrigins([])
    const { imported } = await importMedia([entry('a', 'https://media.example/a.mp4')], 'p1')
    expect(imported.size).toBe(0)
    expect(fetched()).toEqual([])
  })

  it('never follows a redirect', async () => {
    takeMediaOrigins(['https://media.example'])
    stubFetch()
    await importMedia([entry('a', 'https://media.example/a.mp4')], 'p1')
    expect(vi.mocked(fetch).mock.calls[0]![1]).toMatchObject({ redirect: 'error' })
  })

  it('keeps the list it has when a parent sends something that is not one', async () => {
    takeMediaOrigins(['https://media.example'])
    takeMediaOrigins('https://elsewhere.example')
    takeMediaOrigins(undefined)
    stubFetch()
    const { imported } = await importMedia(
      [entry('a', 'https://media.example/a.mp4'), entry('b', 'https://elsewhere.example/b.mp4')],
      'p1',
    )
    expect([...imported.keys()]).toEqual(['a'])
  })
})

describe('a saved project’s items', () => {
  const SOURCES = {
    src: 'https://elsewhere.example/x.mp4',
    audioSrc: 'https://elsewhere.example/x.mp3',
    thumbnailUrl: 'https://elsewhere.example/x.png',
    isReversed: true,
    reverseConformStatus: 'ready',
    reverseConformSrc: 'https://elsewhere.example/rev.mp4',
    reverseConformPath: 'content/other-project/rev.mp4',
    reverseConformPreviewSrc: 'blob:https://editor.example/0',
    reverseConformPreviewPath: 'media/other/cache/reverse-conform/k.mp4',
    reverseConformKey: 'k',
  }
  const sourceKeys = (item: object) =>
    Object.keys(item).filter((key) => /src|url|path|reverseconform/i.test(key))

  it('keep no saved source, whether their file came in, did not, or was never named', () => {
    const timeline = {
      items: [
        { id: 'arrived', type: 'video', mediaId: 'm1', ...SOURCES },
        { id: 'missing', type: 'video', mediaId: 'gone', ...SOURCES },
        { id: 'no-media', type: 'image', ...SOURCES },
        { id: 'title', type: 'text', text: 'Hi' },
      ],
      compositions: [
        {
          id: 'seq',
          items: [{ id: 'inner', type: 'audio', mediaId: 'gone', ...SOURCES }],
          tracks: [],
        },
      ],
    } as unknown as ProjectTimeline
    const missing = new Set<string>()

    const remapped = readOpenedProject({ timeline }, new Map([['m1', 'new-m1']]), missing).timeline!

    for (const item of [...remapped.items, ...remapped.compositions![0]!.items]) {
      expect(sourceKeys(item), item.id).toEqual([])
    }
    const [arrived, notArrived, noMedia, title] = remapped.items.map((item) => item.mediaId)
    expect(arrived).toBe('new-m1')
    expect(notArrived).not.toBe('gone')
    expect(remapped.items[1]).toMatchObject({ missingMediaId: 'gone' })
    // A file that did not arrive keeps its saved id aside wherever it is named, under one live id.
    expect(remapped.compositions![0]!.items[0]!.mediaId).toBe(notArrived)
    expect([noMedia, title]).toEqual([undefined, undefined])
    // A reversed clip stays reversed; the editor reverses it itself.
    expect(remapped.items[0]).toMatchObject({ isReversed: true })
    expect(remapped.items[3]).toEqual({ id: 'title', type: 'text', text: 'Hi' })
    expect([...missing]).toEqual(['gone'])
  })
})
