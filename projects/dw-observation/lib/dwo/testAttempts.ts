import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { UnifiedRunWorkspaceModel } from "../runtime/unifiedRuntime";

const states = ["PASS","FAIL","BLOCKED","NOT_RUN","UNKNOWN"] as const;
type Verdict = typeof states[number];
type AttemptRecord = {
  campaign_id: string; case_id: string; attempt_id: string; previous_attempt_id: string | null;
  run_id: string; gwc_sha: string; dwo_sha: string; evidence_refs: string[];
  gwc: Verdict; feed: Verdict; ui: Verdict; integrated: Verdict;
};

export type TestAttempt = AttemptRecord & { previousAttempt?: AttemptRecord };

function id(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length < 256;
}

const sha = /^[a-f0-9]{40}$/;

function verdict(value: unknown): value is Verdict {
  return typeof value === "string" && (states as readonly string[]).includes(value);
}

function readAttempt(row: Record<string, unknown>): AttemptRecord | null {
  const { campaign_id, case_id, attempt_id, previous_attempt_id, run_id, gwc_sha, dwo_sha,
    evidence_refs, gwc, feed, ui, integrated } = row;
  if (!id(campaign_id) || !id(case_id) || !id(attempt_id) || !id(run_id) ||
      !(previous_attempt_id === null || id(previous_attempt_id)) || previous_attempt_id === attempt_id ||
      !id(gwc_sha) || !sha.test(gwc_sha) || !id(dwo_sha) || !sha.test(dwo_sha) ||
      !verdict(gwc) || !verdict(feed) || !verdict(ui) || !verdict(integrated) ||
      !Array.isArray(evidence_refs) || !evidence_refs.every(id)) return null;
  if (integrated === "PASS" &&
      (gwc !== "PASS" || feed !== "PASS" || ui !== "PASS" || !evidence_refs.length)) return null;
  return { campaign_id, case_id, attempt_id, previous_attempt_id, run_id, gwc_sha, dwo_sha,
    evidence_refs, gwc, feed, ui, integrated };
}

function attemptKey(row: AttemptRecord, attemptId = row.attempt_id): string {
  return JSON.stringify([row.campaign_id, row.case_id, attemptId]);
}

function previousAttempt(row: AttemptRecord, records: Map<string, AttemptRecord | null>): AttemptRecord | null {
  if (row.previous_attempt_id === null) return null;
  const seen = new Set([row.attempt_id]);
  const previous = records.get(attemptKey(row, row.previous_attempt_id));
  let cursor = previous;
  while (cursor) {
    if (seen.has(cursor.attempt_id) || !cursor.evidence_refs.length) return null;
    if (cursor.previous_attempt_id === null) return previous ?? null;
    seen.add(cursor.attempt_id);
    cursor = records.get(attemptKey(row, cursor.previous_attempt_id));
  }
  return null;
}

// Show results for the exact current build pair. A linked predecessor may come
// from another build pair, but must belong to the same observed Run and case.
export function selectAttempts(data: unknown, run: UnifiedRunWorkspaceModel, build?: string): TestAttempt[] {
  if (!Array.isArray(data) || run.mode !== "LIVE" || run.projectionSyncState === "GAP" ||
      run.projectionSyncState === "DEGRADED" || !run.sourceSha || !sha.test(run.sourceSha) ||
      !build || !sha.test(build)) return [];
  const records = new Map<string, AttemptRecord | null>();
  const current: AttemptRecord[] = [];
  for (const value of data) {
    if (!value || typeof value !== "object" || value.mode !== "REAL" || value.run_id !== run.runId) continue;
    const exactPair = value.gwc_sha === run.sourceSha && value.dwo_sha === build;
    const record = readAttempt(value);
    if (!record) {
      if (exactPair) return [];
      // A malformed historical row still taints a duplicate identity.
      if (id(value.campaign_id) && id(value.case_id) && id(value.attempt_id)) {
        records.set(JSON.stringify([value.campaign_id, value.case_id, value.attempt_id]), null);
      }
      continue;
    }
    const key = attemptKey(record);
    records.set(key, records.has(key) ? null : record);
    if (exactPair) current.push(record);
  }

  const results: TestAttempt[] = [];
  for (const record of current) {
    if (!records.get(attemptKey(record))) return [];
    const previous = previousAttempt(record, records);
    if (record.integrated === "PASS" && record.previous_attempt_id !== null && !previous) continue;
    results.push(previous ? { ...record, previousAttempt: previous } : record);
  }
  return results;
}

export async function readTestAttempts(model: UnifiedRunWorkspaceModel): Promise<TestAttempt[]> {
  const path = process.env.DWO_TEST_ATTEMPTS_PATH;
  if (model.projectionStatus !== "AVAILABLE") return [];
  try {
    if (!path && process.env.DWO_TEST_ATTEMPTS_JSON) {
      const input = JSON.parse(process.env.DWO_TEST_ATTEMPTS_JSON);
      const matches = (Array.isArray(input) ? input : [input]).filter(item =>
        item?.admissionDigest === model.admissionDigest);
      if (matches.length !== 1) return [];
      const bundle = matches[0];
      if (!model.admissionDigest || bundle.admissionDigest !== model.admissionDigest ||
          !model.sourceDigest || bundle.sourceDigest !== model.sourceDigest ||
          !model.observedOrdinal || bundle.observedOrdinal !== model.observedOrdinal) return [];
      return selectAttempts(bundle.rows, model, process.env.DWO_BUILD_SHA);
    }
    if (!path || !isAbsolute(path)) return [];
    const rows = (await readFile(path,"utf8")).split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s));
    return selectAttempts(rows, model, process.env.DWO_BUILD_SHA);
  } catch { return []; }
}
