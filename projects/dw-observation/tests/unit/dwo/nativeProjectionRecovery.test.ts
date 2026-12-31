import { assert, it } from "vitest";
import type { ProjectionEvent } from "@/lib/live";
import { realRuntimeAdapter } from "@/lib/runtime/adapters/realRuntimeAdapter";
import type { ServerRunDetailResult } from "@/lib/serverRunRead";

function sampleRow(seq = 8, id = "N"): ProjectionEvent {
  return { run_id: "R", source_system: "gwc", source_event_id: "evt" + seq, sequence: seq,
    node_id: id, gate: "UR.G2", projection_ordinal: 100 + seq, event_type: "RUN_STATE_CHANGED",
    runtime_state: "ACTIVE", source_digest: "source-" + seq, typed_next: "VERIFY" };
}
function sample(events = [sampleRow()]): ServerRunDetailResult {
  return { run: {run_id:"R"}, gates: [{gate_id:"R::UR.G2",state:"ACTIVE"}],
    nodes: [{node_id:"R::node::N",gate_id:"R::UR.G2",state:"ACTIVE"}],
    backend: "supabase_publishable", degraded:false, events,
    canonicalHistoryAvailable:true, projectionStatus:"AVAILABLE" };
}

it("does not treat a snapshot as proof of a live subscription", async () => {
  const m = await realRuntimeAdapter("R", sample());
  assert.notEqual(m.projectionSyncState, "LIVE");
});

import { workspaceSync } from "@/lib/runtime/workspaceSync";
it("requires both subscription and a reconciled durable tip", async () => {
  const m = await realRuntimeAdapter("R", sample());
  assert.equal(workspaceSync(m, false, 108), "DEGRADED");
  assert.equal(workspaceSync(m, true, 109), "GAP");
  assert.equal(workspaceSync(m, true, 108), "LIVE");
});

it("joins source IDs within a run and retains repeated node steps", async () => {
  const m = await realRuntimeAdapter("R", sample([
    sampleRow(8), sampleRow(9), sampleRow(10, "unbound"), {...sampleRow(11), run_id:"other"},
  ]));
  assert.deepEqual(m.orderedSteps, [
    {nodeId:"R::node::N",sequence:8}, {nodeId:"R::node::N",sequence:9}
  ]);
  assert.equal(m.nodes.length, 2);
});

it("preserves lifecycle states without deriving authority from execution", async () => {
  for (const state of ["PASSED","FAILED","ACTIVE","WAITING","BLOCKED","NOT_STARTED"]) {
    const detail = sample();
    detail.gates[0].state = state;
    detail.nodes[0].state = state;
    const m = await realRuntimeAdapter("R", detail);
    assert.equal(m.nodes[0].sourceStatus, state);
    assert.equal(m.nodes[1].sourceStatus, state);
    assert.equal(m.nodes[0].gateState, state);
    assert.equal(m.authorityState, "UNKNOWN");
  }
});
