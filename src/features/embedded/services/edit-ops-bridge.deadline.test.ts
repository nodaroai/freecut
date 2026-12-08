import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'

// A parent's command has a time limit: past it, the agent is told the outcome
// is unknown. `commitBy` (epoch ms, Date.now() clock) on NODARO_APPLY_OPS and
// NODARO_UNDO_EDIT is that limit, so an edit or undo never lands after the
// agent was answered. Real stores: the undo history, the revision and the
// timeline are the editor's own; the clock is faked.
import {
  useItemsStore,
  useTimelineCommandStore,
  useTimelineSettingsStore,
} from '../deps/timeline-contract'
import { useProjectStore } from '../deps/projects-contract'
import { handleApplyOps, handleUndoEdit, setEditOpsLoader, type EditOp } from './edit-ops-bridge'
import { getTimelineRevision } from './timeline-revision'

const TOO_LATE = 'The deadline (commitBy) passed before the edit could land. Nothing was applied.'
const INVALID = 'commitBy must be a finite number above 0 (milliseconds since the epoch)'

const track = { id: 'v1', name: 'V1', kind: 'video', order: 0, items: [] }
const clip = (id: string, from = 0) => ({
  id,
  type: 'video',
  trackId: 'v1',
  from,
  durationInFrames: 30,
  label: id,
  mediaId: 'm1',
})

// The person holding a pointer down on the editor (a drag), and letting go.
const pressPointer = () => document.dispatchEvent(new Event('pointerdown'))
const releasePointer = () => document.dispatchEvent(new Event('pointerup'))

const ORIGIN = 'http://localhost:5173'
const message = (type: string, payload: Record<string, unknown>) =>
  new MessageEvent('message', { data: { type, payload }, origin: ORIGIN })

type Posted = { type: string; payload: Record<string, unknown> }
let post: ReturnType<typeof vi.spyOn>
/** The answer to `requestId`, or undefined while it has none. */
const answerTo = (requestId: string) =>
  (post.mock.calls as [Posted][]).map(([m]) => m).find((m) => m.payload.requestId === requestId)

const undoStack = () => useTimelineCommandStore.getState().undoStack
const topBatchId = () => undoStack().at(-1)?.command.payload?.batchId

// Each operation adds a clip, so a batch that lands changes the timeline (and
// the revision) and leaves an undo entry.
const apply = vi.fn((op: EditOp) => {
  const { items, setItems } = useItemsStore.getState()
  setItems([...items, clip(String(op.id), 30 * items.length)] as unknown as TimelineItem[])
  return { id: op.id }
})
const prepare = vi.fn(async (op: EditOp) => op)

const applyOps = (requestId: string, extra: Record<string, unknown>) =>
  handleApplyOps(
    message('NODARO_APPLY_OPS', {
      requestId,
      label: 'Add',
      ops: [{ op: 'add', id: requestId }],
      ...extra,
    }),
  )

beforeEach(async () => {
  useProjectStore.setState({
    currentProject: { id: 'p1', name: 'Cut', metadata: { width: 1920, height: 1080, fps: 30 } },
  } as never)
  useTimelineSettingsStore.setState({ isTimelineLoading: false })
  useItemsStore.getState().setTracks([track] as unknown as TimelineTrack[])
  useItemsStore.getState().setItems([clip('a')] as unknown as TimelineItem[])
  useTimelineCommandStore.getState().clearHistory()
  apply.mockClear()
  prepare.mockReset()
  prepare.mockImplementation(async (op: EditOp) => op)
  setEditOpsLoader(async () => ({ prepare, apply }))
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
  vi.useFakeTimers()
  // Starts watching the pointer, as the first edit request would.
  await handleUndoEdit(message('NODARO_UNDO_EDIT', { requestId: 'warm-up', batchId: 'none' }))
  post.mockClear()
})
afterEach(() => {
  releasePointer()
  vi.useRealTimers()
  post.mockRestore()
  setEditOpsLoader(null)
})

