/**
 * A project a parent hands the editor (NODARO_OPEN_PROJECT's and
 * NODARO_LOAD_VIDEO's `projectJson`) names its media by id, and the files come
 * in through Media. What a saved item holds about where its file lived is
 * dropped as the project opens: `src`, `audioSrc`, `thumbnailUrl` and every
 * `reverseConform*` field (every source field of the operations' rule,
 * `op-addresses.ts`). An item whose file came in plays it from Media; an item
 * whose file did not shows as missing.
 *
 * Nothing the editor wrote is lost by it: a saved `src`, `audioSrc` or
 * `thumbnailUrl` the editor wrote is a `blob:` address of the session that
 * saved it, which no later session can read (`timeline-persistence.ts`
 * empties it on save for every item with a file in Media), and a prepared
 * reverse is a file in the saving browser's own storage, made for a media id
 * the opened project no longer has: a reversed clip plays by the editor's live
 * reverse until it is reversed again. A project the person opens from their
 * own storage is not read here and keeps every field as before.
 */
import { isSourceKey } from './op-addresses'

/** The item without any field that holds where its file lived. */
export function withoutSavedSources<T extends object>(item: T): T {
  const kept = Object.entries(item).filter(([key]) => !isSourceKey(key))
  return Object.fromEntries(kept) as T
}
