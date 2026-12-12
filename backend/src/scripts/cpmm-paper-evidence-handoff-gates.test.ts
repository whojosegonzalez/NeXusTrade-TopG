/**
 * Step 8 CPMM paper evidence handoff, slice F: the report-only gate diagnostics (§3.8 D15), their
 * parity with `evaluateCandidate` on complete inputs, the gate-file pin, R1–R5, HM10, HP3–HP7.
 * Synthetic only: no request, credential or write.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WatchlistCandidateItem } from "@nexustrade/shared";
import {
  BUY_GATE_DEFAULTS,
  BuyGateTriggerService,
} from "../candidate-scanner/BuyGateTriggerService.js";
import {
  buildCpmmPaperEvidenceHandoffReport,
  canonicalCpmmHandoffJson,
  type CpmmPaperEvidenceHandoffReport,
} from "./cpmm-paper-evidence-handoff-core.js";
import {
  CPMM_HANDOFF_ASSUMPTIONS,
  CPMM_HANDOFF_BLACKLISTED_SYMBOLS,
  CPMM_HANDOFF_GATES,
  cpmmHandoffGateDiagnostics,
  cpmmHandoffGatePredicates,
  type CpmmHandoffGateDiagnostic,
  type CpmmHandoffGateInput,
  type CpmmHandoffGateInputName,
  type CpmmHandoffGateInputs,
} from "./cpmm-paper-evidence-handoff-gates.js";
import {
  SQ,
  asInput,
  sq,
  sqPair,
  sqProviderMarket,
  type Doc,
  type SqDraft,
} from "./cpmm-paper-evidence-handoff.test-support.js";

const DESIGN = readFileSync(
  fileURLToPath(
    new URL(
      "../../../docs/research-planning/cpmm-step8-evidence-handoff-design.md",
      import.meta.url,
    ),
  ),
  "utf8",
);
const build = (d: SqDraft): CpmmPaperEvidenceHandoffReport =>
  buildCpmmPaperEvidenceHandoffReport(asInput(d));
const withMarket = (f: (values: Doc, d: SqDraft) => void): SqDraft => {
  const d = sq();
  f(d.market!.values, d);
  return d;
};
const entry = (r: { gates: readonly CpmmHandoffGateDiagnostic[] }, gate: string) =>
  r.gates.find((g) => g.gate === gate)!;

/** `SQ`'s gate inputs, every one passed (the values S4, S5 and S7 hand over for `SQ`). */
const SQ_VALUES: Readonly<Record<CpmmHandoffGateInputName, number | string | boolean>> = {
  symbol: "SQTOKEN",
  liquidityUsd: 20_000,
  marketCapUsd: 50_000,
  lmcRatio: 0.4,
  assetAgeSeconds: 600,
  volume5mUsd: 5_000,
  buys5m: 30,
  sells5m: 15,
  buyToSellRatio: 2,
  momentum5mBps: 0,
  priceChange1hPct: 2,
  maxSingleDisposalUsd: 500,
  flowCoverage: "SUFFICIENT",
  recentBuys60s: 3,
  recentSells60s: 1,
  rugScore: 120,
  hasDangerRisk: false,
  holdersCount: 480,
  top10HolderPct: 0.22,
  bundlerPct: 0.04,
};
const allPassed = (v: Record<string, number | string | boolean>): CpmmHandoffGateInputs =>
  Object.fromEntries(
    Object.entries(v).map(([k, value]) => [k, { ok: true, value } as CpmmHandoffGateInput]),
  ) as CpmmHandoffGateInputs;

