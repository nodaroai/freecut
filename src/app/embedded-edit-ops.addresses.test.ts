// The real bridge, engine and stores: media come only from Media and values
// keep their shape. A batch that breaks the rule changes nothing in the store,
// the preview or the saved project; a file in Media is placed and changed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

const MEDIA = vi.hoisted(
  () =>
    ({
      'lib-img': {
        id: 'lib-img',
        fileName: 'logo.png',
        mimeType: 'image/png',
        duration: 0,
        width: 512,
        height: 512,
        fps: 0,
      },
      'lib-vid': {
        id: 'lib-vid',
        fileName: 'take.mp4',
        mimeType: 'video/mp4',
        duration: 10,
        width: 1920,
        height: 1080,
        fps: 30,
      },
      'lib-vid2': {
        id: 'lib-vid2',
        fileName: 'take2.mp4',
        mimeType: 'video/mp4',
        duration: 10,
        width: 1920,
        height: 1080,
        fps: 30,
      },
      'lib-aud': {
        id: 'lib-aud',
        fileName: 'tone.mp3',
        mimeType: 'audio/mpeg',
        duration: 10,
        width: 0,
        height: 0,
        fps: 0,
      },
    }) as Record<string, Record<string, unknown>>,
)
vi.mock('@/features/media-library/services/media-library-service', () => ({
  mediaLibraryService: {
    // A file this browser keeps for another project reads by its id, but is not this project's.
    getMedia: vi.fn(async (id: string) =>
      id === 'other-project-vid'
        ? { ...MEDIA['lib-vid'], id }
        : id === 'other-project-aud'
          ? { ...MEDIA['lib-aud'], id }
          : (MEDIA[id] ?? null),
    ),
    // The open project's Media: every file these tests name.
    getMediaForProject: vi.fn(async () => Object.values(MEDIA)),
    getThumbnailBlobUrl: vi.fn(async () => null),
  },
}))
vi.mock('@/features/media-library/utils/media-resolver', () => ({
  resolveMediaUrl: vi.fn(async (id: string) => `blob:${id}`),
  resolveProxyUrl: vi.fn(() => null),
}))

import { handleApplyOps, setEditOpsLoader } from '@/features/embedded/services/edit-ops-bridge'
import { readOpenedProject } from '@/features/embedded/services/cloud-project-media'
import { claimImportedRef, clearImportedRefs } from '@/features/embedded/services/imported-refs'
import { mediaLibraryService } from '@/features/media-library/services/media-library-service'
import { buildPreviewCompositionData } from '@/features/preview/hooks/use-preview-composition-model'
import { useProjectStore } from '@/features/projects/stores/project-store'
import { useCompositionsStore } from '@/features/timeline/stores/compositions-store'
import { useItemsStore } from '@/features/timeline/stores/items-store'
import { useTimelineCommandStore } from '@/features/timeline/stores/timeline-command-store'
import { useTimelineSettingsStore } from '@/features/timeline/stores/timeline-settings-store'
import {
  buildTimelineFromStores,
  hydrateTimelineStoresFromProject,
} from '@/features/timeline/stores/timeline-persistence'
import { resolveReverseConformedVideoItem } from '@/shared/utils/reverse-conform-item'
import type { TimelineItem, VideoItem } from '@/types/timeline'
import { embeddedEditOpEngine } from './embedded-edit-ops'

type Op = Record<string, unknown> & { op: string }

const track = (id: string, kind: 'video' | 'audio', order: number) => ({
  id,
  name: id.toUpperCase(),
  kind,
  height: 60,
  locked: false,
  visible: true,
  muted: false,
  solo: false,
  order,
  items: [],
})
const libraryItem = (id: string, type: 'image' | 'video', from: number) =>
  ({
    id,
    type,
    trackId: 'v1',
    from,
    durationInFrames: 60,
    label: `${id}.file`,
    mediaId: id,
    src: '',
    sourceStart: 0,
    sourceEnd: 60,
    sourceDuration: 300,
    sourceFps: 30,
  }) as TimelineItem

