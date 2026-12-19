/**
 * Phase 12.94-D Milestone D.3.3: AMM v4 Watched Candidate Retrieval & Pure Validation
 *
 * Implements the second offline component of the passive creation watch pipeline:
 * - Validates the discovery proof chain from the bounded WebSocket collector's retained frames
 *   before performing any HTTP dispatch (zero-send pre-check). The retained sequence must be one
 *   the reviewed collector could actually have produced: the exact reviewed subscription, its
 *   acknowledgement, only frames the collector would have survived, and the qualifying
 *   notification last, with consistent byte accounting, counters, timestamps and events.
 * - Derives the notification receipt time from the retained frame (never from summary metadata
 *   alone) and computes the validation deadline from verified evidence and the strictest
 *   applicable limit: min(receipt + 30 s, watch start + 930 s, any caller deadline).
 * - Executes at most two bounded HTTP requests (Solana RPC getTransaction + DexScreener token GET)
 *   via PaperRequestSession, strictly bounded by that deadline. The owned session is stopped and
 *   its abort listener removed on every exit.
 * - Separates pure validation / target derivation from acquisition I/O. The pure derivation
 *   enforces the same request, ordering, identity and deadline rules as acquisition, so evidence
 *   can be re-derived offline at any time.
 * - Enforces distinct timestamp semantics: transaction block time, instruction-requested open time,
 *   and DexScreener pairCreatedAt are preserved separately and never overwritten.
 * - Redacts the RPC URL from evidence records and preserves response bytes losslessly (non-UTF-8
 *   bodies are stored as base64 and never qualify as JSON).
 *
 * PROVISIONAL DISCLAIMER:
 * Candidates discovered and validated by this module are PROVISIONAL. Discovery establishes
 * authentic on-chain pool initialization and market indexing; it does NOT establish strategy
 * eligibility (LP burn, authorities, 5m transactions) or qualified trading flow.
 */

import { createHash } from "node:crypto";
import { isValidSolanaSignature } from "./ExactPoolHistoryEnumerator.js";
import {
  RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION,
  PLANNING_START_WINDOW,
  RPC_URL_PLACEHOLDER,
  evaluateInitializationExchange,
  type PrecheckExchange,
} from "../scripts/fresh-amm-v4-precheck.js";
import { WSOL_MINT } from "../research/pilot/RaydiumAmmParser.js";
import { parseDexScreenerTokenPairs } from "./DexScreenerSingleCandidateMarketParser.js";
import { SINGLE_CANDIDATE_PUBLIC_ENDPOINTS } from "../scripts/paper-single-candidate-diagnostic.js";
import {
  PaperRequestSession,
  type PaperRequestExchangeEvidence,
  type PaperRequestSessionLimits,
  type PaperRequestSessionTimers,
} from "./PaperRequestSession.js";
import {
  DEFAULT_CREATION_WATCH_LIMITS,
  FOUR_HOUR_CREATION_WATCH_LIMITS,
  FOUR_HOUR_RECONNECT_WATCH_LIMITS,
  EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
  MAX_CLOSE_REASON_BYTES,
  type BoundedAmmV4CreationWatchLimits,
  type BoundedAmmV4CreationWatchResult,
  type BoundedWatchTerminationStatus,
} from "./BoundedAmmV4CreationWatch.js";

export const PROVISIONAL_TARGET_DISCLAIMER =
  "PROVISIONAL: candidate discovered and verified; does not establish pool creation, strategy eligibility, or qualified trading flow" as const;

/** The exact subscription frame the reviewed collector sends (request id 1, confirmed). */
export const REVIEWED_SUBSCRIPTION_REQUEST_ID = 1 as const;
export const REVIEWED_SUBSCRIPTION_PAYLOAD = JSON.stringify({
  jsonrpc: "2.0",
  id: REVIEWED_SUBSCRIPTION_REQUEST_ID,
  method: "logsSubscribe",
  params: [{ mentions: [RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION] }, { commitment: "confirmed" }],
});

/**
 * The reviewed subscription frame for one connection's request id: identical to the reviewed
 * payload except the id (1 for the first connection, 2 after the one reconnect).
 */
export function reviewedSubscriptionPayload(requestId: number): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: requestId,
    method: "logsSubscribe",
    params: [
      { mentions: [RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION] },
      { commitment: "confirmed" },
    ],
  });
}

/** The reconnect part of a sealed record (only the one-reconnect policy has one). */
export interface ReviewedWatchReconnectPolicy {
  readonly maxReconnects: number;
  /** The only reconnect trigger: the peer closed the current, acknowledged connection. */
  readonly trigger: "PEER_CLOSE_AFTER_ACK";
  readonly delayMs: number;
  readonly secondRequestId: number;
}

/**
 * The market-check schedule part of a sealed record (only the delayed-market policy has one): the
 * one market request is dispatched no earlier than receipt + `dispatchDelayAfterReceiptMs` and
 * strictly before the effective validation deadline minus the request timeout.
 */
export interface ReviewedWatchMarketCheckPolicy {
  readonly dispatchDelayAfterReceiptMs: number;
  readonly validationWindowMs: number;
}

/**
 * The collector limits a retained history is judged by. Every sealed run records the policy it was
 * bound to as `reviewedWatchPolicy`; only the reviewed policies below are accepted.
 */
export interface ReviewedWatchPolicy {
  /** Absent only from the original 15-minute policy, whose sealed record predates policy ids. */
  readonly policyId?: string | undefined;
  readonly watchCeilingMs: number;
  readonly ackTimeoutMs: number;
  readonly maxIncomingMessages: number;
  readonly maxPayloadBytes: number;
  /** Present only in the one-reconnect policies' records. */
  readonly reconnect?: ReviewedWatchReconnectPolicy | undefined;
  /** Present only in the delayed-market policies' records. */
  readonly marketCheck?: ReviewedWatchMarketCheckPolicy | undefined;
}

/**
 * Reviewed collector policy used to judge a retained history: the collector's default limits.
 * A history exceeding them could not have come from the reviewed collector configuration.
 * This is the original 15-minute policy (AMM_V4_WATCH_15M_V1); its sealed record is unchanged, so
 * Watches 01-03 keep verifying under exactly these limits.
 */
export const REVIEWED_WATCH_POLICY = Object.freeze({
  watchCeilingMs: DEFAULT_CREATION_WATCH_LIMITS.watchCeilingMs,
  ackTimeoutMs: DEFAULT_CREATION_WATCH_LIMITS.ackTimeoutMs,
  maxIncomingMessages: DEFAULT_CREATION_WATCH_LIMITS.maxIncomingMessages,
  maxPayloadBytes: DEFAULT_CREATION_WATCH_LIMITS.maxPayloadBytes,
});

/** The reviewed four-hour policy (AMM_V4_WATCH_4H_V1); its id is part of its sealed record. */
export const FOUR_HOUR_REVIEWED_WATCH_POLICY = Object.freeze({
  policyId: "AMM_V4_WATCH_4H_V1" as const,
  watchCeilingMs: FOUR_HOUR_CREATION_WATCH_LIMITS.watchCeilingMs,
  ackTimeoutMs: FOUR_HOUR_CREATION_WATCH_LIMITS.ackTimeoutMs,
  maxIncomingMessages: FOUR_HOUR_CREATION_WATCH_LIMITS.maxIncomingMessages,
  maxPayloadBytes: FOUR_HOUR_CREATION_WATCH_LIMITS.maxPayloadBytes,
});

/**
 * The reviewed one-reconnect four-hour policy (AMM_V4_WATCH_4H_R1_V1): the four-hour record plus
 * its reconnect rule, so it can never be mistaken for either earlier record.
 */
export const FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY = Object.freeze({
  policyId: "AMM_V4_WATCH_4H_R1_V1" as const,
  watchCeilingMs: FOUR_HOUR_RECONNECT_WATCH_LIMITS.watchCeilingMs,
  ackTimeoutMs: FOUR_HOUR_RECONNECT_WATCH_LIMITS.ackTimeoutMs,
  maxIncomingMessages: FOUR_HOUR_RECONNECT_WATCH_LIMITS.maxIncomingMessages,
  maxPayloadBytes: FOUR_HOUR_RECONNECT_WATCH_LIMITS.maxPayloadBytes,
  reconnect: Object.freeze({
    maxReconnects: FOUR_HOUR_RECONNECT_WATCH_LIMITS.maxReconnects as number,
    trigger: "PEER_CLOSE_AFTER_ACK" as const,
    delayMs: FOUR_HOUR_RECONNECT_WATCH_LIMITS.reconnectDelayMs as number,
    secondRequestId: 2,
  }),
});

/** The delayed-market policy: the one market request no earlier than receipt + 210 s. */
export const DELAYED_MARKET_DISPATCH_AFTER_RECEIPT_MS = 210_000;
/** The delayed-market policy's validation window: receipt + 225 s. */
export const DELAYED_MARKET_VALIDATION_WINDOW_MS = 225_000;

/**
 * The reviewed one-reconnect four-hour policy with the delayed market check
 * (AMM_V4_WATCH_4H_R1_M210_V1): the one-reconnect record (same collector limits and reconnect
 * rule) plus its market-check schedule, so it can never be mistaken for any earlier record.
 */
export const FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY = Object.freeze({
  policyId: "AMM_V4_WATCH_4H_R1_M210_V1" as const,
  watchCeilingMs: FOUR_HOUR_RECONNECT_WATCH_LIMITS.watchCeilingMs,
  ackTimeoutMs: FOUR_HOUR_RECONNECT_WATCH_LIMITS.ackTimeoutMs,
  maxIncomingMessages: FOUR_HOUR_RECONNECT_WATCH_LIMITS.maxIncomingMessages,
  maxPayloadBytes: FOUR_HOUR_RECONNECT_WATCH_LIMITS.maxPayloadBytes,
  reconnect: FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY.reconnect,
  marketCheck: Object.freeze({
    dispatchDelayAfterReceiptMs: DELAYED_MARKET_DISPATCH_AFTER_RECEIPT_MS,
    validationWindowMs: DELAYED_MARKET_VALIDATION_WINDOW_MS,
  }),
});

/**
 * The reviewed one-reconnect eight-hour policy with the delayed market check
 * (AMM_V4_WATCH_8H_R1_M210_V1): the delayed-market record's shape with the eight-hour ceiling, the
 * same reconnect rule (one reconnect after the peer closes the acknowledged first connection,
 * fixed 1,000 ms delay, request id 2) and the same market-check schedule. Its id and ceiling both
 * differ from every earlier record, so neither half of a relabelled or mixed record matches.
 */
export const EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY = Object.freeze({
  policyId: "AMM_V4_WATCH_8H_R1_M210_V1" as const,
  watchCeilingMs: EIGHT_HOUR_RECONNECT_WATCH_LIMITS.watchCeilingMs,
  ackTimeoutMs: EIGHT_HOUR_RECONNECT_WATCH_LIMITS.ackTimeoutMs,
  maxIncomingMessages: EIGHT_HOUR_RECONNECT_WATCH_LIMITS.maxIncomingMessages,
  maxPayloadBytes: EIGHT_HOUR_RECONNECT_WATCH_LIMITS.maxPayloadBytes,
  reconnect: Object.freeze({
    maxReconnects: EIGHT_HOUR_RECONNECT_WATCH_LIMITS.maxReconnects as number,
    trigger: "PEER_CLOSE_AFTER_ACK" as const,
    delayMs: EIGHT_HOUR_RECONNECT_WATCH_LIMITS.reconnectDelayMs as number,
    secondRequestId: 2,
  }),
  marketCheck: Object.freeze({
    dispatchDelayAfterReceiptMs: DELAYED_MARKET_DISPATCH_AFTER_RECEIPT_MS,
    validationWindowMs: DELAYED_MARKET_VALIDATION_WINDOW_MS,
  }),
});

/**
 * The collector records the qualifying frame, the capture time and the termination time in one
 * synchronous handler; more than this between them is inconsistent.
 */
export const MAX_CAPTURE_SKEW_MS = 1_000;

export interface WatchedDiscoveryEvidence {
  readonly signature: string;
  readonly slot: number;
  readonly subscriptionId: number;
  /** Receipt time of the qualifying notification, taken from its retained frame. */
  readonly notificationReceivedAtMs: number;
  /** Collector start time (verified against the retained frames). */
  readonly watchStartedAtMs: number;
  readonly logs: readonly string[];
}

export type WatchedDiscoveryVerificationResult =
  | { readonly ok: true; readonly discovery: WatchedDiscoveryEvidence }
  | { readonly ok: false; readonly status: string; readonly reason: string };

export type WatchCandidateOutcome =
  | "TARGET_SELECTED"
  | "TRANSACTION_NONMATCH"
  | "TRANSACTION_REQUEST_FAILED"
  | "TRANSACTION_EVIDENCE_UNAVAILABLE"
  | "MARKET_NONMATCH"
  | "MARKET_REQUEST_FAILED"
  | "MARKET_EVIDENCE_UNAVAILABLE"
  | "START_WINDOW_ALREADY_CLOSED"
  | "DISCOVERY_EVIDENCE_INVALID"
  | "DISCOVERY_TAMPERED"
  | "EXCHANGE_EVIDENCE_INVALID"
  | "VALIDATION_DEADLINE_EXPIRED"
  | "OPERATOR_CANCELLED"
  | "SESSION_STOPPED";

export interface WatchCandidateTarget {
  readonly poolId: string;
  readonly mintAddress: string;
  readonly quoteMint: string;
  readonly orientation: "CANDIDATE_BASE_WSOL_QUOTE";
  readonly initialization: {
    readonly signature: string;
    readonly slot: number;
    readonly transactionBlockTimeSec: number | null;
    readonly instructionRequestedOpenTimeSec: number | null;
    readonly feeDestination: { readonly accountIndex: 14; readonly address: string };
    readonly exchangeSeq: number;
  };
  readonly market: {
    readonly pairCreatedAtMs: number;
    readonly runnerOpenTimeSec: number;
    readonly receivedAtMs: number;
    readonly ageSecAtReceipt: number;
    readonly exchangeSeq: number;
    readonly informationalIndicators: {
      readonly note: string;
      readonly liquidityUsd: number;
      readonly marketCapUsd: number;
      readonly buys5m: number;
      readonly sells5m: number;
      readonly volume5mUsd: number;
    };
  };
  readonly startWindow: {
    readonly basis: string;
    readonly status: string;
    readonly minAgeSec: number;
    readonly maxAgeSec: number;
    readonly opensAtMs: number;
    readonly closesAtMs: number;
    readonly opensAtIso: string;
    readonly closesAtIso: string;
  };
  readonly eligibility: typeof PROVISIONAL_TARGET_DISCLAIMER;
}

export type WatchCandidateEvaluationResult =
  | {
      readonly ok: true;
      readonly outcome: "TARGET_SELECTED";
      readonly reason: null;
      readonly target: WatchCandidateTarget;
    }
  | {
      readonly ok: false;
      readonly outcome: "START_WINDOW_ALREADY_CLOSED";
      readonly reason: string;
      readonly target: WatchCandidateTarget;
    }
  | {
      readonly ok: false;
      readonly outcome: Exclude<
        WatchCandidateOutcome,
        "TARGET_SELECTED" | "START_WINDOW_ALREADY_CLOSED"
      >;
      readonly reason: string;
      readonly target: null;
    };

export interface WatchCandidateValidationLimits {
  readonly validationWindowMs: number;
  readonly overallDeadlineAtMs?: number | undefined;
  readonly maxHttpAttempts: number;
  readonly requestTimeoutMs: number;
  readonly rpcPacingMs: number;
  readonly rpcMaxResponseBytes: number;
  readonly dexscreenerPacingMs: number;
  readonly dexscreenerMaxResponseBytes: number;
}

export const DEFAULT_WATCH_VALIDATION_LIMITS: WatchCandidateValidationLimits = Object.freeze({
  validationWindowMs: 30_000,
  maxHttpAttempts: 2,
  requestTimeoutMs: 10_000,
  rpcPacingMs: 2_500,
  rpcMaxResponseBytes: 1_048_576,
  dexscreenerPacingMs: 1_000,
  dexscreenerMaxResponseBytes: 1_048_576,
});

/** Overall session deadline after watch start: the watch ceiling plus the validation headroom. */
export const OVERALL_SESSION_DEADLINE_MS =
  REVIEWED_WATCH_POLICY.watchCeilingMs + DEFAULT_WATCH_VALIDATION_LIMITS.validationWindowMs;

/**
 * The delayed-market policy's reviewed validation limits: the defaults with a 225 s window. The
 * request ceiling (2), timeout (10 s), pacing and response ceilings are unchanged.
 */
