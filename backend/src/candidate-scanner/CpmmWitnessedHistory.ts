/**
 * CPMM witnessed history and on-chain cutoff (Step 7, slice 1). Isolated and unwired.
 *
 * Contract: docs/research-planning/cpmm-witnessed-history-step7-contract.md.
 *
 * This file holds:
 * - the PURE evidence analyzer: exact request bodies, strict response parsing, the cutoff pair,
 *   witnessed enumeration, slot-based classification and the timestamp/window rules. It has no
 *   clock, transport, timer or callback, so live collection and offline re-analysis agree;
 * - (in a separate commit) the bounded collector that dispatches through an injected
 *   PaperRequestSession.
 *
 * Everything here is provider-relative evidence. It never establishes cryptographic or production
 * completeness, notification completeness, a quiet window or qualification; those flags are
 * literal `false`. No accepted component is changed or wired.
 */
import { isValidSolanaSignature } from "./ExactPoolHistoryEnumerator.js";
import {
  DEFAULT_PROVIDER_INDEX_ASSUMPTIONS,
  DEFAULT_UNRESOLVED_UNCERTAINTIES,
  type SourceCutoffEvidence,
} from "./ExactPoolWindowReconciliationEvaluator.js";
import type { PaperRequestLedgerEntry } from "./PaperRequestSession.js";
import type {
  CpmmAccountingCutoff,
  CpmmSignatureAccountingRecord,
} from "./CpmmResolutionAccountingLedger.js";
import type { CpmmAdapterBinding } from "./RaydiumCpmmTransactionSourceAdapter.js";
import type { RaydiumCpmmPoolStateSuccess } from "./RaydiumCpmmPoolStateAdapter.js";
import { MAX_BLOCK_TIME_SEC } from "./RaydiumCpmmSwapDecoder.js";
import { analyzePoolActivityResponse } from "../scripts/cpmm-pool-activity-check.js";

// ---------------------------------------------------------------------------------------------
// Fixed constants (offline implementation limits; not a live approval)
// ---------------------------------------------------------------------------------------------

export const CPMM_HISTORY_OWNER = "FLOW" as const;
export const CPMM_HISTORY_LANE = "SOLANA_RPC" as const;
export const CPMM_HISTORY_PURPOSES = Object.freeze({
  BOOTSTRAP_PAGE: "CPMM_HISTORY_BOOTSTRAP_PAGE",
  CUTOFF_SLOT: "CPMM_HISTORY_CUTOFF_SLOT",
  CUTOFF_BLOCK_TIME: "CPMM_HISTORY_CUTOFF_BLOCK_TIME",
  PAGE: "CPMM_HISTORY_PAGE",
} as const);

export const CPMM_HISTORY_LIMITS = Object.freeze({
  /** The activity check's reviewed page size, so its page analyzer applies unchanged. */
  pageLimit: 20,
  maxPages: 3,
  bootstrapMaxRequests: 1,
  enumerationMaxRequests: 5,
  instanceMaxRequests: 6,
  bootstrapDeadlineMs: 10_000,
  enumerationDeadlineMs: 30_000,
  requestTimeoutMs: 10_000,
  cleanupGraceMs: 5_000,
  pageMaxResponseBytes: 65_536,
  cutoffMaxResponseBytes: 4_096,
  commitment: "confirmed",
});

/** JSON-RPC error code for an unreached minimum context slot (Agave 27e36edc, custom_error.rs). */
export const CPMM_MIN_CONTEXT_SLOT_NOT_REACHED = -32016;

/** CPMM-specific provider and indexer assumptions (assessment §8.38.31 §5), never established. */
export const CPMM_HISTORY_PROVIDER_ASSUMPTIONS: readonly string[] = Object.freeze([
  "getSignaturesForAddress on the CPMM pool-state account returns every transaction listing that account, failed ones included; indexing of lookup-table-loaded accounts is a provider property not established here",
  "minContextSlot is honoured by the serving node; neither getSignaturesForAddress nor getBlockTime returns a context slot, so this is not verifiable from the response",
  "One endpoint may route getSlot, getBlockTime and each page to different backend nodes; minContextSlot is the only cross-request binding",
  "logsSubscribe mentions and the address-signature index may differ in coverage; any difference is blocking, never a correction",
]);

export const CPMM_HISTORY_NON_CERTIFICATIONS = Object.freeze({
  isCryptographicCompletenessEstablished: false,
  isProductionCompletenessEstablished: false,
  notificationCompletenessEstablished: false,
  quietWindowEstablished: false,
  qualificationEligible: false,
} as const);

export type CpmmHistoryRequestKind = keyof typeof CPMM_HISTORY_PURPOSES;

