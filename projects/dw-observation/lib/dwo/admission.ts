import { createHash } from "node:crypto";
import type { UnifiedRunWorkspaceModel } from "../runtime/unifiedRuntime";
import { readQualificationProjection } from "./qualificationRead";
import {
  parseQualificationProjection, unknownQualificationProjection, QUALIFICATION_PROJECTION_SCHEMA,
} from "./qualificationProjection";

const graph = "dwo.gwc-admission-g0-g2/1";
const checks = ["admission-plan", "controller-replay", "native-genesis", "projection-history"];
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Same ordered scalar fields as scripts/verify_gwc_prefix.py. No raw events
// or native artifacts are forwarded to the client.
export function admissionHistoryDigest(rows: Record<string, unknown>[]) {
  if (![3, 6, 8].includes(rows.length)) return;
  for (const row of rows) {
    const profile = row.lifecycle_profile as { id?: string; version?: number } | null;
    if (row.source_system !== "gwc" || row.read_only_projection !== true || profile?.id !== "gwc.universal-run.v2" ||
        profile.version !== 2 || Object.keys(profile).length !== 2) return;
  }
  return "sha256:" + hash(rows.map(r => [
    r.run_id, r.source_system, r.source_sha, r.sequence, r.projection_ordinal, r.gate,
    r.runtime_state, r.node_id, r.source_digest, r.source_event_id, r.typed_next,
    r.runtime_epoch, r.raw_event_id,
  ]));
}

// Only the trusted offline verifier can provision this server-side export.
// The checksum detects corruption. It does not establish publisher identity.
function acceptedQ0(raw: string, model: UnifiedRunWorkspaceModel) {
  const { payload, checksum } = JSON.parse(raw);
  if (payload?.projection?.run_id !== model.runId) return;
  const invalid = () => unknownQualificationProjection(model.runId, "INVALID_Q0_EXPORT");
  if (hash(payload) !== checksum || !/^[0-9a-f]{40}$/.test(payload.build) ||
      payload.build !== process.env.DWO_BUILD_SHA) return invalid();
  const projection = parseQualificationProjection(payload.projection);
  const refs = projection.evidenceRefs;
  if (projection.status !== "QUALIFIED" || projection.graphVersion !== "dwo.gwc-q0-l3-accepted/1" ||
      projection.sourceRepository !== "nhatnguyenquang1838-coder/gwc" || refs.length !== 4 ||
      !["l3", "matrix", "acceptance", "history"].every(k =>
        refs.some(r => new RegExp("^gwc:" + k + ":sha256:[a-f0-9]{64}$").test(r)))) return invalid();
  if (model.currentSequence !== 8 || model.gate !== "UR.G6" || model.gateState !== "PASSED" ||
      model.typedNext !== "TERMINAL" || !model.sourceDigest || !model.observedOrdinal ||
      model.sourceSha !== projection.sourceSha ||
      projection.durablePosition !== "projection_ordinal=" + model.observedOrdinal + "@" + model.sourceDigest ||
      !refs.includes("gwc:history:" + model.admissionDigest)) {
    return { ...unknownQualificationProjection(model.runId, "Q0_HISTORY_CHANGED"), status: "DRIFTED" as const };
  }
  return projection;
}

// Trust boundary: an operator-provisioned canonical receipt from the offline
// verifier. Digests check integrity and binding, not publisher identity.
export async function readWorkspaceQualification(model: UnifiedRunWorkspaceModel) {
  const raw = process.env.DWO_ADMISSION_RECEIPT;
  const { runId } = model;
  const q0 = process.env.DWO_Q0_PROJECTION;
  if ((!raw && !q0) || process.env.DWO_QUALIFICATION_READ_URL?.trim()) return readQualificationProjection(runId);
  const unknown = (reason: string) => unknownQualificationProjection(runId, reason);
  if (model.mode !== "LIVE" || !model.canonicalHistoryAvailable ||
      model.projectionStatus !== "AVAILABLE" || model.projectionSyncState === "GAP" ||
      model.projectionSyncState === "DEGRADED") return unknown("INCOMPLETE_HISTORY");
  try {
    if (q0) {
      const result = acceptedQ0(q0, model);
      if (result) return result;
    }
    if (!raw) return unknown("NO_MATCHING_RECEIPT");
    const { receipt_id, receipt_digest, ...body } = JSON.parse(raw);
    const { subject, subject_digest, graph_version, evidence_refs } = body;
    if (subject.dwo_run_id !== runId) return unknown("NO_MATCHING_RECEIPT");
    const digest = hash(body);
    if (body.schema_version !== "dwo.qualification-receipt/1" || graph_version !== graph ||
        body.status !== "QUALIFIED" || body.authority_granted !== false ||
        body.projection_events_mutated !== false || receipt_digest !== "sha256:" + digest ||
        receipt_id !== "receipt:" + digest || subject_digest !== "sha256:" + hash(subject) ||
        body.qualification_id !== "qualification:" + hash({ graph_version, subject_digest }) ||
        subject.schema_version !== "dwo.qualification-subject/1" || subject.task_ref !== null ||
        subject.source_repository !== "nhatnguyenquang1838-coder/gwc" ||
        subject.lifecycle_profile !== "gwc.universal-run.v2" ||
        subject.projection_contract_version !== "gwc.observation-event/v2" ||
        subject.reducer_version !== "native-controller-replay/1" ||
        !Array.isArray(body.checks) || body.checks.length !== checks.length ||
        !Array.isArray(evidence_refs) || evidence_refs.length !== checks.length ||
        !checks.every((id, i) => {
          const check = body.checks[i];
          return check.check_id === id && check.status === "PASS" &&
            Array.isArray(check.evidence_refs) && check.evidence_refs.length === 1 &&
            check.evidence_refs[0] === evidence_refs[i] &&
            new RegExp("^" + id + ":sha256:[0-9a-f]{64}$").test(evidence_refs[i]);
        })) return unknown("INVALID_ADMISSION_RECEIPT");

    if (model.gate !== "UR.G2" || model.gateState !== "ACTIVE" || model.currentSequence !== 3 ||
        subject.source_sha !== model.sourceSha || !model.sourceDigest || !model.observedOrdinal ||
        subject.durable_position !== "projection_ordinal=" + model.observedOrdinal + "@" + model.sourceDigest ||
        !evidence_refs.includes("projection-history:" + model.admissionDigest)) {
      return { ...unknown("ADMISSION_HISTORY_CHANGED"), status: "DRIFTED" as const };
    }
    return parseQualificationProjection({
      schema_version: QUALIFICATION_PROJECTION_SCHEMA, run_id: runId, status: body.status,
      subject_digest, receipt_subject_digest: subject_digest, receipt_id, graph_version,
      source_repository: subject.source_repository, source_sha: subject.source_sha,
      durable_position: subject.durable_position, evidence_refs, authority_granted: false,
      projection_events_mutated: false, reason_code: "VERIFIED_ADMISSION_G0_G2",
    });
  } catch {
    return unknown("INVALID_ADMISSION_RECEIPT");
  }
}
