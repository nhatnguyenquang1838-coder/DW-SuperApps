import type { UnifiedRunWorkspaceModel } from "./unifiedRuntime";
import type { ProjectionSyncStatus } from "../dwo/qualificationProjection";

export function workspaceSync(
  model: UnifiedRunWorkspaceModel, subscribed: boolean, requiredOrdinal: number
): ProjectionSyncStatus {
  if (!subscribed || model.projectionSyncState === "DEGRADED" || model.projectionStatus !== "AVAILABLE") return "DEGRADED";
  if (!model.canonicalHistoryAvailable || !Number.isSafeInteger(model.observedOrdinal) ||
      (model.observedOrdinal ?? 0) < requiredOrdinal || model.projectionSyncState === "GAP") return "GAP";
  return "LIVE";
}
