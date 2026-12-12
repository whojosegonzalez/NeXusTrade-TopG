/**
 * Step 8 CPMM paper evidence handoff: the pure core (design
 * docs/research-planning/cpmm-step8-evidence-handoff-design.md, revision 9, §3.8 and §3.8.1).
 *
 * Seven stages are checked in a fixed order, each with its codes in a fixed order. Within a stage
 * every check runs and every failure is listed; the first is the primary reason. Stages after a
 * refusing stage are `NOT_CHECKED` (D14). A handoff is `ACCEPTED` only when all seven pass.
 *
 * Pure: no file access, network, clock, randomness or environment. Report-only (H6): nothing here
 * calls a buy gate, admits a strategy input, places an order or changes a wallet. Every flag is
 * literal `false`.
 */

/** §3.8: the report kind and version. */
export const CPMM_PAPER_EVIDENCE_HANDOFF_REPORT_KIND =
  "CPMM_PAPER_EVIDENCE_HANDOFF_REPORT" as const;
/** §2: the handoff record kind, present in a report only when the handoff is `ACCEPTED`. */
export const CPMM_PAPER_EVIDENCE_HANDOFF_RECORD_KIND = "CPMM_PAPER_EVIDENCE_HANDOFF" as const;

export type CpmmHandoffStageId = "S1" | "S2" | "S3" | "S4" | "S5" | "S6" | "S7";
export type CpmmHandoffStageStatus = "PASSED" | "REFUSED" | "NOT_CHECKED";

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

/** §3.8.1 S4: the §2 flow fields in §2 order, each with its fixed code. */
export const CPMM_HANDOFF_FLOW_FIELD_CODES = deepFreeze([
  ["window.startMs", "MISSING_WINDOW_START"],
  ["window.endMs", "MISSING_WINDOW_END"],
  ["epoch", "MISSING_EPOCH"],
  ["buys", "MISSING_BUYS"],
  ["sells", "MISSING_SELLS"],
  ["flowRatio", "MISSING_FLOW_RATIO"],
  ["unit", "MISSING_UNIT"],
  ["outcome", "MISSING_OUTCOME"],
  ["paperOnlyFlowEligible", "MISSING_PAPER_ONLY_FLOW_ELIGIBLE"],
  ["paperFlowEligibleAsOfDecision", "MISSING_PAPER_FLOW_ELIGIBLE_AS_OF_DECISION"],
  ["qualificationReason", "MISSING_QUALIFICATION_REASON"],
  ["providerAssumptions", "MISSING_PROVIDER_ASSUMPTIONS"],
  ["uncertainties", "MISSING_UNCERTAINTIES"],
] as const);

/** §3.8.1 S5: the §2 security fields in §2 order, each with its fixed code. */
export const CPMM_HANDOFF_SECURITY_FIELD_CODES = deepFreeze([
  ["mintAuthorityDisabled", "MISSING_MINT_AUTHORITY_DISABLED"],
  ["freezeAuthorityDisabled", "MISSING_FREEZE_AUTHORITY_DISABLED"],
  ["splTokenProgram", "MISSING_SPL_TOKEN_PROGRAM"],
  ["rugScore", "MISSING_RUG_SCORE"],
  ["hasDangerRisk", "MISSING_HAS_DANGER_RISK"],
  ["top10HolderPct", "MISSING_TOP10_HOLDER_PCT"],
  ["holdersCount", "MISSING_HOLDERS_COUNT"],
  ["bundlerPct", "MISSING_BUNDLER_PCT"],
] as const);

export type CpmmHandoffMarketField =
  | "liquidityUsd"
  | "marketCapUsd"
  | "lmcRatio"
  | "assetAgeSeconds"
  | "volume5mUsd"
  | "buys5m"
  | "sells5m"
  | "buyToSellRatio"
  | "symbol"
  | "momentum5mBps"
  | "priceChange1hPct"
  | "maxSingleDisposalUsd"
  | "spotPriceSol"
  | "spotPriceUsd";

export interface CpmmHandoffMarketFieldSpec {
  readonly field: CpmmHandoffMarketField;
  /** The S7 presence code; null for a field that is not a gate input (§3.8.1). */
  readonly code: string | null;
  readonly unit: string;
  readonly window: string;
}

