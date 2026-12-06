/**
 * Step 7 Stage 4a: CPMM PAPER security context (pure, offline, unwired; for review).
 *
 * Contract: `docs/research-planning/cpmm-lp-security-evidence-step7-contract.md` §6 (revision 2 plus
 * the implementation clarifications recorded there). For one CPMM pool and candidate mint at an
 * explicit decision time `D`, under `PAPER_SIMULATION` only:
 *
 * - LP: raw evidence only, evaluated here by `evaluateRaydiumCpmmLpEvidence` at this context's own
 *   target, `D` and slot floor, then held to that binding by `checkCpmmLpResultBinding`. A
 *   result-shaped value or AMM LP evidence is refused; no result object is ever accepted.
 * - Token-level parts (mint account, RugCheck, bundler): each carries dispatch and completion times.
 *   A part that fails the timing and causality rules (§6.2) is withheld and reported with its code.
 *   Parts that pass are copied and given to the accepted `evaluatePaperCandidateSecurityContext`
 *   (no `lp`); no validation is reimplemented. Its `lp` field is discarded.
 * - Aggregate scope is LP and mint authorities only. Without a requirement policy (V3)
 *   `securityRequirementsComplete` is literal `false` and both provider requirements `UNDECIDED`.
 *   With `CPMM_T3_REQUIREMENT_POLICY_V1` (V4, `cpmm-t3-provider-requirements-step7-contract.md`)
 *   both providers are required with their Gate 11 fields, completion is bound to the capture
 *   ledger (`completedAtCapture`), and the aggregate reports `requirementCodes`. Thresholds are
 *   never applied here.
 *
 * Ownership: the accepted context returns nested objects it does not freeze. Its result is copied
 * (`structuredClone`) and deep-frozen before use, so every value this module returns, and the
 * private state its later recheck reads, is owned and immutable. Original timestamps are kept.
 *
 * Boundaries: no requests, sockets, timers, file access or environment reads. Caller values are
 * read once and copied before the first `await`; caller objects are never frozen or mutated. No AMM
 * marker (`paperQuietStreamQualified`, `paperActiveWindowQualified`, `isPaperQualified`) is set or
 * read. Valid evidence never admits a candidate (`strategyGateAdmitted: false`).
 */

import {
  PAPER_SECURITY_CONTEXT_POLICY,
  evaluatePaperCandidateSecurityContext,
  findPaperSecurityEvidenceExpiredAt,
  type PaperAuthorityResult,
  type PaperBundlerResult,
  type PaperCandidateSecurityContextResult,
  type PaperCandidateSecurityEvidence,
  type PaperMintAccountEvidence,
  type PaperProviderResponseEvidence,
  type PaperRugCheckResult,
  type PaperSecurityEvidenceComponent,
} from "./PaperCandidateSecurityContext.js";
import {
  checkCpmmEvaluationInputs,
  checkCpmmLpResultBinding,
  evaluateRaydiumCpmmLpEvidence,
  findCpmmLpEvidenceExpiredAt,
  type CpmmEvaluationInputCode,
  type CpmmLpEvidenceResult,
  type CpmmLpEvidenceStatus,
  type CpmmLpRawEvidence,
  type CpmmLpTarget,
} from "./RaydiumCpmmLpEvidence.js";
import { SPL_TOKEN_PROGRAM_ID } from "../providers/solana-rpc/SolanaRpcMintAccountParser.js";

export const CPMM_PAPER_SECURITY_SCOPE = "LP_AND_MINT_AUTHORITIES_ONLY" as const;

export interface CpmmComponentTiming {
  /** Request initiation; must equal the accepted evidence's `retrievedAtMs`. */
  readonly dispatchedAtMs: number;
  /** Response completion; must be at or before `D`. */
  readonly completedAtMs: number;
  /**
   * T3 §7.2 (requirement policy only): `true` when the capture ledger read at `D` already showed
   * this request complete. Anything else is `COMPLETED_AFTER_DECISION`, whatever `completedAtMs`
   * says. Ignored without a requirement policy.
   */
  readonly completedAtCapture?: boolean;
}

/**
 * T3 §11.2: the one recognized requirement policy. Given to Stage 4a by the V4 composition only;
 * recognized by canonical JSON (sorted keys, arrays in the listed order), never by reference.
 */
