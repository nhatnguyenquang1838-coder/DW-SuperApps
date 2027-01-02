/**
 * Real runtime adapter — reads from the canonical server run path
 * (lib/serverRunRead.ts, lib/serverHistoricalRead.ts, lib/observatory.ts)
 * and maps the result to the UnifiedRunWorkspaceModel.
 *
 * If the canonical source cannot supply a field, leaves it null/UNKNOWN.
 * Does NOT fall back to fixtures.
 *
 * Pure TypeScript — no React import, no DOM access.
 */

import { navigationOrdinals } from "@/lib/runtime/playbackPosition";
import type {
  UnifiedRuntimeNode,
  UnifiedRuntimeEdge,
  UnifiedRunWorkspaceModel,
  WorkspaceMode,
} from "../unifiedRuntime";
import { readHistoricalEvents } from "@/lib/serverHistoricalRead";
import { UNKNOWN } from "@/lib/observatory";
import { readServerRunDetail, type ServerRunDetailResult } from "@/lib/serverRunRead";


// A lifecycle value never supplies a grant or denial.
function readLifecycle(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/**
 * Adapt server-side run data to the unified model.
 * When the server is unavailable, returns a fully-degraded model
 * with all fields null/UNKNOWN — no fixture fallback.
 */
export async function realRuntimeAdapter(
  runId: string,
  snapshot?: ServerRunDetailResult,
): Promise<UnifiedRunWorkspaceModel> {
  const detail = snapshot ?? await readServerRunDetail(runId);

  if (detail.degraded || !detail.run || detail.run.run_id !== runId) {
    return {
      runId,
      taskRef: null,
      mode: "LIVE" as WorkspaceMode,
      status: "UNKNOWN",
      hierarchy: null,
      nodes: [],
      edges: [],
      orderedSteps: [],
      currentSequence: null,
      canonicalHistoryAvailable: false,
      projectionStatus: "PROJECTION_UNAVAILABLE",
      projectionSyncState: "DEGRADED",
      sourceDigest: null,
    };
  }

  const nodes: UnifiedRuntimeNode[] = [];
  const edges: UnifiedRuntimeEdge[] = [];

  for (const gate of detail.gates) {
    const gateId = (gate.gate_id as string) ?? null;
    nodes.push({
      id: gateId ?? UNKNOWN,
      gateId,
      title: (gate.gate_label as string) ?? UNKNOWN,
      family: null,
      nodeType: null,
      authorityBoundary: (gate.boundary as string) ?? null,
      sourceStatus: readLifecycle(gate.state),
      gateState: readLifecycle(gate.state),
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
    });
  }

  for (const row of detail.nodes) {
    const nodeId = (row.node_id as string) ?? UNKNOWN;
    nodes.push({
      id: nodeId,
      gateId: (row.gate_id as string) ?? null,
      title: (row.label as string) ?? UNKNOWN,
      family: (row.family as string) ?? null,
      nodeType: null,
      authorityBoundary: (row.boundary as string) ?? null,
      sourceStatus: readLifecycle(row.state),
      gateState: readLifecycle(row.state),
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
    });
  }

  // --- Dependency edges: canonical evidence only ---
  // Event/gate membership is NOT dependency evidence.
  // If the source provides no dependency evidence, edges stay empty.
  // (No DEPENDENCY edges fabricated here — see task SCRUM-820 P3.)

  // One step per source event in DB order. Only materialized nodes can match.
  // Legacy readers may expose the canonical stream separately from the summary.
  const history = detail.events.length || !detail.canonicalHistoryAvailable
    ? {events: detail.events, degraded: false}
    : await readHistoricalEvents(runId);
  const nodeIds = new Set(detail.nodes.map(row => row.node_id));
  const legacyIds = new Set(nodes.map(n => n.id));
  const orderedSteps: UnifiedRunWorkspaceModel["orderedSteps"] = [];
  for (const evt of history.events) {
    if (evt.run_id !== runId || typeof evt.node_id !== "string" || !evt.node_id ||
        typeof evt.sequence !== "number" || !Number.isSafeInteger(evt.sequence)) continue;
    const scoped = runId + "::node::" + evt.node_id;
    const nodeId = evt.source_system === "gwc" && nodeIds.has(scoped) ? scoped : evt.node_id;
    if ((nodeIds.has(nodeId) || (evt.source_system !== "gwc" && legacyIds.has(nodeId))) && nodeId !== UNKNOWN) {
      orderedSteps.push({ nodeId, sequence: evt.sequence, ordinal: evt.projection_ordinal });
    }
  }

  // Cursor order spans publishers. Only the GWC stream owns the GWC fields.
  const stream = history.events.filter(event => event.run_id === runId);
  const tip = stream[stream.length - 1];
  const latest = stream.slice().reverse().find(event => event.source_system === "gwc");
  const payload = detail.run.payload as { last_source_sequence?: unknown } | null;
  const declared = payload?.last_source_sequence;
  // A page limit or a commit between the separate summary and event queries
  // can produce a mixed snapshot. Keep the gap visible until the next read.
  const drift = declared !== undefined && declared !== latest?.sequence;
  const inconsistent = drift || stream.length !== history.events.length;
  return {
    runId,
    authorityState: "UNKNOWN",
    taskRef: null,
    mode: "LIVE" as WorkspaceMode,
    status: readLifecycle(detail.run.status) ?? UNKNOWN,
    gate: readLifecycle(latest?.gate),
    gateState: readLifecycle(latest?.runtime_state),
    typedNext: readLifecycle(latest?.typed_next),
    sourceSha: readLifecycle(latest?.source_sha),
    hierarchy: null,
    nodes,
    edges,
    orderedSteps,
    currentSequence: latest?.source_system === "gwc" ? latest.sequence ?? null : null,
    canonicalHistoryAvailable: detail.canonicalHistoryAvailable,
    projectionStatus: detail.projectionStatus,
    // A server snapshot has no transport readiness evidence.
    projectionSyncState: history.degraded ? "DEGRADED" : inconsistent || !tip ? "GAP" : "SYNCING",
    admissionDigest: detail.admissionDigest,
    observedOrdinal: tip?.projection_ordinal,
    replayOrdinals: navigationOrdinals(stream),
    sourceDigest: readLifecycle((latest ?? tip)?.source_digest),
  };
}