/** §3.8.1 S7: the market fields in §3.5 order, with their codes, units and windows (MB7, MB8). */
export const CPMM_HANDOFF_MARKET_FIELDS: readonly CpmmHandoffMarketFieldSpec[] = deepFreeze([
  { field: "liquidityUsd", code: "MISSING_LIQUIDITY", unit: "USD", window: "AT_READ" },
  { field: "marketCapUsd", code: "MISSING_MARKET_CAP", unit: "USD", window: "AT_READ" },
  { field: "lmcRatio", code: "MISSING_LMC_RATIO", unit: "RATIO", window: "AT_READ" },
  { field: "assetAgeSeconds", code: "MISSING_ASSET_AGE", unit: "SECONDS", window: "AT_D" },
  { field: "volume5mUsd", code: "MISSING_VOLUME5M", unit: "USD", window: "m5" },
  { field: "buys5m", code: "MISSING_BUYS5M", unit: "TXNS", window: "m5" },
  { field: "sells5m", code: "MISSING_SELLS5M", unit: "TXNS", window: "m5" },
  { field: "buyToSellRatio", code: "MISSING_BUY_TO_SELL_RATIO", unit: "RATIO", window: "m5" },
  { field: "symbol", code: "MISSING_SYMBOL", unit: "TEXT", window: "NONE" },
  { field: "momentum5mBps", code: "MISSING_MOMENTUM5M", unit: "BPS", window: "m5" },
  { field: "priceChange1hPct", code: "MISSING_PRICE_CHANGE_1H", unit: "PERCENT", window: "h1" },
  {
    field: "maxSingleDisposalUsd",
    code: "MISSING_MAX_SINGLE_DISPOSAL",
    unit: "USD",
    window: "CUTOFF_MINUS_180S",
  },
  { field: "spotPriceSol", code: null, unit: "SOL_PER_TOKEN", window: "AT_READ" },
  { field: "spotPriceUsd", code: null, unit: "USD_PER_TOKEN", window: "AT_READ" },
]);

export interface CpmmHandoffStageSpec {
  readonly id: CpmmHandoffStageId;
  readonly name: string;
  /** Every code the stage can give, in its fixed order (§3.8, §3.8.1). */
  readonly codes: readonly string[];
}

/** §3.8 and §3.8.1: the seven stages in order, each with its codes in order. */
export const CPMM_HANDOFF_STAGES: readonly CpmmHandoffStageSpec[] = deepFreeze([
  {
    id: "S1",
    name: "EVIDENCE",
    codes: [
      "MANIFEST_VERSION_UNSUPPORTED",
      "SECURITY_ABSENT",
      "EVIDENCE_INTEGRITY_FAILED",
      "EVIDENCE_MISSING",
      "EVIDENCE_BINDING_MISMATCH",
      "SECURITY_CHECK_FAILED",
      "EVIDENCE_NOT_VERIFIED",
      "PAPER_ONLY",
    ],
  },
  {
    id: "S2",
    name: "QUALIFICATION",
    codes: [
      "QUALIFICATION_STATUS",
      "CONTRADICTED_GATE11_INPUTS",
      "CONTRADICTED_FLAGS",
      "PROVENANCE_MISMATCH",
    ],
  },
  {
    id: "S3",
    name: "IDENTITY_AND_TIME",
    codes: ["IDENTITY_MISMATCH", "GATE11_BINDING_MISMATCH", "STALE_AT_D", "NOT_AS_OF_D"],
  },
  {
    id: "S4",
    name: "FLOW",
    codes: [
      ...CPMM_HANDOFF_FLOW_FIELD_CODES.map(([, code]) => code),
      "FLOW_WINDOW_MISMATCH",
      "CONTRADICTED_FLOW_OUTCOME",
      "CONTRADICTED_EMPTY_WINDOW",
      "FLOW_RATIO_MISMATCH",
    ],
  },
  {
    id: "S5",
    name: "SECURITY_VALUES",
    codes: [...CPMM_HANDOFF_SECURITY_FIELD_CODES.map(([, code]) => code), "UNIT_OUT_OF_RANGE"],
  },
  { id: "S6", name: "LP", codes: ["LP_BINDING_MISMATCH", "LP_ARITHMETIC"] },
  {
    id: "S7",
    name: "MARKET_INPUTS",
    codes: [
      "MARKET_SOURCE_UNDECIDED",
      "MARKET_IDENTITY_MISMATCH",
      "MARKET_FUTURE_DATED",
      "MARKET_COMPLETED_AFTER_D",
      "MARKET_STALE_AT_D",
      "MARKET_SLOT_MISMATCH",
      "MARKET_EVIDENCE_MISSING",
      "MARKET_NOT_RECOMPUTED",
      "MARKET_UNIT_UNLABELLED",
      ...CPMM_HANDOFF_MARKET_FIELDS.flatMap((f) => (f.code === null ? [] : [f.code])),
    ],
  },
]);

