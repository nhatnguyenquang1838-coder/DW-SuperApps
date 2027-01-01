import { hasSession } from "@/lib/dwo/session";
import { readTestAttempts } from "@/lib/dwo/testAttempts";
import { attachRelations, readRealRelations } from "@/lib/dwo/realRelations";
import { realRuntimeAdapter } from "@/lib/runtime/adapters/realRuntimeAdapter";
import { readQualificationProjection } from "@/lib/dwo/qualificationRead";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { runId: string } }) {
  if (!(await hasSession())) {
    return new Response(null, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  }
  // Same publishable-key/RLS reader as the real workspace. Never return raw records.
  const model = attachRelations(await realRuntimeAdapter(params.runId), await readRealRelations());
  const headers = { "Cache-Control": "private, no-store" };
  if (model.projectionStatus !== "AVAILABLE") {
    return Response.json({ unavailable: true }, { status: 503, headers });
  }
  const qualification = await readQualificationProjection(params.runId);
  return Response.json({ model, qualification, attempts: await readTestAttempts(model) }, { headers });
}