export const DELAYED_MARKET_WATCH_VALIDATION_LIMITS: WatchCandidateValidationLimits = Object.freeze(
  {
    ...DEFAULT_WATCH_VALIDATION_LIMITS,
    validationWindowMs: DELAYED_MARKET_VALIDATION_WINDOW_MS,
  },
);

/** A reviewed watch run policy: what is sealed, what the collector runs with, and the backstop. */
export interface ReviewedWatchRunPolicy {
  /** Operator-facing name (the watch CLI's `--policy`). */
  readonly name: "15m" | "4h" | "4h-r1" | "4h-r1-m210" | "8h-r1-m210";
  readonly id:
    | "AMM_V4_WATCH_15M_V1"
    | "AMM_V4_WATCH_4H_V1"
    | "AMM_V4_WATCH_4H_R1_V1"
    | "AMM_V4_WATCH_4H_R1_M210_V1"
    | "AMM_V4_WATCH_8H_R1_M210_V1";
  /** Exactly the record sealed as `reviewedWatchPolicy` (and the one a history is judged by). */
  readonly sealed: ReviewedWatchPolicy;
  /** Exactly the limits the collector runs with (also stated in the run plan). */
  readonly collectorLimits: BoundedAmmV4CreationWatchLimits;
  /** The validation backstop after watch start: the watch ceiling plus the validation window. */
  readonly overallSessionDeadlineMs: number;
  /**
   * The reviewed validation limits; overrides may only tighten them. The defaults for every policy
   * except the delayed-market ones.
   */
  readonly validationLimits: WatchCandidateValidationLimits;
  /**
   * Delay after the notification receipt before the one market request may be dispatched; null
   * for the policies that dispatch it as soon as the transaction qualifies.
   */
  readonly marketDispatchDelayMs: number | null;
}

/** The original 15-minute policy: unchanged limits, sealed record and 930 s backstop. */
export const WATCH_RUN_POLICY_15M: ReviewedWatchRunPolicy = Object.freeze({
  name: "15m",
  id: "AMM_V4_WATCH_15M_V1",
  sealed: REVIEWED_WATCH_POLICY,
  collectorLimits: DEFAULT_CREATION_WATCH_LIMITS,
  overallSessionDeadlineMs: OVERALL_SESSION_DEADLINE_MS,
  validationLimits: DEFAULT_WATCH_VALIDATION_LIMITS,
  marketDispatchDelayMs: null,
});

/** The four-hour policy: 14,400 s watch, 720 pings, 2,048 control frames, 14,430 s backstop. */
export const WATCH_RUN_POLICY_4H: ReviewedWatchRunPolicy = Object.freeze({
  name: "4h",
  id: "AMM_V4_WATCH_4H_V1",
  sealed: FOUR_HOUR_REVIEWED_WATCH_POLICY,
  collectorLimits: FOUR_HOUR_CREATION_WATCH_LIMITS,
  overallSessionDeadlineMs:
    FOUR_HOUR_REVIEWED_WATCH_POLICY.watchCeilingMs +
    DEFAULT_WATCH_VALIDATION_LIMITS.validationWindowMs,
  validationLimits: DEFAULT_WATCH_VALIDATION_LIMITS,
  marketDispatchDelayMs: null,
});

/**
 * The one-reconnect four-hour policy: the four-hour limits applied cumulatively, the original
 * 14,400 s deadline and 14,430 s backstop, and at most one reconnect (fixed 1,000 ms delay, request
 * id 2) after the peer closes the acknowledged first connection.
 */
export const WATCH_RUN_POLICY_4H_R1: ReviewedWatchRunPolicy = Object.freeze({
  name: "4h-r1",
  id: "AMM_V4_WATCH_4H_R1_V1",
  sealed: FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY,
  collectorLimits: FOUR_HOUR_RECONNECT_WATCH_LIMITS,
  overallSessionDeadlineMs:
    FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY.watchCeilingMs +
    DEFAULT_WATCH_VALIDATION_LIMITS.validationWindowMs,
  validationLimits: DEFAULT_WATCH_VALIDATION_LIMITS,
  marketDispatchDelayMs: null,
});

/**
 * The one-reconnect four-hour policy with the delayed market check: the same collector limits,
 * reconnect rule and two validation requests; the transaction is read at once, and the market
 * request no earlier than receipt + 210 s and strictly before the effective validation deadline
 * minus the 10 s request timeout. Window receipt + 225 s; backstop watch start + 14,625 s.
 */
export const WATCH_RUN_POLICY_4H_R1_M210: ReviewedWatchRunPolicy = Object.freeze({
  name: "4h-r1-m210",
  id: "AMM_V4_WATCH_4H_R1_M210_V1",
  sealed: FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  collectorLimits: FOUR_HOUR_RECONNECT_WATCH_LIMITS,
  overallSessionDeadlineMs:
    FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY.watchCeilingMs +
    DELAYED_MARKET_VALIDATION_WINDOW_MS,
  validationLimits: DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
  marketDispatchDelayMs: DELAYED_MARKET_DISPATCH_AFTER_RECEIPT_MS,
});

/**
 * The one-reconnect eight-hour policy with the delayed market check: the delayed-market policy's
 * rules with the eight-hour collector limits (28,800 s watch, 1,440 pings, 4,096 control frames,
 * cumulative across both connections), the original 28,800 s deadline for any reconnect, the same
 * immediate transaction read, the one market request no earlier than receipt + 210 s and strictly
 * before the effective validation deadline minus the 10 s request timeout. Window receipt + 225 s;
 * backstop watch start + 29,025 s.
 */
export const WATCH_RUN_POLICY_8H_R1_M210: ReviewedWatchRunPolicy = Object.freeze({
  name: "8h-r1-m210",
  id: "AMM_V4_WATCH_8H_R1_M210_V1",
  sealed: EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  collectorLimits: EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
  overallSessionDeadlineMs:
    EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY.watchCeilingMs +
    DELAYED_MARKET_VALIDATION_WINDOW_MS,
  validationLimits: DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
  marketDispatchDelayMs: DELAYED_MARKET_DISPATCH_AFTER_RECEIPT_MS,
});

/**
 * The closed set of reviewed policies; nothing else is accepted for acquisition or evidence. The
 * four earlier entries are unchanged and keep their order; the eight-hour policy is appended.
 */
export const REVIEWED_WATCH_RUN_POLICIES: readonly ReviewedWatchRunPolicy[] = Object.freeze([
  WATCH_RUN_POLICY_15M,
  WATCH_RUN_POLICY_4H,
  WATCH_RUN_POLICY_4H_R1,
  WATCH_RUN_POLICY_4H_R1_M210,
  WATCH_RUN_POLICY_8H_R1_M210,
]);

/** Key-sorted JSON, so records compare by content and not by key order. */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "undefined";
}

/**
 * The reviewed run policy whose sealed record equals `record` exactly (by content), or null.
 * Sealed evidence binds its own policy this way: the original record selects the 15-minute
 * policy and only the four-hour record selects the four-hour one.
 */
export function reviewedWatchRunPolicyForRecord(record: unknown): ReviewedWatchRunPolicy | null {
  const key = canonicalJson(record);
  return REVIEWED_WATCH_RUN_POLICIES.find((p) => canonicalJson(p.sealed) === key) ?? null;
}

/** The reviewed policy for a supplied record (default: the original 15-minute policy). */
export function reviewedRunPolicyOrThrow(
  record: ReviewedWatchPolicy | undefined,
): ReviewedWatchRunPolicy {
  if (record === undefined) return WATCH_RUN_POLICY_15M;
  const p = reviewedWatchRunPolicyForRecord(record);
  if (p === null) {
    throw new Error("[WATCH_VALIDATION_CONFIG_INVALID] watchPolicy is not a reviewed watch policy");
  }
  return p;
}

export interface ExecuteWatchCandidateValidationOptions {
  readonly watchResult: BoundedAmmV4CreationWatchResult;
  readonly rpcUrl: string;
  readonly fetchFn: typeof fetch;
  readonly clock?: (() => number) | undefined;
  readonly timers?: PaperRequestSessionTimers | undefined;
  readonly abortSignal?: AbortSignal | undefined;
  readonly overallDeadlineAtMs?: number | undefined;
  readonly limits?: Partial<WatchCandidateValidationLimits> | undefined;
  /** The reviewed policy the watch ran under (default: the original 15-minute policy). */
  readonly watchPolicy?: ReviewedWatchPolicy | undefined;
  readonly onExchangeComplete?: ((evidence: PaperRequestExchangeEvidence) => void) | undefined;
}

export interface WatchCandidateValidationResult {
  readonly ok: boolean;
  readonly outcome: WatchCandidateOutcome;
  readonly reason: string | null;
  readonly target: WatchCandidateTarget | null;
  readonly discovery: WatchedDiscoveryEvidence | null;
  readonly httpAttempts: number;
  readonly exchanges: readonly PrecheckExchange[];
  readonly validationDeadlineAtMs: number;
  readonly completedAtMs: number;
  readonly disclaimer: typeof PROVISIONAL_TARGET_DISCLAIMER;
}

/** Deadline and request policy shared by acquisition and offline derivation. */
export interface WatchEvidenceContext {
  /** Caller deadline; the strictest of this, the limits' deadline and the evidence-derived one applies. */
  readonly overallDeadlineAtMs?: number | undefined;
  readonly limits?: Partial<WatchCandidateValidationLimits> | undefined;
  /**
   * The reviewed policy the watch ran under; it sets the backstop (watch start + ceiling + 30 s).
   * Default: the original 15-minute policy (930 s). Anything but a reviewed policy is refused.
   */
  readonly watchPolicy?: ReviewedWatchPolicy | undefined;
}

/** Stop and refusal reason when the immutable absolute validation deadline is reached. */
const DEADLINE_STOP = "VALIDATION_DEADLINE_EXPIRED";
/**
 * Refusal reason if the scheduled market wait ends before its time (a timer firing early against
 * the clock more often than the re-arm limit): the request is never sent early.
 */
const MARKET_DISPATCH_BEFORE_SCHEDULE = "MARKET_DISPATCH_BEFORE_SCHEDULE";
/** How many times the scheduled market wait is re-armed when a timer fires early. */
const SCHEDULE_REARM_LIMIT = 5;

const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const isSafeTime = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/**
 * Resolves validation limits. Overrides may only tighten: the validation window, attempts,
 * timeout and response ceilings are capped at the reviewed limits (`reviewed`, default: the
 * defaults every policy but the delayed-market one uses) and pacing never drops below them.
 * Invalid values are refused before any I/O.
 */
export function resolveWatchValidationLimits(
  overrides?: Partial<WatchCandidateValidationLimits>,
  reviewed: WatchCandidateValidationLimits = DEFAULT_WATCH_VALIDATION_LIMITS,
): WatchCandidateValidationLimits {
  const d = reviewed;
  const pick = (key: keyof Omit<WatchCandidateValidationLimits, "overallDeadlineAtMs">): number => {
    const v = overrides?.[key];
    if (v === undefined) return d[key];
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) {
      throw new Error(`[WATCH_VALIDATION_CONFIG_INVALID] ${key} must be a positive safe integer`);
    }
    return key.endsWith("PacingMs") ? Math.max(v, d[key]) : Math.min(v, d[key]);
  };
  const overall = overrides?.overallDeadlineAtMs;
  if (overall !== undefined && !isSafeTime(overall)) {
    throw new Error("[WATCH_VALIDATION_CONFIG_INVALID] overallDeadlineAtMs must be a safe time");
  }
  return Object.freeze({
    validationWindowMs: pick("validationWindowMs"),
    maxHttpAttempts: pick("maxHttpAttempts"),
    requestTimeoutMs: pick("requestTimeoutMs"),
    rpcPacingMs: pick("rpcPacingMs"),
    rpcMaxResponseBytes: pick("rpcMaxResponseBytes"),
    dexscreenerPacingMs: pick("dexscreenerPacingMs"),
    dexscreenerMaxResponseBytes: pick("dexscreenerMaxResponseBytes"),
    ...(overall !== undefined ? { overallDeadlineAtMs: overall } : {}),
  });
}

/** The validation limits of a context: its overrides, capped by its bound policy's limits. */
export function resolveWatchContextLimits(
  context: WatchEvidenceContext = {},
): WatchCandidateValidationLimits {
  const policy = reviewedRunPolicyOrThrow(context.watchPolicy);
  return resolveWatchValidationLimits(context.limits, policy.validationLimits);
}

/**
 * The validation deadline from verified evidence and the strictest applicable limit:
 * min(receipt + window, watch start + the policy backstop (930 s; 14,430 s for the four-hour
 * policies; 14,625 s for the four-hour delayed-market policy; 29,025 s for the eight-hour one),
 * limits' deadline, caller deadline).
 */
export function computeWatchValidationDeadline(
  discovery: WatchedDiscoveryEvidence,
  context: WatchEvidenceContext = {},
): number {
  const limits = resolveWatchContextLimits(context);
  const policy = reviewedRunPolicyOrThrow(context.watchPolicy);
  if (context.overallDeadlineAtMs !== undefined && !isSafeTime(context.overallDeadlineAtMs)) {
    throw new Error("[WATCH_VALIDATION_CONFIG_INVALID] overallDeadlineAtMs must be a safe time");
  }
  const candidates = [
    discovery.notificationReceivedAtMs + limits.validationWindowMs,
    discovery.watchStartedAtMs + policy.overallSessionDeadlineMs,
  ];
  if (limits.overallDeadlineAtMs !== undefined) candidates.push(limits.overallDeadlineAtMs);
  if (context.overallDeadlineAtMs !== undefined) candidates.push(context.overallDeadlineAtMs);
  return Math.min(...candidates);
}

/** The scheduled market dispatch of a delayed-market run. */
export interface WatchMarketDispatchWindow {
  /** The earliest dispatch time: notification receipt + the policy's delay (inclusive). */
  readonly notBeforeAtMs: number;
  /**
   * The exclusive dispatch cutoff: the effective validation deadline minus the request timeout, so
   * a request dispatched before it always completes or times out by the deadline.
   */
  readonly cutoffAtMs: number;
  readonly validationDeadlineAtMs: number;
  /** False when the cutoff is not after the earliest dispatch time: no market request may go. */
  readonly open: boolean;
}

/** Refusal reason when the market dispatch cutoff is reached before the request is admitted. */
export const MARKET_DISPATCH_CUTOFF_REACHED = "MARKET_DISPATCH_CUTOFF_REACHED";
/** Reason when the effective deadline leaves no time between the schedule and the cutoff. */
export const MARKET_DISPATCH_WINDOW_EMPTY = "MARKET_DISPATCH_WINDOW_EMPTY";

/**
 * The market dispatch window of the bound policy, or null when the policy dispatches the market
 * request as soon as the transaction qualifies (every policy but the delayed-market one).
 */
export function computeWatchMarketDispatchWindow(
  discovery: WatchedDiscoveryEvidence,
  context: WatchEvidenceContext = {},
): WatchMarketDispatchWindow | null {
  const policy = reviewedRunPolicyOrThrow(context.watchPolicy);
  if (policy.marketDispatchDelayMs === null) return null;
  const limits = resolveWatchContextLimits(context);
  const validationDeadlineAtMs = computeWatchValidationDeadline(discovery, context);
  const notBeforeAtMs = discovery.notificationReceivedAtMs + policy.marketDispatchDelayMs;
  const cutoffAtMs = validationDeadlineAtMs - limits.requestTimeoutMs;
  return Object.freeze({
    notBeforeAtMs,
    cutoffAtMs,
    validationDeadlineAtMs,
    open: cutoffAtMs > notBeforeAtMs,
  });
}

type PostAckClass =
  | { readonly kind: "TERMINATES"; readonly why: string }
  | { readonly kind: "IGNORED" }
  | { readonly kind: "REJECTED" }
  | { readonly kind: "FAILED" }
  | {
      readonly kind: "QUALIFYING";
      readonly signature: string;
      readonly slot: number;
      readonly logs: readonly string[];
    };

