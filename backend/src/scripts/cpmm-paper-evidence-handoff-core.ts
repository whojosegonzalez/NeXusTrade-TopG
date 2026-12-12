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
import { createHash } from "node:crypto";
import {
  WSOL_MINT_ADDRESS,
  parseDexScreenerCpmmTokenPairs,
} from "../candidate-scanner/DexScreenerCpmmCandidateMarketParser.js";
import {
  CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  type CpmmActiveWindowResultSecurityVerification,
} from "./cpmm-active-window-result-evidence.js";
import {
  CPMM_PAPER_FLOW_NON_CERTIFICATIONS,
  cpmmPaperFlowRatio,
} from "./cpmm-paper-flow-policy.js";
import {
  CPMM_HANDOFF_ASSUMPTIONS,
  cpmmHandoffEstablishedBranch,
  cpmmHandoffGateDiagnostics,
  type CpmmHandoffDiagnostics,
  type CpmmHandoffGateInput,
  type CpmmHandoffGateInputName,
} from "./cpmm-paper-evidence-handoff-gates.js";
import type { CpmmSecurityVerification } from "./cpmm-security-evidence.js";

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
  { id: "S6", name: "LP", codes: ["LP_BINDING_MISMATCH", "LP_ARITHMETIC", "LP_BELOW_THRESHOLD"] },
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

// ---------------------------------------------------------------------------------------------
// The handoff input and stages S1–S5 (§3.8.1)
// ---------------------------------------------------------------------------------------------

/** D2 (c): synthetic evidence exists only in tests; the CLI can only give `SEALED_BUNDLE`. */
export type CpmmHandoffEvidenceOrigin = "SEALED_BUNDLE" | "SYNTHETIC";

export interface CpmmHandoffConversion {
  /** H2: `PAPER_SIMULATION` or `BACKTEST` only; anything else refuses with `PAPER_ONLY`. */
  readonly executionContext: string;
  /** H2: the time the inputs would be converted at; must be `D`. */
  readonly conversionTimeMs: number | null;
  /** The strategy's candidate the inputs would be converted for (§3.1). */
  readonly candidate: { readonly poolId: string; readonly mintAddress: string } | null;
}

export interface CpmmPaperEvidenceHandoffInput {
  readonly evidenceOrigin: CpmmHandoffEvidenceOrigin;
  /**
   * The exact text of `result-manifest.json` as the handoff read it, or `null` when it could not
   * be read. It establishes the version only when it hashes to the verifier's `manifestSha256`.
   */
  readonly resultManifestText: string | null;
  /** `verifyCpmmActiveWindowResultWithSecurity`'s result, as returned; `null` when it was not run. */
  readonly verification: CpmmActiveWindowResultSecurityVerification | null;
  /**
   * §3.3 P1: `verifyCpmmSecurityEvidenceForBinding` read on the security directory the result
   * verification used; `null` when it was not read.
   */
  readonly lpBinding: CpmmHandoffLpBinding | null;
  /** S7: the market values and the reads they name; `null` when none were supplied. */
  readonly market: CpmmHandoffMarketEvidence | null;
  /** §3.9.2: the sealed RugCheck report of the same security bundle; `null` when not supplied. */
  readonly rugCheckReport: unknown;
  readonly conversion: CpmmHandoffConversion;
}

/** §3.3 P1: the parts of `verifyCpmmSecurityEvidenceForBinding`'s result S6 reads. */
export interface CpmmHandoffLpBinding {
  readonly manifestSha256: string | null;
  readonly verification: CpmmSecurityVerification;
}

export type CpmmHandoffManifestRead = "ESTABLISHED" | "UNREADABLE" | "DIGEST_MISMATCH" | "INVALID";

/** The manifest facts S1 uses: established only from the digest-bound text. */
export interface CpmmHandoffEstablishedManifest {
  readonly read: CpmmHandoffManifestRead;
  readonly version: number | null;
  readonly runId: string | null;
  /** The recorded security role: `NONE` when the manifest has no security entry. */
  readonly security: "PRESENT" | "ABSENT" | "NONE" | "INVALID" | null;
}

/** Own data properties only: getters and inherited properties are never invoked or read. */
function own(v: unknown, key: string): unknown {
  if (v === null || typeof v !== "object") return undefined;
  const d = Object.getOwnPropertyDescriptor(v, key);
  return d !== undefined && "value" in d ? d.value : undefined;
}
function get(v: unknown, ...keys: string[]): unknown {
  let at = v;
  for (const k of keys) at = own(at, k);
  return at;
}
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isSafeInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const isCount = (v: unknown): v is number => isSafeInt(v) && v >= 0;
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const strings = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? [...(v as string[])] : null;
const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const SHA256 = /^[0-9a-f]{64}$/;
/** True when `v` has exactly the keys of `expected`, each with the same primitive value. */
const sameFlat = (v: unknown, expected: Readonly<Record<string, unknown>>): boolean =>
  isRecord(v) &&
  Object.keys(v).length === Object.keys(expected).length &&
  Object.keys(expected).every((k) => own(v, k) === expected[k]);

/** §3.8.1 S1: the version is established only from text that hashes to the verifier's digest. */
export function establishCpmmHandoffManifest(
  text: string | null,
  verifierManifestSha256: unknown,
): CpmmHandoffEstablishedManifest {
  const none = (read: CpmmHandoffManifestRead): CpmmHandoffEstablishedManifest => ({
    read,
    version: null,
    runId: null,
    security: null,
  });
  if (typeof text !== "string") return none("UNREADABLE");
  if (
    typeof verifierManifestSha256 !== "string" ||
    !SHA256.test(verifierManifestSha256) ||
    sha256Hex(text) !== verifierManifestSha256
  ) {
    return none("DIGEST_MISMATCH");
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    return none("INVALID");
  }
  const version = own(manifest, "version");
  if (own(manifest, "kind") !== "CPMM_ACTIVE_WINDOW_RESULT" || !isSafeInt(version)) {
    return none("INVALID");
  }
  const runId = own(manifest, "runId");
  const security = own(manifest, "security");
  const securityStatus = own(security, "status");
  return {
    read: "ESTABLISHED",
    version,
    runId: typeof runId === "string" ? runId : null,
    security:
      security === undefined
        ? "NONE"
        : own(security, "role") === "SECURITY" &&
            (securityStatus === "PRESENT" || securityStatus === "ABSENT")
          ? securityStatus
          : "INVALID",
  };
}

/** §3.8.1: the verifier statuses S1 lets through to Q (S2), which judges them. */
const S1_PASS_THROUGH_STATUSES: ReadonlySet<string> = new Set([
  "VERIFIED",
  "ANALYSIS_UNAVAILABLE",
  "DECISION_STATE_INCONSISTENT",
  "CLAIMS_INCONSISTENT",
  "RECOMPUTATION_MISMATCH",
]);
/** The statuses S1 classifies; any other (`SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION` included) refuses. */
const S1_KNOWN_STATUSES: ReadonlySet<string> = new Set([
  ...S1_PASS_THROUGH_STATUSES,
  "INTEGRITY_FAILED",
  "SOURCE_FAILED",
]);
const INTEGRITY_CODE = /^(ROLE_INTEGRITY_FAILED|SOURCE_INTEGRITY_FAILED|SOURCE_DIGEST_MISMATCH):/;
const MISSING_CODE = /^SOURCE_MISSING:/;
const BINDING_CODE =
  /^(SOURCE_BINDING_MISMATCH:|SOURCE_ROLE_UNEXPECTED:|ROLE_ABSENCE_CONTRADICTED:|SOURCE_LINKAGE_MISMATCH$|SOURCE_WINDOW_SEMANTICS_MISMATCH$|ROLE_TABLE_INCONSISTENT$|HISTORY_EVIDENCE_IN_V4_BUNDLE$)/;
const EXECUTION_CONTEXTS: ReadonlySet<string> = new Set(["PAPER_SIMULATION", "BACKTEST"]);

/** The values S1–S5 read, taken once from the input with own-property reads only. */
interface HandoffView {
  readonly manifest: CpmmHandoffEstablishedManifest;
  readonly status: unknown;
  readonly codes: readonly string[];
  /** False when the verifier's `codes` is not a list of strings: S1 then refuses. */
  readonly codesValid: boolean;
  readonly security: unknown;
  readonly q: unknown;
  readonly projection: unknown;
  readonly gate11: unknown;
  readonly recomputed: unknown;
  readonly target: { readonly poolAddress: string; readonly candidateMint: string } | null;
  readonly decisionTimeMs: number | null;
}

const targetOf = (v: unknown): HandoffView["target"] => {
  const pool = own(v, "poolAddress");
  const mint = own(v, "candidateMint");
  return isText(pool) && isText(mint) ? { poolAddress: pool, candidateMint: mint } : null;
};

function viewOf(input: CpmmPaperEvidenceHandoffInput): HandoffView {
  const v: unknown = input.verification;
  const q = own(v, "qualification");
  const projection = own(q, "projection");
  const d = get(projection, "result", "decisionTimeMs");
  const codes = strings(own(v, "codes"));
  return {
    manifest: establishCpmmHandoffManifest(input.resultManifestText, own(v, "manifestSha256")),
    status: own(v, "status"),
    codes: codes ?? [],
    codesValid: codes !== null,
    security: own(v, "security"),
    q,
    projection,
    gate11: own(q, "gate11Inputs"),
    recomputed: own(v, "recomputed"),
    target: targetOf(get(projection, "result", "target")),
    decisionTimeMs: isSafeInt(d) ? d : null,
  };
}

