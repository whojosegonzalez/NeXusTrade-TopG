/**
 * Step 8 CPMM paper evidence handoff: the report-only buy-gate diagnostics (design §3.8, D15,
 * slice F).
 *
 * The handoff never calls the strategy's evaluator. `evaluateCandidate` reads every field at once
 * and substitutes `0` for a missing disposal (F1) or momentum (F2), and passes the macro-trend gate
 * on a missing one-hour change, so a call with a missing value would evaluate that value through a
 * fallback. Here each gate has its own predicate over its own inputs, and runs only when every one
 * of those inputs passed its own check; otherwise the gate is `NOT_EVALUABLE` with the first input's
 * reason, in the table's order. Thresholds come from `BUY_GATE_DEFAULTS`; the literals inside
 * `evaluateCandidate` are copied, and a parity test compares every predicate with the evaluator on
 * complete inputs only, where no fallback can run.
 *
 * Gate 0 stops the diagnostics downstream: a blacklisted symbol (`WOULD_FAIL`) or a missing or
 * unresolved one (`NOT_EVALUABLE`) leaves gates 1–12 `NOT_EVALUABLE`, as the strategy computes no
 * gate after gate 0. The macro-trend gate is `NOT_APPLICABLE` only when every input of the
 * established branch passed and the branch is inactive.
 *
 * Nothing here is a gate outcome, an input or a pass (H6, D10): the report is read by people.
 */
import { BUY_GATE_DEFAULTS } from "../candidate-scanner/BuyGateTriggerService.js";

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === "object") {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
}

/** The values the gates read, each from the stage that checks it. */
export type CpmmHandoffGateInputName =
  | "symbol"
  | "assetAgeSeconds"
  | "liquidityUsd"
  | "marketCapUsd"
  | "lmcRatio"
  | "volume5mUsd"
  | "buys5m"
  | "sells5m"
  | "buyToSellRatio"
  | "flowCoverage"
  | "recentBuys60s"
  | "recentSells60s"
  | "momentum5mBps"
  | "maxSingleDisposalUsd"
  | "rugScore"
  | "hasDangerRisk"
  | "holdersCount"
  | "top10HolderPct"
  | "bundlerPct"
  | "priceChange1hPct";

/** One input: its value when it passed its own check, else the `NOT_EVALUABLE` reason it gives. */
export type CpmmHandoffGateInput =
  | { readonly ok: true; readonly value: number | string | boolean }
  | { readonly ok: false; readonly reason: string };

export type CpmmHandoffGateInputs = Readonly<
  Record<CpmmHandoffGateInputName, CpmmHandoffGateInput>
>;

export type CpmmHandoffGateName =
  | "SYMBOL_BLACKLIST_GATE"
  | "MATURITY_WINDOW_GATE"
  | "MIN_LIQUIDITY_GATE"
  | "DEPTH_BALANCE_GATE"
  | "FLOW_ABSORPTION_GATE"
  | "WASH_TRADING_CEILING_GATE"
  | "SELL_CONGESTION_CEILING_GATE"
  | "VOLUME_SURGE_GATE"
  | "MIN_SELLS_GATE"
  | "SHORT_HORIZON_FLOW_GATE"
  | "DEV_DISPOSAL_GATE"
  | "BUNDLER_CONCENTRATION_GATE"
  | "ESTABLISHED_MACRO_TREND_GATE";

/** The established branch's inputs (gates 1, 3, 5, 6, 11 and 12 read them through it). */
const RUNNER = [
  "liquidityUsd",
  "assetAgeSeconds",
  "marketCapUsd",
  "volume5mUsd",
  "buyToSellRatio",
] as const;