// ---------------------------------------------------------------------------------------------
// Exact request bodies (fixed key order; the analyzer rebuilds and compares exact strings)
// ---------------------------------------------------------------------------------------------

export function cpmmBootstrapPageBody(poolAddress: string, id: number): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getSignaturesForAddress",
    params: [poolAddress, { limit: CPMM_HISTORY_LIMITS.pageLimit, commitment: "confirmed" }],
  });
}

export function cpmmCutoffSlotBody(id: number): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getSlot",
    params: [{ commitment: "confirmed" }],
  });
}

export function cpmmCutoffBlockTimeBody(slot: number, id: number): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method: "getBlockTime", params: [slot] });
}

export function cpmmHistoryPageBody(
  poolAddress: string,
  id: number,
  minContextSlot: number,
  before?: string,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getSignaturesForAddress",
    params: [
      poolAddress,
      {
        limit: CPMM_HISTORY_LIMITS.pageLimit,
        commitment: "confirmed",
        minContextSlot,
        ...(before === undefined ? {} : { before }),
      },
    ],
  });
}

// ---------------------------------------------------------------------------------------------
// Evidence types
// ---------------------------------------------------------------------------------------------

/** One owned exchange, copied exactly once from the session's exchange evidence. */
export interface CpmmHistoryExchange {
  readonly kind: CpmmHistoryRequestKind;
  readonly entry: PaperRequestLedgerEntry;
  readonly requestBody: string;
  readonly bodyState: "COMPLETE" | "PARTIAL_OVERFLOW" | "NOT_READ";
  readonly body: Buffer | null;
  readonly observedBodyBytes: number | null;
  readonly maxResponseBytes: number;
}

export type CpmmAnchorClaim =
  | {
      readonly source: "BOOTSTRAP_PAGE";
      readonly signature: string;
      readonly slot: number;
      readonly blockTimeSec: number | null;
      /** The bootstrap exchange's session sequence number. */
      readonly bootstrapSeq: number;
    }
  | {
      readonly source: "LEDGER_RECORD";
      readonly signature: string;
      /** The ledger record's verifiedSlot (non-null only for decoder-replayable verified exchanges). */
      readonly slot: number;
      readonly blockTimeSec: number | null;
      readonly ledgerSequence: number;
    };

/** Slot-based classes (R5); UNCLASSIFIED when the anchor was not witnessed with a bound cutoff. */
export type CpmmRecordClass =
  | "AFTER_CUTOFF"
  | "BETWEEN"
  | "ANCHOR"
  | "ANCHOR_SLOT"
  | "OLDER_THAN_ANCHOR"
  | "UNCLASSIFIED";

export interface CpmmClassifiedHistoryRecord {
  readonly signature: string;
  readonly slot: number;
  readonly blockTime: number | null;
  readonly succeeded: boolean;
  readonly err: unknown;
  readonly page: number;
  readonly position: number;
  readonly class: CpmmRecordClass;
}

export type CpmmEnumerationOutcome =
  | "ANCHOR_WITNESSED"
  | "ANCHOR_NOT_FOUND"
  | "MAX_PAGES_EXHAUSTED"
  | "ORDERING_VIOLATION"
  | "BOUNDARY_VIOLATION"
  | "DUPLICATE_ACROSS_PAGES"
  | "MALFORMED_PAGE"
  | "RPC_ERROR"
  | "CONTEXT_SLOT_NOT_REACHED"
  | "HTTP_ERROR"
  | "RESPONSE_LIMIT_EXCEEDED"
  | "TRANSPORT_ERROR"
  | "REQUEST_MISMATCH"
  | "ANCHOR_IDENTITY_MISMATCH"
  | "ANCHOR_TIME_UNKNOWN"
  | "ANCHOR_NOT_BEFORE_CUTOFF"
  | "ANCHOR_INVALID"
  | "CUTOFF_FAILED"
  | "NOT_COMPLETED";

export type CpmmCutoffOutcome =
  | "CUTOFF_BOUND"
  | "MISSING_SOURCE_CUTOFF"
  | "CUTOFF_UNAVAILABLE"
  | "INVALID_SOURCE_CUTOFF"
  | "CUTOFF_BEFORE_ACQUISITION"
  | "NOT_COMPLETED";

export interface CpmmHistoryCutoff {
  readonly slot: number;
  readonly blockTimeSec: number;
  readonly getSlotSeq: number;
  readonly getBlockTimeSeq: number;
  /** The getBlockTime exchange's parsed JSON-RPC payload (supporting evidence for conversions). */
  readonly blockTimePayload: Readonly<{ jsonrpc: "2.0"; id: number; result: number }>;
  readonly retrievedAtMs: number;
}

