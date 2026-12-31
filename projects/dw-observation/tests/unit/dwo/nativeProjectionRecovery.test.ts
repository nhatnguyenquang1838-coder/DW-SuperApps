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
    {nodeId:"R::node::N",sequence:8,ordinal:108}, {nodeId:"R::node::N",sequence:9,ordinal:109}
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

import { mapRowToProjectionEvent } from "@/lib/postgresEventStore";
import { reduceEvents } from "@/lib/replay";
import { replayToModel } from "@/lib/runtime/replay";

it("keeps v2 fields across storage, replay and the current snapshot", async () => {
  const row = mapRowToProjectionEvent({...sampleRow(), source_sha:"a".repeat(40), runtime_epoch:"V2"});
  assert.equal(row.typed_next, "VERIFY");
  assert.equal(row.runtime_epoch, "V2");
  assert.equal(row.source_sha, "a".repeat(40));
  const events = [{...row, event_type:"RUN_CREATED"}, {...sampleRow(9), runtime_state:"WAITING"}];
  const p = reduceEvents(events);
  assert.equal(p.gates["UR.G2"].status, "WAITING");
  assert.equal(p.nodes.N.status, "WAITING");
  const replay = replayToModel(p, 9).model;
  const current = await realRuntimeAdapter("R",sample(events));
  assert.equal(replay?.sourceDigest, "source-9");
  assert.equal(current.sourceDigest, replay?.sourceDigest);
  assert.equal(current.currentSequence, 9);
  assert.equal(current.gateState, replay?.gateState);
  assert.equal(current.typedNext, "VERIFY");
});

it("preserves legacy gate and node outcomes", () => {
  const p = reduceEvents([{...sampleRow(),event_type:"gate_passed"},
    {...sampleRow(9), event_type:"node_completed",outcome:"done"}]);
  assert.equal(p.gates["UR.G2"].status, "passed");
  assert.equal(p.nodes.N.status, "done");
});

it("keeps independent steps at the same source sequence in durable order", () => {
  const mixed = [sampleRow(1),sampleRow(2),{...sampleRow(1,"M"),source_system:"tc",
    event_type:"node_started",projection_ordinal:103}];
  const model = replayToModel(reduceEvents(mixed),1).model;
  assert.deepEqual(model?.orderedSteps.map(s => s.nodeId),["N","N","M"]);
});

import { replayPrefix } from "@/lib/runtime/replay";
it("selects only a contiguous prefix, rejecting ambiguous legacy links", () => {
  const rows = [sampleRow(1),sampleRow(2),{...sampleRow(1),source_system:"tc",projection_ordinal:103}];
  assert.deepEqual(replayPrefix(rows,101),rows.slice(0,1));
  assert.deepEqual(replayPrefix(rows,102),rows.slice(0,2));
  assert.deepEqual(replayPrefix(rows,103),rows);
  assert.equal(replayPrefix(rows,1,false),null);
  assert.equal(replayPrefix(rows,104),null);
  assert.equal(replayPrefix(rows,-1),null);
  assert.equal(replayPrefix(rows,2.1),null);
});

it("does not pass earlier nodes on gate changes or treat G6 entry as acceptance", async () => {
  const events = [{...sampleRow(1),runtime_state:"BLOCKED"}, {...sampleRow(2, "other"),gate:"UR.G6"}];
  const p = reduceEvents(events);
  assert.equal(p.nodes.N.status, "BLOCKED");
  assert.equal(p.gates["UR.G2"].status, "BLOCKED");
  const m = await realRuntimeAdapter("R", sample(events));
  assert.equal(m.gate, "UR.G6");
  assert.equal(m.gateState, "ACTIVE");
  assert.notEqual(m.status, "ACCEPTED");
});

import { attachRelations } from "@/lib/dwo/realRelations";
it("renders a declared depth-four relation and rejects conflicts, cycles and atomic parents", async () => {
  const model = await realRuntimeAdapter("R",sample());
  const leaf = {id:"leaf",parent:"C",atomic:true,children:[]};
  const hierarchy = {id:"R",parent:null,atomic:false,children:[
    {id:"A",parent:"R",atomic:false,children:[
      {id:"B",parent:"A",atomic:false,children:[{id:"C",parent:"B",atomic:false,children:[leaf]}]}
    ]}
  ]};
  const row = {taskRef:"T",rootRunIds:["R"],relationRevisionId:"rel-1",sourceSystem:"gwc",
    sourceRecordId:"s",sourceDigest:"sha256:"+"a".repeat(64),durablePosition:2,supersedesRevisionId:null,hierarchy};
  assert.deepEqual(attachRelations(model,[row]).hierarchy,hierarchy);
  assert.equal(attachRelations(model,[row,{...row,rootRunIds:["other"]}]).taskRef,null);
  assert.equal(attachRelations(model,[{...row,hierarchy:{...hierarchy,atomic:true}}]).hierarchy,null);
  const dependencies = [{runId:"leaf", prerequisiteRunId:"B"}];
  const child = attachRelations({...model, runId:"leaf"}, [{...row, dependencies}]);
  assert.equal(child.taskRef,"T");
  assert.equal(child.relationRevisionId,"rel-1");
  assert.deepEqual(child.hierarchy,hierarchy);
  assert.deepEqual(child.relationDependencies,dependencies);
  assert.equal(attachRelations(model,[{...row, dependencies:[
    ...dependencies,{runId:"B",prerequisiteRunId:"leaf"},
  ]}]).relationDependencies,null);
  assert.equal(attachRelations(model,[{...row, dependencies:[
    {runId:"leaf",prerequisiteRunId:"missing"},
  ]}]).relationDependencies,null);
  leaf.id="R";
  assert.equal(attachRelations(model,[row]).hierarchy,null);
});

