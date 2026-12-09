/**
 * S0 V4 baseline for PaperRequestSession (V4-R2): see PaperRequestSession.v4-baseline.test-support.ts.
 * Set V5_S0_WRITE_GOLDENS=1 to (re)write the golden; otherwise the golden is compared.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  runAllBaselines,
  V4_BASELINE_GOLDEN,
} from "./PaperRequestSession.v4-baseline.test-support.js";

describe("S0: PaperRequestSession V4 baseline (V4-R2)", () => {
  it("reproduces the golden captured at 9cc5078: results, ledger, refusals, clock reads and timers", async () => {
    const actual = await runAllBaselines();
    if (process.env.V5_S0_WRITE_GOLDENS === "1") {
      writeFileSync(V4_BASELINE_GOLDEN, `${JSON.stringify(actual, null, 2)}\n`, { flag: "wx" });
    }
    expect(existsSync(V4_BASELINE_GOLDEN)).toBe(true);
    expect(actual).toEqual(JSON.parse(readFileSync(V4_BASELINE_GOLDEN, "utf8")));
  });

  it("is deterministic across two runs in one process", async () => {
    expect(await runAllBaselines()).toEqual(await runAllBaselines());
  });
});