export interface CpmmWitnessedHistoryEvidence {
  readonly outcome: CpmmEnumerationOutcome;
  readonly cutoffOutcome: CpmmCutoffOutcome;
  /** Fixed detail code for the first failure (never provider text). */
  readonly detail: string | null;
  readonly cutoff: CpmmHistoryCutoff | null;
  readonly anchor: {
    readonly claim: CpmmAnchorClaim;
    readonly witnessed: boolean;
    readonly page: number | null;
    readonly position: number | null;
    readonly blockTimeSec: number | null;
  };
  readonly records: readonly CpmmClassifiedHistoryRecord[];
  readonly timeOrder: "CONSISTENT" | "CONTRADICTION" | "NOT_EVALUATED";
  /** BETWEEN records with a null block time (R8: any one makes every window ambiguous). */
  readonly nullTimeBetween: number;
  readonly exchangeSeqs: readonly number[];
  readonly requestCount: number;
  readonly pagesQueried: number;
  readonly usable: boolean;
  readonly providerAssumptions: readonly string[];
  readonly unresolvedUncertainties: readonly string[];
  readonly nonCertifications: typeof CPMM_HISTORY_NON_CERTIFICATIONS;
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const isSafeNonNegative = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.getOwnPropertyNames(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function decodeUtf8(body: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return null;
  }
}

type ScalarParse =
  | { readonly kind: "RESULT"; readonly value: unknown }
  | { readonly kind: "RPC_ERROR"; readonly code: number }
  | { readonly kind: "MALFORMED"; readonly reason: string };

/** Strict JSON-RPC 2.0 envelope with a scalar result: exactly {jsonrpc,id,result} or an error. */
function parseScalarResponse(body: Buffer, id: number): ScalarParse {
  const text = decodeUtf8(body);
  if (text === null) return { kind: "MALFORMED", reason: "INVALID_UTF8" };
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return { kind: "MALFORMED", reason: "NOT_JSON" };
  }
  if (!isRecord(m)) return { kind: "MALFORMED", reason: "NOT_AN_OBJECT" };
  if (m.jsonrpc !== "2.0") return { kind: "MALFORMED", reason: "NOT_JSON_RPC_2_0" };
  if (m.id !== id) return { kind: "MALFORMED", reason: "RESPONSE_ID_MISMATCH" };
  const keys = Object.keys(m).sort().join(",");
  if (keys === "error,id,jsonrpc") {
    const e = m.error;
    if (!isRecord(e) || typeof e.code !== "number" || !Number.isSafeInteger(e.code)) {
      return { kind: "MALFORMED", reason: "ERROR_INVALID" };
    }
    return { kind: "RPC_ERROR", code: e.code };
  }
  if (keys !== "id,jsonrpc,result") return { kind: "MALFORMED", reason: "RESPONSE_SHAPE_INVALID" };
  return { kind: "RESULT", value: m.result };
}

/** Transport class of an owned exchange; null when the body is complete and usable. */
function transportFailure(
  x: CpmmHistoryExchange,
): "HTTP_ERROR" | "RESPONSE_LIMIT_EXCEEDED" | "TRANSPORT_ERROR" | null {
  if (x.bodyState === "PARTIAL_OVERFLOW") return "RESPONSE_LIMIT_EXCEEDED";
  if (x.entry.httpStatus !== null && x.entry.httpStatus !== 200) return "HTTP_ERROR";
  if (
    x.bodyState !== "COMPLETE" ||
    x.body === null ||
    x.entry.error !== null ||
    x.entry.httpStatus !== 200 ||
    !x.entry.bodyComplete
  ) {
    return "TRANSPORT_ERROR";
  }
  return null;
}

/** The request fields every owned exchange must carry. */
function requestMatches(
  x: CpmmHistoryExchange,
  kind: CpmmHistoryRequestKind,
  binding: CpmmAdapterBinding,
  expectedBody: (id: number) => string,
): boolean {
  const e = x.entry;
  return (
    x.kind === kind &&
    e.lane === CPMM_HISTORY_LANE &&
    e.owner === CPMM_HISTORY_OWNER &&
    e.purpose === CPMM_HISTORY_PURPOSES[kind] &&
    e.requestedIdentity === binding.poolAddress &&
    typeof e.jsonRpcId === "number" &&
    x.requestBody === expectedBody(e.jsonRpcId)
  );
}

// ---------------------------------------------------------------------------------------------
// Binding and anchor claims
// ---------------------------------------------------------------------------------------------