export const CPMM_T3_REQUIREMENT_POLICY_V1 = Object.freeze({
  id: "CPMM_T3_REQUIREMENT_POLICY_V1",
  rugCheck: "REQUIRED",
  bundler: "REQUIRED",
  rugCheckFields: Object.freeze(["holdersCount", "hasDangerRisk", "rugScore", "top10HolderPct"]),
  bundlerFields: Object.freeze(["bundlerPct"]),
  thresholds: "STRATEGY_INTEGRATION",
} as const);
export type CpmmT3RequirementPolicy = typeof CPMM_T3_REQUIREMENT_POLICY_V1;

function canonicalPolicyJson(value: unknown, depth = 0): string | null {
  if (depth > 4) return null;
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : null;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      const part = canonicalPolicyJson(item, depth + 1);
      if (part === null) return null;
      parts.push(part);
    }
    return `[${parts.join(",")}]`;
  }
  const proto: unknown = typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  if (typeof value === "object" && (proto === Object.prototype || proto === null)) {
    const parts: string[] = [];
    for (const key of Object.keys(value).sort()) {
      const part = canonicalPolicyJson((value as Record<string, unknown>)[key], depth + 1);
      if (part === null) return null;
      parts.push(`${JSON.stringify(key)}:${part}`);
    }
    return `{${parts.join(",")}}`;
  }
  return null;
}
const POLICY_JSON = canonicalPolicyJson(CPMM_T3_REQUIREMENT_POLICY_V1);

/** True only for a value whose canonical JSON equals `CPMM_T3_REQUIREMENT_POLICY_V1`'s. */
export function isCpmmT3RequirementPolicy(value: unknown): boolean {
  try {
    return canonicalPolicyJson(value) === POLICY_JSON;
  } catch {
    return false;
  }
}

export interface CpmmTimedEvidence<T> {
  readonly evidence: T;
  readonly timing: CpmmComponentTiming;
}

export interface CpmmPaperSecurityEvidence {
  /** Raw LP batch only; evaluated here at this context's target, `D` and slot floor. */
  readonly lp?: CpmmLpRawEvidence | null;
  /**
   * T3 §7.2 (requirement policy only): the LP batch's `completedAtCapture`, kept beside the raw LP
   * evidence because the LP evaluator's input is not a timing wrapper. Ignored without a policy.
   */
  readonly lpCompletedAtCapture?: boolean;
  readonly mintAccount?: CpmmTimedEvidence<PaperMintAccountEvidence> | null;
  readonly rugCheck?: CpmmTimedEvidence<PaperProviderResponseEvidence> | null;
  readonly bundler?: CpmmTimedEvidence<PaperProviderResponseEvidence> | null;
}

export interface CpmmPaperSecurityParams {
  readonly executionContext: "PAPER_SIMULATION";
  readonly target: CpmmLpTarget;
  readonly decisionTimeMs: number;
  readonly minimumContextSlot: number;
  readonly evidence: CpmmPaperSecurityEvidence;
  /**
   * T3: when supplied it must be `CPMM_T3_REQUIREMENT_POLICY_V1` (canonical JSON), otherwise
   * nothing is evaluated (`REQUIREMENT_POLICY_UNRECOGNIZED`). Omitted: today's behavior, byte for
   * byte.
   */
  readonly requirementPolicy?: unknown;
}

export type CpmmPaperSecurityStatus =
  | "EVALUATED"
  | CpmmEvaluationInputCode
  | "REQUIREMENT_POLICY_UNRECOGNIZED";

/** Wrapper refusals for a token-level component (§6.2), in rule order after presence. */
export type CpmmComponentTimingCode =
  | "EVIDENCE_MISSING"
  | "COMPLETION_TIME_MISSING"
  | "RETRIEVAL_TIMES_INVALID"
  | "EVIDENCE_NOT_COPYABLE"
  | "RETRIEVAL_TIME_MISMATCH"
  | "FUTURE_DATED_EVIDENCE"
  | "COMPLETED_AFTER_DECISION"
  | "STALE_RETRIEVAL_EVIDENCE";

export interface CpmmComponentProvenance {
  readonly dispatchedAtMs: number;
  readonly completedAtMs: number;
  readonly retrievalAgeMs: number;
}

export interface CpmmLpComponentResult {
  readonly status: CpmmLpEvidenceStatus;
  readonly code: string | null;
  /** QUALIFIED and bound to this context's target, `D` and slot floor. */
  readonly satisfied: boolean;
  /** The genuine evaluator result; null when the input was refused before evaluation. */
  readonly result: CpmmLpEvidenceResult | null;
  readonly bindingCodes: readonly string[];
}