/** §3.8: the report's flags, literal `false`. */
export const CPMM_HANDOFF_FLAGS = deepFreeze({
  strategyGateAdmitted: false as const,
  isPaperQualified: false as const,
  orderPlaced: false as const,
  walletChanged: false as const,
});

/** §2 "Carried": the limitations every report states, verbatim. */
export const CPMM_HANDOFF_LIMITATIONS: readonly string[] = deepFreeze([
  "`D` is a supplied assertion",
  "`bundlerPct` is provider-reported",
  "deployed-program correspondence is unverified",
  "locks are not counted",
]);

export interface CpmmHandoffStageResult {
  readonly stage: CpmmHandoffStageId;
  readonly name: string;
  readonly status: CpmmHandoffStageStatus;
  readonly codes: readonly string[];
}

export interface CpmmHandoffOutcome {
  readonly handoff: "ACCEPTED" | "REFUSED";
  /** Null only when `ACCEPTED`. */
  readonly refusal: { readonly primary: string; readonly all: readonly string[] } | null;
  readonly stages: readonly CpmmHandoffStageResult[];
}

/** One stage's check: every failing code of that stage, in any order (the engine orders them). */
export type CpmmHandoffStageCheck = () => Iterable<string>;

/**
 * §3.8: runs the stages in order. A stage's codes are put in the stage's fixed order without
 * duplicates; the first refusing stage refuses the handoff and no later check runs. A code that
 * does not belong to its stage is a programming error and throws.
 */
export function runCpmmHandoffStages(
  checks: Readonly<Record<CpmmHandoffStageId, CpmmHandoffStageCheck>>,
): CpmmHandoffOutcome {
  const stages: CpmmHandoffStageResult[] = [];
  let refusal: CpmmHandoffOutcome["refusal"] = null;
  for (const spec of CPMM_HANDOFF_STAGES) {
    if (refusal !== null) {
      stages.push({ stage: spec.id, name: spec.name, status: "NOT_CHECKED", codes: [] });
      continue;
    }
    const found = new Set<string>();
    for (const code of checks[spec.id]()) {
      if (!spec.codes.includes(code))
        throw new Error(`HANDOFF_STAGE_CODE_UNKNOWN:${spec.id}:${code}`);
      found.add(code);
    }
    const codes = spec.codes.filter((c) => found.has(c));
    stages.push({
      stage: spec.id,
      name: spec.name,
      status: codes.length === 0 ? "PASSED" : "REFUSED",
      codes,
    });
    if (codes.length > 0) refusal = { primary: codes[0]!, all: codes };
  }
  return deepFreeze({ handoff: refusal === null ? "ACCEPTED" : "REFUSED", refusal, stages });
}

/** True when the stage ran and passed. */
export function cpmmHandoffStagePassed(
  outcome: CpmmHandoffOutcome,
  stage: CpmmHandoffStageId,
): boolean {
  return outcome.stages.find((s) => s.stage === stage)?.status === "PASSED";
}

/**
 * The report's canonical text: object keys sorted at every depth, two-space indentation and a
 * final newline. `undefined`, functions, symbols, `bigint` and non-finite numbers are refused
 * (they would otherwise be dropped or rewritten silently), so equal reports are byte-identical.
 */
export function canonicalCpmmHandoffJson(value: unknown): string {
  const canonical = (v: unknown, at: string): unknown => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw new Error(`HANDOFF_JSON_NON_FINITE:${at}`);
      return Object.is(v, -0) ? 0 : v;
    }
    if (Array.isArray(v)) return v.map((x, i) => canonical(x, `${at}[${i}]`));
    if (typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) {
        out[k] = canonical((v as Record<string, unknown>)[k], `${at}.${k}`);
      }
      return out;
    }
    throw new Error(`HANDOFF_JSON_UNSUPPORTED:${at}:${typeof v}`);
  };
  return `${JSON.stringify(canonical(value, "$"), null, 2)}\n`;
}

export { deepFreeze as deepFreezeCpmmHandoff };
