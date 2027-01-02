import { requireSession } from "@/lib/dwo/session";
import { readProjectionTip } from "@/lib/dwo/projectionTip";
import { readTestAttempts } from "@/lib/dwo/testAttempts";
// Server Component (Next.js App Router) — UnifiedRunWorkspace shell.
//
// REAL mode: reads exact stored run data through the publishable/RLS-compatible
// server path (lib/serverRunRead.readServerRunDetail). NO fixture fallback.
//
// MOCK mode (OBSERVATORY_DATA_SOURCE=mock): deterministic fixture-backed review
// path — same shell component, different data source.
//
// FIXTURE mode (OBSERVATORY_DATA_SOURCE=fixture): DWO-UR-30-V1 catalog-backed
// review path via fixtureScenarioAdapter.
//
// Both modes render through the same UnifiedRunWorkspace component tree per
// TECH_SPEC §6 — no bespoke fixture workspace, no legacy duplicate UI.

// NOTE: this route exports ONLY `default`. Next.js 14 rejects any other export
// through the generated `.next/types` constraint, so the data-source dispatch
// lives in lib/runtime/buildWorkspaceModel.ts where it is directly unit-testable.

import CurrentRunWorkspace from "@/components/dwo/CurrentRunWorkspace";
import UnifiedRunWorkspace from "@/components/dwo/UnifiedRunWorkspace";
import { buildWorkspaceModel } from "@/lib/runtime/buildWorkspaceModel";
import { isLocalFixturePreview } from "@/lib/dwo/requestDataSource";
import { readWorkspaceQualification } from "@/lib/dwo/admission";
import { loadFixtureQualificationReceipt, fixtureReceiptToProjection } from "@/lib/dwo/fixtureQualification";
import { deriveCurrentFixtureSubjectDigest } from "@/lib/dwo/currentFixtureSubject";
import { createFixtureReplaySession } from "@/lib/dwo/fixtureReplaySession";
import { fixturePackForRun } from "@/lib/dwo/fixturePreviewCatalog";
import { unknownQualificationProjection } from "@/lib/dwo/qualificationProjection";
import type { QualificationProjection } from "@/lib/dwo/qualificationProjection";
import Link from "next/link";
import recursiveScenario from '@/dwo-v2/fixtures/DWO-WORK-DEMO-V1/recursive-scenario.json';
import RecursiveFixturePlayback from '@/components/dwo/RecursiveFixturePlayback';

export default async function RunDetailPage({
  params,
  searchParams,
}: {
  params: { runId: string };
  searchParams: { mode?: string; seq?: string; ordinal?: string };
}) {
  await requireSession();
  const fixtureMode = isLocalFixturePreview();
  const dataSource =
    fixtureMode ? "fixture"
    : process.env.OBSERVATORY_DATA_SOURCE === "mock" ? "mock"
    : "real";

  // Parse replay query params (Next.js 14.2.5 — synchronous searchParams).
  const byOrdinal = dataSource === "real" && searchParams.ordinal !== undefined;
  const position = byOrdinal ? searchParams.ordinal : searchParams.seq;
  const replaySeq = searchParams.mode === "replay" && position !== undefined
    ? (/^[0-9]+$/.test(position) ? Number(position) : -1)
    : undefined;

  // Build the unified model from the selected data source.
  const { model } = await buildWorkspaceModel(
    params.runId,
    dataSource,
    replaySeq,
    undefined,
    byOrdinal
  );

  const storedTip = dataSource === "real" && model.mode === "LIVE" &&
    model.projectionStatus === "AVAILABLE" && model.observedOrdinal !== undefined
    ? await readProjectionTip(model.runId, model.observedOrdinal)
    : null;
  const qualificationProjection: QualificationProjection = fixtureMode
    ? fixtureReceiptToProjection(
        params.runId,
        loadFixtureQualificationReceipt(params.runId),
        deriveCurrentFixtureSubjectDigest(params.runId),
      )
    : model.mode === "REPLAY"
      ? unknownQualificationProjection(params.runId, "HISTORICAL_RECEIPT_NOT_BOUND")
      : await readWorkspaceQualification(model);
  const fixtureReplay = fixtureMode ? createFixtureReplaySession(params.runId) : null;
  const recursive = fixtureMode && params.runId === recursiveScenario.rootRunId;
  const scenarioEvents = recursive
    ? model.nodes.flatMap(node => [...(createFixtureReplaySession(node.id)?.events ?? [])])
        .sort((a, b) => Number(a.ordinal) - Number(b.ordinal))
    : [];

  // ---------------- unified workspace — single render, both modes ----------------
  return (
    <section className="space-y-8">
      {fixtureMode && (
        <div
          className="flex items-center gap-3 rounded-md border px-4 py-2"
          style={{ borderColor: 'var(--dwo-color-state-amber)', background: 'var(--dwo-color-bg-subtle)' }}
          data-testid="dev-fixture-indicator"
        >
          <strong className="rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest" style={{ background: 'var(--dwo-color-state-amber)', color: 'var(--dwo-color-bg-canvas)' }}>DEV FIXTURE</strong>
          <span className="text-xs" style={{ color: 'var(--dwo-color-text-muted)' }}>{fixturePackForRun(params.runId)} · synthetic read-only local preview · not real execution or qualification</span>
          <span className="ml-auto text-xs" style={{ color: 'var(--dwo-color-text-muted)' }} data-testid="dev-fixture-taskref">
            task: <strong>{model.taskRef ?? '—'}</strong>
          </span>
        </div>
      )}
      {storedTip && (
        <Link
          className="inline-block rounded border px-3 py-1.5 text-sm"
          href={`/runs/${encodeURIComponent(model.runId)}?mode=replay&ordinal=${storedTip.ordinal}`}
          data-testid="open-stored-projection-position"
        >
          Replay stored position {storedTip.ordinal} (sequence {storedTip.sequence})
        </Link>
      )}
      {recursive ? <RecursiveFixturePlayback model={model} events={scenarioEvents}
        milestones={recursiveScenario.milestones} initialCursor={replaySeq ?? recursiveScenario.initialPrefixCursor} /> : dataSource === "real" && (model.mode === "LIVE" || (model.mode === "REPLAY" && model.projectionStatus === "AVAILABLE")) ? (
        <CurrentRunWorkspace key={JSON.stringify([model.runId, model.mode, model.observedOrdinal])} attempts={await readTestAttempts(model)} initial={model} qualification={qualificationProjection} />
      ) : <UnifiedRunWorkspace
        model={model}
        qualificationProjection={qualificationProjection}
      />}
      {fixtureMode && (
        <div>
          {fixtureReplay ? (
            <Link
              href={`/runs/${encodeURIComponent(params.runId)}/replay`}
              className="inline-block rounded border px-3 py-1.5 text-sm"
              style={{ borderColor: 'var(--dwo-color-border-default)', background: 'var(--dwo-color-bg-subtle)', color: 'var(--dwo-color-text-primary)' }}
              data-testid="fixture-open-replay"
            >
              Open fixture replay → ({recursive ? scenarioEvents.length : fixtureReplay.total} events)
            </Link>
          ) : (
            <span data-testid="fixture-replay-unavailable" className="text-xs" style={{ color: 'var(--dwo-color-text-muted)' }}>
              Replay UNAVAILABLE — incompatible or no canonical fixture history.
            </span>
          )}
        </div>
      )}
    </section>
  );
}