export interface CpmmAuthorityComponentResult {
  readonly status: "DISABLED" | "ACTIVE" | "OMITTED" | "MALFORMED" | "UNAVAILABLE";
  /** Null only when passed. */
  readonly code: string | null;
  readonly passed: boolean;
  readonly evaluation: PaperAuthorityResult["mintAuthority"];
  readonly provenance: CpmmMintAccountProvenance | null;
}

export interface CpmmMintAccountProvenance extends CpmmComponentProvenance {
  readonly accepted: NonNullable<PaperAuthorityResult["provenance"]>;
}

export interface CpmmTokenProgramComponentResult {
  readonly status: "SPL_TOKEN" | "UNSUPPORTED" | "UNAVAILABLE";
  readonly code: string | null;
  readonly passed: boolean;
  readonly program: string | null;
  readonly provenance: CpmmMintAccountProvenance | null;
}

export interface CpmmRugCheckComponentResult {
  readonly status: PaperRugCheckResult["status"] | CpmmComponentTimingCode | CpmmContextFailureCode;
  readonly code: string | null;
  readonly available: boolean;
  readonly metrics: PaperRugCheckResult["metrics"];
  readonly provenance:
    | (CpmmComponentProvenance & {
        readonly accepted: NonNullable<PaperRugCheckResult["provenance"]>;
      })
    | null;
}

export interface CpmmBundlerComponentResult {
  readonly status: PaperBundlerResult["status"] | CpmmComponentTimingCode | CpmmContextFailureCode;
  readonly code: string | null;
  readonly available: boolean;
  readonly bundlerPct: number | undefined;
  readonly currentHoldingPct: number | undefined;
  readonly provenance:
    | (CpmmComponentProvenance & {
        readonly accepted: NonNullable<PaperBundlerResult["provenance"]>;
      })
    | null;
}

export type CpmmContextFailureCode =
  | "NOT_EVALUATED"
  | "ACCEPTED_CONTEXT_THREW"
  | "ACCEPTED_CONTEXT_INCONSISTENT"
  | "ACCEPTED_CONTEXT_NOT_COPYABLE";

/** Without a requirement policy (V3): literal `UNDECIDED` and `false`, exactly as before T3. */
export interface CpmmPaperSecurityUndecidedAggregate {
  readonly scope: typeof CPMM_PAPER_SECURITY_SCOPE;
  /** LP QUALIFIED, mint SPL Token, both authorities DISABLED, all fresh and causal at `D`. Nothing more. */
  readonly lpAndAuthoritiesSatisfied: boolean;
  readonly rugCheckRequirement: "UNDECIDED";
  readonly bundlerRequirement: "UNDECIDED";
  readonly securityRequirementsComplete: false;
  readonly outstanding: readonly [
    "RUGCHECK_REQUIREMENT_UNDECIDED",
    "BUNDLER_REQUIREMENT_UNDECIDED",
  ];
}

/** With `CPMM_T3_REQUIREMENT_POLICY_V1` (V4): evidence requirements only, never thresholds. */
export interface CpmmPaperSecurityPolicyAggregate {
  readonly scope: typeof CPMM_PAPER_SECURITY_SCOPE;
  readonly lpAndAuthoritiesSatisfied: boolean;
  readonly rugCheckRequirement: "REQUIRED";
  readonly bundlerRequirement: "REQUIRED";
  /** `lpAndAuthoritiesSatisfied && requirementCodes.length === 0`. */
  readonly securityRequirementsComplete: boolean;
  readonly outstanding: readonly [];
  readonly policy: CpmmT3RequirementPolicy;
  /** `REQUIRED_COMPONENT_UNAVAILABLE:<component>` or `REQUIRED_FIELD_MISSING:<component>:<field>`. */
  readonly requirementCodes: readonly string[];
}

export type CpmmPaperSecurityAggregate =
  | CpmmPaperSecurityUndecidedAggregate
  | CpmmPaperSecurityPolicyAggregate;

export interface CpmmPaperSecurityResult {
  readonly status: CpmmPaperSecurityStatus;
  readonly target: { readonly poolAddress: string | null; readonly candidateMint: string | null };
  readonly decisionTimeMs: number | null;
  readonly minimumContextSlot: number | null;
  readonly policy: typeof PAPER_SECURITY_CONTEXT_POLICY;
  readonly lp: CpmmLpComponentResult;
  readonly mintAuthority: CpmmAuthorityComponentResult;
  readonly freezeAuthority: CpmmAuthorityComponentResult;
  readonly tokenProgram: CpmmTokenProgramComponentResult;
  readonly rugCheck: CpmmRugCheckComponentResult;
  readonly bundler: CpmmBundlerComponentResult;
  readonly aggregate: CpmmPaperSecurityAggregate;
  readonly evidenceBoundary: { readonly strategyGateAdmitted: false };
}

