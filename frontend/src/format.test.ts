import { describe, expect, it } from "vitest";

import {
  direction,
  exitReasonWords,
  formatClockTime,
  formatDurationShort,
  formatNumber,
  formatPriceSol,
  formatSignedPct,
  formatSignedSol,
  formatUsdShort,
  rejectionReasonWords,
  sentenceCase,
  shortenMint,
} from "./format.js";

describe("number formatting", () => {
  it("shortens dollar figures", () => {
    expect(formatUsdShort(40_812.4)).toBe("$40.8k");
    expect(formatUsdShort(2_436.05)).toBe("$2.4k");
    expect(formatUsdShort(40_000)).toBe("$40k");
    expect(formatUsdShort(227_700)).toBe("$227.7k");
    expect(formatUsdShort(1_200_000)).toBe("$1.2M");
    expect(formatUsdShort(3_000_000_000)).toBe("$3B");
    expect(formatUsdShort(950)).toBe("$950");
    expect(formatUsdShort(0)).toBe("$0");
    expect(formatUsdShort(-2_500)).toBe("−$2.5k");
  });

  it("carries a figure that rounds up into the next unit", () => {
    expect(formatUsdShort(999_950)).toBe("$1M");
    expect(formatUsdShort(999.6)).toBe("$1k");
  });

  it("signs SOL and percent changes with a real minus and no sign on zero", () => {
    expect(formatSignedSol(1.25)).toBe("+1.2500");
    expect(formatSignedSol(-0.051325437)).toBe("−0.0513");
    expect(formatSignedSol(-0.00001)).toBe("0.0000");
    expect(formatSignedPct(12.5)).toBe("+12.50%");
    expect(formatSignedPct(-10.27)).toBe("−10.27%");
    expect(formatSignedPct(0)).toBe("0.00%");
  });

  it("formats plain numbers with grouping", () => {
    expect(formatNumber(7.925865397, 4)).toBe("7.9259");
    expect(formatNumber(12_345.6, 2)).toBe("12,345.60");
    expect(formatNumber(-0.5, 1)).toBe("−0.5");
  });

  it("reports direction from the rounded value", () => {
    expect(direction(0.2)).toBe("gain");
    expect(direction(-0.2)).toBe("loss");
    expect(direction(-0.00001)).toBe("flat");
  });

  it("formats short durations", () => {
    expect(formatDurationShort(45)).toBe("45s");
    expect(formatDurationShort(292)).toBe("4m 52s");
    expect(formatDurationShort(420)).toBe("7m");
    expect(formatDurationShort(3600)).toBe("1h");
    expect(formatDurationShort(4_620)).toBe("1h 17m");
    expect(formatDurationShort(183_600)).toBe("2d 3h");
    expect(formatDurationShort(86_400, { days: false })).toBe("24h");
    expect(formatDurationShort(-5)).toBe("0s");
  });

  it("writes tiny SOL prices with a subscript zero count and keeps the full value", () => {
    expect(formatPriceSol(0.000001773)).toEqual({ display: "0.0₅1773", full: "0.000001773" });
    expect(formatPriceSol(0.00002924)).toEqual({ display: "0.0₄2924", full: "0.00002924" });
    expect(formatPriceSol(0.00125)).toEqual({ display: "0.001250", full: "0.001250" });
    expect(formatPriceSol(0.00009999)).toEqual({ display: "0.0₄9999", full: "0.00009999" });
    // Rounding to four digits crosses a power of ten: 0.000099996 → 0.0001000.
    expect(formatPriceSol(0.000099996)).toEqual({ display: "0.0001000", full: "0.0001000" });
    expect(formatPriceSol(1.5)).toEqual({ display: "1.5000", full: "1.5000" });
    expect(formatPriceSol(0)).toEqual({ display: "0", full: "0" });
  });

  it("shortens mints and words codes", () => {
    expect(shortenMint("Ct6HvaYv79FVwyr73MrEYNvLdtQouLquVmmZnuEkpump")).toBe("Ct6H…pump");
    expect(shortenMint("Mint111")).toBe("Mint111");
    expect(sentenceCase("BUY_TRIGGERED")).toBe("Buy triggered");
    expect(exitReasonWords("UNCONFIRMED_PRE_BREAKEVEN_CUT")).toBe("Cut before breakeven");
    expect(exitReasonWords("CATASTROPHIC_HARD_STOP")).toBe("Hard stop hit");
    expect(exitReasonWords("FINAL_DISPOSAL_DELISTED")).toBe("Written off");
    expect(exitReasonWords("SOME_NEW_REASON")).toBe("Some new reason");
  });

  it("words watchlist rejection reasons, falling back to sentence case", () => {
    expect(rejectionReasonWords("EXCEEDED_MAX_WATCHLIST_AGE_20M")).toBe("Older than 20 min");
    expect(rejectionReasonWords("EXCEEDED_MAX_WATCHLIST_AGE_60M")).toBe("Older than 60 min");
    expect(rejectionReasonWords("EXCEEDED_MAX_ESTABLISHED_AGE_2H")).toBe("Older than 2 h");
    expect(rejectionReasonWords("REJECTED_UNLOCKED_LP_RISK")).toBe("LP not burned");
    expect(rejectionReasonWords("REJECTED_ACTIVE_FREEZE_AUTHORITY")).toBe(
      "Active freeze authority",
    );
    expect(rejectionReasonWords("DROPPED_CAPACITY")).toBe("Dropped capacity");
  });

  it("writes a clock time, with the date when it is not today", () => {
    const now = new Date(2026, 11, 10, 14, 5, 30).getTime();
    expect(formatClockTime(new Date(2026, 11, 10, 0, 0, 9).getTime(), now)).toBe("00:00:09");
    expect(formatClockTime(new Date(2026, 11, 9, 23, 59, 59).getTime(), now)).toBe("Dec 9, 23:59");
    expect(formatClockTime(new Date(2025, 11, 10, 8, 1, 0).getTime(), now)).toBe(
      "Dec 10, 2025, 08:01",
    );
  });
});
