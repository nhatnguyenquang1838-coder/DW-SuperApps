import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { admissionHistoryDigest, readWorkspaceQualification } from "@/lib/dwo/admission";
import type { UnifiedRunWorkspaceModel } from "@/lib/runtime/unifiedRuntime";

afterEach(() => { vi.unstubAllEnvs(); });

const digest = "sha256:" + "c".repeat(64);
const sha = "a".repeat(40);
const model = {
  runId: "Q", sourceSha: sha, sourceDigest: digest, observedOrdinal: 34, currentSequence: 8,
  gate: "UR.G6", gateState: "PASSED", typedNext: "TERMINAL", mode: "LIVE",
  canonicalHistoryAvailable: true, projectionStatus: "AVAILABLE", admissionDigest: digest,
} as UnifiedRunWorkspaceModel;

it("binds the verified terminal Q0 projection to the entire stream and observer revision", async () => {
  const projection = {
    schema_version: "dwo.qualification-projection/1", run_id: "Q", status: "QUALIFIED",
    graph_version: "dwo.gwc-q0-l3-accepted/1", subject_digest: digest, receipt_subject_digest: digest,
    receipt_id: "receipt:" + "1".repeat(64), source_sha: sha, source_repository: "nhatnguyenquang1838-coder/gwc",
    durable_position: "projection_ordinal=34@" + digest, authority_granted: false, projection_events_mutated: false,
    evidence_refs: ["l3", "matrix", "acceptance", "history"].map(k => "gwc:" + k + ":" + digest),
  };
  vi.stubEnv("DWO_QUALIFICATION_READ_URL", "");
  vi.stubEnv("DWO_BUILD_SHA", sha);
  const configure = (data: unknown) => {
    const payload = {build: sha, projection: data};
    vi.stubEnv("DWO_Q0_PROJECTION", JSON.stringify({payload,
      checksum: createHash("sha256").update(JSON.stringify(payload)).digest("hex")}));
  };
  configure(projection);
  expect((await readWorkspaceQualification(model)).status).toBe("QUALIFIED");
  for (const patch of [{sourceSha:"other"}, {admissionDigest:"other"}, {observedOrdinal:35},
      {currentSequence:9}, {typedNext:"WAIT"}, {sourceDigest:null}]) {
    expect((await readWorkspaceQualification({...model,...patch})).status).toBe("DRIFTED");
  }
  for (const patch of [{mode:"REPLAY" as const}, {runId:"other"}, {projectionSyncState:"GAP" as const}]) {
    expect((await readWorkspaceQualification({...model,...patch})).status).toBe("UNKNOWN");
  }
  configure({...projection, authority_granted:true});
  expect((await readWorkspaceQualification(model)).status).toBe("UNKNOWN");
  configure({...projection, evidence_refs:[]});
  expect((await readWorkspaceQualification(model)).status).toBe("UNKNOWN");
  configure(projection);
  vi.stubEnv("DWO_BUILD_SHA", "b".repeat(40));
  expect((await readWorkspaceQualification(model)).status).toBe("UNKNOWN");
});

it("hashes all six LOGIN and eight Q0 rows and rejects mixed publishers", () => {
  const rows = Array.from({length:8}, (_, i) => ({sequence:i+1, source_system:"gwc",
    lifecycle_profile:{id:"gwc.universal-run.v2",version:2}, read_only_projection:true}));
  for (const size of [6,8]) expect(admissionHistoryDigest(rows.slice(0,size))).toMatch(/^sha256:/);
  const before = admissionHistoryDigest(rows);
  rows[1].sequence = 42;
  expect(admissionHistoryDigest(rows)).not.toEqual(before);
  rows[0].source_system = "other";
  expect(admissionHistoryDigest(rows)).toBeUndefined();
});