/**
 * The pool binding is a SUPPLIED assertion verified upstream by the account acquisition. This
 * checks only that the context is an ok CPMM pool state whose verification flags are literally
 * true and whose addresses equal the binding; an AMM v4-shaped context is refused.
 */
export function validateCpmmHistoryBinding(
  binding: CpmmAdapterBinding,
  pool: RaydiumCpmmPoolStateSuccess,
): boolean {
  if (!isRecord(binding) || !isRecord(pool)) return false;
  if (
    !isValidSolanaAddressLike(binding.poolAddress) ||
    !isValidSolanaAddressLike(binding.candidateMint)
  ) {
    return false;
  }
  const v = (pool as { verification?: unknown }).verification;
  if (
    pool.ok !== true ||
    !isRecord(v) ||
    v.ownerVerified !== true ||
    v.vaultAuthoritiesVerified !== true ||
    v.tokenProgramsVerified !== true ||
    v.authBumpVerified !== true
  ) {
    return false;
  }
  // AMM v4 contexts carry poolId/vault orientation fields instead of a CPMM pool address.
  if ("poolId" in pool || "ammId" in pool) return false;
  return pool.poolAddress === binding.poolAddress && pool.candidateMint === binding.candidateMint;
}

function isValidSolanaAddressLike(v: unknown): v is string {
  return typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
}

const isValidBlockTime = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= MAX_BLOCK_TIME_SEC;

function anchorClaimValid(a: CpmmAnchorClaim): boolean {
  if (!isRecord(a) || !isValidSolanaSignature(a.signature) || !isSafeNonNegative(a.slot)) {
    return false;
  }
  if (a.blockTimeSec !== null && !isValidBlockTime(a.blockTimeSec)) return false;
  if (a.source === "BOOTSTRAP_PAGE") return isSafeNonNegative(a.bootstrapSeq);
  if (a.source === "LEDGER_RECORD") return isSafeNonNegative(a.ledgerSequence);
  return false;
}

/**
 * A LEDGER_RECORD anchor claim from a CPMM ledger record. Accepted only with a non-null
 * verifiedSlot, which the ledger sets only for decoder-replayable, VERIFIED exchanges; the ledger's
 * own verification is not repeated here.
 */
export function cpmmAnchorFromLedgerRecord(
  record: CpmmSignatureAccountingRecord,
): CpmmAnchorClaim | null {
  if (
    !isRecord(record) ||
    record.verifiedSlot === null ||
    !isSafeNonNegative(record.verifiedSlot)
  ) {
    return null;
  }
  const claim: CpmmAnchorClaim = {
    source: "LEDGER_RECORD",
    signature: record.signature,
    slot: record.verifiedSlot,
    blockTimeSec: record.verifiedBlockTimeSec,
    ledgerSequence: record.sequence,
  };
  return anchorClaimValid(claim) ? deepFreeze(claim) : null;
}

// ---------------------------------------------------------------------------------------------
// Bootstrap analysis (pure)
// ---------------------------------------------------------------------------------------------

export type CpmmBootstrapOutcome =
  | "BOOTSTRAP_ANCHOR"
  | "BOOTSTRAP_EMPTY"
  | "MALFORMED_PAGE"
  | "RPC_ERROR"
  | "HTTP_ERROR"
  | "RESPONSE_LIMIT_EXCEEDED"
  | "TRANSPORT_ERROR"
  | "REQUEST_MISMATCH";

export interface CpmmBootstrapAnalysis {
  readonly outcome: CpmmBootstrapOutcome;
  readonly detail: string | null;
  readonly anchor: CpmmAnchorClaim | null;
  readonly completedAtMs: number | null;
}

/** The bootstrap head page's newest record becomes a BOOTSTRAP_PAGE anchor claim. */
export function analyzeCpmmBootstrap(
  binding: CpmmAdapterBinding,
  exchange: CpmmHistoryExchange,
): CpmmBootstrapAnalysis {
  const done = (
    outcome: CpmmBootstrapOutcome,
    detail: string | null = null,
    anchor: CpmmAnchorClaim | null = null,
  ): CpmmBootstrapAnalysis =>
    deepFreeze({ outcome, detail, anchor, completedAtMs: exchange.entry.completedAtMs });
  if (
    !requestMatches(exchange, "BOOTSTRAP_PAGE", binding, (id) =>
      cpmmBootstrapPageBody(binding.poolAddress, id),
    )
  ) {
    return done("REQUEST_MISMATCH", "BOOTSTRAP_PAGE");
  }
  const transport = transportFailure(exchange);
  if (transport) return done(transport, exchange.entry.error);
  const analysis = analyzePoolActivityResponse(exchange.body!, exchange.entry.jsonRpcId as number);
  if (analysis.kind === "RPC_ERROR") return done("RPC_ERROR", `RPC_ERROR:${analysis.code}`);
  if (analysis.kind === "MALFORMED") return done("MALFORMED_PAGE", analysis.reason);
  const head = analysis.page.records[0];
  if (!head) return done("BOOTSTRAP_EMPTY");
  return done("BOOTSTRAP_ANCHOR", null, {
    source: "BOOTSTRAP_PAGE",
    signature: head.signature,
    slot: head.slot,
    blockTimeSec: head.blockTime,
    bootstrapSeq: exchange.entry.seq,
  });
}