/** Genuine context results and what their later recheck needs. */
const genuineContexts = new WeakMap<
  object,
  {
    readonly lpResult: CpmmLpEvidenceResult | null;
    readonly accepted: PaperCandidateSecurityContextResult | null;
  }
>();

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Freezes `value` and every object or array reachable from it. Only ever applied to values this
 * module owns (copies and newly built results), never to caller input.
 */
function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const inner of Object.values(value)) deepFreeze(inner, seen);
  return Object.freeze(value);
}

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const OUTSTANDING = Object.freeze([
  "RUGCHECK_REQUIREMENT_UNDECIDED",
  "BUNDLER_REQUIREMENT_UNDECIDED",
] as const);

type TimedOutcome<T> =
  | { readonly ok: true; readonly evidence: T; readonly provenance: CpmmComponentProvenance }
  | { readonly ok: false; readonly code: CpmmComponentTimingCode };

/**
 * §6.2 for one token-level component. Reads each caller field once and returns an owned deep copy
 * of the evidence, so nothing the caller changes later reaches the accepted context.
 */
function checkTimedComponent<T>(
  component: unknown,
  decisionTimeMs: number,
  captureBound = false,
): TimedOutcome<T> {
  if (!isPlainObject(component)) return { ok: false, code: "EVIDENCE_MISSING" };
  const evidence: unknown = component.evidence;
  const timing: unknown = component.timing;
  if (!isPlainObject(evidence)) return { ok: false, code: "EVIDENCE_MISSING" };
  if (!isPlainObject(timing)) return { ok: false, code: "COMPLETION_TIME_MISSING" };
  const dispatchedAtMs: unknown = timing.dispatchedAtMs;
  const completedAtMs: unknown = timing.completedAtMs;
  const completedAtCapture: unknown = timing.completedAtCapture;
  if (completedAtMs === undefined || completedAtMs === null) {
    return { ok: false, code: "COMPLETION_TIME_MISSING" };
  }
  if (
    !isPositiveSafeInteger(dispatchedAtMs) ||
    !isPositiveSafeInteger(completedAtMs) ||
    completedAtMs < dispatchedAtMs
  ) {
    return { ok: false, code: "RETRIEVAL_TIMES_INVALID" };
  }
  let owned: Record<string, unknown>;
  try {
    owned = structuredClone(evidence);
  } catch {
    return { ok: false, code: "EVIDENCE_NOT_COPYABLE" };
  }
  if (dispatchedAtMs !== owned.retrievedAtMs) return { ok: false, code: "RETRIEVAL_TIME_MISMATCH" };
  const retrievalAgeMs = decisionTimeMs - dispatchedAtMs;
  if (retrievalAgeMs < 0) return { ok: false, code: "FUTURE_DATED_EVIDENCE" };
  if (completedAtMs > decisionTimeMs) return { ok: false, code: "COMPLETED_AFTER_DECISION" };
  // T3 §7.2: pending in the capture ledger is not complete by D, even at completedAtMs === D.
  if (captureBound && completedAtCapture !== true) {
    return { ok: false, code: "COMPLETED_AFTER_DECISION" };
  }
  if (retrievalAgeMs > PAPER_SECURITY_CONTEXT_POLICY.maxEvidenceAgeMs) {
    return { ok: false, code: "STALE_RETRIEVAL_EVIDENCE" };
  }
  return {
    ok: true,
    evidence: owned as T,
    provenance: Object.freeze({ dispatchedAtMs, completedAtMs, retrievalAgeMs }),
  };
}

type LpInputClass = "RAW" | "LP_RESULT_NOT_ACCEPTED" | "AMM_LP_EVIDENCE_SUPPLIED";

/** A result-shaped value or any AMM LP evidence shape is never evaluated as raw CPMM evidence. */
function classifyLpInput(lp: unknown): LpInputClass {
  if (!isPlainObject(lp)) return "RAW";
  if ("status" in lp || "binding" in lp || "facts" in lp) return "LP_RESULT_NOT_ACCEPTED";
  if (
    "accounting" in lp ||
    "diagnostics" in lp ||
    "command" in lp ||
    "schemaVersion" in lp ||
    "evidenceOrigin" in lp ||
    "ok" in lp ||
    "evidence" in lp
  ) {
    return "AMM_LP_EVIDENCE_SUPPLIED";
  }
  return "RAW";
}