describe('NODARO_APPLY_OPS with commitBy', () => {
  it('a batch that lands before its deadline answers as it does without one', async () => {
    const before = getTimelineRevision()

    await applyOps('r1', { batchId: 'b_1', commitBy: Date.now() + 5_000 })

    expect(answerTo('r1')!.payload).toEqual({
      requestId: 'r1',
      ok: true,
      results: [{ id: 'r1' }],
      recorded: true,
      timeline: expect.any(Object),
      revision: getTimelineRevision(),
    })
    expect(getTimelineRevision()).toBeGreaterThan(before)
    expect(topBatchId()).toBe('b_1')
  })

  it('a deadline already passed on receipt: too_late at once, nothing changed, the batch id free to send again', async () => {
    const revision = getTimelineRevision()

    // The deadline is the first millisecond the editor refuses.
    await applyOps('r2', { batchId: 'b_2', agent: 'cutter', commitBy: Date.now() })

    expect(answerTo('r2')!.payload).toEqual({
      requestId: 'r2',
      ok: false,
      error: { message: TOO_LATE },
      reason: 'too_late',
      revision,
      timeline: expect.objectContaining({ fps: 30 }),
    })
    expect(prepare).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
    expect(undoStack()).toEqual([])
    expect(getTimelineRevision()).toBe(revision)

    // The same batch id, sent again in time, lands.
    await applyOps('r2-again', { batchId: 'b_2', agent: 'cutter', commitBy: Date.now() + 5_000 })
    expect(answerTo('r2-again')!.payload).toMatchObject({ ok: true, recorded: true })
    expect(undoStack()).toHaveLength(1)
    expect(topBatchId()).toBe('b_2')
  })

  it('a deadline passed on receipt is answered without waiting behind a request held by a drag', async () => {
    pressPointer()
    const held = applyOps('held', { batchId: 'b_held' })

    const late = applyOps('late', { batchId: 'b_late', commitBy: Date.now() - 1 })
    // Read before the held request can move: an answer here came at once.
    const atOnce = answerTo('late')?.payload
    const heldAnswer = answerTo('held')
    releasePointer()
    await vi.advanceTimersByTimeAsync(100)
    await Promise.all([held, late])

    expect(atOnce).toMatchObject({ ok: false, reason: 'too_late' })
    expect(heldAnswer).toBeUndefined()
    expect(answerTo('held')!.payload).toMatchObject({ ok: true })
    expect(undoStack().map((e) => e.command.payload?.batchId)).toEqual(['b_held'])
  })

  it('a deadline between two looks at the editor is still met to the millisecond', async () => {
    pressPointer()

    // The wait looks every 100 ms; this deadline falls between two looks.
    const request = applyOps('r8', { batchId: 'b_8', commitBy: Date.now() + 1_050 })
    await vi.advanceTimersByTimeAsync(1_049)
    const before = answerTo('r8')
    await vi.advanceTimersByTimeAsync(1)
    const at = answerTo('r8')?.payload
    await vi.advanceTimersByTimeAsync(100) // settles it either way
    await request

    expect(before).toBeUndefined()
    expect(at).toMatchObject({ ok: false, reason: 'too_late' })
    expect(apply).not.toHaveBeenCalled()
  })

  it('a deadline that passes during a drag answers too_late at the deadline, not after 15 s, and changes nothing', async () => {
    const revision = getTimelineRevision()
    pressPointer()

    const request = applyOps('r3', { batchId: 'b_3', commitBy: Date.now() + 2_000 })
    await vi.advanceTimersByTimeAsync(1_999)
    expect(answerTo('r3')).toBeUndefined()

    await vi.advanceTimersByTimeAsync(1)
    await request
    expect(answerTo('r3')!.payload).toEqual({
      requestId: 'r3',
      ok: false,
      error: { message: TOO_LATE },
      reason: 'too_late',
      revision,
      timeline: expect.any(Object),
    })
    expect(apply).not.toHaveBeenCalled()
    expect(undoStack()).toEqual([])
    expect(getTimelineRevision()).toBe(revision)

    // Letting go afterwards lands nothing late.
    releasePointer()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(apply).not.toHaveBeenCalled()
    expect(undoStack()).toEqual([])
  })

  it('a drag that starts while the operations are prepared gives up at the deadline too', async () => {
    prepare.mockImplementation(async (op: EditOp) => {
      pressPointer()
      return op
    })

    const request = applyOps('r4', { batchId: 'b_4', commitBy: Date.now() + 1_000 })
    await vi.advanceTimersByTimeAsync(999)
    expect(answerTo('r4')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await request

    expect(answerTo('r4')!.payload).toMatchObject({ ok: false, reason: 'too_late' })
    expect(apply).not.toHaveBeenCalled()
    expect(undoStack()).toEqual([])
  })

  it('preparing past the deadline with no drag held lands nothing: the last check is just before the batch', async () => {
    const revision = getTimelineRevision()
    prepare.mockImplementation(
      (op: EditOp) => new Promise<EditOp>((resolve) => setTimeout(() => resolve(op), 3_000)),
    )

    const request = applyOps('r5', { batchId: 'b_5', commitBy: Date.now() + 1_000 })
    await vi.advanceTimersByTimeAsync(3_000)
    await request

    expect(answerTo('r5')!.payload).toMatchObject({ ok: false, reason: 'too_late', revision })
    expect(apply).not.toHaveBeenCalled()
    expect(undoStack()).toEqual([])
    expect(getTimelineRevision()).toBe(revision)
  })

  it('a deadline that passes while the request waits behind another answers too_late without preparing', async () => {
    pressPointer()
    const first = applyOps('first', { batchId: 'b_first' })
    const queued = applyOps('queued', { batchId: 'b_queued', commitBy: Date.now() + 500 })

    await vi.advanceTimersByTimeAsync(600)
    expect(answerTo('queued')).toBeUndefined()
    releasePointer()
    await vi.advanceTimersByTimeAsync(100)
    await Promise.all([first, queued])

    expect(answerTo('first')!.payload).toMatchObject({ ok: true })
    expect(answerTo('queued')!.payload).toMatchObject({ ok: false, reason: 'too_late' })
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(undoStack().map((e) => e.command.payload?.batchId)).toEqual(['b_first'])
  })

  it('an invalid commitBy is refused like any malformed field, and nothing is applied', async () => {
    const revision = getTimelineRevision()

    for (const commitBy of ['soon', Number.NaN, Infinity, -Infinity, 0, -5, null, true, {}]) {
      await applyOps('bad', { batchId: 'b_6', commitBy })
      expect(answerTo('bad')!.payload).toEqual({
        requestId: 'bad',
        ok: false,
        error: { message: INVALID },
        revision,
        timeline: expect.any(Object),
      })
      post.mockClear()

      await applyOps('bad-plain', { commitBy })
      expect(answerTo('bad-plain')!.payload).toEqual({
        requestId: 'bad-plain',
        ok: false,
        error: { message: INVALID },
      })
      post.mockClear()
    }
    expect(apply).not.toHaveBeenCalled()
    expect(undoStack()).toEqual([])
  })

  it('too_late is named even without a batch id', async () => {
    await applyOps('r7', { commitBy: Date.now() - 1 })

    expect(answerTo('r7')!.payload).toEqual({
      requestId: 'r7',
      ok: false,
      error: { message: TOO_LATE },
      reason: 'too_late',
    })
    expect(apply).not.toHaveBeenCalled()
  })
})

describe('NODARO_UNDO_EDIT with commitBy', () => {
  beforeEach(async () => {
    await applyOps('setup', { batchId: 'b_1', agent: 'cutter' })
    post.mockClear()
  })

  it('an undo before its deadline undoes as it does without one', async () => {
    const before = getTimelineRevision()

    await handleUndoEdit(
      message('NODARO_UNDO_EDIT', {
        requestId: 'u1',
        batchId: 'b_1',
        commitBy: Date.now() + 5_000,
      }),
    )

    expect(answerTo('u1')!.payload).toEqual({
      requestId: 'u1',
      undone: true,
      timeline: expect.any(Object),
      revision: getTimelineRevision(),
    })
    expect(getTimelineRevision()).toBeGreaterThan(before)
    expect(undoStack()).toEqual([])
  })

  it('a deadline already passed on receipt: too_late, nothing undone, the undo free to send again', async () => {
    const revision = getTimelineRevision()

    await handleUndoEdit(
      message('NODARO_UNDO_EDIT', { requestId: 'u2', batchId: 'b_1', commitBy: Date.now() }),
    )

    expect(answerTo('u2')!.payload).toEqual({
      requestId: 'u2',
      undone: false,
      reason: 'too_late',
      timeline: expect.any(Object),
      revision,
    })
    expect(topBatchId()).toBe('b_1')
    expect(getTimelineRevision()).toBe(revision)

    await handleUndoEdit(
      message('NODARO_UNDO_EDIT', {
        requestId: 'u2-again',
        batchId: 'b_1',
        commitBy: Date.now() + 5_000,
      }),
    )
    expect(answerTo('u2-again')!.payload).toMatchObject({ undone: true })
    expect(undoStack()).toEqual([])
  })

  it('a deadline that passes during a drag answers too_late at the deadline and undoes nothing', async () => {
    const revision = getTimelineRevision()
    pressPointer()

    const undo = handleUndoEdit(
      message('NODARO_UNDO_EDIT', {
        requestId: 'u3',
        batchId: 'b_1',
        commitBy: Date.now() + 2_000,
      }),
    )
    await vi.advanceTimersByTimeAsync(1_999)
    expect(answerTo('u3')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await undo

    expect(answerTo('u3')!.payload).toEqual({
      requestId: 'u3',
      undone: false,
      reason: 'too_late',
      timeline: expect.any(Object),
      revision,
    })
    releasePointer()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(topBatchId()).toBe('b_1')
    expect(getTimelineRevision()).toBe(revision)
  })

  it('a drag that ends at the deadline itself undoes nothing: the last check is just before the undo', async () => {
    pressPointer()
    // Lets go in the deadline's own millisecond, just before the wait looks again.
    setTimeout(releasePointer, 1_000)

    const undo = handleUndoEdit(
      message('NODARO_UNDO_EDIT', {
        requestId: 'u9',
        batchId: 'b_1',
        commitBy: Date.now() + 1_000,
      }),
    )
    await vi.advanceTimersByTimeAsync(1_000)
    await undo

    expect(answerTo('u9')!.payload).toMatchObject({ undone: false, reason: 'too_late' })
    expect(topBatchId()).toBe('b_1')
  })

  it('a deadline that passes while the undo waits behind another request answers too_late', async () => {
    pressPointer()
    const held = applyOps('held', { batchId: 'b_2' })
    const undo = handleUndoEdit(
      message('NODARO_UNDO_EDIT', { requestId: 'u4', batchId: 'b_2', commitBy: Date.now() + 500 }),
    )

    await vi.advanceTimersByTimeAsync(600)
    releasePointer()
    await vi.advanceTimersByTimeAsync(100)
    await Promise.all([held, undo])

    expect(answerTo('u4')!.payload).toMatchObject({ undone: false, reason: 'too_late' })
    expect(topBatchId()).toBe('b_2')
  })

  it('a deadline passed on receipt is answered without waiting behind a request held by a drag', async () => {
    pressPointer()
    const held = applyOps('held', { batchId: 'b_2' })

    const undo = handleUndoEdit(
      message('NODARO_UNDO_EDIT', { requestId: 'u11', batchId: 'b_1', commitBy: Date.now() - 1 }),
    )
    // Read before the held request can move: an answer here came at once.
    const atOnce = answerTo('u11')?.payload
    const heldAnswer = answerTo('held')
    releasePointer()
    await vi.advanceTimersByTimeAsync(100)
    await Promise.all([held, undo])

    expect(atOnce).toEqual({
      requestId: 'u11',
      undone: false,
      reason: 'too_late',
      timeline: expect.any(Object),
      revision: expect.any(Number),
    })
    expect(heldAnswer).toBeUndefined()
    expect(undoStack().map((e) => e.command.payload?.batchId)).toEqual(['b_1', 'b_2'])
  })

  it('an undo by label whose deadline passes while it waits behind another request undoes nothing', async () => {
    pressPointer()
    // Carries the same label the undo names.
    const held = applyOps('held', { batchId: 'b_2' })
    const undo = handleUndoEdit(
      message('NODARO_UNDO_EDIT', { requestId: 'u10', label: 'Add', commitBy: Date.now() + 500 }),
    )

    await vi.advanceTimersByTimeAsync(600)
    releasePointer()
    await vi.advanceTimersByTimeAsync(100)
    await Promise.all([held, undo])

    expect(answerTo('held')!.payload).toMatchObject({ ok: true })
    expect(answerTo('u10')!.payload).toEqual({
      requestId: 'u10',
      undone: false,
      reason: 'too_late',
      timeline: expect.any(Object),
    })
    expect(topBatchId()).toBe('b_2')
  })

  it('an undo by label honours commitBy too', async () => {
    await handleUndoEdit(
      message('NODARO_UNDO_EDIT', { requestId: 'u5', label: 'Add', commitBy: Date.now() - 1 }),
    )
    expect(answerTo('u5')!.payload).toEqual({
      requestId: 'u5',
      undone: false,
      reason: 'too_late',
      timeline: expect.any(Object),
    })
    expect(topBatchId()).toBe('b_1')

    await handleUndoEdit(
      message('NODARO_UNDO_EDIT', { requestId: 'u6', label: 'Add', commitBy: Date.now() + 5_000 }),
    )
    expect(answerTo('u6')!.payload).toEqual({
      requestId: 'u6',
      undone: true,
      timeline: expect.any(Object),
    })
    expect(undoStack()).toEqual([])
  })

  it('an invalid commitBy undoes nothing and says why', async () => {
    const revision = getTimelineRevision()

    for (const commitBy of ['soon', Number.NaN, Infinity, 0, -5, null]) {
      await handleUndoEdit(
        message('NODARO_UNDO_EDIT', { requestId: 'u7', batchId: 'b_1', commitBy }),
      )
      expect(answerTo('u7')!.payload).toEqual({
        requestId: 'u7',
        undone: false,
        error: INVALID,
        timeline: expect.any(Object),
        revision,
      })
      post.mockClear()

      await handleUndoEdit(message('NODARO_UNDO_EDIT', { requestId: 'u8', label: 'Add', commitBy }))
      expect(answerTo('u8')!.payload).toEqual({
        requestId: 'u8',
        undone: false,
        error: INVALID,
        timeline: expect.any(Object),
      })
      post.mockClear()
    }
    expect(topBatchId()).toBe('b_1')
  })
})