/** The strategy's call for complete inputs (`evaluateCandidateDecisionPoints`' context, no fallback). */
function evaluate(v: Record<string, number | string | boolean>) {
  const item: WatchlistCandidateItem = {
    poolId: SQ.P,
    mintAddress: SQ.M,
    symbol: v.symbol as string,
    liquidityUsd: v.liquidityUsd as number,
    marketCapUsd: v.marketCapUsd as number,
    lmcRatio: v.lmcRatio as number,
    lpBurnPct: 95,
    assetAgeSeconds: v.assetAgeSeconds as number,
    volume5mUsd: v.volume5mUsd as number,
    buys5m: v.buys5m as number,
    sells5m: v.sells5m as number,
    buyToSellRatio: v.buyToSellRatio as number,
    status: "WATCHING",
    discoveredAt: "2027-01-15T08:00:00.000Z",
    lastEvaluatedAt: "2027-01-15T08:00:00.000Z",
  };
  return new BuyGateTriggerService().evaluateCandidate(item, {
    recentBuysCount60s: v.recentBuys60s as number,
    recentSellsCount60s: v.recentSells60s as number,
    flowCoverage: v.flowCoverage as string,
    requireValidFlowCoverage: true,
    momentum1mBps: Math.round((v.momentum5mBps as number) / 5),
    maxSingleDisposalUsd: v.maxSingleDisposalUsd as number,
    bundlerPct: v.bundlerPct as number,
    top10HolderPct: v.top10HolderPct as number,
    holdersCount: v.holdersCount as number,
    rugScore: v.rugScore as number,
    hasDangerRisk: v.hasDangerRisk as boolean,
    priceChange1hPct: v.priceChange1hPct as number,
    requireVerifiedHolders: true,
  });
}

/** Parity on complete inputs: every gate, its value, requirement and the rejection reason. */
function expectParity(v: Record<string, number | string | boolean>, label: string): void {
  const strategy = evaluate(v);
  const diag = cpmmHandoffGateDiagnostics(allPassed(v));
  if (strategy.rejectionReason === "REJECTED_BLACKLISTED_SYMBOL") {
    expect(strategy.gates, label).toEqual([]);
    expect(diag.gates[0], label).toMatchObject({
      status: "WOULD_FAIL",
      failure: "REJECTED_BLACKLISTED_SYMBOL",
    });
    for (const g of diag.gates.slice(1)) {
      expect(g, `${label} ${g.gate}`).toEqual({
        gate: g.gate,
        status: "NOT_EVALUABLE",
        reason: "GATE_0_WOULD_FAIL",
      });
    }
    expect(diag.firstFailure, label).toBe("REJECTED_BLACKLISTED_SYMBOL");
    return;
  }
  expect(diag.gates[0]!.status, label).toBe("WOULD_PASS");
  for (const g of strategy.gates) {
    const d = entry(diag, g.name);
    expect(d, `${label} ${g.name}`).toBeDefined();
    expect(d.status, `${label} ${g.name}`).toBe(g.passed ? "WOULD_PASS" : "WOULD_FAIL");
    expect(d, `${label} ${g.name}`).toMatchObject({ value: g.value, requirement: g.requirement });
  }
  const macro = strategy.gates.some((g) => g.name === "ESTABLISHED_MACRO_TREND_GATE");
  expect(entry(diag, "ESTABLISHED_MACRO_TREND_GATE").status === "NOT_APPLICABLE", label).toBe(
    !macro,
  );
  expect(
    diag.gates.every((g) => g.status !== "NOT_EVALUABLE"),
    label,
  ).toBe(true);
  expect(diag.outcome, label).toBe(
    strategy.triggered ? "BUY_GATE_WOULD_PASS" : "BUY_GATE_REJECTED",
  );
  expect(diag.firstFailure, label).toBe(strategy.rejectionReason ?? null);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Step 8 handoff, slice F: the gate table and the gate-file pin", () => {
  it("the table names the evaluator's gates in its order, after gate 0", () => {
    const established = {
      ...SQ_VALUES,
      liquidityUsd: 60_000,
      assetAgeSeconds: 2_000,
      lmcRatio: 0.3,
    };
    const names = evaluate(established).gates.map((g) => g.name);
    expect(CPMM_HANDOFF_GATES.map((g) => g.gate)).toEqual(["SYMBOL_BLACKLIST_GATE", ...names]);
    expect(Object.isFrozen(CPMM_HANDOFF_GATES)).toBe(true);
  });

  it("the gate file is the one the predicates were copied from (any change needs a new review)", () => {
    const text = readFileSync(
      fileURLToPath(new URL("../candidate-scanner/BuyGateTriggerService.ts", import.meta.url)),
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(createHash("sha256").update(text).digest("hex")).toBe(
      "e04eb1964a01762bf69bb97bd058e9fb2d8a5ef82ec69c77eda35f4a25609298",
    );
  });

  it("the copied blacklist is the evaluator's: every listed symbol is rejected, trimmed and in any case", () => {
    for (const symbol of CPMM_HANDOFF_BLACKLISTED_SYMBOLS) {
      for (const form of [symbol, symbol.toLowerCase(), ` ${symbol} `]) {
        expect(evaluate({ ...SQ_VALUES, symbol: form }).rejectionReason, form).toBe(
          "REJECTED_BLACKLISTED_SYMBOL",
        );
      }
    }
    expect(evaluate(SQ_VALUES).rejectionReason).toBeUndefined();
  });
});

