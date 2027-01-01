import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanup } from "@testing-library/react";
import TasksPage from "../../../app/tasks/page";

afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("TasksPage (/tasks) — fail-closed real-source entry", () => {
  it("shows source unavailability instead of fixture-backed tasks", async () => {
    const page = await TasksPage();
    render(page);

    expect(screen.getByText(/Task source unavailable/i)).toBeTruthy();
    expect(screen.queryByText("SCRUM-555")).toBeNull();
  });

  it("reports a valid empty topology export", async () => {
    const folder = await mkdtemp(join(tmpdir(), "dwo-task-source-"));
    try {
      const source = join(folder, "relations.jsonl");
      await writeFile(source, "", "utf8");
      vi.stubEnv("DWO_TASK_RELATIONS_PATH", source);
      render(await TasksPage());
      expect(screen.getByText(/topology export has no task relations/i)).toBeTruthy();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("rejects a partially corrupt export without listing its valid rows", async () => {
    const folder = await mkdtemp(join(tmpdir(), "dwo-task-source-"));
    try {
      const source = join(folder, "relations.jsonl");
      const row = {
        taskRef: "FUNCTIONAL-REVIEW", rootRunIds: ["root"], relationRevisionId: "r1",
        sourceSystem: "gwc", sourceRecordId: "record", sourceDigest: "sha256:" + "a".repeat(64),
        durablePosition: 1, supersedesRevisionId: null,
      };
      await writeFile(source, JSON.stringify(row) + "\n{broken");
      vi.stubEnv("DWO_TASK_RELATIONS_PATH", source);
      render(await TasksPage());
      expect(screen.getByText(/topology export is invalid/i)).toBeTruthy();
      expect(screen.queryByText("FUNCTIONAL-REVIEW")).toBeNull();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
  it("keeps the global Run Explorer link available", async () => {
    const page = await TasksPage();
    render(page);
    expect(screen.getByRole("link", { name: /Open Run Explorer/i }).getAttribute("href")).toBe("/runs");
  });
});

