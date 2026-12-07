import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// What a parent that runs agents adds to the edit messages: a timeline
// revision to guard a batch with, a batch id and agent on each batch's undo
// entry, and undo of one batch by its id. The stand-ins below give the bridge
// one track and one clip, a revision the test moves by hand, and a history
// whose batches land on its undo stack.
type Entry = { command: { type: string; payload?: Record<string, unknown> } }
const history = vi.hoisted(() => ({ undoStack: [] as Entry[], undo: vi.fn() }))
const executeBatch = vi.hoisted(() =>
  vi.fn((command: Entry['command'], action: () => unknown) => {
    const result = action()
    history.undoStack.push({ command })
    return result
  }),
)
const revision = vi.hoisted(() => ({ value: 7 }))
const nav = vi.hoisted(() => ({ activeCompositionId: null as string | null }))
const stored = vi.hoisted(() => ({ compositionById: {} as Record<string, unknown> }))
vi.mock('./timeline-revision', () => ({ getTimelineRevision: () => revision.value }))
vi.mock('../deps/timeline-contract', () => ({
  useItemsStore: {
    getState: () => ({
      tracks: [{ id: 'v1', name: 'V1', kind: 'video', order: 0 }],
      items: [{ id: 'clip-1', type: 'video', trackId: 'v1', from: 0, durationInFrames: 120 }],
    }),
  },
  useTimelineSettingsStore: { getState: () => ({ fps: 30 }) },
  useTimelineCommandStore: {
    getState: () => ({ executeBatch, undoStack: history.undoStack, undo: history.undo }),
  },
  useMarkersStore: { getState: () => ({ markers: [] }) },
  useCompositionsStore: { getState: () => stored },
  useSequencesStore: { getState: () => ({ topLevelSequenceIds: [] }) },
  useCompositionNavigationStore: {
    getState: () => ({
      breadcrumbs: [{ compositionId: null }],
      activeCompositionId: nav.activeCompositionId,
    }),
  },
  getActiveTabId: () => null,
  formatTimelineCommandLabel: (command: { type: string }) => `Label of ${command.type}`,
}))
vi.mock('./history-free-batch', () => ({
  executeWithoutHistory: (_command: unknown, action: () => unknown) => action(),
  HistoryFreeRefusal: class extends Error {},
}))
vi.mock('../deps/projects-contract', () => ({
  useProjectStore: {
    getState: () => ({ currentProject: { id: 'p1', metadata: { width: 1920, height: 1080 } } }),
  },
}))
vi.mock('../deps/media-library-contract', () => ({
  useMediaLibraryStore: { getState: () => ({ mediaItems: [], mediaById: {} }) },
}))

import {
  handleApplyOps,
  handleGetTimeline,
  handleUndoEdit,
  setEditOpsLoader,
  type EditOp,
} from './edit-ops-bridge'
import { waitUntilEditable } from './edit-readiness'

// The person holding a pointer down on the editor (a drag), and letting go.
const pressPointer = () => document.dispatchEvent(new Event('pointerdown'))
const releasePointer = () => document.dispatchEvent(new Event('pointerup'))
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const ORIGIN = 'http://localhost:5173'
const message = (type: string, payload: Record<string, unknown>) =>
  new MessageEvent('message', { data: { type, payload }, origin: ORIGIN })

let post: ReturnType<typeof vi.spyOn>
const lastReply = () =>
  (post.mock.calls.at(-1) as [{ type: string; payload: Record<string, unknown> }])[0]

function engineOf(apply: (op: EditOp) => unknown, prepare?: (op: EditOp) => Promise<EditOp>) {
  setEditOpsLoader(async () => ({ prepare: prepare ?? (async (op) => op), apply }))
}

const batchEntry = (label: string, batchId?: string, agent?: string): Entry => ({
  command: {
    type: 'APPLY_EDIT_OPS',
    payload: { count: 1, label, ...(batchId ? { batchId } : {}), ...(agent ? { agent } : {}) },
  },
})