/** Mirrors the reviewed collector's post-acknowledgement message handling, without side effects. */
function classifyPostAckFrame(payload: string, subscriptionId: number): PostAckClass {
  let msg: unknown;
  try {
    msg = JSON.parse(payload);
  } catch {
    return { kind: "TERMINATES", why: "invalid JSON" };
  }
  if (!isRecord(msg)) return { kind: "TERMINATES", why: "not a JSON object" };
  if (msg.jsonrpc !== "2.0") return { kind: "TERMINATES", why: "jsonrpc is not 2.0" };
  if (msg.method !== "logsNotification") return { kind: "IGNORED" };
  if (!isRecord(msg.params)) return { kind: "TERMINATES", why: "params is not an object" };
  if (msg.params.subscription !== subscriptionId) return { kind: "REJECTED" };
  const result = msg.params.result;
  if (!isRecord(result)) return { kind: "TERMINATES", why: "params.result is not an object" };
  const slot = isRecord(result.context) ? result.context.slot : undefined;
  if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot <= 0) {
    return { kind: "REJECTED" };
  }
  if (!isRecord(result.value))
    return { kind: "TERMINATES", why: "params.result.value is not an object" };
  const value = result.value;
  if (!("err" in value) || value.err !== null) return { kind: "FAILED" };
  if (!isValidSolanaSignature(value.signature)) return { kind: "REJECTED" };
  return {
    kind: "QUALIFYING",
    signature: value.signature,
    slot,
    logs: Array.isArray(value.logs)
      ? value.logs.filter((l: unknown): l is string => typeof l === "string")
      : [],
  };
}

/**
 * Timing allowance for an honest history: a timer judged on the event loop's cached time against
 * the wall clock, two clock reads in one handler, and a wall clock running slightly faster or
 * slower than the timers' monotonic clock (about 347 ppm over 4 h). It is a quarter of one
 * keepalive interval and under 1% of the shortest reviewed ceiling, so it can neither hide a
 * keepalive ping nor let a history read as the other policy.
 *
 * Reviewed again, unchanged, for the eight-hour policy. Only the duration checks accumulate over
 * the whole watch: the ceiling is one monotonic timer and the history records wall-clock times, so
 * over 28,800 s they allow the wall clock to run within about 174 ppm of the timers. The sealed
 * four-hour runs that reached their ceiling ended 8-38 ms after it (under 3 ppm, timer latency
 * included). The keepalive check is one-sided, and pings are chained, each scheduled from the
 * previous one (about 8 ms late per interval in those runs), so its margin grows with the watch.
 * The pong check is per ping. Drift against NTP (estimated at 13-18 ppm on the operator machine)
 * moves both clocks together and does not enter these checks; a clock step or slew by Windows Time
 * during the watch would. A step or a larger rate fails the history; the allowance is not widened
 * for the longer ceiling.
 */
export const WATCH_TIMING_TOLERANCE_MS = 5_000;

/**
 * One-reconnect policy only: the allowance for the reconnect delay (1,000 ms), the lower bound
 * between a loss and the next attempt (a timer may fire marginally early against the wall clock).
 * The four-hour drift allowance above does not apply: it would exceed the delay and void the check.
 * The deadlines take no allowance: each attempt, open, dispatch and acknowledgement is recorded at
 * the timestamp the collector judged it by, and must lie strictly before its deadline (its
 * connection's acknowledgement deadline, never later than the absolute cutoff).
 */
export const RECONNECT_TIMING_TOLERANCE_MS = 250;

/** The marker the sealer writes in place of a credential in a stored string (`[REDACTED]`). */
export const WATCH_EVIDENCE_REDACTION_MARKER = "[REDACTED]";

/**
 * A lower bound on a redacted close reason's wire length in bytes, counting each redaction marker as
 * the one byte it replaced at least. Applied only to a reason the sealer recorded as redacted.
 */
export function closeReasonWireBytesLowerBound(reason: string): number {
  const markers = reason.split(WATCH_EVIDENCE_REDACTION_MARKER).length - 1;
  return (
    Buffer.byteLength(reason, "utf8") -
    markers * (Buffer.byteLength(WATCH_EVIDENCE_REDACTION_MARKER, "utf8") - 1)
  );
}

/**
 * Whether a recorded close reason fits the wire limit (at most 123 bytes; null when none was sent).
 * Without a redaction record for that reason its stored bytes are its wire bytes, so a marker in it
 * is literal text and earns no allowance. With one, the reason must carry a marker, the recorded
 * original wire length must be within the limit, and the stored text must be able to come from it.
 */
export function closeReasonFitsWire(reason: unknown, redactedOriginalByteLength?: number): boolean {
  if (reason === null) return redactedOriginalByteLength === undefined;
  if (typeof reason !== "string" || reason.length === 0) return false;
  if (redactedOriginalByteLength === undefined) {
    return Buffer.byteLength(reason, "utf8") <= MAX_CLOSE_REASON_BYTES;
  }
  return (
    reason.includes(WATCH_EVIDENCE_REDACTION_MARKER) &&
    isSafeTime(redactedOriginalByteLength) &&
    redactedOriginalByteLength > 0 &&
    redactedOriginalByteLength <= MAX_CLOSE_REASON_BYTES &&
    closeReasonWireBytesLowerBound(reason) <= redactedOriginalByteLength
  );
}

const WATCH_TERMINATION_STATUSES: ReadonlySet<string> = new Set<BoundedWatchTerminationStatus>([
  "NOTIFICATION_CAPTURED",
  "NO_QUALIFYING_NOTIFICATION_OBSERVED",
  "SUBSCRIBE_ACK_TIMEOUT",
  "SUBSCRIBE_REJECTED",
  "KEEPALIVE_TIMEOUT",
  "MESSAGE_LIMIT_EXCEEDED",
  "PAYLOAD_BYTE_CEILING_EXCEEDED",
  "CONTROL_FRAME_LIMIT_EXCEEDED",
  "CLIENT_PING_LIMIT_EXCEEDED",
  "MALFORMED_FRAME",
  "TRANSPORT_ERROR",
  "TRANSPORT_CLOSED",
  "OPERATOR_CANCELLED",
]);

/** The only events the collector records after it terminates (teardown). */
const WATCH_TEARDOWN_EVENTS: ReadonlySet<string> = new Set([
  "CLEANUP_SETTLED",
  "CLEANUP_FAILED",
  "CLEANUP_FORCE_TERMINATED",
  "TRANSPORT_TERMINATE_ERROR",
  "TRANSPORT_CLOSE_ERROR",
]);

const WATCH_COUNTERS = [
  "messagesReceivedCount",
  "payloadBytesReceived",
  "clientPingsSentCount",
  "serverPingsReceivedCount",
  "pongsReceivedCount",
  "matchedPongsCount",
  "incomingControlFramesCount",
  "failedNotificationsCount",
  "rejectedNotificationsCount",
] as const;

interface HistoryEvent {
  readonly type: string;
  readonly timestampMs: number;
  readonly details?: Record<string, unknown> | undefined;
}

interface HistoryFrame {
  readonly direction: string;
  readonly timestampMs: number;
  readonly byteLength?: unknown;
  readonly payload?: unknown;
  readonly isComplete?: unknown;
  readonly overflow?: unknown;
  readonly overflowReason?: unknown;
  readonly connection?: unknown;
}

/** A structurally sound history, with the flag list every rule appends to. */
interface ParsedWatchHistory {
  readonly obs: Record<string, unknown>;
  readonly status: string;
  readonly start: number;
  readonly end: number;
  readonly n: Record<(typeof WATCH_COUNTERS)[number], number>;
  readonly events: readonly HistoryEvent[];
  readonly frames: readonly HistoryFrame[];
  readonly found: string[];
  readonly flag: (code: string) => void;
  readonly ofType: (type: string) => HistoryEvent[];
}

/** Options for judging a sealed history. */
export interface WatchHistoryCheckOptions {
  /**
   * Indexes of frames whose payload credential redaction changed when sealing. Their payloads are
   * not compared (only the one-reconnect rules compare payloads); such evidence never confirms a
   * selection anyway.
   */
  readonly redactedFrameIndexes?: readonly number[] | undefined;
  /**
   * Close reasons the sealer redacted: the TRANSPORT_LOST event index mapped to the reason's
   * original wire length in bytes. Only these reasons are judged with the redaction allowance.
   */
  readonly redactedCloseReasons?: ReadonlyMap<number, number> | undefined;
}

/** The structural part shared by every policy; returns a structural problem as a list. */
function parseWatchHistory(watchResult: unknown): ParsedWatchHistory | string[] {
  const obs = isRecord(watchResult) ? watchResult.observations : undefined;
  if (!isRecord(watchResult) || !isRecord(obs)) return ["OBSERVATIONS_MALFORMED"];
  const status = watchResult.status;
  if (
    typeof status !== "string" ||
    !WATCH_TERMINATION_STATUSES.has(status) ||
    obs.terminationStatus !== status
  ) {
    return ["STATUS_INCONSISTENT"];
  }
  const start = obs.startedAtMs;
  const end = obs.endedAtMs;
  if (!isSafeTime(start) || !isSafeTime(end) || end < start || obs.durationMs !== end - start) {
    return ["WATCH_TIMES_INVALID"];
  }
  if (!WATCH_COUNTERS.every((k) => isSafeTime(obs[k]))) return ["COUNTERS_MALFORMED"];
  const n = obs as Record<(typeof WATCH_COUNTERS)[number], number>;
  const rawEvents = obs.events;
  const rawFrames = obs.applicationFrames;
  if (
    !Array.isArray(rawEvents) ||
    !rawEvents.every(
      (e) =>
        isRecord(e) &&
        typeof e.type === "string" &&
        isSafeTime(e.timestampMs) &&
        (e.details === undefined || isRecord(e.details)),
    )
  ) {
    return ["EVENTS_MALFORMED"];
  }
  if (
    !Array.isArray(rawFrames) ||
    !rawFrames.every(
      (f) =>
        isRecord(f) &&
        (f.direction === "INCOMING" || f.direction === "OUTGOING") &&
        isSafeTime(f.timestampMs),
    )
  ) {
    return ["FRAMES_MALFORMED"];
  }
  const events = rawEvents as readonly HistoryEvent[];
  const frames = rawFrames as readonly HistoryFrame[];
  const found: string[] = [];
  const flag = (code: string) => {
    if (!found.includes(code)) found.push(code);
  };
  const ofType = (type: string) => events.filter((e) => e.type === type);
  return { obs, status, start, end, n, events, frames, found, flag, ofType };
}

/**
 * Sections 1-3, the same for every policy: the ceiling and duration, every counter against its
 * limit (cumulative across connections), and one termination with only teardown after it.
 */
function commonHistoryViolations(
  h: ParsedWatchHistory,
  limits: BoundedAmmV4CreationWatchLimits,
): void {
  const { status, start, end, n, events, flag, ofType } = h;
  const tolerance = WATCH_TIMING_TOLERANCE_MS;

  // 1. The run started under this policy's ceiling and ended within it.
  const started = ofType("WATCH_STARTED");
  if (
    started.length !== 1 ||
    events[0] !== started[0] ||
    started[0]?.details?.watchCeilingMs !== limits.watchCeilingMs
  ) {
    flag("WATCH_STARTED_CEILING_MISMATCH");
  }
  if (end - start > limits.watchCeilingMs + tolerance) flag("DURATION_EXCEEDS_CEILING");
  if (
    status === "NO_QUALIFYING_NOTIFICATION_OBSERVED" &&
    end - start < limits.watchCeilingMs - tolerance
  ) {
    flag("CEILING_NOT_REACHED");
  }

  // 2. Counters against the limits. A limit status records exactly one frame over its limit.
  if (n.clientPingsSentCount > limits.maxClientPings) flag("CLIENT_PINGS_EXCEED_LIMIT");
  if (status === "CLIENT_PING_LIMIT_EXCEEDED" && n.clientPingsSentCount !== limits.maxClientPings) {
    flag("CLIENT_PING_LIMIT_INCONSISTENT");
  }
  if (n.incomingControlFramesCount !== n.pongsReceivedCount + n.serverPingsReceivedCount) {
    flag("CONTROL_FRAME_COUNT_INCONSISTENT");
  }
  if (status === "CONTROL_FRAME_LIMIT_EXCEEDED") {
    if (n.incomingControlFramesCount !== limits.maxIncomingControlFrames + 1) {
      flag("CONTROL_FRAME_LIMIT_INCONSISTENT");
    }
  } else if (n.incomingControlFramesCount > limits.maxIncomingControlFrames) {
    flag("CONTROL_FRAMES_EXCEED_LIMIT");
  }
  if (status === "MESSAGE_LIMIT_EXCEEDED") {
    if (n.messagesReceivedCount !== limits.maxIncomingMessages + 1) {
      flag("MESSAGE_LIMIT_INCONSISTENT");
    }
  } else if (
    n.messagesReceivedCount >
    limits.maxIncomingMessages + (status === "PAYLOAD_BYTE_CEILING_EXCEEDED" ? 1 : 0)
  ) {
    flag("MESSAGES_EXCEED_LIMIT");
  }
  if (status === "PAYLOAD_BYTE_CEILING_EXCEEDED") {
    if (n.payloadBytesReceived <= limits.maxPayloadBytes) flag("PAYLOAD_LIMIT_INCONSISTENT");
  } else if (n.payloadBytesReceived > limits.maxPayloadBytes) {
    flag("PAYLOAD_BYTES_EXCEED_LIMIT");
  }

  // 3. Chronology: one termination for the recorded status and end; only teardown after it.
  if (
    events.some(
      (e, i) => e.timestampMs < start || (i > 0 && e.timestampMs < events[i - 1]!.timestampMs),
    )
  ) {
    flag("EVENT_CHRONOLOGY_INVALID");
  }
  const terminations = ofType("WATCH_TERMINATED");
  const termination = terminations[0];
  if (
    terminations.length !== 1 ||
    termination?.details?.status !== status ||
    termination.details.endedAtMs !== end
  ) {
    flag("TERMINATION_EVENT_MISMATCH");
  }
  const terminatedAt = termination === undefined ? events.length : events.indexOf(termination);
  if (
    events.slice(0, terminatedAt).some((e) => e.timestampMs > end) ||
    events.slice(terminatedAt + 1).some((e) => !WATCH_TEARDOWN_EVENTS.has(e.type))
  ) {
    flag("EVENT_AFTER_TERMINATION");
  }
}

/**
 * Control frames the history counts but does not record: the frame that ends a run (over the
 * limit, or a pong after its deadline).
 */
function controlFrameEventViolation(h: ParsedWatchHistory, matchedEvents: number): boolean {
  const { status, n, ofType } = h;
  const missingPongs =
    n.pongsReceivedCount - matchedEvents - ofType("UNSOLICITED_OR_UNMATCHED_PONG_RECEIVED").length;
  const missingServerPings = n.serverPingsReceivedCount - ofType("SERVER_PING_RECEIVED").length;
  const unrecordedPong =
    status === "CONTROL_FRAME_LIMIT_EXCEEDED" || status === "KEEPALIVE_TIMEOUT" ? 1 : 0;
  const unrecordedServerPing = status === "CONTROL_FRAME_LIMIT_EXCEEDED" ? 1 : 0;
  return (
    missingPongs < 0 ||
    missingServerPings < 0 ||
    missingPongs > unrecordedPong ||
    missingServerPings > unrecordedServerPing ||
    missingPongs + missingServerPings > 1
  );
}

/** Sections 4-6 of the single-connection policies (15-minute and four-hour), unchanged. */
function singleConnectionHistoryViolations(
  h: ParsedWatchHistory,
  limits: BoundedAmmV4CreationWatchLimits,
): void {
  const { obs, start, n, frames, flag, ofType } = h;
  const tolerance = WATCH_TIMING_TOLERANCE_MS;
  const end = h.end;

  // 4. Keepalive: one event per counted ping, none before its interval after the subscription
  //    was dispatched; each matched pong after its ping and within the pong timeout.
  const pings = ofType("CLIENT_PING_SENT");
  const dispatched = ofType("SUBSCRIBE_DISPATCHED")[0];
  if (
    pings.length !== n.clientPingsSentCount ||
    pings.some((p, i) => p.details?.pingNumber !== i + 1)
  ) {
    flag("PING_EVENTS_INCONSISTENT");
  } else if (
    pings.length > 0 &&
    (dispatched === undefined ||
      pings.some(
        (p, i) =>
          p.timestampMs < dispatched.timestampMs + (i + 1) * limits.pingIntervalMs - tolerance,
      ))
  ) {
    flag("KEEPALIVE_CADENCE_INVALID");
  }
  const matched = ofType("PONG_MATCHED");
  if (
    matched.length !== n.matchedPongsCount ||
    n.matchedPongsCount > n.pongsReceivedCount ||
    matched.some((m, i) => m.details?.matchedCount !== i + 1)
  ) {
    flag("PONG_EVENTS_INCONSISTENT");
  } else if (
    matched.some((m, i) => {
      const ping = pings[i];
      return (
        ping === undefined ||
        m.timestampMs < ping.timestampMs ||
        m.timestampMs - ping.timestampMs > limits.pongTimeoutMs + tolerance
      );
    })
  ) {
    flag("PONG_TIMING_INVALID");
  }
  // The control frame that ends a run (over the limit, or a pong after its deadline) is counted
  // but not recorded as an event.
  if (controlFrameEventViolation(h, matched.length)) flag("CONTROL_FRAME_EVENTS_INCONSISTENT");

  // 5. The acknowledgement: recorded once, before its deadline, for the recorded subscription.
  const acks = ofType("SUBSCRIBE_ACKNOWLEDGED");
  if (
    obs.subscriptionId === null
      ? acks.length !== 0
      : acks.length !== 1 ||
        acks[0]!.details?.subscriptionId !== obs.subscriptionId ||
        acks[0]!.timestampMs >= start + limits.ackTimeoutMs + tolerance
  ) {
    flag("ACKNOWLEDGEMENT_INCONSISTENT");
  }

  // 6. Frames: in order inside the watch, at most one outgoing (first), one per counted message.
  if (
    frames.some(
      (f, i) =>
        f.timestampMs < start ||
        f.timestampMs > end ||
        (i > 0 && f.timestampMs < frames[i - 1]!.timestampMs),
    )
  ) {
    flag("FRAME_CHRONOLOGY_INVALID");
  }
  const outgoing = frames.filter((f) => f.direction === "OUTGOING").length;
  if (outgoing > 1 || (outgoing === 1 && frames[0]!.direction !== "OUTGOING")) {
    flag("OUTGOING_FRAMES_INVALID");
  }
  if (frames.length - outgoing !== n.messagesReceivedCount) flag("MESSAGE_FRAMES_INCONSISTENT");
}

