/**
 * Step 7: one bounded, active-only CPMM observation composing acquisition, witnessed history,
 * reconciliation and the paper-only flow policy (contract
 * docs/research-planning/cpmm-active-window-composition-step7-contract.md). Offline and unwired: no
 * CLI, environment, credential file, default endpoint or provider. Every endpoint, fetch, WebSocket
 * constructor, clock, timer and signal is injected and passed to the accepted run core unchanged.
 *
 * The runtime decision fixes D (one guarded clock read while the epoch is open) and captures a
 * decision-state snapshot; it makes no eligibility claim. Eligibility exists only as a fact
 * verified after capture, by the accepted evaluators at exactly D, after every bundle is sealed.
 * Nothing is retried, rerun, backfilled, extended or resealed. All qualification and admission
 * flags stay literal false, and there are no entries, orders or positions.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { types as utilTypes } from "node:util";
import { PublicKey } from "@solana/web3.js";
import {
  CPMM_T3_REQUIREMENT_POLICY_V1,
  evaluateCpmmPaperSecurityContext,
} from "../candidate-scanner/CpmmPaperSecurityContext.js";
import { RAYDIUM_CPMM_PROGRAM_ID } from "../candidate-scanner/RaydiumCpmmSwapDecoder.js";
import { CPMM_MIN_SECRET_CHARS } from "../candidate-scanner/RaydiumCpmmTransactionSourceAdapter.js";
import type { CpmmOwnerQueueTransition } from "../candidate-scanner/CpmmPoolConnectionOwner.js";
import {
  CpmmWitnessedHistoryCollector,
  type CpmmHistoryOperationResult,
} from "../candidate-scanner/CpmmWitnessedHistory.js";
import type {
  PaperRequestExchange,
  PaperRequestExchangeEvidence,
  PaperRequestLedgerEntry,
  PaperRequestSession,
  PaperRequestSessionTimers,
} from "../candidate-scanner/PaperRequestSession.js";
import { CPMM_WINDOW_SCOPED_FAILURES } from "../candidate-scanner/CpmmWindowPlacement.js";
import {
  CPMM_HISTORY_RETRIEVAL_LIMIT_KEYS,
  CPMM_HISTORY_RETRIEVAL_PURPOSE,
  CpmmHistoryRetrievalScheduler,
  cpmmHistoryRetrievalSet,
  type CpmmHistoryRetrievalLimits,
  type CpmmHistorySchedulerCounters,
} from "../candidate-scanner/CpmmHistoryRetrievalScheduler.js";
import {
  CPMM_HISTORY_RETRIEVAL_ROOT_SEGMENTS,
  sealCpmmHistoryRetrievalEvidence,
} from "./cpmm-history-retrieval-evidence.js";
import { analyzePoolActivityResponse } from "./cpmm-pool-activity-check.js";
import {
  CPMM_HISTORY_COMPONENT_VERSION_KEYS,
  CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS,
  sealCpmmHistoryEvidence,
} from "./cpmm-history-evidence.js";
import { CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS } from "./cpmm-pool-observation.js";
import {
  CPMM_LP_MINT_SEED_PINNED,
  CPMM_SECURITY_EVIDENCE_ROOT_SEGMENTS,
  CPMM_SECURITY_PURPOSES,
  CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1,
  buildCpmmSecurityEvaluationInput,
  captureCpmmSecurityExchange,
  projectCpmmSecurityCaptureEntry,
  sealCpmmSecurityEvidence,
  type CpmmSecurityComponentSlot,
  type CpmmSecurityRawExchange,
  type SealCpmmSecurityEvidenceInput,
} from "./cpmm-security-evidence.js";
import {
  CPMM_RUN_REVIEWED_PROVIDER_LANES,
  CPMM_RUN_TRANSACTION_REQUEST,
  runCpmmPoolObservation,
  type CpmmObservationRunLimits,
  type CpmmObservationRunOptions,
  type CpmmObservationRunResult,
  type CpmmRunBeforeObservationContext,
  type CpmmRunDuringObservationContext,
  type CpmmRunHistoryDirs,
} from "./cpmm-pool-observation-run.js";
import {
  CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS,
  computeCpmmActiveWindowVerification,
  cpmmActiveWindowContradicts,
  cpmmActiveWindowDecidedOutcome,
  cpmmActiveWindowRelativeDir,
  cpmmActiveWindowProfileSha256,
  cpmmActiveWindowSessionLanes,
  cpmmActiveWindowSessionLanesSha256,
  sealCpmmActiveWindowResult,
  verifyCpmmActiveWindowResult,
  verifyCpmmActiveWindowResultWithSecurity,
  type CpmmActiveWindowAbsenceReason,
  type CpmmActiveWindowHistoryRole,
  type CpmmActiveWindowOutcome,
  type CpmmActiveWindowResultVerification,
  type CpmmActiveWindowRetrievalRole,
  type CpmmActiveWindowSecurityRole,
  type CpmmActiveWindowSourceRole,
  type CpmmActiveWindowVerifiedSection,
  type SealCpmmActiveWindowResult,
} from "./cpmm-active-window-result-evidence.js";

// ---------------------------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------------------------

/** Contract §3 and §11 (K3, K4): fixed, not configurable. */
export const CPMM_ACTIVE_WINDOW_CONSTANTS = Object.freeze({
  windowMs: 60_000,
  warmUpMarginMs: 5_000,
  postDecisionMarginMs: 10_000,
  decisionPollMs: 100,
  maxDecisionAgeMs: 15_000,
  enumerationMs: 30_000,
  /** The bootstrap hook bound (10,000 ms deadline plus 5,000 ms cleanup). */
  bootstrapHookMs: 15_000,
  /** The composition's own bounded post-run wait for an unsettled history operation (§8.3). */
  postRunSettleMs: 5_000,
  /** Acquisition 2, bootstrap 1, enumeration at most 5. */
  reservedAttempts: 8,
});

