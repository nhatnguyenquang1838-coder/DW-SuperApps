"use client";

import { useEffect, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import type { UnifiedRunWorkspaceModel } from "@/lib/runtime/unifiedRuntime";
import type { QualificationProjection, ProjectionSyncStatus } from "@/lib/dwo/qualificationProjection";
import { workspaceSync } from "@/lib/runtime/workspaceSync";
import type { TestAttempt } from "@/lib/dwo/testAttempts";
import TestAttempts from "./TestAttempts";
import UnifiedRunWorkspace from "./UnifiedRunWorkspace";

type Snapshot = { attempts: TestAttempt[]; model: UnifiedRunWorkspaceModel; qualification: QualificationProjection };

export default function CurrentRunWorkspace({ initial, qualification, attempts }: {
  attempts: TestAttempt[];
  initial: UnifiedRunWorkspaceModel; qualification: QualificationProjection;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ model: initial, qualification, attempts });
  const [sync, setSync] = useState<ProjectionSyncStatus>("SYNCING");
  const runId = initial.runId;

  useEffect(() => {
    let disposed = false;
    let connected = false;
    let required = initial.observedOrdinal ?? 0;
    let revision = 0;
    let reading = false;
    let active: AbortController | undefined;
    const deadline = setTimeout(() => {
      if (!disposed && !connected) setSync("DEGRADED");
    }, 10000);
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    // Broadcast only invalidates the snapshot. Never use its body as a verdict.
    async function refresh() {
      if (disposed) return;
      const ticket = ++revision;
      if (reading) return;
      reading = true;
      const controller = new AbortController();
      active = controller;
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch("/api/dwo/runs/" + encodeURIComponent(runId) + "/snapshot", {
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("snapshot unavailable");
        const next: Snapshot = await response.json();
        if (disposed || ticket !== revision) return;
        if (next.model.runId !== runId || next.qualification.runId !== runId) throw new Error("run mismatch");
        const state = workspaceSync(next.model, connected, required);
        if (state !== "GAP" && (next.model.observedOrdinal ?? 0) >= required) {
          required = next.model.observedOrdinal ?? required;
          if (initial.mode === "LIVE") setSnapshot(next);
        }
        setSync(state);
      } catch {
        if (!disposed && ticket === revision) setSync("DEGRADED");
      } finally {
        clearTimeout(timeout);
        active = undefined;
        reading = false;
        if (!disposed && ticket !== revision) void refresh();
      }
    }
    const client = url && key ? createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }) : null;
    const channel = client?.channel("observatory:" + runId);
    if (channel) {
      channel.on("broadcast", { event: "projection_event" }, ({ payload }) => {
        if (disposed || payload?.run_id !== runId || !Number.isSafeInteger(payload.projection_ordinal)) return;
        required = Math.max(required, payload.projection_ordinal);
        setSync(connected ? "SYNCING" : "DEGRADED");
        void refresh();
      }).subscribe(status => {
        if (disposed) return;
        connected = status === "SUBSCRIBED";
        setSync(connected ? "SYNCING" : "DEGRADED");
        if (connected) void refresh();
      });
    } else setSync("DEGRADED");
    // Reconcile even if a broadcast was lost after a successful DB commit.
    const poll = setInterval(() => { if (!reading) void refresh(); }, 15000);
    return () => {
      disposed = true;
      clearTimeout(deadline);
      active?.abort();
      clearInterval(poll);
      if (client && channel) void client.removeChannel(channel);
    };
  }, [runId, initial.mode, initial.observedOrdinal]);

  return <>
    <TestAttempts rows={snapshot.attempts} />
    <UnifiedRunWorkspace model={{ ...snapshot.model, projectionSyncState: sync }}
    qualificationProjection={snapshot.qualification} />
  </>;
}
