import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { buildTaskRunIndexV2, resolveFromIndex, type TaskRunRelationRecord } from "./taskRunIndex";
import type { UnifiedRunWorkspaceModel } from "../runtime/unifiedRuntime";

type Tree = { id: string; parent: string | null; atomic: boolean; children: Tree[] };
type SourceRecord = TaskRunRelationRecord & { hierarchy?: Tree };

const text = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;
function relation(r: SourceRecord) {
  return r && [r.taskRef,r.relationRevisionId,r.sourceRecordId,r.sourceSystem].every(text)
    && Array.isArray(r.rootRunIds) && r.rootRunIds.length > 0 && r.rootRunIds.every(text)
    && (r.supersedesRevisionId === null || text(r.supersedesRevisionId))
    && Number.isSafeInteger(r.durablePosition) && r.durablePosition >= 0
    && /^sha256:[a-f0-9]{64}$/.test(r.sourceDigest);
}

// Read only the server-configured export. No path or URL comes from the browser.
export async function readRealRelations(): Promise<SourceRecord[]> {
  const path = process.env.DWO_TASK_RELATIONS_PATH;
  if (!path || !isAbsolute(path)) return [];
  try {
    const rows: SourceRecord[] = (await readFile(path, "utf8")).split(/\r?\n/)
      .filter(line => line.trim()).map(line => JSON.parse(line));
    return rows.every(relation) ? rows : [];
  } catch { return []; }
}

// Project explicit parent links only. Strip all unrecognized fields before rendering.
function cleanTree(t: Tree, parent: string | null, seen: Set<string>, depth = 0): Tree {
  if (!t || depth > 64 || !text(t.id) || t.parent !== parent || seen.has(t.id) ||
      typeof t.atomic !== "boolean" || !Array.isArray(t.children) || (t.atomic && t.children.length)) {
    throw new Error("Invalid hierarchy");
  }
  seen.add(t.id);
  return {id:t.id,parent,atomic:t.atomic,children:t.children.map(c=>cleanTree(c,t.id,seen,depth+1))};
}

export function attachRelations(model: UnifiedRunWorkspaceModel, rows: SourceRecord[]) {
  if (model.mode !== "LIVE" || model.projectionStatus !== "AVAILABLE") return model;
  const index = buildTaskRunIndexV2(rows);
  const matches: SourceRecord[] = [];
  for (const task of index.keys()) {
    const resolved = resolveFromIndex(index, task);
    if (resolved.status !== "RESOLVED" || !resolved.rootRunIds.includes(model.runId)) continue;
    matches.push(...rows.filter(r => r.taskRef === task && r.relationRevisionId === resolved.relationRevisionId));
  }
  if (matches.length !== 1) return model;
  const row = matches[0];
  const linked = { ...model, taskRef: row.taskRef, relationRevisionId: row.relationRevisionId };
  if (row.hierarchy?.id !== model.runId) return linked;
  try {
    return {...linked, hierarchy: cleanTree(row.hierarchy, null, new Set())};
  } catch { return {...linked, hierarchy:null}; }
}