const deepFreeze = <T>(v: T): T => {
  if (typeof v === "object" && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_LABEL =
  "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1" as const;
/**
 * Contract §5.3, retained for offline planning only; not approved for live use. The extended
 * observation profile with exactly two changes: a 365,000 ms session lifetime (the bootstrap hook
 * bound added) and 22 tracked signatures (30 − (2 + 1 + 5)). The existing profiles are unchanged.
 */
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1: CpmmObservationRunLimits = deepFreeze(
  (() => {
    const p = clone(CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS) as {
      session: { lifetimeMs: number };
      adapter: { maxTrackedSignatures: number };
    };
    p.session.lifetimeMs = 365_000;
    p.adapter.maxTrackedSignatures = 22;
    return p as unknown as CpmmObservationRunLimits;
  })(),
);

export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2_LABEL =
  "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2" as const;
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2: CpmmObservationRunLimits = deepFreeze({
  ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1,
  owner: { ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1.owner, maxRetainedUnprocessed: 16 },
  pendingQueue: { maxQueuedResolutions: 8, maxQueueWaitMs: 20_000, maxRetainedTransitions: 128 },
});

/**
 * Stage 4c §5 (contract docs/research-planning/cpmm-security-retrieval-budget-step7-stage4c-
 * contract.md): V2 with exactly two changes, 32 HTTP and 32 `SOLANA_RPC` attempts (8 reserved, 2
 * for the LP batch and the mint account, 22 transactions). Every provider lane stays disabled while
 * T3 is open. Proposed for offline planning only; not approved for live use.
 */
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL =
  "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3" as const;
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3: CpmmObservationRunLimits = deepFreeze({
  ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2,
  session: {
    ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2.session,
    maxHttpAttempts: 32,
    lanes: {
      ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2.session.lanes,
      SOLANA_RPC: {
        ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2.session.lanes.SOLANA_RPC,
        maxAttempts: 32,
      },
    },
  },
});

/**
 * T3 (`cpmm-t3-provider-requirements-step7-contract.md` §9.1): V3 with exactly the reviewed provider
 * lanes enabled, one attempt each, and 34 HTTP attempts (32 `SOLANA_RPC` + 1 + 1). DexScreener stays
 * disabled. Proposed for offline planning only; not approved for live use.
 */
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL =
  "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4" as const;
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4: CpmmObservationRunLimits = deepFreeze({
  ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3,
  session: {
    ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3.session,
    maxHttpAttempts:
      PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3.session.lanes.SOLANA_RPC.maxAttempts +
      CPMM_RUN_REVIEWED_PROVIDER_LANES.additionalHttpAttempts,
    lanes: {
      ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3.session.lanes,
      RUGCHECK: { ...CPMM_RUN_REVIEWED_PROVIDER_LANES.RUGCHECK },
      SOLANA_TRACKER: { ...CPMM_RUN_REVIEWED_PROVIDER_LANES.SOLANA_TRACKER },
    },
  },
});

/**
 * V5 (contract docs/research-planning/cpmm-v5-history-retrieval-step8-contract.md §9, revision
 * 5.2): V4's limits plus one member, `history`, which holds every history constant. Offline
 * planning only: `--profile v5 --live` is refused (IR-5). The run core receives the limits without
 * `history`, which are V4's exactly (IR-4).
 */
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL =
  "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5" as const;
export type CpmmActiveWindowV5Limits = CpmmObservationRunLimits & {
  readonly history: CpmmHistoryRetrievalLimits;
};
export const PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5: CpmmActiveWindowV5Limits = deepFreeze({
  ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4,
  history: {
    maxDispatches: 8,
    selectionLookbackMs: 240_000,
    requestTimeoutMs: 5_000,
    dispatchEndBeforeEnumerationMs: 20_000,
    close: "AT_ENUMERATION_START",
    maxOutstanding: 1,
    selectOnlyWhenTrackerIdle: true,
    skipWithUsableTrackerEvidence: true,
    retryCompletedTrackerFailures: true,
    revisitSkipped: false,
    returnUnusedToTracker: false,
    purpose: CPMM_HISTORY_RETRIEVAL_PURPOSE,
  },
});

/** IR-4: the limits the run core receives (every member but `history`). */
export function cpmmActiveWindowRunLimits(
  limits: CpmmObservationRunLimits,
): CpmmObservationRunLimits {
  if (!("history" in limits)) return limits;
  const { history: _history, ...rest } = limits as CpmmActiveWindowV5Limits;
  void _history;
  return rest;
}

/** V5 only (S3): the history member's own relations; empty when they hold. */
function historyProfileCodes(l: CpmmObservationRunLimits): string[] {
  const h = (l as { history?: unknown }).history;
  const C = CPMM_ACTIVE_WINDOW_CONSTANTS;
  const keys: readonly string[] = CPMM_HISTORY_RETRIEVAL_LIMIT_KEYS;
  if (
    typeof h !== "object" ||
    h === null ||
    Object.keys(h).length !== keys.length ||
    !keys.every((k) => Object.prototype.hasOwnProperty.call(h, k))
  ) {
    return ["PROFILE_INSUFFICIENT:HISTORY"];
  }
  const x = h as Record<string, unknown>;
  const int = (v: unknown, min: number) =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= min;
  const ok =
    int(x.maxDispatches, 1) &&
    (x.maxDispatches as number) <= l.adapter.maxTrackedSignatures - 1 &&
    int(x.selectionLookbackMs, 1) &&
    int(x.requestTimeoutMs, 1) &&
    int(x.dispatchEndBeforeEnumerationMs, 0) &&
    (x.dispatchEndBeforeEnumerationMs as number) >= (x.requestTimeoutMs as number) &&
    // A non-empty dispatch window: historyDispatchEnd = E − margin must be after tAck.
    (x.dispatchEndBeforeEnumerationMs as number) < C.windowMs + C.warmUpMarginMs &&
    x.close === "AT_ENUMERATION_START" &&
    x.maxOutstanding === 1 &&
    x.selectOnlyWhenTrackerIdle === true &&
    x.skipWithUsableTrackerEvidence === true &&
    x.retryCompletedTrackerFailures === true &&
    x.revisitSkipped === false &&
    x.returnUnusedToTracker === false &&
    x.purpose === CPMM_HISTORY_RETRIEVAL_PURPOSE;
  return ok ? [] : ["PROFILE_INSUFFICIENT:HISTORY"];
}

/**
 * T3 §4.3: the reviewed provider origins and paths. Defined here, not imported from the bundler
 * capture tool (which imports the environment loader); a test checks the Solana Tracker origin
 * equals `SOLANA_TRACKER_DATA_API_BASE_URL`. No caller-supplied base URL exists.
 */
export const CPMM_RUGCHECK_ORIGIN = "https://api.rugcheck.xyz" as const;
export const CPMM_SOLANA_TRACKER_ORIGIN = "https://data.solanatracker.io" as const;
export const CPMM_PROVIDER_PATHS = Object.freeze({
  RUGCHECK: (mint: string) => `/v1/tokens/${mint}/report`,
  BUNDLER: (mint: string) => `/tokens/${mint}/bundlers`,
});
/**
 * T3 §13 item 2: the Solana Tracker key is `CPMM_MIN_SECRET_CHARS` (the shared six-character
 * secret minimum, the same bound the run and the sanitizer apply) to 256 characters, each
 * printable ASCII without whitespace (0x21 to 0x7E); anything else is `PROVIDER_CREDENTIAL_INVALID`.
 */
export const CPMM_PROVIDER_CREDENTIAL_MAX_CHARS = 256;
const PROVIDER_KEY = /^[\x21-\x7E]+$/;

/** Stage 4c: fixed, not configurable, kept apart from the V1/V2 constants (§5, §8.1). */
export const CPMM_ACTIVE_WINDOW_SECURITY_CONSTANTS = Object.freeze({
  /** The LP batch and the mint account, on top of the eight reserved attempts. */
  reservedAttempts: 2,
  /** The bounded wait for the two tracked requests before the final snapshot (§8.1). */
  settleMs: 2_000,
});

/** Stage 4b's component-version keys, which the V3 security bundle records. */
export const CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSION_KEYS = Object.freeze([
  "lpEvidence",
  "securityContext",
  "acceptedSecurityContext",
  "mintParser",
  "poolStateAdapter",
  "requestSession",
  "sanitizer",
  "securityEvidence",
] as const);

/**
 * Contract §5.2: the joint relations a profile must meet; every failing code is returned (empty
 * when the profile fits). With `security` (Stage 4c §5.2) the allocation also reserves the two
 * security attempts. Pure; never throws.
 */
export function checkCpmmActiveWindowProfile(
  limits: unknown,
  security = false,
  providers = false,
  history = false,
): string[] {
  try {
    const l = limits as CpmmObservationRunLimits;
    const o = l.owner;
    const s = l.session;
    const ints = [
      s.lifetimeMs,
      s.maxHttpAttempts,
      s.lanes.SOLANA_RPC.maxAttempts,
      l.acquisition.durationMs,
      o.observationMs,
      o.ackTimeoutMs,
      o.unsubscribeAckTimeoutMs,
      o.drainMs,
      o.cleanupTimeoutMs,
      l.adapter.maxTrackedSignatures,
    ];
    if (!ints.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) {
      return ["LIMITS_INVALID"];
    }
    const C = CPMM_ACTIVE_WINDOW_CONSTANTS;
    const ownerCeiling =
      o.observationMs + o.unsubscribeAckTimeoutMs + Math.max(o.drainMs, o.cleanupTimeoutMs);
    const codes: string[] = [];
    if (s.lifetimeMs < l.acquisition.durationMs + C.bootstrapHookMs + ownerCeiling + 5_000) {
      codes.push("PROFILE_INSUFFICIENT:LIFETIME");
    }
    if (
      o.observationMs <
      o.ackTimeoutMs +
        C.windowMs +
        C.warmUpMarginMs +
        C.enumerationMs +
        C.maxDecisionAgeMs +
        C.postDecisionMarginMs
    ) {
      codes.push("PROFILE_INSUFFICIENT:OBSERVATION");
    }
    // T3 §4.2: with providers, the session total adds exactly one attempt per provider lane.
    const providerAttempts = providers
      ? CPMM_RUN_REVIEWED_PROVIDER_LANES.additionalHttpAttempts
      : 0;
    if (
      s.maxHttpAttempts !== s.lanes.SOLANA_RPC.maxAttempts + providerAttempts ||
      s.lanes.SOLANA_RPC.maxAttempts <
        C.reservedAttempts +
          (security ? CPMM_ACTIVE_WINDOW_SECURITY_CONSTANTS.reservedAttempts : 0) +
          l.adapter.maxTrackedSignatures
    ) {
      codes.push("PROFILE_INSUFFICIENT:ALLOCATION");
    }
    if (providers) {
      const r = CPMM_RUN_REVIEWED_PROVIDER_LANES;
      const same = (lane: "RUGCHECK" | "SOLANA_TRACKER") =>
        s.lanes[lane].maxAttempts === r[lane].maxAttempts &&
        s.lanes[lane].pacingMs === r[lane].pacingMs &&
        s.lanes[lane].maxResponseBytes === r[lane].maxResponseBytes;
      if (!same("RUGCHECK") || !same("SOLANA_TRACKER") || s.lanes.DEXSCREENER.maxAttempts !== 0) {
        codes.push("PROFILE_INSUFFICIENT:PROVIDER_LANES");
      }
    }
    if (history) codes.push(...historyProfileCodes(l));
    return codes;
  } catch {
    return ["LIMITS_INVALID"];
  }
}

// ---------------------------------------------------------------------------------------------
// Decision-state snapshot (contract §4): captured once, provenance in process only
// ---------------------------------------------------------------------------------------------

const DECISION_STATES = new WeakSet<object>();

/** Membership only: never reads the value, never throws (contract §4.3). */
export function isCpmmActiveWindowDecisionState(value: unknown): boolean {
  return typeof value === "object" && value !== null && DECISION_STATES.has(value);
}

interface DecisionStateFields {
  readonly kind: "CPMM_ACTIVE_WINDOW_DECISION_STATE";
  readonly decisionTimeMs: number;
  readonly observationLedgerStart: number;
  readonly sessionLedgerLength: number;
  readonly sessionEntries: readonly Readonly<Record<string, unknown>>[];
  readonly ledgerRecords: readonly Readonly<Record<string, unknown>>[];
  readonly ledgerCounters: Readonly<Record<string, unknown>>;
  readonly ledgerEpoch: Readonly<Record<string, unknown>> | null;
  readonly collectorEpoch: Readonly<Record<string, unknown>>;
  readonly enumeration: Readonly<Record<string, unknown>>;
  readonly readiness: { readonly kind: "READY" | "FRESHNESS_DEADLINE"; readonly polls: number };
}

export type CpmmActiveWindowDecisionState = DecisionStateFields &
  (
    | { readonly version: 1 }
    | {
        readonly version: 2;
        readonly ownerQueue: {
          readonly outstandingAtDecision: number;
          readonly queuedAtDecision: number;
          readonly enqueuedAsOfDecision: number;
          readonly directStartsAsOfDecision: number;
          readonly dequeuedAsOfDecision: number;
          readonly lastTransitionSeqAsOfDecision: number;
          readonly transitionsTruncatedAtDecision: boolean;
          readonly transitionPrefixAsOfDecision: readonly CpmmOwnerQueueTransition[];
        };
      }
    | {
        /** V5 only (IR-6): version 2's owner queue plus the history counters at `D`. */
        readonly version: 3;
        readonly ownerQueue: {
          readonly outstandingAtDecision: number;
          readonly queuedAtDecision: number;
          readonly enqueuedAsOfDecision: number;
          readonly directStartsAsOfDecision: number;
          readonly dequeuedAsOfDecision: number;
          readonly lastTransitionSeqAsOfDecision: number;
          readonly transitionsTruncatedAtDecision: boolean;
          readonly transitionPrefixAsOfDecision: readonly CpmmOwnerQueueTransition[];
        };
        readonly history: CpmmHistorySchedulerCounters | null;
      }
  );

// ---------------------------------------------------------------------------------------------
// Options and result
// ---------------------------------------------------------------------------------------------

export interface CpmmActiveWindowCompositionOptions extends Omit<
  CpmmObservationRunOptions,
  "composition"
> {
  /** The history bundles' component versions (`CPMM_HISTORY_COMPONENT_VERSION_KEYS`). */
  readonly historyComponentVersions: Readonly<Record<string, string>>;
  /**
   * Tests only, default absent (as slice 3's loader seams): runs at the start of the
   * `beforeObservationSeal` hook, so a test can make the hook throw (contract C24, C30).
   */
  readonly testSeams?: {
    readonly beforeObservationSeal?: () => void;
    /** Stage 4c tests only: drop the captured evidence of a security exchange (§8.3). */
    readonly dropSecurityCapture?: (component: string) => boolean;
    /** Stage 4c tests only: treat a tracked security request as never settling (§8.1). */
    readonly holdSecurityRequest?: (component: string) => boolean;
    /** T3 tests only (T3-O01): alter a provider URL after it is built, before it is checked. */
    readonly providerRequestUrl?: (component: string, url: URL) => URL;
    /** T3 tests only (T3-R03): one extra dispatch on a provider lane right after the first. */
    readonly secondProviderDispatch?: (component: string) => boolean;
  };
  /**
   * T3 (V4 only): the Solana Tracker key, accepted only after the V4 profile is recognized and the
   * provider URLs are checked (§4.3). Synthetic in tests; never read from the environment here.
   */
  readonly providerCredentials?: { readonly solanaTrackerApiKey: string };
  /**
   * Stage 4c (V3 only): retrieve, evaluate and seal the LP batch and the mint account. Requires the
   * V3 limits and the scoped window semantics; selects the V3 profile label explicitly.
   */
  readonly securityRetrieval?: {
    /** Stage 4b's `componentVersions` (`CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSION_KEYS`). */
    readonly componentVersions: Readonly<Record<string, string>>;
  };
}

export interface CpmmActiveWindowCompositionResult {
  readonly kind: "CPMM_ACTIVE_WINDOW_COMPOSITION_RESULT";
  readonly version: 1;
  readonly outcome: CpmmActiveWindowOutcome;
  readonly firstFailure: { readonly phase: string; readonly code: string } | null;
  /** The accepted run's frozen result, unchanged; null for SETUP_REFUSED before the run. */
  readonly run: CpmmObservationRunResult | null;
  readonly sources: readonly CpmmActiveWindowSourceRole[];
  readonly linkedHistoryRoles: readonly CpmmActiveWindowHistoryRole[];
  readonly decision: {
    readonly captured: boolean;
    readonly decisionTimeMs: number | null;
    /** The genuine in-process snapshot (contract §4.3), or null. */
    readonly state: CpmmActiveWindowDecisionState | null;
  };
  readonly verifiedAfterCapture: CpmmActiveWindowVerifiedSection | null;
  /** Every reason eligibility is blocked (verified refusals plus RUN_NOT_SUCCEEDED), sorted. */
  readonly refusals: readonly string[];
  readonly resultBundle: {
    readonly seal: SealCpmmActiveWindowResult;
    readonly verification: CpmmActiveWindowResultVerification | null;
  } | null;
  readonly paperOnlyFlowEligible: boolean;
  readonly counts: unknown;
  readonly nonCertifications: typeof CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS;
  /** V3 only: the security role recorded in the result (Stage 4c §9.1). */
  readonly security?: CpmmActiveWindowSecurityRole;
  /** V5 only: the `RETRIEVAL` role recorded in the result (contract §9). */
  readonly retrieval?: CpmmActiveWindowRetrievalRole;
}

// ---------------------------------------------------------------------------------------------
// The composition
// ---------------------------------------------------------------------------------------------

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const COMMIT = /^[0-9a-f]{7,40}$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,51}$/;

interface Operation {
  /** The hook reached the point of calling it. */
  attempted: boolean;
  called: boolean;
  promise: Promise<CpmmHistoryOperationResult> | null;
  result: CpmmHistoryOperationResult | null;
  seal: { ok: true; dir: string; sha: string } | { ok: false; code: string } | null;
}
const operation = (): Operation => ({
  attempted: false,
  called: false,
  promise: null,
  result: null,
  seal: null,
});
const isUsageRefusal = (r: CpmmHistoryOperationResult): boolean =>
  r.inputs === null && r.ledger === null;

/** Own data properties only; no getter or proxy is touched. Null for anything else. */
function ownData(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || utilTypes.isProxy(value)) return null;
  const out: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return null;
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !("value" in d)) return null;
    out[key] = d.value as unknown;
  }
  return out;
}

