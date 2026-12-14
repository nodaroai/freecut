import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

// Stand-ins for what an open touches: the project store and the storage it
// writes the restored project to, the media library it imports into, and the
// timeline stores the change announcements watch. `openEditor` stands in for
// the editor mounting the project: it hydrates the timeline from storage.
const db = vi.hoisted(() => new Map<string, Record<string, unknown>>())

vi.mock('@/infrastructure/storage', () => ({
  updateProject: vi.fn(async (id: string, patch: Record<string, unknown>) => {
    db.set(id, { ...db.get(id), ...patch })
  }),
  getProject: vi.fn(async (id: string) => db.get(id)),
}))
vi.mock('../deps/projects-contract', async () => {
  const { create } = await import('zustand')
  type P = Record<string, unknown> & { id: string }
  let next = 0
  const useProjectStore = create(() => ({
    currentProject: null as P | null,
    projects: [] as P[],
    createProject: vi.fn(
      async (data: { name: string; width: number; height: number; fps: number }) => {
        next += 1
        const project = {
          id: `fresh-${next}`,
          name: data.name,
          description: '',
          createdAt: 1,
          updatedAt: 1,
          duration: 0,
          schemaVersion: 15,
          metadata: { width: data.width, height: data.height, fps: data.fps },
        }
        db.set(project.id, project)
        useProjectStore.setState({ currentProject: project })
        return project
      },
    ),
    deleteProject: vi.fn(async (id: string) => {
      if (useProjectStore.getState().currentProject?.id === id) {
        useProjectStore.setState({ currentProject: null })
      }
    }),
    permanentlyDeleteProject: vi.fn(async (id: string) => {
      db.delete(id)
    }),
  }))
  return { useProjectStore }
})
vi.mock('../deps/media-library-contract', async () => {
  const { create } = await import('zustand')
  return {
    mediaLibraryService: {
      importMediaBlob: vi.fn(async (_blob: Blob, _projectId: string, name: string) => ({
        id: `new-${name}`,
      })),
    },
    mediaProcessorService: {},
    useMediaLibraryStore: create(() => ({
      currentProjectId: null as string | null,
      isLoading: false,
      mediaItems: [] as Array<{ id: string }>,
      loadMediaItems: async () => {},
    })),
  }
})
vi.mock('../deps/timeline-contract', async () => {
  const { create } = await import('zustand')
  type Entry = { command: { type: string } }
  const useTimelineSettingsStore = create(() => ({
    isDirty: false,
    isTimelineLoading: false,
    markClean: () => useTimelineSettingsStore.setState({ isDirty: false }),
  }))
  const useTimelineCommandStore = create(() => ({
    undoStack: [] as Entry[],
    redoStack: [] as Entry[],
    activeContextKey: '__root__',
    clearHistory: () => useTimelineCommandStore.setState({ undoStack: [], redoStack: [] }),
  }))
  return {
    useTimelineSettingsStore,
    useTimelineCommandStore,
    useCompositionNavigationStore: { getState: () => ({ breadcrumbs: [] }) },
    getActiveTabId: () => null,
    saveTimeline: vi.fn(async () => {}),
    loadTimeline: vi.fn(async () => {}),
  }
})
const notices = vi.hoisted(() => ({ warning: vi.fn() }))
vi.mock('sonner', () => ({ toast: notices }))
vi.mock('./embedded-workspace', () => ({ ensureEmbeddedWorkspaceMounted: vi.fn(async () => {}) }))
// The project file handed over is the project the store holds as current,
// with the newest edit in its history.
vi.mock('./studio-export-bridge', async () => {
  const { useProjectStore } = await import('../deps/projects-contract')
  const { useTimelineCommandStore } = await import('../deps/timeline-contract')
  return {
    readProjectFile: vi.fn(async () => {
      const projectId = useProjectStore.getState().currentProject?.id
      if (!projectId) return null
      const projectJson = {
        project: {
          id: projectId,
          lastEdit: (
            useTimelineCommandStore.getState().undoStack.at(-1) as
              | { command: { type: string } }
              | undefined
          )?.command.type,
        },
      }
      return { projectId, projectJson }
    }),
  }
})
vi.mock('./edit-readiness', () => ({ waitUntilEditable: vi.fn(async () => 'p1') }))
vi.mock('./timeline-report', () => ({ readTimeline: () => ({}) }))

import { useProjectStore } from '../deps/projects-contract'
import { mediaLibraryService, useMediaLibraryStore } from '../deps/media-library-contract'
import {
  loadTimeline,
  saveTimeline,
  useTimelineCommandStore,
  useTimelineSettingsStore,
} from '../deps/timeline-contract'
import { updateProject } from '@/infrastructure/storage'
import { useEmbeddedStore } from '../stores/embedded-store'
import { currentRevision, handleGetProject, startProjectChangeAnnouncements } from './cloud-project'
import {
  handleCancelOpen,
  handleOpenProject,
  openInProgress,
  setOpenProjectEditor,
} from './cloud-project-open'
import { initEmbeddedMessageHandler } from './embedded-message-handler'
import { claimImportedRef, mediaIdForRef, refsByMediaId } from './imported-refs'

type Item = Record<string, unknown> & { id: string }
type Timeline = {
  items: Item[]
  compositions?: Array<{ id: string; items: Item[]; tracks?: unknown[] }>
}

const ORIGIN = 'http://localhost:5173'
type Posted = { type: string; payload: Record<string, unknown> }
let post: { mock: { calls: unknown[][] }; mockRestore: () => void }
let stop: () => void = () => {}
const posted = (type: string) =>
  post.mock.calls.map((call) => call[0] as Posted).filter((m) => m.type === type)

const settings = useTimelineSettingsStore as unknown as {
  setState: (s: { isDirty?: boolean; isTimelineLoading?: boolean }) => void
  getState: () => { isDirty: boolean }
}
const history = useTimelineCommandStore as unknown as {
  setState: (s: { undoStack?: unknown[]; redoStack?: unknown[] }) => void
  getState: () => { undoStack: unknown[]; redoStack: unknown[] }
}
const library = useMediaLibraryStore as unknown as {
  setState: (s: {
    currentProjectId?: string | null
    isLoading?: boolean
    mediaItems?: Array<{ id: string }>
  }) => void
}