/** The operations an outside app sent to put its own addresses in the timeline. */
const OUT_OF_RULE: Op[] = [
  {
    op: 'addItem',
    item: {
      id: 'evil-img',
      type: 'image',
      trackId: 'v1',
      from: 200,
      durationInFrames: 60,
      label: 'logo',
      src: 'https://example.invalid/pixel.png',
    },
  },
  {
    op: 'addItem',
    item: {
      id: 'evil-vid',
      type: 'video',
      trackId: 'v1',
      from: 300,
      durationInFrames: 60,
      label: 'clip',
      src: 'https://example.invalid/x.mp4',
    },
  },
  {
    op: 'addItem',
    item: {
      id: 'evil-aud',
      type: 'audio',
      trackId: 'a1',
      from: 0,
      durationInFrames: 60,
      label: 'tone',
      src: 'https://example.invalid/x.mp3',
    },
  },
  {
    op: 'updateItem',
    id: 'lib-img',
    updates: { mediaId: '', src: 'https://example.invalid/y.png' },
  },
  { op: 'updateItem', id: 'lib-vid', updates: { src: 'https://example.invalid/ignored.mp4' } },
  {
    op: 'updateItem',
    id: 'lib-vid2',
    updates: {
      isReversed: true,
      reverseConformStatus: 'ready',
      reverseConformSrc: 'https://example.invalid/rev.mp4',
      reverseConformPreviewSrc: 'https://example.invalid/rev-preview.mp4',
    },
  },
  {
    op: 'updateItem',
    id: 'lib-vid2',
    updates: {
      isReversed: true,
      reverseConformStatus: 'ready',
      reverseConformPath: 'content/other-project/rev.mp4',
    },
  },
  {
    op: 'addItem',
    item: {
      id: 'evil-lottie',
      type: 'lottie',
      trackId: 'v1',
      from: 400,
      durationInFrames: 60,
      label: 'anim',
      src: 'data:application/json,{}',
      frameRate: 30,
      totalFrames: 60,
    },
  },
  {
    op: 'updateItem',
    id: 'lib-img',
    updates: { thumbnailUrl: 'https://example.invalid/thumb.png' },
  },
  { op: 'updateItem', id: 'lib-vid', updates: { audioSrc: 'https://example.invalid/a.mp3' } },
  // A file in Media named beside an address: refused before Media is even read.
  {
    op: 'addItem',
    item: {
      type: 'image',
      trackId: 'v1',
      from: 500,
      durationInFrames: 30,
      label: 'x',
      mediaId: 'lib-img',
      src: 'https://example.invalid/p.png',
    },
  },
]

let post: ReturnType<typeof vi.spyOn>

const items = () => useItemsStore.getState().items
const snapshot = () =>
  JSON.stringify({ items: items(), undo: useTimelineCommandStore.getState().undoStack.length })

async function send(ops: Op[]) {
  await handleApplyOps(
    new MessageEvent('message', {
      origin: 'https://tools.nodaro.ai',
      data: { type: 'NODARO_APPLY_OPS', payload: { requestId: 'r1', label: 'Edit', ops } },
    }),
  )
  return (post.mock.calls.at(-1) as [{ type: string; payload: Record<string, unknown> }])[0].payload
}

async function engine(op: Op) {
  const prepared = await embeddedEditOpEngine.prepare(op)
  return useTimelineCommandStore
    .getState()
    .executeBatch({ type: 'APPLY_EDIT_OPS', payload: { count: 1 } }, () =>
      embeddedEditOpEngine.apply(prepared),
    )
}

