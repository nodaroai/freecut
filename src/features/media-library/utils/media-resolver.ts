import { useMediaLibraryStore } from '@/features/media-library/stores/media-library-store'
import { proxyService } from '@/features/media-library/services/proxy-service'
import { getSharedProxyKey } from '@/features/media-library/utils/proxy-key'
import {
  pendingMediaRequests as pendingRequests,
  type PendingMediaResolution,
} from '@/features/media-library/utils/media-resolver-requests'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import { registerKeyframeIndex } from '@/shared/utils/keyframe-index-registry'
import type { TimelineTrack } from '@/types/timeline'
import type { MediaMetadata } from '@/types/storage'
import type { BrokenMediaInfo } from '@/features/media-library/types'
import { createLogger } from '@/shared/logging/logger'

const logger = createLogger('MediaResolver')

export interface ResolveMediaOptions {
  /**
   * Mark a file whose bytes cannot be read as broken, which shows the clip's
   * relink state and opens the missing-media dialog (default: true). A render
   * nobody is watching (frames for a parent page) passes false.
   */
  reportBroken?: boolean
}

/**
 * Resolves a mediaId to a blob URL for use in Composition Player
 *
 * @param mediaId - The ID of the media in the media library
 * @returns Blob URL for the media, or empty string if not found
 */
export async function resolveMediaUrl(
  mediaId: string,
  options?: ResolveMediaOptions,
): Promise<string> {
  // Check centralized manager first - URLs persist until explicit release
  const cached = blobUrlManager.get(mediaId)
  if (cached) {
    return cached
  }

  // One resolution per file at a time, whoever asks: join a pending one.
  let pending = pendingRequests.get(mediaId)
  if (!pending) {
    pending = resolveFromStorage(mediaId)
    pendingRequests.set(mediaId, pending)
  }
  const { url, reportBroken } = await pending
  // Whether a file that cannot be read is marked broken is each caller's own.
  if (options?.reportBroken ?? true) reportBroken()
  return url
}

const NOTHING_TO_REPORT = () => {}

/** Marks the file broken the first time it is called. */
function reportOnce(mediaId: string, info: BrokenMediaInfo): () => void {
  let reported = false
  return () => {
    if (reported) return
    reported = true
    useMediaLibraryStore.getState().markMediaBroken(mediaId, info)
  }
}

/** The file's blob URL, acquired through the centralized manager (caching + ref counting). */
function acquireBlobUrl(mediaId: string, media: MediaMetadata, blob: Blob): string {
  const blobUrl = blobUrlManager.acquire(mediaId, blob, {
    mediaId,
    storageType: media.storageType,
    fileHandle: media.storageType === 'handle' ? media.fileHandle : undefined,
    opfsPath: media.storageType === 'opfs' ? media.opfsPath : undefined,
    fileSize: media.fileSize,
  })

  // Register keyframe index for adaptive seek backtracking
  if (media.keyframeTimestamps && media.keyframeTimestamps.length > 0) {
    registerKeyframeIndex(blobUrl, media.keyframeTimestamps)
  }
  return blobUrl
}