/** Events only the one-reconnect collector records. */
const RECONNECT_EVENT_TYPES: ReadonlySet<string> = new Set([
  "CONNECTION_ATTEMPT",
  "TRANSPORT_LOST",
  "PING_ABANDONED",
  "RECONNECT_SCHEDULED",
]);

/** Observation fields only the one-reconnect collector records. */
const RECONNECT_OBSERVATION_FIELDS = [
  "reconnectsUsed",
  "connections",
  "disconnectedIntervals",
  "subscribedMs",
  "staleTransportEventsIgnored",
] as const;

/** Any trace of the one-reconnect collector: its events, fields or per-connection frame tags. */
function hasReconnectShape(h: ParsedWatchHistory): boolean {
  return (
    h.events.some((e) => RECONNECT_EVENT_TYPES.has(e.type)) ||
    RECONNECT_OBSERVATION_FIELDS.some((k) => k in h.obs) ||
    h.frames.some((f) => "connection" in f)
  );
}

/**
 * Judges a watch history by the reviewed run policy it is bound to, whatever its outcome: the
 * ceiling and keepalive timing, and every counter against its limit and against the retained
 * events and frames. A quiet, disconnected, rejected or cancelled run is held to the same policy as
 * a captured one, so a history cannot be relabelled to the other policy (or claim another duration)
 * and still read as an honest run that is merely not eligible for selection.
 *
 * The two single-connection policies keep their rules exactly; a history that shows any trace of
 * a reconnect (its events, fields or frame tags) additionally fails RECONNECT_NOT_IN_POLICY there.
 * The one-reconnect policy is judged per connection segment by its own rules (R1-R11).
 *
 * Returns every violation found, or an empty list. A structurally malformed history returns only
 * its structural problem.
 */
export function watchHistoryPolicyViolations(
  watchResult: unknown,
  policy: ReviewedWatchRunPolicy,
  options: WatchHistoryCheckOptions = {},
): string[] {
  const h = parseWatchHistory(watchResult);
  if (Array.isArray(h)) return h;
  if (policy.sealed.reconnect !== undefined) {
    return reconnectHistoryViolations(h, policy, options);
  }
  commonHistoryViolations(h, policy.collectorLimits);
  singleConnectionHistoryViolations(h, policy.collectorLimits);
  if (hasReconnectShape(h)) h.flag("RECONNECT_NOT_IN_POLICY");
  return h.found;
}

/** What the collector does with the first frame on a connection awaiting its acknowledgement. */
type PreAckClass =
  | { readonly kind: "ACK"; readonly subscriptionId: number }
  | { readonly kind: "REJECTED" }
  | { readonly kind: "MALFORMED" };

/** Mirrors the reviewed collector's acknowledgement handling, without side effects. */
function classifyPreAckFrame(payload: string, requestId: number): PreAckClass {
  let msg: unknown;
  try {
    msg = JSON.parse(payload);
  } catch {
    return { kind: "MALFORMED" };
  }
  if (!isRecord(msg) || msg.jsonrpc !== "2.0" || msg.id !== requestId) return { kind: "MALFORMED" };
  if ("error" in msg && msg.error !== null && msg.error !== undefined) return { kind: "REJECTED" };
  if (typeof msg.result !== "number" || !Number.isSafeInteger(msg.result) || msg.result <= 0) {
    return { kind: "MALFORMED" };
  }
  return { kind: "ACK", subscriptionId: msg.result };
}

/** Events a connection segment may contain before its loss (or the end of the watch). */
const SEGMENT_EVENT_TYPES: ReadonlySet<string> = new Set([
  "TRANSPORT_OPENED",
  "SUBSCRIBE_DISPATCHED",
  "SUBSCRIBE_ACKNOWLEDGED",
  "TRANSPORT_LOST",
  "CLIENT_PING_SENT",
  "PONG_MATCHED",
  "UNSOLICITED_OR_UNMATCHED_PONG_RECEIVED",
  "SERVER_PING_RECEIVED",
  "UNEXPECTED_METHOD_IGNORED",
  "NOTIFICATION_REJECTED",
  "NOTIFICATION_FAILED",
  "NOTIFICATION_QUALIFYING",
]);

/** Events the collector records only after the connection's acknowledgement. */
const POST_ACK_EVENT_TYPES: ReadonlySet<string> = new Set([
  "UNEXPECTED_METHOD_IGNORED",
  "NOTIFICATION_REJECTED",
  "NOTIFICATION_FAILED",
  "NOTIFICATION_QUALIFYING",
]);

/** Statuses a terminal frame on the wire can produce (the frame is then the last one retained). */
const OVERFLOW_STATUSES: ReadonlySet<string> = new Set([
  "PAYLOAD_BYTE_CEILING_EXCEEDED",
  "MESSAGE_LIMIT_EXCEEDED",
]);

/** One connection segment of a one-reconnect history, as the event list shows it. */
interface ConnectionSegment {
  readonly connection: number;
  readonly attempt: HistoryEvent;
  readonly from: number;
  /** The next segment's attempt, or the termination (exclusive). */
  readonly to: number;
  opened: number;
  dispatched: number;
  acked: number;
  lost: number;
  abandoned: number;
  scheduled: number;
  readonly pings: number[];
  readonly matched: number[];
  readonly notifications: Map<string, number>;
}

/**
 * The one-reconnect policy's rules (AMM_V4_WATCH_4H_R1_V1), on top of sections 1-3: every
 * connection is a segment that starts with its sealed CONNECTION_ATTEMPT, and its frames are tagged
 * with its connection number.
 *
 * R1  RECONNECTS_EXCEED_POLICY: at most maxReconnects + 1 attempts and maxReconnects schedules;
 *     the sealed count equals the schedules.
 * R2  RECONNECT_TRIGGER_INVALID: a reconnect only after the peer closed the first connection after
 *     its acknowledgement, with no capture before it; an acknowledged first connection lost before
 *     the deadline must reconnect; a new attempt only after a scheduled reconnect.
 * R3  RECONNECT_SEQUENCE_INVALID: per segment, attempt -> opened -> dispatched -> acknowledged ->
 *     traffic -> lost or terminated; the schedule right after the loss (and the abandoned ping);
 *     the second attempt no earlier than loss + delay - RECONNECT_TIMING_TOLERANCE_MS and strictly
 *     before the cutoff; each open and dispatch strictly before its connection's acknowledgement
 *     deadline (never later than the cutoff); a close reason within 123 bytes on the wire: its
 *     stored bytes, or the recorded original length of a reason the sealer redacted
 *     (closeReasonFitsWire); a redaction record names a loss event.
 * R4  ACKNOWLEDGEMENT_INCONSISTENT: each acknowledgement once per connection, for that connection's
 *     request id, from its first incoming frame, strictly before its own deadline
 *     min(attempt + ack, cutoff).
 * R5  OUTGOING_FRAMES_INVALID / TRAFFIC_IN_DISCONNECTED_INTERVAL: one reviewed subscribe frame per
 *     opened connection (none for one that never opened), first in its segment, strictly before its
 *     acknowledgement deadline (never at or after the cutoff) and stamped exactly as its dispatch
 *     event (without a dispatch only a send failure, TRANSPORT_ERROR, may follow); an opened
 *     connection sends none only when a deadline ended the watch at its send boundary; no frame outside
 *     its connection's open interval and no event between a loss and the next attempt but the
 *     abandoned ping and the schedule. Pre-acknowledgement traffic and a terminal frame on the
 *     replacement are allowed and checked (PRE_ACK_TRAFFIC_INVALID).
 * R6  KEEPALIVE_CADENCE_INVALID / PONG_EVENTS_INCONSISTENT: cadence restarts per segment from its
 *     dispatch; pongs pair with the pings of their own segment; a ping outstanding at the loss is
 *     abandoned (exactly that ping, at most one) and never matched.
 * R7  SUBSCRIPTION_BINDING_INVALID: notifications in a segment are judged against that segment's
 *     acknowledged subscription; a qualifying one only in the last segment, last.
 * R8  RECONNECT_RECORD_MISMATCH: connections, disconnected intervals, subscribed time, reconnects
 *     and the bound subscription recomputed from the events equal the sealed values.
 * R9  The original deadline (sections 1-3): one start, the duration within the ceiling, a quiet
 *     run reaches it even when it ends disconnected; a reopen, send or acknowledgement after the
 *     deadline is refused (R3, R4).
 * R10 SECOND_LOSS_NOT_TERMINAL: every loss is followed by the reconnect schedule or by the
 *     TRANSPORT_CLOSED termination, and TRANSPORT_CLOSED only follows a loss.
 * R11 Counters cumulative against the limits (section 2) and equal to the events and frames.
 */
