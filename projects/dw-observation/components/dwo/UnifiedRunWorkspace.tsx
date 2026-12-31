"use client";

import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import type {
  UnifiedRunWorkspaceModel,
  WorkspaceMode,
} from "@/lib/runtime/unifiedRuntime";
import {
  unknownQualificationProjection,
  type QualificationProjection,
} from "@/lib/dwo/qualificationProjection";

import { activeStepIndex } from "@/lib/runtime/playbackPosition";
import WorkspaceHeader from "./WorkspaceHeader";
import RunStatusAxes from "./RunStatusAxes";
import ScenarioRunRail from "./ScenarioRunRail";
import RunHierarchy from "./RunHierarchy";
import RuntimeGraphCanvas from "./RuntimeGraphCanvas";
import NodeInspector from "./NodeInspector";
import NextFlowPanel from "./NextFlowPanel";
import RuntimePlayer from "./RuntimePlayer";
import ArtifactViewer from "./ArtifactViewer";

type InspectorTab =
  | "overview"
  | "files"
  | "artifacts"
  | "runbook"
  | "history"
  | "checkpoints"
  | "raw";

export default function UnifiedRunWorkspace({
  model,
  qualificationProjection,
  replayCursor,
  replayMode,
  replayTotal,
  onReplayCursorChange,
  onReplayModeChange,
}: {
  model: UnifiedRunWorkspaceModel;
  qualificationProjection?: QualificationProjection;
  replayCursor?: number;
  replayMode?: "LIVE" | "REPLAY";
  replayTotal?: number;
  onReplayCursorChange?: (cursor: number) => void;
  onReplayModeChange?: (mode: "LIVE" | "REPLAY") => void;
}) {
  const [mode, setMode] = useState<WorkspaceMode>(model.mode);
  const qualification =
    qualificationProjection ??
    unknownQualificationProjection(model.runId, "QUALIFICATION_READ_UNCONFIGURED");
  const projectionSync = model.projectionSyncState ?? (
    model.mode === "SIMULATED"
      ? "GAP"
      : model.canonicalHistoryAvailable
        ? "SYNCING"
        : model.projectionStatus === "PROJECTION_UNAVAILABLE"
          ? "DEGRADED"
          : "GAP"
  );
  const [cursor, setCursor] = useState(replayCursor ?? (model.mode === "REPLAY" ? Math.max(0, model.orderedSteps.length - 1) : 0));
  const [followCursor, setFollowCursor] = useState(true);
  const activeStep = activeStepIndex(model, cursor);
  const positions = model.mode !== "SIMULATED" ? model.replayOrdinals : undefined;
  const observedIndex = positions?.indexOf(model.observedOrdinal ?? -1) ?? -1;
  const durable = observedIndex >= 0;
  const activeNode = model.orderedSteps[activeStep]?.nodeId;
  const [selection, setSelection] = useState<{
    kind: "run" | "gate" | "node";
    id: string;
  }>({ kind: "node", id: (durable ? activeNode : model.orderedSteps[0]?.nodeId) ?? model.nodes[0]?.id ?? model.runId });
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("overview");
  const [playerSpeed, setPlayerSpeed] = useState(750);
  const [playing, setPlaying] = useState(false);
  const [hierarchyOpen, setHierarchyOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [artifact, setArtifact] = useState<{ runId: string; path: string; unavailableReason?: string } | null>(null);
  const artifactTrigger = useRef<HTMLElement | null>(null);
  const closeArtifact = useCallback(() => {
    setArtifact(null);
    requestAnimationFrame(() => artifactTrigger.current?.focus());
  }, []);

  const controlled = replayCursor !== undefined;
  const len = replayTotal ?? positions?.length ?? model.orderedSteps.length;
  const effectiveCursor = replayCursor ?? (durable ? observedIndex : cursor);
  const replayPosition = useRef(effectiveCursor);
  const replayMove = useRef(onReplayCursorChange);
  replayPosition.current = effectiveCursor;
  replayMove.current = onReplayCursorChange;
  const currentStep = model.orderedSteps[durable ? activeStep : Math.max(0, effectiveCursor - 1)];
  const currentNodeId = currentStep?.nodeId ?? null;

  const observedNodeIds = new Set(model.orderedSteps.map((step) => step.nodeId));
  const selectedNode = controlled
    ? model.nodes.find((n) => n.id === selection.id && observedNodeIds.has(n.id)) ?? null
    : model.nodes.find((n) => n.id === selection.id) ?? model.nodes.find((n) => n.id === currentNodeId) ?? null;

  const label = useMemo(() => {
    if (!selectedNode) return model.runId;
    return `${selectedNode.gateId ?? ""} · ${selectedNode.title}`;
  }, [selectedNode, model.runId]);

  // Real playback always loads the selected durable prefix. Only the fixture
  // player advances a local cursor through a precomputed scenario.
  const replayUrl = useCallback((ordinal: number) =>
    "/runs/" + encodeURIComponent(model.runId) + "?mode=replay&ordinal=" + ordinal, [model.runId]);
  useEffect(() => {
    if (!durable || model.mode !== "REPLAY") return;
    const speed = Number(new URLSearchParams(window.location.search).get("play"));
    if ([400, 750, 1200].includes(speed) && observedIndex < len - 1) {
      setPlayerSpeed(speed);
      setPlaying(true);
    }
  }, [durable, model.mode, observedIndex, len]);

  // Auto-advance for LIVE_SIM mode.
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPlay = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (len <= 0) {
      if (playing) stopPlay();
      return;
    }
    if (!playing) return;
    if (durable && positions) {
      const next = positions[observedIndex + 1] ?? positions[0];
      const handle = setTimeout(() => {
        window.location.replace(replayUrl(next) + "&play=" + playerSpeed);
      }, playerSpeed);
      return () => clearTimeout(handle);
    }
    const timer = setInterval(() => {
      if (controlled) {
        if (replayPosition.current >= len) { stopPlay(); return; }
        replayMove.current?.(Math.min(len, replayPosition.current + 1));
        return;
      }
      setCursor((c) => {
        if (c >= len - 1) {
          stopPlay();
          return c;
        }
        return c + 1;
      });
    }, playerSpeed);
    timerRef.current = timer;
    return () => {
      clearInterval(timer);
      if (timerRef.current === timer) timerRef.current = null;
    };
  }, [playing, playerSpeed, len, controlled, stopPlay, durable, positions, observedIndex, replayUrl]);

  const play = useCallback(() => {
    setPlaying((current) => !current);
  }, []);

  const goTo = useCallback(
    (c: number) => {
      stopPlay();
      const clamped = Math.max(0, Math.min(controlled ? len : len - 1, c));
      if (controlled) { onReplayCursorChange?.(clamped); return; }
      if (durable && positions) {
        window.location.assign(replayUrl(positions[clamped]));
        return;
      }
      const step = model.orderedSteps[clamped];
      if (model.mode !== "SIMULATED" && step?.ordinal !== undefined) {
        window.location.assign("/runs/" + encodeURIComponent(model.runId) + "?mode=replay&ordinal=" + step.ordinal);
        return;
      }
      setCursor(clamped);
      if (step) {
        setSelection({ kind: "node", id: step.nodeId });
      }
    },
    [len, model.orderedSteps, stopPlay, controlled, onReplayCursorChange, model.mode, model.runId, durable, positions, replayUrl],
  );

  const handleSelectNode = useCallback((nodeId: string) => {
    setSelection({ kind: "node", id: nodeId });
    const ix = model.orderedSteps.findIndex((s) => s.nodeId === nodeId);
    if (!controlled && ix >= 0) setCursor(ix);
  }, [model, controlled]);

  const handleSelectHierarchy = (runId: string) => {
    if (model.mode === "LIVE" && model.relationRevisionId) {
      if (runId !== model.runId) window.location.assign("/runs/" + encodeURIComponent(runId));
      return;
    }
    handleSelectNode(runId);
  };

  const handleOpenArtifact = useCallback((path: string, kind: string) => {
    if (kind !== "artifact") return;
    artifactTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setArtifact({ runId: selectedNode?.id ?? model.runId, path, unavailableReason: model.mode === "SIMULATED" ? undefined : "Evidence content access is not configured for this data source." });
  }, [model.runId, model.mode, selectedNode?.id]);

  const handleUserViewportInteract = useCallback(() => {
    setFollowCursor(false);
  }, []);

  const handleModeChange = useCallback((m: WorkspaceMode) => {
    if (model.mode !== "SIMULATED" && m !== model.mode) {
      const base = "/runs/" + encodeURIComponent(model.runId);
      if (m === "LIVE") window.location.assign(base);
      if (m === "REPLAY" && model.observedOrdinal !== undefined) window.location.assign(replayUrl(model.observedOrdinal));
      return;
    }
    if (controlled) { stopPlay(); onReplayModeChange?.(m === "LIVE" ? "LIVE" : "REPLAY"); return; }
    stopPlay();
    setMode(m);
    if (m === "LIVE") {
      const tip = Math.max(0, model.orderedSteps.length - 1);
      setCursor(tip);
      const step = model.orderedSteps[tip];
      if (step) setSelection({ kind: "node", id: step.nodeId });
    }
  }, [stopPlay, controlled, onReplayModeChange, model.orderedSteps, model.mode, model.runId, model.observedOrdinal, replayUrl]);

  return (
    <div className="dwo-workspace" data-testid="unified-run-workspace">
      <WorkspaceHeader model={model} mode={replayMode ?? mode} onModeChange={handleModeChange} />
      <RunStatusAxes
        projectionSync={projectionSync}
        view={(replayMode ?? mode) === "REPLAY" ? "REPLAY" : "CURRENT"}
        qualification={qualification}
      />
      <ScenarioRunRail model={model} selectedRunId={model.runId} onSelectRun={() => {}} />

      <div className="dwo-workspace-body">
        <div className="dwo-panel-toggles" aria-label="Workspace panels">
          <button
            type="button"
            aria-controls="dwo-hierarchy-panel"
            aria-expanded={hierarchyOpen}
            aria-label={`${hierarchyOpen ? "Hide" : "Show"} hierarchy`}
            onClick={() => setHierarchyOpen((open) => !open)}
          >
            {hierarchyOpen ? "Hide" : "Show"} hierarchy
          </button>
          <button
            type="button"
            aria-controls="dwo-inspector-panel"
            aria-expanded={inspectorOpen}
            aria-label={`${inspectorOpen ? "Hide" : "Show"} inspector`}
            onClick={() => setInspectorOpen((open) => !open)}
          >
            {inspectorOpen ? "Hide" : "Show"} inspector
          </button>
        </div>
        <aside id="dwo-hierarchy-panel" className="dwo-workspace-left" data-testid="workspace-left" hidden={!hierarchyOpen}>
          <RunHierarchy model={model} selectedId={model.relationRevisionId ? model.runId : selection.id}
            onSelect={handleSelectHierarchy} />
          <NextFlowPanel model={model} />
        </aside>

        <main className="dwo-workspace-center" data-testid="workspace-center">
          <ReactFlowProvider>
            <RuntimeGraphCanvas
              model={model}
              cursor={effectiveCursor}
              selection={selection}
              followCursor={followCursor}
              onSelectNode={handleSelectNode}
              onOpenArtifact={handleOpenArtifact}
              onUserViewportInteract={handleUserViewportInteract}
            />
          </ReactFlowProvider>
          <RuntimePlayer
            fixturePreview={model.mode === "SIMULATED"}
            cursorIsPrefix={controlled}
            cursor={effectiveCursor}
            len={len}
            mode={replayMode ?? mode}
            speed={playerSpeed}
            playing={playing}
            label={label}
            onFirst={() => goTo(0)}
            onPrev={() => goTo(effectiveCursor - 1)}
            onToggle={play}
            onNext={() => goTo(effectiveCursor + 1)}
            onLast={() => goTo(controlled ? len : len - 1)}
            onScrub={goTo}
            onMode={handleModeChange}
            onSpeed={setPlayerSpeed}
          />
        </main>

        <aside id="dwo-inspector-panel" className="dwo-workspace-right" data-testid="workspace-right" hidden={!inspectorOpen}>
          <NodeInspector
            node={selectedNode}
            activeTab={inspectorTab}
            onTabChange={setInspectorTab}
            onOpen={handleOpenArtifact}
          />
        </aside>
      </div>
      {artifact && <ArtifactViewer runId={artifact.runId} path={artifact.path} unavailableReason={artifact.unavailableReason} onClose={closeArtifact} />}
    </div>
  );
}