/** Reads the file from storage: its blob URL, or '' and how to report it broken. */
async function resolveFromStorage(mediaId: string): Promise<PendingMediaResolution> {
  const { mediaLibraryService, FileAccessError } =
    await import('@/features/media-library/services/media-library-service')

  try {
    // Get media metadata from library
    const media = await mediaLibraryService.getMedia(mediaId)

    if (!media) {
      logger.warn(`Media not found: ${mediaId}`)
      // Fallback: empty string (Composition will skip)
      return { url: '', reportBroken: NOTHING_TO_REPORT }
    }

    // Get the source blob without an extra validation pass; getMediaFile
    // surfaces permission/missing-file errors with the same relink UI.
    const blob = await mediaLibraryService.getMediaFile(media)

    if (!blob) {
      // The media record exists but its bytes can't be resolved (no valid
      // storage path — e.g. opened on an origin whose OPFS lacks it and the
      // workspace folder has no copy). getMediaFile returns null WITHOUT a
      // FileAccessError, so surface it into the broken-media system here so
      // the clip shows a relink state and the missing-media dialog lights up.
      logger.warn(`Media blob not found: ${mediaId}`)
      return {
        url: '',
        reportBroken: reportOnce(mediaId, {
          mediaId,
          fileName: media.fileName ?? 'Unknown file',
          errorType: 'file_missing',
        }),
      }
    }

    const blobUrl = acquireBlobUrl(mediaId, media, blob)

    // Resolved successfully — clear any stale broken flag (e.g. the repair
    // sweep just restored the workspace copy) so the clip stops showing the
    // offline state without needing a reload.
    useMediaLibraryStore.getState().markMediaHealthy(mediaId)

    return { url: blobUrl, reportBroken: NOTHING_TO_REPORT }
  } catch (error) {
    logger.error(`Failed to resolve media ${mediaId}:`, error)

    // Mark media as broken if it's a file access error
    if (error instanceof FileAccessError) {
      const media = await mediaLibraryService.getMedia(mediaId)
      return {
        url: '',
        reportBroken: reportOnce(mediaId, {
          mediaId,
          fileName: media?.fileName ?? 'Unknown file',
          errorType: error.type === 'permission_denied' ? 'permission_denied' : 'file_missing',
        }),
      }
    }

    return { url: '', reportBroken: NOTHING_TO_REPORT } // Fallback: empty string
  } finally {
    // Clean up pending request
    pendingRequests.delete(mediaId)
  }
}

/**
 * Resolves a proxy URL for a media item if available.
 * Returns null if no proxy exists (caller should fall back to full-res).
 */
export function resolveProxyUrl(mediaId: string): string | null {
  const media = useMediaLibraryStore.getState().mediaById[mediaId]
  if (media) {
    const proxyKey = getSharedProxyKey(media)
    // Safety net for legacy state restores where the mapping may be missing.
    if (proxyService.getProxyKey(mediaId) !== proxyKey) {
      proxyService.setProxyKey(mediaId, proxyKey)
    }
    return proxyService.getProxyBlobUrl(mediaId, proxyKey)
  }

  return proxyService.getProxyBlobUrl(mediaId)
}

/**
 * Resolves all media URLs in timeline tracks
 * Creates a deep clone of tracks with resolved blob URLs
 *
 * @param tracks - Timeline tracks with media items
 * @param options.useProxy - If true, prefer proxy URLs for video items (default: true)
 * @param options.reportBroken - See {@link ResolveMediaOptions} (default: true)
 * @returns Tracks with resolved blob URLs in item.src
 */
export async function resolveMediaUrls(
  tracks: TimelineTrack[],
  options?: { useProxy?: boolean; signal?: AbortSignal } & ResolveMediaOptions,
): Promise<TimelineTrack[]> {
  const useProxy = options?.useProxy ?? true
  const signal = options?.signal

  // Deep clone tracks to avoid mutating original
  const resolvedTracks: TimelineTrack[] = structuredClone(tracks)

  // Resolve all media URLs in parallel
  const resolutionPromises: Promise<void>[] = []

  for (const track of resolvedTracks) {
    for (const item of track.items) {
      // Only resolve media items with mediaId
      if (
        item.mediaId &&
        (item.type === 'video' ||
          item.type === 'audio' ||
          item.type === 'image' ||
          item.type === 'lottie')
      ) {
        const promise = resolveMediaUrl(item.mediaId, {
          reportBroken: options?.reportBroken,
        }).then((blobUrl) => {
          // For video items in preview mode, prefer proxy URL if available
          if (useProxy && item.type === 'video') {
            const proxyUrl = resolveProxyUrl(item.mediaId!)
            item.src = proxyUrl || blobUrl
            item.audioSrc = blobUrl
          } else {
            item.src = blobUrl
            if (item.type === 'video') {
              item.audioSrc = blobUrl
            }
          }
        })
        resolutionPromises.push(promise)
      }
    }
  }

  // Wait for all resolutions to complete
  await Promise.all(resolutionPromises)

  // Check if aborted after resolution
  if (signal?.aborted) {
    throw new DOMException('Media resolution aborted', 'AbortError')
  }

  return resolvedTracks
}