function reconnectHistoryViolations(
  h: ParsedWatchHistory,
  policy: ReviewedWatchRunPolicy,
  options: WatchHistoryCheckOptions,
): string[] {
  const limits = policy.collectorLimits;
  const reconnect = policy.sealed.reconnect as ReviewedWatchReconnectPolicy;
  const tolerance = WATCH_TIMING_TOLERANCE_MS;
  const { obs, status, start, end, n, events, frames, flag, ofType } = h;
  const deadline = start + limits.watchCeilingMs;
  const redacted = new Set(options.redactedFrameIndexes ?? []);
  const redactedReasons = options.redactedCloseReasons ?? new Map<number, number>();
  // A redaction record names a loss event (its reason is then judged with the allowance).
  for (const i of redactedReasons.keys()) {
    if (events[i]?.type !== "TRANSPORT_LOST") flag("RECONNECT_SEQUENCE_INVALID");
  }

  // Structure of the reconnect record and the frame tags.
  const connectionsRecord = obs.connections;
  const intervalsRecord = obs.disconnectedIntervals;
  if (
    !isSafeTime(obs.reconnectsUsed) ||
    !Array.isArray(connectionsRecord) ||
    !Array.isArray(intervalsRecord) ||
    !isSafeTime(obs.subscribedMs) ||
    !isSafeTime(obs.staleTransportEventsIgnored)
  ) {
    return ["RECONNECT_RECORD_MALFORMED"];
  }
  if (!frames.every((f) => f.connection === 1 || f.connection === 2)) {
    return ["FRAME_CONNECTION_INVALID"];
  }

  commonHistoryViolations(h, limits);

  const terminations = ofType("WATCH_TERMINATED");
  const termIdx = terminations.length === 1 ? events.indexOf(terminations[0]!) : events.length;
  const conn = (e: HistoryEvent | undefined) => e?.details?.connection;

  // R1 / R3: the attempts, in order, each sealed before its factory call.
  const attemptIdx = events.flatMap((e, i) => (e.type === "CONNECTION_ATTEMPT" ? [i] : []));
  const scheduleCount = ofType("RECONNECT_SCHEDULED").length;
  if (
    attemptIdx.length > reconnect.maxReconnects + 1 ||
    scheduleCount > reconnect.maxReconnects ||
    obs.reconnectsUsed !== scheduleCount
  ) {
    flag("RECONNECTS_EXCEED_POLICY");
  }
  if (attemptIdx.length === 0) {
    // Only an abort before anything was attempted ends a watch without an attempt.
    if (status !== "OPERATOR_CANCELLED" || termIdx !== 1 || frames.length > 0) {
      flag("RECONNECT_SEQUENCE_INVALID");
    }
  } else if (attemptIdx[0] !== 1 || attemptIdx.some((i) => i > termIdx)) {
    flag("RECONNECT_SEQUENCE_INVALID");
  }

  // Walk each segment.
  const segments: ConnectionSegment[] = [];
  for (const [k, from] of attemptIdx.entries()) {
    const c = k + 1;
    const attempt = events[from]!;
    const to = Math.min(attemptIdx[k + 1] ?? termIdx, termIdx);
    const expectedAckDeadline = Math.min(attempt.timestampMs + limits.ackTimeoutMs, deadline);
    if (conn(attempt) !== c || attempt.details?.requestId !== c) {
      flag("RECONNECT_SEQUENCE_INVALID");
    }
    if (attempt.details?.ackDeadlineAtMs !== expectedAckDeadline) {
      flag("ACKNOWLEDGEMENT_INCONSISTENT");
    }
    // No attempt at or after the absolute cutoff.
    if (attempt.timestampMs >= deadline) flag("RECONNECT_SEQUENCE_INVALID");
    const s: ConnectionSegment = {
      connection: c,
      attempt,
      from,
      to,
      opened: -1,
      dispatched: -1,
      acked: -1,
      lost: -1,
      abandoned: -1,
      scheduled: -1,
      pings: [],
      matched: [],
      notifications: new Map(),
    };
    for (let i = from + 1; i < to; i++) {
      const e = events[i]!;
      if (s.lost >= 0) {
        // Between a loss and the next attempt (or the end): only the abandoned ping (directly after
        // the loss) and the schedule.
        if (
          e.type === "PING_ABANDONED" &&
          s.abandoned < 0 &&
          s.scheduled < 0 &&
          i === s.lost + 1 &&
          conn(e) === c
        ) {
          s.abandoned = i;
        } else if (e.type === "RECONNECT_SCHEDULED" && s.scheduled < 0) {
          s.scheduled = i;
          if (
            conn(e) !== c + 1 ||
            e.details?.delayMs !== reconnect.delayMs ||
            e.details?.reconnectsUsed !== 1
          ) {
            flag("RECONNECT_SEQUENCE_INVALID");
          }
        } else {
          flag("TRAFFIC_IN_DISCONNECTED_INTERVAL");
        }
        continue;
      }
      if (!SEGMENT_EVENT_TYPES.has(e.type)) {
        flag(
          RECONNECT_EVENT_TYPES.has(e.type)
            ? "RECONNECT_SEQUENCE_INVALID"
            : "EVENT_SEQUENCE_INVALID",
        );
        continue;
      }
      if (POST_ACK_EVENT_TYPES.has(e.type)) {
        if (s.acked < 0) flag("SUBSCRIPTION_BINDING_INVALID");
        s.notifications.set(e.type, (s.notifications.get(e.type) ?? 0) + 1);
      }
      switch (e.type) {
        case "TRANSPORT_OPENED":
          if (s.opened >= 0 || conn(e) !== c) flag("RECONNECT_SEQUENCE_INVALID");
          // Judged at its own reading: before the acknowledgement deadline (and the cutoff).
          if (e.timestampMs >= expectedAckDeadline) flag("RECONNECT_SEQUENCE_INVALID");
          s.opened = i;
          break;
        case "SUBSCRIBE_DISPATCHED":
          if (
            s.dispatched >= 0 ||
            s.opened < 0 ||
            i !== s.opened + 1 ||
            conn(e) !== c ||
            e.details?.requestId !== c ||
            e.details?.feeDestination !== RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION ||
            // No dispatch at or after this connection's acknowledgement deadline or the cutoff.
            e.timestampMs >= expectedAckDeadline
          ) {
            flag("RECONNECT_SEQUENCE_INVALID");
          }
          s.dispatched = i;
          break;
        case "SUBSCRIBE_ACKNOWLEDGED":
          if (
            s.acked >= 0 ||
            s.dispatched < 0 ||
            conn(e) !== c ||
            !isSafeTime(e.details?.subscriptionId) ||
            (e.details?.subscriptionId as number) <= 0 ||
            // No acknowledgement at or after its deadline (never later than the cutoff).
            e.timestampMs >= expectedAckDeadline
          ) {
            flag("ACKNOWLEDGEMENT_INCONSISTENT");
          }
          s.acked = i;
          break;
        case "TRANSPORT_LOST":
          if (
            conn(e) !== c ||
            !isSafeTime(e.details?.code) ||
            // At most 123 bytes on the wire; a marker earns an allowance only when the sealer
            // recorded this reason as redacted.
            !closeReasonFitsWire(e.details?.reason, redactedReasons.get(i)) ||
            e.details?.subscriptionId !==
              (s.acked >= 0 ? events[s.acked]!.details?.subscriptionId : null) ||
            e.details?.sinceAckMs !==
              (s.acked >= 0 ? e.timestampMs - events[s.acked]!.timestampMs : null)
          ) {
            flag("RECONNECT_SEQUENCE_INVALID");
          }
          s.lost = i;
          break;
        case "CLIENT_PING_SENT":
          if (s.dispatched < 0) flag("KEEPALIVE_CADENCE_INVALID");
          s.pings.push(i);
          break;
        case "PONG_MATCHED":
          s.matched.push(i);
          break;
        default:
          break;
      }
    }

    // The end of the segment.
    if (s.lost >= 0) {
      const lossAt = events[s.lost]!.timestampMs;
      if (s.scheduled >= 0) {
        // R2: the one reconnect, only after the acknowledged first connection was lost.
        const qualifiedBefore = events
          .slice(0, s.lost)
          .some((e) => e.type === "NOTIFICATION_QUALIFYING");
        if (c !== 1 || s.acked < 0 || qualifiedBefore || lossAt >= deadline) {
          flag("RECONNECT_TRIGGER_INVALID");
        }
        if (s.abandoned >= 0) {
          // R6: exactly the outstanding ping, the segment's last, never matched.
          const lastPing = s.pings[s.pings.length - 1];
          const lastPingNumber =
            lastPing === undefined ? undefined : events[lastPing]!.details?.pingNumber;
          if (
            events[s.abandoned]!.details?.pingNumber !== lastPingNumber ||
            lastPingNumber === undefined ||
            s.matched.length >= s.pings.length
          ) {
            flag("PONG_EVENTS_INCONSISTENT");
          }
        } else if (s.pings.length > s.matched.length) {
          // An outstanding ping at a reconnect is always recorded as abandoned.
          flag("PONG_EVENTS_INCONSISTENT");
        }
        if (to === termIdx) {
          // The watch ended during the delay: only the ceiling or an operator cancellation.
          if (
            !(status === "NO_QUALIFYING_NOTIFICATION_OBSERVED" || status === "OPERATOR_CANCELLED")
          ) {
            flag("RECONNECT_SEQUENCE_INVALID");
          }
        } else {
          const next = events[to]!;
          if (
            next.timestampMs < lossAt + reconnect.delayMs - RECONNECT_TIMING_TOLERANCE_MS ||
            next.timestampMs >= deadline
          ) {
            flag("RECONNECT_SEQUENCE_INVALID");
          }
        }
      } else {
        // R10: a loss without a reconnect ends the watch at once, as TRANSPORT_CLOSED.
        if (to !== termIdx || s.lost !== termIdx - 1 || status !== "TRANSPORT_CLOSED") {
          flag("SECOND_LOSS_NOT_TERMINAL");
        }
        if (s.abandoned >= 0) flag("PONG_EVENTS_INCONSISTENT");
        // R2: an acknowledged first connection lost before the deadline must have reconnected.
        if (c === 1 && s.acked >= 0 && reconnect.maxReconnects > 0 && lossAt < deadline) {
          flag("RECONNECT_TRIGGER_INVALID");
        }
      }
    } else if (to !== termIdx) {
      // R2: a new attempt without a loss and a schedule.
      flag("RECONNECT_TRIGGER_INVALID");
    }
    segments.push(s);
  }
  // R10: TRANSPORT_CLOSED only directly after a loss.
  if (status === "TRANSPORT_CLOSED" && events[termIdx - 1]?.type !== "TRANSPORT_LOST") {
    flag("SECOND_LOSS_NOT_TERMINAL");
  }
  const last = segments[segments.length - 1];
  // A watch that ended in the gap after the last segment's loss.
  const endedInGap = last !== undefined && last.scheduled >= 0;

  // R6: pings and pongs, cumulative numbering; cadence restarts per segment.
  const pings = ofType("CLIENT_PING_SENT");
  if (
    pings.length !== n.clientPingsSentCount ||
    pings.some((p, i) => p.details?.pingNumber !== i + 1)
  ) {
    flag("PING_EVENTS_INCONSISTENT");
  } else {
    for (const s of segments) {
      const dispatchedAt = s.dispatched >= 0 ? events[s.dispatched]!.timestampMs : null;
      if (
        s.pings.length > 0 &&
        (dispatchedAt === null ||
          s.pings.some(
            (pi, k) =>
              events[pi]!.timestampMs < dispatchedAt + (k + 1) * limits.pingIntervalMs - tolerance,
          ))
      ) {
        flag("KEEPALIVE_CADENCE_INVALID");
      }
    }
  }
  const matched = ofType("PONG_MATCHED");
  if (
    matched.length !== n.matchedPongsCount ||
    n.matchedPongsCount > n.pongsReceivedCount ||
    matched.some((m, i) => m.details?.matchedCount !== i + 1) ||
    ofType("PING_ABANDONED").length > scheduleCount
  ) {
    flag("PONG_EVENTS_INCONSISTENT");
  } else {
    // Pair matched pongs with the pings in order, skipping abandoned ones; each pair in one segment.
    const abandonedNumbers = new Set(
      segments.filter((s) => s.abandoned >= 0).map((s) => events[s.abandoned]!.details?.pingNumber),
    );
    const pairable = events
      .map((e, i) => ({ e, i }))
      .filter(
        (x) => x.e.type === "CLIENT_PING_SENT" && !abandonedNumbers.has(x.e.details?.pingNumber),
      );
    const segmentOf = (i: number) => segments.findIndex((s) => i > s.from && i < s.to);
    const pongIdx = events.flatMap((e, i) => (e.type === "PONG_MATCHED" ? [i] : []));
    if (
      pongIdx.some((mi, k) => {
        const ping = pairable[k];
        const m = events[mi]!;
        return (
          ping === undefined ||
          segmentOf(ping.i) !== segmentOf(mi) ||
          mi < ping.i ||
          m.timestampMs < ping.e.timestampMs ||
          m.timestampMs - ping.e.timestampMs > limits.pongTimeoutMs + tolerance
        );
      })
    ) {
      flag("PONG_TIMING_INVALID");
    }
  }
  if (controlFrameEventViolation(h, matched.length)) flag("CONTROL_FRAME_EVENTS_INCONSISTENT");

  // Frames: in order inside the watch, tags non-decreasing, one per counted message.
  if (
    frames.some(
      (f, i) =>
        f.timestampMs < start ||
        f.timestampMs > end ||
        (i > 0 && f.timestampMs < frames[i - 1]!.timestampMs),
    )
  ) {
    flag("FRAME_CHRONOLOGY_INVALID");
  }
  if (
    frames.some(
      (f, i) =>
        (f.connection as number) > segments.length ||
        (i > 0 && (f.connection as number) < (frames[i - 1]!.connection as number)),
    )
  ) {
    flag("FRAME_CONNECTION_INVALID");
  }
  const outgoingCount = frames.filter((f) => f.direction === "OUTGOING").length;
  if (frames.length - outgoingCount !== n.messagesReceivedCount) {
    flag("MESSAGE_FRAMES_INCONSISTENT");
  }

  // R4 / R5 / R7 per segment.
  for (const s of segments) {
    const c = s.connection;
    const own = frames.map((f, i) => ({ f, i })).filter((x) => x.f.connection === c);
    const openedAt = s.opened >= 0 ? events[s.opened]!.timestampMs : null;
    const endAt = s.lost >= 0 ? events[s.lost]!.timestampMs : end;
    // R5: frames only while this connection was open; none at all if it never opened.
    if (
      own.some(({ f }) => openedAt === null || f.timestampMs < openedAt || f.timestampMs > endAt)
    ) {
      flag("TRAFFIC_IN_DISCONNECTED_INTERVAL");
    }
    if (openedAt === null) continue;
    const outgoing = own.filter(({ f }) => f.direction === "OUTGOING");
    const first = own[0];
    const segmentAckDeadline = Math.min(s.attempt.timestampMs + limits.ackTimeoutMs, deadline);
    const dispatch = s.dispatched >= 0 ? events[s.dispatched]! : null;
    const endsAtOpen = s.opened === termIdx - 1;
    if (outgoing.length === 0) {
      // Refused at the send boundary: the open was the last event and a deadline ended the watch.
      if (
        own.length > 0 ||
        dispatch !== null ||
        !endsAtOpen ||
        !(status === "NO_QUALIFYING_NOTIFICATION_OBSERVED" || status === "SUBSCRIBE_ACK_TIMEOUT")
      ) {
        flag("OUTGOING_FRAMES_INVALID");
      }
    } else if (
      outgoing.length !== 1 ||
      first === undefined ||
      first.f.direction !== "OUTGOING" ||
      (!redacted.has(first.i) && first.f.payload !== reviewedSubscriptionPayload(c)) ||
      // Sent strictly before the deadline (never at or after the cutoff), at exactly the checked
      // timestamp its dispatch states; without a dispatch only an honest send failure follows.
      first.f.timestampMs >= segmentAckDeadline ||
      (dispatch !== null
        ? first.f.timestampMs !== dispatch.timestampMs
        : !(endsAtOpen && status === "TRANSPORT_ERROR"))
    ) {
      flag("OUTGOING_FRAMES_INVALID");
    }
    const incoming = own.filter(({ f }) => f.direction === "INCOMING");
    const lastFrameIndex = frames.length - 1;
    const isCheckable = (x: { f: HistoryFrame; i: number }) =>
      !redacted.has(x.i) && x.f.isComplete === true && typeof x.f.payload === "string";
    if (s.acked >= 0) {
      // R4: the first incoming frame is this connection's acknowledgement.
      const ackEvent = events[s.acked]!;
      const ackFrame = incoming[0];
      if (
        ackFrame === undefined ||
        ackFrame.f.timestampMs > ackEvent.timestampMs ||
        (isCheckable(ackFrame) &&
          (() => {
            const k = classifyPreAckFrame(ackFrame.f.payload as string, c);
            return k.kind !== "ACK" || k.subscriptionId !== ackEvent.details?.subscriptionId;
          })())
      ) {
        flag("ACKNOWLEDGEMENT_INCONSISTENT");
      }
      // R7: every later frame judged against this connection's own subscription.
      const subscriptionId = ackEvent.details?.subscriptionId as number;
      const counts = new Map<string, number>();
      let checkable = true;
      for (const x of incoming.slice(1)) {
        if (x.f.overflow === true || x.f.isComplete !== true) {
          if (x.i !== lastFrameIndex || !OVERFLOW_STATUSES.has(status)) {
            flag("SUBSCRIPTION_BINDING_INVALID");
          }
          continue;
        }
        if (!isCheckable(x)) {
          checkable = false;
          continue;
        }
        const k = classifyPostAckFrame(x.f.payload as string, subscriptionId);
        if (k.kind === "TERMINATES") {
          if (x.i !== lastFrameIndex || status !== "MALFORMED_FRAME") {
            flag("SUBSCRIPTION_BINDING_INVALID");
          }
        } else if (k.kind === "QUALIFYING") {
          if (x.i !== lastFrameIndex || status !== "NOTIFICATION_CAPTURED" || s !== last) {
            flag("SUBSCRIPTION_BINDING_INVALID");
          }
        } else {
          const type =
            k.kind === "IGNORED"
              ? "UNEXPECTED_METHOD_IGNORED"
              : k.kind === "REJECTED"
                ? "NOTIFICATION_REJECTED"
                : "NOTIFICATION_FAILED";
          counts.set(type, (counts.get(type) ?? 0) + 1);
        }
      }
      if (
        checkable &&
        ["UNEXPECTED_METHOD_IGNORED", "NOTIFICATION_REJECTED", "NOTIFICATION_FAILED"].some(
          (t) => (counts.get(t) ?? 0) !== (s.notifications.get(t) ?? 0),
        )
      ) {
        flag("SUBSCRIPTION_BINDING_INVALID");
      }
      // A wrong-subscription rejection names this connection's subscription as the expected one.
      if (
        events
          .slice(s.acked + 1, s.lost >= 0 ? s.lost : s.to)
          .some(
            (e) =>
              e.type === "NOTIFICATION_REJECTED" &&
              e.details?.reason === "WRONG_SUBSCRIPTION_ID" &&
              e.details?.expected !== subscriptionId,
          )
      ) {
        flag("SUBSCRIPTION_BINDING_INVALID");
      }
    } else if (incoming.length > 0) {
      // Pre-acknowledgement traffic on the wire: one terminal frame, the last retained.
      const x = incoming[0]!;
      let ok = incoming.length === 1 && x.i === lastFrameIndex && s === last;
      if (ok && (x.f.overflow === true || x.f.isComplete !== true)) {
        ok = OVERFLOW_STATUSES.has(status);
      } else if (ok && isCheckable(x)) {
        const k = classifyPreAckFrame(x.f.payload as string, c);
        ok =
          (k.kind === "REJECTED" && status === "SUBSCRIBE_REJECTED") ||
          (k.kind === "MALFORMED" && status === "MALFORMED_FRAME");
      } else if (ok) {
        ok = status === "SUBSCRIBE_REJECTED" || status === "MALFORMED_FRAME";
      }
      if (!ok) flag("PRE_ACK_TRAFFIC_INVALID");
    }
  }
  if (
    n.rejectedNotificationsCount !== ofType("NOTIFICATION_REJECTED").length ||
    n.failedNotificationsCount !== ofType("NOTIFICATION_FAILED").length
  ) {
    flag("NOTIFICATION_COUNTS_INCONSISTENT");
  }

  // R7: one qualifying notification at most, in the last segment, ending the watch.
  const qualifying = ofType("NOTIFICATION_QUALIFYING");
  if (
    (status === "NOTIFICATION_CAPTURED") !== (qualifying.length === 1) ||
    qualifying.length > 1 ||
    (qualifying.length === 1 &&
      (last === undefined ||
        endedInGap ||
        events.indexOf(qualifying[0]!) <= last.acked ||
        events.indexOf(qualifying[0]!) !== termIdx - 1))
  ) {
    flag("SUBSCRIPTION_BINDING_INVALID");
  }

  // The termination agrees with the phase it ended in.
  const lastAckDeadline =
    last === undefined ? null : Math.min(last.attempt.timestampMs + limits.ackTimeoutMs, deadline);
  if (
    ((status === "SUBSCRIBE_ACK_TIMEOUT" || status === "SUBSCRIBE_REJECTED") &&
      (last === undefined || last.acked >= 0 || endedInGap)) ||
    (status === "SUBSCRIBE_ACK_TIMEOUT" && lastAckDeadline !== null && end < lastAckDeadline)
  ) {
    flag("TERMINATION_PHASE_INCONSISTENT");
  }

  // R8: the sealed reconnect record equals its recomputation from the events.
  const recomputedConnections = segments.map((s) => {
    const ack = s.acked >= 0 ? events[s.acked]! : null;
    const lost = s.lost >= 0 ? events[s.lost]! : null;
    return {
      index: s.connection,
      attemptedAtMs: s.attempt.timestampMs,
      ackDeadlineAtMs: Math.min(s.attempt.timestampMs + limits.ackTimeoutMs, deadline),
      requestId: s.connection,
      openedAtMs: s.opened >= 0 ? events[s.opened]!.timestampMs : null,
      subscribeDispatchedAtMs: s.dispatched >= 0 ? events[s.dispatched]!.timestampMs : null,
      acknowledgedAtMs: ack?.timestampMs ?? null,
      subscriptionId: (ack?.details?.subscriptionId as number | undefined) ?? null,
      endedAtMs: lost?.timestampMs ?? end,
      endedBy: lost ? "PEER_CLOSE" : "WATCH_TERMINATED",
      closeCode: (lost?.details?.code as number | undefined) ?? null,
      closeReason: (lost?.details?.reason as string | null | undefined) ?? null,
    };
  });
  const recomputedIntervals = segments
    .filter((s) => s.scheduled >= 0)
    .map((s) => {
      const fromMs = events[s.lost]!.timestampMs;
      const next = segments[segments.indexOf(s) + 1];
      const reack = next !== undefined && next.acked >= 0 ? events[next.acked]! : null;
      const toMs = reack?.timestampMs ?? end;
      return {
        fromMs,
        toMs,
        durationMs: toMs - fromMs,
        endedBy: reack ? "REACKNOWLEDGED" : "WATCH_ENDED",
      };
    });
  const recomputedSubscribedMs = recomputedConnections.reduce(
    (sum, c) => (c.acknowledgedAtMs === null ? sum : sum + (c.endedAtMs - c.acknowledgedAtMs)),
    0,
  );
  const boundSubscription =
    last === undefined || endedInGap || last.acked < 0
      ? null
      : (events[last.acked]!.details?.subscriptionId ?? null);
  if (
    canonicalJson(connectionsRecord) !== canonicalJson(recomputedConnections) ||
    canonicalJson(intervalsRecord) !== canonicalJson(recomputedIntervals) ||
    obs.subscribedMs !== recomputedSubscribedMs ||
    obs.reconnectsUsed !== scheduleCount ||
    (scheduleCount === 0 && obs.staleTransportEventsIgnored !== 0)
  ) {
    flag("RECONNECT_RECORD_MISMATCH");
  }
  if (obs.subscriptionId !== boundSubscription) flag("ACKNOWLEDGEMENT_INCONSISTENT");
  return h.found;
}

