import { useCompositionsStore } from '../deps/timeline-contract'

/**
 * How long the timeline `compositionId` names (null for Main) is, given where
 * its live items end. A layer composition keeps the length it was given (where
 * its items end when it has none, as export reads it); Main, a sequence and a
 * compound clip end where their items end. FREECUT_FRAMES draws to this
 * length, and the timeline answered to an agent request reports it.
 */
export function timelineLength(compositionId: string | null, itemsEnd: number): number {
  const stored =
    compositionId === null
      ? undefined
      : useCompositionsStore.getState().compositionById[compositionId]
  return stored?.editorKind === 'composite-2d' ? stored.durationInFrames || itemsEnd : itemsEnd
}
