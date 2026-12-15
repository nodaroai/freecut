/**
 * The edit operations the embedded editor applies for its parent
 * (NODARO_APPLY_OPS, see `features/embedded/services/edit-ops-bridge.ts`).
 *
 * It lives in the app shell because it assembles features, which only a
 * composition root may do (`check:layer-boundaries`): the headless operations
 * engine, the timeline's range removal and the transcript caption builders.
 * The shell loads it on first use, so the editor's first paint does not carry it.
 *
 * Besides every headless operation (`src/headless/edit-ops.ts`), it answers the
 * operations in `./embedded-ops/`, each built from the editor's own actions so
 * it lands exactly as the matching UI action does (each module documents its
 * operations' fields):
 * - media time: `removeSourceRanges`, `addTranscriptCaptions`;
 * - placing files: `placeMedia`, `placeAudio`, `fitItem`, `replaceMedia`;
 * - the project: `setCanvas`, `addMarkers`, `removeMarkers`;
 * - timeline tabs: `createSequence`, `removeSequence`;
 * - color: `applyLook`, `removeEffects`, `blurItems`;
 * - `removeItems`: exactly the items named, never the items linked to them;
 * - `duplicateItems`, `splitItems`: a silent copy of clips, and clips split at frames;
 * - `addItem`, `updateItem`: the headless engine's, with their media held to
 *   Media (`./embedded-ops/item-sources.ts`).
 *
 * Every operation is read whole when it is prepared and again when it is
 * applied (`assertNoAddresses`): no source field and no address anywhere in
 * it, whatever calls the engine.
 *
 * Every operation it runs has one line in `./embedded-ops/catalog.ts`, which a
 * parent reads with NODARO_GET_TIMELINE { withOperations: true }: add a line
 * there with each new operation (the type check fails without one).
 */
import type { EditOp, EditOpEngine } from '@/features/embedded/services/edit-ops-bridge'
import { useSettingsStore } from '@/features/settings/stores/settings-store'
import { applyOp } from '@/headless/edit-ops'
import { setEditCanvas, type EditOp as HeadlessEditOp } from '@/headless/edit-op-support'
import { applyAddMarkers, applyRemoveMarkers, applySetCanvas } from './embedded-ops/canvas-markers'
import { applyAddTranscriptCaptions } from './embedded-ops/captions'
import { applyDuplicateItems } from './embedded-ops/duplicate-items'
import { applyApplyLook, applyBlurItems, applyRemoveEffects } from './embedded-ops/looks'
import { applyPlaceAudio, preparePlaceAudio } from './embedded-ops/place-audio'
import {
  assertNoAddresses,
  checkedAddItem,
  checkedUpdateItem,
  prepareAddItem,
  prepareUpdateItem,
} from './embedded-ops/item-sources'
import { startMediaBatch } from './embedded-ops/media-prep'
import { applyFitItem, applyPlaceMedia, preparePlaceMedia } from './embedded-ops/place-media'
import { applyRemoveItems } from './embedded-ops/remove-items'
import { applyReplaceMedia, prepareReplaceMedia } from './embedded-ops/replace-media'
import {
  applyCreateSequence,
  applyRemoveSequence,
  prepareCreateSequence,
} from './embedded-ops/sequences'
import { OPERATION_CATALOG } from './embedded-ops/catalog'
import { applySplitItems } from './embedded-ops/split-items'
import { applyRemoveSourceRanges } from './embedded-ops/source-ranges'
import { projectCanvas } from './embedded-ops/timeline-context'

interface ForkOperation {
  prepare?: (op: EditOp) => Promise<EditOp>
  apply: (op: EditOp) => unknown
}

const OPERATIONS = {
  removeSourceRanges: { apply: applyRemoveSourceRanges },
  removeItems: { apply: applyRemoveItems },
  duplicateItems: { apply: applyDuplicateItems },
  splitItems: { apply: applySplitItems },
  addTranscriptCaptions: { apply: applyAddTranscriptCaptions },
  placeAudio: { prepare: preparePlaceAudio, apply: applyPlaceAudio },
  placeMedia: { prepare: preparePlaceMedia, apply: applyPlaceMedia },
  fitItem: { apply: applyFitItem },
  replaceMedia: { prepare: prepareReplaceMedia, apply: applyReplaceMedia },
  setCanvas: { apply: applySetCanvas },
  addMarkers: { apply: applyAddMarkers },
  removeMarkers: { apply: applyRemoveMarkers },
  createSequence: { prepare: prepareCreateSequence, apply: applyCreateSequence },
  removeSequence: { apply: applyRemoveSequence },
  applyLook: { apply: applyApplyLook },
  removeEffects: { apply: applyRemoveEffects },
  blurItems: { apply: applyBlurItems },
  addItem: { prepare: prepareAddItem, apply: (op) => applyHeadless(checkedAddItem(op)) },
  updateItem: { prepare: prepareUpdateItem, apply: (op) => applyHeadless(checkedUpdateItem(op)) },
} satisfies Record<string, ForkOperation>

/** The operations the fork adds to the headless engine's (or answers its own way). */
export type ForkOperationName = keyof typeof OPERATIONS

/**
 * A parent's edit can be many undo entries (a cut each, a file each), and it
 * undoes them all by label later. The history must hold them: an entry that
 * falls off the end can never be undone. So the history keeps at least this
 * many entries while a parent edits (a person's own higher setting stands).
 */
const PARENT_EDIT_HISTORY = 200

function keepHistoryRoom(): void {
  const settings = useSettingsStore.getState()
  if (settings.maxUndoHistory < PARENT_EDIT_HISTORY) {
    useSettingsStore.setState({ maxUndoHistory: PARENT_EDIT_HISTORY })
  }
}

const operationFor = (op: EditOp): ForkOperation | undefined =>
  Object.hasOwn(OPERATIONS, op.op)
    ? (OPERATIONS as Record<string, ForkOperation>)[op.op]
    : undefined

/** Every other operation goes to the headless engine, pointed at the open project's canvas. */
function applyHeadless(op: EditOp): unknown {
  const metadata = projectCanvas()
  setEditCanvas({ width: metadata.width, height: metadata.height, fps: metadata.fps })
  return applyOp(op as HeadlessEditOp)
}

export const embeddedEditOpEngine: EditOpEngine = {
  startBatch: startMediaBatch,
  prepare: async (op) => {
    assertNoAddresses(op)
    const prepare = operationFor(op)?.prepare
    return prepare ? prepare(op) : op
  },
  apply: (op) => {
    assertNoAddresses(op)
    keepHistoryRoom()
    const operation = operationFor(op)
    return operation ? operation.apply(op) : applyHeadless(op)
  },
  catalog: OPERATION_CATALOG,
}