// ---------------------------------------------------------------------------------------------
// Enumeration analysis (pure; drives the collector step by step)
// ---------------------------------------------------------------------------------------------

export interface CpmmEnumerationInput {
  readonly binding: CpmmAdapterBinding;
  readonly anchor: CpmmAnchorClaim;
  /** The acquisition's verified context slot (a supplied assertion here; a lower bound only). */
  readonly acquisitionContextSlot: number;
  /** The enumeration's owned exchanges, in dispatch order. */
  readonly exchanges: readonly CpmmHistoryExchange[];
}

export type CpmmEnumerationNext =
  | { readonly kind: "CUTOFF_SLOT" }
  | { readonly kind: "CUTOFF_BLOCK_TIME"; readonly slot: number }
  | {
      readonly kind: "PAGE";
      readonly minContextSlot: number;
      readonly before?: string | undefined;
    };

export type CpmmEnumerationStep =
  | { readonly status: "NEXT"; readonly next: CpmmEnumerationNext }
  | { readonly status: "FINAL"; readonly evidence: CpmmWitnessedHistoryEvidence };

interface PageRecord {
  readonly signature: string;
  readonly slot: number;
  readonly blockTime: number | null;
  readonly succeeded: boolean;
  readonly err: unknown;
  readonly page: number;
  readonly position: number;
}

/**
 * Analyzes the enumeration's owned exchanges so far. Returns the next request to send, or the
 * final evidence. The collector sends exactly what this returns; offline re-analysis of the same
 * exchanges yields the same evidence.
 */
