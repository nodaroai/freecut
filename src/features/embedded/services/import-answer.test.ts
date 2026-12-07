import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// NODARO_IMPORT_FILES imports into the open project. These stand-ins give it
// one, and import each file by its name: most get a media id, and a few fail
// the ways a real import fails.
vi.mock('./embedded-workspace', () => ({ ensureEmbeddedWorkspaceMounted: vi.fn(async () => {}) }))
vi.mock('../deps/projects-contract', () => ({
  useProjectStore: {
    getState: () => ({ currentProject: { id: 'p1' }, createProject: async () => ({ id: 'p2' }) }),
    subscribe: () => () => {},
  },
}))
const library = vi.hoisted(() => ({ loads: 0 }))
vi.mock('../deps/media-library-contract', async () => {
  const { create } = await import('zustand')
  return {
    mediaLibraryService: {
      importMediaBlob: vi.fn(async (_blob: Blob, _project: string, name: string) => {
        if (name === 'full.mp4') throw new Error('Insufficient storage: 2 GB needed')
        if (name === 'notes.txt') throw new Error('Unsupported media type: text/plain')
        if (name === 'broken.mp4') throw new Error('Could not read the file')
        return { id: `media-${name}` }
      }),
    },
    mediaProcessorService: {},
    useMediaLibraryStore: create(() => ({
      currentProjectId: null,
      isLoading: false,
      mediaItems: [],
      loadMediaItems: async () => {
        library.loads += 1
      },
    })),
  }
})

import { initEmbeddedMessageHandler } from './embedded-message-handler'
import { refsByMediaId } from './imported-refs'

const ORIGIN = 'http://localhost:5173'
const send = (payload: Record<string, unknown>) =>
  window.dispatchEvent(
    new MessageEvent('message', {
      origin: ORIGIN,
      source: window,
      data: { type: 'NODARO_IMPORT_FILES', payload },
    }),
  )
const file = (name: string, ref: string, type = 'video/mp4') => ({
  name,
  type,
  buffer: new ArrayBuffer(1),
  ref,
  // A parent may say where the file came from; the editor does not read it.
  source: { assetUrl: `https://cdn.example/${name}`, assetId: `asset-${ref}` },
})

let post: ReturnType<typeof vi.spyOn>
type Posted = [{ type: string; payload: Record<string, unknown> }, string]
const answers = (): Posted[] =>
  (post.mock.calls as unknown as Posted[]).filter(
    ([message]) => message.type === 'FREECUT_IMPORT_RESULT',
  )

beforeAll(() => {
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  initEmbeddedMessageHandler({ openEditor: vi.fn(), saveLocation: () => () => {} })
})
beforeEach(() => post.mockClear())

describe('FREECUT_IMPORT_RESULT', () => {
  it('an import with a requestId answers each ref with its media id', async () => {
    send({ requestId: 'add_1', files: [file('a.mp4', 'r-a'), file('b.png', 'r-b', 'image/png')] })

    await vi.waitFor(() => expect(answers()).toHaveLength(1))
    expect(answers()[0]).toEqual([
      {
        type: 'FREECUT_IMPORT_RESULT',
        payload: {
          requestId: 'add_1',
          imported: [
            { ref: 'r-a', mediaId: 'media-a.mp4' },
            { ref: 'r-b', mediaId: 'media-b.png' },
          ],
          failed: [],
        },
      },
      ORIGIN,
    ])
    // Answered once the refs resolve and Media shows the files.
    expect(refsByMediaId()).toMatchObject({ 'media-a.mp4': 'r-a', 'media-b.png': 'r-b' })
  })

  it('a ref that fails answers its reason (storage_full / unsupported / failed)', async () => {
    send({
      requestId: 'add_2',
      files: [
        file('full.mp4', 'r-full'),
        file('notes.txt', 'r-txt', 'text/plain'),
        file('broken.mp4', 'r-broken'),
        file('ok.mp4', 'r-ok'),
      ],
    })

    await vi.waitFor(() => expect(answers()).toHaveLength(1))
    expect(answers()[0]![0].payload).toEqual({
      requestId: 'add_2',
      imported: [{ ref: 'r-ok', mediaId: 'media-ok.mp4' }],
      failed: [
        { ref: 'r-full', reason: 'storage_full' },
        { ref: 'r-txt', reason: 'unsupported' },
        { ref: 'r-broken', reason: 'failed' },
      ],
    })
  })

  it('an import whose files are not a list still answers once', async () => {
    send({ requestId: 'add_3', files: 'not a list' })

    await vi.waitFor(() => expect(answers()).toHaveLength(1))
    expect(answers()[0]![0].payload).toEqual({ requestId: 'add_3', imported: [], failed: [] })
  })

  it('an import without a requestId answers nothing, as before', async () => {
    const loadsBefore = library.loads
    send({ files: [file('c.mp4', 'r-c')] })

    await vi.waitFor(() => expect(library.loads).toBe(loadsBefore + 1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(refsByMediaId()).toMatchObject({ 'media-c.mp4': 'r-c' })
    expect(answers()).toHaveLength(0)
  })
})
