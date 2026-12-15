import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// NODARO_LOAD_VIDEO fetches a parent's video only from where the parent keeps
// its media, and a project it restores keeps no saved source on its items.
// The stand-ins are the ones the other NODARO_LOAD_VIDEO tests use.
vi.mock('../deps/projects-contract', async () => {
  const { create } = await import('zustand')
  type P = { id: string }
  let next = 0
  const useProjectStore = create(() => ({
    currentProject: null as P | null,
    projects: [] as P[],
    createProject: vi.fn(async () => {
      next += 1
      const project = { id: `project-${next}` }
      useProjectStore.setState({ currentProject: project })
      return project
    }),
  }))
  return { useProjectStore }
})
vi.mock('../deps/media-library-contract', async () => {
  const { create } = await import('zustand')
  let next = 0
  return {
    mediaLibraryService: {
      importMediaBlob: vi.fn(async () => {
        next += 1
        return { id: `media-${next}` }
      }),
    },
    mediaProcessorService: {
      processMedia: vi.fn(async () => ({
        metadata: { type: 'video', width: 320, height: 180, fps: 30, codec: 'avc' },
      })),
    },
    useMediaLibraryStore: create(() => ({
      currentProjectId: null,
      isLoading: false,
      mediaItems: [],
      loadMediaItems: async () => {},
    })),
  }
})
const notices = vi.hoisted(() => ({ warning: vi.fn() }))
vi.mock('sonner', () => ({ toast: notices }))
vi.mock('./embedded-workspace', () => ({ ensureEmbeddedWorkspaceMounted: vi.fn(async () => {}) }))
vi.mock('./timeline-add', () => ({
  addMediaToTimelineAtPlayhead: vi.fn(async () => ({ track: 'A1', at: 0 })),
}))
vi.mock('@/infrastructure/storage', () => ({
  updateProject: vi.fn(),
  getProject: vi.fn(async (id: string) => ({ id })),
}))

import { useProjectStore } from '../deps/projects-contract'
import { useEmbeddedStore } from '../stores/embedded-store'
import { initEmbeddedMessageHandler } from './embedded-message-handler'
import { updateProject } from '@/infrastructure/storage'

const ORIGIN = 'https://app.nodaro.ai'
const openEditor = vi.fn()
let post: ReturnType<typeof vi.spyOn>

const send = (type: string, payload: Record<string, unknown>) =>
  window.dispatchEvent(
    new MessageEvent('message', {
      origin: ORIGIN,
      // The framing page is the sender; under jsdom the window is its own parent.
      source: window,
      data: { type, payload },
    }),
  )
type Posted = { type: string; payload: Record<string, unknown> }
const posted = (type: string) =>
  post.mock.calls.map((call: unknown[]) => call[0] as Posted).filter((m: Posted) => m.type === type)
const currentId = () => useProjectStore.getState().currentProject?.id ?? null

beforeAll(() => {
  initEmbeddedMessageHandler({ openEditor, saveLocation: () => () => {} })
})
beforeEach(() => {
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  openEditor.mockReset()
  useEmbeddedStore.setState({ isImporting: false, pendingVideoImport: null })
  useProjectStore.setState({ currentProject: { id: 'previous' } as never })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(new Blob(['video'], { type: 'video/mp4' }))),
  )
})

const fetched = () => vi.mocked(fetch).mock.calls.map((call) => String(call[0]))

// The module keeps the parent's list for the page's life: these run in order.
describe('NODARO_LOAD_VIDEO fetches a video only from where the parent keeps its media', () => {
  it('follows its own fetch rule until the parent names its media origins', async () => {
    send('NODARO_LOAD_VIDEO', { videoUrl: 'https://cdn.example/a.mp4' })
    await vi.waitFor(() => expect(openEditor).toHaveBeenCalledOnce())
    expect(fetched()).toEqual(['https://cdn.example/a.mp4'])

    useEmbeddedStore.setState({ isImporting: false })
    send('NODARO_LOAD_VIDEO', { videoUrl: 'http://elsewhere.example/a.mp4' })
    await vi.waitFor(() => expect(posted('FREECUT_ERROR')).toHaveLength(1))
    expect(fetched()).toEqual(['https://cdn.example/a.mp4'])
  })

  it('once the parent named its media origins, fetches from no other, and the open project stays', async () => {
    send('NODARO_LOAD_VIDEO', { mediaOrigins: ['https://media.example'] })
    await vi.waitFor(() => expect(openEditor).toHaveBeenCalledOnce())
    openEditor.mockReset()
    useProjectStore.setState({ currentProject: { id: 'previous' } as never })
    useEmbeddedStore.setState({ isImporting: false })

    send('NODARO_LOAD_VIDEO', { videoUrl: 'https://cdn.example/a.mp4' })
    await vi.waitFor(() => expect(posted('FREECUT_ERROR')).toHaveLength(1))
    expect(fetched()).toEqual([])
    expect(openEditor).not.toHaveBeenCalled()
    expect(currentId()).toBe('previous')

    useEmbeddedStore.setState({ isImporting: false })
    send('NODARO_LOAD_VIDEO', { videoUrl: 'https://media.example/a.mp4' })
    await vi.waitFor(() => expect(openEditor).toHaveBeenCalledOnce())
    expect(fetched()).toEqual(['https://media.example/a.mp4'])
  })

  it('takes a video the parent sends as bytes from anywhere: it fetches nothing', async () => {
    send('NODARO_LOAD_VIDEO', {
      videoUrl: 'https://cdn.example/a.mp4',
      videoBuffer: new ArrayBuffer(8),
    })
    await vi.waitFor(() => expect(openEditor).toHaveBeenCalledOnce())
    expect(fetched()).toEqual([])
  })
})