export function analyzeCpmmEnumeration(input: CpmmEnumerationInput): CpmmEnumerationStep {
  const { binding, anchor, exchanges } = input;
  const L = CPMM_HISTORY_LIMITS;
  let cutoffOutcome: CpmmCutoffOutcome = "NOT_COMPLETED";
  let cutoff: CpmmHistoryCutoff | null = null;
  const records: PageRecord[] = [];
  let pagesQueried = 0;

  const final = (
    outcome: CpmmEnumerationOutcome,
    detail: string | null,
    witness: { page: number; position: number; blockTimeSec: number } | null = null,
  ): CpmmEnumerationStep => {
    const classified = witness && cutoff ? classify(records, witness, anchor, cutoff) : null;
    const usable = outcome === "ANCHOR_WITNESSED" && cutoffOutcome === "CUTOFF_BOUND";
    const evidence: CpmmWitnessedHistoryEvidence = {
      outcome,
      cutoffOutcome,
      detail,
      cutoff,
      anchor: {
        claim: anchor,
        witnessed: witness !== null,
        page: witness?.page ?? null,
        position: witness?.position ?? null,
        blockTimeSec: witness?.blockTimeSec ?? null,
      },
      records:
        classified?.records ?? records.map((r) => ({ ...r, class: "UNCLASSIFIED" as const })),
      timeOrder: classified?.timeOrder ?? "NOT_EVALUATED",
      nullTimeBetween: classified?.nullTimeBetween ?? 0,
      exchangeSeqs: exchanges.map((x) => x.entry.seq),
      requestCount: exchanges.length,
      pagesQueried,
      usable,
      providerAssumptions: [
        ...DEFAULT_PROVIDER_INDEX_ASSUMPTIONS,
        ...CPMM_HISTORY_PROVIDER_ASSUMPTIONS,
      ],
      unresolvedUncertainties: [...DEFAULT_UNRESOLVED_UNCERTAINTIES],
      nonCertifications: CPMM_HISTORY_NON_CERTIFICATIONS,
    };
    return { status: "FINAL", evidence: deepFreeze(evidence) };
  };
  const cutoffFailure = (code: CpmmCutoffOutcome, detail: string | null) => {
    cutoffOutcome = code;
    return final("CUTOFF_FAILED", detail);
  };

  if (!anchorClaimValid(anchor)) return final("ANCHOR_INVALID", "ANCHOR_CLAIM_INVALID");
  if (!isSafeNonNegative(input.acquisitionContextSlot)) {
    return final("ANCHOR_INVALID", "ACQUISITION_CONTEXT_SLOT_INVALID");
  }
  if (exchanges.length > L.enumerationMaxRequests)
    return final("REQUEST_MISMATCH", "TOO_MANY_EXCHANGES");
  for (let i = 1; i < exchanges.length; i++) {
    if (exchanges[i]!.entry.seq <= exchanges[i - 1]!.entry.seq) {
      return final("REQUEST_MISMATCH", "SEQUENCE_NOT_INCREASING");
    }
  }

  // 1. Cutoff slot.
  const slotX = exchanges[0];
  if (!slotX) return { status: "NEXT", next: { kind: "CUTOFF_SLOT" } };
  if (!requestMatches(slotX, "CUTOFF_SLOT", binding, cpmmCutoffSlotBody)) {
    return cutoffFailure("INVALID_SOURCE_CUTOFF", "CUTOFF_SLOT_REQUEST_MISMATCH");
  }
  const slotTransport = transportFailure(slotX);
  if (slotTransport) return cutoffFailure("CUTOFF_UNAVAILABLE", slotTransport);
  const slotParse = parseScalarResponse(slotX.body!, slotX.entry.jsonRpcId as number);
  if (slotParse.kind === "RPC_ERROR")
    return cutoffFailure("CUTOFF_UNAVAILABLE", `RPC_ERROR:${slotParse.code}`);
  if (slotParse.kind === "MALFORMED")
    return cutoffFailure("INVALID_SOURCE_CUTOFF", slotParse.reason);
  if (!isSafeNonNegative(slotParse.value))
    return cutoffFailure("INVALID_SOURCE_CUTOFF", "SLOT_RESULT_INVALID");
  const cutoffSlot = slotParse.value;
  if (cutoffSlot < input.acquisitionContextSlot) {
    return cutoffFailure("CUTOFF_BEFORE_ACQUISITION", null);
  }

  // 2. Cutoff block time, bound to the cutoff slot.
  const timeX = exchanges[1];
  if (!timeX) return { status: "NEXT", next: { kind: "CUTOFF_BLOCK_TIME", slot: cutoffSlot } };
  if (
    !requestMatches(timeX, "CUTOFF_BLOCK_TIME", binding, (id) =>
      cpmmCutoffBlockTimeBody(cutoffSlot, id),
    )
  ) {
    return cutoffFailure("INVALID_SOURCE_CUTOFF", "BLOCK_TIME_REQUEST_NOT_BOUND_TO_SLOT");
  }
  const timeTransport = transportFailure(timeX);
  if (timeTransport) return cutoffFailure("CUTOFF_UNAVAILABLE", timeTransport);
  const timeParse = parseScalarResponse(timeX.body!, timeX.entry.jsonRpcId as number);
  if (timeParse.kind === "RPC_ERROR")
    return cutoffFailure("CUTOFF_UNAVAILABLE", `RPC_ERROR:${timeParse.code}`);
  if (timeParse.kind === "MALFORMED")
    return cutoffFailure("INVALID_SOURCE_CUTOFF", timeParse.reason);
  if (timeParse.value === null) return cutoffFailure("MISSING_SOURCE_CUTOFF", "BLOCK_TIME_NULL");
  if (!isValidBlockTime(timeParse.value))
    return cutoffFailure("INVALID_SOURCE_CUTOFF", "BLOCK_TIME_INVALID");
  if (timeX.entry.completedAtMs === null)
    return cutoffFailure("INVALID_SOURCE_CUTOFF", "BLOCK_TIME_NOT_COMPLETED");
  cutoff = {
    slot: cutoffSlot,
    blockTimeSec: timeParse.value,
    getSlotSeq: slotX.entry.seq,
    getBlockTimeSeq: timeX.entry.seq,
    blockTimePayload: {
      jsonrpc: "2.0",
      id: timeX.entry.jsonRpcId as number,
      result: timeParse.value,
    },
    retrievedAtMs: timeX.entry.completedAtMs,
  };
  cutoffOutcome = "CUTOFF_BOUND";

  // 3. Witnessed enumeration: newest-first pages until the anchor appears.
  if (anchor.slot >= cutoffSlot) return final("ANCHOR_NOT_BEFORE_CUTOFF", null);
  const seen = new Set<string>();
  let previousOldest: { signature: string; slot: number } | null = null;
  for (let k = 0; ; k++) {
    const pageX = exchanges[2 + k];
    if (!pageX) {
      if (k >= L.maxPages) return final("MAX_PAGES_EXHAUSTED", null);
      return {
        status: "NEXT",
        next: {
          kind: "PAGE",
          minContextSlot: cutoffSlot,
          ...(previousOldest ? { before: previousOldest.signature } : {}),
        },
      };
    }
    if (k >= L.maxPages) return final("REQUEST_MISMATCH", "TOO_MANY_PAGES");
    const before = previousOldest?.signature;
    if (
      !requestMatches(pageX, "PAGE", binding, (id) =>
        cpmmHistoryPageBody(binding.poolAddress, id, cutoffSlot, before),
      )
    ) {
      return final("REQUEST_MISMATCH", `PAGE_${k + 1}`);
    }
    // The cutoff precedes the history: every page is dispatched after getBlockTime completed.
    if (pageX.entry.dispatchedAtMs < cutoff.retrievedAtMs) {
      cutoffOutcome = "INVALID_SOURCE_CUTOFF";
      return final("CUTOFF_FAILED", "PAGE_DISPATCHED_BEFORE_CUTOFF");
    }
    pagesQueried++;
    const transport = transportFailure(pageX);
    if (transport) return final(transport, pageX.entry.error);
    const analysis = analyzePoolActivityResponse(pageX.body!, pageX.entry.jsonRpcId as number);
    if (analysis.kind === "RPC_ERROR") {
      return analysis.code === CPMM_MIN_CONTEXT_SLOT_NOT_REACHED
        ? final("CONTEXT_SLOT_NOT_REACHED", null)
        : final("RPC_ERROR", `RPC_ERROR:${analysis.code}`);
    }
    if (analysis.kind === "MALFORMED") return final("MALFORMED_PAGE", analysis.reason);
    const page = analysis.page.records;
    if (previousOldest && page.length > 0 && page[0]!.slot > previousOldest.slot) {
      return final("BOUNDARY_VIOLATION", `PAGE_${k + 1}`);
    }
    let anchorPosition = -1;
    for (const r of page) {
      if (seen.has(r.signature)) return final("DUPLICATE_ACROSS_PAGES", `PAGE_${k + 1}`);
      seen.add(r.signature);
      records.push({
        signature: r.signature,
        slot: r.slot,
        blockTime: r.blockTime,
        succeeded: r.succeeded,
        err: r.err,
        page: k + 1,
        position: r.position,
      });
      if (anchorPosition === -1 && r.signature === anchor.signature) anchorPosition = r.position;
    }
    if (anchorPosition !== -1) {
      const witnessed = page.find((r) => r.position === anchorPosition)!;
      if (witnessed.slot !== anchor.slot) return final("ANCHOR_IDENTITY_MISMATCH", "SLOT");
      if (anchor.blockTimeSec !== null && witnessed.blockTime !== anchor.blockTimeSec) {
        return final("ANCHOR_IDENTITY_MISMATCH", "BLOCK_TIME");
      }
      if (witnessed.blockTime === null) return final("ANCHOR_TIME_UNKNOWN", null);
      if (exchanges.length > 3 + k) return final("REQUEST_MISMATCH", "EXCHANGE_AFTER_WITNESS");
      return final("ANCHOR_WITNESSED", null, {
        page: k + 1,
        position: anchorPosition,
        blockTimeSec: witnessed.blockTime,
      });
    }
    if (page.length < L.pageLimit) return final("ANCHOR_NOT_FOUND", null);
    previousOldest = { signature: page.at(-1)!.signature, slot: page.at(-1)!.slot };
  }
}