describe("Step 8 handoff, slice F: parity with evaluateCandidate on complete inputs", () => {
  const BASES: Array<[string, Record<string, number | string | boolean>]> = [
    ["SQ", { ...SQ_VALUES }],
    [
      "established",
      {
        ...SQ_VALUES,
        liquidityUsd: 60_000,
        assetAgeSeconds: 2_000,
        lmcRatio: 0.3,
        volume5mUsd: 30_000,
      },
    ],
    [
      "viral",
      {
        ...SQ_VALUES,
        liquidityUsd: 40_000,
        marketCapUsd: 160_000,
        lmcRatio: 0.25,
        assetAgeSeconds: 1_000,
        volume5mUsd: 16_000,
        buyToSellRatio: 1.5,
        holdersCount: 1_000,
      },
    ],
  ];
  const BOUNDARIES: Record<string, ReadonlyArray<number | string | boolean>> = {
    assetAgeSeconds: [299, 300, 900, 901, 1_799, 1_800, 2_700, 2_701, 3_600, 3_601, 7_200, 7_201],
    liquidityUsd: [19_999, 20_000, 29_999, 30_000, 49_999, 50_000],
    marketCapUsd: [149_999, 150_000],
    lmcRatio: [0.0299, 0.03, 0.1499, 0.15, 0.55, 0.5501],
    volume5mUsd: [2_499, 2_500, 14_999, 15_000, 24_999, 25_000, 34_999, 35_000],
    buyToSellRatio: [1.14, 1.15, 1.24, 1.25, 1.49, 1.5],
    sells5m: [0, 14, 15, 100, 101],
    buys5m: [0, 1, 200, 286, 287],
    momentum5mBps: [-2_502, -2_503, -2_500, 0, 2_500],
    recentBuys60s: [0, 1, 2],
    recentSells60s: [0, 1, 4],
    maxSingleDisposalUsd: [0, 1_000, 1_000.01, 3_000, 3_001],
    rugScore: [0, 700, 701],
    hasDangerRisk: [true, false],
    holdersCount: [0, 99, 100, 249, 250, 999, 1_000],
    top10HolderPct: [0, 0.3, 0.3001],
    bundlerPct: [0, 0.5, 0.5001, 0.85, 0.8501],
    priceChange1hPct: [-15, -15.01, 0],
    flowCoverage: ["SUFFICIENT", "COLLECTION_GAP"],
  };

  it("SQ, HQ2 (1 buy, 3 sells), HQ3 (top-10 0.31) and HM10's band pools", () => {
    expectParity(SQ_VALUES, "SQ");
    expectParity({ ...SQ_VALUES, recentBuys60s: 1, recentSells60s: 3 }, "HQ2");
    expect(
      cpmmHandoffGateDiagnostics(allPassed({ ...SQ_VALUES, recentBuys60s: 1, recentSells60s: 3 }))
        .firstFailure,
    ).toBe("SHORT_HORIZON_FLOW_GATE_FAILED");
    expectParity({ ...SQ_VALUES, top10HolderPct: 0.31 }, "HQ3");
    expect(
      cpmmHandoffGateDiagnostics(allPassed({ ...SQ_VALUES, top10HolderPct: 0.31 })).firstFailure,
    ).toBe("TOP_10_CONCENTRATION_FAILED");
    expectParity(
      { ...SQ_VALUES, assetAgeSeconds: 2_048_654, sells5m: 3, buyToSellRatio: 10 },
      "HM10 (i)",
    );
    expectParity(
      { ...SQ_VALUES, assetAgeSeconds: 600, sells5m: 3, buyToSellRatio: 10 },
      "HM10 (ii)",
    );
  });

  it("every threshold boundary, one input at a time, from an SQ, an established and a viral base", () => {
    let cases = 0;
    for (const [base, values] of BASES) {
      for (const [field, list] of Object.entries(BOUNDARIES)) {
        for (const value of list) {
          expectParity({ ...values, [field]: value }, `${base} ${field}=${String(value)}`);
          cases += 1;
        }
      }
    }
    expect(cases).toBe(3 * Object.values(BOUNDARIES).flat().length);
  });

  it("the macro-trend gate's presence over the branch grid, and its threshold on the branch", () => {
    let present = 0;
    for (const liquidityUsd of [29_999, 30_000, 49_999, 50_000])
      for (const assetAgeSeconds of [899, 900, 1_799, 1_800, 3_600, 3_601, 7_200, 7_201])
        for (const marketCapUsd of [149_999, 150_000])
          for (const volume5mUsd of [14_999, 15_000])
            for (const buyToSellRatio of [1.49, 1.5])
              for (const holdersCount of [249, 250, 999, 1_000])
                for (const priceChange1hPct of [-15.01, -15]) {
                  const v = {
                    ...SQ_VALUES,
                    liquidityUsd,
                    assetAgeSeconds,
                    marketCapUsd,
                    volume5mUsd,
                    buyToSellRatio,
                    holdersCount,
                    priceChange1hPct,
                  };
                  expectParity(v, JSON.stringify(v));
                  if (evaluate(v).gates.some((g) => g.name === "ESTABLISHED_MACRO_TREND_GATE")) {
                    present += 1;
                  }
                }
    expect(present).toBeGreaterThan(0);
  });

  it("blacklisted symbols stop the evaluator and the diagnostics alike", () => {
    for (const symbol of ["sol", " Sol ", "WSOL", "usdc"]) {
      expectParity({ ...SQ_VALUES, symbol }, symbol);
    }
  });
});

