import { beforeEach, describe, expect, it, vi } from 'vitest'

// A media record whose bytes are gone: the library knows the file, but
// storage has no copy of it.
const { service, FileAccessError } = vi.hoisted(() => ({
  service: {
    getMedia: vi.fn(async (id: string) => ({ id, fileName: `${id}.mp4`, storageType: 'opfs' })),
    getMediaFile: vi.fn(async (): Promise<Blob | null> => null),
  },
  FileAccessError: class FileAccessError extends Error {
    constructor(readonly type: string) {
      super(type)
    }
  },
}))
vi.mock('@/features/media-library/services/media-library-service', () => ({
  mediaLibraryService: service,
  FileAccessError,
}))

import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import type { TimelineTrack } from '@/types/timeline'
import { resolveMediaUrl, resolveMediaUrls } from './media-resolver'

let markBroken: ReturnType<typeof vi.fn>
beforeEach(() => {
  service.getMedia.mockClear()
  service.getMediaFile.mockClear()
  markBroken = vi.fn()
  useMediaLibraryStore.setState({ markMediaBroken: markBroken } as never)
})

describe('resolveMediaUrl', () => {
  it('marks a missing file broken, as before', async () => {
    expect(await resolveMediaUrl('gone-1')).toBe('')
    expect(markBroken).toHaveBeenCalledWith(
      'gone-1',
      expect.objectContaining({ mediaId: 'gone-1' }),
    )
  })

  it('a quiet resolve of a missing file does not mark it broken', async () => {
    expect(await resolveMediaUrl('gone-2', { reportBroken: false })).toBe('')
    expect(markBroken).not.toHaveBeenCalled()
  })

  it('a quiet resolve of a file storage refuses does not mark it broken', async () => {
    service.getMediaFile.mockRejectedValueOnce(new FileAccessError('file_missing'))

    expect(await resolveMediaUrl('gone-3', { reportBroken: false })).toBe('')
    expect(markBroken).not.toHaveBeenCalled()
  })

  it('a resolve that starts while a quiet one runs still marks the file broken', async () => {
    // Hold the quiet resolve inside the library until the other has started.
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    service.getMedia.mockImplementationOnce(async (id: string) => {
      await held
      return { id, fileName: `${id}.mp4`, storageType: 'opfs' }
    })
    const quiet = resolveMediaUrl('gone-5', { reportBroken: false })
    await vi.waitFor(() => expect(service.getMedia).toHaveBeenCalledWith('gone-5'))

    const loud = resolveMediaUrl('gone-5')
    release()

    expect(await Promise.all([quiet, loud])).toEqual(['', ''])
    expect(markBroken).toHaveBeenCalledTimes(1)
    expect(markBroken).toHaveBeenCalledWith(
      'gone-5',
      expect.objectContaining({ mediaId: 'gone-5' }),
    )
  })

  it('resolves that overlap read the file once, and mark it broken once', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    service.getMedia.mockImplementationOnce(async (id: string) => {
      await held
      return { id, fileName: `${id}.mp4`, storageType: 'opfs' }
    })
    const first = resolveMediaUrl('gone-6', { reportBroken: false })
    await vi.waitFor(() => expect(service.getMedia).toHaveBeenCalledWith('gone-6'))
    const others = [
      resolveMediaUrl('gone-6', { reportBroken: false }),
      resolveMediaUrl('gone-6'),
      resolveMediaUrl('gone-6'),
    ]
    release()

    expect(await Promise.all([first, ...others])).toEqual(['', '', '', ''])
    expect(service.getMediaFile).toHaveBeenCalledTimes(1)
    expect(markBroken).toHaveBeenCalledTimes(1)
  })

  it('resolveMediaUrls passes reportBroken on to every item', async () => {
    const tracks = [
      {
        id: 'v1',
        items: [{ id: 'clip', type: 'video', mediaId: 'gone-4' }],
      },
    ] as unknown as TimelineTrack[]

    const resolved = await resolveMediaUrls(tracks, { useProxy: false, reportBroken: false })

    expect(markBroken).not.toHaveBeenCalled()
    expect(resolved[0]!.items[0]).toMatchObject({ src: '' })
  })
})