/**
 * R2/R3/R5/R8: classification by slot (never intra-slot order), one block time per slot,
 * monotone times consistent with the cutoff, and the count of BETWEEN records with null times.
 */
function classify(
  records: readonly PageRecord[],
  witness: { page: number; position: number; blockTimeSec: number },
  anchor: CpmmAnchorClaim,
  cutoff: CpmmHistoryCutoff,
): {
  records: CpmmClassifiedHistoryRecord[];
  timeOrder: "CONSISTENT" | "CONTRADICTION";
  nullTimeBetween: number;
} {
  const out: CpmmClassifiedHistoryRecord[] = [];
  let nullTimeBetween = 0;
  for (const r of records) {
    const isAnchor = r.page === witness.page && r.position === witness.position;
    const cls: CpmmRecordClass = isAnchor
      ? "ANCHOR"
      : r.slot > cutoff.slot
        ? "AFTER_CUTOFF"
        : r.slot > anchor.slot
          ? "BETWEEN"
          : r.slot === anchor.slot
            ? "ANCHOR_SLOT"
            : "OLDER_THAN_ANCHOR";
    if (cls === "BETWEEN" && r.blockTime === null) nullTimeBetween++;
    out.push({ ...r, class: cls });
  }
  // One time per slot, including the anchor's slot and the cutoff slot.
  const timeBySlot = new Map<number, number>([
    [anchor.slot, witness.blockTimeSec],
    [cutoff.slot, cutoff.blockTimeSec],
  ]);
  let contradiction = anchor.slot === cutoff.slot && witness.blockTimeSec !== cutoff.blockTimeSec;
  for (const r of records) {
    if (r.blockTime === null) continue;
    const known = timeBySlot.get(r.slot);
    if (known === undefined) timeBySlot.set(r.slot, r.blockTime);
    else if (known !== r.blockTime) contradiction = true;
  }
  // Monotone in slot, and consistent with the cutoff on both sides.
  const ordered = [...timeBySlot.entries()].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i]![1] < ordered[i - 1]![1]) contradiction = true;
  }
  return {
    records: out,
    timeOrder: contradiction ? "CONTRADICTION" : "CONSISTENT",
    nullTimeBetween,
  };
}

