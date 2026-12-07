/**
 * In-flight media resolution bookkeeping.
 *
 * Split into a dependency-free leaf module so shell-reachable callers (the
 * projects route cleanup) can clear it without pulling the media-library
 * store/proxy graph into the initial bundle.
 *
 * Pending requests prevent concurrent OPFS access to the same file — this
 * prevents multiple sync access handle creation for the same OPFS file.
 */
export const pendingMediaRequests = new Map<string, Promise<PendingMediaResolution>>()

/**
 * What one read of a file from storage gives every caller that joined it: its
 * blob URL ('' when it could not be read), and how to mark it broken, which
 * each caller decides on its own (a render nobody watches does not). The file
 * is marked at most once per read.
 */
export interface PendingMediaResolution {
  url: string
  reportBroken: () => void
}

/**
 * Drop in-flight request bookkeeping. In-flight promises still settle on
 * their own; this only makes future callers start a fresh request instead of
 * joining a potentially hung one.
 */
export function clearPendingMediaRequests(): void {
  pendingMediaRequests.clear()
}