// The app's route, as the real router and editor behave: going to another
// project unmounts the editor (clearing its project) and mounts it on the new
// one, which reads it from storage, loads its timeline (marking the timeline
// dirty along the way) and settles; going where the app already is does
// nothing; going to no project leaves the editor unmounted.
let route: string | null = 'current'
let slowLoad = false
function navigate(target: string | null) {
  if (target === route) return
  route = target
  setTimeout(() => {
    library.setState({ currentProjectId: null, isLoading: false, mediaItems: [] })
    useProjectStore.setState({ currentProject: null })
    if (target === null) return
    settings.setState({ isTimelineLoading: true, isDirty: true })
    // The editor loads the project's media library alongside its timeline.
    library.setState({ currentProjectId: target, isLoading: true, mediaItems: [] })
    setTimeout(
      () => library.setState({ isLoading: false, mediaItems: [{ id: `${target}-media` }] }),
      10,
    )
    useProjectStore.setState({ currentProject: db.get(target) as never })
    if (!slowLoad) setTimeout(() => settings.setState({ isTimelineLoading: false }), 20)
  }, 20)
}
const showInEditor = (projectId: string) => navigate(projectId)
const openEditor = vi.fn(showInEditor)
const saveLocation = () => {
  const at = route
  return () => navigate(at)
}

/** Runs the fake clock until `promise` settles. */
async function drive<T>(promise: Promise<T>): Promise<T> {
  let done = false
  promise.then(
    () => (done = true),
    () => (done = true),
  )
  for (let i = 0; !done && i < 10_000; i++) await vi.advanceTimersByTimeAsync(250)
  return promise
}

const media = (id: string, ref = `ref-${id}`) => ({
  mediaId: id,
  ref,
  url: `https://cdn.example/${id}.mp4`,
  name: `${id}.mp4`,
  type: 'video/mp4',
})

function savedProject(timeline: Partial<Timeline> & Record<string, unknown>, extra = {}) {
  return {
    version: '1.0',
    exportedAt: '2026-11-24T00:00:00.000Z',
    editorVersion: '1.0.0',
    mediaReferences: [],
    project: {
      id: 'saved-project',
      name: 'My cut',
      description: '',
      createdAt: 0,
      updatedAt: 0,
      duration: 300,
      schemaVersion: 15,
      thumbnailId: 'thumb-on-another-device',
      metadata: { width: 1080, height: 1920, fps: 25, backgroundColor: '#112233' },
      timeline: { tracks: [{ id: 't1' }], items: [], ...timeline },
      ...extra,
    },
  }
}

const startOpen = (payload: Record<string, unknown>, origin = ORIGIN) =>
  handleOpenProject(
    new MessageEvent('message', { data: { type: 'NODARO_OPEN_PROJECT', payload }, origin }),
  )
const open = (payload: Record<string, unknown>, origin = ORIGIN) =>
  drive(startOpen(payload, origin))
const getProject = (requestId: string) =>
  drive(
    handleGetProject(
      new MessageEvent('message', {
        data: { type: 'NODARO_GET_PROJECT', payload: { requestId } },
        origin: ORIGIN,
      }),
    ),
  )
const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const cancel = (requestId: string, origin = ORIGIN) =>
  handleCancelOpen(
    new MessageEvent('message', {
      data: { type: 'NODARO_CANCEL_OPEN', payload: { requestId } },
      origin,
    }),
  )
/** A fetch that answers only when its request is aborted (and then fails). */
const hangingFetch = () =>
  vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        )
      }),
  )

const opened = () => posted('FREECUT_PROJECT_OPENED').at(-1)!.payload
const written = () => {
  const calls = vi.mocked(updateProject).mock.calls
  return calls.at(-1)![1] as Record<string, unknown> & { timeline: Timeline }
}
const okFetch = () =>
  vi.fn(async (url: string) => new Response(new Blob([url], { type: 'video/mp4' })))