beforeEach(() => {
  executeBatch.mockClear()
  history.undo.mockClear()
  history.undoStack.length = 0
  revision.value = 7
  nav.activeCompositionId = null
  stored.compositionById = {}
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
})
afterEach(() => {
  post.mockRestore()
  setEditOpsLoader(null)
})

describe('NODARO_APPLY_OPS with a batch id', () => {
  it('a batch expecting an older revision applies nothing and answers revision_changed with the timeline', async () => {
    const apply = vi.fn()
    engineOf(apply)
    revision.value = 43

    await handleApplyOps(
      message('NODARO_APPLY_OPS', {
        requestId: 'r1',
        label: 'Tighten',
        ops: [{ op: 'split' }],
        batchId: 'b_1',
        agent: 'cutter',
        expectRevision: 41,
      }),
    )

    expect(apply).not.toHaveBeenCalled()
    expect(executeBatch).not.toHaveBeenCalled()
    expect(lastReply()).toEqual({
      type: 'FREECUT_OPS_RESULT',
      payload: {
        requestId: 'r1',
        ok: false,
        error: { message: 'The timeline changed since revision 41 (now 43). Nothing was applied.' },
        reason: 'revision_changed',
        revision: 43,
        timeline: expect.objectContaining({ fps: 30, durationInFrames: 120 }),
      },
    })
  })

  it("a change during placeMedia's prepare fails the guarded batch", async () => {
    const apply = vi.fn()
    engineOf(apply, async (op) => {
      revision.value += 1 // the person moved a clip while the file was read
      return op
    })

    await handleApplyOps(
      message('NODARO_APPLY_OPS', {
        requestId: 'r2',
        label: 'Add the logo',
        ops: [{ op: 'placeMedia', mediaId: 'm1' }],
        batchId: 'b_2',
        expectRevision: 7,
      }),
    )

    expect(apply).not.toHaveBeenCalled()
    expect(lastReply().payload).toMatchObject({
      ok: false,
      reason: 'revision_changed',
      revision: 8,
    })
  })

  it('a change while the batch waits for a drag to end fails the guarded batch', async () => {
    await waitUntilEditable() // starts watching the pointer
    const apply = vi.fn()
    engineOf(apply, async (op) => {
      // The person starts a drag while the file is read, and it changes the
      // timeline before they let go.
      pressPointer()
      setTimeout(() => {
        revision.value += 1
        releasePointer()
      }, 150)
      return op
    })

    await handleApplyOps(
      message('NODARO_APPLY_OPS', {
        requestId: 'r2b',
        label: 'Add the logo',
        ops: [{ op: 'placeMedia', mediaId: 'm1' }],
        batchId: 'b_2b',
        expectRevision: 7,
      }),
    )

    expect(apply).not.toHaveBeenCalled()
    expect(lastReply().payload).toMatchObject({
      ok: false,
      reason: 'revision_changed',
      revision: 8,
    })
  })

  it('a guarded batch on the revision it expects applies and answers the new revision', async () => {
    engineOf(() => {
      revision.value += 1
      return { id: 'x' }
    })

    await handleApplyOps(
      message('NODARO_APPLY_OPS', {
        requestId: 'r3',
        label: 'Cut',
        ops: [{ op: 'split' }],
        batchId: 'b_3',
        expectRevision: 7,
      }),
    )

    expect(lastReply().payload).toEqual({
      requestId: 'r3',
      ok: true,
      results: [{ id: 'x' }],
      recorded: true,
      timeline: expect.any(Object),
      revision: 8,
    })
  })

  it('a failing batch with batchId answers the fresh timeline and revision', async () => {
    engineOf((op) => {
      if (op.op === 'trimEnd') throw new Error('trimEnd requires `id` and `amount`')
      return {}
    })

    await handleApplyOps(
      message('NODARO_APPLY_OPS', {
        requestId: 'r4',
        label: 'Trim',
        ops: [{ op: 'split' }, { op: 'trimEnd' }],
        batchId: 'b_4',
      }),
    )

    expect(lastReply().payload).toEqual({
      requestId: 'r4',
      ok: false,
      error: { message: 'trimEnd requires `id` and `amount`', index: 1 },
      reason: 'op_failed',
      failedIndex: 1,
      revision: 7,
      timeline: expect.objectContaining({ fps: 30 }),
    })
  })

  it('a refusal that is neither carries the revision and timeline without a reason', async () => {
    await handleApplyOps(
      message('NODARO_APPLY_OPS', { requestId: 'r5', ops: [{ op: 'split' }], batchId: 'b_5' }),
    )

    expect(lastReply().payload).toEqual({
      requestId: 'r5',
      ok: false,
      error: { message: 'This editor cannot apply edit operations' },
      revision: 7,
      timeline: expect.any(Object),
    })
  })

  it("the batch's undo entry carries batchId and agent", async () => {
    engineOf(() => ({}))

    await handleApplyOps(
      message('NODARO_APPLY_OPS', {
        requestId: 'r6',
        label: 'Trim',
        ops: [{ op: 'trimEnd' }],
        batchId: 'b_6',
        agent: 'cutter',
      }),
    )

    expect(executeBatch.mock.calls[0]![0]).toEqual({
      type: 'APPLY_EDIT_OPS',
      payload: { count: 1, label: 'Trim', batchId: 'b_6', agent: 'cutter' },
    })
  })

  it('a request without batchId answers exactly as before', async () => {
    engineOf((op) => {
      if (op.op === 'bad') throw new Error('bad op')
      return {}
    })

    await handleApplyOps(
      message('NODARO_APPLY_OPS', { requestId: 'r7', label: 'Cut', ops: [{ op: 'split' }] }),
    )
    expect(Object.keys(lastReply().payload)).toEqual([
      'requestId',
      'ok',
      'results',
      'recorded',
      'timeline',
    ])
    expect(executeBatch.mock.calls[0]![0]).toEqual({
      type: 'APPLY_EDIT_OPS',
      payload: { count: 1, label: 'Cut' },
    })

    await handleApplyOps(message('NODARO_APPLY_OPS', { requestId: 'r8', ops: [{ op: 'bad' }] }))
    expect(lastReply().payload).toEqual({
      requestId: 'r8',
      ok: false,
      error: { message: 'bad op', index: 0 },
    })
  })

  it('an empty batchId is refused: nothing is applied', async () => {
    const apply = vi.fn(() => ({}))
    engineOf(apply)

    for (const batchId of ['', 5, null]) {
      await handleApplyOps(
        message('NODARO_APPLY_OPS', {
          requestId: 'r10',
          label: 'Cut',
          ops: [{ op: 'split' }],
          batchId,
        }),
      )
      expect(lastReply().payload).toEqual({
        requestId: 'r10',
        ok: false,
        error: { message: 'batchId must be a string of at least one character' },
      })
    }
    expect(apply).not.toHaveBeenCalled()
    expect(executeBatch).not.toHaveBeenCalled()

    await handleApplyOps(
      message('NODARO_APPLY_OPS', { requestId: 'r11', ops: [{ op: 1 }], batchId: '' }),
    )
    expect(lastReply().payload).toEqual({
      requestId: 'r11',
      ok: false,
      error: { message: 'Every operation needs an op name', index: 0 },
    })
  })

  it('expectRevision is honoured without a batch id, in the answer parents know', async () => {
    const apply = vi.fn()
    engineOf(apply)

    await handleApplyOps(
      message('NODARO_APPLY_OPS', { requestId: 'r9', ops: [{ op: 'split' }], expectRevision: 3 }),
    )

    expect(apply).not.toHaveBeenCalled()
    expect(lastReply().payload).toEqual({
      requestId: 'r9',
      ok: false,
      error: { message: 'The timeline changed since revision 3 (now 7). Nothing was applied.' },
    })
  })
})