describe("Step 8 handoff, slice F: gate 0 and the macro-trend gate in the report", () => {
  it("a blacklisted symbol: gate 0 WOULD_FAIL, gates 1–12 NOT_EVALUABLE (GATE_0_WOULD_FAIL)", () => {
    const r = build(withMarket((v) => (v.symbol.value = "SOL")));
    expect(r.outcome.handoff).toBe("ACCEPTED");
    expect(r.diagnostics.gates[0]).toEqual({
      gate: "SYMBOL_BLACKLIST_GATE",
      status: "WOULD_FAIL",
      requirement: "Symbol not blacklisted",
      failure: "REJECTED_BLACKLISTED_SYMBOL",
    });
    for (const g of r.diagnostics.gates.slice(1)) {
      expect(g).toEqual({ gate: g.gate, status: "NOT_EVALUABLE", reason: "GATE_0_WOULD_FAIL" });
    }
    expect(r.diagnostics).toMatchObject({
      outcome: "BUY_GATE_REJECTED",
      firstFailingGate: "SYMBOL_BLACKLIST_GATE",
      firstFailure: "REJECTED_BLACKLISTED_SYMBOL",
    });
    expect(r.flags.strategyGateAdmitted).toBe(false);
  });

  it("a missing or unresolved symbol: gate 0 NOT_EVALUABLE, gates 1–12 NOT_EVALUABLE (GATE_0_NOT_EVALUABLE)", () => {
    const cases: Array<[string, SqDraft, string]> = [
      ["absent", withMarket((v) => delete v.symbol), "INPUT_MISSING:symbol"],
      ["blank", withMarket((v) => (v.symbol.value = "  ")), "INPUT_MISSING:symbol"],
      [
        "unlabelled",
        withMarket((v) => (v.symbol.label = "OBSERVED")),
        "INPUT_REFUSED:MARKET_UNIT_UNLABELLED",
      ],
    ];
    for (const [label, d, reason] of cases) {
      const r = build(d);
      expect(r.diagnostics.gates[0], label).toEqual({
        gate: "SYMBOL_BLACKLIST_GATE",
        status: "NOT_EVALUABLE",
        reason,
      });
      for (const g of r.diagnostics.gates.slice(1)) {
        expect(g.status, `${label} ${g.gate}`).toBe("NOT_EVALUABLE");
        expect(g, `${label} ${g.gate}`).toMatchObject({ reason: "GATE_0_NOT_EVALUABLE" });
      }
      expect(r.diagnostics.outcome, label).toBe("NOT_EVALUABLE");
    }
  });

  it("macro-trend gate: NOT_APPLICABLE only when every branch input passed and the branch is inactive", () => {
    // SQ: off the branch, every branch input passed.
    expect(entry(build(sq()).diagnostics, "ESTABLISHED_MACRO_TREND_GATE")).toEqual({
      gate: "ESTABLISHED_MACRO_TREND_GATE",
      status: "NOT_APPLICABLE",
      reason: "ESTABLISHED_BRANCH_INACTIVE",
    });
    // On the branch: the threshold decides; a missing one-hour change is never a pass.
    const on = (p1h: number | undefined) =>
      withMarket((v) => {
        v.liquidityUsd.value = 60_000;
        v.lmcRatio.value = 1.2;
        v.assetAgeSeconds.value = 2_000;
        if (p1h === undefined) delete v.priceChange1hPct;
        else v.priceChange1hPct.value = p1h;
      });
    expect(entry(build(on(-15)).diagnostics, "ESTABLISHED_MACRO_TREND_GATE").status).toBe(
      "WOULD_PASS",
    );
    expect(entry(build(on(-20)).diagnostics, "ESTABLISHED_MACRO_TREND_GATE")).toMatchObject({
      status: "WOULD_FAIL",
      failure: "REJECTED_ESTABLISHED_MACRO_DOWNTREND",
    });
    const missing = build(on(undefined));
    expect(missing.outcome.refusal!.all).toEqual(["MISSING_PRICE_CHANGE_1H"]);
    expect(entry(missing.diagnostics, "ESTABLISHED_MACRO_TREND_GATE")).toEqual({
      gate: "ESTABLISHED_MACRO_TREND_GATE",
      status: "NOT_EVALUABLE",
      reason: "INPUT_MISSING:priceChange1hPct",
    });
    // A branch input missing: undecidable, never NOT_APPLICABLE.
    const noLiq = build(withMarket((v) => delete v.liquidityUsd));
    expect(entry(noLiq.diagnostics, "ESTABLISHED_MACRO_TREND_GATE")).toEqual({
      gate: "ESTABLISHED_MACRO_TREND_GATE",
      status: "NOT_EVALUABLE",
      reason: "INPUT_MISSING:liquidityUsd",
    });
    const pure = cpmmHandoffGateDiagnostics({
      ...allPassed(SQ_VALUES),
      holdersCount: { ok: false, reason: "INPUT_MISSING:holdersCount" },
    });
    expect(entry(pure, "ESTABLISHED_MACRO_TREND_GATE")).toMatchObject({
      status: "NOT_EVALUABLE",
      reason: "INPUT_MISSING:holdersCount",
    });
  });
});

