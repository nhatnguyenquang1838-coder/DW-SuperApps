import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import RuntimeGraphCanvas from "@/components/login-epic/RuntimeGraphCanvas";
import { loadLoginEpicFixture } from "@/lib/loginEpicFixture";
import { getRun } from "@/lib/loginEpicRuntimeGraph";

type Card = { type: string; data: { onOpen: (path: string, kind: string) => void } };
vi.mock("@xyflow/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("@xyflow/react")>(),
  useReactFlow: () => ({}),
  ReactFlow: ({ nodes }: { nodes: Card[] }) => {
    const card = nodes.find(node => node.type === "runtimeNode")!;
    return <button onClick={() => card.data.onOpen("gate.json", "json")}>Open artifact</button>;
  },
}));

it("opens an artifact with the current handler when only the handler changes", () => {
  const run = getRun(loadLoginEpicFixture(), "LOGIN-R00-EPIC-BOOT");
  const props = {
    run, cursor: 0, selection: { kind: "run" as const, id: run.id },
    followCursor: false, onSelectNode: vi.fn(), onUserViewportInteract: vi.fn(),
  };
  const previous = vi.fn();
  const current = vi.fn();
  const { rerender } = render(<RuntimeGraphCanvas {...props} onOpenArtifact={previous} />);
  rerender(<RuntimeGraphCanvas {...props} onOpenArtifact={current} />);
  fireEvent.click(screen.getByRole("button", { name: "Open artifact" }));
  expect(current).toHaveBeenCalledWith("gate.json", "json");
  expect(previous).not.toHaveBeenCalled();
});
