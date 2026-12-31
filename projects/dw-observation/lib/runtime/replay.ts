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
import { navigationOrdinals } from "@/lib/runtime/playbackPosition";
import type { ProjectionEvent } from "@/lib/live";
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
  replayOrdinals?: number[];
}

/** Select a durable prefix. A sequence shared by multiple sources is ambiguous. */
export function replayPrefix(events: ProjectionEvent[], position: number, ordinal = true) {
  if (!Number.isSafeInteger(position) || position < 0) return null;
  const key = ordinal ? "projection_ordinal" : "sequence";
  const end = events.findIndex(event => event[key] === position);
  if (end < 0 || events.some((e, i) => i !== end && e[key] === position)) return null;
  const prefix = events.slice(0, end + 1);
  if (ordinal && prefix.some((e, i) => !Number.isSafeInteger(e.projection_ordinal) ||
    (i > 0 && e.projection_ordinal! <= prefix[i - 1].projection_ordinal!))) return null;
  return prefix;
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
  clientOverride?: unknown,
  byOrdinal = false,
): Promise<ReplaySnapshot> {
  const result = await readHistoricalEvents(runId, clientOverride as any);

  // Missing canonical history → PROJECTION_UNAVAILABLE
  if (result.degraded || result.events.length === 0) {
    return { status: PROJECTION_UNAVAILABLE, projection: null, selectedSequence: null, totalEvents: 0 };
  }

  const canonicalEvents = result.events;

  const prefix = replayPrefix(canonicalEvents, selectedSequence, byOrdinal);
  if (!prefix) {
    return { status: "REPLAY_POSITION_UNAVAILABLE", projection: null, selectedSequence, totalEvents: canonicalEvents.length };
  }
  return { status: "OK", projection: reduceEvents(prefix), replayOrdinals: navigationOrdinals(canonicalEvents),
    selectedSequence: prefix[prefix.length - 1].sequence ?? null, totalEvents: canonicalEvents.length };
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
  const orderedSteps: UnifiedRunWorkspaceModel["orderedSteps"] = [];
  for (const e of projection.events ?? []) {
    if (typeof e.sequence !== "number") continue; // never fabricate a sequence
    const nodeId = (e as { node_id?: unknown }).node_id;
    if (typeof nodeId !== "string" || nodeId === "") continue; // not a step
    orderedSteps.push({ nodeId, sequence: e.sequence, ordinal: e.projection_ordinal });
  }

  // Native run-level transitions can have no node.
  const tip = projection.events[projection.events.length - 1];
  const native = projection.events.slice().reverse().find(event => event.source_system === "gwc");
  const source = native ?? tip;
  const gateOnly = tip?.source_system === "gwc" && tip.sequence === selectedSequence &&
    (tip.event_type === "RUN_CREATED" || tip.event_type === "RUN_STATE_CHANGED") && !!tip.gate;
  if (!gateOnly && selectedSequence !== null && !orderedSteps.some((s) => s.sequence === selectedSequence)) {
    return { status: "PROJECTION_UNAVAILABLE", model: null, projection: null };
  }

  const model: UnifiedRunWorkspaceModel = {
    runId: projection.runId ?? "",
    taskRef: null,
    mode,
    status: "REPLAY",
    hierarchy: null,
    nodes,
    edges,
    orderedSteps,
    currentSequence: native?.sequence ?? selectedSequence,
    canonicalHistoryAvailable: true,
    projectionStatus: "AVAILABLE",
    sourceDigest: typeof source?.source_digest === "string" ? source.source_digest : null,
    gate: typeof source?.gate === "string" ? source.gate : null,
    gateState: typeof source?.runtime_state === "string" ? source.runtime_state : null,
    typedNext: typeof source?.typed_next === "string" ? source.typed_next : null,
    sourceSha: typeof source?.source_sha === "string" ? source.source_sha : null,
    observedOrdinal: tip?.projection_ordinal,
    authorityState: "UNKNOWN",
  };

  return { status: "OK", model, projection };
}