/**
 * Pure verification of the discovery proof chain from the collector's retained application frames.
 *
 * The retained history must be one the reviewed collector could have produced and still captured:
 * 1. Status NOTIFICATION_CAPTURED (matching the observations), notification present, teardown
 *    settled without failure.
 * 2. Exactly one OUTGOING frame, first, byte-identical to the reviewed subscription payload.
 * 3. The next frame is the acknowledgement (id 1, jsonrpc 2.0, no error, positive safe integer
 *    result), received before the acknowledgement deadline.
 * 4. Every later frame but the last is one the collector survives without capturing (ignored,
 *    rejected or failed notifications); the last frame is the first qualifying notification.
 * 5. Every frame is complete (an overflow frame terminates the collector), its byte length is the
 *    UTF-8 length of its payload, and timestamps are non-decreasing within the watch interval.
 * 6. Counters (messages, payload bytes, rejected and failed notifications), subscription id,
 *    notification metadata (signature, slot, logs, receipt time) and the capture and termination
 *    events agree with what the frames imply.
 * 7. With `nowMs`, no recorded time lies in the future.
 *
 * The ceilings are those of `options.watchPolicy`, a reviewed policy (default: the original
 * 15-minute policy); an unreviewed policy is refused (throws) before anything is judged.
 * The receipt time is the qualifying frame's timestamp.
 */
export function validateWatchedDiscoveryEvidence(
  watchResult: BoundedAmmV4CreationWatchResult,
  options: {
    readonly nowMs?: number | undefined;
    readonly watchPolicy?: ReviewedWatchPolicy | undefined;
  } = {},
): WatchedDiscoveryVerificationResult {
  const runPolicy = reviewedRunPolicyOrThrow(options.watchPolicy);
  if (runPolicy.sealed.reconnect !== undefined) {
    return validateReconnectDiscoveryEvidence(watchResult, runPolicy, options.nowMs);
  }
  const policy = runPolicy.sealed;
  const invalid = (reason: string): WatchedDiscoveryVerificationResult => ({
    ok: false,
    status: "DISCOVERY_EVIDENCE_INVALID",
    reason,
  });
  const tampered = (reason: string): WatchedDiscoveryVerificationResult => ({
    ok: false,
    status: "DISCOVERY_TAMPERED",
    reason,
  });

  if (watchResult.status !== "NOTIFICATION_CAPTURED") {
    return invalid(`Collector status was ${watchResult.status}, expected NOTIFICATION_CAPTURED`);
  }
  const notification = watchResult.notification;
  if (notification === null) return invalid("Collector notification data was null");
  const obs = watchResult.observations;
  if (obs.terminationStatus !== watchResult.status) {
    return tampered("Observation termination status does not match the result status");
  }
  if (!obs.cleanupSettled) return invalid("Collector teardown did not settle within bounds");
  if (obs.cleanupFailed) {
    return invalid(
      `Collector teardown failed: ${obs.cleanupFailureReason ?? "unknown cleanup failure"}`,
    );
  }

  // Chronology of the watch itself.
  if (
    !isSafeTime(obs.startedAtMs) ||
    !isSafeTime(obs.endedAtMs) ||
    obs.endedAtMs < obs.startedAtMs
  ) {
    return invalid("Watch start/end times are invalid or out of order");
  }
  if (obs.durationMs !== obs.endedAtMs - obs.startedAtMs) {
    return tampered("Watch duration does not equal end minus start");
  }
  if (options.nowMs !== undefined && obs.endedAtMs > options.nowMs) {
    return invalid("Watch end time lies in the future");
  }

  const frames = obs.applicationFrames;
  if (!Array.isArray(frames) || frames.length < 3) {
    return invalid(
      "Retained frames cannot contain a subscription, acknowledgement and notification",
    );
  }

  // Every frame: complete, faithful byte accounting, ordered within the watch interval.
  let previousTs = obs.startedAtMs;
  for (const [i, f] of frames.entries()) {
    if (!f.isComplete || typeof f.payload !== "string" || f.overflow === true) {
      return invalid(
        `Frame #${i} is incomplete or overflowed; the collector would have terminated`,
      );
    }
    if (f.direction !== "INCOMING" && f.direction !== "OUTGOING") {
      return invalid(`Frame #${i} has an invalid direction`);
    }
    if (f.byteLength !== Buffer.byteLength(f.payload, "utf8")) {
      return invalid(`Frame #${i} byte length does not match its retained payload`);
    }
    if (!isSafeTime(f.timestampMs) || f.timestampMs < previousTs) {
      return invalid(`Frame #${i} timestamp is invalid or out of order`);
    }
    if (f.timestampMs > obs.endedAtMs || f.timestampMs >= obs.startedAtMs + policy.watchCeilingMs) {
      return invalid(`Frame #${i} timestamp lies outside the watch interval`);
    }
    previousTs = f.timestampMs;
  }

  // 1. Exactly one outgoing frame, first, with the exact reviewed subscription policy.
  if (
    frames.filter((f) => f.direction === "OUTGOING").length !== 1 ||
    frames[0]!.direction !== "OUTGOING"
  ) {
    return invalid("Expected exactly one outgoing subscription frame, first in the history");
  }
  if (frames[0]!.payload !== REVIEWED_SUBSCRIPTION_PAYLOAD) {
    return tampered(
      `Outgoing subscription frame differs from the reviewed policy (mentions only ${RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION}, commitment confirmed)`,
    );
  }

  // 2. The acknowledgement must be the next frame (anything else would have terminated the collector).
  const ackFrame = frames[1]!;
  let ack: unknown;
  try {
    ack = JSON.parse(ackFrame.payload as string);
  } catch {
    return invalid("Acknowledgement frame is not valid JSON");
  }
  if (
    !isRecord(ack) ||
    ack.jsonrpc !== "2.0" ||
    ack.id !== REVIEWED_SUBSCRIPTION_REQUEST_ID ||
    (ack.error !== undefined && ack.error !== null) ||
    typeof ack.result !== "number" ||
    !Number.isSafeInteger(ack.result) ||
    ack.result <= 0
  ) {
    return invalid("Frame after the subscription is not a valid acknowledgement");
  }
  if (ackFrame.timestampMs >= obs.startedAtMs + policy.ackTimeoutMs) {
    return invalid("Acknowledgement arrived after the acknowledgement deadline");
  }
  const subscriptionId = ack.result;
  if (obs.subscriptionId !== subscriptionId) {
    return tampered(
      `Derived subscription ID (${subscriptionId}) does not match collector observation metadata (${String(obs.subscriptionId)})`,
    );
  }

  // 3. Intermediate frames must be survivable; the last frame must be the qualifying notification.
  let rejected = 0;
  let failed = 0;
  for (let i = 2; i < frames.length - 1; i++) {
    const c = classifyPostAckFrame(frames[i]!.payload as string, subscriptionId);
    if (c.kind === "TERMINATES") {
      return invalid(`Frame #${i} would have terminated the collector (${c.why})`);
    }
    if (c.kind === "QUALIFYING") {
      return invalid(`Frame #${i} would already have been captured; later frames are impossible`);
    }
    if (c.kind === "REJECTED") rejected++;
    if (c.kind === "FAILED") failed++;
  }
  const lastFrame = frames[frames.length - 1]!;
  const last = classifyPostAckFrame(lastFrame.payload as string, subscriptionId);
  if (last.kind !== "QUALIFYING") {
    return invalid("Last retained frame is not a qualifying creation notification");
  }

  // 4. Counters and byte accounting.
  const incoming = frames.filter((f) => f.direction === "INCOMING");
  const incomingBytes = incoming.reduce((n, f) => n + f.byteLength, 0);
  if (
    obs.messagesReceivedCount !== incoming.length ||
    obs.payloadBytesReceived !== incomingBytes ||
    obs.rejectedNotificationsCount !== rejected ||
    obs.failedNotificationsCount !== failed
  ) {
    return tampered("Collector counters do not match the retained frames");
  }
  if (incoming.length > policy.maxIncomingMessages || incomingBytes > policy.maxPayloadBytes) {
    return invalid("Retained frames exceed the reviewed collector ceilings");
  }

  // 5. Notification metadata, with the receipt time taken from the retained frame.
  const receivedAtMs = lastFrame.timestampMs;
  if (notification.signature !== last.signature) {
    return tampered(
      `Derived signature (${last.signature}) does not match collector notification signature (${notification.signature})`,
    );
  }
  if (notification.slot !== last.slot) {
    return tampered(
      `Derived slot (${last.slot}) does not match collector notification slot (${notification.slot})`,
    );
  }
  if (JSON.stringify(notification.logs) !== JSON.stringify(last.logs)) {
    return tampered("Collector notification logs do not match the retained frame");
  }
  if (
    !isSafeTime(notification.receivedAtMs) ||
    notification.receivedAtMs < receivedAtMs ||
    notification.receivedAtMs > obs.endedAtMs ||
    obs.endedAtMs - receivedAtMs > MAX_CAPTURE_SKEW_MS
  ) {
    return tampered(
      "Notification receipt time is inconsistent with its retained frame and the termination time",
    );
  }

  // 6. Capture and termination events must agree with the evidence.
  const events = Array.isArray(obs.events) ? obs.events : [];
  const qualifying = events.filter((e) => e.type === "NOTIFICATION_QUALIFYING");
  const terminated = events.filter((e) => e.type === "WATCH_TERMINATED");
  const q = qualifying[0]?.details;
  const t = terminated[0]?.details;
  if (
    qualifying.length !== 1 ||
    terminated.length !== 1 ||
    q?.signature !== notification.signature ||
    q?.slot !== notification.slot ||
    q?.receivedAtMs !== notification.receivedAtMs ||
    t?.status !== "NOTIFICATION_CAPTURED" ||
    t?.endedAtMs !== obs.endedAtMs
  ) {
    return tampered("Capture or termination events do not match the evidence");
  }

  return {
    ok: true,
    discovery: Object.freeze({
      signature: last.signature,
      slot: last.slot,
      subscriptionId,
      notificationReceivedAtMs: receivedAtMs,
      watchStartedAtMs: obs.startedAtMs,
      logs: Object.freeze([...last.logs]),
    }),
  };
}

/**
 * The discovery proof chain under the one-reconnect policy, per connection segment (frames carry
 * their connection number; each connection's acknowledgement deadline comes from its sealed
 * CONNECTION_ATTEMPT event):
 * - every segment starts with its own reviewed subscribe frame (request id = connection number),
 *   then its acknowledgement for that id before its own deadline;
 * - a segment before the last holds only frames the collector survives without capturing, judged
 *   against that segment's subscription;
 * - the last segment satisfies the single-connection chain with its own request id and
 *   subscription, ending with the qualifying notification;
 * - counters, the bound subscription, the notification metadata and the capture and termination
 *   events agree, exactly as for the single-connection policies.
 */
function validateReconnectDiscoveryEvidence(
  watchResult: BoundedAmmV4CreationWatchResult,
  runPolicy: ReviewedWatchRunPolicy,
  nowMs: number | undefined,
): WatchedDiscoveryVerificationResult {
  const policy = runPolicy.sealed;
  const invalid = (reason: string): WatchedDiscoveryVerificationResult => ({
    ok: false,
    status: "DISCOVERY_EVIDENCE_INVALID",
    reason,
  });
  const tampered = (reason: string): WatchedDiscoveryVerificationResult => ({
    ok: false,
    status: "DISCOVERY_TAMPERED",
    reason,
  });

  if (watchResult.status !== "NOTIFICATION_CAPTURED") {
    return invalid(`Collector status was ${watchResult.status}, expected NOTIFICATION_CAPTURED`);
  }
  const notification = watchResult.notification;
  if (notification === null) return invalid("Collector notification data was null");
  const obs = watchResult.observations;
  if (obs.terminationStatus !== watchResult.status) {
    return tampered("Observation termination status does not match the result status");
  }
  if (!obs.cleanupSettled) return invalid("Collector teardown did not settle within bounds");
  if (obs.cleanupFailed) {
    return invalid(
      `Collector teardown failed: ${obs.cleanupFailureReason ?? "unknown cleanup failure"}`,
    );
  }
  if (
    !isSafeTime(obs.startedAtMs) ||
    !isSafeTime(obs.endedAtMs) ||
    obs.endedAtMs < obs.startedAtMs
  ) {
    return invalid("Watch start/end times are invalid or out of order");
  }
  if (obs.durationMs !== obs.endedAtMs - obs.startedAtMs) {
    return tampered("Watch duration does not equal end minus start");
  }
  if (nowMs !== undefined && obs.endedAtMs > nowMs) {
    return invalid("Watch end time lies in the future");
  }
  const deadline = obs.startedAtMs + policy.watchCeilingMs;

  const frames = obs.applicationFrames;
  if (!Array.isArray(frames) || frames.length < 3) {
    return invalid(
      "Retained frames cannot contain a subscription, acknowledgement and notification",
    );
  }
  let previousTs = obs.startedAtMs;
  let previousConnection = 1;
  for (const [i, f] of frames.entries()) {
    if (!f.isComplete || typeof f.payload !== "string" || f.overflow === true) {
      return invalid(
        `Frame #${i} is incomplete or overflowed; the collector would have terminated`,
      );
    }
    if (f.direction !== "INCOMING" && f.direction !== "OUTGOING") {
      return invalid(`Frame #${i} has an invalid direction`);
    }
    if (f.byteLength !== Buffer.byteLength(f.payload, "utf8")) {
      return invalid(`Frame #${i} byte length does not match its retained payload`);
    }
    if (!isSafeTime(f.timestampMs) || f.timestampMs < previousTs) {
      return invalid(`Frame #${i} timestamp is invalid or out of order`);
    }
    if (f.timestampMs > obs.endedAtMs || f.timestampMs >= deadline) {
      return invalid(`Frame #${i} timestamp lies outside the watch interval`);
    }
    if (
      (f.connection !== 1 && f.connection !== 2) ||
      f.connection < previousConnection ||
      f.connection > previousConnection + 1
    ) {
      return invalid(`Frame #${i} does not carry a consistent connection number`);
    }
    previousTs = f.timestampMs;
    previousConnection = f.connection;
  }

  // Each connection's acknowledgement deadline comes from its sealed attempt event.
  const events = Array.isArray(obs.events) ? obs.events : [];
  const attempts = events.filter((e) => e.type === "CONNECTION_ATTEMPT");
  const lastConnection = frames[frames.length - 1]!.connection as number;
  if (attempts.length !== lastConnection) {
    return invalid(
      "The capturing connection is not the last connection attempt sealed in the history",
    );
  }

  let subscriptionId = 0;
  let rejected = 0;
  let failed = 0;
  let last: Extract<PostAckClass, { kind: "QUALIFYING" }> | null = null;
  for (let c = 1; c <= lastConnection; c++) {
    const own = frames.filter((f) => f.connection === c);
    const attempt = attempts[c - 1]!;
    if (attempt.details?.connection !== c || !isSafeTime(attempt.timestampMs)) {
      return invalid(`Connection ${c} has no sealed attempt event`);
    }
    // 1. Exactly one outgoing frame, first in the segment, the reviewed payload with this id.
    if (
      own.filter((f) => f.direction === "OUTGOING").length !== 1 ||
      own[0]?.direction !== "OUTGOING"
    ) {
      return invalid(
        `Expected exactly one outgoing subscription frame, first in connection ${c}'s history`,
      );
    }
    if (own[0].payload !== reviewedSubscriptionPayload(c)) {
      return tampered(
        `Outgoing subscription frame of connection ${c} differs from the reviewed policy (request id ${c}, mentions only ${RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION}, commitment confirmed)`,
      );
    }
    // 2. The acknowledgement for this connection's request id, before its own deadline.
    const ackFrame = own[1];
    if (ackFrame === undefined) {
      return invalid(`Connection ${c} has no acknowledgement frame`);
    }
    const ack = classifyPreAckFrame(ackFrame.payload as string, c);
    if (ack.kind !== "ACK") {
      return invalid(`Frame after connection ${c}'s subscription is not a valid acknowledgement`);
    }
    const ackDeadline = Math.min(attempt.timestampMs + policy.ackTimeoutMs, deadline);
    if (ackFrame.timestampMs >= ackDeadline) {
      return invalid(
        `Connection ${c}'s acknowledgement arrived after its acknowledgement deadline`,
      );
    }
    subscriptionId = ack.subscriptionId;
    // 3. Later frames: survivable, judged against this connection's own subscription.
    const later = own.slice(2);
    const isLast = c === lastConnection;
    for (const [j, f] of later.entries()) {
      const k = classifyPostAckFrame(f.payload as string, subscriptionId);
      if (isLast && j === later.length - 1) {
        if (k.kind !== "QUALIFYING") {
          return invalid("Last retained frame is not a qualifying creation notification");
        }
        last = k;
        continue;
      }
      if (k.kind === "TERMINATES") {
        return invalid(`A frame of connection ${c} would have terminated the collector (${k.why})`);
      }
      if (k.kind === "QUALIFYING") {
        return invalid(
          `A frame of connection ${c} would already have been captured; later frames are impossible`,
        );
      }
      if (k.kind === "REJECTED") rejected++;
      if (k.kind === "FAILED") failed++;
    }
  }
  if (last === null) {
    return invalid("Last retained frame is not a qualifying creation notification");
  }
  if (obs.subscriptionId !== subscriptionId) {
    return tampered(
      `Derived subscription ID (${subscriptionId}) does not match collector observation metadata (${String(obs.subscriptionId)})`,
    );
  }

  // 4. Counters and byte accounting (cumulative across connections).
  const incoming = frames.filter((f) => f.direction === "INCOMING");
  const incomingBytes = incoming.reduce((n, f) => n + f.byteLength, 0);
  if (
    obs.messagesReceivedCount !== incoming.length ||
    obs.payloadBytesReceived !== incomingBytes ||
    obs.rejectedNotificationsCount !== rejected ||
    obs.failedNotificationsCount !== failed
  ) {
    return tampered("Collector counters do not match the retained frames");
  }
  if (incoming.length > policy.maxIncomingMessages || incomingBytes > policy.maxPayloadBytes) {
    return invalid("Retained frames exceed the reviewed collector ceilings");
  }

  // 5. Notification metadata, with the receipt time taken from the retained frame.
  const lastFrame = frames[frames.length - 1]!;
  const receivedAtMs = lastFrame.timestampMs;
  if (notification.signature !== last.signature) {
    return tampered(
      `Derived signature (${last.signature}) does not match collector notification signature (${notification.signature})`,
    );
  }
  if (notification.slot !== last.slot) {
    return tampered(
      `Derived slot (${last.slot}) does not match collector notification slot (${notification.slot})`,
    );
  }
  if (JSON.stringify(notification.logs) !== JSON.stringify(last.logs)) {
    return tampered("Collector notification logs do not match the retained frame");
  }
  if (
    !isSafeTime(notification.receivedAtMs) ||
    notification.receivedAtMs < receivedAtMs ||
    notification.receivedAtMs > obs.endedAtMs ||
    obs.endedAtMs - receivedAtMs > MAX_CAPTURE_SKEW_MS
  ) {
    return tampered(
      "Notification receipt time is inconsistent with its retained frame and the termination time",
    );
  }

  // 6. Capture and termination events must agree with the evidence.
  const qualifying = events.filter((e) => e.type === "NOTIFICATION_QUALIFYING");
  const terminated = events.filter((e) => e.type === "WATCH_TERMINATED");
  const q = qualifying[0]?.details;
  const t = terminated[0]?.details;
  if (
    qualifying.length !== 1 ||
    terminated.length !== 1 ||
    q?.signature !== notification.signature ||
    q?.slot !== notification.slot ||
    q?.receivedAtMs !== notification.receivedAtMs ||
    t?.status !== "NOTIFICATION_CAPTURED" ||
    t?.endedAtMs !== obs.endedAtMs
  ) {
    return tampered("Capture or termination events do not match the evidence");
  }

  return {
    ok: true,
    discovery: Object.freeze({
      signature: last.signature,
      slot: last.slot,
      subscriptionId,
      notificationReceivedAtMs: receivedAtMs,
      watchStartedAtMs: obs.startedAtMs,
      logs: Object.freeze([...last.logs]),
    }),
  };
}