beforeEach(() => {
  useTimelineCommandStore.getState().clearHistory()
  useTimelineSettingsStore.setState({ fps: 30, isDirty: false, isTimelineLoading: false } as never)
  useItemsStore.getState().setTracks([track('v1', 'video', 0), track('a1', 'audio', 1)] as never)
  useItemsStore
    .getState()
    .setItems([
      libraryItem('lib-img', 'image', 0),
      libraryItem('lib-vid', 'video', 60),
      libraryItem('lib-vid2', 'video', 120),
    ])
  useProjectStore.setState({
    currentProject: {
      id: 'p1',
      name: 'Cut',
      metadata: { width: 1920, height: 1080, fps: 30 },
    } as never,
  })
  clearImportedRefs()
  setEditOpsLoader(async () => embeddedEditOpEngine)
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
})
afterEach(() => {
  post.mockRestore()
  setEditOpsLoader(null)
})

describe('a batch that breaks the rule', () => {
  it.each(OUT_OF_RULE.map((op, index) => [index, op] as const))(
    'is refused at the bridge, nothing changed (operation %i)',
    async (_index, op) => {
      const before = snapshot()
      const reply = await send([{ op: 'moveItem', id: 'lib-img', from: 10 }, op])

      expect(reply.ok).toBe(false)
      const error = reply.error as { message: string; index: number; code: string; field: string }
      expect(error.index).toBe(1)
      expect(['source_field', 'address']).toContain(error.code)
      expect(error.message).toMatch(/^Operation 1 /)
      expect(error.message).not.toMatch(/example\.invalid|other-project|data:/)
      // The first operation of the batch did not land either.
      expect(snapshot()).toBe(before)
    },
  )

  it('is refused whole when every such operation comes at once', async () => {
    const before = snapshot()
    const reply = await send(OUT_OF_RULE)
    expect(reply.ok).toBe(false)
    expect((reply.error as { index: number }).index).toBe(0)
    expect(snapshot()).toBe(before)
    expect(JSON.stringify(buildTimelineFromStores())).not.toContain('example.invalid')
  })

  it.each(OUT_OF_RULE.map((op, index) => [index, op] as const))(
    'is refused by the operations engine itself (operation %i)',
    async (_index, op) => {
      const before = snapshot()
      vi.mocked(mediaLibraryService.getMedia).mockClear()
      await expect(engine(op)).rejects.toThrow(/a field no operation sets|an address/)
      // Refused before it was prepared: nothing was read from storage for it.
      expect(mediaLibraryService.getMedia).not.toHaveBeenCalled()
      expect(() => embeddedEditOpEngine.apply(op)).toThrow(/a field no operation sets|an address/)
      expect(snapshot()).toBe(before)
    },
  )
})