describe("Step 8 handoff, slice F: missing disposal is never evaluated as zero (R1–R5)", () => {
  it("R1 pins the hazard: the evaluator without a disposal value passes DEV_DISPOSAL_GATE on 0", () => {
    const item = {
      ...evaluate(SQ_VALUES),
    };
    expect(item.gates.find((g) => g.name === "DEV_DISPOSAL_GATE")).toMatchObject({ passed: true });
    const noDisposal = new BuyGateTriggerService().evaluateCandidate(
      {
        poolId: SQ.P,
        mintAddress: SQ.M,
        symbol: "SQTOKEN",
        liquidityUsd: 20_000,
        marketCapUsd: 50_000,
        lmcRatio: 0.4,
        lpBurnPct: 95,
        assetAgeSeconds: 600,
        volume5mUsd: 5_000,
        buys5m: 30,
        sells5m: 15,
        buyToSellRatio: 2,
        status: "WATCHING",
        discoveredAt: "2027-01-15T08:00:00.000Z",
        lastEvaluatedAt: "2027-01-15T08:00:00.000Z",
      },
      {},
    );
    expect(noDisposal.gates.find((g) => g.name === "DEV_DISPOSAL_GATE")).toMatchObject({
      passed: true,
      value: 0,
    });
  });

  it("R2: absent, null, NaN or Infinity: S7 lists the disposal, gate 10 is NOT_EVALUABLE with no value", () => {
    for (const replace of [undefined, null, Number.NaN, Infinity]) {
      const r = build(
        withMarket((v) => {
          if (replace === undefined) delete v.maxSingleDisposalUsd;
          else v.maxSingleDisposalUsd.value = replace;
        }),
      );
      expect(r.outcome.refusal!.all, String(replace)).toEqual(["MISSING_MAX_SINGLE_DISPOSAL"]);
      const g10 = entry(r.diagnostics, "DEV_DISPOSAL_GATE");
      expect(g10, String(replace)).toEqual({
        gate: "DEV_DISPOSAL_GATE",
        status: "NOT_EVALUABLE",
        reason: "INPUT_MISSING:maxSingleDisposalUsd",
      });
      expect("value" in g10, String(replace)).toBe(false);
    }
  });

  it("R3: the disposal predicate runs only on a passed disposal, and the evaluator is never called", () => {
    const predicate = vi.spyOn(cpmmHandoffGatePredicates, "DEV_DISPOSAL_GATE");
    const evaluator = vi.spyOn(BuyGateTriggerService.prototype, "evaluateCandidate");
    for (const replace of [undefined, null, Number.NaN, Infinity]) {
      build(
        withMarket((v) => {
          if (replace === undefined) delete v.maxSingleDisposalUsd;
          else v.maxSingleDisposalUsd.value = replace;
        }),
      );
    }
    expect(predicate).not.toHaveBeenCalled();
    build(sq());
    expect(predicate).toHaveBeenCalledTimes(1);
    // Every fixture of this suite's report cases, built again: the evaluator is never called.
    for (const d of [sq(), hp3(), hp4(), hm10(2_048_654), hm10(600), realBundle()]) build(d);
    expect(evaluator).not.toHaveBeenCalled();
  });

  it("R4: a supplied synthetic 0 passes with value 0; 6% of liquidity fails", () => {
    const zero = entry(
      build(withMarket((v) => (v.maxSingleDisposalUsd.value = 0))).diagnostics,
      "DEV_DISPOSAL_GATE",
    );
    expect(zero).toMatchObject({ status: "WOULD_PASS", value: 0 });
    const six = entry(
      build(withMarket((v) => (v.maxSingleDisposalUsd.value = 1_200))).diagnostics,
      "DEV_DISPOSAL_GATE",
    );
    expect(six).toMatchObject({
      status: "WOULD_FAIL",
      value: 0.06,
      failure: "DEV_DISPOSAL_GATE_FAILED",
    });
  });

  it("R5: on a real bundle at S7, every gate is NOT_EVALUABLE", () => {
    const r = build(realBundle());
    expect(r.outcome.refusal!.primary).toBe("MARKET_SOURCE_UNDECIDED");
    expect(r.diagnostics.gates.every((g) => g.status === "NOT_EVALUABLE")).toBe(true);
    expect(r.diagnostics.gates[0]).toMatchObject({
      reason: "INPUT_REFUSED:MARKET_SOURCE_UNDECIDED",
    });
    expect(r.diagnostics.outcome).toBe("NOT_EVALUABLE");
  });
});