describe('NODARO_UNDO_EDIT with a batch id', () => {
  it('undo by batchId undoes the top entry and answers the revision', async () => {
    history.undoStack.push(batchEntry('Trim', 'b_1', 'cutter'))
    history.undo.mockImplementation(() => {
      revision.value += 1
    })

    await handleUndoEdit(message('NODARO_UNDO_EDIT', { requestId: 'u1', batchId: 'b_1' }))

    expect(history.undo).toHaveBeenCalledTimes(1)
    expect(lastReply()).toEqual({
      type: 'FREECUT_UNDO_RESULT',
      payload: { requestId: 'u1', undone: true, timeline: expect.any(Object), revision: 8 },
    })
  })

  it('undo by batchId waits until the person lets go of a drag', async () => {
    await waitUntilEditable() // starts watching the pointer
    history.undoStack.push(batchEntry('Trim', 'b_1', 'cutter'))
    pressPointer()

    const undoing = handleUndoEdit(message('NODARO_UNDO_EDIT', { requestId: 'u0', batchId: 'b_1' }))
    await tick(250)
    expect(history.undo).not.toHaveBeenCalled()

    releasePointer()
    await undoing
    expect(history.undo).toHaveBeenCalledTimes(1)
    expect(lastReply().payload).toMatchObject({ requestId: 'u0', undone: true })
  })

  it('undo by batchId refuses when another entry is on top and names it', async () => {
    history.undoStack.push(batchEntry('Trim', 'b_1', 'cutter'), { command: { type: 'MOVE_ITEM' } })

    await handleUndoEdit(message('NODARO_UNDO_EDIT', { requestId: 'u2', batchId: 'b_1' }))

    expect(history.undo).not.toHaveBeenCalled()
    expect(lastReply().payload).toEqual({
      requestId: 'u2',
      undone: false,
      reason: 'not_on_top',
      top: { label: 'Label of MOVE_ITEM' },
      timeline: expect.any(Object),
      revision: 7,
    })

    history.undoStack.push(batchEntry('Music', 'b_9', 'scorer'))
    await handleUndoEdit(message('NODARO_UNDO_EDIT', { requestId: 'u3', batchId: 'b_1' }))
    expect(lastReply().payload).toMatchObject({
      reason: 'not_on_top',
      top: { label: 'Music', batchId: 'b_9', agent: 'scorer' },
    })
  })

  it('undo by batchId with an empty stack answers nothing_to_undo', async () => {
    await handleUndoEdit(message('NODARO_UNDO_EDIT', { requestId: 'u4', batchId: 'b_1' }))

    expect(history.undo).not.toHaveBeenCalled()
    expect(lastReply().payload).toEqual({
      requestId: 'u4',
      undone: false,
      reason: 'nothing_to_undo',
      timeline: expect.any(Object),
      revision: 7,
    })
  })

  it('an empty batchId is refused: nothing is undone, not even a parent edit on top', async () => {
    history.undoStack.push(batchEntry('Captions'))

    for (const batchId of ['', 5, null]) {
      await handleUndoEdit(message('NODARO_UNDO_EDIT', { requestId: 'u6', batchId }))
      expect(lastReply().payload).toEqual({
        requestId: 'u6',
        undone: false,
        error: 'batchId must be a string of at least one character',
        timeline: expect.any(Object),
        revision: 7,
      })
    }
    expect(history.undo).not.toHaveBeenCalled()
  })

  it('label undo is unchanged', async () => {
    history.undoStack.push(batchEntry('Captions', 'b_1', 'cutter'))

    await handleUndoEdit(message('NODARO_UNDO_EDIT', { requestId: 'u5', label: 'Captions' }))

    expect(history.undo).toHaveBeenCalledTimes(1)
    expect(Object.keys(lastReply().payload)).toEqual(['requestId', 'undone', 'timeline'])
    expect(lastReply().payload).toMatchObject({ undone: true })
  })
})