describe('NODARO_LOAD_VIDEO and the media origins it names', () => {
  it('takes the list even from a load it does not start, and never follows a redirect', async () => {
    useEmbeddedStore.setState({ isImporting: true })
    send('NODARO_LOAD_VIDEO', { mediaOrigins: ['https://late.example'] })
    useEmbeddedStore.setState({ isImporting: false })

    const errors = posted('FREECUT_ERROR').length
    send('NODARO_LOAD_VIDEO', { videoUrl: 'https://media.example/a.mp4' })
    await vi.waitFor(() => expect(posted('FREECUT_ERROR').length).toBeGreaterThan(errors))
    expect(fetched()).toEqual([])

    await vi.waitFor(() => expect(useEmbeddedStore.getState().isImporting).toBe(false))
    send('NODARO_LOAD_VIDEO', { videoUrl: 'https://late.example/a.mp4' })
    await vi.waitFor(() => expect(openEditor).toHaveBeenCalledOnce())
    expect(fetched()).toEqual(['https://late.example/a.mp4'])
    expect(vi.mocked(fetch).mock.calls[0]![1]).toMatchObject({ redirect: 'error' })
  })
})

describe('NODARO_LOAD_VIDEO restores a saved project with no saved sources', () => {
  it('drops every saved source, in the timeline and in its sequences', async () => {
    const sources = {
      src: 'https://elsewhere.example/x.mp4',
      audioSrc: 'https://elsewhere.example/x.mp3',
      thumbnailUrl: 'https://elsewhere.example/x.png',
      isReversed: true,
      reverseConformStatus: 'ready',
      reverseConformSrc: 'https://elsewhere.example/rev.mp4',
      reverseConformPath: 'content/other-project/rev.mp4',
    }
    const projectJson = JSON.stringify({
      project: {
        id: 'saved',
        name: 'Saved',
        schemaVersion: 15,
        metadata: { width: 1920, height: 1080, fps: 30 },
        timeline: {
          tracks: [],
          items: [
            { id: 'clip', type: 'video', mediaId: 'old-media', ...sources },
            { id: 'legacy', type: 'image', ...sources },
            { id: 'title', type: 'text', text: 'Hi' },
          ],
          compositions: [
            {
              id: 'seq',
              items: [{ id: 'inner', type: 'audio', mediaId: 'other-media', ...sources }],
              tracks: [],
            },
          ],
        },
      },
    })
    notices.warning.mockClear()
    send('NODARO_LOAD_VIDEO', { videoBuffer: new ArrayBuffer(8), projectJson })
    await vi.waitFor(() => expect(openEditor).toHaveBeenCalledOnce())
    // Parts were left out: the person is told once.
    expect(notices.warning).toHaveBeenCalledTimes(1)

    const timeline = vi.mocked(updateProject).mock.calls.at(-1)![1].timeline as {
      items: Array<Record<string, unknown>>
      compositions: Array<{ items: Array<Record<string, unknown>> }>
    }
    for (const item of [...timeline.items, ...timeline.compositions[0]!.items]) {
      expect(
        Object.keys(item).filter((key) => /src|url|path|reverseconform/i.test(key)),
        String(item.id),
      ).toEqual([])
    }
    expect(timeline.items[0]).toMatchObject({ id: 'clip', isReversed: true })
    expect(timeline.items[0]!.mediaId).toMatch(/^media-/)
    // A file the main timeline never named is kept aside: no live media id is it.
    expect(timeline.compositions[0]!.items[0]).toMatchObject({ missingMediaId: 'other-media' })
    expect(JSON.stringify(timeline)).not.toMatch(/"mediaId":"other-media"/)
    expect(timeline.items[2]).toMatchObject({ id: 'title', type: 'text', text: 'Hi' })
  })
})

describe('NODARO_LOAD_VIDEO and a file an earlier open kept aside', () => {
  it('reads the kept id first, so the clip plays the loaded video', async () => {
    const projectJson = JSON.stringify({
      project: {
        id: 'saved',
        name: 'Saved',
        schemaVersion: 15,
        metadata: { width: 1920, height: 1080, fps: 30 },
        timeline: {
          tracks: [],
          items: [
            { id: 'clip', type: 'video', mediaId: 'live-from-before', missingMediaId: 'old-media' },
          ],
          compositions: [
            {
              id: 'seq',
              items: [
                {
                  id: 'inner',
                  type: 'video',
                  mediaId: 'another-live',
                  missingMediaId: 'old-media',
                },
              ],
              tracks: [],
            },
          ],
        },
      },
    })
    openEditor.mockReset()
    useEmbeddedStore.setState({ isImporting: false })
    send('NODARO_LOAD_VIDEO', { videoBuffer: new ArrayBuffer(8), projectJson })
    await vi.waitFor(() => expect(openEditor).toHaveBeenCalledOnce())
    const timeline = vi.mocked(updateProject).mock.calls.at(-1)![1].timeline as {
      items: Array<Record<string, unknown>>
    }
    expect(timeline.items[0]!.mediaId).toMatch(/^media-/)
    expect(timeline.items[0]).not.toHaveProperty('missingMediaId')
    // A sequence's clip that names the same file only by its kept id plays it too.
    const inner = (
      timeline as unknown as { compositions: Array<{ items: Array<Record<string, unknown>> }> }
    ).compositions[0]!.items[0]!
    expect(inner.mediaId).toBe(timeline.items[0]!.mediaId)
  })
})