import { selectAttempts } from "@/lib/dwo/testAttempts";
it("keeps failed attempts and excludes stale, missing or contradictory PASS evidence", async () => {
  const gwc_sha = "a".repeat(40), dwo_sha = "b".repeat(40);
  const model = await realRuntimeAdapter("R",sample([{...sampleRow(),source_sha:gwc_sha}]));
  const failed = {mode:"REAL",campaign_id:"C",case_id:"Q01",run_id:"R",attempt_id:"1",
    previous_attempt_id:null,gwc_sha,dwo_sha,gwc:"PASS",feed:"PASS",ui:"FAIL",integrated:"FAIL",evidence_refs:["trace-1"]};
  const fixed = {...failed,attempt_id:"2",previous_attempt_id:"1",ui:"PASS",integrated:"PASS",evidence_refs:["trace-2"]};
  assert.deepEqual(selectAttempts([failed,fixed],model,dwo_sha).map(r=>r.integrated),["FAIL","PASS"]);
  const red = {...failed,dwo_sha:"c".repeat(40)};
  const green = selectAttempts([red,fixed],model,dwo_sha);
  assert.equal(green.length,1);
  assert.equal(green[0].previousAttempt?.integrated,"FAIL");
  assert.equal(green[0].previousAttempt?.dwo_sha,red.dwo_sha);
  assert.deepEqual(selectAttempts([fixed],model,dwo_sha),[]);
  assert.deepEqual(selectAttempts([{...red,previous_attempt_id:"2"},fixed],model,dwo_sha),[]);
  assert.deepEqual(selectAttempts([{...red,evidence_refs:[]},fixed],model,dwo_sha),[]);
  assert.deepEqual(selectAttempts([red,red,fixed],model,dwo_sha),[]);

  for (const rows of [[fixed,fixed],[{...fixed,mode:"FIXTURE"}],[{...fixed,evidence_refs:[]}],
    [{...fixed,ui:"FAIL"}],[{...fixed,dwo_sha:gwc_sha}],[{...fixed,run_id:"different"}]]) {
    assert.deepEqual(selectAttempts(rows,model,dwo_sha),[]);
  }
});

it("binds GWC status and build to the last native event while the cursor follows all sources", async () => {
  const native = {...sampleRow(3),source_sha:"a".repeat(40),runtime_state:"WAITING"};
  const other = {...sampleRow(1,"M"),source_system:"tc",event_type:"node_started",
    projection_ordinal:104,source_sha:"b".repeat(40)};
  const detail = sample([native,other]);
  const live = await realRuntimeAdapter("R",detail);
  const replay = replayToModel(reduceEvents(detail.events),1).model;
  for (const view of [live,replay]) {
    assert.equal(view?.observedOrdinal,104);
    assert.equal(view?.sourceSha,native.source_sha);
    assert.equal(view?.currentSequence,3);
    assert.equal(view?.gateState,"WAITING");
  }
  assert.equal(workspaceSync(live,true,104),"LIVE");
});

it("does not report LIVE for a truncated history or an inconsistent read across DB updates", async () => {
  for (const sequence of [7,9]) {
    const detail = sample();
    detail.run = {run_id:"R",payload:{last_source_sequence:sequence}};
    const model = await realRuntimeAdapter("R",detail);
    assert.equal(workspaceSync(model,true,108),"GAP");
  }
});

import { activeStepIndex, navigationOrdinals } from "@/lib/runtime/playbackPosition";
it("maps the durable ordinal to a step even if sequences start at 8 or repeat", async () => {
  const history = [sampleRow(8), sampleRow(9), {...sampleRow(8),projection_ordinal:111}];
  const model = await realRuntimeAdapter("R",sample(history));
  assert.equal(activeStepIndex(model,0),2);
  assert.equal(activeStepIndex({...model,observedOrdinal:109},0),1);
  assert.equal(activeStepIndex({...model,observedOrdinal:110},0),-1);
  assert.deepEqual(navigationOrdinals(history),[108,109,111]);
  assert.deepEqual(navigationOrdinals([history[1],history[0]]),[]);
  assert.deepEqual(navigationOrdinals([history[0],history[0]]),[]);
});
