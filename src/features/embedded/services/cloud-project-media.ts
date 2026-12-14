import { createLogger } from '@/shared/logging/logger'
import type { Project } from '@/types/project'
import { mediaLibraryService } from '../deps/media-library-contract'
import { isFetchableMedia } from './media-origins'
import { missingMediaIds, readParentProject } from './project-values'

const log = createLogger('embedded-cloud-project-media')

/** How many media an open fetches at once. */
const FETCH_CONCURRENCY = 4
/** How long a fetch may take to answer (its headers). */
const FIRST_BYTE_MS = 60_000
/** How long one file may take, body included. */
const FILE_MS = 10 * 60_000
/** The largest file an open downloads. */
const MAX_BYTES = 4 * 1024 ** 3
/** How much of a body is held as loose pieces before they are folded into a Blob. */
const FOLD_BYTES = 8 * 1024 ** 2

/** One media item of a saved project, and where the editor fetches it. */
export interface OpenMedia {
  readonly mediaId: string
  readonly ref: string
  readonly url: string
  readonly name: string
  readonly type: string
}

/** The media list of an open: the well-formed entries, and the media ids of the others. */
export function readMedia(media: unknown): { entries: OpenMedia[]; malformed: string[] } {
  const entries: OpenMedia[] = []
  const malformed: string[] = []
  for (const entry of Array.isArray(media) ? media : []) {
    const fields = (entry ?? {}) as Record<string, unknown>
    if (typeof fields.mediaId !== 'string' || !fields.mediaId) continue
    const wellFormed = ['ref', 'url', 'name', 'type'].every((k) => typeof fields[k] === 'string')
    if (wellFormed) entries.push(fields as unknown as OpenMedia)
    else malformed.push(fields.mediaId)
  }
  return { entries, malformed }
}

/**
 * Reads a response body, counting its bytes as they arrive and giving up (by
 * throwing) once it passes MAX_BYTES, so a body without a length is capped
 * too. The pieces are folded into Blobs as they come, so the file is not held
 * in script memory.
 */
async function readBody(response: Response): Promise<Blob> {
  if (!response.body) return response.blob()
  const reader = response.body.getReader()
  const folded: Blob[] = []
  let loose: Uint8Array[] = []
  let looseBytes = 0
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BYTES) throw new Error('The file is too large')
      loose.push(value)
      looseBytes += value.byteLength
      if (looseBytes >= FOLD_BYTES) {
        folded.push(new Blob(loose as BlobPart[]))
        loose = []
        looseBytes = 0
      }
    }
  } catch (e) {
    void reader.cancel().catch(() => {})
    throw e
  }
  folded.push(new Blob(loose as BlobPart[]))
  return new Blob(folded)
}

/** An open's media import ran out of local storage: the open fails. */
class StorageFull extends Error {
  constructor(cause: unknown) {
    super('There is not enough storage for the media', { cause })
  }
}

/**
 * Whether an error (or what caused it) is the browser's storage running out:
 * the media library's own check before it writes, or the write refused.
 */
export function isStorageFull(error: unknown): boolean {
  for (let at: unknown = error, depth = 0; at && depth < 5; depth++) {
    if (at instanceof StorageFull) return true
    if ((at as { name?: unknown }).name === 'QuotaExceededError') return true
    if (at instanceof Error && /insufficient storage/i.test(at.message)) return true
    at = (at as { cause?: unknown }).cause
  }
  return false
}

/**
 * Fetches one file, giving up (by throwing) when it is slow, too large or
 * refused, or when `signal` aborts.
 */