/** §3.8 D15: each gate's inputs, in order; a gate runs only when all of them passed. */
export const CPMM_HANDOFF_GATES: ReadonlyArray<{
  readonly gate: CpmmHandoffGateName;
  readonly inputs: readonly CpmmHandoffGateInputName[];
}> = deepFreeze([
  { gate: "SYMBOL_BLACKLIST_GATE", inputs: ["symbol"] },
  { gate: "MATURITY_WINDOW_GATE", inputs: [...RUNNER] },
  { gate: "MIN_LIQUIDITY_GATE", inputs: ["liquidityUsd"] },
  { gate: "DEPTH_BALANCE_GATE", inputs: ["lmcRatio", ...RUNNER] },
  { gate: "FLOW_ABSORPTION_GATE", inputs: ["buyToSellRatio", "volume5mUsd"] },
  { gate: "WASH_TRADING_CEILING_GATE", inputs: ["buys5m", "sells5m", ...RUNNER] },
  { gate: "SELL_CONGESTION_CEILING_GATE", inputs: ["sells5m", ...RUNNER] },
  { gate: "VOLUME_SURGE_GATE", inputs: ["volume5mUsd", "buys5m", "sells5m"] },
  { gate: "MIN_SELLS_GATE", inputs: ["sells5m"] },
  {
    gate: "SHORT_HORIZON_FLOW_GATE",
    inputs: ["flowCoverage", "recentBuys60s", "recentSells60s", "momentum5mBps"],
  },
  { gate: "DEV_DISPOSAL_GATE", inputs: ["maxSingleDisposalUsd", "liquidityUsd"] },
  {
    gate: "BUNDLER_CONCENTRATION_GATE",
    inputs: [
      "rugScore",
      "hasDangerRisk",
      "holdersCount",
      "top10HolderPct",
      "bundlerPct",
      ...RUNNER,
    ],
  },
  // The one-hour change is read only when the branch is active.
  { gate: "ESTABLISHED_MACRO_TREND_GATE", inputs: [...RUNNER, "holdersCount", "priceChange1hPct"] },
]);

/** Gate 0's list, copied from `evaluateCandidate` (compared trimmed and upper-cased). */
export const CPMM_HANDOFF_BLACKLISTED_SYMBOLS: ReadonlySet<string> = Object.freeze(
  new Set([
    "TEST",
    "TEST1",
    "TEST2",
    "TESTCOIN",
    "NULL",
    "UNDEFINED",
    "PUMP",
    "SOL",
    "WSOL",
    "USDC",
    "USDT",
    "USD",
  ]),
);

/** §3.5: the strategy's established branch (macro-trend gate 12), as `evaluateCandidate` decides it. */
export interface CpmmHandoffEstablishedBranchInputs {
  readonly liquidityUsd: number;
  readonly assetAgeSeconds: number;
  readonly marketCapUsd: number;
  readonly volume5mUsd: number;
  readonly buyToSellRatio: number;
  readonly holdersCount: number;
  readonly minEstablishedHolders: number;
}

interface Classification {
  readonly candidateEstablished: boolean;
  readonly viral: boolean;
  /** `isEstablishedRunner`: either classification, whatever the holders. */
  readonly runner: boolean;
}

type Values = Readonly<Record<string, unknown>>;
const n = (v: Values, k: CpmmHandoffGateInputName) => v[k] as number;

function classify(v: Values): Classification {
  const liq = n(v, "liquidityUsd");
  const age = n(v, "assetAgeSeconds");
  const candidateEstablished = liq >= 50000 && age >= 1800 && age <= 7200;
  const viral =
    liq >= 30000 &&
    liq < 50000 &&
    n(v, "marketCapUsd") >= 150000 &&
    age >= 900 &&
    age <= 3600 &&
    n(v, "volume5mUsd") >= 15000 &&
    n(v, "buyToSellRatio") >= 1.5;
  return { candidateEstablished, viral, runner: candidateEstablished || viral };
}

const isSafeNonNegativeInteger = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isValidConcentration = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1.0;

/**
 * The predicate under which `evaluateCandidate` adds `ESTABLISHED_MACRO_TREND_GATE`, with
 * `requireVerifiedHolders: true` and a supplied holder count. Tests keep it in step with the
 * strategy (the gate is present exactly when this is `true`).
 */
export function cpmmHandoffEstablishedBranch(i: CpmmHandoffEstablishedBranchInputs): boolean {
  const c = classify(i as unknown as Values);
  const minHolders = c.viral ? 1000 : i.minEstablishedHolders;
  return (
    (c.candidateEstablished || c.viral) &&
    isSafeNonNegativeInteger(i.holdersCount) &&
    i.holdersCount >= minHolders
  );
}