describe('NODARO_GET_TIMELINE', () => {
  it('the timeline answers the catalogue only when asked', async () => {
    const catalog = [{ op: 'split', fields: 'id, frame', does: 'Splits an item.' }]
    setEditOpsLoader(async () => ({ prepare: async (op) => op, apply: () => null, catalog }))

    await handleGetTimeline(
      message('NODARO_GET_TIMELINE', { requestId: 't3', withOperations: true }),
    )
    expect(lastReply().payload).toMatchObject({ revision: 7, operations: catalog })

    await handleGetTimeline(
      message('NODARO_GET_TIMELINE', { requestId: 't4', withOperations: false }),
    )
    expect(lastReply().payload).not.toHaveProperty('operations')

    await handleGetTimeline(message('NODARO_GET_TIMELINE', { requestId: 't5' }))
    expect(Object.keys(lastReply().payload)).toEqual(['requestId', 'timeline'])
  })

  it('withOperations: true says so when the operations cannot load', async () => {
    setEditOpsLoader(async () => {
      throw new Error('chunk failed')
    })

    await handleGetTimeline(
      message('NODARO_GET_TIMELINE', { requestId: 't6', withOperations: true }),
    )

    expect(lastReply().payload).toMatchObject({
      revision: 7,
      operations: null,
      operationsError: 'The edit operations could not load: chunk failed',
    })
  })

  it('the extended answer names the timeline it read: null for Main, else its id', async () => {
    await handleGetTimeline(
      message('NODARO_GET_TIMELINE', { requestId: 't7', withOperations: false }),
    )
    expect(lastReply().payload).toMatchObject({ sequenceId: null })

    nav.activeCompositionId = 'compound-1'
    await handleGetTimeline(
      message('NODARO_GET_TIMELINE', { requestId: 't8', withOperations: false }),
    )
    expect(lastReply().payload).toMatchObject({ sequenceId: 'compound-1' })
  })

  it('a layer composition answers the length it was given, as frames draw it, only to the new fields', async () => {
    nav.activeCompositionId = 'layers-1'
    stored.compositionById = {
      'layers-1': { editorKind: 'composite-2d', durationInFrames: 300, width: 1920, height: 1080 },
    }

    // The items end at 120.
    await handleGetTimeline(message('NODARO_GET_TIMELINE', { requestId: 't9' }))
    expect(lastReply().payload.timeline).toMatchObject({ durationInFrames: 120 })

    await handleGetTimeline(
      message('NODARO_GET_TIMELINE', { requestId: 't10', withOperations: false }),
    )
    expect(lastReply().payload.timeline).toMatchObject({ durationInFrames: 300 })

    engineOf(() => ({}))
    await handleApplyOps(
      message('NODARO_APPLY_OPS', { requestId: 'r12', ops: [{ op: 'split' }], batchId: 'b_9' }),
    )
    expect(lastReply().payload.timeline).toMatchObject({ durationInFrames: 300 })
    await handleApplyOps(message('NODARO_APPLY_OPS', { requestId: 'r13', ops: [{ op: 'split' }] }))
    expect(lastReply().payload.timeline).toMatchObject({ durationInFrames: 120 })

    // A compound clip opened for editing ends where its items end.
    nav.activeCompositionId = 'compound-1'
    stored.compositionById = {
      'compound-1': { durationInFrames: 300, width: 1920, height: 1080 },
    }
    await handleGetTimeline(
      message('NODARO_GET_TIMELINE', { requestId: 't11', withOperations: false }),
    )
    expect(lastReply().payload.timeline).toMatchObject({ durationInFrames: 120 })
  })

  it('a request without withOperations answers exactly as before', async () => {
    await handleGetTimeline(message('NODARO_GET_TIMELINE', { requestId: 't1' }))

    expect(Object.keys(lastReply().payload)).toEqual(['requestId', 'timeline'])
  })

  it('recentBatches lists the newest ten entries of the active stack', async () => {
    for (let n = 1; n <= 11; n += 1)
      history.undoStack.push(batchEntry(`Edit ${n}`, `b_${n}`, 'cutter'))
    history.undoStack.push({ command: { type: 'MOVE_ITEM' } })

    await handleGetTimeline(
      message('NODARO_GET_TIMELINE', { requestId: 't2', withOperations: false }),
    )

    const { payload } = lastReply()
    expect(Object.keys(payload)).toEqual([
      'requestId',
      'timeline',
      'revision',
      'sequenceId',
      'recentBatches',
    ])
    expect(payload.revision).toBe(7)
    expect(payload.recentBatches).toEqual([
      { label: 'Label of MOVE_ITEM' },
      ...[11, 10, 9, 8, 7, 6, 5, 4, 3].map((n) => ({
        label: `Edit ${n}`,
        batchId: `b_${n}`,
        agent: 'cutter',
      })),
    ])
  })
})