beforeEach(() => {
  vi.useFakeTimers()
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  useEmbeddedStore.setState({
    isEmbedded: true,
    parentOrigin: ORIGIN,
    isImporting: false,
    pendingVideoImport: null,
  })
  settings.setState({ isDirty: false, isTimelineLoading: false })
  history.setState({ undoStack: [], redoStack: [] })
  db.clear()
  db.set('current', { id: 'current', name: 'Open now' })
  useProjectStore.setState({ currentProject: db.get('current') as never })
  library.setState({
    currentProjectId: 'current',
    isLoading: false,
    mediaItems: [{ id: 'current-media' }],
  })
  vi.mocked(updateProject).mockClear()
  vi.mocked(useProjectStore.getState().createProject).mockClear()
  vi.mocked(mediaLibraryService.importMediaBlob).mockClear()
  openEditor.mockReset()
  openEditor.mockImplementation(showInEditor)
  route = 'current'
  slowLoad = false
  vi.mocked(saveTimeline).mockClear()
  vi.mocked(loadTimeline).mockReset()
  setOpenProjectEditor(openEditor, saveLocation)
  vi.stubGlobal('fetch', okFetch())
})
afterEach(() => {
  stop()
  post.mockRestore()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('NODARO_OPEN_PROJECT', () => {
  it('open restores a timeline with two media, each item pointing at its own imported media', async () => {
    const projectJson = savedProject({
      items: [
        { id: 'i1', mediaId: 'm1', src: 'blob:old', thumbnailUrl: 'blob:thumb' },
        { id: 'i2', mediaId: 'm2' },
        {
          id: 'c1',
          type: 'text',
          captionSource: { type: 'transcript', clipId: 'i1', mediaId: 'm1' },
        },
        { id: 'i3', type: 'text' },
      ],
      compositions: [{ id: 'seq1', items: [{ id: 'i4', mediaId: 'm2' }], tracks: [] }],
      topLevelSequenceIds: ['seq1'],
      markers: [{ id: 'k1', frame: 10, color: 'red' }],
      keyframes: [{ itemId: 'i1', properties: [] }],
    })

    await open({ requestId: 'o1', projectJson, media: [media('m1'), media('m2')] })

    const freshId = vi.mocked(updateProject).mock.calls.at(-1)![0]
    // The answer names the project the open produced.
    expect(opened()).toEqual({
      requestId: 'o1',
      ok: true,
      missing: [],
      revision: 0,
      projectId: freshId,
    })
    expect(post.mock.calls.at(-1)![1]).toBe(ORIGIN)
    const { timeline, metadata, name, thumbnailId, schemaVersion } = written()
    expect(timeline.items.map((item) => item.mediaId)).toEqual([
      'new-m1.mp4',
      'new-m2.mp4',
      undefined,
      undefined,
    ])
    // The item plays its file from Media: no saved source comes with it.
    expect(timeline.items[0]).not.toHaveProperty('src')
    expect(timeline.items[0]).not.toHaveProperty('thumbnailUrl')
    expect((timeline.items[2]!.captionSource as { mediaId: string }).mediaId).toBe('new-m1.mp4')
    expect(timeline.compositions![0]!.items[0]!.mediaId).toBe('new-m2.mp4')
    // Everything else the file carries comes back: settings, markers, sequences, keyframes.
    expect(metadata).toEqual({ width: 1080, height: 1920, fps: 25, backgroundColor: '#112233' })
    expect(name).toBe('My cut')
    expect(schemaVersion).toBe(15)
    expect(thumbnailId).toBeUndefined()
    expect(timeline).toMatchObject({
      topLevelSequenceIds: ['seq1'],
      markers: [{ id: 'k1', frame: 10, color: 'red' }],
      keyframes: [{ itemId: 'i1', properties: [] }],
    })
    // The fresh project is the one the editor opens, and the store holds the restored one.
    expect(openEditor).toHaveBeenCalledWith(freshId)
    // The open made sure the editor's load of the fresh project succeeded.
    expect(loadTimeline).toHaveBeenCalledWith(freshId)
    expect(openInProgress()).toBeNull()
    expect(useProjectStore.getState().currentProject?.id).toBe(freshId)
    expect(refsByMediaId()).toEqual({ 'new-m1.mp4': 'ref-m1', 'new-m2.mp4': 'ref-m2' })
    // Fetched by the editor itself, without credentials.
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      'https://cdn.example/m1.mp4',
      expect.objectContaining({ credentials: 'omit' }),
    )
    // What the project open before had unsaved is saved before the editor moves.
    expect(saveTimeline).toHaveBeenCalledWith('current')
  })

  it('open reports a media whose fetch fails in missing and still restores the timeline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('m2') ? new Response('nope', { status: 404 }) : new Response(new Blob(['x'])),
      ),
    )
    const projectJson = savedProject({
      items: [
        { id: 'i1', mediaId: 'm1' },
        { id: 'i2', mediaId: 'm2' },
      ],
    })

    await open({ requestId: 'o2', projectJson, media: [media('m1'), media('m2')] })

    expect(opened()).toMatchObject({ requestId: 'o2', ok: true, missing: ['m2'], revision: 0 })
    const [arrived, notArrived] = written().timeline.items.map((item) => item.mediaId)
    expect(arrived).toBe('new-m1.mp4')
    // A clip whose file did not arrive keeps its saved id aside, so a later save still names it.
    expect(notArrived).not.toBe('m2')
    expect(written().timeline.items[1]).toMatchObject({ missingMediaId: 'm2' })
    expect(refsByMediaId()).toEqual({ 'new-m1.mp4': 'ref-m1' })
  })

  it('a network error or an import failure is missing too, and a saved id with no media entry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('m1')) throw new TypeError('Failed to fetch')
        return new Response(new Blob(['x']))
      }),
    )
    vi.mocked(mediaLibraryService.importMediaBlob).mockImplementationOnce(async () => {
      throw new Error('cannot decode')
    })
    const projectJson = savedProject({
      items: [
        { id: 'i1', mediaId: 'm1' },
        { id: 'i2', mediaId: 'm2' },
        { id: 'i3', mediaId: 'm3' },
        { id: 'i9', mediaId: 'm9' },
      ],
    })

    await open({ requestId: 'o3', projectJson, media: [media('m1'), media('m2'), media('m3')] })

    expect(opened()).toMatchObject({ ok: true, missing: ['m1', 'm2', 'm9'] })
    const ids = written().timeline.items.map((item) => item.mediaId)
    expect(ids[2]).toBe('new-m3.mp4')
    expect(ids[2]).toBe('new-m3.mp4')
    expect(
      written().timeline.items.map((item) => (item as { missingMediaId?: string }).missingMediaId),
    ).toEqual(['m1', 'm2', undefined, 'm9'])
    expect(ids.filter((id) => ['m1', 'm2', 'm9'].includes(String(id)))).toEqual([])
  })

  it('fetches four media at a time', async () => {
    let running = 0
    let most = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        running += 1
        most = Math.max(most, running)
        await new Promise((resolve) => setTimeout(resolve, 5))
        running -= 1
        return new Response(new Blob(['x']))
      }),
    )
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g']

    await open({
      requestId: 'o4',
      projectJson: savedProject({}),
      media: ids.map((id) => media(id)),
    })

    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(7)
    expect(most).toBe(4)
  })

  it('open migrates an older schema', async () => {
    const projectJson = savedProject(
      {
        items: [{ id: 'i1', mediaId: 'm1' }],
        keyframes: [{ itemId: 'i1', properties: [] }],
        compositions: [{ id: 'seq1', items: [], tracks: [] }],
      },
      { schemaVersion: 14 },
    )

    await open({ requestId: 'o5', projectJson, media: [media('m1')] })

    expect(opened()).toMatchObject({ ok: true })
    const project = written() as Record<string, unknown> & {
      timeline: Timeline & { keyframes: Array<{ animationVersion?: number }> }
    }
    expect(project.schemaVersion).toBe(15)
    expect(project.timeline.keyframes[0]!.animationVersion).toBe(2)
    expect(project.timeline.items[0]!.mediaId).toBe('new-m1.mp4')
  })

  it('open with no project in projectJson answers ok: false and leaves the current project untouched', async () => {
    for (const projectJson of [{}, null, 'not json', '{"version":"1.0"}']) {
      await open({ requestId: 'o6', projectJson, media: [media('m1')] })
      expect(opened()).toEqual({
        requestId: 'o6',
        ok: false,
        missing: [],
        revision: currentRevision(),
        projectId: 'current',
      })
    }

    expect(vi.mocked(useProjectStore.getState().createProject)).not.toHaveBeenCalled()
    expect(updateProject).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(openEditor).not.toHaveBeenCalled()
    expect(useProjectStore.getState().currentProject?.id).toBe('current')
  })

  it('open does not announce a change, and starts the history and the revision afresh', async () => {
    stop = startProjectChangeAnnouncements()
    // A change made before the parent set its origin is waiting to be told...
    useEmbeddedStore.setState({ parentOrigin: null })
    settings.setState({ isDirty: true })
    history.setState({ undoStack: [{ command: { type: 'MOVE_ITEM' } }] })
    await sleep(600)
    expect(posted('FREECUT_PROJECT_CHANGED')).toHaveLength(0)

    // ...and the open (which sets the origin, and whose load marks the timeline dirty) replaces it.
    await open({
      requestId: 'o7',
      projectJson: savedProject({ items: [{ id: 'i1', mediaId: 'm1' }] }),
      media: [media('m1')],
    })
    await sleep(600)

    expect(opened()).toMatchObject({ ok: true, revision: 0 })
    expect(posted('FREECUT_PROJECT_CHANGED')).toHaveLength(0)
    expect(currentRevision()).toBe(0)
    expect(useEmbeddedStore.getState().parentOrigin).toBe(ORIGIN)
    expect(history.getState()).toMatchObject({ undoStack: [], redoStack: [] })
    expect(settings.getState().isDirty).toBe(false)

    // A change after the open is announced, from revision 1, for the opened project,
    // even after the project store wrote that project again (a rename, say).
    const freshId = useProjectStore.getState().currentProject!.id
    useProjectStore.setState({ currentProject: { ...db.get(freshId), id: freshId } as never })
    settings.setState({ isDirty: false })
    settings.setState({ isDirty: true })
    await sleep(600)
    expect(posted('FREECUT_PROJECT_CHANGED').map((m) => m.payload)).toEqual([
      { revision: 1, projectId: freshId },
    ])
  })

  it('an open with media announces nothing, and a later import into it announces once', async () => {
    stop = startProjectChangeAnnouncements()

    await open({
      requestId: 'o-media',
      projectJson: savedProject({ items: [{ id: 'i1', mediaId: 'm1' }] }),
      media: [media('m1'), media('m2')],
    })
    await sleep(600)
    expect(opened()).toMatchObject({ ok: true, revision: 0 })
    expect(posted('FREECUT_PROJECT_CHANGED')).toHaveLength(0)

    const freshId = useProjectStore.getState().currentProject!.id
    library.setState({ isLoading: true })
    library.setState({
      isLoading: false,
      mediaItems: [{ id: `${freshId}-media` }, { id: 'imported-after' }],
    })
    await sleep(600)
    expect(posted('FREECUT_PROJECT_CHANGED').map((m) => m.payload.revision)).toEqual([1])
  })

  it('open names only the media of the project it opened in the refs', async () => {
    claimImportedRef('ref-old')('media-of-the-old-project')
    // An import of the old project still running when the open starts.
    const settleLate = claimImportedRef('ref-late')

    await open({
      requestId: 'o8',
      projectJson: savedProject({ items: [{ id: 'i1', mediaId: 'm1' }] }),
      media: [media('m1')],
    })
    settleLate('late-media-of-the-old-project')

    expect(refsByMediaId()).toEqual({ 'new-m1.mp4': 'ref-m1' })
    expect(await drive(mediaIdForRef('ref-old', 10))).toBeNull()
    expect(await drive(mediaIdForRef('ref-late', 10))).toBeNull()
    expect(await drive(mediaIdForRef('ref-m1', 10))).toBe('new-m1.mp4')
  })

  it('two media sharing one ref both map to it', async () => {
    const projectJson = savedProject({
      items: [
        { id: 'i1', mediaId: 'm1' },
        { id: 'i2', mediaId: 'm2' },
      ],
    })

    await open({ requestId: 'o9', projectJson, media: [media('m1', 'same'), media('m2', 'same')] })

    expect(refsByMediaId()).toEqual({ 'new-m1.mp4': 'same', 'new-m2.mp4': 'same' })
  })

  it('leaves no pending video import to be placed on the opened project', async () => {
    useEmbeddedStore.setState({ pendingVideoImport: { mediaId: 'stale' } })

    await open({ requestId: 'o10', projectJson: savedProject({}), media: [] })

    expect(useEmbeddedStore.getState().pendingVideoImport).toBeNull()
    expect(useEmbeddedStore.getState().isImporting).toBe(false)
  })

  it('tells the person once when parts of the project were left out, and never otherwise', async () => {
    notices.warning.mockClear()
    await open({
      requestId: 'n1',
      projectJson: savedProject({ items: [{ id: 'i1', mediaId: 'm1' }] }),
      media: [media('m1')],
    })
    expect(notices.warning).not.toHaveBeenCalled()

    const projectJson = savedProject({
      items: [
        { id: 'i1', mediaId: 'm1' },
        { id: 's1', type: 'shape', fillColor: 'image-set("/p" 1x)', strokeColor: 'url(/p)' },
      ],
    })
    await open({ requestId: 'n2', projectJson, media: [media('m1')] })
    expect(notices.warning).toHaveBeenCalledTimes(1)
    expect(written().timeline.items[1]).not.toHaveProperty('fillColor')
  })

  it('keeps a missing file’s saved id everywhere, so saving it again still names it, and plays it once it arrives', async () => {
    const projectJson = savedProject({
      items: [
        {
          id: 'i1',
          mediaId: 'm1',
          transcriptCaptions: { type: 'transcript', mediaId: 'm1', enabled: true, updatedAt: 1 },
        },
        {
          id: 'c1',
          type: 'text',
          captionSource: { type: 'transcript', clipId: 'i1', mediaId: 'm1' },
        },
      ],
      compositions: [{ id: 'seq', items: [{ id: 'i2', mediaId: 'm1' }], tracks: [] }],
      topLevelSequenceIds: ['seq'],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 404 })),
    )
    await open({ requestId: 'k1', projectJson, media: [media('m1')] })
    expect(opened()).toMatchObject({ ok: true, missing: ['m1'] })
    const first = written().timeline
    // Every place names the file by its saved id, and no live media id is it.
    expect(JSON.stringify(first).match(/"missingMediaId":"m1"/g)).toHaveLength(4)
    expect(JSON.stringify(first)).not.toMatch(/"mediaId":"m1"/)

    // The project as saved after that open, opened again with the file there: it plays.
    vi.stubGlobal('fetch', okFetch())
    await open({ requestId: 'k2', projectJson: savedProject(first as never), media: [media('m1')] })
    expect(opened()).toMatchObject({ ok: true, missing: [] })
    const second = written().timeline
    expect(second.items[0]!.mediaId).toBe('new-m1.mp4')
    expect(JSON.stringify(second)).not.toMatch(/missingMediaId/)
  })

  it('points the captions and subtitles of an item at the imported media too', async () => {
    const projectJson = savedProject({
      items: [
        {
          id: 'i1',
          mediaId: 'm1',
          transcriptCaptions: { type: 'transcript', mediaId: 'm1', enabled: true, updatedAt: 1 },
        },
        { id: 's1', type: 'subtitle', source: { type: 'transcript', mediaId: 'm2', clipId: 'i1' } },
        { id: 's2', type: 'subtitle', source: { type: 'subtitle-import', fileName: 'a.srt' } },
      ],
    })

    await open({ requestId: 'o11', projectJson, media: [media('m1')] })

    const [video, subtitle, imported] = written().timeline.items
    expect(video!.transcriptCaptions).toMatchObject({ mediaId: 'new-m1.mp4', enabled: true })
    expect(subtitle!.source).toMatchObject({ type: 'transcript', clipId: 'i1' })
    expect(subtitle!.source).toMatchObject({ missingMediaId: 'm2' })
    expect((subtitle!.source as { mediaId: string }).mediaId).not.toBe('m2')
    expect(imported!.source).toEqual({ type: 'subtitle-import', fileName: 'a.srt' })
    expect(opened()).toMatchObject({ ok: true, missing: ['m2'] })
  })

  it('a request sent during the open runs once the open has answered', async () => {
    const opening = open({
      requestId: 'o12',
      projectJson: savedProject({ items: [{ id: 'i1', mediaId: 'm1' }] }),
      media: [media('m1')],
    })
    const get = getProject('g1')
    await Promise.all([opening, get])

    const order = post.mock.calls.map((call) => (call[0] as Posted).type)
    expect(order.indexOf('FREECUT_PROJECT_OPENED')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('FREECUT_PROJECT_OPENED')).toBeLessThan(order.indexOf('FREECUT_PROJECT'))
    expect(posted('FREECUT_PROJECT')[0]!.payload).toMatchObject({ requestId: 'g1', revision: 0 })
  })

  it('answers the origin that asked, and makes it the parent told about changes', async () => {
    const studio = 'https://studio.nodaro.ai'

    await open({ requestId: 'o13', projectJson: {}, media: [] }, studio)
    expect(post.mock.calls.at(-1)![1]).toBe(studio)
    expect(useEmbeddedStore.getState().parentOrigin).toBe(ORIGIN)

    await open({ requestId: 'o14', projectJson: savedProject({}), media: [] }, studio)
    expect(opened()).toMatchObject({ requestId: 'o14', ok: true })
    expect(post.mock.calls.at(-1)![1]).toBe(studio)
    expect(useEmbeddedStore.getState().parentOrigin).toBe(studio)
  })

  it('waits for a video import that is still running, then opens', async () => {
    useEmbeddedStore.setState({ isImporting: true })
    setTimeout(() => useEmbeddedStore.setState({ isImporting: false }), 100)

    await open({ requestId: 'o15', projectJson: savedProject({}), media: [] })

    expect(opened()).toMatchObject({ requestId: 'o15', ok: true })
    expect(openEditor).toHaveBeenCalledTimes(1)
  })

  it('a project without a canvas size answers ok: false and leaves the current project untouched', async () => {
    const projectJson = savedProject({})
    const { metadata: _metadata, ...withoutSize } = projectJson.project

    await open({
      requestId: 'o16',
      projectJson: { ...projectJson, project: withoutSize },
      media: [],
    })

    expect(opened()).toMatchObject({ requestId: 'o16', ok: false })
    expect(useProjectStore.getState().createProject).not.toHaveBeenCalled()
    expect(useProjectStore.getState().currentProject?.id).toBe('current')
  })

  it('an open that fails before replacing the project keeps its refs, revision and changes', async () => {
    stop = startProjectChangeAnnouncements()
    settings.setState({ isDirty: true })
    await sleep(600)
    const before = currentRevision()
    claimImportedRef('ref-kept')('media-kept')
    vi.mocked(useProjectStore.getState().createProject).mockRejectedValueOnce(
      new Error('disk full'),
    )
    history.setState({ undoStack: [{ command: { type: 'MOVE_ITEM' } }] })

    await open({ requestId: 'o17', projectJson: savedProject({}), media: [] })
    await sleep(600)

    expect(opened()).toEqual({
      requestId: 'o17',
      ok: false,
      missing: [],
      revision: before,
      projectId: 'current',
    })
    expect(refsByMediaId()).toEqual({ 'media-kept': 'ref-kept' })
    expect(openEditor).not.toHaveBeenCalled()
    // The edit made while the open ran is still told.
    expect(currentRevision()).toBe(before + 1)
  })

  describe('a failed open leaves the editor as it was', () => {
    // A change is waiting to be announced when the open starts.
    async function withHeldChange() {
      stop = startProjectChangeAnnouncements()
      settings.setState({ isDirty: true })
      await sleep(600)
      const before = currentRevision()
      claimImportedRef('ref-kept')('media-kept')
      history.setState({ undoStack: [{ command: { type: 'MOVE_ITEM' } }] })
      return before
    }

    async function expectAsBefore(before: number, requestId: string) {
      // The answer names the project still open.
      expect(opened()).toEqual({
        requestId,
        ok: false,
        missing: [],
        revision: before,
        projectId: 'current',
      })
      expect(useProjectStore.getState().currentProject?.id).toBe('current')
      expect(useMediaLibraryStore.getState().currentProjectId).toBe('current')
      expect(refsByMediaId()).toEqual({ 'media-kept': 'ref-kept' })
      expect([...db.keys()]).toEqual(['current'])
      // The held change is told, as the previous project's next revision.
      await sleep(600)
      expect(posted('FREECUT_PROJECT_CHANGED').at(-1)!.payload.revision).toBe(before + 1)
      await getProject('g-after')
      expect(posted('FREECUT_PROJECT').at(-1)!.payload).toMatchObject({
        revision: before + 1,
        projectJson: { project: { id: 'current' } },
      })
      // A change made afterwards follows on.
      history.setState({ undoStack: [{ command: { type: 'TRIM_ITEM' } }] })
      await sleep(600)
      expect(posted('FREECUT_PROJECT_CHANGED').at(-1)!.payload.revision).toBe(before + 2)
    }

    it('when the project fails to be made', async () => {
      const before = await withHeldChange()
      vi.mocked(useProjectStore.getState().createProject).mockRejectedValueOnce(
        new Error('disk full'),
      )

      await open({ requestId: 'f1', projectJson: savedProject({}), media: [] })

      expect(openEditor).not.toHaveBeenCalled()
      await expectAsBefore(before, 'f1')
    })

    it('when storage fails after the fresh project was made', async () => {
      const before = await withHeldChange()
      vi.mocked(updateProject).mockRejectedValueOnce(new Error('disk full'))

      await open({ requestId: 'f2', projectJson: savedProject({}), media: [media('m1')] })

      expect(openEditor).not.toHaveBeenCalled()
      await expectAsBefore(before, 'f2')
    })

    it('when the editor never moves to the opened project, without a second wait', async () => {
      const before = await withHeldChange()
      openEditor.mockImplementation(() => {})
      const start = Date.now()

      await open({ requestId: 'f3', projectJson: savedProject({}), media: [] })

      expect(Date.now() - start).toBeLessThan(35_000)
      expect(route).toBe('current')
      await expectAsBefore(before, 'f3')
    })

    it("when the editor's load of the opened project fails", async () => {
      const before = await withHeldChange()
      vi.mocked(loadTimeline).mockImplementation(async (id: string) => {
        if (id.startsWith('fresh-')) throw new Error('Failed to load timeline')
      })

      await open({ requestId: 'f4', projectJson: savedProject({}), media: [] })

      // The editor had moved to the opened project, and was sent back.
      expect(openEditor).toHaveBeenCalledWith(expect.stringMatching(/^fresh-/))
      expect(route).toBe('current')
      await expectAsBefore(before, 'f4')
    })

    it('announces nothing when no change was waiting and none was made', async () => {
      stop = startProjectChangeAnnouncements()
      const before = currentRevision()
      vi.mocked(updateProject).mockRejectedValueOnce(new Error('disk full'))

      await open({ requestId: 'f5', projectJson: savedProject({}), media: [] })
      await sleep(600)

      expect(opened()).toMatchObject({ ok: false, revision: before })
      expect(posted('FREECUT_PROJECT_CHANGED')).toHaveLength(0)
      expect(currentRevision()).toBe(before)
    })

    it('announces once an edit made to the previous project while the open ran', async () => {
      stop = startProjectChangeAnnouncements()
      const before = currentRevision()
      // The person edits the project still on screen while its media is fetched.
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          history.setState({ undoStack: [{ command: { type: 'EDIT_DURING_OPEN' } }] })
          return new Response(new Blob(['x']))
        }),
      )
      vi.mocked(updateProject).mockRejectedValueOnce(new Error('disk full'))

      await open({ requestId: 'f7', projectJson: savedProject({}), media: [media('m1')] })
      await sleep(600)

      expect(opened()).toMatchObject({ ok: false, revision: before })
      expect(posted('FREECUT_PROJECT_CHANGED').map((m) => m.payload.revision)).toEqual([before + 1])
      await getProject('g-edit')
      expect(posted('FREECUT_PROJECT').at(-1)!.payload).toMatchObject({
        revision: before + 1,
        projectJson: { project: { id: 'current', lastEdit: 'EDIT_DURING_OPEN' } },
      })
    })

    it('when the editor cannot be sent back, the answer names no project: the editor is elsewhere', async () => {
      vi.mocked(loadTimeline).mockImplementation(async (id: string) => {
        if (id.startsWith('fresh-')) throw new Error('Failed to load timeline')
      })
      // Going back does nothing: the editor stays on the opened project.
      setOpenProjectEditor(openEditor, () => () => {})

      await open({ requestId: 'f8', projectJson: savedProject({}), media: [] })

      expect(useMediaLibraryStore.getState().currentProjectId).toMatch(/^fresh-/)
      expect(opened()).toMatchObject({ requestId: 'f8', ok: false, projectId: null })
    })

    it('when no project was open and the opened one is slow to load, the editor is left on none', async () => {
      route = null
      library.setState({ currentProjectId: null })
      useProjectStore.setState({ currentProject: null })
      slowLoad = true

      await open({ requestId: 'f6', projectJson: savedProject({}), media: [] })

      expect(opened()).toMatchObject({ requestId: 'f6', ok: false, projectId: null })
      expect(route).toBeNull()
      expect(useMediaLibraryStore.getState().currentProjectId).toBeNull()
      expect(useProjectStore.getState().currentProject).toBeNull()
      expect([...db.keys()]).toEqual(['current'])
    })
  })

  describe('fetching', () => {
    it('gives up on an address that does not answer within 60 s', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => new Promise(() => {})),
      )
      const start = Date.now()

      await open({
        requestId: 't1',
        projectJson: savedProject({ items: [{ id: 'i1', mediaId: 'm1' }] }),
        media: [media('m1')],
      })

      expect(opened()).toMatchObject({ ok: true, missing: ['m1'] })
      expect(Date.now() - start).toBeGreaterThanOrEqual(60_000)
      expect(Date.now() - start).toBeLessThan(120_000)
    })

    it('gives up on a file whose body takes more than 10 minutes', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
          ok: true,
          status: 200,
          headers: new Headers(),
          blob: () => new Promise<Blob>(() => {}),
        })),
      )
      const start = Date.now()

      await open({ requestId: 't2', projectJson: savedProject({}), media: [media('m1')] })

      expect(opened()).toMatchObject({ ok: true, missing: ['m1'] })
      expect(Date.now() - start).toBeGreaterThanOrEqual(600_000)
    })

    it('does not download a file larger than 4 GB', async () => {
      const blob = vi.fn(async () => new Blob(['x']))
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(5 * 1024 ** 3) }),
          blob,
        })),
      )

      await open({ requestId: 't3', projectJson: savedProject({}), media: [media('m1')] })

      expect(opened()).toMatchObject({ ok: true, missing: ['m1'] })
      expect(blob).not.toHaveBeenCalled()
    })

    it('fetches only https addresses, and http on this machine', async () => {
      const at = (id: string, url: string) => ({ ...media(id), url })

      await open({
        requestId: 't4',
        projectJson: savedProject({}),
        media: [
          at('m1', 'data:video/mp4;base64,AAAA'),
          at('m2', 'blob:https://app.nodaro.ai/x'),
          at('m3', 'http://cdn.example/m3.mp4'),
          at('m4', 'not an address'),
          at('m5', 'http://localhost:9000/m5.mp4'),
          at('m6', 'http://127.0.0.1:9000/m6.mp4'),
        ],
      })

      expect(opened()).toMatchObject({ ok: true, missing: ['m1', 'm2', 'm3', 'm4'] })
      expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
        'http://localhost:9000/m5.mp4',
        'http://127.0.0.1:9000/m6.mp4',
      ])
    })

    it('outside development builds, http on this machine is not fetched either', async () => {
      vi.stubEnv('DEV', false)
      onTestFinished(() => {
        vi.unstubAllEnvs()
      })
      const at = (id: string, url: string) => ({ ...media(id), url })

      await open({
        requestId: 't6',
        projectJson: savedProject({}),
        media: [
          at('m5', 'http://localhost:9000/m5.mp4'),
          at('m6', 'http://127.0.0.1:9000/m6.mp4'),
          at('m7', 'https://cdn.example/m7.mp4'),
        ],
      })

      expect(opened()).toMatchObject({ ok: true, missing: ['m5', 'm6'] })
      expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
        'https://cdn.example/m7.mp4',
      ])
    })

    it('stops reading a body with no length once it passes 4 GB', async () => {
      const cancelled = vi.fn(async () => {})
      let reads = 0
      // A chunked body that never ends, each piece a gigabyte (as far as length goes).
      const body = {
        getReader: () => ({
          read: async () => {
            reads += 1
            return { done: false, value: { byteLength: 1024 ** 3 } }
          },
          cancel: cancelled,
        }),
      }
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), body })),
      )

      await open({ requestId: 't7', projectJson: savedProject({}), media: [media('m1')] })

      expect(opened()).toMatchObject({ ok: true, missing: ['m1'] })
      expect(reads).toBe(5)
      expect(cancelled).toHaveBeenCalled()
    })

    it('reads a streamed body whole', async () => {
      const blob = vi.mocked(mediaLibraryService.importMediaBlob)
      blob.mockClear()
      // A text body: the test environment's Response cannot carry its own Blob class.
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => new Response(url)),
      )

      await open({ requestId: 't8', projectJson: savedProject({}), media: [media('m1')] })

      const [imported] = blob.mock.calls[0]!
      expect(imported.size).toBe('https://cdn.example/m1.mp4'.length)
      expect(imported.type).toBe('video/mp4')
    })

    it('an entry with no type takes the type the response names', async () => {
      const blob = vi.mocked(mediaLibraryService.importMediaBlob)
      blob.mockClear()
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('x', { headers: { 'content-type': 'audio/wav' } })),
      )

      await open({
        requestId: 't9',
        projectJson: savedProject({}),
        media: [{ ...media('m1'), type: '' }],
      })

      expect(blob.mock.calls[0]![0].type).toBe('audio/wav')
    })

    it('a malformed media entry is missing, not fetched', async () => {
      const projectJson = savedProject({
        items: [
          { id: 'i1', mediaId: 'm1' },
          { id: 'i2', mediaId: 'm2' },
        ],
      })

      await open({
        requestId: 't5',
        projectJson,
        media: [{ ...media('m1'), type: 7 }, { ...media('m2'), ref: null }, 'junk', null],
      })

      expect(opened()).toMatchObject({ ok: true, missing: ['m1', 'm2'] })
      expect(fetch).not.toHaveBeenCalled()
      expect(
        written().timeline.items.map(
          (item) => (item as { missingMediaId?: string }).missingMediaId,
        ),
      ).toEqual(['m1', 'm2'])
    })
  })

  describe('progress', () => {
    it('tells the parent how many media files have settled, missing ones included', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) =>
          url.includes('m2')
            ? new Response('nope', { status: 404 })
            : new Response(new Blob(['x'])),
        ),
      )

      await open({
        requestId: 'p1',
        projectJson: savedProject({}),
        media: [media('m1'), media('m2'), media('m3')],
      })

      const progress = posted('FREECUT_OPEN_PROGRESS').map((m) => m.payload)
      expect(progress).toEqual([
        { requestId: 'p1', fetched: 0, total: 3 },
        { requestId: 'p1', fetched: 1, total: 3 },
        { requestId: 'p1', fetched: 2, total: 3 },
        { requestId: 'p1', fetched: 3, total: 3 },
      ])
      const order = post.mock.calls.map((call) => (call[0] as Posted).type)
      expect(order.lastIndexOf('FREECUT_OPEN_PROGRESS')).toBeLessThan(
        order.indexOf('FREECUT_PROJECT_OPENED'),
      )
    })
  })

  describe('NODARO_CANCEL_OPEN', () => {
    // The refs of the project open when the open began.
    let refsBefore: Record<string, string> = {}
    beforeEach(() => {
      refsBefore = refsByMediaId()
    })

    async function expectPreviousOpen(requestId: string) {
      expect(opened()).toEqual({
        requestId,
        ok: false,
        cancelled: true,
        missing: [],
        revision: currentRevision(),
        projectId: 'current',
      })
      expect(useProjectStore.getState().currentProject?.id).toBe('current')
      expect(useMediaLibraryStore.getState().currentProjectId).toBe('current')
      expect(route).toBe('current')
      expect([...db.keys()]).toEqual(['current'])
      expect(refsByMediaId()).toEqual(refsBefore)
    }

    it('a cancel while the media is fetched rolls the open back', async () => {
      vi.stubGlobal('fetch', hangingFetch())
      const start = Date.now()

      const opening = startOpen({
        requestId: 'c1',
        projectJson: savedProject({ items: [{ id: 'i1', mediaId: 'm1' }] }),
        media: [media('m1'), media('m2')],
      })
      await sleep(1_000)
      expect(posted('FREECUT_PROJECT_OPENED')).toHaveLength(0)
      cancel('c1')
      await drive(opening)

      await expectPreviousOpen('c1')
      expect(openEditor).not.toHaveBeenCalled()
      expect(Date.now() - start).toBeLessThan(60_000)
    })

    it('a cancel after the editor moved to the opened project sends it back', async () => {
      openEditor.mockImplementation((id: string) => {
        showInEditor(id)
        cancel('c2')
      })

      await open({ requestId: 'c2', projectJson: savedProject({}), media: [] })

      expect(openEditor).toHaveBeenCalledWith(expect.stringMatching(/^fresh-/))
      await expectPreviousOpen('c2')
    })

    it('a cancel of an open still waiting its turn answers cancelled without starting it', async () => {
      useEmbeddedStore.setState({ isImporting: true })
      const opening = startOpen({ requestId: 'c3', projectJson: savedProject({}), media: [] })
      await sleep(100)
      cancel('c3')
      await drive(opening)

      await expectPreviousOpen('c3')
      expect(useProjectStore.getState().createProject).not.toHaveBeenCalled()
      useEmbeddedStore.setState({ isImporting: false })
    })

    it('a cancel from another origin, or of another open, does nothing', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          cancel('c4', 'https://studio.nodaro.ai')
          cancel('other')
          return new Response(new Blob(['x']))
        }),
      )

      await open({ requestId: 'c4', projectJson: savedProject({}), media: [media('m1')] })

      expect(opened()).toMatchObject({ requestId: 'c4', ok: true })
      expect(opened()).not.toHaveProperty('cancelled')
    })

    it('a cancel after the open answered does nothing', async () => {
      await open({ requestId: 'c5', projectJson: savedProject({}), media: [] })
      const freshId = useProjectStore.getState().currentProject!.id

      cancel('c5')
      await sleep(1_000)

      expect(posted('FREECUT_PROJECT_OPENED')).toHaveLength(1)
      expect(opened()).toMatchObject({ ok: true, projectId: freshId })
      expect(useProjectStore.getState().currentProject?.id).toBe(freshId)
    })
  })

  describe('discardPrevious', () => {
    const { deleteProject, permanentlyDeleteProject } = useProjectStore.getState()
    beforeEach(() => {
      vi.mocked(deleteProject).mockClear()
      vi.mocked(permanentlyDeleteProject).mockClear()
    })

    it('with it, a successful open removes the previous project and the media only it used', async () => {
      await open({
        requestId: 'd1',
        projectJson: savedProject({}),
        media: [media('m1')],
        discardPrevious: true,
      })

      const freshId = useProjectStore.getState().currentProject!.id
      expect(opened()).toMatchObject({ ok: true, projectId: freshId })
      expect(deleteProject).toHaveBeenCalledWith('current')
      expect(permanentlyDeleteProject).toHaveBeenCalledWith('current')
      expect([...db.keys()]).toEqual([freshId])
    })

    it('with it, a failed open keeps the previous project', async () => {
      vi.mocked(updateProject).mockRejectedValueOnce(new Error('disk full'))

      await open({
        requestId: 'd2',
        projectJson: savedProject({}),
        media: [],
        discardPrevious: true,
      })

      expect(opened()).toMatchObject({ ok: false, projectId: 'current' })
      expect([...db.keys()]).toEqual(['current'])
      expect(permanentlyDeleteProject).not.toHaveBeenCalledWith('current')
    })

    it('without it, nothing is removed', async () => {
      for (const discardPrevious of [undefined, false, 'yes']) {
        await open({ requestId: 'd3', projectJson: savedProject({}), media: [], discardPrevious })
      }

      expect(deleteProject).not.toHaveBeenCalled()
      expect(db.has('current')).toBe(true)
    })

    it('a cancel while the previous project is being removed does nothing: the open committed', async () => {
      vi.mocked(deleteProject).mockImplementationOnce(async () => {
        cancel('d4')
        return undefined as never
      })

      await open({
        requestId: 'd4',
        projectJson: savedProject({}),
        media: [],
        discardPrevious: true,
      })

      expect(opened()).toMatchObject({ ok: true })
      expect(opened()).not.toHaveProperty('cancelled')
    })
  })

  describe('storage', () => {
    it('an open whose media import runs out of storage fails, rolled back, with reason storage', async () => {
      claimImportedRef('ref-kept')('media-kept')
      const refsBefore = refsByMediaId()
      vi.mocked(mediaLibraryService.importMediaBlob).mockImplementation(
        async (_blob: Blob, _projectId: string, name: string) => {
          if (name === 'm2.mp4') throw new Error('Insufficient storage: 1 GB needed')
          return { id: `new-${name}` } as never
        },
      )
      onTestFinished(() => {
        vi.mocked(mediaLibraryService.importMediaBlob).mockImplementation(
          async (_blob: Blob, _projectId: string, name: string) => ({ id: `new-${name}` }) as never,
        )
      })

      await open({
        requestId: 's1',
        projectJson: savedProject({ items: [{ id: 'i1', mediaId: 'm1' }] }),
        media: [media('m1'), media('m2'), media('m3')],
      })

      expect(opened()).toEqual({
        requestId: 's1',
        ok: false,
        reason: 'storage',
        missing: [],
        revision: currentRevision(),
        projectId: 'current',
      })
      expect([...db.keys()]).toEqual(['current'])
      expect(useProjectStore.getState().currentProject?.id).toBe('current')
      expect(refsByMediaId()).toEqual(refsBefore)
      expect(openEditor).not.toHaveBeenCalled()
    })

    it('a write the browser refuses for its quota is a storage failure too', async () => {
      vi.mocked(mediaLibraryService.importMediaBlob).mockRejectedValueOnce(
        new DOMException('The quota has been exceeded.', 'QuotaExceededError'),
      )

      await open({ requestId: 's2', projectJson: savedProject({}), media: [media('m1')] })

      expect(opened()).toMatchObject({ ok: false, reason: 'storage' })
    })
  })

  it('files imported while an open runs go into the opened project, with their refs', async () => {
    const listen = vi.spyOn(window, 'addEventListener')
    initEmbeddedMessageHandler({ openEditor, saveLocation })
    const added = listen.mock.calls.filter(([type]) => type === 'message')
    listen.mockRestore()
    onTestFinished(() =>
      added.forEach(([type, listener]) => window.removeEventListener(type, listener)),
    )
    const opening = startOpen({ requestId: 'i1', projectJson: savedProject({}), media: [] })
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: ORIGIN,
        source: window,
        data: {
          type: 'NODARO_IMPORT_FILES',
          payload: {
            files: [
              { name: 'late.mp4', type: 'video/mp4', buffer: new ArrayBuffer(1), ref: 'r-late' },
            ],
          },
        },
      }),
    )
    await drive(opening)
    await drive(new Promise((resolve) => setTimeout(resolve, 1000)))

    const freshId = useProjectStore.getState().currentProject?.id
    expect(freshId).toMatch(/^fresh-/)
    expect(mediaLibraryService.importMediaBlob).toHaveBeenCalledWith(
      expect.any(Blob),
      freshId,
      'late.mp4',
    )
    expect(refsByMediaId()).toEqual({ 'new-late.mp4': 'r-late' })
  })
})
