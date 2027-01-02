import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readWorkspaceQualification, admissionHistoryDigest } from "@/lib/dwo/admission";
import type { UnifiedRunWorkspaceModel } from "@/lib/runtime/unifiedRuntime";

const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const model = {
  runId: "R", sourceSha: "a".repeat(40), sourceDigest: "sha256:" + "b".repeat(64),
  observedOrdinal: 18, currentSequence: 3, gate: "UR.G2", gateState: "ACTIVE",
  canonicalHistoryAvailable: true, projectionStatus: "AVAILABLE", mode: "LIVE",
  admissionDigest: "sha256:" + "d".repeat(64),
} as UnifiedRunWorkspaceModel;

function configure() {
  const subject = {
    durable_position: "projection_ordinal=18@" + model.sourceDigest, dwo_run_id: "R",
    lifecycle_profile: "gwc.universal-run.v2", projection_contract_version: "gwc.observation-event/v2",
    reducer_version: "native-controller-replay/1", schema_version: "dwo.qualification-subject/1",
    source_repository: "nhatnguyenquang1838-coder/gwc", source_sha: model.sourceSha, task_ref: null,
  };
  const checks = ["admission-plan","controller-replay","native-genesis","projection-history"]
    .map(check_id => ({ check_id, evidence_refs: [check_id + ":" + model.admissionDigest], status: "PASS" }));
  const graph_version = "dwo.gwc-admission-g0-g2/1";
  const subject_digest = "sha256:" + hash(subject);
  const body = {
    authority_granted: false, checks, evidence_refs: checks.flatMap(c => c.evidence_refs), graph_version,
    projection_events_mutated: false, qualification_id: "qualification:" + hash({graph_version, subject_digest}),
    schema_version: "dwo.qualification-receipt/1", status: "QUALIFIED", subject, subject_digest,
  };
  const raw = JSON.stringify({...body, receipt_digest: "sha256:" + hash(body), receipt_id: "receipt:" + hash(body)});
  vi.stubEnv("DWO_ADMISSION_RECEIPT", raw);
  vi.stubEnv("DWO_QUALIFICATION_READ_URL", "");
  return raw;
}
afterEach(() => { vi.unstubAllEnvs(); });

it("accepts the exact controller replay and rejects changed history or position", async () => {
  configure();
  expect((await readWorkspaceQualification(model)).status).toBe("QUALIFIED");
  for (const change of [{ sourceSha: "0".repeat(40) }, { observedOrdinal: 19 },
    { sourceDigest: null }, { admissionDigest: "other" }, {gate: "UR.G3"}]) {
    expect((await readWorkspaceQualification({...model, ...change})).status).toBe("DRIFTED");
  }
  expect((await readWorkspaceQualification({...model,runId:"other"})).status).toBe("UNKNOWN");
  expect((await readWorkspaceQualification({...model,projectionSyncState:"GAP"})).status).toBe("UNKNOWN");
});
it("fails closed on modified receipts or incomplete provenance", async () => {
  const raw = configure();
  for (const corrupt of ["{", raw.replace("PASS","FAIL"), raw.replace("false","true")]) {
    vi.stubEnv("DWO_ADMISSION_RECEIPT", corrupt);
    expect((await readWorkspaceQualification(model)).status).toBe("UNKNOWN");
  }
  expect(admissionHistoryDigest([])).toBeUndefined();
});

it("binds hosted attempts to the exact build pair and verified history", async () => {
  const { readTestAttempts } = await import("@/lib/dwo/testAttempts");
  const build = "e".repeat(40);
  const row = {
    mode: "REAL", campaign_id: "admission", case_id: "replay", attempt_id: "A",
    previous_attempt_id: null, run_id: "R", gwc_sha: model.sourceSha, dwo_sha: build,
    evidence_refs: ["evidence"], gwc: "PASS", feed: "PASS", ui: "PASS", integrated: "PASS",
  };
  vi.stubEnv("DWO_TEST_ATTEMPTS_PATH", "");
  vi.stubEnv("DWO_BUILD_SHA", build);
  const bundle = {
    admissionDigest: model.admissionDigest, observedOrdinal: 18, sourceDigest: model.sourceDigest, rows: [row],
  };
  vi.stubEnv("DWO_TEST_ATTEMPTS_JSON", JSON.stringify([bundle, bundle]));
  expect(await readTestAttempts(model)).toEqual([]);
  vi.stubEnv("DWO_TEST_ATTEMPTS_JSON", JSON.stringify([{...bundle, admissionDigest:"other"}, bundle]));
  expect(await readTestAttempts(model)).toHaveLength(1);
  vi.stubEnv("DWO_TEST_ATTEMPTS_JSON", JSON.stringify(bundle));
  expect(await readTestAttempts(model)).toHaveLength(1);
  expect(await readTestAttempts({...model, mode: "REPLAY"})).toEqual([]);
  expect(await readTestAttempts({...model, admissionDigest: "other"})).toEqual([]);
  expect(await readTestAttempts({...model, observedOrdinal: 19})).toEqual([]);
  vi.stubEnv("DWO_BUILD_SHA", "f".repeat(40));
  expect(await readTestAttempts(model)).toEqual([]);
});

it("rejects missing provenance even for correctly hashed receipts", async () => {
  const body = JSON.parse(configure());
  delete body.receipt_digest;
  delete body.receipt_id;
  body.checks.pop();
  body.evidence_refs.pop();
  vi.stubEnv("DWO_ADMISSION_RECEIPT", JSON.stringify({
    ...body, receipt_digest: "sha256:" + hash(body), receipt_id: "receipt:" + hash(body),
  }));
  expect((await readWorkspaceQualification(model)).status).toBe("UNKNOWN");
});