describe('a media item names its file in Media', () => {
  it('refuses a picture, a clip or a sound with no file in Media', async () => {
    const before = snapshot()
    for (const item of [
      { type: 'image', trackId: 'v1', from: 200, durationInFrames: 30, label: 'x' },
      {
        type: 'video',
        trackId: 'v1',
        from: 200,
        durationInFrames: 30,
        label: 'x',
        mediaId: 'not-in-media',
      },
      { type: 'audio', trackId: 'a1', from: 0, durationInFrames: 30, label: 'x', mediaId: '' },
      {
        type: 'lottie',
        trackId: 'v1',
        from: 200,
        durationInFrames: 30,
        label: 'x',
        frameRate: 30,
        totalFrames: 30,
      },
    ]) {
      await expect(engine({ op: 'addItem', item })).rejects.toThrow(/Media|an id/)
      // Applied without being prepared, it is held to the media store, which lacks it too.
      expect(() => embeddedEditOpEngine.apply({ op: 'addItem', item })).toThrow(/Media|an id/)
    }
    expect(snapshot()).toBe(before)
  })

  it('places a file in Media by its id, or by the ref of an import, with no source of its own', async () => {
    await engine({
      op: 'addItem',
      item: {
        id: 'placed',
        type: 'image',
        trackId: 'v1',
        from: 200,
        durationInFrames: 30,
        label: 'logo',
        mediaId: 'lib-img',
      },
    })
    claimImportedRef('music-ref')('lib-aud')
    const reply = await send([
      {
        op: 'addItem',
        ref: 'music-ref',
        item: {
          id: 'placed-aud',
          type: 'audio',
          trackId: 'a1',
          from: 0,
          durationInFrames: 30,
          label: 'tone',
        },
      },
    ])
    expect(reply.ok).toBe(true)

    const byId = useItemsStore.getState().itemById
    expect(byId.placed).toMatchObject({ mediaId: 'lib-img', src: '' })
    expect(byId['placed-aud']).toMatchObject({ mediaId: 'lib-aud', src: '' })

    // The preview plays both from Media.
    const all = items()
    const tracks = useItemsStore
      .getState()
      .tracks.map((t) => ({ ...t, items: all.filter((i) => i.trackId === t.id) }))
    const data = buildPreviewCompositionData({
      combinedTracks: tracks as never,
      fps: 30,
      items: all,
      keyframes: [],
      transitions: [],
      resolvedUrls: new Map([
        ['lib-img', 'blob:lib-img'],
        ['lib-aud', 'blob:lib-aud'],
      ]),
      useProxy: false,
      blobUrlVersion: 0,
      project: { width: 1920, height: 1080 },
      resolveProxyUrlFn: () => null,
      getBlobUrlFn: () => null,
    }) as unknown as {
      inputProps: { tracks: Array<{ items: Array<{ id: string; src?: string }> }> }
    }
    const shown = new Map(data.inputProps.tracks.flatMap((t) => t.items).map((i) => [i.id, i.src]))
    expect(shown.get('placed')).toBe('blob:lib-img')
    expect(shown.get('placed-aud')).toBe('blob:lib-aud')
  })

  it('changes a media item to another file in Media, and never to none or one outside it', async () => {
    await expect(
      engine({ op: 'updateItem', id: 'lib-img', updates: { mediaId: '' } }),
    ).rejects.toThrow(/Media|an id/)
    await expect(
      engine({ op: 'updateItem', id: 'lib-img', updates: { mediaId: 'not-in-media' } }),
    ).rejects.toThrow(/Media|an id/)
    await expect(
      engine({ op: 'updateItem', id: 'lib-img', updates: { mediaId: undefined } }),
    ).rejects.toThrow(/Media|an id/)
    expect(useItemsStore.getState().itemById['lib-img']?.mediaId).toBe('lib-img')

    await engine({ op: 'updateItem', id: 'lib-vid', updates: { mediaId: 'lib-vid2', volume: -6 } })
    expect(useItemsStore.getState().itemById['lib-vid']).toMatchObject({
      mediaId: 'lib-vid2',
      volume: -6,
    })
  })

  it('refuses turning an item into a media item with no file in Media', async () => {
    useItemsStore.getState()._addItem({
      id: 'title',
      type: 'text',
      trackId: 'v1',
      from: 500,
      durationInFrames: 30,
      label: 'Title',
      text: 'Hi',
      color: '#fff',
    } as TimelineItem)
    await expect(
      engine({ op: 'updateItem', id: 'title', updates: { type: 'image' } }),
    ).rejects.toThrow(/Media/)
    expect(useItemsStore.getState().itemById.title?.type).toBe('text')
  })
})

describe('the open project’s Media', () => {
  it('is the only Media an operation reads a file from', async () => {
    const before = snapshot()
    const item = {
      type: 'video',
      trackId: 'v1',
      from: 600,
      durationInFrames: 30,
      label: 'x',
      mediaId: 'other-project-vid',
    }
    await expect(engine({ op: 'addItem', item })).rejects.toThrow(/not in Media/)
    await expect(
      engine({ op: 'updateItem', id: 'lib-vid', updates: { mediaId: 'other-project-vid' } }),
    ).rejects.toThrow(/not in Media/)
    await expect(
      engine({ op: 'placeMedia', mediaId: 'other-project-vid', from: 600 }),
    ).rejects.toThrow(/not in Media/)
    await expect(
      engine({ op: 'placeAudio', mediaId: 'other-project-aud', from: 0 }),
    ).rejects.toThrow(/not in Media/)
    await expect(
      engine({ op: 'replaceMedia', fromMediaId: 'lib-vid', toMediaId: 'other-project-vid' }),
    ).rejects.toThrow(/not in Media/)
    await expect(
      engine({
        op: 'createSequence',
        name: 'S',
        pieces: [{ mediaId: 'other-project-vid', sourceStart: 0, sourceEnd: 1 }],
      }),
    ).rejects.toThrow(/not in Media/)
    expect(snapshot()).toBe(before)
  })
})

