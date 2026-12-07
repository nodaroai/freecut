import { formatTimelineCommandLabel, useTimelineCommandStore } from '../deps/timeline-contract'

/**
 * The undo history as a parent that runs agents sees it. Each edit request it
 * sent with a `batchId` carries that id and its `agent` in its undo entry, so
 * it can tell its own batches from the person's edits and undo one batch by
 * its id (NODARO_UNDO_EDIT { batchId }).
 */

/** The command type of an edit request a parent sent. */
export const PARENT_EDIT_COMMAND = 'APPLY_EDIT_OPS'

/** How many of the newest history entries FREECUT_TIMELINE.recentBatches lists. */
const RECENT_BATCHES = 10

/** One undo entry: its label, and the batch id and agent when a parent's agent made it. */
export interface HistoryEntryView {
  label: string
  batchId?: string
  agent?: string
}

type Command = ReturnType<typeof useTimelineCommandStore.getState>['undoStack'][number]['command']

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined

/** An entry with no batch id or agent is the person's own edit (or a parent's without them). */
function describeCommand(command: Command): HistoryEntryView {
  if (command.type !== PARENT_EDIT_COMMAND) return { label: formatTimelineCommandLabel(command) }
  const payload = command.payload ?? {}
  const batchId = text(payload.batchId)
  const agent = text(payload.agent)
  return {
    label: text(payload.label) ?? formatTimelineCommandLabel(command),
    ...(batchId ? { batchId } : {}),
    ...(agent ? { agent } : {}),
  }
}

/** The newest entries of the open tab's undo history, newest first. */
export function recentBatches(): HistoryEntryView[] {
  const { undoStack } = useTimelineCommandStore.getState()
  return undoStack
    .slice(-RECENT_BATCHES)
    .reverse()
    .map((entry) => describeCommand(entry.command))
}

export type BatchUndo =
  | { undone: true }
  | { undone: false; reason: 'nothing_to_undo' }
  | { undone: false; reason: 'not_on_top'; top: HistoryEntryView }

/**
 * Undo the batch `batchId`, but only while it is the newest entry of the open
 * tab's history: anything done after it (the person's edit, another agent's
 * batch) is never undone with it, and an older batch is never undone around it.
 */
export function undoBatch(batchId: string): BatchUndo {
  const history = useTimelineCommandStore.getState()
  const top = history.undoStack.at(-1)?.command
  if (!top) return { undone: false, reason: 'nothing_to_undo' }
  const view = describeCommand(top)
  if (top.type !== PARENT_EDIT_COMMAND || view.batchId !== batchId) {
    return { undone: false, reason: 'not_on_top', top: view }
  }
  history.undo()
  return { undone: true }
}
