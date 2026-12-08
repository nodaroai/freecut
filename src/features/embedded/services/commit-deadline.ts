/**
 * A parent's `commitBy` on NODARO_APPLY_OPS and NODARO_UNDO_EDIT: a time in
 * epoch milliseconds on the Date.now() clock (the parent runs in the same
 * browser). The editor starts no commit of the request at or after it; a
 * large batch started just before can still finish a moment after, so a
 * parent sets it a little below its own limit. The parent's command has a
 * time limit, and past it the agent is told the outcome is unknown; an edit
 * or undo that landed later would land behind that answer. So a request
 * whose deadline has come is answered `too_late` and changes nothing: no undo
 * entry, no new revision, and its batch id stays free.
 */

/** The deadline came before the request could commit: nothing was changed. */
export class TooLate extends Error {
  constructor() {
    super('The deadline (commitBy) passed before the edit could land. Nothing was applied.')
  }
}

export const INVALID_COMMIT_BY =
  'commitBy must be a finite number above 0 (milliseconds since the epoch)'

/** The request's deadline: undefined when it sent none, null when what it sent is not one. */
export function readCommitBy(value: unknown): number | undefined | null {
  if (value === undefined) return undefined
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** True from the deadline's own millisecond on; never without a deadline. */
export function deadlinePassed(commitBy: number | undefined): boolean {
  return commitBy !== undefined && Date.now() >= commitBy
}

/** Throws TooLate once the deadline has come. */
export function checkCommitBy(commitBy: number | undefined): void {
  if (deadlinePassed(commitBy)) throw new TooLate()
}
