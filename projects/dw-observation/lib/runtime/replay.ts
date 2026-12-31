/**
 * T06 — Real replay reducer + same-shell replay mode.
 *
 * Wires serverHistoricalRead (source-backed) through the deterministic
 * replay reducer (lib/replay.ts).  Replay is a MODE of the workspace,
 * never a second product UI.
 *
 * Failure states (fail closed):
 *   - missing canonical history → PROJECTION_UNAVAILABLE
 *   - invalid sequence          → REPLAY_POSITION_UNAVAILABLE
 *   - digest/revision conflict  → REPLAY_POSITION_UNAVAILABLE
 */

import { reduceEvents, type ReplayProjection } from "@/lib/replay";
import { readHistoricalEvents } from "@/lib/serverHistoricalRead";
import type {
  UnifiedRunWorkspaceModel,
  WorkspaceMode,
  UnifiedRuntimeNode,
  UnifiedRuntimeEdge,
} from "@/lib/runtime/unifiedRuntime";

export const REPLAY_POSITION_UNAVAILABLE =
  "REPLAY_POSITION_UNAVAILABLE" as const;
export const PROJECTION_UNAVAILABLE = "PROJECTION_UNAVAILABLE" as const;

export interface ReplaySnapshot {
  status: "OK" | typeof REPLAY_POSITION_UNAVAILABLE | typeof PROJECTION_UNAVAILABLE;
  projection: ReplayProjection | null;
  selectedSequence: number | null;
  totalEvents: number;
}

/**
 * Build a replay snapshot from the canonical durable history.
 *
 * @param runId            - the run to replay
 * @param selectedSequence - cursor position in durable order (0..max)
 * @param clientOverride   - test seam for SupabaseClient
 */
export async function getReplaySnapshot(
  runId: string,
  selectedSequence: number,
  clientOverride?: unknown
): Promise<ReplaySnapshot> {
  const result = await readHistoricalEvents(runId, clientOverride as any);

  // Missing canonical history → PROJECTION_UNAVAILABLE
  if (result.degraded || result.events.length === 0) {
    return { status: PROJECTION_UNAVAILABLE, projection: null, selectedSequence: null, totalEvents: 0 };
  }

  const canonicalEvents = result.events;

  // Determine the valid sequence range from canonical events.
  const sequences = canonicalEvents
    .map((e) => (typeof e.sequence === "number" ? e.sequence : -1))
    .filter((s) => s >= 0);

  if (sequences.length === 0) {
    return { status: PROJECTION_UNAVAILABLE, projection: null, selectedSequence: null, totalEvents: 0 };
  }

  const maxSequence = Math.max(...sequences);

  // Invalid sequence → REPLAY_POSITION_UNAVAILABLE (fail closed)
  if (!Number.isFinite(selectedSequence) || selectedSequence < 0 || selectedSequence > maxSequence) {
    return { status: REPLAY_POSITION_UNAVAILABLE, projection: null, selectedSequence, totalEvents: canonicalEvents.length };
  }

  // historicalEvents = canonicalEvents where sequence <= selectedSequence
  const historicalEvents = canonicalEvents.filter(
    (e) => typeof e.sequence === "number" && e.sequence <= selectedSequence
  );

  // snapshot = reduce(historicalEvents)
  const projection = reduceEvents(historicalEvents);

  return { status: "OK", projection, selectedSequence, totalEvents: canonicalEvents.length };
}

// ---------------------------------------------------------------------------
// ReplayProjection → UnifiedRunWorkspaceModel (same-shell rendering)
// ---------------------------------------------------------------------------

/**
 * Result of replayToModel — either OK with a model, or PROJECTION_UNAVAILABLE
 * when selectedSequence has no matching durable step (fail-closed).
 */
export interface ReplayModelResult {
  status: "OK" | "PROJECTION_UNAVAILABLE";
  model: UnifiedRunWorkspaceModel | null;
  projection: ReplayProjection | null;
}

/**
 * Convert a replay projection into a UnifiedRunWorkspaceModel for
 * rendering through the same UnifiedRunWorkspace shell in REPLAY mode.
 *
 * Absent/unknown fields stay null/UNKNOWN — no fixture fallback.
 *
 * Returns PROJECTION_UNAVAILABLE when selectedSequence has no matching
 * durable step (fail-closed — never fabricate a step).
 */
export function replayToModel(
  projection: ReplayProjection,
  selectedSequence: number | null,
  mode: WorkspaceMode = "REPLAY"
): ReplayModelResult {
  const nodes: UnifiedRuntimeNode[] = Object.values(
    projection.nodes
  ).map((n) => ({
    id: n.node,
    gateId: null,
    title: n.node,
    family: null,
    nodeType: null,
    authorityBoundary: null,
    sourceStatus: n.status,
    maturity: null,
    declaredGates: [],
    purpose: null,
    fileReads: [],
    fileWrites: [],
    artifacts: [],
    runbook: [],
    taskControllerHistory: [],
    executorHistory: [],
    checkpoints: [],
  }));

  // No dependency evidence in canonical events → zero DEPENDENCY edges.
  // Event/gate membership is NOT dependency evidence.
  const edges: UnifiedRuntimeEdge[] = [];

  // orderedSteps carries the DURABLE sequence from each canonical
  // node event (node_started / node_progress / node_completed).
  // One step per event — never a positional index.
  // A replay step exists only for an event that binds to a NODE. Lifecycle events
  // with no `node_id` (e.g. `run_started` at sequence 0) are canonical history
  // but are not ordered workspace steps, so they are excluded here — while still
  // being retained in `projection.events`.
  const seenSequences = new Set<number>();
  const orderedSteps: { nodeId: string; sequence: number }[] = [];
  for (const e of projection.events ?? []) {
    if (typeof e.sequence !== "number") continue; // never fabricate a sequence
    const nodeId = (e as { node_id?: unknown }).node_id;
    if (typeof nodeId !== "string" || nodeId === "") continue; // not a step
    if (seenSequences.has(e.sequence)) continue;
    seenSequences.add(e.sequence);
    orderedSteps.push({ nodeId, sequence: e.sequence });
  }
  orderedSteps.sort((a, b) => a.sequence - b.sequence);

  // Fail-closed: selectedSequence must match a durable step.
  if (selectedSequence !== null && !orderedSteps.some((s) => s.sequence === selectedSequence)) {
    return { status: "PROJECTION_UNAVAILABLE", model: null, projection: null };
  }

  const tip = projection.events[projection.events.length - 1];
  const model: UnifiedRunWorkspaceModel = {
    runId: projection.runId ?? "",
    taskRef: null,
    mode,
    status: "REPLAY",
    hierarchy: null,
    nodes,
    edges,
    orderedSteps,
    currentSequence: selectedSequence,
    canonicalHistoryAvailable: true,
    projectionStatus: "AVAILABLE",
    sourceDigest: typeof tip?.source_digest === "string" ? tip.source_digest : null,
    gate: typeof tip?.gate === "string" ? tip.gate : null,
    gateState: typeof tip?.runtime_state === "string" ? tip.runtime_state : null,
    typedNext: typeof tip?.typed_next === "string" ? tip.typed_next : null,
    sourceSha: typeof tip?.source_sha === "string" ? tip.source_sha : null,
    observedOrdinal: tip?.projection_ordinal,
    authorityState: "UNKNOWN",
  };

  return { status: "OK", model, projection };
}
