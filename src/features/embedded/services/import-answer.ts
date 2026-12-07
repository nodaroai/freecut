import { createLogger } from '@/shared/logging/logger'
import { mediaLibraryService } from '../deps/media-library-contract'
import { isStorageFull } from './cloud-project-media'

const log = createLogger('embedded-message-handler')

/** One file of NODARO_IMPORT_FILES. Other fields (a `source` the parent keeps) are not read. */
export interface ImportFile {
  readonly name: string
  readonly type: string
  readonly buffer: ArrayBuffer
  readonly ref?: unknown
}

/** Why a file did not get into Media, as FREECUT_IMPORT_RESULT says. */
type ImportFailure = 'storage_full' | 'unsupported' | 'failed'

type ImportOutcome = { mediaId: string } | { failure: ImportFailure }

function failureOf(error: unknown): ImportFailure {
  if (isStorageFull(error)) return 'storage_full'
  for (let at: unknown = error, depth = 0; at && depth < 5; depth++) {
    if (at instanceof Error && /unsupported media type/i.test(at.message)) return 'unsupported'
    at = (at as { cause?: unknown }).cause
  }
  return 'failed'
}

/** One file into the media library: its media id, or why it failed. */
export async function importFile(file: ImportFile, projectId: string): Promise<ImportOutcome> {
  try {
    const blob = new Blob([file.buffer], { type: file.type })
    const media = await mediaLibraryService.importMediaBlob(blob, projectId, file.name)
    return { mediaId: media.id }
  } catch (e) {
    log.error(`Failed to import ${file.name}:`, e)
    return { failure: failureOf(e) }
  }
}

/** The files a NODARO_IMPORT_FILES payload carries: none when `files` is not a list. */
export function filesOf(payload: { files?: unknown } | undefined): ImportFile[] {
  const files = payload?.files
  return Array.isArray(files) ? files : []
}

export const mediaIdOf = (outcome: ImportOutcome): string | null =>
  'mediaId' in outcome ? outcome.mediaId : null

export interface ImportAnswer {
  /** What became of the file at `index`. */
  record(index: number, outcome: ImportOutcome): void
  /** Answer the parent once; a file with no outcome yet failed. */
  send(): void
}

/**
 * NODARO_IMPORT_FILES { requestId, files } → FREECUT_IMPORT_RESULT { requestId,
 * imported: [{ ref, mediaId }], failed: [{ ref, reason }] }, sent once every
 * file has settled and Media shows the new ones, on every path (no open
 * project included). `reason` is 'storage_full', 'unsupported' or 'failed'.
 * Files without a ref are not listed. An import without a `requestId` is not
 * answered at all, as before: null.
 */
export function importAnswerFor(
  event: MessageEvent,
  files: ReadonlyArray<ImportFile>,
): ImportAnswer | null {
  const requestId: unknown = event.data?.payload?.requestId
  if (typeof requestId !== 'string') return null
  const outcomes = new Map<number, ImportOutcome>()
  let sent = false
  return {
    record: (index, outcome) => outcomes.set(index, outcome),
    send: () => {
      if (sent) return
      sent = true
      const imported: Array<{ ref: string; mediaId: string }> = []
      const failed: Array<{ ref: string; reason: ImportFailure }> = []
      files.forEach((file, index) => {
        if (typeof file.ref !== 'string' || !file.ref) return
        const outcome = outcomes.get(index) ?? { failure: 'failed' }
        if ('mediaId' in outcome) imported.push({ ref: file.ref, mediaId: outcome.mediaId })
        else failed.push({ ref: file.ref, reason: outcome.failure })
      })
      window.parent.postMessage(
        { type: 'FREECUT_IMPORT_RESULT', payload: { requestId, imported, failed } },
        event.origin,
      )
    },
  }
}