/** A predicate's answer, with the evaluator's value, requirement and rejection reason. */
export interface CpmmHandoffGatePredicateResult {
  readonly passed: boolean;
  readonly value?: number;
  readonly requirement: string;
  readonly failure: string;
}

const D = BUY_GATE_DEFAULTS;
const pct = (x: number) => (x * 100).toFixed(0);

/**
 * Each gate's predicate, on passed inputs only. Exported as an object so that a test can show
 * (R3) that the disposal predicate runs only on a passed disposal value.
 */
export const cpmmHandoffGatePredicates: Record<
  Exclude<CpmmHandoffGateName, "ESTABLISHED_MACRO_TREND_GATE">,
  (v: Values) => CpmmHandoffGatePredicateResult
> & {
  ESTABLISHED_MACRO_TREND_GATE: (v: Values) => CpmmHandoffGatePredicateResult;
} = {
  SYMBOL_BLACKLIST_GATE: (v) => ({
    passed: !CPMM_HANDOFF_BLACKLISTED_SYMBOLS.has(String(v.symbol).trim().toUpperCase()),
    requirement: "Symbol not blacklisted",
    failure: "REJECTED_BLACKLISTED_SYMBOL",
  }),
  MATURITY_WINDOW_GATE: (v) => {
    const c = classify(v);
    const age = n(v, "assetAgeSeconds");
    const highLiqVol = n(v, "liquidityUsd") >= 20000 && n(v, "volume5mUsd") >= 25000;
    const max = c.runner
      ? 7200
      : highLiqVol
        ? Math.max(D.maxMaturityAgeSec, 2700)
        : D.maxMaturityAgeSec;
    return {
      passed: c.runner ? true : age >= D.minMaturityAgeSec && age <= max,
      value: age,
      requirement: c.runner
        ? "1800s <= Age <= 7200s (Established Runner)"
        : `${D.minMaturityAgeSec}s <= Age <= ${max}s`,
      failure: "MATURITY_WINDOW_GATE_FAILED",
    };
  },
  MIN_LIQUIDITY_GATE: (v) => ({
    passed: n(v, "liquidityUsd") >= D.minLiquidityUsd,
    value: n(v, "liquidityUsd"),
    requirement: `Liquidity >= $${D.minLiquidityUsd}`,
    failure: "MIN_LIQUIDITY_GATE_FAILED",
  }),
  DEPTH_BALANCE_GATE: (v) => {
    const c = classify(v);
    const min = c.runner ? 0.03 : D.minLmcRatio;
    const lmc = n(v, "lmcRatio");
    return {
      passed: lmc >= min && lmc <= D.maxLmcRatio,
      value: lmc,
      requirement: `${pct(min)}% <= L/MC <= ${pct(D.maxLmcRatio)}%${c.runner ? " (Adaptive Established Pool)" : ""}`,
      failure: "DEPTH_BALANCE_GATE_FAILED",
    };
  },
  FLOW_ABSORPTION_GATE: (v) => {
    let min = D.minBuyToSellRatio;
    if (n(v, "volume5mUsd") >= 35000) min = Math.min(min, 1.15);
    else if (n(v, "volume5mUsd") >= 15000) min = Math.min(min, 1.25);
    return {
      passed: n(v, "buyToSellRatio") >= min,
      value: n(v, "buyToSellRatio"),
      requirement: `Buys/Sells >= ${min}x`,
      failure: "FLOW_ABSORPTION_GATE_FAILED",
    };
  },
  WASH_TRADING_CEILING_GATE: (v) => {
    const c = classify(v);
    const total = n(v, "buys5m") + n(v, "sells5m");
    return {
      passed: c.runner || total <= D.maxMicroTxCount5m,
      value: total,
      requirement: c.runner
        ? "Uncapped (Established Pool)"
        : `TotalTx5m <= ${D.maxMicroTxCount5m} (Anti-Wash-Trading)`,
      failure: "REJECTED_EXCESSIVE_WASH_TRADING_TX_COUNT",
    };
  },
  SELL_CONGESTION_CEILING_GATE: (v) => {
    const c = classify(v);
    return {
      passed: c.runner || n(v, "sells5m") <= D.maxMicroSells5m,
      value: n(v, "sells5m"),
      requirement: c.runner
        ? "Uncapped (Established Pool)"
        : `Sells5m <= ${D.maxMicroSells5m} (Anti-Sell-Congestion)`,
      failure: "REJECTED_EXCESSIVE_SELL_CONGESTION",
    };
  },
  VOLUME_SURGE_GATE: (v) => {
    const total = n(v, "buys5m") + n(v, "sells5m");
    const avg = total > 0 ? n(v, "volume5mUsd") / total : 0;
    return {
      passed: n(v, "volume5mUsd") >= D.minVolume5mUsd && avg >= D.minAvgTxUsd,
      value: n(v, "volume5mUsd"),
      requirement: `Vol5m >= $${D.minVolume5mUsd} & AvgTx >= $${D.minAvgTxUsd}`,
      failure: "VOLUME_SURGE_GATE_FAILED",
    };
  },
  MIN_SELLS_GATE: (v) => ({
    passed: n(v, "sells5m") >= D.minSells5m,
    value: n(v, "sells5m"),
    requirement: `Sells5m >= ${D.minSells5m}`,
    failure: "MIN_SELLS_GATE_FAILED",
  }),
  // The strategy's path: `requireValidFlowCoverage: true`, and `momentum1mBps` is
  // `round(momentum5mBps / 5)` (F2).
  SHORT_HORIZON_FLOW_GATE: (v) => {
    if (v.flowCoverage !== "SUFFICIENT") {
      return {
        passed: false,
        value: 0,
        requirement: "Verified 60s Flow Coverage (SUFFICIENT)",
        failure: "REJECTED_UNAVAILABLE_FLOW_COVERAGE",
      };
    }
    const mom1m = Math.round(n(v, "momentum5mBps") / 5);
    return {
      passed: !(n(v, "recentSells60s") > n(v, "recentBuys60s") || mom1m < -500),
      value: mom1m,
      requirement: "Buys60s >= Sells60s & Mom1m >= -5.0%",
      failure: "SHORT_HORIZON_FLOW_GATE_FAILED",
    };
  },
  DEV_DISPOSAL_GATE: (v) => {
    const liq = n(v, "liquidityUsd");
    const share = liq > 0 ? n(v, "maxSingleDisposalUsd") / liq : 0;
    return {
      passed: share <= D.maxSingleTxDisposalPct,
      value: share,
      requirement: `Single Tx Disposal <= ${pct(D.maxSingleTxDisposalPct)}% of Liquidity`,
      failure: "DEV_DISPOSAL_GATE_FAILED",
    };
  },
  // The strategy's verified path: `requireVerifiedHolders: true`, every value supplied.
  BUNDLER_CONCENTRATION_GATE: (v) => {
    const c = classify(v);
    const holders = v.holdersCount;
    const rug = v.rugScore;
    const danger = v.hasDangerRisk;
    const top10 = v.top10HolderPct;
    const bundler = v.bundlerPct;
    const established = cpmmHandoffEstablishedBranch({
      ...(v as unknown as CpmmHandoffEstablishedBranchInputs),
      minEstablishedHolders: D.minEstablishedHolders,
    });
    const maxBundler = established ? D.maxBundlerPct : 0.5;
    const minHolders = c.viral ? 1000 : c.runner ? D.minEstablishedHolders : D.minHoldersCount;
    let failure: string | undefined;
    if (typeof rug === "number" && rug > D.maxRugScore) failure = "RUGCHECK_HIGH_RISK_SCORE_FAILED";
    else if (D.rejectDangerRisks && danger === true) failure = "RUGCHECK_DANGER_FLAG_FAILED";
    else if (!isSafeNonNegativeInteger(holders)) {
      failure = "REJECTED_RUGCHECK_UNINDEXED_OR_HOLDERS_UNKNOWN";
    } else if (holders < (c.runner ? (c.viral ? 1000 : D.minEstablishedHolders) : 100)) {
      failure = "INSUFFICIENT_HOLDERS_COUNT_FAILED";
    } else if (
      typeof rug !== "number" ||
      !Number.isFinite(rug) ||
      rug < 0 ||
      typeof danger !== "boolean"
    ) {
      failure = "REJECTED_RUGCHECK_UNINDEXED_OR_HOLDERS_UNKNOWN";
    } else if (!isValidConcentration(top10)) failure = "TOP_10_CONCENTRATION_UNKNOWN";
    else if (top10 > D.maxTop10HolderPct) failure = "TOP_10_CONCENTRATION_FAILED";
    else if (!isValidConcentration(bundler)) failure = "BUNDLER_CONCENTRATION_UNKNOWN";
    else if (bundler > maxBundler) failure = "BUNDLER_CONCENTRATION_GATE_FAILED";
    return {
      passed: failure === undefined,
      value: rug as number,
      requirement: `Score <= ${D.maxRugScore}, No Danger, Bundler <= ${pct(maxBundler)}%, Top10 <= ${pct(D.maxTop10HolderPct)}%, Holders >= ${minHolders}`,
      failure: failure ?? "BUNDLER_CONCENTRATION_GATE_FAILED",
    };
  },
  ESTABLISHED_MACRO_TREND_GATE: (v) => ({
    passed: n(v, "priceChange1hPct") >= D.maxEstablishedMacroDrawdownPct,
    value: n(v, "priceChange1hPct"),
    requirement: `1h Price Change >= ${D.maxEstablishedMacroDrawdownPct.toFixed(1)}%`,
    failure: "REJECTED_ESTABLISHED_MACRO_DOWNTREND",
  }),
};