/** §3.8.1 S1 Evidence. */
function checkEvidence(input: CpmmPaperEvidenceHandoffInput, view: HandoffView): string[] {
  const out: string[] = [];
  const { manifest: m, status, codes } = view;
  const check = own(view.security, "status");
  const sec = own(view.projection, "security");
  const established = m.read === "ESTABLISHED";
  if (established && m.version !== 4) out.push("MANIFEST_VERSION_UNSUPPORTED");
  if ((established && (m.security === "NONE" || m.security === "ABSENT")) || check === "ABSENT") {
    out.push("SECURITY_ABSENT");
  }
  const recognisedVersion = get(view.projection, "result", "manifestVersion");
  const integrity =
    !established ||
    m.security === "INVALID" ||
    status === "INTEGRITY_FAILED" ||
    codes.some((c) => INTEGRITY_CODE.test(c)) ||
    own(sec, "role") === "INVALID" ||
    own(sec, "integrity") === "FAILED" ||
    (isSafeInt(recognisedVersion) && recognisedVersion !== m.version);
  const missing = codes.some((c) => MISSING_CODE.test(c)) || check === "SOURCE_MISSING";
  const recorded = own(sec, "recordedManifestSha256");
  const read = own(sec, "readManifestSha256");
  const binding =
    codes.some((c) => BINDING_CODE.test(c)) ||
    (typeof recorded === "string" && typeof read === "string" && recorded !== read);
  // A V4 manifest that records the security role needs the role check itself `VERIFIED`: a
  // missing or unrecognised check refuses here, so `binding.verified` stays false. `ABSENT` and
  // `SOURCE_MISSING` already refuse above with their own codes.
  const roleRequired = established && m.version === 4 && m.security === "PRESENT";
  const securityFailed =
    check === "FAILED" ||
    (roleRequired && check !== "VERIFIED" && check !== "ABSENT" && check !== "SOURCE_MISSING");
  if (integrity) out.push("EVIDENCE_INTEGRITY_FAILED");
  if (missing) out.push("EVIDENCE_MISSING");
  if (binding) out.push("EVIDENCE_BINDING_MISMATCH");
  if (securityFailed) out.push("SECURITY_CHECK_FAILED");
  // Fail-closed: a source or role code no family above names (for example
  // `ROLE_REPLAY_MISMATCH:*`), or `SOURCE_FAILED` with no named cause, still refuses.
  const fired = integrity || missing || binding || securityFailed;
  const sourceOrRoleCode = codes.some((c) => c.startsWith("SOURCE_") || c.startsWith("ROLE_"));
  if (
    !isRecord(input.verification) ||
    typeof status !== "string" ||
    !S1_KNOWN_STATUSES.has(status) ||
    !view.codesValid ||
    ((status === "SOURCE_FAILED" || sourceOrRoleCode) && !fired)
  ) {
    out.push("EVIDENCE_NOT_VERIFIED");
  }
  if (!EXECUTION_CONTEXTS.has(input.conversion.executionContext)) out.push("PAPER_ONLY");
  return out;
}

const Q_PROVENANCE_LABELS = Object.freeze({
  eligibilityBasis: "VERIFIED_AFTER_CAPTURE",
  answerAtDecisionTime: "NOT_AVAILABLE",
  decisionTimeProvenanceEstablishedAfterSealing: false,
});

/** §3.8.1 S2 Qualification. */
function checkQualification(view: HandoffView): string[] {
  const out: string[] = [];
  const { q, gate11 } = view;
  const qualified = own(q, "status") === "QUALIFIED";
  const reasons = strings(own(q, "reasons"));
  if (
    own(q, "kind") !== "CPMM_COMBINED_PAPER_QUALIFICATION" ||
    !qualified ||
    reasons === null ||
    reasons.length > 0 ||
    // A QUALIFIED projection counts only when the result verifier itself returned VERIFIED.
    view.status !== "VERIFIED"
  ) {
    out.push("QUALIFICATION_STATUS");
  }
  const gate11Present = gate11 !== undefined && gate11 !== null;
  if (qualified !== gate11Present) out.push("CONTRADICTED_GATE11_INPUTS");
  const paperFlowFlags = get(view.recomputed, "paperFlow", "nonCertifications");
  if (
    (isRecord(q) && !sameFlat(own(q, "flags"), CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS)) ||
    (gate11Present &&
      (own(gate11, "thresholdsApplied") !== false ||
        own(gate11, "strategyGateAdmitted") !== false)) ||
    (paperFlowFlags !== undefined &&
      paperFlowFlags !== null &&
      !sameFlat(paperFlowFlags, CPMM_PAPER_FLOW_NON_CERTIFICATIONS))
  ) {
    out.push("CONTRADICTED_FLAGS");
  }
  if (
    (isRecord(q) && !sameFlat(own(q, "provenance"), Q_PROVENANCE_LABELS)) ||
    (gate11Present &&
      (own(gate11, "source") !== "RECOMPUTED_FROM_SEALED_EVIDENCE_AT_D" ||
        own(gate11, "bundlerProvenance") !== "PROVIDER_REPORTED_UNVERIFIED" ||
        own(gate11, "bundlerMetric") !== "INITIAL_LAUNCH_ALLOCATION_PROXY" ||
        own(gate11, "requireVerifiedHolders") !== true))
  ) {
    out.push("PROVENANCE_MISMATCH");
  }
  return out;
}

/** H2: the evidence-age limit from the verified cutoff retrieval to `D`. */
export const CPMM_HANDOFF_MAX_CUTOFF_AGE_MS = 15_000;
/** H5, §2: `W` is exactly sixty seconds. */
export const CPMM_HANDOFF_WINDOW_MS = 60_000;

/** §3.8.1 S3 Identity and time. */
function checkIdentityAndTime(input: CpmmPaperEvidenceHandoffInput, view: HandoffView): string[] {
  const out: string[] = [];
  const { target, decisionTimeMs: D, gate11 } = view;
  const plan = get(view.projection, "security", "plan");
  const planTarget = targetOf(own(plan, "target"));
  const candidate = input.conversion.candidate;
  if (
    target === null ||
    planTarget === null ||
    planTarget.poolAddress !== target.poolAddress ||
    planTarget.candidateMint !== target.candidateMint ||
    candidate === null ||
    candidate.poolId !== target.poolAddress ||
    candidate.mintAddress !== target.candidateMint
  ) {
    out.push("IDENTITY_MISMATCH");
  }
  if (
    target === null ||
    D === null ||
    own(gate11, "candidateMint") !== target.candidateMint ||
    own(gate11, "decisionTimeMs") !== D
  ) {
    out.push("GATE11_BINDING_MISMATCH");
  }
  const retrievedAtMs = get(view.projection, "result", "enumeration", "cutoff", "retrievedAtMs");
  if (
    D === null ||
    !isSafeInt(retrievedAtMs) ||
    D - retrievedAtMs < 0 ||
    D - retrievedAtMs > CPMM_HANDOFF_MAX_CUTOFF_AGE_MS
  ) {
    out.push("STALE_AT_D");
  }
  if (
    D === null ||
    input.conversion.conversionTimeMs !== D ||
    own(plan, "decisionTimeMs") !== D ||
    own(view.recomputed, "decisionTimeMs") !== D
  ) {
    out.push("NOT_AS_OF_D");
  }
  return out;
}

/** The §2 flow fields as S4 reads them; `undefined` marks a missing value. */
interface FlowFields {
  readonly "window.startMs"?: number | undefined;
  readonly "window.endMs"?: number | undefined;
  readonly epoch?: number | undefined;
  readonly buys?: number | undefined;
  readonly sells?: number | undefined;
  readonly flowRatio?: number | undefined;
  readonly unit?: string | undefined;
  readonly outcome?: string | undefined;
  readonly paperOnlyFlowEligible?: boolean | undefined;
  readonly paperFlowEligibleAsOfDecision?: boolean | undefined;
  readonly qualificationReason?: string | undefined;
  readonly providerAssumptions?: readonly string[] | undefined;
  readonly uncertainties?: readonly string[] | undefined;
}

function flowFieldsOf(view: HandoffView): FlowFields {
  const counts = own(view.recomputed, "counts");
  const flow = own(view.recomputed, "paperFlow");
  const pf = own(flow, "paperFlow");
  const result = own(view.projection, "result");
  const pick = <T>(v: unknown, ok: (x: unknown) => x is T): T | undefined =>
    ok(v) ? v : undefined;
  const isBool = (x: unknown): x is boolean => typeof x === "boolean";
  const isString = (x: unknown): x is string => typeof x === "string";
  const isRatio = (x: unknown): x is number => isFiniteNumber(x) && x >= 0;
  const list = (v: unknown) => strings(v) ?? undefined;
  return {
    "window.startMs": pick(own(pf, "windowStartMs"), isSafeInt),
    "window.endMs": pick(own(pf, "windowEndMs"), isSafeInt),
    epoch: pick(own(pf, "validatedEpoch"), isCount),
    buys: pick(own(counts, "buys"), isCount),
    sells: pick(own(counts, "sells"), isCount),
    flowRatio: pick(own(counts, "flowRatio"), isRatio),
    unit: pick(own(counts, "unit"), isString),
    outcome: pick(own(result, "outcome"), isString),
    paperOnlyFlowEligible: pick(own(result, "paperOnlyFlowEligible"), isBool),
    paperFlowEligibleAsOfDecision: pick(own(result, "paperFlowEligibleAsOfDecision"), isBool),
    qualificationReason: pick(own(pf, "reason"), isText),
    providerAssumptions: list(own(flow, "providerAssumptions")),
    uncertainties: list(own(flow, "unresolvedUncertainties")),
  };
}

