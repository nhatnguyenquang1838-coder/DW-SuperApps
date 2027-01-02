import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { unknownQualificationProjection } from "@/lib/dwo/qualificationProjection";
import type { UnifiedRunWorkspaceModel } from "@/lib/runtime/unifiedRuntime";
import CurrentRunWorkspace from "@/components/dwo/CurrentRunWorkspace";

const transport = vi.hoisted(() => ({
  status: (_next: string) => {},
  invalidate: (_event: {payload: {run_id:string; projection_ordinal:number}}) => {},
  remove: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    channel: () => ({
      on(_:string, __:unknown, listener:typeof transport.invalidate) {
        transport.invalidate = listener;
        return this;
      },
      subscribe(listener:typeof transport.status) { transport.status = listener; },
    }),
    removeChannel: transport.remove,
  }),
}));
vi.mock("@/components/dwo/UnifiedRunWorkspace", () => ({
  default: ({model}:{model:UnifiedRunWorkspaceModel}) =>
    <span data-testid="sync-status">{model.projectionSyncState}/{model.observedOrdinal}</span>
}));

const initial: UnifiedRunWorkspaceModel = {
  runId:"R", mode:"LIVE", taskRef:null, status:"UNKNOWN", hierarchy:null, nodes:[], edges:[],
  currentSequence:1, orderedSteps:[], canonicalHistoryAvailable:true, projectionStatus:"AVAILABLE",
  projectionSyncState:"SYNCING", observedOrdinal:101, sourceDigest:null,
};
const qualification = unknownQualificationProjection("R","TEST");
const mount = () => render(<CurrentRunWorkspace initial={initial} attempts={[]} qualification={qualification} />);
const state = () => screen.getByTestId("sync-status").textContent;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("keeps a durable snapshot degraded if the browser has no subscription settings", () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY","");
  mount();
  expect(state()).toBe("DEGRADED/101");
});

it("waits for durable catch-up after a missed frame and rechecks on reconnect", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","https://example.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY","test");
  let ordinal = 101;
  const read = vi.fn(async () => ({ok:true, json:async()=>({
    model:{...initial, observedOrdinal:ordinal}, qualification, attempts:[],
  })}));
  vi.stubGlobal("fetch",read);
  const view = mount();
  expect(state()).toBe("SYNCING/101");
  act(() => transport.status("SUBSCRIBED"));
  await waitFor(() => expect(state()).toBe("LIVE/101"));
  act(() => transport.invalidate({payload:{run_id:"other",projection_ordinal:109}}));
  expect(read).toHaveBeenCalledTimes(1);
  act(() => transport.invalidate({payload:{run_id:"R",projection_ordinal:103}}));
  await waitFor(() => expect(state()).toBe("GAP/101"));
  act(() => transport.status("CHANNEL_ERROR"));
  expect(state()).toBe("DEGRADED/101");
  ordinal = 103;
  act(() => transport.status("SUBSCRIBED"));
  await waitFor(() => expect(state()).toBe("LIVE/103"));
  expect(read).toHaveBeenCalledTimes(3);
  view.unmount();
  expect(transport.remove).toHaveBeenCalledTimes(1);
});
it("keeps replay pinned while reconciling the current stream", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL","https://example.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY","test");
  vi.stubGlobal("fetch",vi.fn(async () => ({ok:true,json:async()=>({
    model:{...initial, observedOrdinal:103}, qualification, attempts:[],
  })})));
  render(<CurrentRunWorkspace initial={{...initial,mode:"REPLAY"}} attempts={[]} qualification={qualification} />);
  act(() => transport.status("SUBSCRIBED"));
  await waitFor(() => expect(state()).toBe("LIVE/101"));
});