function lpComponent(
  lpResult: CpmmLpEvidenceResult | null,
  refusedCode: string | null,
  expected: { target: CpmmLpTarget; decisionTimeMs: number; minimumContextSlot: number } | null,
): CpmmLpComponentResult {
  if (lpResult === null || expected === null) {
    return Object.freeze({
      status: "REFUSED",
      code: refusedCode ?? "NOT_EVALUATED",
      satisfied: false,
      result: null,
      bindingCodes: Object.freeze([]),
    });
  }
  const bindingCodes = checkCpmmLpResultBinding(lpResult, expected);
  const bound = bindingCodes.length === 0;
  return Object.freeze({
    status: bound ? lpResult.status : "REFUSED",
    code: bound ? lpResult.code : (bindingCodes[0] as string),
    satisfied: bound && lpResult.status === "QUALIFIED",
    result: lpResult,
    bindingCodes,
  });
}

function unavailableMintParts(code: string): {
  mintAuthority: CpmmAuthorityComponentResult;
  freezeAuthority: CpmmAuthorityComponentResult;
  tokenProgram: CpmmTokenProgramComponentResult;
} {
  const authority = Object.freeze({
    status: "UNAVAILABLE" as const,
    code,
    passed: false,
    evaluation: null,
    provenance: null,
  });
  return {
    mintAuthority: authority,
    freezeAuthority: authority,
    tokenProgram: Object.freeze({
      status: "UNAVAILABLE" as const,
      code,
      passed: false,
      program: null,
      provenance: null,
    }),
  };
}

function mintParts(
  authorities: PaperAuthorityResult,
  timing: CpmmComponentProvenance,
): ReturnType<typeof unavailableMintParts> {
  if (authorities.status !== "AVAILABLE" || authorities.provenance === null) {
    return unavailableMintParts(authorities.status);
  }
  const provenance: CpmmMintAccountProvenance = Object.freeze({
    ...timing,
    accepted: authorities.provenance,
  });
  const authority = (
    evaluation: PaperAuthorityResult["mintAuthority"],
    passed: boolean,
    kind: "MINT" | "FREEZE",
  ): CpmmAuthorityComponentResult =>
    Object.freeze({
      status: evaluation === null ? "UNAVAILABLE" : evaluation.status,
      code: passed ? null : `${kind}_AUTHORITY_${evaluation?.status ?? "UNAVAILABLE"}`,
      passed: passed && evaluation?.status === "DISABLED",
      evaluation,
      provenance,
    });
  const program = authorities.provenance.tokenProgram;
  const splToken = program === SPL_TOKEN_PROGRAM_ID;
  return {
    mintAuthority: authority(authorities.mintAuthority, authorities.mintAuthorityPassed, "MINT"),
    freezeAuthority: authority(
      authorities.freezeAuthority,
      authorities.freezeAuthorityPassed,
      "FREEZE",
    ),
    tokenProgram: Object.freeze({
      status: splToken ? "SPL_TOKEN" : "UNSUPPORTED",
      code: splToken ? null : "UNSUPPORTED_TOKEN_PROGRAM",
      passed: splToken,
      program,
      provenance,
    }),
  };
}

function rugCheckPart(
  outcome: TimedOutcome<PaperProviderResponseEvidence>,
  accepted: PaperRugCheckResult | null,
  contextFailure: CpmmContextFailureCode | null,
): CpmmRugCheckComponentResult {
  if (!outcome.ok || accepted === null || contextFailure !== null) {
    const code = !outcome.ok ? outcome.code : (contextFailure ?? "NOT_EVALUATED");
    return Object.freeze({ status: code, code, available: false, metrics: null, provenance: null });
  }
  const available = accepted.status === "AVAILABLE" && accepted.provenance !== null;
  return Object.freeze({
    status: accepted.status,
    code: available ? null : accepted.status,
    available,
    metrics: available ? accepted.metrics : null,
    provenance:
      available && accepted.provenance !== null
        ? Object.freeze({ ...outcome.provenance, accepted: accepted.provenance })
        : null,
  });
}