export type CpmmHandoffGateDiagnostic =
  | {
      readonly gate: CpmmHandoffGateName;
      readonly status: "WOULD_PASS";
      readonly value?: number;
      readonly requirement: string;
    }
  | {
      readonly gate: CpmmHandoffGateName;
      readonly status: "WOULD_FAIL";
      readonly value?: number;
      readonly requirement: string;
      readonly failure: string;
    }
  | {
      readonly gate: CpmmHandoffGateName;
      readonly status: "NOT_EVALUABLE";
      readonly reason: string;
    }
  | {
      readonly gate: "ESTABLISHED_MACRO_TREND_GATE";
      readonly status: "NOT_APPLICABLE";
      readonly reason: "ESTABLISHED_BRANCH_INACTIVE";
    };

/** §3.7 A1 and A2, verbatim; stated beside any comparison with V4's retrievals (D13). */
export const CPMM_HANDOFF_ASSUMPTIONS = deepFreeze([
  {
    id: "A1",
    title: "time window",
    text: "The gates read the provider's five-minute counts. That window ends at an unknown provider time (MB4) and is not the V4 capture's `300 s` observation. The comparison assumes the same rate in both.",
  },
  {
    id: "A2",
    title: "swap to transaction",
    text: "About one retrieved transaction per counted swap. Failed transactions and other pool records add retrievals that no swap count includes. A transaction that holds several counted swaps would need fewer. No comparable-coverage pair exists, so no ratio is claimed either way (assessment §8.38.72).",
  },
] as const);