async function fetchFile(entry: OpenMedia, signal: AbortSignal): Promise<Blob> {
  if (!isFetchableMedia(entry.url)) throw new Error('Not an address the editor fetches')
  signal.throwIfAborted()
  const controller = new AbortController()
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error('Fetch stopped')))
  })
  aborted.catch(() => {})
  const stop = () => controller.abort()
  signal.addEventListener('abort', stop, { once: true })
  const firstByte = setTimeout(stop, FIRST_BYTE_MS)
  const whole = setTimeout(stop, FILE_MS)
  try {
    const response = await Promise.race([
      // A redirect is never followed: the address checked is the address read.
      fetch(entry.url, { credentials: 'omit', redirect: 'error', signal: controller.signal }),
      aborted,
    ])
    clearTimeout(firstByte)
    if (!response.ok) throw new Error(`Fetch failed: ${response.status}`)
    if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) {
      throw new Error('The file is too large')
    }
    const fetched = await Promise.race([readBody(response), aborted])
    const type = entry.type || fetched.type || (response.headers.get('content-type') ?? '')
    return new Blob([fetched], { type })
  } finally {
    signal.removeEventListener('abort', stop)
    clearTimeout(firstByte)
    clearTimeout(whole)
    controller.abort()
  }
}

/** Runs `run` on every entry, at most `limit` at a time, taking no new one once `signal` aborts. */
async function eachLimited<T>(
  entries: readonly T[],
  limit: number,
  signal: AbortSignal,
  run: (entry: T) => Promise<void>,
) {
  let next = 0
  const worker = async () => {
    while (next < entries.length && !signal.aborted) await run(entries[next++]!)
  }
  await Promise.all(Array.from({ length: Math.min(limit, entries.length) }, worker))
}

interface ImportOptions {
  /** Stops the import: no new file starts, and running fetches are aborted. */
  readonly signal?: AbortSignal
  /** Called each time one file has settled, arrived or missing. */
  readonly onSettled?: () => void
}

/**
 * Fetches and imports each media item into the project, 4 at a time; a file
 * that fails to arrive never stops the others. Answers the new media id of
 * each saved one that arrived, and the parent's ref of each new media id.
 * Throws StorageFull when the browser's storage runs out (the other files are
 * stopped), and the signal's reason when it aborts; either way only once every
 * import already running has ended, so none lands after the caller cleans up.
 */
export async function importMedia(
  media: readonly OpenMedia[],
  projectId: string,
  { signal, onSettled }: ImportOptions = {},
) {
  const imported = new Map<string, string>()
  const refs: Array<{ ref: string; mediaId: string }> = []
  const stop = new AbortController()
  const abort = () => stop.abort(signal?.reason)
  if (signal?.aborted) abort()
  signal?.addEventListener('abort', abort, { once: true })
  let full: unknown = null
  try {
    await eachLimited(media, FETCH_CONCURRENCY, stop.signal, async (entry) => {
      try {
        const blob = await fetchFile(entry, stop.signal)
        stop.signal.throwIfAborted()
        const { id } = await mediaLibraryService.importMediaBlob(blob, projectId, entry.name)
        imported.set(entry.mediaId, id)
        if (entry.ref) refs.push({ ref: entry.ref, mediaId: id })
      } catch (e) {
        if (isStorageFull(e)) {
          full ??= e
          stop.abort(e)
          return
        }
        if (stop.signal.aborted) return
        log.warn(`NODARO_OPEN_PROJECT: could not bring in ${entry.name}`, { error: e })
      }
      if (!stop.signal.aborted) onSettled?.()
    })
  } finally {
    signal?.removeEventListener('abort', abort)
  }
  if (full) throw new StorageFull(full)
  signal?.throwIfAborted()
  return { imported, refs }
}

/**
 * A saved project's timeline and settings as the open takes them
 * (`project-values.ts`): each saved media id reads as the media it was
 * imported as; one whose file did not arrive is added to `missing` and reads
 * as a new id, so its clips show as missing.
 */
export function readOpenedProject(
  saved: { timeline?: Project['timeline']; metadata?: Project['metadata'] },
  imported: ReadonlyMap<string, string>,
  missing: Set<string>,
) {
  const missingId = missingMediaIds()
  return readParentProject(saved, (id) => {
    const arrived = imported.get(id)
    if (arrived) return arrived
    missing.add(id)
    return missingId(id)
  })
}
