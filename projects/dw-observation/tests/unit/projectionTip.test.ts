import { describe, expect, it } from "vitest";
import { decodeProjectionTip } from "@/lib/dwo/projectionTip";

describe("decodeProjectionTip", () => {
  it("accepts only the requested run and displayed ordinal", () => {
    const row = { run_id: "run-a", projection_ordinal: 42, sequence: 3 };
    expect(decodeProjectionTip(row, "run-a", 42)).toEqual({ ordinal: 42, sequence: 3 });
    expect(decodeProjectionTip(row, "run-b", 42)).toBeNull();
    expect(decodeProjectionTip(row, "run-a", 41)).toBeNull();
    expect(decodeProjectionTip({ ...row, sequence: -1 }, "run-a", 42)).toBeNull();
    expect(decodeProjectionTip(null, "run-a", 42)).toBeNull();
  });
});