function bundlerPart(
  outcome: TimedOutcome<PaperProviderResponseEvidence>,
  accepted: PaperBundlerResult | null,
  contextFailure: CpmmContextFailureCode | null,
): CpmmBundlerComponentResult {
  if (!outcome.ok || accepted === null || contextFailure !== null) {
    const code = !outcome.ok ? outcome.code : (contextFailure ?? "NOT_EVALUATED");
    return Object.freeze({
      status: code,
      code,
      available: false,
      bundlerPct: undefined,
      currentHoldingPct: undefined,
      provenance: null,
    });
  }
  const available = accepted.status === "QUALIFIED_PAPER_PROXY" && accepted.provenance !== null;
  return Object.freeze({
    status: accepted.status,
    code: available ? null : accepted.status,
    available,
    bundlerPct: available ? accepted.bundlerPct : undefined,
    currentHoldingPct: available ? accepted.currentHoldingPct : undefined,
    provenance:
      available && accepted.provenance !== null
        ? Object.freeze({ ...outcome.provenance, accepted: accepted.provenance })
        : null,
  });
}

function aggregate(lpAndAuthoritiesSatisfied: boolean): CpmmPaperSecurityUndecidedAggregate {
  return Object.freeze({
    scope: CPMM_PAPER_SECURITY_SCOPE,
    lpAndAuthoritiesSatisfied,
    rugCheckRequirement: "UNDECIDED",
    bundlerRequirement: "UNDECIDED",
    securityRequirementsComplete: false,
    outstanding: OUTSTANDING,
  });
}

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** T3 §2.1 and §2.2: the forms Gate 11's final path accepts. */
const REQUIRED_FORMS: Readonly<Record<string, (v: unknown) => boolean>> = Object.freeze({
  rugScore: (v) => isFiniteNumber(v) && v >= 0,
  hasDangerRisk: (v) => typeof v === "boolean",
  top10HolderPct: (v) => isFiniteNumber(v) && v >= 0 && v <= 1,
  holdersCount: (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0,
  bundlerPct: (v) => isFiniteNumber(v) && v >= 0 && v <= 1,
});

/** T3 §2.3: the requirement codes, in policy order; empty when every requirement holds. */
function requirementCodes(
  rugCheck: CpmmRugCheckComponentResult,
  bundler: CpmmBundlerComponentResult,
): string[] {
  const codes: string[] = [];
  if (!rugCheck.available || rugCheck.metrics === null) {
    codes.push("REQUIRED_COMPONENT_UNAVAILABLE:RUGCHECK");
  } else {
    const metrics = rugCheck.metrics as Readonly<Record<string, unknown>>;
    for (const field of CPMM_T3_REQUIREMENT_POLICY_V1.rugCheckFields) {
      if (!REQUIRED_FORMS[field]!(metrics[field])) {
        codes.push(`REQUIRED_FIELD_MISSING:RUGCHECK:${field}`);
      }
    }
  }
  if (!bundler.available) {
    codes.push("REQUIRED_COMPONENT_UNAVAILABLE:BUNDLER");
  } else {
    const values: Readonly<Record<string, unknown>> = { bundlerPct: bundler.bundlerPct };
    for (const field of CPMM_T3_REQUIREMENT_POLICY_V1.bundlerFields) {
      if (!REQUIRED_FORMS[field]!(values[field])) {
        codes.push(`REQUIRED_FIELD_MISSING:BUNDLER:${field}`);
      }
    }
  }
  return codes;
}

function policyAggregate(
  lpAndAuthoritiesSatisfied: boolean,
  codes: readonly string[],
): CpmmPaperSecurityPolicyAggregate {
  return Object.freeze({
    scope: CPMM_PAPER_SECURITY_SCOPE,
    lpAndAuthoritiesSatisfied,
    rugCheckRequirement: "REQUIRED",
    bundlerRequirement: "REQUIRED",
    securityRequirementsComplete: lpAndAuthoritiesSatisfied && codes.length === 0,
    outstanding: Object.freeze([]) as readonly [],
    policy: CPMM_T3_REQUIREMENT_POLICY_V1,
    requirementCodes: Object.freeze([...codes]),
  });
}

/** The accepted context must have evaluated exactly this target and `D`, with no LP evidence. */
function acceptedContextConsistent(
  ctx: PaperCandidateSecurityContextResult,
  target: CpmmLpTarget,
  decisionTimeMs: number,
): boolean {
  return (
    ctx.status === "EVALUATED" &&
    ctx.target.poolId === target.poolAddress &&
    ctx.target.mintAddress === target.candidateMint &&
    ctx.decisionTimeMs === decisionTimeMs &&
    ctx.lp.passed === false &&
    ctx.lp.lpBurnPct === null &&
    ctx.evidenceBoundary.strategyGateAdmitted === false
  );
}

/**
 * Evaluates CPMM LP and token-level security evidence for one candidate at `D`. Requires
 * `executionContext: "PAPER_SIMULATION"`; any other context evaluates nothing.
 */
export async function evaluateCpmmPaperSecurityContext(
  params: CpmmPaperSecurityParams,
): Promise<CpmmPaperSecurityResult> {
  const suppliedParams: unknown = params;
  const p = isPlainObject(suppliedParams) ? suppliedParams : {};
  const executionContext: unknown = p.executionContext;
  const targetSupplied: unknown = p.target;
  const decisionTimeSupplied: unknown = p.decisionTimeMs;
  const minimumSlotSupplied: unknown = p.minimumContextSlot;
  const evidenceSupplied: unknown = p.evidence;
  const policySupplied: unknown = p.requirementPolicy;
  // T3: an absent policy keeps today's behavior; a present one must be the recognized constant.
  const withPolicy = policySupplied !== undefined;
  const policyRecognized = withPolicy && isCpmmT3RequirementPolicy(policySupplied);
  const targetRecord = isPlainObject(targetSupplied) ? targetSupplied : {};
  const inputs = checkCpmmEvaluationInputs(
    executionContext,
    targetRecord.poolAddress,
    targetRecord.candidateMint,
    decisionTimeSupplied,
    minimumSlotSupplied,
  );
  const base = {
    target: Object.freeze({ poolAddress: inputs.poolAddress, candidateMint: inputs.candidateMint }),
    decisionTimeMs: inputs.decisionTimeMs,
    minimumContextSlot: inputs.minimumContextSlot,
    policy: PAPER_SECURITY_CONTEXT_POLICY,
    evidenceBoundary: Object.freeze({ strategyGateAdmitted: false as const }),
  };

  if (!inputs.ok || (withPolicy && !policyRecognized)) {
    const rugCheckRefused = rugCheckPart(
      { ok: false, code: "EVIDENCE_MISSING" },
      null,
      "NOT_EVALUATED",
    );
    const bundlerRefused = bundlerPart(
      { ok: false, code: "EVIDENCE_MISSING" },
      null,
      "NOT_EVALUATED",
    );
    const result: CpmmPaperSecurityResult = deepFreeze({
      status: !inputs.ok ? inputs.code : "REQUIREMENT_POLICY_UNRECOGNIZED",
      ...base,
      lp: lpComponent(null, "NOT_EVALUATED", null),
      ...unavailableMintParts("NOT_EVALUATED"),
      rugCheck: rugCheckRefused,
      bundler: bundlerRefused,
      aggregate: policyRecognized
        ? policyAggregate(false, requirementCodes(rugCheckRefused, bundlerRefused))
        : aggregate(false),
    });
    genuineContexts.set(result, { lpResult: null, accepted: null });
    return result;
  }

  const target: CpmmLpTarget = Object.freeze({
    poolAddress: inputs.poolAddress,
    candidateMint: inputs.candidateMint,
  });
  const { decisionTimeMs, minimumContextSlot } = inputs;
  const evidence = isPlainObject(evidenceSupplied) ? evidenceSupplied : {};
  const lpSupplied: unknown = evidence.lp;
  const mintSupplied: unknown = evidence.mintAccount;
  const rugCheckSupplied: unknown = evidence.rugCheck;
  const bundlerSupplied: unknown = evidence.bundler;
  const lpCompletedAtCapture: unknown = evidence.lpCompletedAtCapture;
  // T3 §7.2: with the policy, an LP batch pending in the capture ledger is not complete by D and
  // is not evaluated.
  const lpPendingAtCapture = policyRecognized && lpCompletedAtCapture !== true;

  // LP: the evaluator snapshots its input synchronously when called, before any await here.
  const lpClass = classifyLpInput(lpSupplied);
  const lpPromise: Promise<CpmmLpEvidenceResult> | null =
    lpClass === "RAW" && !lpPendingAtCapture
      ? evaluateRaydiumCpmmLpEvidence({
          executionContext: "PAPER_SIMULATION",
          target,
          decisionTimeMs,
          minimumContextSlot,
          evidence: lpSupplied as CpmmLpRawEvidence | null | undefined,
        })
      : null;

  // Token-level parts: §6.2 and owned copies, before any await.
  const mint = checkTimedComponent<PaperMintAccountEvidence>(
    mintSupplied,
    decisionTimeMs,
    policyRecognized,
  );
  const rugCheck = checkTimedComponent<PaperProviderResponseEvidence>(
    rugCheckSupplied,
    decisionTimeMs,
    policyRecognized,
  );
  const bundler = checkTimedComponent<PaperProviderResponseEvidence>(
    bundlerSupplied,
    decisionTimeMs,
    policyRecognized,
  );
  const acceptedEvidence: PaperCandidateSecurityEvidence = {
    ...(mint.ok ? { mintAccount: mint.evidence } : {}),
    ...(rugCheck.ok ? { rugCheck: rugCheck.evidence } : {}),
    ...(bundler.ok ? { bundler: bundler.evidence } : {}),
  };

  let accepted: PaperCandidateSecurityContextResult | null = null;
  let contextFailure: CpmmContextFailureCode | null = null;
  const acceptedPromise = evaluatePaperCandidateSecurityContext({
    executionContext: "PAPER_SIMULATION",
    target: { poolId: target.poolAddress, mintAddress: target.candidateMint },
    decisionTimeMs,
    evidence: acceptedEvidence,
  }).catch(() => null);
  const [lpResult, acceptedResult] = await Promise.all([lpPromise, acceptedPromise]);
  // Owned, deep-frozen copy: the accepted result's nested provenance and evaluations are mutable,
  // and the later recheck must never read state that a returned value could change.
  let ownedAccepted: PaperCandidateSecurityContextResult | null = null;
  if (acceptedResult !== null) {
    try {
      ownedAccepted = deepFreeze(structuredClone(acceptedResult));
    } catch {
      ownedAccepted = null;
    }
  }
  if (acceptedResult === null) {
    contextFailure = "ACCEPTED_CONTEXT_THREW";
  } else if (ownedAccepted === null) {
    contextFailure = "ACCEPTED_CONTEXT_NOT_COPYABLE";
  } else if (!acceptedContextConsistent(ownedAccepted, target, decisionTimeMs)) {
    contextFailure = "ACCEPTED_CONTEXT_INCONSISTENT";
  } else {
    accepted = ownedAccepted;
  }

  const lp = lpComponent(
    lpResult,
    lpClass !== "RAW" ? lpClass : lpPendingAtCapture ? "COMPLETED_AFTER_DECISION" : null,
    { target, decisionTimeMs, minimumContextSlot },
  );
  const mintResult =
    !mint.ok || accepted === null
      ? unavailableMintParts(!mint.ok ? mint.code : (contextFailure ?? "NOT_EVALUATED"))
      : mintParts(accepted.authorities, mint.provenance);

  const lpAndAuthoritiesSatisfied =
    lp.satisfied &&
    mintResult.tokenProgram.passed &&
    mintResult.mintAuthority.passed &&
    mintResult.freezeAuthority.passed;

  const rugCheckResult = rugCheckPart(rugCheck, accepted?.rugCheck ?? null, contextFailure);
  const bundlerResult = bundlerPart(bundler, accepted?.bundler ?? null, contextFailure);
  const result: CpmmPaperSecurityResult = deepFreeze({
    status: "EVALUATED",
    ...base,
    lp,
    ...mintResult,
    rugCheck: rugCheckResult,
    bundler: bundlerResult,
    aggregate: policyRecognized
      ? policyAggregate(lpAndAuthoritiesSatisfied, requirementCodes(rugCheckResult, bundlerResult))
      : aggregate(lpAndAuthoritiesSatisfied),
  });
  genuineContexts.set(result, { lpResult: lp.result, accepted });
  return result;
}

export type CpmmSecurityEvidenceComponent = PaperSecurityEvidenceComponent;

/**
 * Rechecks, at a later final time, every component that contributed evidence: LP through
 * `findCpmmLpEvidenceExpiredAt`, token-level parts through the accepted
 * `findPaperSecurityEvidenceExpiredAt` on the accepted context this result was built from (same
 * 15 s rule, monotonic, no extension, no skew). A value this module did not create is reported as
 * expired in every component.
 */
export function findCpmmPaperSecurityEvidenceExpiredAt(
  ctx: unknown,
  finalTimeMs: number,
): readonly CpmmSecurityEvidenceComponent[] {
  const record = typeof ctx === "object" && ctx !== null ? genuineContexts.get(ctx) : undefined;
  if (record === undefined) {
    return Object.freeze(["LP", "MINT_ACCOUNT", "RUGCHECK", "BUNDLER"] as const);
  }
  const expired: CpmmSecurityEvidenceComponent[] = [];
  if (record.lpResult !== null)
    expired.push(...findCpmmLpEvidenceExpiredAt(record.lpResult, finalTimeMs));
  if (record.accepted !== null) {
    expired.push(
      ...findPaperSecurityEvidenceExpiredAt(record.accepted, finalTimeMs).filter(
        (component) => component !== "LP",
      ),
    );
  }
  return Object.freeze(expired);
}