/** The JSON body of a completed text exchange, or the reason it cannot be used. */
function usableJson(
  ex: PrecheckExchange,
): { ok: true; json: unknown } | { ok: false; failure: string; kind: "REQUEST" | "EVIDENCE" } {
  if (ex.error !== null) return { ok: false, failure: ex.error, kind: "REQUEST" };
  if (ex.httpStatus !== 200) {
    return { ok: false, failure: `HTTP_${String(ex.httpStatus)}`, kind: "REQUEST" };
  }
  if (ex.response.bodyState !== "COMPLETE" || ex.response.body === null) {
    return { ok: false, failure: "BODY_INCOMPLETE", kind: "EVIDENCE" };
  }
  if (ex.response.bodyEncoding !== "utf8") {
    return { ok: false, failure: "BODY_NOT_TEXT", kind: "EVIDENCE" };
  }
  if (ex.response.bodyRedacted) return { ok: false, failure: "BODY_REDACTED", kind: "EVIDENCE" };
  try {
    return { ok: true, json: JSON.parse(ex.response.body) };
  } catch {
    return { ok: false, failure: "BODY_NOT_JSON", kind: "EVIDENCE" };
  }
}

function mapTxStatusToOutcome(
  status: string,
): "TRANSACTION_REQUEST_FAILED" | "TRANSACTION_EVIDENCE_UNAVAILABLE" | "TRANSACTION_NONMATCH" {
  if (status.startsWith("REQUEST_FAILED")) return "TRANSACTION_REQUEST_FAILED";
  if (status.startsWith("EVIDENCE_UNAVAILABLE")) return "TRANSACTION_EVIDENCE_UNAVAILABLE";
  return "TRANSACTION_NONMATCH";
}

/**
 * Request policy shared by acquisition and offline derivation. Returns a reason when the recorded
 * exchanges could not have come from a compliant acquisition, otherwise null.
 */
function exchangePolicyViolation(
  discovery: WatchedDiscoveryEvidence,
  exchanges: readonly PrecheckExchange[],
  validationDeadlineAtMs: number,
  maxHttpAttempts: number,
  requestTimeoutMs: number,
  marketWindow: WatchMarketDispatchWindow | null,
): string | null {
  if (exchanges.length > maxHttpAttempts) return "REQUEST_BOUND_EXCEEDED";
  for (const [i, ex] of exchanges.entries()) {
    if (ex.seq !== i + 1) return "EXCHANGE_SEQUENCE_INVALID";
    if (!isSafeTime(ex.dispatchedAtMs) || ex.dispatchedAtMs < discovery.notificationReceivedAtMs) {
      return `EXCHANGE_${ex.seq}_DISPATCHED_BEFORE_NOTIFICATION`;
    }
    if (
      ex.completedAtMs === null ||
      !isSafeTime(ex.completedAtMs) ||
      ex.completedAtMs < ex.dispatchedAtMs
    ) {
      return `EXCHANGE_${ex.seq}_COMPLETION_INVALID`;
    }
    // The per-request timeout bounds every exchange; a longer one is not a compliant record, and
    // a timeout or cancellation record never qualifies (its error makes it a request failure).
    if (ex.completedAtMs - ex.dispatchedAtMs > requestTimeoutMs) {
      return `EXCHANGE_${ex.seq}_EXCEEDED_REQUEST_TIMEOUT`;
    }
    if (ex.completedAtMs > validationDeadlineAtMs) {
      return `EXCHANGE_${ex.seq}_AFTER_VALIDATION_DEADLINE`;
    }
  }
  const tx = exchanges[0];
  if (tx) {
    const params = tx.request.rpcParams;
    if (
      tx.purpose !== "PRECHECK_TRANSACTION" ||
      tx.lane !== "SOLANA_RPC" ||
      tx.request.method !== "POST" ||
      tx.request.url !== RPC_URL_PLACEHOLDER ||
      tx.request.rpcMethod !== "getTransaction" ||
      !Array.isArray(params) ||
      params[0] !== discovery.signature
    ) {
      return "TRANSACTION_REQUEST_IDENTITY_INVALID";
    }
  }
  const market = exchanges[1];
  if (market) {
    if (
      market.purpose !== "PRECHECK_MARKET" ||
      market.lane !== "DEXSCREENER" ||
      market.request.method !== "GET"
    ) {
      return "MARKET_REQUEST_IDENTITY_INVALID";
    }
    if (market.dispatchedAtMs < (tx?.completedAtMs ?? Number.POSITIVE_INFINITY)) {
      return "MARKET_REQUEST_BEFORE_TRANSACTION_COMPLETED";
    }
    // Delayed-market policy only: dispatched at or after the scheduled time and strictly before
    // the cutoff (deadline minus request timeout); an empty window admits no market request.
    if (marketWindow !== null) {
      if (market.dispatchedAtMs < marketWindow.notBeforeAtMs) {
        return "MARKET_REQUEST_BEFORE_SCHEDULED_DISPATCH";
      }
      if (market.dispatchedAtMs >= marketWindow.cutoffAtMs) {
        return "MARKET_REQUEST_AT_OR_AFTER_DISPATCH_CUTOFF";
      }
    }
  }
  return null;
}

/** A request cut off at the validation deadline. */
const abortedAtDeadline = (ex: PrecheckExchange, deadline: number) =>
  (ex.error === "REQUEST_ABORTED" || ex.error === "REQUEST_TIMED_OUT") &&
  ex.completedAtMs === deadline;

/**
 * Pure evaluation and candidate target derivation from verified discovery evidence and recorded
 * HTTP exchanges. Zero I/O, network, timer state or filesystem writes.
 *
 * Enforces the same rules as acquisition: at most the allowed number of exchanges, contiguous
 * sequence numbers in dispatch order, the transaction request first and only then the market
 * request, request identities (method, redacted RPC URL, requested signature, market endpoint),
 * chronology from the notification receipt, and completion no later than the validation deadline
 * derived from the verified evidence. A market request after a non-qualifying transaction is
 * impossible for a compliant acquisition and is rejected.
 */
export function evaluateWatchCandidateEvidence(
  discovery: WatchedDiscoveryEvidence,
  exchanges: readonly PrecheckExchange[],
  context: WatchEvidenceContext = {},
): WatchCandidateEvaluationResult {
  const limits = resolveWatchContextLimits(context);
  const deadline = computeWatchValidationDeadline(discovery, context);
  const marketWindow = computeWatchMarketDispatchWindow(discovery, context);
  const invalid = (reason: string): WatchCandidateEvaluationResult => ({
    ok: false,
    outcome: "EXCHANGE_EVIDENCE_INVALID",
    reason,
    target: null,
  });

  const violation = exchangePolicyViolation(
    discovery,
    exchanges,
    deadline,
    limits.maxHttpAttempts,
    limits.requestTimeoutMs,
    marketWindow,
  );
  if (violation !== null) return invalid(violation);

  const txExchange = exchanges[0];
  if (!txExchange) {
    return {
      ok: false,
      outcome: "TRANSACTION_EVIDENCE_UNAVAILABLE",
      reason: "PRECHECK_TRANSACTION exchange not found in evidence",
      target: null,
    };
  }
  if (abortedAtDeadline(txExchange, deadline)) {
    return {
      ok: false,
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: `TRANSACTION_${txExchange.error ?? "ABORTED"}_AT_DEADLINE`,
      target: null,
    };
  }

  const txEval = evaluateInitializationExchange(txExchange, {
    signature: discovery.signature,
    slot: discovery.slot,
  });

  if (!txEval.ok) {
    if (exchanges.length > 1) return invalid("MARKET_REQUEST_WITHOUT_QUALIFIED_TRANSACTION");
    return {
      ok: false,
      outcome: mapTxStatusToOutcome(txEval.status),
      reason: txEval.status,
      target: null,
    };
  }

  const init = txEval.init;
  const marketExchange = exchanges[1];
  if (!marketExchange && marketWindow !== null && !marketWindow.open) {
    // Delayed-market policy: the effective deadline left no admissible dispatch time, so no market
    // request was allowed (decided by the numbers alone).
    return {
      ok: false,
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: MARKET_DISPATCH_WINDOW_EMPTY,
      target: null,
    };
  }
  if (!marketExchange) {
    return {
      ok: false,
      outcome: "MARKET_EVIDENCE_UNAVAILABLE",
      reason: "PRECHECK_MARKET exchange not found in evidence",
      target: null,
    };
  }

  const expectedMarketUrl = SINGLE_CANDIDATE_PUBLIC_ENDPOINTS.marketUrlFor(init.mintAddress);
  if (marketExchange.request.url !== expectedMarketUrl) {
    return invalid("MARKET_REQUEST_NOT_FOR_DECODED_MINT");
  }
  if (abortedAtDeadline(marketExchange, deadline)) {
    return {
      ok: false,
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: `MARKET_${marketExchange.error ?? "ABORTED"}_AT_DEADLINE`,
      target: null,
    };
  }

  const marketBody = usableJson(marketExchange);
  if (!marketBody.ok) {
    const outcome =
      marketBody.kind === "REQUEST" ? "MARKET_REQUEST_FAILED" : "MARKET_EVIDENCE_UNAVAILABLE";
    return {
      ok: false,
      outcome,
      reason: marketBody.failure,
      target: null,
    };
  }

  const receivedAtMs = marketExchange.completedAtMs as number;
  const parsed = parseDexScreenerTokenPairs(
    marketBody.json,
    { poolId: init.poolId, mintAddress: init.mintAddress },
    receivedAtMs,
  );

  if (!parsed.ok) {
    return {
      ok: false,
      outcome: "MARKET_NONMATCH",
      reason: parsed.reason,
      target: null,
    };
  }

  const pairCreatedAtMs = parsed.provenance.creation.pairCreatedAtMs;
  const runnerOpenTimeSec = parsed.pool.openTimeSec;
  const opensAtMs = (runnerOpenTimeSec + PLANNING_START_WINDOW.minAgeSec) * 1000;
  const closesAtMs = (runnerOpenTimeSec + PLANNING_START_WINDOW.maxAgeSec) * 1000;
  const p = parsed.pool;

  const target: WatchCandidateTarget = {
    poolId: init.poolId,
    mintAddress: init.mintAddress,
    quoteMint: WSOL_MINT,
    orientation: "CANDIDATE_BASE_WSOL_QUOTE",
    initialization: {
      signature: init.signature,
      slot: init.slot,
      transactionBlockTimeSec: init.transactionBlockTimeSec,
      instructionRequestedOpenTimeSec: init.instructionRequestedOpenTimeSec,
      feeDestination: { accountIndex: 14, address: RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION },
      exchangeSeq: txExchange.seq,
    },
    market: {
      pairCreatedAtMs,
      runnerOpenTimeSec,
      receivedAtMs,
      ageSecAtReceipt: Math.floor(receivedAtMs / 1000) - runnerOpenTimeSec,
      exchangeSeq: marketExchange.seq,
      informationalIndicators: {
        note: "Informational only; the runner's scanner and gates decide at runtime.",
        liquidityUsd: p.liquidityUsd,
        marketCapUsd: p.marketCapUsd,
        buys5m: p.buys5m,
        sells5m: p.sells5m,
        volume5mUsd: p.volume5mUsd,
      },
    },
    startWindow: {
      basis: PLANNING_START_WINDOW.basis,
      status: PLANNING_START_WINDOW.status,
      minAgeSec: PLANNING_START_WINDOW.minAgeSec,
      maxAgeSec: PLANNING_START_WINDOW.maxAgeSec,
      opensAtMs,
      closesAtMs,
      opensAtIso: new Date(opensAtMs).toISOString(),
      closesAtIso: new Date(closesAtMs).toISOString(),
    },
    eligibility: PROVISIONAL_TARGET_DISCLAIMER,
  };

  if (receivedAtMs > closesAtMs) {
    return {
      ok: false,
      outcome: "START_WINDOW_ALREADY_CLOSED",
      reason: "PAIR_CREATED_AT_AGE_BEYOND_WINDOW",
      target,
    };
  }

  return {
    ok: true,
    outcome: "TARGET_SELECTED",
    reason: null,
    target,
  };
}

