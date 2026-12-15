import { createLogger } from '@/shared/logging/logger'
import {
  getActiveTabId,
  useCompositionNavigationStore,
  useTimelineCommandStore,
} from '../deps/timeline-contract'
import { mediaIdForRef } from './imported-refs'
import { fieldOf, opsAddressMessage, opsAddressProblem } from './op-addresses'
import { waitUntilEditable } from './edit-readiness'
import {
  checkCommitBy,
  deadlinePassed,
  INVALID_COMMIT_BY,
  readCommitBy,
  TooLate,
} from './commit-deadline'
import { executeWithoutHistory, HistoryFreeRefusal } from './history-free-batch'
import { readTimeline } from './timeline-report'
import { PARENT_EDIT_COMMAND, recentBatches, undoBatch } from './batch-history'
import { timelineLength } from './timeline-length'
import { getTimelineRevision } from './timeline-revision'

const log = createLogger('embedded-edit-ops')

/** One edit operation as a parent sends it: `op` names it, the other keys are its fields. */
export type EditOp = Record<string, unknown> & { op: string }

/**
 * Applies edit operations to the live timeline. Its pieces live in the app
 * shell (the headless operations engine, the timeline's own range removal and
 * caption builders), which a feature may not import (`check:layer-boundaries`),
 * so the shell passes a loader in.
 * - `prepare` does what an operation needs before the timeline changes (reading
 *   media from storage, say), outside the history entry.
 * - `apply` changes the timeline, synchronously, inside the batch.
 */
export interface EditOpEngine {
  prepare(op: EditOp): Promise<EditOp>
  apply(op: EditOp): unknown
  /** Called once before a batch's operations are prepared. */
  startBatch?(): void
  /** One line per operation it runs, for NODARO_GET_TIMELINE { withOperations: true }. */
  readonly catalog?: readonly OperationEntry[]
}

/** One operation as FREECUT_TIMELINE.operations lists it. */
export interface OperationEntry {
  readonly op: string
  /** Its fields, required first, then the optional ones; units where they matter. */
  readonly fields: string
  /** What it does, in one sentence. */
  readonly does: string
}

export type LoadEditOps = () => Promise<EditOpEngine>

/** The most operations one request may carry. */
const MAX_OPS = 500

let loadEngine: LoadEditOps | null = null
let engine: Promise<EditOpEngine> | null = null
// Requests run one at a time, in arrival order: each reads the timeline the previous one left.
let queue: Promise<void> = Promise.resolve()
// Edit requests accepted and not yet answered.
let pendingEdits = 0

/**
 * Runs `run` once every request accepted before it has been answered, so it
 * reads what those requests left. Every request that reads or changes the
 * timeline goes through here.
 */
export function enqueueRequest(run: () => void | Promise<void>): Promise<void> {
  queue = queue.then(run, run)
  return queue
}

/** True while an edit request is waiting or being applied: the open tab must not change under it. */
export function editRequestPending(): boolean {
  return pendingEdits > 0
}

/** The open timeline tab (null for Main); a request is refused when it changed under it. */
const openTab = () => getActiveTabId(useCompositionNavigationStore.getState().breadcrumbs)

export function setEditOpsLoader(load: LoadEditOps | null): void {
  loadEngine = load
  engine = null
}

export function editOpsAvailable(): boolean {
  return loadEngine !== null
}

function getEngine(): Promise<EditOpEngine> {
  if (!loadEngine) return Promise.reject(new Error('This editor cannot apply edit operations'))
  if (!engine) {
    engine = loadEngine().catch((error: unknown) => {
      engine = null
      throw error
    })
  }
  return engine
}

type Reply = (type: string, payload: Record<string, unknown>) => void

function replyTo(event: MessageEvent, requestId: string): Reply {
  return (type, payload) =>
    window.parent.postMessage({ type, payload: { requestId, ...payload } }, event.origin)
}

/** The first entry that is not an operation, or -1 when every entry is one. */
function firstInvalid(ops: readonly unknown[]): number {
  return ops.findIndex(
    (op) => !op || typeof op !== 'object' || typeof (op as { op?: unknown }).op !== 'string',
  )
}

/** An operation that names a file by the parent's `ref` gets the media id it was imported as. */
async function withMediaId(op: EditOp): Promise<EditOp> {
  if (typeof op.mediaId === 'string' || typeof op.ref !== 'string') return op
  const mediaId = await mediaIdForRef(op.ref)
  if (!mediaId) throw new Error(`"${op.ref}" is not in Media`)
  return { ...op, mediaId }
}

