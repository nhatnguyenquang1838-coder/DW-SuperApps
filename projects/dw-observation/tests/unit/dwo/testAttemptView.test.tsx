import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import TestAttempts from "@/components/dwo/TestAttempts";
import type { TestAttempt } from "@/lib/dwo/testAttempts";

afterEach(cleanup);

const failed: TestAttempt = {
  campaign_id:"R2", case_id:"I08", attempt_id:"red-1", previous_attempt_id:null,
  run_id:"R", gwc_sha:"a".repeat(40), dwo_sha:"b".repeat(40), evidence_refs:["trace-red"],
  gwc:"PASS", feed:"PASS", ui:"FAIL", integrated:"FAIL",
};

it("shows the failed attempt, retest and evidence independently, with working filters", () => {
  render(<TestAttempts rows={[failed, {...failed, attempt_id:"green-2", previous_attempt_id:"red-1",
    ui:"PASS",integrated:"PASS",evidence_refs:["trace-green"]}]} />);
  expect(screen.getByText("trace-red")).toBeTruthy();
  expect(screen.getByText("trace-green")).toBeTruthy();
  expect(screen.getByText(/after red-1/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Result filter"),{target:{value:"FAIL"}});
  expect(screen.queryByText("trace-green")).toBeNull();
  expect(screen.getByText("trace-red")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Result filter"),{target:{value:"ALL"}});
  fireEvent.change(screen.getByLabelText("Filter attempts"),{target:{value:"green-2"}});
  expect(screen.getByText("trace-green")).toBeTruthy();
  expect(screen.queryByText("trace-red")).toBeNull();
});

it("does not display a verdict without matching runner artifacts", () => {
  render(<TestAttempts rows={[]} />);
  expect(screen.getByRole("status").textContent).toContain("UNKNOWN");
  expect(screen.queryByText("PASS")).toBeNull();
});
