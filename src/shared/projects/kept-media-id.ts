/**
 * The field in which a project opened from a parent keeps the saved id of a
 * file the project does not have (features/embedded/services/project-values.ts).
 * Only the next open reads it, and it goes as soon as the item names a file of
 * its own (`withoutKeptMediaId`), so it can never outlast a relink.
 */
export const KEPT_MEDIA_ID_FIELD = 'missingMediaId'

/** An item's updates that set its file, without the saved id kept for a missing one. */
export function withoutKeptMediaId<T extends object>(updates: T): T {
  return { ...updates, [KEPT_MEDIA_ID_FIELD]: undefined }
}