/** §3.8.1 S4 Flow. */
function checkFlow(view: HandoffView): string[] {
  const out: string[] = [];
  const f = flowFieldsOf(view);
  for (const [field, code] of CPMM_HANDOFF_FLOW_FIELD_CODES) {
    if (f[field] === undefined) out.push(code);
  }
  const start = f["window.startMs"];
  const end = f["window.endMs"];
  const flow = own(view.recomputed, "paperFlow");
  if (
    (start !== undefined && end !== undefined && end - start !== CPMM_HANDOFF_WINDOW_MS) ||
    get(flow, "paperFlow", "decisionTimeMs") !== view.decisionTimeMs
  ) {
    out.push("FLOW_WINDOW_MISMATCH");
  }
  if (
    (f.outcome !== undefined && f.outcome !== "DECIDED_PAPER_FLOW_ELIGIBLE") ||
    (isRecord(flow) && own(flow, "status") !== "PAPER_FLOW_ELIGIBLE") ||
    f.paperOnlyFlowEligible === false ||
    f.paperFlowEligibleAsOfDecision === false ||
    (f.unit !== undefined && f.unit !== "SWAP_EVENTS")
  ) {
    out.push("CONTRADICTED_FLOW_OUTCOME");
  }
  if (f.buys !== undefined && f.sells !== undefined && f.buys + f.sells === 0) {
    out.push("CONTRADICTED_EMPTY_WINDOW");
  }
  if (
    f.buys !== undefined &&
    f.sells !== undefined &&
    f.flowRatio !== undefined &&
    f.flowRatio !== cpmmPaperFlowRatio(f.buys, f.sells)
  ) {
    out.push("FLOW_RATIO_MISMATCH");
  }
  return out;
}

/** The §2 and §3.2 security values as S5 reads them; `undefined` marks a missing value. */
interface SecurityFields {
  readonly mintAuthorityDisabled?: true | undefined;
  readonly freezeAuthorityDisabled?: true | undefined;
  readonly splTokenProgram?: true | undefined;
  readonly rugScore?: number | undefined;
  readonly hasDangerRisk?: boolean | undefined;
  readonly top10HolderPct?: number | undefined;
  readonly holdersCount?: number | undefined;
  readonly bundlerPct?: number | undefined;
}

function securityFieldsOf(view: HandoffView): SecurityFields {
  const parts = get(view.projection, "security", "scoped", "parts");
  const passes = (name: string): true | undefined =>
    get(parts, name, "ok") === true && get(parts, name, "basis") === "FULL" ? true : undefined;
  const g = view.gate11;
  const num = (k: string) => {
    const v = own(g, k);
    return isFiniteNumber(v) ? v : undefined;
  };
  const holders = own(g, "holdersCount");
  const danger = own(g, "hasDangerRisk");
  return {
    mintAuthorityDisabled: passes("MINT_AUTHORITY"),
    freezeAuthorityDisabled: passes("FREEZE_AUTHORITY"),
    splTokenProgram: passes("TOKEN_PROGRAM"),
    rugScore: num("rugScore"),
    hasDangerRisk: typeof danger === "boolean" ? danger : undefined,
    top10HolderPct: num("top10HolderPct"),
    holdersCount: isSafeInt(holders) ? holders : undefined,
    bundlerPct: num("bundlerPct"),
  };
}

const inUnitInterval = (v: number) => v >= 0 && v <= 1;

/** §3.8.1 S5 Security values. */
function checkSecurityValues(view: HandoffView): string[] {
  const out: string[] = [];
  const s = securityFieldsOf(view);
  for (const [field, code] of CPMM_HANDOFF_SECURITY_FIELD_CODES) {
    if (s[field] === undefined) out.push(code);
  }
  if (
    (s.rugScore !== undefined && s.rugScore < 0) ||
    (s.holdersCount !== undefined && s.holdersCount < 0) ||
    (s.top10HolderPct !== undefined && !inUnitInterval(s.top10HolderPct)) ||
    (s.bundlerPct !== undefined && !inUnitInterval(s.bundlerPct))
  ) {
    out.push("UNIT_OUT_OF_RANGE");
  }
  return out;
}

/** §3.3 P1: the handed-over LP amounts, exact, from the same verified security bundle. */
export interface CpmmHandoffLpAmounts {
  readonly poolLpSupply: string;
  readonly lpMintSupply: string;
  readonly initialUnmintedLp: string;
  readonly issued: string;
  readonly burned: string;
  /** `floor(10000 * burned / issued)`, exact. */
  readonly bps: number;
  /** `bps / 100`; `lpBurnPctText` is the same value with two decimals. */
  readonly lpBurnPct: number;
  readonly lpBurnPctText: string;
  readonly metricProvenance: "SEALED_LP_BATCH_AT_D";
}

interface LpPath {
  readonly codes: readonly string[];
  readonly amounts: CpmmHandoffLpAmounts | null;
  /** The LP batch's context slot, when the binding held. */
  readonly contextSlot: number | null;
}

const CANONICAL_DECIMAL = /^(0|[1-9]\d*)$/;
/** §3.3: Raydium CPMM's initial unminted LP. */
const INITIAL_UNMINTED_LP = 100n;

/** The projection's view of a scoped part, as the result verifier builds it. */
const SCOPED_PARTS: ReadonlyArray<readonly [string, string, string]> = [
  ["LP", "lp", "satisfied"],
  ["MINT_AUTHORITY", "mintAuthority", "passed"],
  ["FREEZE_AUTHORITY", "freezeAuthority", "passed"],
  ["TOKEN_PROGRAM", "tokenProgram", "passed"],
  ["RUGCHECK", "rugCheck", "available"],
  ["BUNDLER", "bundler", "available"],
];
const orNull = (v: unknown): unknown => (v === undefined ? null : v);
const partView = (p: unknown, okKey: string | null) =>
  isRecord(p)
    ? {
        status: orNull(own(p, "status")),
        code: orNull(own(p, "code")),
        ok: okKey === null ? orNull(own(p, "ok")) : own(p, okKey) === true,
        basis: orNull(own(p, "basis")),
      }
    : null;
/** §3.3 rule 6: the fields the bundle's scoped result and the projection's both carry. */
function scopedFields(scoped: unknown, fromBundle: boolean): string {
  const slots = own(scoped, fromBundle ? "slots" : "contextSlots");
  const parts = own(scoped, "parts");
  const codes = own(scoped, "requirementCodes");
  return JSON.stringify([
    orNull(own(scoped, "status")),
    strings(own(scoped, "reasons")),
    orNull(own(scoped, "lpAndAuthoritiesSatisfied")),
    SCOPED_PARTS.map(([name, key, okKey]) =>
      fromBundle ? partView(own(scoped, key), okKey) : partView(own(parts, name), null),
    ),
    orNull(own(slots, fromBundle ? "lpContextSlot" : "lp")),
    orNull(own(slots, fromBundle ? "mintContextSlot" : "mint")),
    orNull(own(scoped, "securityRequirementsComplete")),
    codes === undefined || codes === null ? null : strings(codes),
  ]);
}

/** §3.3 exact re-check, `BigInt` only; `null` when any rule fails. */
function lpAmountsOf(facts: unknown, satisfied: boolean): CpmmHandoffLpAmounts | null {
  const text = (k: string): string | null => {
    const v = own(facts, k);
    return typeof v === "string" && CANONICAL_DECIMAL.test(v) ? v : null;
  };
  const poolLpSupply = text("poolLpSupply");
  const lpMintSupply = text("lpMintSupply");
  const initialUnmintedLp = text("initialUnmintedLp");
  const issued = text("issued");
  const burned = text("burned");
  if (
    poolLpSupply === null ||
    lpMintSupply === null ||
    initialUnmintedLp === null ||
    issued === null ||
    burned === null ||
    BigInt(initialUnmintedLp) !== INITIAL_UNMINTED_LP
  ) {
    return null;
  }
  const i = BigInt(poolLpSupply) - BigInt(initialUnmintedLp);
  const b = i - BigInt(lpMintSupply);
  if (BigInt(issued) !== i || BigInt(burned) !== b || i <= 0n) return null;
  if (100n * b >= 90n * i !== satisfied) return null;
  const bps = (10_000n * b) / i;
  return {
    poolLpSupply,
    lpMintSupply,
    initialUnmintedLp,
    issued,
    burned,
    bps: Number(bps),
    lpBurnPct: Number(bps) / 100,
    lpBurnPctText: `${bps / 100n}.${(bps % 100n).toString().padStart(2, "0")}`,
    metricProvenance: "SEALED_LP_BATCH_AT_D",
  };
}

/**
 * §3.3 exact re-check on a security bundle's recomputed LP facts, for HL8, which checks the LP
 * arithmetic on its own: a handoff that refuses before S6 reports no amounts. `null` when any rule
 * fails, including a `satisfied` flag that disagrees with the exact 90% comparison.
 */
