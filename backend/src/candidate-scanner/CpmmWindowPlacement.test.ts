import { describe, expect, it } from "vitest";

import { placeCpmmWindowRecord } from "./CpmmWindowPlacement.js";

describe("CPMM cutoff placement", () => {
  const bounds = {
    cutoffSlot: 476375064,
    cutoffMs: 1796173042000,
    startMs: 1796172982000,
    endMs: 1796173042000,
  };

  it.each([
    ["failed transaction", 476375375],
    ["unsupported instruction", 476375451],
  ])("AW03-FA01: %s with a corroborated post-cutoff slot and no block time", (_kind, slot) => {
    expect(placeCpmmWindowRecord(slot, null, bounds, true)).toBe("AFTER_CUTOFF");
    expect(placeCpmmWindowRecord(slot, null, bounds, false)).toBe("UNKNOWN");
  });

  it("AW03-FA02: slots at or below cutoff do not prove a null-time placement", () => {
    expect(placeCpmmWindowRecord(bounds.cutoffSlot, null, bounds, true)).toBe("UNKNOWN");
    expect(placeCpmmWindowRecord(bounds.cutoffSlot - 1, null, bounds, true)).toBe("UNKNOWN");
    expect(placeCpmmWindowRecord(null, null, bounds, false)).toBe("UNKNOWN");
    expect(placeCpmmWindowRecord(bounds.cutoffSlot, bounds.startMs / 1000, bounds, false)).toBe(
      "IN",
    );
    expect(placeCpmmWindowRecord(bounds.cutoffSlot, bounds.endMs / 1000, bounds, false)).toBe(
      "OUT",
    );
  });
});