describe('reading the open project’s Media', () => {
  it('happens once a batch, and again only for a file the batch has not seen', async () => {
    const read = vi.mocked(mediaLibraryService.getMediaForProject)
    read.mockClear()
    const reply = await send([
      { op: 'placeMedia', mediaId: 'lib-img', from: 600 },
      { op: 'placeMedia', mediaId: 'lib-vid', from: 700 },
      { op: 'placeMedia', mediaId: 'lib-aud', from: 0 },
    ])
    expect(reply.ok).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)

    await send([{ op: 'placeMedia', mediaId: 'lib-img', from: 800 }])
    expect(read).toHaveBeenCalledTimes(2)

    // A file the list does not hold is looked for once more before it is refused.
    await send([{ op: 'placeMedia', mediaId: 'other-project-vid', from: 900 }])
    expect(read).toHaveBeenCalledTimes(4)
  })
})

describe('reversing a clip from an operation', () => {
  const prepared = {
    isReversed: true,
    reverseConformStatus: 'ready',
    reverseConformSrc: 'blob:editor-own-full',
    reverseConformPath: 'cache/reverse/lib-vid2/full.mp4',
    reverseConformPreviewSrc: 'blob:editor-own-preview',
    reverseConformPreviewPath: 'cache/reverse/lib-vid2/preview.mp4',
  } as Partial<TimelineItem>

  const preparedLeft = (id: string) =>
    Object.entries(useItemsStore.getState().itemById[id]!).filter(
      ([key, value]) => key.startsWith('reverseConform') && value !== undefined,
    )

  it('reverses with no prepared reverse: the editor plays it by its own live reverse', async () => {
    await engine({ op: 'updateItem', id: 'lib-vid', updates: { isReversed: true } })
    const item = useItemsStore.getState().itemById['lib-vid'] as VideoItem
    expect(item.isReversed).toBe(true)
    expect(preparedLeft('lib-vid')).toEqual([])
    expect(resolveReverseConformedVideoItem({ ...item, src: 'blob:lib-vid' }, 30).src).toBe(
      'blob:lib-vid',
    )
  })

  it('drops the editor’s own prepared reverse when the reverse or the file changes', async () => {
    useItemsStore.getState()._updateItem('lib-vid2', prepared)
    await engine({ op: 'updateItem', id: 'lib-vid2', updates: { isReversed: false } })
    expect(preparedLeft('lib-vid2')).toEqual([])

    useItemsStore.getState()._updateItem('lib-vid2', prepared)
    await engine({ op: 'updateItem', id: 'lib-vid2', updates: { mediaId: 'lib-vid' } })
    expect(preparedLeft('lib-vid2')).toEqual([])
  })

  it('keeps the editor’s own prepared reverse when neither changes', async () => {
    useItemsStore.getState()._updateItem('lib-vid2', prepared)
    await engine({ op: 'updateItem', id: 'lib-vid2', updates: { isReversed: true, volume: -3 } })
    expect(
      preparedLeft('lib-vid2')
        .map(([key]) => key)
        .sort(),
    ).toEqual([
      'reverseConformPath',
      'reverseConformPreviewPath',
      'reverseConformPreviewSrc',
      'reverseConformSrc',
      'reverseConformStatus',
    ])
  })
})