export function cpmmHandoffLpExactRecheck(
  facts: unknown,
  satisfied: boolean,
): CpmmHandoffLpAmounts | null {
  return lpAmountsOf(facts, satisfied);
}

/** §3.8.1 S6 LP: the §3.3 P1 read bound to the same bundle (rules 1–6), then the exact re-check. */
function lpPathOf(input: CpmmPaperEvidenceHandoffInput, view: HandoffView): LpPath {
  const mismatch: LpPath = { codes: ["LP_BINDING_MISMATCH"], amounts: null, contextSlot: null };
  const bound: unknown = input.lpBinding;
  if (!isRecord(bound)) return mismatch;
  const v = own(bound, "verification");
  const sec = own(view.projection, "security");
  const scoped = own(sec, "scoped");
  const lpPart = get(scoped, "parts", "LP");
  const claim = get(v, "recomputation", "recomputed");
  const lp = own(claim, "lp");
  const facts = own(lp, "facts");
  const satisfied = own(lp, "satisfied");
  const boundSha = own(bound, "manifestSha256");
  const component = get(v, "recomputation", "components", "LP_BATCH");
  const target = view.target;
  const D = view.decisionTimeMs;
  const cutoffSlot = get(view.projection, "result", "enumeration", "cutoff", "slot");
  const lpSlot = get(scoped, "contextSlots", "lp");
  const rules = [
    // 1. The same manifest as the one the result verification read and the result recorded.
    isText(boundSha) &&
      boundSha === own(sec, "readManifestSha256") &&
      boundSha === own(sec, "recordedManifestSha256"),
    // 2. Integrity.
    get(v, "integrity", "status") === "VERIFIED",
    // 3. The LP component reproduced on the full basis; the recomputation is not a mismatch.
    own(component, "status") === "REPRODUCED" &&
      own(component, "basis") === "FULL" &&
      get(v, "recomputation", "status") !== "MISMATCH",
    // 4. Target, D and the slot floor.
    target !== null &&
      D !== null &&
      get(claim, "target", "poolAddress") === target.poolAddress &&
      get(claim, "target", "candidateMint") === target.candidateMint &&
      own(claim, "decisionTimeMs") === D &&
      isSafeInt(cutoffSlot) &&
      own(claim, "minimumContextSlot") === cutoffSlot,
    // 5. The LP outcome equals the projection's LP part, on the full basis, at its context slot.
    isRecord(lpPart) &&
      typeof satisfied === "boolean" &&
      own(lp, "status") === own(lpPart, "status") &&
      orNull(own(lp, "code")) === own(lpPart, "code") &&
      satisfied === own(lpPart, "ok") &&
      own(lpPart, "basis") === "FULL" &&
      isSafeInt(lpSlot) &&
      get(lp, "provenance", "contextSlot") === lpSlot &&
      // §2: the LP context slot is at or above the cutoff slot.
      isSafeInt(cutoffSlot) &&
      lpSlot >= cutoffSlot,
    // 6. The bundle's scoped result equals the projection's on the fields both carry.
    isRecord(scoped) && scopedFields(own(v, "scoped"), true) === scopedFields(scoped, false),
    // The recomputed claim and its LP facts are present.
    isRecord(claim) && isRecord(facts),
  ];
  if (!rules.every(Boolean)) return mismatch;
  const amounts = lpAmountsOf(facts, satisfied === true);
  if (amounts === null) return { codes: ["LP_ARITHMETIC"], amounts: null, contextSlot: null };
  // The policy itself: an exact burn below 90% refuses even when the claim, the bundle's scoped
  // result and the projection all agree it is below. The verified amounts are still reported.
  return 100n * BigInt(amounts.burned) >= 90n * BigInt(amounts.issued)
    ? { codes: [], amounts, contextSlot: lpSlot as number }
    : { codes: ["LP_BELOW_THRESHOLD"], amounts, contextSlot: null };
}

// ---------------------------------------------------------------------------------------------
// S7 Market inputs (§3.8.1 MB1–MB8, D9, §3.9.2)
// ---------------------------------------------------------------------------------------------

/** MB1: where one market value comes from. */
export type CpmmHandoffMarketSource =
  | { readonly kind: "PROVIDER_READ"; readonly readId: string }
  | { readonly kind: "ACCOUNT_READ"; readonly readId: string }
  /** D2 (c): synthetic evidence only. */
  | { readonly kind: "SYNTHETIC" };

/** One supplied market value with its MB7 unit, window and label. */
export interface CpmmHandoffMarketValue {
  readonly value: unknown;
  readonly unit: string;
  readonly window: string;
  /** `OBSERVED` or `DERIVED` for a read; `SYNTHETIC` for a synthetic value. */
  readonly label: string;
  readonly source: CpmmHandoffMarketSource;
  /** A `DERIVED` value's named inputs. */
  readonly derivedFrom?: readonly string[];
}

/** A read's entry in the capture ledger (MB3, MB5). `completedAtMs` is `null` while pending. */
export interface CpmmHandoffReadLedger {
  readonly dispatchedAtMs: number;
  readonly completedAtMs: number | null;
  readonly httpStatus: number | null;
  readonly bodyComplete: boolean;
}

interface CpmmHandoffReadEvidence {
  readonly readId: string;
  readonly request: unknown;
  readonly ledger: CpmmHandoffReadLedger | null;
  /** The complete retained body, as text. */
  readonly body: string | null;
  /** The body's sealed SHA-256. */
  readonly sealedBodySha256: string | null;
}

/** A DexScreener token-pairs read, parsed by the CPMM parser against `P`, `M` and a pool state. */
export interface CpmmHandoffProviderRead extends CpmmHandoffReadEvidence {
  readonly poolState: unknown;
}

/** An on-chain account read (F5: its values cannot be recomputed in the first pass). */
export interface CpmmHandoffAccountRead extends CpmmHandoffReadEvidence {
  readonly accounts: readonly {
    readonly role: string;
    readonly address: string;
    readonly contextSlot: number;
  }[];
}

export interface CpmmHandoffMarketEvidence {
  readonly values: Readonly<Partial<Record<CpmmHandoffMarketField, CpmmHandoffMarketValue>>>;
  readonly providerReads: readonly CpmmHandoffProviderRead[];
  readonly accountReads: readonly CpmmHandoffAccountRead[];
}

/** MB3: the evidence-age limit from a read's dispatch to `D`. */
export const CPMM_HANDOFF_MAX_MARKET_READ_AGE_MS = 15_000;

/** MB2: the parser's identity reasons. */
const PARSER_IDENTITY_REASONS: ReadonlySet<string> = new Set([
  "POOL_NOT_FOUND",
  "AMBIGUOUS_POOL",
  "CHAIN_NOT_SOLANA",
  "DEX_NOT_RAYDIUM",
  "DEX_LABEL_NOT_CPMM",
  "UNSUPPORTED_RAYDIUM_POOL_TYPE",
  "UNSUPPORTED_ORIENTATION",
  "BASE_MINT_MISMATCH",
  "QUOTE_NOT_WSOL",
  "POOL_STATE_BINDING_MISMATCH",
]);
/**
 * A parser refusal for an unavailable field, by the field it reports. The parser stops at its
 * first such field; `txns.m5` is reported as `buys5m`, the first of its two counts. The prices
 * have no `MISSING_<FIELD>` code (they are not gate inputs), so their refusals are MB6.
 */
const PARSER_UNAVAILABLE_FIELD: Readonly<Record<string, CpmmHandoffMarketField>> = {
  SYMBOL_UNAVAILABLE: "symbol",
  LIQUIDITY_UNAVAILABLE: "liquidityUsd",
  MARKET_CAP_UNAVAILABLE: "marketCapUsd",
  CREATION_TIME_UNAVAILABLE: "assetAgeSeconds",
  M5_TXNS_UNAVAILABLE: "buys5m",
  M5_VOLUME_UNAVAILABLE: "volume5mUsd",
};
/** MB6, MB7: the derived values and their named inputs. */
const DERIVED_INPUTS: Readonly<Partial<Record<CpmmHandoffMarketField, readonly string[]>>> = {
  lmcRatio: ["liquidityUsd", "marketCapUsd"],
  assetAgeSeconds: ["pairCreatedAtMs", "decisionTimeMs"],
  buyToSellRatio: ["buys5m", "sells5m"],
};

const isNonNegative = (v: unknown): v is number => isFiniteNumber(v) && v >= 0;
/** MB8: presence and range, per field. */
function marketValueInRange(field: CpmmHandoffMarketField, v: unknown): boolean {
  switch (field) {
    case "buys5m":
    case "sells5m":
    case "assetAgeSeconds":
      return isCount(v);
    case "marketCapUsd":
      return isFiniteNumber(v) && v > 0;
    case "momentum5mBps":
    case "priceChange1hPct":
      return isFiniteNumber(v);
    case "symbol":
      return isText(v);
    case "spotPriceSol":
    case "spotPriceUsd":
      return isFiniteNumber(v) && v > 0;
    default:
      return isNonNegative(v);
  }
}

export {
  cpmmHandoffEstablishedBranch,
  type CpmmHandoffEstablishedBranchInputs,
} from "./cpmm-paper-evidence-handoff-gates.js";
/** The strategy's default `minEstablishedHolders` (thresholds stay in Z; the default is read). */
export const CPMM_HANDOFF_MIN_ESTABLISHED_HOLDERS = 250;