/** §3.7: V4's transaction retrievals per capture. */
export const CPMM_HANDOFF_V4_TRANSACTION_RETRIEVALS = 22;

/**
 * §3.7's comparison of the default gates with V4's `22` retrievals, from the thresholds only:
 * `MIN_SELLS_GATE`'s sells, and the fewest swaps passing it and `FLOW_ABSORPTION_GATE` together.
 * It rests on A1 and A2 and is never a measurement.
 */
export function cpmmHandoffV4RetrievalComparison() {
  const sells = D.minSells5m;
  const buysAt = (ratio: number) => Math.ceil(sells * ratio);
  return {
    v4TransactionRetrievals: CPMM_HANDOFF_V4_TRANSACTION_RETRIEVALS,
    minSells5m: sells,
    minSwapsPassingMinSellsAndFlow: {
      atMostRelaxedRatio: sells + buysAt(Math.min(D.minBuyToSellRatio, 1.15)),
      atDefaultRatio: sells + buysAt(D.minBuyToSellRatio),
    },
    measured: false as const,
    assumptions: ["A1", "A2"] as const,
  };
}

export interface CpmmHandoffDiagnostics {
  /**
   * `BUY_GATE_REJECTED` when some gate would fail; `BUY_GATE_WOULD_PASS` when every gate would pass
   * or does not apply; otherwise `NOT_EVALUABLE`. Report-only: never a gate outcome (H6).
   */
  readonly outcome: "BUY_GATE_REJECTED" | "BUY_GATE_WOULD_PASS" | "NOT_EVALUABLE";
  /** The first failing gate, when every gate before it would pass or does not apply. */
  readonly firstFailingGate: CpmmHandoffGateName | null;
  readonly firstFailure: string | null;
  readonly gates: readonly CpmmHandoffGateDiagnostic[];
  readonly v4RetrievalComparison: ReturnType<typeof cpmmHandoffV4RetrievalComparison>;
}

