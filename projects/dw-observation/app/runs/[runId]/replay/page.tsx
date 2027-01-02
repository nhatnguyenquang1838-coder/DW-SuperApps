import { requireSession } from "@/lib/dwo/session";
// Server Component — Run Replay redirect (compatibility deep-link only).
//
// Legacy /runs/[runId]/replay redirects to the canonical route:
//   /runs/[runId]?mode=replay&seq=<resolved durableSequence>
// It must not render a second UI — the main run page renders
// UnifiedRunWorkspace for both LIVE and REPLAY modes.

import { redirect } from "next/navigation";
import { readHistoricalEvents } from "@/lib/serverHistoricalRead";
import { isLocalFixturePreview } from "@/lib/dwo/requestDataSource";
import { buildReplayRoute } from "@/lib/dwo/replayRoute";
import recursiveScenario from '@/dwo-v2/fixtures/DWO-WORK-DEMO-V1/recursive-scenario.json';

export default async function RunReplayRedirect({
  params,
}: {
  params: { runId: string };
}) {
  await requireSession();
  if (isLocalFixturePreview()) {
    if (params.runId === recursiveScenario.rootRunId) {
      const { default: RunDetailPage } = await import('@/app/runs/[runId]/page');
      return RunDetailPage({ params, searchParams: { mode: 'replay', seq: '1' } });
    }
    const { default: DevRunReplayPage } = await import('@/app/dev/runs/[runId]/replay/page');
    return DevRunReplayPage({ params });
  }

  const result = await readHistoricalEvents(params.runId);

  // No canonical history → redirect to LIVE; main page handles UNKNOWN/UNAVAILABLE.
  if (result.degraded || result.events.length === 0) {
    redirect(`/runs/${encodeURIComponent(params.runId)}?mode=live`);
  }

  const ordinal = result.events[result.events.length - 1].projection_ordinal;
  if (Number.isSafeInteger(ordinal)) {
    redirect("/runs/" + encodeURIComponent(params.runId) + "?mode=replay&ordinal=" + ordinal);
  }
  const sequences = result.events
    .map((e) => (typeof e.sequence === "number" ? e.sequence : -1))
    .filter((s) => s >= 0);

  const maxSequence =
    sequences.length > 0 ? Math.max(...sequences) : 0;

  // Redirect to the canonical replay route (same-shell UnifiedRunWorkspace).
  redirect(buildReplayRoute(params.runId, maxSequence));
}