/** §3.9.2: the RugCheck report fields (report-only; they never fill or convert an input). */
export type CpmmHandoffReportFields =
  | { readonly status: "NOT_CHECKED" }
  | {
      readonly status: "CHECKED";
      readonly reportSupplied: boolean;
      /** `report.mint` equals `M` exactly; otherwise neither field is derived. */
      readonly mintMatches: boolean;
      readonly reportedSymbol: {
        readonly value: string;
        readonly label: "PROVIDER_REPORTED";
      } | null;
      readonly indicativeSolUsd: {
        readonly value: number;
        readonly labels: readonly ["PROVIDER_REPORTED", "AS_OF_UNKNOWN", "INDICATIVE"];
      } | null;
    };

/** §3.9.2: WSOL's mint (the CPMM parser's constant). */
const WSOL = WSOL_MINT_ADDRESS;

function reportFieldsOf(report: unknown, target: HandoffView["target"]): CpmmHandoffReportFields {
  const supplied = report !== null && report !== undefined;
  const mintMatches = supplied && target !== null && own(report, "mint") === target.candidateMint;
  if (!mintMatches || target === null) {
    return {
      status: "CHECKED",
      reportSupplied: supplied,
      mintMatches: false,
      reportedSymbol: null,
      indicativeSolUsd: null,
    };
  }
  const symbol = get(report, "tokenMeta", "symbol");
  const markets = own(report, "markets");
  const entries = Array.isArray(markets)
    ? markets.filter(
        (m) => own(m, "pubkey") === target.poolAddress && own(m, "marketType") === "raydium_cpmm",
      )
    : [];
  let indicative: number | null = null;
  if (entries.length === 1) {
    const lp = own(entries[0], "lp");
    const base = own(lp, "baseMint");
    const quote = own(lp, "quoteMint");
    const price =
      base === WSOL && quote === target.candidateMint
        ? own(lp, "basePrice")
        : quote === WSOL && base === target.candidateMint
          ? own(lp, "quotePrice")
          : undefined;
    if (isFiniteNumber(price) && price > 0) indicative = price;
  }
  return {
    status: "CHECKED",
    reportSupplied: true,
    mintMatches: true,
    reportedSymbol: isText(symbol) ? { value: symbol, label: "PROVIDER_REPORTED" } : null,
    indicativeSolUsd:
      indicative === null
        ? null
        : {
            value: indicative,
            labels: ["PROVIDER_REPORTED", "AS_OF_UNKNOWN", "INDICATIVE"] as const,
          },
  };
}

/** A market value S7 admitted: supplied, labelled, in range and recomputed from its source. */
export interface CpmmHandoffAdmittedMarketValue {
  readonly value: number | string;
  readonly unit: string;
  readonly window: string;
  readonly label: string;
  readonly source: "PROVIDER_READ" | "ACCOUNT_READ" | "SYNTHETIC";
  readonly readId?: string;
  readonly derivedFrom?: readonly string[];
}

/** What the report records about one read. */
export interface CpmmHandoffMarketRead {
  readonly readId: string;
  readonly kind: "PROVIDER_READ" | "ACCOUNT_READ";
  readonly dispatchedAtMs: number | null;
  readonly completedAtMs: number | null;
  /** MB4: a provider read's window end is not known. */
  readonly windowEnd: "PROVIDER_WINDOW_END_UNKNOWN" | null;
  readonly contextSlots: readonly number[] | null;
  /** The parser's result for a provider read: `OK`, its refusal reason, or `NOT_PARSED`. */
  readonly parse: string | null;
}

interface MarketPath {
  readonly codes: readonly string[];
  readonly values: Readonly<
    Partial<Record<CpmmHandoffMarketField, CpmmHandoffAdmittedMarketValue>>
  >;
  readonly reads: readonly CpmmHandoffMarketRead[];
  /** D9: whether the one-hour change was excused because the established branch does not apply. */
  readonly priceChange1hNotRequired: boolean;
  /** Each supplied value kept out, with the first code that kept it out. */
  readonly refused: ReadonlyMap<CpmmHandoffMarketField, string>;
}

interface SuppliedValue {
  readonly value: unknown;
  readonly unit: unknown;
  readonly window: unknown;
  readonly label: unknown;
  readonly kind: CpmmHandoffAdmittedMarketValue["source"] | null;
  readonly readId: string | null;
  readonly derivedFrom: string[] | null;
}

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** §3.8.1 S7: MB1–MB7 in order, then `MISSING_<FIELD>` in §3.5 order. */
const s7Index = (code: string): number => CPMM_HANDOFF_STAGES[6]!.codes.indexOf(code);