/**
 * Transforms PaperRequestSession exchange evidence into a PrecheckExchange record. The RPC URL is
 * redacted. Response bytes are preserved losslessly: valid UTF-8 is stored as text, anything else
 * as base64 (which never qualifies as JSON). The digest covers the original retained bytes (the
 * retained prefix only for a partial body), and the stored form always decodes back to them.
 */
export function precheckExchangeFromEvidence(
  e: PaperRequestExchangeEvidence,
  options?: { readonly rpcUrlPlaceholder?: string } | undefined,
): PrecheckExchange {
  let rpcMethod: string | null = null;
  let rpcParams: unknown = null;
  if (e.requestBody !== null) {
    try {
      const parsed = JSON.parse(e.requestBody) as {
        jsonrpc?: unknown;
        method?: unknown;
        params?: unknown;
      };
      if (parsed.jsonrpc === "2.0") {
        rpcMethod = typeof parsed.method === "string" ? parsed.method : null;
        rpcParams = parsed.params ?? null;
      }
    } catch {
      // Non-JSON-RPC body
    }
  }

  const isSolanaRpc = e.entry.lane === "SOLANA_RPC";
  const urlPlaceholder = options?.rpcUrlPlaceholder ?? RPC_URL_PLACEHOLDER;
  const safeUrl = isSolanaRpc ? urlPlaceholder : e.url;

  let body: string | null = null;
  let bodyEncoding: "utf8" | "base64" | null = null;
  if (e.body !== null) {
    const text = e.body.toString("utf8");
    if (Buffer.from(text, "utf8").equals(e.body)) {
      body = text;
      bodyEncoding = "utf8";
    } else {
      body = e.body.toString("base64");
      bodyEncoding = "base64";
    }
  }

  return {
    seq: e.entry.seq,
    purpose: e.entry.purpose,
    lane: e.entry.lane,
    jsonRpcId: e.entry.jsonRpcId,
    request: {
      method: e.method,
      url: safeUrl,
      headersRecorded: false,
      rpcMethod,
      rpcParams,
    },
    dispatchedAtMs: e.entry.dispatchedAtMs,
    completedAtMs: e.entry.completedAtMs,
    httpStatus: e.entry.httpStatus,
    error: e.entry.error,
    response: {
      headers: e.responseHeaders,
      bodyState: e.bodyState,
      completeEvidence: e.bodyState === "COMPLETE",
      retainedBytes: e.body?.length ?? null,
      observedBytes: e.observedBodyBytes,
      maxResponseBytes: e.maxResponseBytes,
      receivedBytesSha256: e.body === null ? null : sha256(e.body),
      receivedDigestScope:
        e.body === null
          ? null
          : e.bodyState === "COMPLETE"
            ? "ORIGINAL_COMPLETE_BODY_BYTES"
            : "ORIGINAL_RETAINED_PREFIX_BYTES_ONLY",
      bodyEncoding,
      storedBytes: e.body?.length ?? null,
      bodyRedacted: false,
      reproducesReceivedDigest: e.body !== null,
      body,
    },
  };
}

/**
 * Executes watched candidate validation:
 * 1. Pre-send discovery verification against the current clock (no future timestamps); any
 *    failure terminates with zero HTTP requests.
 * 2. Validation deadline from verified evidence and the strictest applicable limit; if already
 *    elapsed, or the operator has already cancelled, nothing is sent.
 * 3. Bounded HTTP dispatch via an owned PaperRequestSession (getTransaction, then the market GET
 *    only after a qualifying initialization). The session is stopped and its abort listener
 *    removed on every exit.
 * 4. The result comes from the same pure derivation used offline, except for operator
 *    cancellation, which is classified from the abort signal while keeping request evidence.
 */
export async function executeWatchCandidateValidation(
  options: ExecuteWatchCandidateValidationOptions,
): Promise<WatchCandidateValidationResult> {
  const clock = options.clock ?? (() => Date.now());
  // Capped by the bound policy's reviewed limits (an unreviewed policy is refused just below).
  const knownPolicy =
    options.watchPolicy === undefined
      ? WATCH_RUN_POLICY_15M
      : reviewedWatchRunPolicyForRecord(options.watchPolicy);
  const limits = resolveWatchValidationLimits(options.limits, knownPolicy?.validationLimits);
  const context: WatchEvidenceContext = {
    limits: options.limits,
    overallDeadlineAtMs: options.overallDeadlineAtMs,
    watchPolicy: options.watchPolicy,
  };
  // An unreviewed policy is refused before anything is verified or sent.
  reviewedRunPolicyOrThrow(options.watchPolicy);

  const startNowMs = clock();
  const base = (
    discovery: WatchedDiscoveryEvidence | null,
    validationDeadlineAtMs: number,
    exchanges: readonly PrecheckExchange[],
    httpAttempts: number,
  ) => ({
    discovery,
    validationDeadlineAtMs,
    exchanges: [...exchanges],
    httpAttempts,
    completedAtMs: clock(),
    disclaimer: PROVISIONAL_TARGET_DISCLAIMER,
  });

  // 1. Pre-send discovery verification (receipt time from the retained frame; nothing future).
  const verification = validateWatchedDiscoveryEvidence(options.watchResult, {
    nowMs: startNowMs,
    watchPolicy: options.watchPolicy,
  });
  if (!verification.ok) {
    return {
      ok: false,
      outcome:
        verification.status === "DISCOVERY_TAMPERED"
          ? "DISCOVERY_TAMPERED"
          : "DISCOVERY_EVIDENCE_INVALID",
      reason: verification.reason,
      target: null,
      ...base(null, 0, [], 0),
    };
  }
  const discovery = verification.discovery;

  // 2. Deadline from verified evidence and the strictest applicable limit.
  const validationDeadlineAtMs = computeWatchValidationDeadline(discovery, context);
  const expiredBeforeDispatch = (): WatchCandidateValidationResult => ({
    ok: false,
    outcome: "VALIDATION_DEADLINE_EXPIRED",
    reason: "Validation deadline expired before HTTP dispatch could begin",
    target: null,
    ...base(discovery, validationDeadlineAtMs, [], 0),
  });
  // A fresh clock after verification: verification time counts against the absolute deadline.
  if (clock() >= validationDeadlineAtMs) return expiredBeforeDispatch();
  if (options.abortSignal?.aborted) {
    return {
      ok: false,
      outcome: "OPERATOR_CANCELLED",
      reason: "OPERATOR_CANCELLED: aborted before dispatch",
      target: null,
      ...base(discovery, validationDeadlineAtMs, [], 0),
    };
  }

  // 3. Owned, bounded request session. The absolute deadline is immutable: its remaining time is
  //    re-read here, every dispatch admission re-checks it (refusal guard), and an owned guard
  //    timer stops the session (aborting in-flight work) when it is reached.
  const remainingMs = validationDeadlineAtMs - clock();
  if (remainingMs <= 0) return expiredBeforeDispatch();
  const sessionLimits: PaperRequestSessionLimits = {
    lifetimeMs: remainingMs,
    maxHttpAttempts: limits.maxHttpAttempts,
    requestTimeoutMs: limits.requestTimeoutMs,
    lanes: {
      SOLANA_RPC: {
        maxAttempts: 1,
        pacingMs: limits.rpcPacingMs,
        maxResponseBytes: limits.rpcMaxResponseBytes,
      },
      DEXSCREENER: {
        maxAttempts: 1,
        pacingMs: limits.dexscreenerPacingMs,
        maxResponseBytes: limits.dexscreenerMaxResponseBytes,
      },
      RUGCHECK: { maxAttempts: 0, pacingMs: 5_000, maxResponseBytes: 1_048_576 },
      SOLANA_TRACKER: { maxAttempts: 0, pacingMs: 5_000, maxResponseBytes: 1_048_576 },
    },
  };

  const recordedExchanges: PrecheckExchange[] = [];
  const session = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    fetchFn: options.fetchFn,
    limits: sessionLimits,
    clock: options.clock,
    timers: options.timers,
    onExchangeComplete: (e) => {
      recordedExchanges.push(precheckExchangeFromEvidence(e));
      options.onExchangeComplete?.(e);
    },
  });
  const onAbort = () => session.stop("CALLER_CANCELLED");
  options.abortSignal?.addEventListener("abort", onAbort, { once: true });
  session.open();
  const guardTimers: PaperRequestSessionTimers = options.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  const deadlineGuard = guardTimers.setTimeout(
    () => session.stop(DEADLINE_STOP),
    Math.max(0, validationDeadlineAtMs - clock()),
  );
  /** Admission guard: no request is counted or sent at or after the absolute deadline. */
  const deadlineRefusal = () => (clock() >= validationDeadlineAtMs ? DEADLINE_STOP : null);
  /**
   * Waits on the owned timers until `atMs` (re-armed if a timer fires early against the clock, at
   * most a few times). Returns false when the operator cancels during the wait.
   */
  const waitUntil = async (atMs: number): Promise<boolean> => {
    const signal = options.abortSignal;
    for (let i = 0; i < SCHEDULE_REARM_LIMIT && clock() < atMs; i++) {
      if (signal?.aborted) return false;
      await new Promise<void>((resolve) => {
        let handle: unknown = undefined;
        const onAbort = () => {
          signal?.removeEventListener("abort", onAbort);
          guardTimers.clearTimeout(handle);
          resolve();
        };
        handle = guardTimers.setTimeout(
          () => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          },
          Math.max(1, atMs - clock()),
        );
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    return !(signal?.aborted ?? false);
  };

  const httpAttempts = () => session.getStatus().httpAttempts;
  const finish = (
    outcome: WatchCandidateOutcome,
    reason: string | null,
    target: WatchCandidateTarget | null,
  ): WatchCandidateValidationResult => ({
    ok: outcome === "TARGET_SELECTED",
    outcome,
    reason,
    target,
    ...base(discovery, validationDeadlineAtMs, recordedExchanges, httpAttempts()),
  });
  const fromPure = (): WatchCandidateValidationResult => {
    const evaluation = evaluateWatchCandidateEvidence(discovery, recordedExchanges, context);
    return finish(evaluation.outcome, evaluation.reason, evaluation.target);
  };
  /** The absolute deadline stopped the session or refused or cut off this request. */
  const deadlineReached = (error: string | null | undefined): boolean => {
    const stopReason = session.getStatus().stopReason;
    return (
      stopReason === DEADLINE_STOP ||
      stopReason === "LIFETIME_EXPIRED" ||
      error === DEADLINE_STOP ||
      error === "LIFETIME_EXPIRED"
    );
  };
  /** Failure classification for a request that did not produce usable evidence. */
  const interrupted = (
    error: string | undefined,
    requestFailure: WatchCandidateOutcome,
  ): WatchCandidateValidationResult | null => {
    if (options.abortSignal?.aborted) {
      return finish("OPERATOR_CANCELLED", `OPERATOR_CANCELLED: ${error ?? "NOT_DISPATCHED"}`, null);
    }
    if (deadlineReached(error)) {
      return finish("VALIDATION_DEADLINE_EXPIRED", error ?? DEADLINE_STOP, null);
    }
    if (error === "REQUEST_SESSION_STOPPED") return finish("SESSION_STOPPED", error, null);
    return error === undefined ? null : finish(requestFailure, error, null);
  };

  try {
    // Request 1: the initialization transaction.
    const txRpcId = session.nextJsonRpcId();
    const tx = await session.dispatch({
      lane: "SOLANA_RPC",
      owner: "SECURITY",
      purpose: "PRECHECK_TRANSACTION",
      requestedIdentity: discovery.signature,
      url: options.rpcUrl,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: txRpcId,
        method: "getTransaction",
        params: [
          discovery.signature,
          { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
        ],
      }),
      jsonRpcId: txRpcId,
      waitSignals: options.abortSignal ? [options.abortSignal] : undefined,
      refusal: deadlineRefusal,
    });
    if (!tx.dispatched) {
      return (
        interrupted(tx.error ?? "NOT_DISPATCHED", "TRANSACTION_REQUEST_FAILED") ??
        finish("TRANSACTION_REQUEST_FAILED", "NOT_DISPATCHED", null)
      );
    }
    if (options.abortSignal?.aborted || deadlineReached(tx.error)) {
      const cut = interrupted(
        tx.error ?? "INTERRUPTED_AFTER_RESPONSE",
        "TRANSACTION_REQUEST_FAILED",
      );
      if (cut) return cut;
    }

    const txExchange = recordedExchanges[0];
    if (!txExchange) {
      return finish(
        "TRANSACTION_EVIDENCE_UNAVAILABLE",
        "Transaction exchange record missing after dispatch",
        null,
      );
    }
    const txEval = evaluateInitializationExchange(txExchange, {
      signature: discovery.signature,
      slot: discovery.slot,
    });
    // Not a qualifying initialization: exactly one request; the result comes from the pure rules.
    if (!txEval.ok) return fromPure();

    // Delayed-market policy: the one market request waits until receipt + the policy's delay and
    // is admitted only strictly before the cutoff (effective deadline minus request timeout).
    const marketWindow = computeWatchMarketDispatchWindow(discovery, context);
    let marketRefusal: () => string | null = deadlineRefusal;
    if (marketWindow !== null) {
      // No admissible dispatch time: no market request (the pure rules decide the same).
      if (!marketWindow.open) return fromPure();
      if (!(await waitUntil(marketWindow.notBeforeAtMs))) {
        return finish(
          "OPERATOR_CANCELLED",
          "OPERATOR_CANCELLED: during the scheduled market-check wait",
          null,
        );
      }
      marketRefusal = () =>
        clock() < marketWindow.notBeforeAtMs
          ? MARKET_DISPATCH_BEFORE_SCHEDULE
          : clock() >= marketWindow.cutoffAtMs
            ? MARKET_DISPATCH_CUTOFF_REACHED
            : deadlineRefusal();
    }

    // Request 2: the market check, only after a qualifying initialization. Under the delayed-market
    // policy the session also judges the window at the dispatch timestamp itself (the value the
    // ledger records): inclusive start, exclusive cutoff. The owner check above can pass and the
    // clock still reach the cutoff before that timestamp is taken; the session then refuses
    // DISPATCH_WINDOW_CLOSED, uncharged, with no ledger entry.
    const market = await session.dispatch({
      lane: "DEXSCREENER",
      owner: "SPOT",
      purpose: "PRECHECK_MARKET",
      requestedIdentity: txEval.init.mintAddress,
      url: SINGLE_CANDIDATE_PUBLIC_ENDPOINTS.marketUrlFor(txEval.init.mintAddress),
      method: "GET",
      headers: { Accept: "application/json" },
      waitSignals: options.abortSignal ? [options.abortSignal] : undefined,
      refusal: marketRefusal,
      ...(marketWindow !== null
        ? {
            dispatchNotBeforeMs: marketWindow.notBeforeAtMs,
            dispatchBeforeMs: marketWindow.cutoffAtMs,
          }
        : {}),
    });
    if (!market.dispatched) {
      if (!options.abortSignal?.aborted && marketWindow !== null) {
        // The scheduled request reached its cutoff before admission (the owner check or the
        // session's timestamp check): nothing was sent and nothing was charged.
        if (
          market.error === MARKET_DISPATCH_CUTOFF_REACHED ||
          (market.error === "DISPATCH_WINDOW_CLOSED" && clock() >= marketWindow.cutoffAtMs)
        ) {
          return finish("VALIDATION_DEADLINE_EXPIRED", MARKET_DISPATCH_CUTOFF_REACHED, null);
        }
        // The timestamp fell before the scheduled start (a clock that moved backwards): nothing sent.
        if (market.error === "DISPATCH_WINDOW_CLOSED") {
          return finish("MARKET_REQUEST_FAILED", MARKET_DISPATCH_BEFORE_SCHEDULE, null);
        }
      }
      return (
        interrupted(market.error ?? "NOT_DISPATCHED", "MARKET_REQUEST_FAILED") ??
        finish("MARKET_REQUEST_FAILED", "NOT_DISPATCHED", null)
      );
    }
    if (options.abortSignal?.aborted || deadlineReached(market.error)) {
      const cut = interrupted(
        market.error ?? "INTERRUPTED_AFTER_RESPONSE",
        "MARKET_REQUEST_FAILED",
      );
      if (cut) return cut;
    }
    return fromPure();
  } finally {
    // Unconditional cleanup: no timer or listener outlives the call (first stop cause is kept).
    options.abortSignal?.removeEventListener("abort", onAbort);
    guardTimers.clearTimeout(deadlineGuard);
    session.stop("WATCH_VALIDATION_FINISHED");
  }
}
