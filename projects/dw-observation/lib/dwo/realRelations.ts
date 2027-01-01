import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { buildTaskRunIndexV2, resolveFromIndex, type TaskRunRelationRecord } from "./taskRunIndex";
import type { RunDependency, UnifiedRunWorkspaceModel } from "../runtime/unifiedRuntime";

type Tree = { id: string; parent: string | null; atomic: boolean; children: Tree[] };
type SourceRecord = TaskRunRelationRecord & { hierarchy?: Tree; dependencies?: RunDependency[] };

const text = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;
function relation(r: SourceRecord) {
  return r && [r.taskRef,r.relationRevisionId,r.sourceRecordId,r.sourceSystem].every(text)
    && Array.isArray(r.rootRunIds) && r.rootRunIds.length > 0 && r.rootRunIds.every(text)
    && (r.supersedesRevisionId === null || text(r.supersedesRevisionId))
    && Number.isSafeInteger(r.durablePosition) && r.durablePosition >= 0
    && /^sha256:[a-f0-9]{64}$/.test(r.sourceDigest);
}

export type RelationSourceStatus = "UNCONFIGURED" | "UNAVAILABLE" | "INVALID" | "AVAILABLE";

// Read only the server-configured export. No path or URL comes from the browser.
export async function readRealRelationSource(): Promise<{ status: RelationSourceStatus; rows: SourceRecord[] }> {
  const path = process.env.DWO_TASK_RELATIONS_PATH;
  if (!path || !isAbsolute(path)) return { status: "UNCONFIGURED", rows: [] };
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch {
    return { status: "UNAVAILABLE", rows: [] };
  }
  try {
    const rows: SourceRecord[] = content.split(/\r?\n/)
      .filter(line => line.trim()).map(line => JSON.parse(line));
    if (rows.every(relation)) return { status: "AVAILABLE", rows };
  } catch {
    return { status: "INVALID", rows: [] };
  }
  return { status: "INVALID", rows: [] };
}

export async function readRealRelations(): Promise<SourceRecord[]> {
  return (await readRealRelationSource()).rows;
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

// Keep dependency claims unavailable unless the export declares a complete DAG.
function readDependencies(value: unknown, ids: Set<string>): RunDependency[] | null {
  if (!Array.isArray(value)) return null;
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map([...ids].map(id => [id, 0]));
  const dependencies: RunDependency[] = [];
  for (const edge of value) {
    if (!edge || !ids.has(edge.runId) || !ids.has(edge.prerequisiteRunId)) return null;
    const { runId, prerequisiteRunId } = edge;
    const dependents = outgoing.get(prerequisiteRunId) ?? new Set<string>();
    if (dependents.has(runId)) return null;
    dependents.add(runId);
    outgoing.set(prerequisiteRunId, dependents);
    incoming.set(runId, incoming.get(runId)! + 1);
    dependencies.push({ runId, prerequisiteRunId });
  }
  const ready = [...ids].filter(id => incoming.get(id) === 0);
  for (let i = 0; i < ready.length; i++) {
    for (const dependent of outgoing.get(ready[i]) ?? []) {
      const remaining = incoming.get(dependent)! - 1;
      incoming.set(dependent, remaining);
      if (remaining === 0) ready.push(dependent);
    }
  }
  return ready.length === ids.size ? dependencies : null;
}

export function attachRelations(model: UnifiedRunWorkspaceModel, rows: SourceRecord[]): UnifiedRunWorkspaceModel {
  if (model.mode !== "LIVE" || model.projectionStatus !== "AVAILABLE") return model;
  const index = buildTaskRunIndexV2(rows);
  const matches: UnifiedRunWorkspaceModel[] = [];
  for (const [task, revisions] of index) {
    const resolved = resolveFromIndex(index, task);
    if (resolved.status !== "RESOLVED") continue;
    for (const row of revisions) {
      if (row.relationRevisionId !== resolved.relationRevisionId) continue;
      const ids = new Set<string>();
      let hierarchy = null;
      if (row.hierarchy && resolved.rootRunIds.includes(row.hierarchy.id)) {
        try {
          hierarchy = cleanTree(row.hierarchy, null, ids);
        } catch {
          ids.clear();
        }
      }
      if (!resolved.rootRunIds.includes(model.runId) && !ids.has(model.runId)) continue;
      const observedTree = ids.has(model.runId) ? hierarchy : null;
      matches.push({
        ...model,
        taskRef: task,
        relationRevisionId: row.relationRevisionId,
        hierarchy: observedTree,
        relationDependencies: observedTree ? readDependencies(row.dependencies, ids) : null,
      });
    }
  }
  return matches.length === 1 ? matches[0] : model;
}