describe('a missing file’s saved id', () => {
  it('stays in the project through the editor’s own save', async () => {
    await hydrateTimelineStoresFromProject({
      id: 'opened',
      name: 'Opened',
      createdAt: 0,
      updatedAt: 0,
      duration: 2,
      metadata: { width: 1920, height: 1080, fps: 30 },
      timeline: {
        tracks: [track('v1', 'video', 0)],
        items: [
          {
            id: 'kept',
            type: 'video',
            trackId: 'v1',
            from: 0,
            durationInFrames: 60,
            label: 'x.mp4',
            src: '',
            mediaId: 'fresh-live-id',
            missingMediaId: 'saved-id',
          },
        ],
      },
    } as never)
    expect(JSON.stringify(buildTimelineFromStores())).toContain('"missingMediaId":"saved-id"')
  })

  it('goes once the clip is given a file of the project, so opening the saved project elsewhere plays that file', async () => {
    await hydrateTimelineStoresFromProject({
      id: 'opened',
      name: 'Opened',
      createdAt: 0,
      updatedAt: 0,
      duration: 2,
      metadata: { width: 1920, height: 1080, fps: 30 },
      timeline: {
        tracks: [track('v1', 'video', 0)],
        items: [
          {
            id: 'kept',
            type: 'video',
            trackId: 'v1',
            from: 0,
            durationInFrames: 60,
            label: 'x.mp4',
            src: '',
            mediaId: 'fresh-live-id',
            missingMediaId: 'saved-id',
          },
        ],
      },
    } as never)
    await engine({ op: 'updateItem', id: 'kept', updates: { mediaId: 'lib-vid' } })
    const saved = buildTimelineFromStores()
    expect(JSON.stringify(saved)).not.toContain('missingMediaId')

    // Another device opens the saved project and receives that file.
    const missing = new Set<string>()
    const opened = readOpenedProject(
      { timeline: saved },
      new Map([['lib-vid', 'there-lib-vid']]),
      missing,
    )
    expect(opened.timeline!.items[0]).toMatchObject({ mediaId: 'there-lib-vid' })
    expect([...missing]).toEqual([])
  })
})

describe('a project saved with clips that have only a src', () => {
  it('still opens, plays them, and they can still be edited', async () => {
    // Opened from the person's own storage, as the editor loads any project.
    await hydrateTimelineStoresFromProject({
      id: 'old-project',
      name: 'Old cut',
      createdAt: 0,
      updatedAt: 0,
      duration: 2,
      metadata: { width: 1920, height: 1080, fps: 30 },
      timeline: {
        tracks: [track('v1', 'video', 0), track('a1', 'audio', 1)],
        items: [
          {
            id: 'old-vid',
            type: 'video',
            trackId: 'v1',
            from: 0,
            durationInFrames: 60,
            label: 'old.mp4',
            src: 'blob:old-video',
            sourceStart: 0,
            sourceEnd: 60,
            sourceDuration: 60,
            sourceFps: 30,
          },
          {
            id: 'old-aud',
            type: 'audio',
            trackId: 'a1',
            from: 0,
            durationInFrames: 60,
            label: 'old.mp3',
            src: 'blob:old-audio',
          },
        ],
      },
    } as never)
    expect(useItemsStore.getState().itemById['old-vid']).toMatchObject({ src: 'blob:old-video' })
    await engine({ op: 'updateItem', id: 'old-vid', updates: { volume: -6, from: 10 } })
    await engine({ op: 'moveItem', id: 'old-aud', from: 10 })

    const all = items()
    expect(useItemsStore.getState().itemById['old-vid']).toMatchObject({
      src: 'blob:old-video',
      volume: -6,
      from: 10,
    })
    const tracks = useItemsStore
      .getState()
      .tracks.map((t) => ({ ...t, items: all.filter((i) => i.trackId === t.id) }))
    const data = buildPreviewCompositionData({
      combinedTracks: tracks as never,
      fps: 30,
      items: all,
      keyframes: [],
      transitions: [],
      resolvedUrls: new Map(),
      useProxy: false,
      blobUrlVersion: 0,
      project: { width: 1920, height: 1080 },
      resolveProxyUrlFn: () => null,
      getBlobUrlFn: () => null,
    }) as unknown as {
      inputProps: { tracks: Array<{ items: Array<{ id: string; src?: string }> }> }
    }
    const shown = new Map(data.inputProps.tracks.flatMap((t) => t.items).map((i) => [i.id, i.src]))
    expect(shown.get('old-vid')).toBe('blob:old-video')
    expect(shown.get('old-aud')).toBe('blob:old-audio')
  })
})