// ---------------------------------------------------------------------------------------------
// Window evaluation and conversions (pure)
// ---------------------------------------------------------------------------------------------

export interface CpmmHistoryWindow {
  /** ON-CHAIN milliseconds, inclusive. */
  readonly startMs: number;
  /** ON-CHAIN milliseconds, exclusive. */
  readonly endMs: number;
}

export type CpmmHistoryWindowResult =
  | { readonly status: "COVERED"; readonly signatures: readonly string[] }
  | {
      readonly status:
        | "EVIDENCE_NOT_USABLE"
        | "WINDOW_INVALID"
        | "TIME_ORDER_CONTRADICTION"
        | "WINDOW_NOT_COVERED"
        | "AMBIGUOUS_TIMESTAMP";
    };

/**
 * R6–R9. Coverage needs the anchor's time strictly before the window start and the window end at
 * or before the cutoff time; any BETWEEN record with a null time makes the window ambiguous.
 * Reconciles nothing and qualifies nothing.
 */
export function evaluateCpmmHistoryWindow(
  evidence: CpmmWitnessedHistoryEvidence,
  window: CpmmHistoryWindow,
): CpmmHistoryWindowResult {
  if (!evidence.usable || evidence.cutoff === null || evidence.anchor.blockTimeSec === null) {
    return { status: "EVIDENCE_NOT_USABLE" };
  }
  if (
    !isRecord(window) ||
    !Number.isSafeInteger(window.startMs) ||
    !Number.isSafeInteger(window.endMs) ||
    window.startMs >= window.endMs
  ) {
    return { status: "WINDOW_INVALID" };
  }
  if (evidence.timeOrder !== "CONSISTENT") return { status: "TIME_ORDER_CONTRADICTION" };
  const anchorMs = evidence.anchor.blockTimeSec * 1000;
  const cutoffMs = evidence.cutoff.blockTimeSec * 1000;
  if (!(anchorMs < window.startMs) || !(window.endMs <= cutoffMs)) {
    return { status: "WINDOW_NOT_COVERED" };
  }
  if (evidence.nullTimeBetween > 0) return { status: "AMBIGUOUS_TIMESTAMP" };
  const signatures = evidence.records
    .filter(
      (r) =>
        r.class === "BETWEEN" &&
        r.blockTime !== null &&
        window.startMs <= r.blockTime * 1000 &&
        r.blockTime * 1000 < window.endMs,
    )
    .map((r) => r.signature);
  return deepFreeze({ status: "COVERED", signatures });
}

/** The ledger's unchanged cutoff input; null unless the evidence is usable. */
export function toCpmmAccountingCutoff(
  evidence: CpmmWitnessedHistoryEvidence,
): CpmmAccountingCutoff | null {
  if (!evidence.usable || evidence.cutoff === null) return null;
  return deepFreeze({
    slot: evidence.cutoff.slot,
    blockTimeMs: evidence.cutoff.blockTimeSec * 1000,
    provenance: "ON_CHAIN_BLOCK_TIME",
  });
}

/** The evaluator's getBlockTime cutoff shape; null unless the evidence is usable. */
export function toSourceCutoffEvidence(
  evidence: CpmmWitnessedHistoryEvidence,
): SourceCutoffEvidence | null {
  if (!evidence.usable || evidence.cutoff === null) return null;
  const c = evidence.cutoff;
  return deepFreeze({
    sourceMethod: "getBlockTime",
    responseField: "result",
    commitment: "confirmed",
    provenance: "ON_CHAIN_BLOCK_TIME",
    slot: c.slot,
    cutoffTimestampMs: c.blockTimeSec * 1000,
    retrievedAtMs: c.retrievedAtMs,
    responsePayload: { ...c.blockTimePayload },
    requestContext: { slot: c.slot },
  });
}