function hp3(): SqDraft {
  const d = sq();
  d.conversion.candidate!.poolId = "Other111111111111111111111111111111111111";
  d.verification!.qualification.gate11Inputs.decisionTimeMs = SQ.D + 1;
  delete d.market!.values.maxSingleDisposalUsd;
  return d;
}
function hp4(): SqDraft {
  return withMarket((v) => delete v.maxSingleDisposalUsd);
}
function hm10(assetAgeSeconds: number): SqDraft {
  return withMarket((v) => {
    v.assetAgeSeconds.value = assetAgeSeconds;
    v.sells5m.value = 3;
    v.buyToSellRatio.value = 10;
  });
}
function realBundle(): SqDraft {
  const d = sq();
  d.evidenceOrigin = "SEALED_BUNDLE";
  return d;
}

describe("Step 8 handoff, slice F: HP3–HP7 and HM10", () => {
  it("HP3: identity refuses at S3; every diagnostic is NOT_EVALUABLE, gate 0 for its unchecked stage", () => {
    const r = build(hp3());
    expect(r.outcome.refusal).toEqual({
      primary: "IDENTITY_MISMATCH",
      all: ["IDENTITY_MISMATCH", "GATE11_BINDING_MISMATCH"],
    });
    expect(r.diagnostics.gates[0]).toMatchObject({ reason: "STAGE_NOT_CHECKED:S7" });
    expect(r.diagnostics.gates.every((g) => g.status === "NOT_EVALUABLE")).toBe(true);
    expect(
      r.diagnostics.gates
        .slice(1)
        .every((g) => "reason" in g && g.reason === "GATE_0_NOT_EVALUABLE"),
    ).toBe(true);
    // Before gate 0, each gate's own unchecked stage (the pure function, gate 0 passed).
    const pure = cpmmHandoffGateDiagnostics({
      ...allPassed(SQ_VALUES),
      recentBuys60s: { ok: false, reason: "STAGE_NOT_CHECKED:S4" },
      rugScore: { ok: false, reason: "STAGE_NOT_CHECKED:S5" },
    });
    expect(entry(pure, "SHORT_HORIZON_FLOW_GATE")).toMatchObject({
      reason: "STAGE_NOT_CHECKED:S4",
    });
    expect(entry(pure, "BUNDLER_CONCENTRATION_GATE")).toMatchObject({
      reason: "STAGE_NOT_CHECKED:S5",
    });
  });

  it("HP4: disposal absent: gates 9 and 11 WOULD_PASS, gate 10 NOT_EVALUABLE, no strategy inputs", () => {
    const r = build(hp4());
    expect(r.outcome.refusal!.primary).toBe("MISSING_MAX_SINGLE_DISPOSAL");
    expect("strategyInputs" in r).toBe(false);
    expect(entry(r.diagnostics, "SHORT_HORIZON_FLOW_GATE").status).toBe("WOULD_PASS");
    expect(entry(r.diagnostics, "BUNDLER_CONCENTRATION_GATE").status).toBe("WOULD_PASS");
    expect(entry(r.diagnostics, "DEV_DISPOSAL_GATE")).toEqual({
      gate: "DEV_DISPOSAL_GATE",
      status: "NOT_EVALUABLE",
      reason: "INPUT_MISSING:maxSingleDisposalUsd",
    });
    expect(r.diagnostics.outcome).toBe("NOT_EVALUABLE");
  });

  it("HQ16's diagnostic: a missing momentum leaves gate 9 NOT_EVALUABLE, never evaluated on 0", () => {
    const r = build(withMarket((v) => delete v.momentum5mBps));
    expect(entry(r.diagnostics, "SHORT_HORIZON_FLOW_GATE")).toEqual({
      gate: "SHORT_HORIZON_FLOW_GATE",
      status: "NOT_EVALUABLE",
      reason: "INPUT_MISSING:momentum5mBps",
    });
  });

  it("HP5: a stale provider body's values are refused with MARKET_STALE_AT_D", () => {
    const pair = sqPair();
    delete pair.volume;
    const d = sq();
    d.market = sqProviderMarket(pair);
    d.market.providerReads[0].ledger.dispatchedAtMs = SQ.D - 15_001;
    const r = build(d);
    expect(r.outcome.refusal!.all).toEqual(["MARKET_STALE_AT_D", "MISSING_VOLUME5M"]);
    expect(r.diagnostics.gates[0]).toEqual({
      gate: "SYMBOL_BLACKLIST_GATE",
      status: "NOT_EVALUABLE",
      reason: "INPUT_REFUSED:MARKET_STALE_AT_D",
    });
  });

  it("HM10 and HP7: band pools; MATURITY then MIN_SELLS would fail; A1 and A2 beside the V4 comparison", () => {
    const i = build(hm10(2_048_654));
    expect(i.outcome.handoff).toBe("ACCEPTED");
    expect(i.diagnostics).toMatchObject({
      outcome: "BUY_GATE_REJECTED",
      firstFailingGate: "MATURITY_WINDOW_GATE",
      firstFailure: "MATURITY_WINDOW_GATE_FAILED",
    });
    expect(entry(i.diagnostics, "MIN_SELLS_GATE").status).toBe("WOULD_FAIL");
    const ii = build(hm10(600));
    expect(entry(ii.diagnostics, "MATURITY_WINDOW_GATE").status).toBe("WOULD_PASS");
    expect(ii.diagnostics).toMatchObject({
      outcome: "BUY_GATE_REJECTED",
      firstFailingGate: "MIN_SELLS_GATE",
      firstFailure: "MIN_SELLS_GATE_FAILED",
    });
    for (const r of [i, ii]) {
      expect(r.flags.strategyGateAdmitted).toBe(false);
      expect(r.diagnostics.v4RetrievalComparison).toEqual({
        v4TransactionRetrievals: 22,
        minSells5m: 15,
        minSwapsPassingMinSellsAndFlow: { atMostRelaxedRatio: 33, atDefaultRatio: 38 },
        measured: false,
        assumptions: ["A1", "A2"],
      });
      expect(r.assumptions.map((a) => a.id)).toEqual(["A1", "A2"]);
    }
  });

  it("A1 and A2 are §3.7's text verbatim, and the comparison's numbers are §3.7's", () => {
    for (const a of CPMM_HANDOFF_ASSUMPTIONS) {
      expect(DESIGN).toContain(`**${a.id}, ${a.title}.** ${a.text}`);
    }
    expect(DESIGN).toContain(
      "at least `15 + 18 = 33` swaps, and at least `38` at the default ratio",
    );
    expect(BUY_GATE_DEFAULTS.minSells5m).toBe(15);
  });

  it("HP6: HP3's and HP4's reports, built twice, are byte-identical with no clock field", () => {
    for (const make of [hp3, hp4]) {
      const a = canonicalCpmmHandoffJson(build(make()));
      expect(canonicalCpmmHandoffJson(build(make()))).toBe(a);
      expect(a).not.toMatch(/"(generatedAt|createdAt|now|timestamp)"/);
    }
  });

  it("the diagnostics never set a flag: every report in this suite keeps them literal false", () => {
    for (const d of [sq(), hp3(), hp4(), hm10(600), realBundle()]) {
      expect(canonicalCpmmHandoffJson(build(d))).not.toMatch(
        /"(strategyGateAdmitted|isPaperQualified|orderPlaced|walletChanged)":true/,
      );
    }
  });
});