/** Waits `ms` through injected timers; false when the signal aborted first (timer cleared). */
function sleep(
  timers: PaperRequestSessionTimers,
  ms: number,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    let handle: unknown = null;
    const onAbort = (): void => {
      try {
        timers.clearTimeout(handle);
      } catch {
        // The timer's own failure cannot extend anything: the wait has already ended.
      }
      resolve(false);
    };
    try {
      handle = timers.setTimeout(
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve(true);
        },
        Math.max(0, ms),
      );
    } catch {
      resolve(false);
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// --- Stage 4c module-private helpers ------------------------------------------------------------

type SecurityComponent = "LP_BATCH" | "MINT_ACCOUNT" | "RUGCHECK" | "BUNDLER";
const SECURITY_COMPONENTS: readonly SecurityComponent[] = ["LP_BATCH", "MINT_ACCOUNT"];
/** T3 (V4): the two RPC components and both providers. */
const V4_SECURITY_COMPONENTS: readonly SecurityComponent[] = [
  "LP_BATCH",
  "MINT_ACCOUNT",
  "RUGCHECK",
  "BUNDLER",
];
const PROVIDER_LANE = Object.freeze({ RUGCHECK: "RUGCHECK", BUNDLER: "SOLANA_TRACKER" } as const);
interface TrackedSecurityRequest {
  called: boolean;
  jsonRpcId: number | null;
  /** Settles when the dispatch promise settles (never, for a held request). */
  promise: Promise<void> | null;
  exchange: PaperRequestExchange | null;
  settled: boolean;
  rejected: boolean;
  held: boolean;
}
const tracked = (): TrackedSecurityRequest => ({
  called: false,
  jsonRpcId: null,
  promise: null,
  exchange: null,
  settled: false,
  rejected: false,
  held: false,
});
/** Stage 4b §6.1 (I4): rendered exactly as the verifier regenerates them. */
const cpmmLpRequestBody = (id: number, keys: readonly string[], floor: number): string =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getMultipleAccounts",
    params: [keys, { commitment: "confirmed", encoding: "base64", minContextSlot: floor }],
  });
const cpmmMintRequestBody = (id: number, mint: string): string =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getAccountInfo",
    params: [mint, { encoding: "jsonParsed", commitment: "confirmed" }],
  });
const LEDGER_ENTRY_FIELDS = [
  "seq",
  "lane",
  "owner",
  "purpose",
  "requestedIdentity",
  "jsonRpcId",
  "dispatchedAtMs",
  "completedAtMs",
  "httpStatus",
  "bodyComplete",
  "error",
] as const;
const sameEntry = (a: PaperRequestLedgerEntry, b: PaperRequestLedgerEntry): boolean =>
  LEDGER_ENTRY_FIELDS.every((f) => a[f] === b[f]);
/** A Stage 4b refusal code as a role reason: fixed characters, bounded. */
const sealRefusedReason = (code: string): string =>
  `SEAL_REFUSED:${(code.replace(/[^A-Za-z0-9_:./-]/g, "_") || "UNKNOWN").slice(0, 200)}`;

/**
 * One composition run (contract §3). Resolves with a frozen result; never rejects for a component
 * or provider failure. A setup refusal constructs nothing and writes nothing.
 */