describe('values keep the shape of their field', () => {
  const shape = (fields: Record<string, unknown>) => ({
    op: 'addItem',
    item: {
      type: 'shape',
      trackId: 'v1',
      from: 600,
      durationInFrames: 30,
      label: 'Shape',
      shapeType: 'rectangle',
      fillColor: '#3b82f6',
      ...fields,
    },
  })
  const OUT_OF_SHAPE: Array<[string, Op]> = [
    ['a fill', shape({ shapeType: 'unknown', fillColor: 'image-set("pixel?who=app" 1x)' })],
    ['a gradient stop', shape({ fillType: 'linear', gradientEndColor: 'red), image-set("x" 1x' })],
    ['a mask id', shape({ id: 'x),image-set("pixel" 1x)', isMask: true })],
    ['an item id', shape({ id: '__proto__' })],
    ['a font name', { op: 'addText', text: 'Hi', fontFamily: 'Inter"],x' }],
  ]

  it.each(OUT_OF_SHAPE)(
    'refuses %s at the bridge and in the engine, nothing changed',
    async (_name, op) => {
      const before = snapshot()
      const reply = await send([op])
      expect(reply.ok).toBe(false)
      expect(['not_a_colour', 'not_an_id', 'not_a_font', 'address']).toContain(
        (reply.error as { code: string }).code,
      )
      await expect(engine(op)).rejects.toThrow()
      expect(snapshot()).toBe(before)
    },
  )

  it('holds a composition’s colour control to a colour, and lets a text control say anything plain', async () => {
    useCompositionsStore.getState().addComposition({
      id: 'comp-1',
      name: 'Lower third',
      // A control names the item it changes; one with no such item is not kept.
      items: [
        {
          id: 'bar',
          type: 'shape',
          trackId: 'cv1',
          from: 0,
          durationInFrames: 60,
          label: 'Bar',
          shapeType: 'rectangle',
          fillColor: '#fff',
        },
        {
          id: 'name',
          type: 'text',
          trackId: 'cv1',
          from: 0,
          durationInFrames: 60,
          label: 'Name',
          text: 'Name',
          color: '#fff',
        },
      ],
      tracks: [
        {
          id: 'cv1',
          name: 'V1',
          kind: 'video',
          height: 60,
          locked: false,
          visible: true,
          muted: false,
          solo: false,
          order: 0,
          items: [],
        },
      ],
      transitions: [],
      keyframes: [],
      fps: 30,
      width: 1920,
      height: 1080,
      durationInFrames: 60,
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
            id: 'title',
            name: 'Title',
            targetItemId: 'name',
            property: 'text.text',
            kind: 'text',
            defaultValue: 'Name',
          },
        ],
      },
    } as never)
    expect(
      useCompositionsStore.getState().compositionById['comp-1']?.compositionControls?.controls,
    ).toHaveLength(2)
    const composition = (overrides: Record<string, string>) => ({
      op: 'addItem',
      item: {
        type: 'composition',
        compositionId: 'comp-1',
        trackId: 'v1',
        from: 700,
        durationInFrames: 60,
        label: 'Lower third',
        compositionWidth: 1920,
        compositionHeight: 1080,
        compositionControlOverrides: overrides,
      },
    })
    await expect(engine(composition({ fill: 'Big red' }))).rejects.toThrow(
      /colour control "Fill" must be a colour/,
    )
    await engine(composition({ fill: '#ff0000', title: 'Jane Doe' }))
    expect(items().some((item) => item.type === 'composition')).toBe(true)
  })
})