/** §3.8 D15: one entry per gate, from the inputs that passed their own checks. */
export function cpmmHandoffGateDiagnostics(inputs: CpmmHandoffGateInputs): CpmmHandoffDiagnostics {
  const values: Record<string, unknown> = {};
  for (const [k, i] of Object.entries(inputs)) if (i.ok) values[k] = i.value;
  const firstNotPassed = (names: readonly CpmmHandoffGateInputName[]) => {
    for (const name of names) {
      const i = inputs[name];
      if (!i.ok) return i.reason;
    }
    return null;
  };
  const run = (gate: CpmmHandoffGateName): CpmmHandoffGateDiagnostic => {
    const r = cpmmHandoffGatePredicates[gate](values as Values);
    const value = r.value === undefined ? {} : { value: r.value };
    return r.passed
      ? { gate, status: "WOULD_PASS", ...value, requirement: r.requirement }
      : { gate, status: "WOULD_FAIL", ...value, requirement: r.requirement, failure: r.failure };
  };
  const gates: CpmmHandoffGateDiagnostic[] = [];
  let gate0: CpmmHandoffGateDiagnostic["status"] | null = null;
  for (const { gate, inputs: names } of CPMM_HANDOFF_GATES) {
    if (gate0 !== null && gate0 !== "WOULD_PASS") {
      gates.push({ gate, status: "NOT_EVALUABLE", reason: `GATE_0_${gate0}` });
      continue;
    }
    let entry: CpmmHandoffGateDiagnostic;
    if (gate === "ESTABLISHED_MACRO_TREND_GATE") {
      const branchReason = firstNotPassed([...RUNNER, "holdersCount"]);
      if (branchReason !== null) entry = { gate, status: "NOT_EVALUABLE", reason: branchReason };
      else if (
        !cpmmHandoffEstablishedBranch({
          ...(values as unknown as CpmmHandoffEstablishedBranchInputs),
          minEstablishedHolders: D.minEstablishedHolders,
        })
      ) {
        entry = { gate, status: "NOT_APPLICABLE", reason: "ESTABLISHED_BRANCH_INACTIVE" };
      } else {
        const reason = firstNotPassed(["priceChange1hPct"]);
        entry = reason === null ? run(gate) : { gate, status: "NOT_EVALUABLE", reason };
      }
    } else {
      const reason = firstNotPassed(names);
      entry = reason === null ? run(gate) : { gate, status: "NOT_EVALUABLE", reason };
    }
    if (gate === "SYMBOL_BLACKLIST_GATE") gate0 = entry.status;
    gates.push(entry);
  }
  const settled = (g: CpmmHandoffGateDiagnostic) =>
    g.status === "WOULD_PASS" || g.status === "NOT_APPLICABLE";
  const first = gates.find((g) => !settled(g));
  const anyFail = gates.some((g) => g.status === "WOULD_FAIL");
  return {
    outcome: anyFail
      ? "BUY_GATE_REJECTED"
      : first === undefined
        ? "BUY_GATE_WOULD_PASS"
        : "NOT_EVALUABLE",
    firstFailingGate: first?.status === "WOULD_FAIL" ? first.gate : null,
    firstFailure: first?.status === "WOULD_FAIL" ? first.failure : null,
    gates,
    v4RetrievalComparison: cpmmHandoffV4RetrievalComparison(),
  };
}