export async function runCpmmActiveWindowComposition(
  options: CpmmActiveWindowCompositionOptions,
): Promise<CpmmActiveWindowCompositionResult> {
  const C = CPMM_ACTIVE_WINDOW_CONSTANTS;
  const setup = (code: string): CpmmActiveWindowCompositionResult =>
    deepFreezeResult({
      kind: "CPMM_ACTIVE_WINDOW_COMPOSITION_RESULT",
      version: 1,
      outcome: "SETUP_REFUSED",
      firstFailure: { phase: "SETUP", code },
      run: null,
      sources: [],
      linkedHistoryRoles: [],
      decision: { captured: false, decisionTimeMs: null, state: null },
      verifiedAfterCapture: null,
      refusals: [code],
      resultBundle: null,
      paperOnlyFlowEligible: false,
      counts: null,
      nonCertifications: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
    });

  // 0. Setup: nothing is constructed or written before these pass.
  const o = ownData(options);
  if (o === null) return setup("OPTIONS_INVALID");
  const {
    historyComponentVersions,
    testSeams,
    securityRetrieval,
    providerCredentials,
    ...runFields
  } = o;
  const versions = ownData(historyComponentVersions);
  if (
    versions === null ||
    Object.keys(versions).length !== CPMM_HISTORY_COMPONENT_VERSION_KEYS.length ||
    !CPMM_HISTORY_COMPONENT_VERSION_KEYS.every(
      (k) => typeof versions[k] === "string" && COMMIT.test(versions[k] as string),
    )
  ) {
    return setup("HISTORY_COMPONENT_VERSIONS_INVALID");
  }
  const seams = testSeams === undefined ? null : ownData(testSeams);
  if (testSeams !== undefined && seams === null) return setup("TEST_SEAMS_INVALID");
  const sealSeam = seams?.beforeObservationSeal;
  if (sealSeam !== undefined && typeof sealSeam !== "function") return setup("TEST_SEAMS_INVALID");
  const dropSeam = seams?.dropSecurityCapture;
  const holdSeam = seams?.holdSecurityRequest;
  const urlSeam = seams?.providerRequestUrl;
  const secondSeam = seams?.secondProviderDispatch;
  if (
    (dropSeam !== undefined && typeof dropSeam !== "function") ||
    (holdSeam !== undefined && typeof holdSeam !== "function") ||
    (urlSeam !== undefined && typeof urlSeam !== "function") ||
    (secondSeam !== undefined && typeof secondSeam !== "function")
  ) {
    return setup("TEST_SEAMS_INVALID");
  }
  // Stage 4c: V3 is selected only explicitly, and only with its own limits and the scoped window.
  let securityVersions: Record<string, string> | null = null;
  if (securityRetrieval !== undefined) {
    const sr = ownData(securityRetrieval);
    const sv = sr === null ? null : ownData(sr.componentVersions);
    if (
      sr === null ||
      Object.keys(sr).length !== 1 ||
      sv === null ||
      Object.keys(sv).length !== CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSION_KEYS.length ||
      !CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSION_KEYS.every(
        (k) => typeof sv[k] === "string" && COMMIT.test(sv[k] as string),
      )
    ) {
      return setup("SECURITY_COMPONENT_VERSIONS_INVALID");
    }
    securityVersions = sv as Record<string, string>;
  }
  if ("composition" in runFields) return setup("OPTIONS_INVALID");
  const windowSemantics = (runFields as unknown as CpmmObservationRunOptions).windowSemantics;
  if (windowSemantics !== undefined && windowSemantics !== CPMM_WINDOW_SCOPED_FAILURES)
    return setup("OPTIONS_INVALID:WINDOW_SEMANTICS");
  const isV3Limits = ((): boolean => {
    try {
      return (
        cpmmActiveWindowProfileSha256(runFields.limits) ===
        cpmmActiveWindowProfileSha256(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3)
      );
    } catch {
      return false;
    }
  })();
  // T3 §4.2: V4 is recognized exactly as V3 is, by the profile digest.
  const isV4Limits = ((): boolean => {
    try {
      return (
        cpmmActiveWindowProfileSha256(runFields.limits) ===
        cpmmActiveWindowProfileSha256(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4)
      );
    } catch {
      return false;
    }
  })();
  // V5 (contract §9): recognized by the profile digest, which covers `history`.
  const isV5Limits = ((): boolean => {
    try {
      return (
        cpmmActiveWindowProfileSha256(runFields.limits) ===
        cpmmActiveWindowProfileSha256(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5)
      );
    } catch {
      return false;
    }
  })();
  const historyEnabled = isV5Limits;
  const providerProfile = isV4Limits || isV5Limits;
  const securityEnabled = securityVersions !== null;
  if (providerCredentials !== undefined && !providerProfile) {
    return setup("PROVIDER_CREDENTIAL_REQUIRES_PROFILE_V4");
  }
  if (securityEnabled && !isV3Limits && !providerProfile) {
    return setup("SECURITY_REQUIRES_PROFILE_V3");
  }
  if (securityEnabled && windowSemantics !== CPMM_WINDOW_SCOPED_FAILURES) {
    return setup("SECURITY_REQUIRES_WINDOW_SEMANTICS");
  }
  if (!securityEnabled && isV3Limits) return setup("PROFILE_V3_REQUIRES_SECURITY_RETRIEVAL");
  if (!securityEnabled && isV4Limits) return setup("PROFILE_V4_REQUIRES_SECURITY_RETRIEVAL");
  if (!securityEnabled && isV5Limits) return setup("PROFILE_V5_REQUIRES_SECURITY_RETRIEVAL");
  if (isV4Limits && providerCredentials === undefined) {
    return setup("PROFILE_V4_REQUIRES_PROVIDER_CREDENTIAL");
  }
  if (isV5Limits && providerCredentials === undefined) {
    return setup("PROFILE_V5_REQUIRES_PROVIDER_CREDENTIAL");
  }
  const profileCodes = checkCpmmActiveWindowProfile(
    runFields.limits,
    securityEnabled,
    providerProfile,
    historyEnabled,
  );
  if (profileCodes.length > 0) return setup(profileCodes.join(","));
  const projectRoot = runFields.projectRoot;
  const runId = runFields.runId;
  if (typeof projectRoot !== "string" || !path.isAbsolute(projectRoot)) {
    return setup("PROJECT_ROOT_INVALID");
  }
  if (typeof runId !== "string" || !RUN_ID.test(runId)) return setup("RUN_ID_INVALID");
  const endpoints = ownData(runFields.endpoints);
  const target = ownData(runFields.target);
  const secretList = Array.isArray(runFields.secrets)
    ? [...(runFields.secrets as unknown[])]
    : null;
  if (
    endpoints === null ||
    target === null ||
    typeof endpoints.rpcUrl !== "string" ||
    typeof endpoints.streamUrl !== "string" ||
    secretList === null ||
    !secretList.every((s) => typeof s === "string")
  ) {
    return setup("OPTIONS_INVALID");
  }
  const rpcUrl = endpoints.rpcUrl;
  const streamUrl = endpoints.streamUrl;
  const secrets = secretList as string[];
  // T3 §4.3: URLs from the fixed origins, checked, and only then the key (V4 only).
  let providerRequests: {
    readonly RUGCHECK: { readonly url: string; readonly headers: Readonly<Record<string, string>> };
    readonly BUNDLER: { readonly url: string; readonly headers: Readonly<Record<string, string>> };
  } | null = null;
  if (providerProfile) {
    const mint = String(target.candidateMint);
    const checked = (component: "RUGCHECK" | "BUNDLER", origin: string): string | null => {
      try {
        let url = new URL(CPMM_PROVIDER_PATHS[component](mint), origin);
        if (typeof urlSeam === "function") {
          url = (urlSeam as (c: string, u: URL) => URL)(component, new URL(url.href));
        }
        if (
          !(url instanceof URL) ||
          url.protocol !== "https:" ||
          url.origin !== origin ||
          url.username !== "" ||
          url.password !== "" ||
          url.search !== "" ||
          url.hash !== "" ||
          url.pathname !== CPMM_PROVIDER_PATHS[component](mint)
        ) {
          return null;
        }
        return url.href;
      } catch {
        return null;
      }
    };
    const rugCheckUrl = checked("RUGCHECK", CPMM_RUGCHECK_ORIGIN);
    const bundlerUrl = checked("BUNDLER", CPMM_SOLANA_TRACKER_ORIGIN);
    if (rugCheckUrl === null || bundlerUrl === null) return setup("PROVIDER_ORIGIN_MISMATCH");
    const pc = ownData(providerCredentials);
    const key = pc?.solanaTrackerApiKey;
    if (
      pc === null ||
      Object.keys(pc).length !== 1 ||
      typeof key !== "string" ||
      key.length < CPMM_MIN_SECRET_CHARS ||
      key.length > CPMM_PROVIDER_CREDENTIAL_MAX_CHARS ||
      !PROVIDER_KEY.test(key)
    ) {
      return setup("PROVIDER_CREDENTIAL_INVALID");
    }
    // Redacted everywhere from here on: the run, the sealers and the residue scans.
    secrets.push(key);
    providerRequests = Object.freeze({
      RUGCHECK: Object.freeze({
        url: rugCheckUrl,
        headers: Object.freeze({ Accept: "application/json" }),
      }),
      BUNDLER: Object.freeze({
        url: bundlerUrl,
        headers: Object.freeze({ Accept: "application/json", "x-api-key": key }),
      }),
    });
  }
  const providersEnabled = providerRequests !== null;
  const activeComponents = providersEnabled ? V4_SECURITY_COMPONENTS : SECURITY_COMPONENTS;
  const componentOfPurpose = new Map<string, SecurityComponent>(
    activeComponents.map((c) => [CPMM_SECURITY_PURPOSES[c], c]),
  );
  const limits = runFields.limits as CpmmObservationRunLimits;
  const bootstrapId = `${runId}-bootstrap`;
  const enumerationId = `${runId}-enumeration`;
  const securityId = `${runId}-security`;
  const retrievalId = `${runId}-retrieval`;
  for (const [name, dir] of [
    ["BOOTSTRAP", path.join(projectRoot, ...CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS, bootstrapId)],
    ["ENUMERATION", path.join(projectRoot, ...CPMM_HISTORY_EVIDENCE_ROOT_SEGMENTS, enumerationId)],
    ["RESULT", path.join(projectRoot, ...CPMM_ACTIVE_WINDOW_RESULT_ROOT_SEGMENTS, runId)],
    ...(securityEnabled
      ? ([
          ["SECURITY", path.join(projectRoot, ...CPMM_SECURITY_EVIDENCE_ROOT_SEGMENTS, securityId)],
        ] as const)
      : []),
    ...(historyEnabled
      ? ([
          [
            "RETRIEVAL",
            path.join(projectRoot, ...CPMM_HISTORY_RETRIEVAL_ROOT_SEGMENTS, retrievalId),
          ],
        ] as const)
      : []),
  ] as const) {
    if (existsSync(dir)) return setup(`OUTPUT_EXISTS:${name}`);
  }
  const signal = runFields.signal as AbortSignal | undefined;
  const credentials = { urls: [rpcUrl, streamUrl], additional: [...secrets] };
  const analysisSecrets = [rpcUrl, ...secrets];

  // Composition state. The capture latch closes when the during hook settles or is aborted.
  const st = {
    session: null as PaperRequestSession | null,
    collector: null as CpmmWitnessedHistoryCollector | null,
    acquisitionDir: null as string | null,
    bootstrap: operation(),
    enumeration: operation(),
    anchored: false,
    captureOpen: true,
    snapshot: null as CpmmActiveWindowDecisionState | null,
    captureRefusal: null as string | null,
    duringEnd: null as string | null,
    tAckMs: null as number | null,
    enumerationStartMs: null as number | null,
    linked: [] as CpmmActiveWindowHistoryRole[],
    sealHookReturned: false,
    /** V5 only: built once the bootstrap anchors (contract §3). */
    scheduler: null as CpmmHistoryRetrievalScheduler | null,
    schedulerNotBuilt: null as string | null,
  };

  const track = (op: Operation, p: Promise<CpmmHistoryOperationResult>): void => {
    op.called = true;
    op.promise = p;
    p.then(
      (r) => {
        op.result = r;
      },
      () => undefined,
    );
  };

  // --- Stage 4c: the private security retrieval (V3 only) -------------------------------------
  const poolAddress = String(target.poolAddress);
  const candidateMint = String(target.candidateMint);
  const sec = {
    /** The helper ran (enumeration usable): the security phase was reached. */
    reached: false,
    /** Closed after the settle wait: late settlements and observations are discarded. */
    closed: false,
    queue: new AbortController(),
    lpKeys: null as readonly [string, string, string, string] | null,
    lpNotRequested: null as string | null,
    floor: null as number | null,
    tracked: {
      LP_BATCH: tracked(),
      MINT_ACCOUNT: tracked(),
      RUGCHECK: tracked(),
      BUNDLER: tracked(),
    } as Record<SecurityComponent, TrackedSecurityRequest>,
    captures: new Map<number, CpmmSecurityRawExchange>(),
    observerFailures: [] as string[],
    settleWait: null as { waited: boolean; boundReached: boolean } | null,
  };
  const securityObserve = (e: PaperRequestExchangeEvidence): void => {
    if (sec.closed) return;
    const entry = e.entry;
    if (entry.owner !== "SECURITY") return;
    const component = componentOfPurpose.get(entry.purpose);
    if (component === undefined) return;
    if (typeof dropSeam === "function" && (dropSeam as (c: string) => boolean)(component)) {
      sec.observerFailures.push(`CAPTURE_DROPPED:${component}`);
      return;
    }
    const captured = captureCpmmSecurityExchange(component, e);
    if (!captured.ok) {
      sec.observerFailures.push(`${component}:${captured.code}`);
      return;
    }
    if (sec.captures.has(entry.seq)) {
      sec.observerFailures.push(`${component}:DUPLICATE_SEQ`);
      return;
    }
    sec.captures.set(entry.seq, captured.exchange);
  };
  /**
   * §3.2: the calls made in order, none awaited; the queue signal is a wait signal only. T3 §4.1
   * (V4): the two provider calls follow on their own lanes, owner SECURITY, one attempt each.
   */
  const startSecurity = (session: PaperRequestSession, floor: number): void => {
    sec.reached = true;
    sec.floor = floor;
    const call = (
      component: SecurityComponent,
      identity: string,
      body: ((id: number) => string) | null,
    ) => {
      const t = sec.tracked[component];
      t.called = true;
      let p: Promise<PaperRequestExchange>;
      if (body !== null) {
        // Caller-assigned and explicit: the session records the id it is given.
        const id = session.nextJsonRpcId();
        t.jsonRpcId = id;
        p = session.dispatch({
          lane: "SOLANA_RPC",
          owner: "SECURITY",
          purpose: CPMM_SECURITY_PURPOSES[component],
          requestedIdentity: identity,
          url: rpcUrl,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: body(id),
          jsonRpcId: id,
          waitSignals: [sec.queue.signal],
        });
      } else {
        const provider = component as "RUGCHECK" | "BUNDLER";
        const request = providerRequests![provider];
        const dispatchProvider = () =>
          session.dispatch({
            lane: PROVIDER_LANE[provider],
            owner: "SECURITY",
            purpose: CPMM_SECURITY_PURPOSES[provider],
            requestedIdentity: identity,
            url: request.url,
            method: "GET",
            headers: { ...request.headers },
            waitSignals: [sec.queue.signal],
          });
        p = dispatchProvider();
        // T3-R03 (tests only): a second dispatch on the same lane is refused by its ceiling.
        if (typeof secondSeam === "function" && (secondSeam as (c: string) => boolean)(provider)) {
          const second = dispatchProvider();
          second.then(
            (x) => {
              if (!x.dispatched) sec.observerFailures.push(`SECOND_DISPATCH_REFUSED:${x.error}`);
              else sec.observerFailures.push(`SECOND_DISPATCH_SENT:${provider}`);
            },
            () => sec.observerFailures.push(`SECOND_DISPATCH_REJECTED:${provider}`),
          );
        }
      }
      const held =
        typeof holdSeam === "function" && (holdSeam as (c: string) => boolean)(component) === true;
      t.held = held;
      // A held request (tests only) is treated as never settling; the dispatch itself still runs.
      t.promise = held
        ? new Promise<void>(() => undefined)
        : p.then(
            () => undefined,
            () => undefined,
          );
      p.then(
        (x) => {
          if (sec.closed) return;
          t.exchange = x;
          if (!held) t.settled = true;
        },
        () => {
          if (sec.closed) return;
          t.rejected = true;
          if (!held) t.settled = true;
        },
      );
    };
    if (sec.lpKeys !== null) {
      const keys = sec.lpKeys;
      call("LP_BATCH", poolAddress, (id) => cpmmLpRequestBody(id, keys, floor));
    }
    call("MINT_ACCOUNT", candidateMint, (id) => cpmmMintRequestBody(id, candidateMint));
    if (providersEnabled) {
      call("RUGCHECK", candidateMint, null);
      call("BUNDLER", candidateMint, null);
    }
  };
  const securitySettled = (): boolean =>
    activeComponents.every((c) => !sec.tracked[c].called || sec.tracked[c].settled);

  const sessionLimits = {
    lifetimeMs: limits.session.lifetimeMs,
    maxHttpAttempts: limits.session.maxHttpAttempts,
    requestTimeoutMs: limits.session.requestTimeoutMs,
    solanaRpc: { ...limits.session.lanes.SOLANA_RPC },
  };
  /** Seals a settled, started operation exactly once (§7.2). */
  const sealOperation = (role: CpmmActiveWindowHistoryRole, stopReason: string | null): void => {
    const op = role === "BOOTSTRAP" ? st.bootstrap : st.enumeration;
    const r = op.result;
    if (op.seal !== null || r === null || isUsageRefusal(r) || st.acquisitionDir === null) return;
    const b = st.bootstrap;
    const needsBootstrap = role === "ENUMERATION" && r.inputs?.anchor?.source === "BOOTSTRAP_PAGE";
    const sealed = sealCpmmHistoryEvidence({
      projectRoot,
      bundleId: role === "BOOTSTRAP" ? bootstrapId : enumerationId,
      operation: role,
      result: r,
      acquisitionDir: st.acquisitionDir,
      sessionLimits,
      componentVersions: { ...(versions as Record<string, string>) },
      stopReasonAfterDecision: stopReason,
      credentials: { urls: [...credentials.urls], additional: [...credentials.additional] },
      ...(needsBootstrap && b.seal?.ok === true && b.result !== null
        ? { bootstrap: { dir: b.seal.dir, result: b.result } }
        : {}),
    });
    op.seal = sealed.ok
      ? { ok: true, dir: sealed.outDir, sha: sealed.manifestSha256 }
      : { ok: false, code: `${sealed.status}:${sealed.code}` };
  };

  // --- the hooks ---------------------------------------------------------------------------

  const beforeObservation = async (
    ctx: CpmmRunBeforeObservationContext,
  ): Promise<"OBSERVE" | "STOP"> => {
    st.session = ctx.session;
    st.acquisitionDir = ctx.acquisition.outDir;
    st.bootstrap.attempted = true;
    const collector = new CpmmWitnessedHistoryCollector({
      session: ctx.session,
      rpcUrl,
      binding: {
        poolAddress: String(target.poolAddress),
        candidateMint: String(target.candidateMint),
      },
      pool: ctx.acquisition.adapted,
      acquisitionContextSlot: ctx.acquisition.poolAccountSlot,
      timers: ctx.timers,
    });
    st.collector = collector;
    if (securityEnabled) {
      // §4.1: the vaults from the run's own adapter-validated acquisition, the LP mint derived.
      const pool = ctx.acquisition.adapted;
      try {
        const [lpMint] = await PublicKey.findProgramAddress(
          [Buffer.from(CPMM_LP_MINT_SEED_PINNED), new PublicKey(poolAddress).toBytes()],
          new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
        );
        const base0 = pool.orientation === "TOKEN_0_BASE_WSOL_QUOTE";
        const vault0 = base0 ? pool.baseVaultAddress : pool.quoteVaultAddress;
        const vault1 = base0 ? pool.quoteVaultAddress : pool.baseVaultAddress;
        if (typeof vault0 !== "string" || typeof vault1 !== "string") throw new Error("VAULTS");
        sec.lpKeys = [poolAddress, vault0, vault1, lpMint.toBase58()];
      } catch {
        sec.lpNotRequested = "LP_MINT_DERIVATION_FAILED";
      }
      // One registered observer: the collector first, then the security capture, always both.
      // V5: then the history scheduler, each step wrapped so one throw cannot skip the next.
      ctx.registerExchangeObserver(
        historyEnabled
          ? (e) => {
              try {
                collector.onExchangeComplete(e);
              } finally {
                try {
                  securityObserve(e);
                } finally {
                  st.scheduler?.observe(e);
                }
              }
            }
          : (e) => {
              try {
                collector.onExchangeComplete(e);
              } finally {
                securityObserve(e);
              }
            },
      );
    } else {
      // Registered before the first history dispatch; the collector claims only its own seqs.
      ctx.registerExchangeObserver(collector.onExchangeComplete);
    }
    const p = collector.bootstrap({ signal: ctx.signal });
    track(st.bootstrap, p);
    const r = await p;
    const a = r.bootstrap?.anchor ?? null;
    st.anchored =
      r.failures.length === 0 &&
      r.bootstrap?.outcome === "BOOTSTRAP_ANCHOR" &&
      a !== null &&
      a.source === "BOOTSTRAP_PAGE";
    // V5 (contract §3): the history set and `H` from the anchored bootstrap page, before the
    // subscription and before the adapter exists (S2).
    if (historyEnabled && st.anchored && a !== null && a.source === "BOOTSTRAP_PAGE") {
      const x = r.exchanges.find((e) => e.entry.seq === a.bootstrapSeq);
      const completedAtMs = r.bootstrap?.completedAtMs ?? null;
      const page =
        x === undefined || x.body === null || !isInt(x.entry.jsonRpcId)
          ? null
          : analyzePoolActivityResponse(x.body, x.entry.jsonRpcId);
      if (page === null || page.kind !== "PAGE" || !isInt(completedAtMs)) {
        st.schedulerNotBuilt = "BOOTSTRAP_PAGE_UNREADABLE";
      } else {
        const v5 = limits as CpmmActiveWindowV5Limits;
        st.scheduler = new CpmmHistoryRetrievalScheduler({
          session: ctx.session,
          rpcUrl,
          timers: ctx.timers,
          limits: v5.history,
          set: cpmmHistoryRetrievalSet(page.page.records, completedAtMs, v5.history),
          trackerCapacityTotal: limits.adapter.maxTrackedSignatures,
          maxSupportedTransactionVersion:
            CPMM_RUN_TRANSACTION_REQUEST.maxSupportedTransactionVersion,
          bootstrapSeq: a.bootstrapSeq,
        });
      }
    }
    return st.anchored ? "OBSERVE" : "STOP";
  };

  const capture = (
    ctx: CpmmRunDuringObservationContext,
    er: CpmmHistoryOperationResult,
    kind: "READY" | "FRESHNESS_DEADLINE",
    polls: number,
  ): void => {
    if (!st.captureOpen || ctx.signal.aborted) {
      st.captureRefusal = "HOOK_SETTLED";
      return;
    }
    // One guarded clock read, then the snapshot synchronously: no await in between.
    const D = ctx.session.now();
    // Stage 4c §3.4: nothing queued for security may dispatch after D.
    sec.queue.abort();
    if (ctx.clockFailed() || !isInt(D) || D <= 0) {
      st.captureRefusal = "CLOCK_FAILURE";
      return;
    }
    if (!st.captureOpen || ctx.signal.aborted) {
      st.captureRefusal = "HOOK_SETTLED";
      return;
    }
    const report = ctx.collector.epochReport(ctx.epoch);
    if (report === null || report.state !== "OPEN" || report.subscription !== "ACKNOWLEDGED") {
      st.captureRefusal = "EPOCH_NOT_OPEN";
      return;
    }
    const ownerAtD = ctx.ownerStatus();
    if (ownerAtD.settled || ownerAtD.intakeStopped || ownerAtD.terminalCause !== null) {
      st.captureRefusal = "EPOCH_NOT_OPEN";
      return;
    }
    const length = ctx.session.getLedgerLength();
    const entries = ctx.session.getLedgerSince(ctx.observationLedgerStart);
    const records = ctx.ledger
      .records()
      .filter((r) => r.epoch === ctx.epoch)
      .map((r) => ({
        signature: r.signature,
        epoch: r.epoch,
        hostReceivedAtMs: r.hostReceivedAtMs,
        disposition: r.disposition,
        ingestionStatus: r.ingestion.status,
        verifiedSlot: r.verifiedSlot,
        verifiedBlockTimeSec: r.verifiedBlockTimeSec,
      }));
    const epochEntry = ctx.ledger.epochs().find((e) => e.epoch === ctx.epoch) ?? null;
    const cutoff = er.evidence?.cutoff ?? null;
    const anchor = er.inputs?.anchor ?? null;
    const pending =
      ownerAtD.queued > 0 ||
      ownerAtD.activeOutstanding > 0 ||
      records.some((r) => r.disposition === "PENDING");
    const state = deepFreeze(
      clone({
        kind: "CPMM_ACTIVE_WINDOW_DECISION_STATE" as const,
        ...(ownerAtD.queueEnabled
          ? {
              version: historyEnabled ? (3 as const) : (2 as const),
              ...(historyEnabled ? { history: st.scheduler?.counters() ?? null } : {}),
              ownerQueue: {
                outstandingAtDecision: ownerAtD.activeOutstanding,
                queuedAtDecision: ownerAtD.queued,
                enqueuedAsOfDecision: ownerAtD.enqueued,
                directStartsAsOfDecision: ownerAtD.directStarts,
                dequeuedAsOfDecision: ownerAtD.dequeued,
                lastTransitionSeqAsOfDecision: ownerAtD.transitionsObserved,
                transitionsTruncatedAtDecision: ownerAtD.transitionsTruncated,
                transitionPrefixAsOfDecision: ownerAtD.transitionPrefix,
              },
            }
          : { version: 1 as const }),
        decisionTimeMs: D,
        observationLedgerStart: ctx.observationLedgerStart,
        sessionLedgerLength: length,
        sessionEntries: entries.map((e) => ({ ...e })),
        ledgerRecords: records,
        ledgerCounters: { ...ctx.ledger.counters() },
        ledgerEpoch: epochEntry === null ? null : { ...epochEntry },
        collectorEpoch: {
          subscription: report.subscription,
          acknowledgedAtMs: report.acknowledgedAtMs,
          state: report.state,
          closedAtMs: report.closedAtMs,
        },
        enumeration: {
          decidedAtMs: er.decidedAtMs,
          usable: er.usable,
          outcome: er.outcome,
          cutoff:
            cutoff === null
              ? null
              : {
                  slot: cutoff.slot,
                  blockTimeSec: cutoff.blockTimeSec,
                  retrievedAtMs: cutoff.retrievedAtMs,
                },
          anchorSeq:
            anchor !== null && anchor.source === "BOOTSTRAP_PAGE" ? anchor.bootstrapSeq : null,
        },
        readiness: { kind: pending ? ("FRESHNESS_DEADLINE" as const) : kind, polls },
      }),
    ) as CpmmActiveWindowDecisionState;
    DECISION_STATES.add(state);
    st.snapshot = state;
  };

  const duringObservation = async (ctx: CpmmRunDuringObservationContext): Promise<void> => {
    const { signal, timers, session } = ctx;
    const end = (reason: string): void => {
      st.duringEnd ??= reason;
    };
    try {
      // Phase 4: the acknowledgement, then sufficient observation history.
      for (;;) {
        if (signal.aborted) return end("SIGNAL_ABORTED");
        const r = ctx.collector.epochReport(ctx.epoch);
        if (r !== null && r.subscription === "ACKNOWLEDGED" && isInt(r.acknowledgedAtMs)) {
          st.tAckMs = r.acknowledgedAtMs;
          break;
        }
        if (
          r !== null &&
          (r.state === "CLOSED" ||
            r.subscription === "REJECTED" ||
            r.subscription === "MALFORMED_RESPONSE")
        ) {
          return end("SUBSCRIPTION_NOT_ACKNOWLEDGED");
        }
        if (!(await sleep(timers, C.decisionPollMs, signal))) return end("SIGNAL_ABORTED");
      }
      const E = st.tAckMs + C.windowMs + C.warmUpMarginMs;
      const latest =
        ctx.nominalEndMs - C.postDecisionMarginMs - C.maxDecisionAgeMs - C.enumerationMs;
      if (E > latest) return end("INSUFFICIENT_OBSERVATION_REMAINING");
      // V5 (contract §4.1): history starts at the acknowledgement; not awaited.
      st.scheduler?.start({
        tAckMs: st.tAckMs,
        enumerationAtMs: E,
        tracker: { ownerStatus: () => ctx.ownerStatus(), records: () => ctx.ledger.records() },
      });
      const wait = E - session.now();
      if (wait > 0 && !(await sleep(timers, wait, signal))) return end("SIGNAL_ABORTED");
      if (signal.aborted) return end("SIGNAL_ABORTED");
      // Phase 5: one enumeration, anchored on the bootstrap page.
      const anchor = st.bootstrap.result?.bootstrap?.anchor;
      if (st.collector === null || anchor === null || anchor === undefined) return end("NO_ANCHOR");
      // V5 (contract §6): the close runs in the step that submits the enumeration, just before it.
      st.scheduler?.close("ENUMERATION_START");
      const startedAt = session.now();
      st.enumerationStartMs = startedAt;
      st.enumeration.attempted = true;
      const p = st.collector.enumerate({
        anchor,
        deadlineMs: Math.min(
          startedAt + C.enumerationMs,
          ctx.nominalEndMs - C.postDecisionMarginMs,
        ),
        signal,
      });
      track(st.enumeration, p);
      const er = await p;
      const cutoff = er.evidence?.cutoff ?? null;
      if (!er.usable || cutoff === null) return end("ENUMERATION_NOT_USABLE");
      // Stage 4c §3.2: the two tracked requests, before the first readiness poll.
      if (securityEnabled && !signal.aborted) startSecurity(session, cutoff.slot);
      // Phase 6: readiness, bounded by the freshness deadline; never extended.
      const freshness = cutoff.retrievedAtMs + C.maxDecisionAgeMs;
      let polls = 0;
      for (;;) {
        if (signal.aborted || !st.captureOpen) return end("SIGNAL_ABORTED");
        polls++;
        const t = session.now();
        const owner = ctx.ownerStatus();
        const ready =
          owner.activeOutstanding === 0 &&
          owner.queued === 0 &&
          !ctx.ledger.records().some((r) => r.epoch === ctx.epoch && r.disposition === "PENDING") &&
          securitySettled();
        if (ready || t >= freshness) {
          capture(ctx, er, ready ? "READY" : "FRESHNESS_DEADLINE", polls);
          return;
        }
        if (!(await sleep(timers, Math.min(C.decisionPollMs, freshness - t), signal))) {
          return end("SIGNAL_ABORTED");
        }
      }
    } finally {
      // Late completion can never capture: the latch closes when this hook settles.
      st.captureOpen = false;
      sec.queue.abort();
      // V5: or when the observation hook ends, whichever is first.
      st.scheduler?.close(st.duringEnd ?? "OBSERVATION_HOOK_ENDED");
    }
  };

  const beforeObservationSeal = (ctx: {
    readonly sessionStopReason: string | null;
  }): CpmmRunHistoryDirs | null => {
    if (typeof sealSeam === "function") (sealSeam as () => void)();
    sealOperation("BOOTSTRAP", ctx.sessionStopReason);
    sealOperation("ENUMERATION", ctx.sessionStopReason);
    const dirs: { bootstrap?: string; enumeration?: string } = {};
    const linked: CpmmActiveWindowHistoryRole[] = [];
    if (st.bootstrap.seal?.ok === true) {
      dirs.bootstrap = st.bootstrap.seal.dir;
      linked.push("BOOTSTRAP");
    }
    if (st.enumeration.seal?.ok === true) {
      dirs.enumeration = st.enumeration.seal.dir;
      linked.push("ENUMERATION");
    }
    st.linked = linked;
    st.sealHookReturned = true;
    return linked.length === 0 ? null : dirs;
  };

  // 1–8. The accepted run core, with the bounded composition hooks.
  const run = await runCpmmPoolObservation({
    ...(runFields as unknown as CpmmObservationRunOptions),
    // T3: the key joins the run's secrets so every observation file and scan redacts it.
    ...(providersEnabled ? { secrets: [...secrets] } : {}),
    // V5 (IR-4): the run core validates V4's exact keys; `history` never reaches it.
    ...(historyEnabled ? { limits: cpmmActiveWindowRunLimits(limits) } : {}),
    composition: {
      beforeObservation,
      duringObservation,
      beforeObservationSeal,
      ...(providersEnabled ? { providerLanes: CPMM_RUN_REVIEWED_PROVIDER_LANES.id } : {}),
      // V5 (S2): `22 − H`, read once before the adapter exists; the configured value without H.
      ...(historyEnabled
        ? {
            trackerCapacity: () => st.scheduler?.capacity() ?? limits.adapter.maxTrackedSignatures,
          }
        : {}),
    },
  });
  st.captureOpen = false;
  if (run.firstFailure?.stage === "SETUP") return setup(run.firstFailure.code);
  const timers = runFields.timers as PaperRequestSessionTimers;

  // The bounded post-run wait for started operations that have not settled (§8.3).
  for (const op of [st.bootstrap, st.enumeration]) {
    if (op.promise === null || op.result !== null) continue;
    const controller = new AbortController();
    const settled = await Promise.race([
      op.promise.then(
        () => true,
        () => true,
      ),
      sleep(timers, C.postRunSettleMs, controller.signal).then(() => false),
    ]);
    controller.abort();
    if (settled) await Promise.resolve();
  }
  // Started operations the run never sealed (no observation seal reached): sealed now, once.
  const stopReason = st.session === null ? null : st.session.getStopReason();
  sealOperation("BOOTSTRAP", stopReason);
  sealOperation("ENUMERATION", stopReason);

  // The source-role table (§7.2).
  const rel = (dir: string): string => cpmmActiveWindowRelativeDir(projectRoot, dir);

  // V5 (contract §9): the RETRIEVAL bundle, sealed once after the close, also with no dispatch.
  let retrievalRole: CpmmActiveWindowRetrievalRole | null = null;
  let retrievalDir: string | null = null;
  if (historyEnabled) {
    const sch = st.scheduler;
    if (sch === null) {
      retrievalRole = {
        role: "RETRIEVAL",
        status: "ABSENT",
        reason: st.schedulerNotBuilt ?? "NOT_REACHED",
      };
    } else {
      sch.close("RUN_ENDED");
      const controller = new AbortController();
      await Promise.race([
        sch.settled(),
        sleep(timers, C.postRunSettleMs, controller.signal).then(() => undefined),
      ]);
      controller.abort();
      await Promise.resolve();
      const sealed = sealCpmmHistoryRetrievalEvidence({
        projectRoot,
        bundleId: retrievalId,
        runId,
        schedulerRecord: sch.record(),
        exchanges: sch.capturedExchanges(),
        credentials: { urls: [...credentials.urls], additional: [...credentials.additional] },
      });
      if (sealed.ok) {
        retrievalDir = sealed.outDir;
        retrievalRole = {
          role: "RETRIEVAL",
          status: "PRESENT",
          relativeDir: rel(sealed.outDir),
          manifestSha256: sealed.manifestSha256,
          bundleId: retrievalId,
          schedulerRecordSha256: sealed.schedulerSha256,
        };
      } else {
        retrievalRole = {
          role: "RETRIEVAL",
          status: "ABSENT",
          reason: sealRefusedReason(sealed.code),
        };
      }
    }
  }

  // Stage 4c §8: the bounded settle wait, one frozen snapshot, Stage 4a at D, the seal.
  let securityRole: CpmmActiveWindowSecurityRole | null = null;
  let securityDir: string | null = null;
  const securityRecord: Record<string, unknown> = {};
  if (securityEnabled) {
    sec.queue.abort();
    const S = CPMM_ACTIVE_WINDOW_SECURITY_CONSTANTS;
    const waiting = activeComponents
      .map((c) => sec.tracked[c])
      .filter((t) => t.called && !t.settled && t.promise !== null);
    sec.settleWait = { waited: waiting.length > 0, boundReached: false };
    if (waiting.length > 0) {
      const controller = new AbortController();
      const settledAll = await Promise.race([
        Promise.all(waiting.map((t) => t.promise)).then(() => true),
        sleep(timers, S.settleMs, controller.signal).then(() => false),
      ]);
      controller.abort();
      sec.settleWait.boundReached = !settledAll;
      // Let the settlement handlers registered at dispatch run before the record closes.
      await Promise.resolve();
    }
    sec.closed = true;
    const unresolved = activeComponents.find(
      (c) => sec.tracked[c].called && !sec.tracked[c].settled,
    );
    const D0 = st.snapshot?.decisionTimeMs ?? null;
    const evaluation: Record<string, unknown> = { attempted: false };
    const slots: Partial<Record<SecurityComponent, Record<string, unknown>>> = {};
    let reason: string | null = null;
    if (!sec.reached) reason = "RUN_STOPPED_BEFORE_SECURITY";
    else if (D0 === null || sec.floor === null) reason = "DECISION_NOT_CAPTURED";
    else if (unresolved !== undefined) reason = `SECURITY_CALL_UNRESOLVED:${unresolved}`;
    let ledger: PaperRequestLedgerEntry[] = [];
    const evidence: Record<SecurityComponent, CpmmSecurityComponentSlot | null> = {
      LP_BATCH: null,
      MINT_ACCOUNT: null,
      RUGCHECK: null,
      BUNDLER: null,
    };
    if (reason === null && st.session !== null) {
      // §8.2: read once and frozen; nothing is re-read.
      ledger = deepFreeze(clone(st.session.getLedgerSince(0))) as PaperRequestLedgerEntry[];
      const claimed = new Set<number>();
      for (const c of activeComponents) {
        const t = sec.tracked[c];
        const rows = ledger.filter(
          (e) => e.owner === "SECURITY" && e.purpose === CPMM_SECURITY_PURPOSES[c],
        );
        if (rows.length > 1) {
          reason ??= `OBSERVER_EVIDENCE_MISMATCH:${c}`;
          continue;
        }
        const row = rows[0];
        if (row !== undefined) {
          claimed.add(row.seq);
          const captured = sec.captures.get(row.seq);
          if (captured === undefined) {
            reason ??= `OBSERVER_EVIDENCE_MISSING:${c}`;
          } else if (captured.component !== c || !sameEntry(captured.entry, row)) {
            reason ??= `OBSERVER_EVIDENCE_MISMATCH:${c}`;
          } else {
            evidence[c] = captured;
            slots[c] = { slot: "EXCHANGE", seq: row.seq };
          }
        } else if (t.called) {
          evidence[c] = { absent: "DECLINED" };
          slots[c] = {
            slot: "DECLINED",
            refusal: `SECURITY_NOT_DISPATCHED_BY_D:${t.exchange?.error ?? "UNKNOWN"}`,
          };
        } else {
          evidence[c] = { absent: "NOT_REQUESTED" };
          slots[c] = { slot: "NOT_REQUESTED", code: sec.lpNotRequested };
        }
      }
      for (const [seq, captured] of sec.captures) {
        if (!claimed.has(seq)) reason ??= `OBSERVER_EVIDENCE_MISMATCH:${captured.component}`;
      }
    }
    if (reason === null && D0 !== null && sec.floor !== null) {
      const raw = deepFreeze({
        lp: evidence.LP_BATCH as CpmmSecurityComponentSlot,
        mintAccount: evidence.MINT_ACCOUNT as CpmmSecurityComponentSlot,
        rugCheck: providersEnabled
          ? (evidence.RUGCHECK as CpmmSecurityComponentSlot)
          : { absent: "NOT_REQUESTED" as const },
        bundler: providersEnabled
          ? (evidence.BUNDLER as CpmmSecurityComponentSlot)
          : { absent: "NOT_REQUESTED" as const },
      });
      const securityTarget = { poolAddress, candidateMint };
      // T3 §7.2 (V4): completion bound to the ledger captured at D, from the decision state.
      const captureLedger = providersEnabled
        ? (st.snapshot!.sessionEntries as unknown as PaperRequestLedgerEntry[])
            .filter((e) => e.owner === "SECURITY")
            .map((e) => ({ ...e }))
        : null;
      const t3 =
        captureLedger === null
          ? {}
          : {
              requirementPolicy: CPMM_T3_REQUIREMENT_POLICY_V1,
              captureLedger,
              // T3 revision 4: the provider-response detection policy, sealing schema 3.
              responseDetectionPolicy: CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1,
            };
      const built = buildCpmmSecurityEvaluationInput({
        target: securityTarget,
        decisionTimeMs: D0,
        minimumContextSlot: sec.floor,
        evidence: raw,
        ...(captureLedger === null
          ? {}
          : {
              requirementPolicy: CPMM_T3_REQUIREMENT_POLICY_V1,
              captureLedger: captureLedger.map(projectCpmmSecurityCaptureEntry),
            }),
      });
      let runtimeResult: SealCpmmSecurityEvidenceInput["runtimeResult"] = null;
      evaluation.attempted = true;
      if (built.ok) {
        evaluation.preconditions = { ...built.preconditions };
        try {
          runtimeResult = await evaluateCpmmPaperSecurityContext(built.params);
          evaluation.status = runtimeResult.status;
        } catch {
          evaluation.outcome = "EVALUATION_THREW";
        }
      } else {
        evaluation.builderRefusal = built.code;
      }
      const sessionLanes = cpmmActiveWindowSessionLanes(limits);
      const sealed =
        sessionLanes === null
          ? ({ ok: false, code: "SESSION_LANES_INVALID" } as const)
          : sealCpmmSecurityEvidence({
              projectRoot,
              bundleId: securityId,
              target: securityTarget,
              decisionTimeMs: D0,
              minimumContextSlot: sec.floor,
              sessionLanes,
              componentVersions: {
                ...(securityVersions as Record<string, string>),
              } as SealCpmmSecurityEvidenceInput["componentVersions"],
              evidence: raw,
              ledger,
              runtimeResult,
              credentials: { urls: [...credentials.urls], additional: [...credentials.additional] },
              ...t3,
            });
      if (sealed.ok) {
        securityDir = sealed.outDir;
        securityRole = {
          role: "SECURITY",
          status: "PRESENT",
          relativeDir: rel(sealed.outDir),
          manifestSha256: sealed.manifestSha256,
          bundleId: securityId,
          profileLabel: historyEnabled
            ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL
            : providersEnabled
              ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL
              : PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL,
          profileSha256: cpmmActiveWindowProfileSha256(limits),
          sessionLanesSha256: cpmmActiveWindowSessionLanesSha256(sessionLanes),
        };
      } else {
        reason = sealRefusedReason(sealed.code);
      }
    }
    securityRole ??= {
      role: "SECURITY",
      status: "ABSENT",
      reason: reason ?? "DECISION_NOT_CAPTURED",
    };
    Object.assign(securityRecord, {
      role: securityRole,
      floor: sec.floor,
      lpRequest: sec.lpNotRequested === null ? "DERIVED" : sec.lpNotRequested,
      requests: Object.fromEntries(
        activeComponents.map((c) => {
          const t = sec.tracked[c];
          return [
            c,
            {
              called: t.called,
              jsonRpcId: t.jsonRpcId,
              settled: t.settled,
              dispatched: t.exchange?.dispatched ?? null,
              seq: t.exchange?.entry?.seq ?? null,
              refusal:
                t.exchange !== null && !t.exchange.dispatched ? (t.exchange.error ?? null) : null,
              slot: slots[c] ?? null,
            },
          ];
        }),
      ),
      settleWait: { boundMs: S.settleMs, ...sec.settleWait },
      observerFailures: [...sec.observerFailures],
      evaluation,
    });
  }
  const historyRole = (
    role: CpmmActiveWindowHistoryRole,
    op: Operation,
  ): CpmmActiveWindowSourceRole => {
    if (op.seal?.ok === true) {
      return {
        role,
        status: "PRESENT",
        relativeDir: rel(op.seal.dir),
        manifestSha256: op.seal.sha,
      };
    }
    let reason: CpmmActiveWindowAbsenceReason;
    if (op.seal !== null) reason = "SEAL_FAILED";
    else if (!op.attempted) reason = "NOT_REACHED";
    else if (!op.called || (op.result !== null && isUsageRefusal(op.result))) {
      reason = "OPERATION_NOT_STARTED";
    } else reason = "NOT_PRODUCED";
    return { role, status: "ABSENT", reason };
  };
  const aSeal = run.acquisitionEvidence.seal;
  const oSeal = run.observationEvidence.seal;
  const sources: CpmmActiveWindowSourceRole[] = [
    aSeal === null
      ? { role: "ACQUISITION", status: "ABSENT", reason: "NOT_REACHED" }
      : aSeal.ok
        ? {
            role: "ACQUISITION",
            status: "PRESENT",
            relativeDir: rel(aSeal.outDir),
            manifestSha256: aSeal.manifestSha256,
          }
        : { role: "ACQUISITION", status: "ABSENT", reason: "SEAL_FAILED" },
    historyRole("BOOTSTRAP", st.bootstrap),
    historyRole("ENUMERATION", st.enumeration),
    oSeal === null
      ? {
          role: "OBSERVATION",
          status: "ABSENT",
          reason: run.observation.started ? "NOT_PRODUCED" : "NOT_REACHED",
        }
      : oSeal.ok
        ? {
            role: "OBSERVATION",
            status: "PRESENT",
            relativeDir: rel(oSeal.outDir),
            manifestSha256: oSeal.manifestSha256,
          }
        : { role: "OBSERVATION", status: "ABSENT", reason: "SEAL_FAILED" },
  ];
  // The observation links exactly the roles the seal hook returned, and only when it was sealed
  // with them (a throwing hook leaves a valid, unlinked schema 3 bundle).
  const observationLinked = oSeal !== null && oSeal.ok && st.sealHookReturned;
  const linkedHistoryRoles: CpmmActiveWindowHistoryRole[] = observationLinked ? [...st.linked] : [];

  // Verification after capture (§7.3, §7.4), from the sealed sources only.
  const dirs: Partial<Record<(typeof sources)[number]["role"], string>> = {};
  if (aSeal?.ok) dirs.ACQUISITION = aSeal.outDir;
  if (st.bootstrap.seal?.ok) dirs.BOOTSTRAP = st.bootstrap.seal.dir;
  if (st.enumeration.seal?.ok) dirs.ENUMERATION = st.enumeration.seal.dir;
  if (oSeal?.ok) dirs.OBSERVATION = oSeal.outDir;
  const { section, sourceCodes } = computeCpmmActiveWindowVerification({
    ...(windowSemantics === undefined ? {} : { windowSemantics }),
    roles: sources,
    linkedHistoryRoles,
    dirs,
    decisionState: st.snapshot,
    analysisSecrets,
  });

  // The terminal outcome (§6.4).
  const runFailure = run.firstFailure?.code ?? null;
  const ownerCompleted = run.observation.report?.terminal.cause === "OBSERVATION_COMPLETED";
  let outcome: CpmmActiveWindowOutcome;
  let firstFailure: { phase: string; code: string } | null;
  const cancelled = signal !== undefined && signal.aborted;
  if (st.snapshot === null && cancelled) {
    outcome = "CANCELLED_BEFORE_DECISION";
    firstFailure = { phase: "CANCELLATION", code: runFailure ?? "CANCELLED" };
  } else if (
    run.acquisition?.outcome !== "ACQUIRED" ||
    run.acquisitionEvidence.verification?.computed !== "ACQUIRED_REPRODUCED"
  ) {
    outcome = "ACQUISITION_NOT_REPRODUCED";
    firstFailure = { phase: "ACQUISITION", code: runFailure ?? "ACQUISITION_NOT_REPRODUCED" };
  } else if (!st.anchored) {
    outcome = "BOOTSTRAP_NOT_ANCHORED";
    const b = st.bootstrap.result;
    firstFailure = {
      phase: "BOOTSTRAP",
      code: b === null ? (runFailure ?? "BOOTSTRAP_NOT_SETTLED") : b.outcome,
    };
  } else if (st.snapshot === null) {
    const er = st.enumeration.result;
    if (st.captureRefusal === "CLOCK_FAILURE") {
      // The decision read itself failed (§3 phase 6).
      outcome = "DECISION_NOT_CAPTURED";
      firstFailure = { phase: "DECISION", code: "CLOCK_FAILURE" };
    } else if (!run.observation.started || !ownerCompleted) {
      outcome = "OBSERVATION_ENDED_BEFORE_DECISION";
      firstFailure = {
        phase: "OBSERVATION",
        code: runFailure ?? st.duringEnd ?? "OBSERVATION_ENDED",
      };
    } else if (st.enumeration.called && (er === null || !er.usable)) {
      outcome = "ENUMERATION_NOT_USABLE";
      firstFailure = {
        phase: "ENUMERATION",
        code: er === null ? "ENUMERATION_NOT_SETTLED" : er.outcome,
      };
    } else {
      outcome = "DECISION_NOT_CAPTURED";
      firstFailure = {
        phase: "DECISION",
        code: st.captureRefusal ?? st.duringEnd ?? runFailure ?? "DECISION_NOT_CAPTURED",
      };
    }
  } else {
    outcome = cpmmActiveWindowDecidedOutcome(section, run.status === "SUCCEEDED");
    firstFailure =
      outcome === "DECIDED_PAPER_FLOW_ELIGIBLE"
        ? null
        : {
            phase: "VERIFICATION",
            code:
              run.status !== "SUCCEEDED" ? "RUN_NOT_SUCCEEDED" : (section.refusals[0] ?? "REFUSED"),
          };
  }
  const sealFailure = sources.find((s) => s.status === "ABSENT" && s.reason === "SEAL_FAILED");
  if (sealFailure !== undefined) {
    outcome = "EVIDENCE_NOT_SEALED";
    firstFailure = { phase: "SEALING", code: `SEAL_FAILED:${sealFailure.role}` };
  } else if (cpmmActiveWindowContradicts(section) || sourceCodes.length > 0) {
    outcome = "EVIDENCE_NOT_VERIFIED";
    firstFailure = { phase: "VERIFICATION", code: sourceCodes[0] ?? "EVIDENCE_CONTRADICTED" };
  }
  const refusals = new Set(section.refusals);
  if (run.status !== "SUCCEEDED") refusals.add("RUN_NOT_SUCCEEDED");
  const eligible = outcome === "DECIDED_PAPER_FLOW_ELIGIBLE";
  if (eligible && refusals.size > 0) outcome = "DECIDED_REFUSED";
  const paperOnlyFlowEligible = outcome === "DECIDED_PAPER_FLOW_ELIGIBLE";

  // Runtime observations only (no eligibility or count field).
  const D = st.snapshot?.decisionTimeMs ?? null;
  const attempts: Record<string, { beforeDecision: number; afterDecision: number }> = {};
  for (const e of st.session === null ? [] : st.session.getLedgerSince(0)) {
    const a = (attempts[e.purpose] ??= { beforeDecision: 0, afterDecision: 0 });
    if (D !== null && e.dispatchedAtMs > D) a.afterDecision++;
    else a.beforeDecision++;
  }
  const opSummary = (op: Operation) => ({
    attempted: op.attempted,
    called: op.called,
    settled: op.result !== null,
    usageRefusal: op.result !== null && isUsageRefusal(op.result),
    outcome: op.result?.outcome ?? null,
    failures: op.result === null ? [] : [...op.result.failures],
    requests:
      op.result === null ? 0 : op.result.requests.filter((q) => q.dispatchedSeq !== null).length,
    seal: op.seal === null ? null : op.seal.ok ? "SEALED" : op.seal.code,
  });
  const lifecycle = {
    runId,
    outcome,
    firstFailure,
    profile: {
      // V3 is set explicitly from the selection, never inferred (Stage 4c §6).
      label: historyEnabled
        ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL
        : providersEnabled
          ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL
          : securityEnabled
            ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL
            : st.snapshot?.version === 2 || (limits.pendingQueue?.maxQueuedResolutions ?? 0) > 0
              ? PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2_LABEL
              : PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_LABEL,
      limits: clone(limits),
    },
    run: {
      status: run.status,
      firstFailure: run.firstFailure,
      clockFailure: run.clockFailure,
      finalizationCancelled: run.finalizationCancelled,
      cleanupFailures: [...run.cleanupFailures],
      sessionStopReason: run.session.stopReason,
      httpAttempts: run.session.httpAttempts,
      acquisitionWindow: run.session.acquisitionWindow,
      observationWindow: run.session.observationWindow,
      ownerTerminal: run.observation.report?.terminal ?? null,
    },
    phases: {
      acknowledgedAtMs: st.tAckMs,
      enumerationStartedAtMs: st.enumerationStartMs,
      decisionTimeMs: D,
      duringEnd: st.duringEnd,
      captureRefusal: st.captureRefusal,
    },
    operations: { bootstrap: opSummary(st.bootstrap), enumeration: opSummary(st.enumeration) },
    attemptsByPurpose: attempts,
    sources: clone(sources),
    linkedHistoryRoles,
    ...(securityEnabled ? { security: clone(securityRecord) } : {}),
    ...(historyEnabled
      ? {
          history: {
            role: clone(retrievalRole),
            schedulerNotBuilt: st.schedulerNotBuilt,
            H: st.scheduler?.H ?? null,
            trackerCapacity: run.trackerCapacity ?? null,
            counters: st.scheduler === null ? null : clone(st.scheduler.counters()),
          },
        }
      : {}),
  };
  const seal = sealCpmmActiveWindowResult({
    ...(windowSemantics === undefined ? {} : { windowSemantics }),
    projectRoot,
    runId,
    outcome: outcome as Exclude<CpmmActiveWindowOutcome, "SETUP_REFUSED">,
    firstFailure,
    roles: sources,
    linkedHistoryRoles,
    lifecycle: clone(lifecycle),
    decisionState: st.snapshot,
    verified: section,
    paperOnlyFlowEligible,
    counts: paperOnlyFlowEligible ? section.counts : null,
    componentVersions: {
      ...(runFields.componentVersions as Record<string, string>),
      ...(versions as Record<string, string>),
    },
    credentials,
    ...(securityRole === null ? {} : { security: securityRole }),
    ...(historyEnabled
      ? {
          securityProfile: "V5" as const,
          retrieval: retrievalRole!,
          profileBinding: {
            label: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL,
            profileSha256: cpmmActiveWindowProfileSha256(limits),
            schedulerRecordSha256:
              retrievalRole?.status === "PRESENT" ? retrievalRole.schedulerRecordSha256 : null,
          },
        }
      : providersEnabled
        ? { securityProfile: "V4" as const }
        : {}),
  });
  let verification: CpmmActiveWindowResultVerification | null = null;
  if (seal.ok) {
    const verifyOptions = {
      sources: {
        ...(dirs.ACQUISITION === undefined ? {} : { acquisition: dirs.ACQUISITION }),
        ...(dirs.BOOTSTRAP === undefined ? {} : { bootstrap: dirs.BOOTSTRAP }),
        ...(dirs.ENUMERATION === undefined ? {} : { enumeration: dirs.ENUMERATION }),
        ...(dirs.OBSERVATION === undefined ? {} : { observation: dirs.OBSERVATION }),
      },
      analysisSecrets,
    };
    verification = securityEnabled
      ? await verifyCpmmActiveWindowResultWithSecurity(seal.outDir, {
          ...verifyOptions,
          ...(securityDir === null ? {} : { securityDir }),
          ...(retrievalDir === null ? {} : { retrievalDir }),
        })
      : verifyCpmmActiveWindowResult(seal.outDir, verifyOptions);
  }
  let finalOutcome = outcome;
  if (!seal.ok) finalOutcome = "EVIDENCE_NOT_SEALED";
  else if (verification !== null && verification.status !== "VERIFIED") {
    finalOutcome = "EVIDENCE_NOT_VERIFIED";
  }
  const finalEligible = finalOutcome === "DECIDED_PAPER_FLOW_ELIGIBLE";
  return deepFreezeResult({
    kind: "CPMM_ACTIVE_WINDOW_COMPOSITION_RESULT",
    version: 1,
    outcome: finalOutcome,
    firstFailure:
      finalOutcome === outcome
        ? firstFailure
        : {
            phase: "RESULT",
            code: seal.ok ? `RESULT_${verification!.status}` : `RESULT_SEAL:${seal.code}`,
          },
    run,
    sources,
    linkedHistoryRoles,
    decision: { captured: st.snapshot !== null, decisionTimeMs: D, state: st.snapshot },
    verifiedAfterCapture: section,
    refusals: [...refusals].sort(),
    resultBundle: { seal, verification },
    paperOnlyFlowEligible: finalEligible,
    counts: finalEligible ? section.counts : null,
    nonCertifications: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
    ...(securityRole === null ? {} : { security: securityRole }),
    ...(retrievalRole === null ? {} : { retrieval: retrievalRole }),
  });
}

function deepFreezeResult(r: CpmmActiveWindowCompositionResult): CpmmActiveWindowCompositionResult {
  // The run's own result is already frozen; everything else is plain data built here.
  return deepFreeze(r);
}
