import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TimelineItem, TimelineTrack } from '@/types/timeline'

// A reloaded editor tab rejoins its agent's session, so a revision the agent
// read before the reload must not pass `expectRevision` afterwards: the
// timeline it describes may be gone. Nothing primes the counter here. A reload
// is a fresh bridge and revision counter (re-imported); the stores are loaded
// once and handed to every load, standing in for the reloaded project's.
import * as timelineContract from '../deps/timeline-contract'
import * as projectsContract from '../deps/projects-contract'
import * as playback from '@/shared/state/playback'

const { useItemsStore, useTimelineSettingsStore } = timelineContract
const { useProjectStore } = projectsContract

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

/** One page load of the editor, with the project's timeline open. */
async function loadEditor() {
  vi.resetModules()
  vi.doMock('../deps/timeline-contract', () => timelineContract)
  vi.doMock('../deps/projects-contract', () => projectsContract)
  vi.doMock('@/shared/state/playback', () => playback)
  const bridge = await import('./edit-ops-bridge')
  useProjectStore.setState({
    currentProject: { id: 'p1', name: 'Cut', metadata: { width: 1920, height: 1080, fps: 30 } },
  } as never)
  useTimelineSettingsStore.setState({ isTimelineLoading: false })
  useItemsStore.getState().setTracks([track] as unknown as TimelineTrack[])
  useItemsStore.getState().setItems([clip('a')] as unknown as TimelineItem[])
  const apply = vi.fn(() => ({}))
  bridge.setEditOpsLoader(async () => ({ prepare: async (op) => op, apply }))
  return { bridge, apply }
}

const ORIGIN = 'http://localhost:5173'
const message = (type: string, payload: Record<string, unknown>) =>
  new MessageEvent('message', { data: { type, payload }, origin: ORIGIN })

let post: ReturnType<typeof vi.spyOn>
const lastReply = () =>
  (post.mock.calls.at(-1) as [{ type: string; payload: Record<string, unknown> }])[0]

async function readRevision(bridge: Awaited<ReturnType<typeof loadEditor>>['bridge']) {
  await bridge.handleGetTimeline(
    message('NODARO_GET_TIMELINE', { requestId: 'read', withOperations: false }),
  )
  return lastReply().payload.revision as number
}

afterEach(() => post?.mockRestore())

describe('the revision across a reload', () => {
  it("refuses a batch guarded by a revision read before the reload, after the person's edit", async () => {
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const before = await loadEditor()
    const seen = await readRevision(before.bridge)

    const after = await loadEditor() // the tab reloads and rejoins
    useItemsStore.getState().setItems([clip('a'), clip('b', 30)] as unknown as TimelineItem[])
    await after.bridge.handleApplyOps(
      message('NODARO_APPLY_OPS', {
        requestId: 'stale',
        ops: [{ op: 'split' }],
        expectRevision: seen,
        batchId: 'b_1',
      }),
    )

    expect(after.apply).not.toHaveBeenCalled()
    expect(lastReply().payload).toMatchObject({ ok: false, reason: 'revision_changed' })
  })

  it('a stale revision is refused even when nothing was edited since the reload', async () => {
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const before = await loadEditor()
    const seen = await readRevision(before.bridge)

    const after = await loadEditor()
    await after.bridge.handleApplyOps(
      message('NODARO_APPLY_OPS', {
        requestId: 'stale',
        ops: [{ op: 'split' }],
        expectRevision: seen,
        batchId: 'b_1',
      }),
    )

    expect(after.apply).not.toHaveBeenCalled()
    expect(lastReply().payload).toMatchObject({ ok: false, reason: 'revision_changed' })
  })

  it('a revision read after the reload guards the next batch as usual', async () => {
    post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    await loadEditor()
    const after = await loadEditor()
    useItemsStore.getState().setItems([clip('a'), clip('b', 30)] as unknown as TimelineItem[])
    const seen = await readRevision(after.bridge)

    await after.bridge.handleApplyOps(
      message('NODARO_APPLY_OPS', {
        requestId: 'fresh',
        ops: [{ op: 'split' }],
        expectRevision: seen,
        batchId: 'b_2',
      }),
    )

    expect(after.apply).toHaveBeenCalledTimes(1)
    expect(lastReply().payload).toMatchObject({ ok: true })
  })
})
