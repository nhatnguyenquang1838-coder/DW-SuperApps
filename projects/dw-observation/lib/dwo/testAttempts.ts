import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { UnifiedRunWorkspaceModel } from "../runtime/unifiedRuntime";

const states = ["PASS","FAIL","BLOCKED","NOT_RUN","UNKNOWN"] as const;
type Verdict = typeof states[number];
export type TestAttempt = {
  campaign_id: string; case_id: string; attempt_id: string; previous_attempt_id: string | null;
  run_id: string; gwc_sha: string; dwo_sha: string; evidence_refs: string[];
  gwc: Verdict; feed: Verdict; ui: Verdict; integrated: Verdict;
};

function id(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length < 256;
}

// Only show outcomes finalized by the independent runner for this exact pair.
export function selectAttempts(data: unknown, run: UnifiedRunWorkspaceModel, build?: string): TestAttempt[] {
  const sha = /^[a-f0-9]{40}$/;
  if (!Array.isArray(data) || run.mode !== "LIVE" || run.projectionSyncState === "GAP" ||
      run.projectionSyncState === "DEGRADED" || !run.sourceSha || !sha.test(run.sourceSha) ||
      !build || !sha.test(build)) return [];
  const attempts: TestAttempt[] = [];
  const unique = new Set<string>();
  for (const row of data) {
    if (!row || row.mode !== "REAL" || row.run_id !== run.runId ||
        row.gwc_sha !== run.sourceSha || row.dwo_sha !== build) continue;
    const {campaign_id,case_id,attempt_id,previous_attempt_id,run_id,gwc_sha,dwo_sha,
      evidence_refs,gwc,feed,ui,integrated} = row;
    if (![campaign_id,case_id,attempt_id].every(id) ||
        !(previous_attempt_id === null || id(previous_attempt_id)) || previous_attempt_id === attempt_id ||
        ![gwc,feed,ui,integrated].every(v=>states.includes(v)) ||
        !Array.isArray(evidence_refs) || !evidence_refs.every(id)) return [];
    const key = JSON.stringify([campaign_id,case_id,attempt_id]);
    if (unique.has(key)) return [];
    unique.add(key);
    if (integrated === "PASS" && (!(gwc === "PASS" && feed === "PASS" && ui === "PASS") ||
        !evidence_refs.length)) return [];
    attempts.push({campaign_id,case_id,attempt_id,previous_attempt_id,run_id,gwc_sha,dwo_sha,
      evidence_refs,gwc,feed,ui,integrated});
  }
  return attempts;
}

export async function readTestAttempts(model: UnifiedRunWorkspaceModel): Promise<TestAttempt[]> {
  const path = process.env.DWO_TEST_ATTEMPTS_PATH;
  if (!path || !isAbsolute(path) || model.projectionStatus !== "AVAILABLE") return [];
  try {
    const rows = (await readFile(path,"utf8")).split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s));
    return selectAttempts(rows, model, process.env.DWO_BUILD_SHA);
  } catch { return []; }
}
