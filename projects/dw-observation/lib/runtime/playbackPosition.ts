import type { UnifiedRunWorkspaceModel } from "./unifiedRuntime";
import type { ProjectionEvent } from "../live";

// A publisher sequence is not a zero-based step index. A gate-only frame may
// have no active node. Keep simulated playback on its existing cursor contract.
export function activeStepIndex(model: UnifiedRunWorkspaceModel, cursor: number) {
  if (model.mode === "SIMULATED") return model.currentSequence ?? cursor;
  if (model.observedOrdinal === undefined) return cursor;
  return model.orderedSteps.findIndex(step => step.ordinal === model.observedOrdinal);
}

// Expose the positions needed by Next/Previous without projecting future state.
export function navigationOrdinals(events: ProjectionEvent[]): number[] {
  const positions: number[] = [];
  for (const event of events) {
    const n = event.projection_ordinal;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 ||
        (positions.length && positions[positions.length - 1] >= n)) return [];
    positions.push(n);
  }
  return positions;
}
