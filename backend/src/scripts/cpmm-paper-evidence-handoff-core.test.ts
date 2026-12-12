/**
 * Step 8 CPMM paper evidence handoff, the pure core: stage table, refusal engine and canonical
 * report text (design docs/research-planning/cpmm-step8-evidence-handoff-design.md, revision 9,
 * §3.8 and §3.8.1). Synthetic and offline: no credential, request, configuration or write.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  CPMM_HANDOFF_FLAGS,
  CPMM_HANDOFF_LIMITATIONS,
  CPMM_HANDOFF_MARKET_FIELDS,
  CPMM_HANDOFF_STAGES,
  canonicalCpmmHandoffJson,
  runCpmmHandoffStages,
  type CpmmHandoffStageCheck,
  type CpmmHandoffStageId,
} from "./cpmm-paper-evidence-handoff-core.js";

const DESIGN = readFileSync(
  fileURLToPath(
    new URL(
      "../../../docs/research-planning/cpmm-step8-evidence-handoff-design.md",
      import.meta.url,
    ),
  ),
  "utf8",
);
const section = (from: string, to: string): string => {
  const start = DESIGN.indexOf(from);
  const end = DESIGN.indexOf(to, start + 1);
  expect(start, from).toBeGreaterThanOrEqual(0);
  expect(end, to).toBeGreaterThan(start);
  return DESIGN.slice(start, end);
};
const CODE_TABLE = section("#### 3.8.1 Codes and triggers", "### 3.9 ");

const passing = (): Record<CpmmHandoffStageId, CpmmHandoffStageCheck> => ({
  S1: () => [],
  S2: () => [],
  S3: () => [],
  S4: () => [],
  S5: () => [],
  S6: () => [],
  S7: () => [],
});
const statuses = (o: ReturnType<typeof runCpmmHandoffStages>) =>
  o.stages.map((s) => `${s.stage}:${s.status}`);

describe("Step 8 handoff core: the stage table (§3.8, §3.8.1)", () => {
  it("the seven stages and their codes, in order, are exactly the revision 9 table", () => {
    expect(CPMM_HANDOFF_STAGES.map((s) => [s.id, s.name])).toEqual([
      ["S1", "EVIDENCE"],
      ["S2", "QUALIFICATION"],
      ["S3", "IDENTITY_AND_TIME"],
      ["S4", "FLOW"],
      ["S5", "SECURITY_VALUES"],
      ["S6", "LP"],
      ["S7", "MARKET_INPUTS"],
    ]);
    expect(Object.fromEntries(CPMM_HANDOFF_STAGES.map((s) => [s.id, s.codes]))).toEqual({
      S1: [
        "MANIFEST_VERSION_UNSUPPORTED",
        "SECURITY_ABSENT",
        "EVIDENCE_INTEGRITY_FAILED",
        "EVIDENCE_MISSING",
        "EVIDENCE_BINDING_MISMATCH",
        "SECURITY_CHECK_FAILED",
        "EVIDENCE_NOT_VERIFIED",
        "PAPER_ONLY",
      ],
      S2: [
        "QUALIFICATION_STATUS",
        "CONTRADICTED_GATE11_INPUTS",
        "CONTRADICTED_FLAGS",
        "PROVENANCE_MISMATCH",
      ],
      S3: ["IDENTITY_MISMATCH", "GATE11_BINDING_MISMATCH", "STALE_AT_D", "NOT_AS_OF_D"],
      S4: [
        "MISSING_WINDOW_START",
        "MISSING_WINDOW_END",
        "MISSING_EPOCH",
        "MISSING_BUYS",
        "MISSING_SELLS",
        "MISSING_FLOW_RATIO",
        "MISSING_UNIT",
        "MISSING_OUTCOME",
        "MISSING_PAPER_ONLY_FLOW_ELIGIBLE",
        "MISSING_PAPER_FLOW_ELIGIBLE_AS_OF_DECISION",
        "MISSING_QUALIFICATION_REASON",
        "MISSING_PROVIDER_ASSUMPTIONS",
        "MISSING_UNCERTAINTIES",
        "FLOW_WINDOW_MISMATCH",
        "CONTRADICTED_FLOW_OUTCOME",
        "CONTRADICTED_EMPTY_WINDOW",
        "FLOW_RATIO_MISMATCH",
      ],
      S5: [
        "MISSING_MINT_AUTHORITY_DISABLED",
        "MISSING_FREEZE_AUTHORITY_DISABLED",
        "MISSING_SPL_TOKEN_PROGRAM",
        "MISSING_RUG_SCORE",
        "MISSING_HAS_DANGER_RISK",
        "MISSING_TOP10_HOLDER_PCT",
        "MISSING_HOLDERS_COUNT",
        "MISSING_BUNDLER_PCT",
        "UNIT_OUT_OF_RANGE",
      ],
      S6: ["LP_BINDING_MISMATCH", "LP_ARITHMETIC"],
      S7: [
        "MARKET_SOURCE_UNDECIDED",
        "MARKET_IDENTITY_MISMATCH",
        "MARKET_FUTURE_DATED",
        "MARKET_COMPLETED_AFTER_D",
        "MARKET_STALE_AT_D",
        "MARKET_SLOT_MISMATCH",
        "MARKET_EVIDENCE_MISSING",
        "MARKET_NOT_RECOMPUTED",
        "MARKET_UNIT_UNLABELLED",
        "MISSING_LIQUIDITY",
        "MISSING_MARKET_CAP",
        "MISSING_LMC_RATIO",
        "MISSING_ASSET_AGE",
        "MISSING_VOLUME5M",
        "MISSING_BUYS5M",
        "MISSING_SELLS5M",
        "MISSING_BUY_TO_SELL_RATIO",
        "MISSING_SYMBOL",
        "MISSING_MOMENTUM5M",
        "MISSING_PRICE_CHANGE_1H",
        "MISSING_MAX_SINGLE_DISPOSAL",
      ],
    });
    // A code belongs to exactly one stage.
    const all = CPMM_HANDOFF_STAGES.flatMap((s) => s.codes);
    expect(new Set(all).size).toBe(all.length);
    expect(Object.isFrozen(CPMM_HANDOFF_STAGES)).toBe(true);
    expect(Object.isFrozen(CPMM_HANDOFF_STAGES[0]!.codes)).toBe(true);
  });

  it("the design's §3.8 and §3.8.1 name every code, in the table's order (drift check)", () => {
    // The §3.8 stage table lists each stage's codes in order (S4, S5 and S7 by MISSING_<FIELD>).
    const stageTable = section("| Stage ", "**What this means today.**");
    const rowCodes = (label: string): string[] => {
      const row = stageTable.split("\n").find((l) => l.startsWith(`| **${label}**`));
      expect(row, label).toBeDefined();
      const last = row!.split("|").at(-2)!;
      return [...last.matchAll(/`([A-Z0-9_<>]+)`/g)].map((m) => m[1]!);
    };
    expect(rowCodes("S1 Evidence")).toEqual(CPMM_HANDOFF_STAGES[0]!.codes);
    expect(rowCodes("S2 Qualification")).toEqual(CPMM_HANDOFF_STAGES[1]!.codes);
    expect(rowCodes("S3 Identity and time")).toEqual(CPMM_HANDOFF_STAGES[2]!.codes);
    expect(rowCodes("S4 Flow")).toEqual([
      "MISSING_<FIELD>",
      ...CPMM_HANDOFF_STAGES[3]!.codes.filter((c) => !c.startsWith("MISSING_")),
    ]);
    expect(rowCodes("S6 LP")).toEqual(CPMM_HANDOFF_STAGES[5]!.codes);
    // §3.8.1 names every code, and the field codes in their order.
    for (const code of CPMM_HANDOFF_STAGES.flatMap((s) => s.codes)) {
      expect(CODE_TABLE, code).toContain(`\`${code}\``);
    }
    const positions = (codes: readonly string[]) =>
      codes.map((c) => CODE_TABLE.indexOf(`\`${c}\``));
    // S7's field table comes before its MB rules in §3.8.1, so each group is checked on its own.
    const groups = CPMM_HANDOFF_STAGES.flatMap((s) =>
      s.id === "S7"
        ? [
            s.codes.filter((c) => c.startsWith("MARKET_")),
            s.codes.filter((c) => c.startsWith("MISSING_")),
          ]
        : [s.codes],
    );
    for (const codes of groups) {
      const p = positions(codes);
      expect(
        [...p].sort((a, b) => a - b),
        codes.join(),
      ).toEqual(p);
    }
  });

  it("the S7 market fields carry the §3.8.1 codes, units and windows (MB7, MB8)", () => {
    for (const f of CPMM_HANDOFF_MARKET_FIELDS) {
      const row = CODE_TABLE.split("\n").find((l) => l.startsWith(`| \`${f.field}\``));
      expect(row, f.field).toBeDefined();
      const cells = row!
        .split("|")
        .slice(1, -1)
        .map((c) => c.trim());
      expect(cells, f.field).toEqual([
        `\`${f.field}\``,
        f.code === null ? "none (not a gate input)" : `\`${f.code}\``,
        `\`${f.unit}\``,
        `\`${f.window}\``,
      ]);
    }
    expect(CPMM_HANDOFF_MARKET_FIELDS.map((f) => f.field)).toEqual([
      "liquidityUsd",
      "marketCapUsd",
      "lmcRatio",
      "assetAgeSeconds",
      "volume5mUsd",
      "buys5m",
      "sells5m",
      "buyToSellRatio",
      "symbol",
      "momentum5mBps",
      "priceChange1hPct",
      "maxSingleDisposalUsd",
      "spotPriceSol",
      "spotPriceUsd",
    ]);
  });

  it("flags are literal false and frozen; the limitations are the §2 Carried row verbatim", () => {
    expect(CPMM_HANDOFF_FLAGS).toEqual({
      strategyGateAdmitted: false,
      isPaperQualified: false,
      orderPlaced: false,
      walletChanged: false,
    });
    expect(Object.isFrozen(CPMM_HANDOFF_FLAGS)).toBe(true);
    const carried = DESIGN.split("\n").find((l) => l.startsWith("| Carried "));
    expect(carried).toBeDefined();
    const rule = carried!.split("|").at(-2)!.trim();
    expect(rule.split("; ")).toEqual(CPMM_HANDOFF_LIMITATIONS);
  });
});

describe("Step 8 handoff core: the refusal engine (§3.8, D14)", () => {
  it("all seven passing stages are ACCEPTED with no refusal", () => {
    const o = runCpmmHandoffStages(passing());
    expect(o.handoff).toBe("ACCEPTED");
    expect(o.refusal).toBeNull();
    expect(statuses(o)).toEqual([
      "S1:PASSED",
      "S2:PASSED",
      "S3:PASSED",
      "S4:PASSED",
      "S5:PASSED",
      "S6:PASSED",
      "S7:PASSED",
    ]);
  });

  it("HP1 (order): S1 refuses; S2–S7 are NOT_CHECKED and their checks never run, so no market code is listed", () => {
    const later = vi.fn(() => ["MISSING_LIQUIDITY", "MISSING_MAX_SINGLE_DISPOSAL"]);
    const o = runCpmmHandoffStages({
      ...passing(),
      S1: () => ["MANIFEST_VERSION_UNSUPPORTED"],
      S7: later,
    });
    expect(o.handoff).toBe("REFUSED");
    expect(o.refusal).toEqual({
      primary: "MANIFEST_VERSION_UNSUPPORTED",
      all: ["MANIFEST_VERSION_UNSUPPORTED"],
    });
    expect(statuses(o)).toEqual([
      "S1:REFUSED",
      "S2:NOT_CHECKED",
      "S3:NOT_CHECKED",
      "S4:NOT_CHECKED",
      "S5:NOT_CHECKED",
      "S6:NOT_CHECKED",
      "S7:NOT_CHECKED",
    ]);
    expect(later).not.toHaveBeenCalled();
    expect(o.stages.slice(1).every((s) => s.codes.length === 0)).toBe(true);
  });

  it("HP2 (order): codes are put in the stage's order whatever order the checks found them in", () => {
    const o = runCpmmHandoffStages({
      ...passing(),
      S1: () => ["SECURITY_ABSENT", "MANIFEST_VERSION_UNSUPPORTED", "SECURITY_ABSENT"],
    });
    expect(o.refusal).toEqual({
      primary: "MANIFEST_VERSION_UNSUPPORTED",
      all: ["MANIFEST_VERSION_UNSUPPORTED", "SECURITY_ABSENT"],
    });
    expect(o.stages[0]!.codes).toEqual(["MANIFEST_VERSION_UNSUPPORTED", "SECURITY_ABSENT"]);
  });

  it("HP3 (order): an S3 refusal lists both identity codes; S4–S7 are NOT_CHECKED, so the disposal code is not listed", () => {
    const s7 = vi.fn(() => ["MISSING_MAX_SINGLE_DISPOSAL"]);
    const o = runCpmmHandoffStages({
      ...passing(),
      S3: () => ["GATE11_BINDING_MISMATCH", "IDENTITY_MISMATCH"],
      S7: s7,
    });
    expect(o.refusal).toEqual({
      primary: "IDENTITY_MISMATCH",
      all: ["IDENTITY_MISMATCH", "GATE11_BINDING_MISMATCH"],
    });
    expect(statuses(o)).toEqual([
      "S1:PASSED",
      "S2:PASSED",
      "S3:REFUSED",
      "S4:NOT_CHECKED",
      "S5:NOT_CHECKED",
      "S6:NOT_CHECKED",
      "S7:NOT_CHECKED",
    ]);
    expect(o.refusal!.all).not.toContain("MISSING_MAX_SINGLE_DISPOSAL");
    expect(s7).not.toHaveBeenCalled();
  });

  it("a code that does not belong to its stage is a programming error and throws", () => {
    expect(() =>
      runCpmmHandoffStages({ ...passing(), S2: () => ["MANIFEST_VERSION_UNSUPPORTED"] }),
    ).toThrow("HANDOFF_STAGE_CODE_UNKNOWN:S2:MANIFEST_VERSION_UNSUPPORTED");
    expect(() =>
      runCpmmHandoffStages({ ...passing(), S7: () => ["MISSING_SPOT_PRICE_SOL"] }),
    ).toThrow("HANDOFF_STAGE_CODE_UNKNOWN:S7:MISSING_SPOT_PRICE_SOL");
  });

  it("the outcome is deeply frozen", () => {
    const o = runCpmmHandoffStages({ ...passing(), S7: () => ["MISSING_MAX_SINGLE_DISPOSAL"] });
    expect(Object.isFrozen(o)).toBe(true);
    expect(Object.isFrozen(o.stages[6])).toBe(true);
    expect(Object.isFrozen(o.refusal!.all)).toBe(true);
  });
});

describe("Step 8 handoff core: the canonical report text (HQ17, HP6)", () => {
  it("HP6 (order): HP3's and HP4's outcomes, each produced twice, give byte-identical text with no clock field", () => {
    const hp3 = () =>
      runCpmmHandoffStages({
        ...passing(),
        S3: () => ["IDENTITY_MISMATCH", "GATE11_BINDING_MISMATCH"],
      });
    const hp4 = () =>
      runCpmmHandoffStages({ ...passing(), S7: () => ["MISSING_MAX_SINGLE_DISPOSAL"] });
    for (const make of [hp3, hp4]) {
      const a = canonicalCpmmHandoffJson(make());
      const b = canonicalCpmmHandoffJson(make());
      expect(a).toBe(b);
      expect(a).not.toMatch(/"(generatedAt|createdAt|timestamp|now|wallClock)[A-Za-z]*"/i);
    }
  });

  it("keys are sorted at every depth, with two-space indentation and a final newline", () => {
    expect(canonicalCpmmHandoffJson({ b: 1, a: { d: [3, { f: 1, e: 2 }], c: null } })).toBe(
      '{\n  "a": {\n    "c": null,\n    "d": [\n      3,\n      {\n        "e": 2,\n        "f": 1\n      }\n    ]\n  },\n  "b": 1\n}\n',
    );
    expect(canonicalCpmmHandoffJson({ x: -0 })).toBe('{\n  "x": 0\n}\n');
  });

  it("values JSON would drop or rewrite silently are refused", () => {
    expect(() => canonicalCpmmHandoffJson({ a: Number.NaN })).toThrow(
      "HANDOFF_JSON_NON_FINITE:$.a",
    );
    expect(() => canonicalCpmmHandoffJson({ a: [Infinity] })).toThrow(
      "HANDOFF_JSON_NON_FINITE:$.a[0]",
    );
    expect(() => canonicalCpmmHandoffJson({ a: undefined })).toThrow(
      "HANDOFF_JSON_UNSUPPORTED:$.a:undefined",
    );
    expect(() => canonicalCpmmHandoffJson({ a: 1n })).toThrow(
      "HANDOFF_JSON_UNSUPPORTED:$.a:bigint",
    );
    expect(() => canonicalCpmmHandoffJson({ a: () => 1 })).toThrow(
      "HANDOFF_JSON_UNSUPPORTED:$.a:function",
    );
  });
});
