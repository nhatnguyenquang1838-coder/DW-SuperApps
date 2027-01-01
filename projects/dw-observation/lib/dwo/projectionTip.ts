import { createServerClient, readServerConfig } from "@/lib/serverRunRead";

type ProjectionTip = { ordinal: number; sequence: number };

export function decodeProjectionTip(
  row: { run_id?: unknown; projection_ordinal?: unknown; sequence?: unknown } | null,
  runId: string,
  observedOrdinal: number,
): ProjectionTip | null {
  if (row?.run_id !== runId || row.projection_ordinal !== observedOrdinal ||
      !Number.isSafeInteger(observedOrdinal) || observedOrdinal < 1 ||
      typeof row.sequence !== "number" || !Number.isSafeInteger(row.sequence) || row.sequence < 0) {
    return null;
  }
  return { ordinal: observedOrdinal, sequence: row.sequence };
}

export async function readProjectionTip(
  runId: string,
  observedOrdinal: number,
): Promise<ProjectionTip | null> {
  const configured = createServerClient(readServerConfig());
  if (!configured) return null;
  const { data, error } = await configured.client
    .from("dwo_run_projection_tip_v1")
    .select("run_id, projection_ordinal, sequence")
    .eq("run_id", runId)
    .maybeSingle();
  return error ? null : decodeProjectionTip(data, runId, observedOrdinal);
}
