/**
 * Unified runtime domain model — DWO v2 Penpot spec §5.
 *
 * Renderer-neutral model shared by real runtime data and simulations.
 * Pure TypeScript — no React import, no DOM access.
 */

import type { ProjectionSyncStatus } from "../dwo/qualificationProjection";

export type WorkspaceMode = "LIVE" | "REPLAY" | "SIMULATED";

export type RuntimeNodeState =
  | "DONE"
  | "ACTIVE"
  | "FUTURE"
  | "BLOCKED"
  | "WAITING"
  | "UNKNOWN";

export interface RuntimeRawEvidence {
  sourcePath: string;
  content: string;
  record: unknown;
  classification: { readonly kind: "raw"; readonly reason: "NO_CANONICAL_SOURCE_CONTRACT" };
}

export interface UnifiedRuntimeNode {
  id: string;
  gateId: string | null;
  /**
   * Declared gate state for this node (e.g. ACTIVE, WAITING, BLOCKED, PASSED,
   * FAILED, CANCELLED, SUPERSEDED). Fixture-sourced; `null` when the source
   * declares no gate. Absent (undefined) means "not carried by this source".
   */
  gateState?: string | null;
  title: string;
  family: string | null;
  nodeType: string | null;
  authorityBoundary: string | null;
  sourceStatus: string | null;
  maturity: string | null;
  declaredGates: string[];
  purpose: string | null;
  fileReads: string[];
  fileWrites: string[];
  artifacts: string[];
  runbook: string[];
  taskControllerHistory: unknown[];
  executorHistory: unknown[];
  checkpoints: unknown[];
  /** Full source bytes retained without unsupported semantic classification. */
  rawEvidence?: RuntimeRawEvidence[];
}

export interface UnifiedRuntimeEdge {
  id: string;
  source: string;
  target: string;
  kind: "DEPENDENCY" | "ROUTE" | "FANOUT";
  state: "SATISFIED" | "BLOCKING" | "UNKNOWN";
}

export interface RunDependency {
  runId: string;
  prerequisiteRunId: string;
}

export interface UnifiedRunWorkspaceModel {
  runId: string;
  taskRef: string | null;
  relationRevisionId?: string;
  relationDependencies?: RunDependency[] | null;
  mode: WorkspaceMode;
  status: string;
  /** Reducer-derived facts; catalog values never populate observed state. */
  gate?: string | null;
  gateState?: string | null;
  sourceTerminalMarker?: "CANCELLED" | "SUPERSEDED" | null;
  sourceProfile?: string;
  syncState?: string;
  semanticQualification?: string;
  authorityState?: string;
  anomalyCount?: number | "UNKNOWN";
  hierarchy: unknown;
  nodes: UnifiedRuntimeNode[];
  edges: UnifiedRuntimeEdge[];
  orderedSteps: Array<{ nodeId: string; sequence: number; ordinal?: number }>;
  observedOrdinal?: number;
  admissionDigest?: string;
  replayOrdinals?: number[];
  typedNext?: string | null;
  sourceSha?: string | null;
  currentSequence: number | null;
  canonicalHistoryAvailable: boolean;
  projectionStatus: string;
  projectionSyncState?: ProjectionSyncStatus;
  sourceDigest: string | null;
}