function marketPathOf(input: CpmmPaperEvidenceHandoffInput, view: HandoffView): MarketPath {
  const codes = new Set<string>();
  const target = view.target;
  const D = view.decisionTimeMs;
  // MB1: no market source is admitted for a real bundle while D2 is undecided.
  const sealed = input.evidenceOrigin !== "SYNTHETIC";
  if (sealed) codes.add("MARKET_SOURCE_UNDECIDED");
  const market: unknown = sealed ? null : input.market;
  const values = own(market, "values");
  /** Each supplied value kept out, with the first code that kept it out. */
  const failed = new Map<CpmmHandoffMarketField, string>();
  const fail = (f: CpmmHandoffMarketField, code: string): void => {
    if (!failed.has(f)) failed.set(f, code);
  };
  const fromRefusedRead = new Set<CpmmHandoffMarketField>();
  const supplied = new Map<CpmmHandoffMarketField, SuppliedValue>();

  for (const spec of CPMM_HANDOFF_MARKET_FIELDS) {
    const v = own(values, spec.field);
    if (v === undefined || v === null) continue;
    const source = own(v, "source");
    const kind = own(source, "kind");
    const readId = own(source, "readId");
    const s: SuppliedValue = {
      value: own(v, "value"),
      unit: own(v, "unit"),
      window: own(v, "window"),
      label: own(v, "label"),
      kind:
        kind === "SYNTHETIC" && readId === undefined
          ? "SYNTHETIC"
          : (kind === "PROVIDER_READ" || kind === "ACCOUNT_READ") && isText(readId)
            ? kind
            : null,
      readId: isText(readId) ? readId : null,
      derivedFrom: strings(own(v, "derivedFrom")),
    };
    supplied.set(spec.field, s);
    // MB1: exactly one provider read, one account read, or a synthetic value.
    if (s.kind === null) {
      codes.add("MARKET_SOURCE_UNDECIDED");
      fail(spec.field, "MARKET_SOURCE_UNDECIDED");
    }
    // MB7: unit, window and label; a derived value names its inputs.
    const derived = s.kind !== "SYNTHETIC" && DERIVED_INPUTS[spec.field] !== undefined;
    const expectedLabel = s.kind === "SYNTHETIC" ? "SYNTHETIC" : derived ? "DERIVED" : "OBSERVED";
    if (
      s.unit !== spec.unit ||
      s.window !== spec.window ||
      s.label !== expectedLabel ||
      (derived &&
        (s.derivedFrom === null ||
          JSON.stringify(s.derivedFrom) !== JSON.stringify(DERIVED_INPUTS[spec.field])))
    ) {
      codes.add("MARKET_UNIT_UNLABELLED");
      fail(spec.field, "MARKET_UNIT_UNLABELLED");
    }
  }
  const sourcedBy = (kind: "PROVIDER_READ" | "ACCOUNT_READ") => {
    const byRead = new Map<string, CpmmHandoffMarketField[]>();
    for (const [field, s] of supplied) {
      if (s.kind === kind && s.readId !== null) {
        byRead.set(s.readId, [...(byRead.get(s.readId) ?? []), field]);
      }
    }
    return byRead;
  };
  const providerSourced = sourcedBy("PROVIDER_READ");
  const accountSourced = sourcedBy("ACCOUNT_READ");
  // MB1: provider and account reads combined in one handoff (D2, D3 undecided).
  if (providerSourced.size > 0 && accountSourced.size > 0) {
    codes.add("MARKET_SOURCE_UNDECIDED");
    for (const fields of [...providerSourced.values(), ...accountSourced.values()]) {
      for (const f of fields) fail(f, "MARKET_SOURCE_UNDECIDED");
    }
  }

  const reads: CpmmHandoffMarketRead[] = [];
  /** MB3 and MB5 for one read; true when its evidence is complete enough to recompute from. */
  const readEvidence = (read: unknown, fields: readonly CpmmHandoffMarketField[]): boolean => {
    const own_: string[] = [];
    const note = (code: string) => {
      codes.add(code);
      own_.push(code);
    };
    const ledger = own(read, "ledger");
    const dispatched = own(ledger, "dispatchedAtMs");
    const completed = own(ledger, "completedAtMs");
    const request = own(read, "request");
    const body = own(read, "body");
    const sealedSha = own(read, "sealedBodySha256");
    const httpStatus = own(ledger, "httpStatus");
    // MB5: a successful response (HTTP 2xx) whose completion is not before its dispatch.
    const complete =
      request !== undefined &&
      request !== null &&
      isSafeInt(dispatched) &&
      isSafeInt(completed) &&
      completed >= dispatched &&
      isSafeInt(httpStatus) &&
      httpStatus >= 200 &&
      httpStatus <= 299 &&
      own(ledger, "bodyComplete") === true &&
      typeof body === "string" &&
      typeof sealedSha === "string" &&
      SHA256.test(sealedSha);
    let timely = D !== null && isSafeInt(dispatched);
    if (D !== null && isSafeInt(dispatched)) {
      if (dispatched > D) {
        note("MARKET_FUTURE_DATED");
        timely = false;
      }
      if (D - dispatched > CPMM_HANDOFF_MAX_MARKET_READ_AGE_MS) {
        note("MARKET_STALE_AT_D");
        timely = false;
      }
    }
    if (D === null || !isSafeInt(completed) || completed > D) {
      note("MARKET_COMPLETED_AFTER_D");
      timely = false;
    }
    if (!complete) note("MARKET_EVIDENCE_MISSING");
    if (!complete || !timely) {
      const first = [...own_].sort((a, b) => s7Index(a) - s7Index(b))[0]!;
      for (const f of fields) fail(f, first);
    }
    if (complete && sha256Hex(body) !== sealedSha) {
      codes.add("MARKET_NOT_RECOMPUTED");
      for (const f of fields) fail(f, "MARKET_NOT_RECOMPUTED");
      return false;
    }
    return complete;
  };
  const one = (list: unknown, readId: string): unknown => {
    const matches = listOf(list).filter((r) => own(r, "readId") === readId);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const readTimes = (read: unknown) => {
    const t = (k: string) => {
      const x = get(read, "ledger", k);
      return isSafeInt(x) ? x : null;
    };
    return { dispatchedAtMs: t("dispatchedAtMs"), completedAtMs: t("completedAtMs") };
  };

  // Provider reads: parsed against P and M, and every value recomputed from the parse.
  for (const [readId, fields] of [...providerSourced].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const read = one(own(market, "providerReads"), readId);
    if (read === undefined) {
      codes.add("MARKET_EVIDENCE_MISSING");
      for (const f of fields) fail(f, "MARKET_EVIDENCE_MISSING");
      continue;
    }
    const usable = readEvidence(read, fields);
    let parse = "NOT_PARSED";
    if (usable && target !== null && D !== null) {
      let json: unknown;
      let parsedJson = true;
      try {
        json = JSON.parse(own(read, "body") as string);
      } catch {
        parsedJson = false;
      }
      const parsed = parsedJson
        ? parseDexScreenerCpmmTokenPairs({
            json,
            target,
            poolState: own(read, "poolState") as never,
            receivedAtMs: readTimes(read).completedAtMs,
          })
        : ({ ok: false, reason: "MALFORMED_RESPONSE" } as const);
      if (!parsed.ok) {
        parse = parsed.reason;
        // A refused read is reported once; the values it sourced are not listed again.
        const unavailable = PARSER_UNAVAILABLE_FIELD[parsed.reason];
        const code = PARSER_IDENTITY_REASONS.has(parsed.reason)
          ? "MARKET_IDENTITY_MISMATCH"
          : unavailable !== undefined
            ? CPMM_HANDOFF_MARKET_FIELDS.find((f) => f.field === unavailable)!.code!
            : "MARKET_NOT_RECOMPUTED";
        codes.add(code);
        for (const f of fields) {
          fromRefusedRead.add(f);
          fail(f, code);
        }
      } else {
        parse = "OK";
        const { pool, spot, provenance } = parsed;
        const recomputed: Partial<Record<CpmmHandoffMarketField, unknown>> = {
          liquidityUsd: pool.liquidityUsd,
          marketCapUsd: pool.marketCapUsd,
          lmcRatio: pool.marketCapUsd > 0 ? pool.liquidityUsd / pool.marketCapUsd : undefined,
          assetAgeSeconds: Math.floor((D - provenance.creation.pairCreatedAtMs) / 1000),
          volume5mUsd: pool.volume5mUsd,
          buys5m: pool.buys5m,
          sells5m: pool.sells5m,
          buyToSellRatio: pool.sells5m > 0 ? pool.buys5m / pool.sells5m : pool.buys5m,
          symbol: pool.symbol,
          momentum5mBps: spot.momentum5mBps,
          priceChange1hPct: spot.priceChange1hPct,
          spotPriceSol: pool.spotPriceSol,
          spotPriceUsd: pool.spotPriceUsd,
        };
        for (const f of fields) {
          const expected = recomputed[f];
          if (expected === undefined || supplied.get(f)!.value !== expected) {
            codes.add("MARKET_NOT_RECOMPUTED");
            fail(f, "MARKET_NOT_RECOMPUTED");
          }
        }
      }
    }
    reads.push({
      readId,
      kind: "PROVIDER_READ",
      ...readTimes(read),
      windowEnd: "PROVIDER_WINDOW_END_UNKNOWN",
      contextSlots: null,
      parse,
    });
  }

  // Account reads: identity and slots checked; their values cannot be recomputed (F5).
  const cutoffSlot = get(view.projection, "result", "enumeration", "cutoff", "slot");
  const allSlots = new Set<number>();
  for (const [readId, fields] of [...accountSourced].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const read = one(own(market, "accountReads"), readId);
    // F5: an account read's values cannot be recomputed in the first pass.
    for (const f of fields) fail(f, "MARKET_NOT_RECOMPUTED");
    if (read === undefined) {
      codes.add("MARKET_EVIDENCE_MISSING");
      continue;
    }
    readEvidence(read, fields);
    const accounts = listOf(own(read, "accounts"));
    const slots = new Set<number>();
    let slotsValid = accounts.length > 0;
    for (const a of accounts) {
      const role = own(a, "role");
      const address = own(a, "address");
      const slot = own(a, "contextSlot");
      if (
        target === null ||
        (role === "POOL" && address !== target.poolAddress) ||
        (role === "MINT" && address !== target.candidateMint)
      ) {
        codes.add("MARKET_IDENTITY_MISMATCH");
      }
      if (isSafeInt(slot)) slots.add(slot);
      else slotsValid = false;
    }
    if (!slotsValid) codes.add("MARKET_EVIDENCE_MISSING");
    if (
      slots.size > 1 ||
      !isSafeInt(cutoffSlot) ||
      [...slots].some((s) => s < (cutoffSlot as number))
    ) {
      codes.add("MARKET_SLOT_MISMATCH");
    }
    for (const s of slots) allSlots.add(s);
    codes.add("MARKET_NOT_RECOMPUTED");
    reads.push({
      readId,
      kind: "ACCOUNT_READ",
      ...readTimes(read),
      windowEnd: null,
      contextSlots: [...slots].sort((a, b) => a - b),
      parse: null,
    });
  }
  if (allSlots.size > 1) codes.add("MARKET_SLOT_MISMATCH");

  // MB8 and the admitted values.
  const admitted: Partial<Record<CpmmHandoffMarketField, CpmmHandoffAdmittedMarketValue>> = {};
  const usable = (f: CpmmHandoffMarketField): boolean => {
    const s = supplied.get(f);
    return (
      s !== undefined && !failed.has(f) && !fromRefusedRead.has(f) && marketValueInRange(f, s.value)
    );
  };
  for (const spec of CPMM_HANDOFF_MARKET_FIELDS) {
    if (!usable(spec.field)) continue;
    const s = supplied.get(spec.field)!;
    admitted[spec.field] = {
      value: s.value as number | string,
      unit: spec.unit,
      window: spec.window,
      label: s.label as string,
      source: s.kind!,
      ...(s.readId === null ? {} : { readId: s.readId }),
      ...(s.label === "DERIVED" ? { derivedFrom: s.derivedFrom! } : {}),
    };
  }
  // D9: the one-hour change is required unless the established branch is shown not to apply.
  const n = (f: CpmmHandoffMarketField) => admitted[f]?.value as number;
  const holders = own(view.gate11, "holdersCount");
  const branchInputsPassed =
    (["liquidityUsd", "assetAgeSeconds", "marketCapUsd", "volume5mUsd", "buyToSellRatio"] as const)
      .map((f) => admitted[f] !== undefined)
      .every(Boolean) && isCount(holders);
  const priceChange1hNotRequired =
    branchInputsPassed &&
    !cpmmHandoffEstablishedBranch({
      liquidityUsd: n("liquidityUsd"),
      assetAgeSeconds: n("assetAgeSeconds"),
      marketCapUsd: n("marketCapUsd"),
      volume5mUsd: n("volume5mUsd"),
      buyToSellRatio: n("buyToSellRatio"),
      holdersCount: holders as number,
      minEstablishedHolders: CPMM_HANDOFF_MIN_ESTABLISHED_HOLDERS,
    });
  for (const spec of CPMM_HANDOFF_MARKET_FIELDS) {
    if (spec.code === null || fromRefusedRead.has(spec.field)) continue;
    const s = supplied.get(spec.field);
    if (s !== undefined && marketValueInRange(spec.field, s.value)) continue;
    if (spec.field === "priceChange1hPct" && priceChange1hNotRequired) continue;
    codes.add(spec.code);
  }
  return { codes: [...codes], values: admitted, reads, priceChange1hNotRequired, refused: failed };
}

// ---------------------------------------------------------------------------------------------
// The record, the strategy inputs and the report (§2, §3, §3.8)
// ---------------------------------------------------------------------------------------------

/** §3.1–§3.5: the strategy inputs, present only on `ACCEPTED`; nothing here admits them (H6). */
export interface CpmmHandoffStrategyInputs {
  readonly candidateFlowResult: {
    readonly poolAddress: string;
    readonly tokenMint: string;
    readonly recentBuys60s: number;
    readonly recentSells60s: number;
    readonly flowCoverage: "SUFFICIENT";
    readonly isCoverageSufficient: true;
    readonly evaluationTimestampMs: number;
    readonly windowStartMs: number;
    readonly windowEndMs: number;
    readonly connectionEpoch: number;
    /** D1: `false`, and no paper-qualification context. */
    readonly isPaperQualified: false;
  };
  readonly rugMetrics: {
    readonly rugScore: number;
    readonly hasDangerRisk: boolean;
    readonly top10HolderPct: number;
    readonly holdersCount: number;
    readonly bundlerPct: number;
  };
  readonly requireVerifiedHolders: true;
  readonly lpBurnPct: {
    readonly value: number;
    readonly text: string;
    readonly metricProvenance: "SEALED_LP_BATCH_AT_D";
  };
  /** The admitted market values, each with its unit, window, label and source. */
  readonly market: Readonly<
    Partial<Record<CpmmHandoffMarketField, CpmmHandoffAdmittedMarketValue>>
  >;
}

/** §2: the handoff record, present only on `ACCEPTED`. */
export interface CpmmPaperEvidenceHandoffRecord {
  readonly kind: typeof CPMM_PAPER_EVIDENCE_HANDOFF_RECORD_KIND;
  readonly version: 1;
  readonly binding: {
    readonly runId: string | null;
    readonly resultManifestSha256: string;
    readonly securityManifestSha256: string;
    readonly target: { readonly poolAddress: string; readonly candidateMint: string };
  };
  readonly time: {
    readonly decisionTimeMs: number;
    readonly window: { readonly startMs: number; readonly endMs: number };
    readonly cutoff: { readonly slot: number; readonly retrievedAtMs: number };
    readonly cutoffAgeMs: number;
    readonly epoch: number;
  };
  readonly flow: {
    readonly buys: number;
    readonly sells: number;
    readonly flowRatio: number;
    readonly unit: string;
    readonly outcome: string;
    readonly paperOnlyFlowEligible: boolean;
    readonly paperFlowEligibleAsOfDecision: boolean;
    readonly qualificationReason: string;
    readonly providerAssumptions: readonly string[];
    readonly uncertainties: readonly string[];
  };
  readonly security: {
    readonly lp: CpmmHandoffLpAmounts & {
      readonly policy: "100 * burned >= 90 * issued";
      readonly contextSlot: number;
    };
    readonly authorities: {
      readonly mintAuthorityDisabled: true;
      readonly freezeAuthorityDisabled: true;
      readonly splTokenProgram: true;
    };
    readonly rugScore: number;
    readonly hasDangerRisk: boolean;
    readonly top10HolderPct: number;
    readonly holdersCount: number;
    readonly bundlerPct: number;
    readonly bundlerProvenance: "PROVIDER_REPORTED_UNVERIFIED";
    readonly bundlerMetric: "INITIAL_LAUNCH_ALLOCATION_PROXY";
    readonly requireVerifiedHolders: true;
  };
  readonly status: {
    readonly qualification: { readonly status: "QUALIFIED"; readonly reasons: readonly string[] };
    readonly provenance: typeof Q_PROVENANCE_LABELS;
    readonly flags: typeof CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS;
  };
  readonly limitations: readonly string[];
}

export interface CpmmPaperEvidenceHandoffReport {
  readonly kind: typeof CPMM_PAPER_EVIDENCE_HANDOFF_REPORT_KIND;
  readonly version: 1;
  readonly binding: {
    /** True only when S1 passed. */
    readonly verified: boolean;
    readonly evidenceOrigin: CpmmHandoffEvidenceOrigin;
    readonly runId: string | null;
    readonly resultManifestSha256: string | null;
    readonly securityManifestSha256: string | null;
    readonly target: { readonly poolAddress: string; readonly candidateMint: string } | null;
    readonly decisionTimeMs: number | null;
    readonly manifest: { readonly read: CpmmHandoffManifestRead; readonly version: number | null };
    /** What the result verifier reported, copied: the facts S1 was decided on. */
    readonly verifier: {
      readonly status: string | null;
      readonly codes: readonly string[];
      readonly securityCheck: string | null;
      readonly securityFindings: readonly string[];
    };
  };
  readonly outcome: CpmmHandoffOutcome;
  /** §2: only when `ACCEPTED`; absent, never null-filled, when refused (H4). */
  readonly record?: CpmmPaperEvidenceHandoffRecord;
  /** §3: only when `ACCEPTED`; absent when refused (H4). */
  readonly strategyInputs?: CpmmHandoffStrategyInputs;
  /** Non-null only when S6 ran; `amounts` only when it passed. */
  readonly lp: {
    readonly status: CpmmHandoffStageStatus;
    readonly securityManifestSha256: string | null;
    readonly amounts: CpmmHandoffLpAmounts | null;
  } | null;
  /** Non-null only when S7 ran: the admitted values and what each read showed. */
  readonly market: {
    readonly status: CpmmHandoffStageStatus;
    readonly values: Readonly<
      Partial<Record<CpmmHandoffMarketField, CpmmHandoffAdmittedMarketValue>>
    >;
    readonly reads: readonly CpmmHandoffMarketRead[];
    readonly priceChange1hNotRequired: boolean;
  } | null;
  /** §3.9.2: report-only; `NOT_CHECKED` when S7 did not run. */
  readonly reportFields: CpmmHandoffReportFields;
  /** §3.8 D15: one entry per buy gate, report-only (H6). */
  readonly diagnostics: CpmmHandoffDiagnostics;
  /** §3.7 A1 and A2, verbatim, beside the diagnostics' comparison with V4's retrievals (D13). */
  readonly assumptions: typeof CPMM_HANDOFF_ASSUMPTIONS;
  readonly flags: typeof CPMM_HANDOFF_FLAGS;
  readonly limitations: readonly string[];
}

/** A view's fields once their stage passed: every one present. */
type Present<T> = { readonly [K in keyof T]-?: Exclude<T[K], undefined> };

function acceptedParts(
  view: HandoffView,
  lp: LpPath,
  market: MarketPath,
  resultSha: string,
  securitySha: string,
): { record: CpmmPaperEvidenceHandoffRecord; strategyInputs: CpmmHandoffStrategyInputs } {
  // Every value below passed its stage; the reads repeat the checks' own-property reads.
  const f = flowFieldsOf(view) as Present<FlowFields>;
  const s = securityFieldsOf(view) as Present<SecurityFields>;
  const target = view.target!;
  const D = view.decisionTimeMs!;
  const cutoff = get(view.projection, "result", "enumeration", "cutoff");
  const cutoffSlot = own(cutoff, "slot") as number;
  const retrievedAtMs = own(cutoff, "retrievedAtMs") as number;
  const amounts = lp.amounts!;
  const record: CpmmPaperEvidenceHandoffRecord = {
    kind: CPMM_PAPER_EVIDENCE_HANDOFF_RECORD_KIND,
    version: 1,
    binding: {
      runId: view.manifest.runId,
      resultManifestSha256: resultSha,
      securityManifestSha256: securitySha,
      target: { ...target },
    },
    time: {
      decisionTimeMs: D,
      window: { startMs: f["window.startMs"], endMs: f["window.endMs"] },
      cutoff: { slot: cutoffSlot, retrievedAtMs },
      cutoffAgeMs: D - retrievedAtMs,
      epoch: f.epoch,
    },
    flow: {
      buys: f.buys,
      sells: f.sells,
      flowRatio: f.flowRatio,
      unit: f.unit,
      outcome: f.outcome,
      paperOnlyFlowEligible: f.paperOnlyFlowEligible,
      paperFlowEligibleAsOfDecision: f.paperFlowEligibleAsOfDecision,
      qualificationReason: f.qualificationReason,
      providerAssumptions: [...f.providerAssumptions],
      uncertainties: [...f.uncertainties],
    },
    security: {
      lp: { ...amounts, policy: "100 * burned >= 90 * issued", contextSlot: lp.contextSlot! },
      authorities: {
        mintAuthorityDisabled: true,
        freezeAuthorityDisabled: true,
        splTokenProgram: true,
      },
      rugScore: s.rugScore,
      hasDangerRisk: s.hasDangerRisk,
      top10HolderPct: s.top10HolderPct,
      holdersCount: s.holdersCount,
      bundlerPct: s.bundlerPct,
      bundlerProvenance: "PROVIDER_REPORTED_UNVERIFIED",
      bundlerMetric: "INITIAL_LAUNCH_ALLOCATION_PROXY",
      requireVerifiedHolders: true,
    },
    status: {
      qualification: { status: "QUALIFIED", reasons: [] },
      provenance: { ...Q_PROVENANCE_LABELS },
      flags: { ...CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS },
    },
    limitations: [...CPMM_HANDOFF_LIMITATIONS],
  };
  const strategyInputs: CpmmHandoffStrategyInputs = {
    candidateFlowResult: {
      poolAddress: target.poolAddress,
      tokenMint: target.candidateMint,
      recentBuys60s: f.buys,
      recentSells60s: f.sells,
      flowCoverage: "SUFFICIENT",
      isCoverageSufficient: true,
      evaluationTimestampMs: D,
      windowStartMs: f["window.startMs"],
      windowEndMs: f["window.endMs"],
      connectionEpoch: f.epoch,
      isPaperQualified: false,
    },
    rugMetrics: {
      rugScore: s.rugScore,
      hasDangerRisk: s.hasDangerRisk,
      top10HolderPct: s.top10HolderPct,
      holdersCount: s.holdersCount,
      bundlerPct: s.bundlerPct,
    },
    requireVerifiedHolders: true,
    lpBurnPct: {
      value: amounts.lpBurnPct,
      text: amounts.lpBurnPctText,
      metricProvenance: "SEALED_LP_BATCH_AT_D",
    },
    market: { ...market.values },
  };
  return { record, strategyInputs };
}

/**
 * §3.8: checks one bundle's verified outputs in the fixed stage order and writes its report.
 * Pure and deterministic: the same input gives a byte-identical canonical text (HQ17).
 */
export function buildCpmmPaperEvidenceHandoffReport(
  input: CpmmPaperEvidenceHandoffInput,
): CpmmPaperEvidenceHandoffReport {
  const view = viewOf(input);
  let lp: LpPath | undefined;
  let market: MarketPath | undefined;
  const lpPath = (): LpPath => (lp ??= lpPathOf(input, view));
  const marketPath = (): MarketPath => (market ??= marketPathOf(input, view));
  const outcome = runCpmmHandoffStages({
    S1: () => checkEvidence(input, view),
    S2: () => checkQualification(view),
    S3: () => checkIdentityAndTime(input, view),
    S4: () => checkFlow(view),
    S5: () => checkSecurityValues(view),
    S6: () => lpPath().codes,
    S7: () => marketPath().codes,
  });
  const resultSha = own(input.verification, "manifestSha256");
  const securitySha = get(view.projection, "security", "readManifestSha256");
  const status = view.status;
  const check = own(view.security, "status");
  const boundSha = own(input.lpBinding, "manifestSha256");
  const accepted =
    outcome.handoff === "ACCEPTED" && lp !== undefined && market !== undefined
      ? acceptedParts(view, lp, market, resultSha as string, securitySha as string)
      : null;
  return deepFreeze({
    kind: CPMM_PAPER_EVIDENCE_HANDOFF_REPORT_KIND,
    version: 1 as const,
    binding: {
      verified: cpmmHandoffStagePassed(outcome, "S1"),
      evidenceOrigin: input.evidenceOrigin,
      runId: view.manifest.runId,
      resultManifestSha256: typeof resultSha === "string" ? resultSha : null,
      securityManifestSha256: typeof securitySha === "string" ? securitySha : null,
      target: view.target,
      decisionTimeMs: view.decisionTimeMs,
      manifest: { read: view.manifest.read, version: view.manifest.version },
      verifier: {
        status: typeof status === "string" ? status : null,
        codes: [...view.codes],
        securityCheck: typeof check === "string" ? check : null,
        securityFindings: strings(own(view.security, "findings")) ?? [],
      },
    },
    outcome,
    ...(accepted === null ? {} : accepted),
    lp:
      lp === undefined
        ? null
        : {
            status: outcome.stages[5]!.status,
            securityManifestSha256: isText(boundSha) ? boundSha : null,
            amounts: lp.amounts,
          },
    market:
      market === undefined
        ? null
        : {
            status: outcome.stages[6]!.status,
            values: market.values,
            reads: market.reads,
            priceChange1hNotRequired: market.priceChange1hNotRequired,
          },
    reportFields:
      market === undefined
        ? ({ status: "NOT_CHECKED" } as const)
        : reportFieldsOf(input.rugCheckReport, view.target),
    diagnostics: cpmmHandoffGateDiagnostics(gateInputsOf(input, view, outcome, market)),
    assumptions: CPMM_HANDOFF_ASSUMPTIONS,
    flags: { ...CPMM_HANDOFF_FLAGS },
    limitations: [...CPMM_HANDOFF_LIMITATIONS],
  });
}

// ---------------------------------------------------------------------------------------------
// The diagnostics' inputs (§3.8 D15): each value's own status, from the stage that checks it
// ---------------------------------------------------------------------------------------------

const passed = (value: number | string | boolean): CpmmHandoffGateInput => ({ ok: true, value });
const notPassed = (reason: string): CpmmHandoffGateInput => ({ ok: false, reason });

/** S4: the 60 s counts and the coverage the strategy reads (`CandidateFlowResult`). */
function flowInputsOf(view: HandoffView, codes: readonly string[]) {
  const f = flowFieldsOf(view);
  const firstOf = (list: readonly string[]) => list.find((c) => codes.includes(c));
  const count = (field: "buys" | "sells"): CpmmHandoffGateInput => {
    const v = f[field];
    if (v === undefined) return notPassed(`INPUT_MISSING:${field}`);
    const refused = firstOf(["CONTRADICTED_EMPTY_WINDOW", "FLOW_RATIO_MISMATCH"]);
    return refused === undefined ? passed(v) : notPassed(`INPUT_REFUSED:${refused}`);
  };
  const coverageFields = [
    "window.startMs",
    "window.endMs",
    "epoch",
    "outcome",
    "paperOnlyFlowEligible",
    "paperFlowEligibleAsOfDecision",
    "unit",
  ] as const;
  const missing = coverageFields.find((k) => f[k] === undefined);
  const refused = firstOf(["FLOW_WINDOW_MISMATCH", "CONTRADICTED_FLOW_OUTCOME"]);
  return {
    recentBuys60s: count("buys"),
    recentSells60s: count("sells"),
    flowCoverage:
      missing !== undefined
        ? notPassed(`INPUT_MISSING:${missing}`)
        : refused !== undefined
          ? notPassed(`INPUT_REFUSED:${refused}`)
          : passed("SUFFICIENT"),
  };
}

/** S5: the five gate 11 values. */
function securityInputsOf(view: HandoffView) {
  const s = securityFieldsOf(view);
  const outOfRange: Record<string, boolean> = {
    rugScore: s.rugScore !== undefined && s.rugScore < 0,
    holdersCount: s.holdersCount !== undefined && s.holdersCount < 0,
    top10HolderPct: s.top10HolderPct !== undefined && !inUnitInterval(s.top10HolderPct),
    bundlerPct: s.bundlerPct !== undefined && !inUnitInterval(s.bundlerPct),
  };
  const one = (
    k: "rugScore" | "hasDangerRisk" | "holdersCount" | "top10HolderPct" | "bundlerPct",
  ) => {
    const v = s[k];
    if (v === undefined) return notPassed(`INPUT_MISSING:${k}`);
    return outOfRange[k] === true ? notPassed("INPUT_REFUSED:UNIT_OUT_OF_RANGE") : passed(v);
  };
  return {
    rugScore: one("rugScore"),
    hasDangerRisk: one("hasDangerRisk"),
    holdersCount: one("holdersCount"),
    top10HolderPct: one("top10HolderPct"),
    bundlerPct: one("bundlerPct"),
  };
}

const MARKET_GATE_INPUTS = [
  "symbol",
  "assetAgeSeconds",
  "liquidityUsd",
  "marketCapUsd",
  "lmcRatio",
  "volume5mUsd",
  "buys5m",
  "sells5m",
  "buyToSellRatio",
  "momentum5mBps",
  "maxSingleDisposalUsd",
  "priceChange1hPct",
] as const satisfies readonly (CpmmHandoffGateInputName & CpmmHandoffMarketField)[];

function gateInputsOf(
  input: CpmmPaperEvidenceHandoffInput,
  view: HandoffView,
  outcome: CpmmHandoffOutcome,
  market: MarketPath | undefined,
): Record<CpmmHandoffGateInputName, CpmmHandoffGateInput> {
  const ran = (i: number) => outcome.stages[i]!.status !== "NOT_CHECKED";
  const allOf = <K extends string>(keys: readonly K[], reason: string) =>
    Object.fromEntries(keys.map((k) => [k, notPassed(reason)])) as Record<K, CpmmHandoffGateInput>;
  const flowKeys = ["recentBuys60s", "recentSells60s", "flowCoverage"] as const;
  const securityKeys = [
    "rugScore",
    "hasDangerRisk",
    "holdersCount",
    "top10HolderPct",
    "bundlerPct",
  ] as const;
  const flow = ran(3)
    ? flowInputsOf(view, outcome.stages[3]!.codes)
    : allOf(flowKeys, "STAGE_NOT_CHECKED:S4");
  const security = ran(4) ? securityInputsOf(view) : allOf(securityKeys, "STAGE_NOT_CHECKED:S5");
  const marketInputs = {} as Record<(typeof MARKET_GATE_INPUTS)[number], CpmmHandoffGateInput>;
  for (const field of MARKET_GATE_INPUTS) {
    const admitted = market?.values[field];
    const refused = market?.refused.get(field);
    marketInputs[field] =
      !ran(6) || market === undefined
        ? notPassed("STAGE_NOT_CHECKED:S7")
        : input.evidenceOrigin !== "SYNTHETIC"
          ? notPassed("INPUT_REFUSED:MARKET_SOURCE_UNDECIDED")
          : admitted !== undefined
            ? passed(admitted.value)
            : refused !== undefined
              ? notPassed(`INPUT_REFUSED:${refused}`)
              : notPassed(`INPUT_MISSING:${field}`);
  }
  return { ...marketInputs, ...flow, ...security };
}