class OpFailure extends Error {
  constructor(
    message: string,
    readonly index: number,
  ) {
    super(message)
  }
}

/** The timeline changed since the revision the request expected: nothing was applied. */
class RevisionChanged extends Error {
  constructor(expected: number, now: number) {
    super(`The timeline changed since revision ${expected} (now ${now}). Nothing was applied.`)
  }
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'The operation failed'

/**
 * What a parent that runs agents adds to an edit request: the batch's id and
 * the agent that made it, kept in its undo entry, the revision the batch was
 * built on, and the time at or after which its commit must not start
 * (commit-deadline.ts).
 * Only a request with a `batchId` gets the fuller answer.
 */
interface BatchFields {
  batchId?: string
  agent?: string
  expectRevision?: number
  commitBy?: number
}

function checkRevision(expected: number | undefined): void {
  if (expected === undefined) return
  const now = getTimelineRevision()
  if (now !== expected) throw new RevisionChanged(expected, now)
}

function batchCommand(count: number, label: unknown, fields: BatchFields) {
  return {
    type: PARENT_EDIT_COMMAND,
    payload: {
      count,
      ...(typeof label === 'string' && label ? { label } : {}),
      ...(fields.batchId ? { batchId: fields.batchId } : {}),
      ...(fields.agent ? { agent: fields.agent } : {}),
    },
  }
}

async function applyRequest(
  ops: EditOp[],
  label: unknown,
  withHistory: boolean,
  fields: BatchFields,
) {
  // It may have waited behind other requests.
  checkCommitBy(fields.commitBy)
  const projectId = await waitUntilEditable(undefined, fields.commitBy)
  // A batch built on an older timeline fails before reading any media.
  checkRevision(fields.expectRevision)
  const tab = openTab()
  const loaded = await getEngine()
  loaded.startBatch?.()
  const prepared: EditOp[] = []
  for (const [index, op] of ops.entries()) {
    try {
      prepared.push(await loaded.prepare(await withMediaId(op)))
    } catch (error) {
      throw new OpFailure(messageOf(error), index)
    }
  }

  // Preparing awaited storage: the editor may have moved on since. The checks
  // and the batch below run with no await between them, so they hold together.
  if ((await waitUntilEditable(undefined, fields.commitBy)) !== projectId) {
    throw new Error('The project changed while the edit was being prepared')
  }
  // Undo history is kept per tab: an edit prepared for one tab never lands on another.
  if (openTab() !== tab) {
    throw new Error('The open timeline tab changed while the edit was being prepared')
  }
  // Last, with no await before the batch: anything that changed while the
  // operations were prepared refuses the batch, and so does a deadline that
  // came meanwhile (preparing past it with the editor free included).
  checkRevision(fields.expectRevision)
  checkCommitBy(fields.commitBy)

  const command = batchCommand(ops.length, label, fields)
  const history = useTimelineCommandStore.getState()
  const topBefore = history.undoStack.at(-1)
  const batch = withHistory ? history.executeBatch : executeWithoutHistory
  let index = 0
  try {
    const results = batch(command, () =>
      prepared.map((op, i) => {
        index = i
        return loaded.apply(op)
      }),
    )
    // A request that changed nothing makes no undo entry, and says so.
    const recorded =
      withHistory && useTimelineCommandStore.getState().undoStack.at(-1) !== topBefore
    return { results, recorded }
  } catch (error) {
    if (error instanceof HistoryFreeRefusal) throw error
    throw new OpFailure(messageOf(error), index)
  }
}

type FailureReason = 'revision_changed' | 'op_failed' | 'too_late'

/**
 * The timeline answered to a request that sends the agent fields: a layer
 * composition reports the length it was given, as FREECUT_FRAMES draws it,
 * where the timeline parents already read reports where its items end.
 */
function readAgentTimeline() {
  const timeline = readTimeline()
  const { activeCompositionId } = useCompositionNavigationStore.getState()
  return {
    ...timeline,
    durationInFrames: timelineLength(activeCompositionId, timeline.durationInFrames),
  }
}

/** Why a request failed, as a request with a `batchId` is told: with the timeline it left. */
function batchFailure(reason: FailureReason | undefined, index: number | undefined) {
  return {
    ...(reason ? { reason } : {}),
    ...(reason === 'op_failed' && index !== undefined ? { failedIndex: index } : {}),
    revision: getTimelineRevision(),
    timeline: readAgentTimeline(),
  }
}

const REASONS: ReadonlyArray<[new (...args: never[]) => Error, FailureReason]> = [
  [RevisionChanged, 'revision_changed'],
  [OpFailure, 'op_failed'],
  [TooLate, 'too_late'],
]

const reasonOf = (error: unknown): FailureReason | undefined =>
  REASONS.find(([kind]) => error instanceof kind)?.[1]

const isRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value !== ''

const INVALID_BATCH_ID = 'batchId must be a string of at least one character'

/**
 * Why a request's agent fields are refused, or null when they are not: a
 * `batchId` that is not a string of at least one character, an
 * `expectRevision` that is not a revision, or a `commitBy` that is not a time.
 */
function batchFieldsError(payload: Record<string, unknown>): string | null {
  const { batchId, expectRevision } = payload
  if (batchId !== undefined && !nonEmpty(batchId)) return INVALID_BATCH_ID
  if (expectRevision !== undefined && !isRevision(expectRevision)) {
    return 'expectRevision must be a whole number of at least 0'
  }
  if (readCommitBy(payload.commitBy) === null) return INVALID_COMMIT_BY
  return null
}

/** The agent fields of a request, or why they are refused. */
function readBatchFields(payload: Record<string, unknown>): BatchFields | string {
  const error = batchFieldsError(payload)
  if (error) return error
  const { batchId, agent, expectRevision } = payload
  const commitBy = readCommitBy(payload.commitBy)
  return {
    ...(nonEmpty(batchId) ? { batchId } : {}),
    ...(nonEmpty(agent) ? { agent } : {}),
    ...(isRevision(expectRevision) ? { expectRevision } : {}),
    ...(typeof commitBy === 'number' ? { commitBy } : {}),
  }
}

/**
 * NODARO_APPLY_OPS { requestId, label?, history?, ops, expectRevision?, batchId?, agent?, commitBy? }
 * → FREECUT_OPS_RESULT.
 * The operations apply in order as ONE undo entry. When one fails, the whole
 * request is rolled back and the reply names the failing operation's index.
 * With `history: false` the request makes no undo entry (`recorded: false`):
 * for adding and removing timeline tabs that are not open (see
 * `executeWithoutHistory`).
 * - `expectRevision`: apply only if the timeline is still at that revision
 *   (FREECUT_TIMELINE.revision), checked after every operation was prepared.
 * - `batchId` and `agent` are kept in the undo entry (NODARO_UNDO_EDIT
 *   { batchId }, FREECUT_TIMELINE.recentBatches); a `batchId` that is not a
 *   string of at least one character is refused, and nothing is applied. A request with a `batchId`
 *   is also answered the `revision` the timeline is at after it, and when it
 *   applied nothing: `revision`, `timeline`, and `reason` 'revision_changed',
 *   or 'op_failed' with the `failedIndex` of the operation that failed.
 * - Every operation is read whole first (`op-addresses.ts`): a batch with a
 *   source field or an address anywhere in it is refused before anything is
 *   prepared, with `error.code`, `error.field` and the operation's `index`
 *   (reason 'op_failed').
 * - `commitBy` (epoch ms, Date.now() clock; a finite number above 0, else
 *   refused): no batch starts at or after it. It is checked on receipt, when
 *   the request leaves the queue, while it waits for a drag to end (that wait
 *   gives up at `commitBy` when it comes before its own 15 s), and last just
 *   before the batch starts, with no await between. When the
 *   deadline has come, nothing is applied and the answer carries `reason`
 *   'too_late' (with or without a `batchId`); the batch id stays free to send
 *   again. Without `commitBy` nothing of this runs.
 */
export function handleApplyOps(event: MessageEvent): Promise<void> {
  const payload = (event.data?.payload ?? {}) as Record<string, unknown>
  const { requestId, label, history, ops } = payload
  if (typeof requestId !== 'string') return Promise.resolve()
  const reply = replyTo(event, requestId)
  // A batchId that is not one is refused, in the answer parents know.
  const extended = nonEmpty(payload.batchId)
  // Only a request that sent commitBy can be too late, so that reason is always named.
  const named = (reason?: FailureReason) => (reason === 'too_late' ? { reason } : {})
  const refuse = (
    message: string,
    index?: number,
    reason?: FailureReason,
    detail: Record<string, unknown> = {},
  ) =>
    reply('FREECUT_OPS_RESULT', {
      ok: false,
      error: { message, ...(index === undefined ? {} : { index }), ...detail },
      ...(extended ? batchFailure(reason, index) : named(reason)),
    })

  if (!editOpsAvailable()) {
    refuse('This editor cannot apply edit operations')
    return Promise.resolve()
  }
  if (!Array.isArray(ops) || ops.length === 0) {
    refuse('Send at least one operation')
    return Promise.resolve()
  }
  if (ops.length > MAX_OPS) {
    refuse(`Send at most ${MAX_OPS} operations at once`)
    return Promise.resolve()
  }
  const invalid = firstInvalid(ops)
  if (invalid >= 0) {
    refuse('Every operation needs an op name', invalid, 'op_failed')
    return Promise.resolve()
  }
  // Read whole before anything is prepared or applied: media come only from Media.
  const address = opsAddressProblem(ops)
  if (address) {
    refuse(opsAddressMessage(address), address.index, 'op_failed', {
      code: address.code,
      field: fieldOf(address.path),
    })
    return Promise.resolve()
  }
  const fields = readBatchFields(payload)
  if (typeof fields === 'string') {
    refuse(fields)
    return Promise.resolve()
  }
  // A deadline that came before the request arrived is answered at once, not behind the queue.
  if (deadlinePassed(fields.commitBy)) {
    refuse(new TooLate().message, undefined, 'too_late')
    return Promise.resolve()
  }

  const answer = async () => {
    let outcome: Awaited<ReturnType<typeof applyRequest>>
    try {
      outcome = await applyRequest(ops as EditOp[], label, history !== false, fields)
    } catch (error) {
      log.warn('NODARO_APPLY_OPS rolled back:', error)
      const index = error instanceof OpFailure ? error.index : undefined
      return refuse(messageOf(error), index, reasonOf(error))
    }
    // The edit has landed: a failure to send the reply is not a rollback.
    reply('FREECUT_OPS_RESULT', {
      ok: true,
      ...outcome,
      timeline: extended ? readAgentTimeline() : readTimeline(),
      ...(extended ? { revision: getTimelineRevision() } : {}),
    })
  }
  const run = async () => {
    try {
      await answer()
    } finally {
      pendingEdits -= 1
    }
  }
  pendingEdits += 1
  return enqueueRequest(run)
}

/** The label a parent gave the edit request on top of the undo history, or null when the top is not one. */
function topEditRequestLabel(): string | null {
  const top = useTimelineCommandStore.getState().undoStack.at(-1)?.command
  if (top?.type !== PARENT_EDIT_COMMAND) return null
  const label = top.payload?.label
  return typeof label === 'string' ? label : ''
}

const TOO_LATE_UNDO = { undone: false as const, reason: 'too_late' as const }

/**
 * NODARO_UNDO_EDIT { requestId, label? } → FREECUT_UNDO_RESULT { requestId, undone, timeline }.
 * Undoes the newest history entry only when it is an edit request a parent
 * sent (and, given a label, the one with that label), so a parent rewinding
 * its own steps never undoes an edit the person made by hand.
 *
 * NODARO_UNDO_EDIT { requestId, batchId } undoes that batch only while it is
 * the newest entry, and answers the `revision` too; when it does not:
 * `reason` 'nothing_to_undo', or 'not_on_top' with the `top` entry
 * ({ label, batchId?, agent? }; no agent when the person made it). Like an
 * edit, it waits until the editor is free (no drag held), and otherwise
 * answers `undone: false` with an `error`. A `batchId` that is not a string
 * of at least one character undoes nothing: `undone: false` with an `error`.
 *
 * Either may send `commitBy` (epoch ms, as NODARO_APPLY_OPS does): no undo
 * starts at or after it, and the answer is then `undone: false` with `reason`
 * 'too_late'. It is checked on receipt, when the request leaves the queue,
 * while an undo by batch id waits for a drag to end (giving up at `commitBy`),
 * and just before the undo, with no await between. A `commitBy` that is not a
 * finite number above 0 undoes nothing: `undone: false` with an `error`.
 */
export function handleUndoEdit(event: MessageEvent): Promise<void> {
  const { requestId, label, batchId, commitBy } = (event.data?.payload ?? {}) as {
    requestId?: unknown
    label?: unknown
    batchId?: unknown
    commitBy?: unknown
  }
  if (typeof requestId !== 'string') return Promise.resolve()
  const answer = (outcome: Record<string, unknown>) =>
    replyTo(event, requestId)(
      'FREECUT_UNDO_RESULT',
      batchId !== undefined
        ? { ...outcome, timeline: readAgentTimeline(), revision: getTimelineRevision() }
        : { ...outcome, timeline: readTimeline() },
    )
  const deadline = readCommitBy(commitBy)
  const malformed = batchId !== undefined && !nonEmpty(batchId)
  // A deadline that came before the request arrived is answered at once, not behind the queue.
  if (deadline !== null && !malformed && deadlinePassed(deadline)) {
    answer(TOO_LATE_UNDO)
    return Promise.resolve()
  }
  const run = async () => {
    if (malformed) return answer({ undone: false, error: INVALID_BATCH_ID })
    if (deadline === null) return answer({ undone: false, error: INVALID_COMMIT_BY })
    // It may have waited behind other requests.
    if (deadlinePassed(deadline)) return answer(TOO_LATE_UNDO)
    if (typeof batchId === 'string') return answer(await undoBatchWhenFree(batchId, deadline))
    const top = topEditRequestLabel()
    const undone = top !== null && (typeof label !== 'string' || label === top)
    if (undone) useTimelineCommandStore.getState().undo()
    answer({ undone })
  }
  return enqueueRequest(run)
}

/**
 * Undo the batch once the editor is free. A drag records its undo entry when
 * it ends: undoing under it would fold the batch back into the drag's entry.
 */
function undoBatchWhenFree(batchId: string, commitBy: number | undefined) {
  return waitUntilEditable(undefined, commitBy).then(
    // The deadline is checked again here, with no await before the undo.
    () => (deadlinePassed(commitBy) ? TOO_LATE_UNDO : undoBatch(batchId)),
    (error: unknown) =>
      error instanceof TooLate
        ? TOO_LATE_UNDO
        : { undone: false as const, error: messageOf(error) },
  )
}

type CatalogAnswer =
  | { operations: readonly OperationEntry[] }
  | { operations: null; operationsError: string }

/** The engine's operation catalogue, or null and why there is none. */
async function operationCatalog(): Promise<CatalogAnswer> {
  try {
    const { catalog } = await getEngine()
    if (catalog) return { operations: catalog }
    return { operations: null, operationsError: 'This editor does not describe its operations' }
  } catch (error) {
    log.warn('Could not load the edit operations for their catalogue:', error)
    return {
      operations: null,
      operationsError: `The edit operations could not load: ${messageOf(error)}`,
    }
  }
}

/**
 * NODARO_GET_TIMELINE { requestId } → FREECUT_TIMELINE { requestId, timeline }.
 * Queued behind any running edit request, so it reads what that request left.
 *
 * A request that sends `withOperations` (true or false) is also answered the
 * timeline's `revision`; `sequenceId`, the timeline read (null for Main, else
 * the open sequence's or the drilled-into composition's id, as FREECUT_FRAMES
 * names the one it drew); and `recentBatches`, the newest ten undo entries of
 * the open tab, newest first ({ label, batchId?, agent? }). Its `timeline`
 * reports a layer composition's `durationInFrames` as the length it was given,
 * the length FREECUT_FRAMES draws to (and so does the `timeline` of an edit or
 * undo request sent with a `batchId`). With `true`, also
 * `operations`: one { op, fields, does } per edit operation the editor runs,
 * or `operations: null` and an `operationsError` when they cannot load.
 */
export function handleGetTimeline(event: MessageEvent): Promise<void> {
  const { requestId, withOperations } = (event.data?.payload ?? {}) as {
    requestId?: unknown
    withOperations?: unknown
  }
  if (typeof requestId !== 'string') return Promise.resolve()
  const run = async () => {
    const catalog = withOperations === true ? await operationCatalog() : {}
    // Read together, after the only await: the timeline and its revision match.
    const extended = typeof withOperations === 'boolean'
    replyTo(event, requestId)('FREECUT_TIMELINE', {
      timeline: extended ? readAgentTimeline() : readTimeline(),
      ...(extended
        ? {
            revision: getTimelineRevision(),
            sequenceId: useCompositionNavigationStore.getState().activeCompositionId,
            recentBatches: recentBatches(),
            ...catalog,
          }
        : {}),
    })
  }
  return enqueueRequest(run)
}
