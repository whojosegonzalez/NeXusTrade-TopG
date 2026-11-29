/**
 * CPMM witnessed history and on-chain cutoff (Step 7, slice 1). Isolated and unwired.
 *
 * Contract: docs/research-planning/cpmm-witnessed-history-step7-contract.md.
 *
 * This file holds:
 * - the PURE evidence analyzer: exact request bodies, strict response parsing, the cutoff pair,
 *   witnessed enumeration, slot-based classification and the timestamp/window rules. It has no
 *   clock, transport, timer or callback, so live collection and offline re-analysis agree;
 * - the bounded collector that dispatches through an injected PaperRequestSession without
 *   changing it: sequence-based exchange ownership, exactly-once accounting, no overlapping
 *   operations, bounded waiting with sticky refusals, owned-only cleanup and a synchronous final
 *   decision boundary.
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
import {
  MIN_SOLANA_RPC_PACING_MS,
  PaperRequestSession,
  type PaperRequestDispatch,
  type PaperRequestExchange,
  type PaperRequestExchangeEvidence,
  type PaperRequestLedgerEntry,
  type PaperRequestSessionTimers,
} from "./PaperRequestSession.js";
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
  | "EXCHANGE_INVALID"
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

/**
 * Freezes plain objects and arrays deeply. Typed-array views (response bodies) cannot be frozen;
 * they are private copies taken once when an exchange is claimed.
 */
function deepFreeze<T>(value: T): T {
  if (
    value !== null &&
    typeof value === "object" &&
    !ArrayBuffer.isView(value) &&
    !Object.isFrozen(value)
  ) {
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

/** The response cap each request kind is dispatched with. */
const capFor = (kind: CpmmHistoryRequestKind): number =>
  kind === "PAGE" || kind === "BOOTSTRAP_PAGE"
    ? CPMM_HISTORY_LIMITS.pageMaxResponseBytes
    : CPMM_HISTORY_LIMITS.cutoffMaxResponseBytes;
const isHttpStatusLike = (v: unknown): v is number => isSafeNonNegative(v) && v <= 999;

/**
 * The accepted bounded reader's accounting (PaperRequestSession over readBoundedStream), checked
 * before any body is parsed: the request-kind cap; COMPLETE holds the whole body within the cap
 * with the observed count equal to its length; PARTIAL_OVERFLOW retains exactly the cap after
 * observing more; NOT_READ holds neither a body nor a count and records an error.
 */
function accountingValid(x: CpmmHistoryExchange): boolean {
  const e = x.entry;
  const cap = capFor(x.kind);
  if (x.maxResponseBytes !== cap) return false;
  switch (x.bodyState) {
    case "COMPLETE":
      return (
        Buffer.isBuffer(x.body) &&
        x.body.length <= cap &&
        x.observedBodyBytes === x.body.length &&
        e.bodyComplete === true &&
        e.error === null &&
        isHttpStatusLike(e.httpStatus)
      );
    case "PARTIAL_OVERFLOW":
      return (
        Buffer.isBuffer(x.body) &&
        x.body.length === cap &&
        isSafeNonNegative(x.observedBodyBytes) &&
        x.observedBodyBytes > cap &&
        e.bodyComplete === false &&
        e.error === "RESPONSE_TOO_LARGE" &&
        isHttpStatusLike(e.httpStatus)
      );
    case "NOT_READ":
      return (
        x.body === null &&
        x.observedBodyBytes === null &&
        e.bodyComplete === false &&
        typeof e.error === "string" &&
        e.error !== "" &&
        (e.httpStatus === null || isHttpStatusLike(e.httpStatus))
      );
    default:
      return false;
  }
}

/**
 * Accounting, then chronology: safe non-negative timestamps with completion at or after dispatch;
 * after the operation's previous exchange, dispatch at or after its completion (the requests are
 * sequential) and at least MIN_SOLANA_RPC_PACING_MS after its dispatch. Sequence numbers alone do
 * not establish chronology. Equality is allowed at each boundary.
 */
function exchangeIntegrity(
  x: CpmmHistoryExchange,
  previous: CpmmHistoryExchange | null,
): "ACCOUNTING_INVALID" | "CHRONOLOGY_INVALID" | "PACING_INVALID" | null {
  if (!accountingValid(x)) return "ACCOUNTING_INVALID";
  const d = x.entry.dispatchedAtMs;
  const c = x.entry.completedAtMs;
  if (!isSafeNonNegative(d) || !isSafeNonNegative(c) || c < d) return "CHRONOLOGY_INVALID";
  if (previous !== null) {
    // The previous exchange already passed this check, so its completion is a number.
    if (d < previous.entry.completedAtMs!) return "CHRONOLOGY_INVALID";
    if (d - previous.entry.dispatchedAtMs < MIN_SOLANA_RPC_PACING_MS) return "PACING_INVALID";
  }
  return null;
}

/**
 * The analyzer's own accounting and chronology check, exported unchanged so offline verification
 * can apply it to every retained exchange, including those no analysis consumed.
 */
export const cpmmHistoryExchangeIntegrity = exchangeIntegrity;
/** The response cap each request kind is dispatched with, exported unchanged. */
export const cpmmHistoryResponseCap = capFor;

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
  | "REQUEST_MISMATCH"
  | "EXCHANGE_INVALID";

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
  const integrity = exchangeIntegrity(exchange, null);
  if (integrity) return done("EXCHANGE_INVALID", integrity);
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
  const slotIntegrity = exchangeIntegrity(slotX, null);
  if (slotIntegrity) return cutoffFailure("INVALID_SOURCE_CUTOFF", `CUTOFF_SLOT:${slotIntegrity}`);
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
  const timeIntegrity = exchangeIntegrity(timeX, slotX);
  if (timeIntegrity) {
    return cutoffFailure("INVALID_SOURCE_CUTOFF", `CUTOFF_BLOCK_TIME:${timeIntegrity}`);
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
    // Non-null: the chronology check above.
    retrievedAtMs: timeX.entry.completedAtMs!,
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
    const pageIntegrity = exchangeIntegrity(pageX, exchanges[1 + k]!);
    if (pageIntegrity) return final("EXCHANGE_INVALID", `PAGE_${k + 1}:${pageIntegrity}`);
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

// ---------------------------------------------------------------------------------------------
// Bounded collector (dispatches through an injected PaperRequestSession; never changes it)
// ---------------------------------------------------------------------------------------------

export interface CpmmWitnessedHistoryCollectorOptions {
  readonly session: PaperRequestSession;
  /** The RPC endpoint; may carry credentials, so it is compared but never stored in results. */
  readonly rpcUrl: string;
  readonly binding: CpmmAdapterBinding;
  /** The acquisition-verified pool context (a supplied assertion here). */
  readonly pool: RaydiumCpmmPoolStateSuccess;
  /** The acquisition's verified context slot (a supplied assertion; a lower bound only). */
  readonly acquisitionContextSlot: number;
  /** Owned timers (deadline, cleanup bound). */
  readonly timers: PaperRequestSessionTimers;
}

export interface CpmmHistoryOperationOptions {
  /** Caller cancellation. */
  readonly signal?: AbortSignal | undefined;
  /** Absolute deadline on the session clock; at most the operation's limit after its start. */
  readonly deadlineMs?: number | undefined;
}

export interface CpmmEnumerateOptions extends CpmmHistoryOperationOptions {
  readonly anchor: CpmmAnchorClaim;
}

/** Usage refusals: the call sent nothing and changed nothing. */
export type CpmmHistoryUsageRefusal =
  | "OPERATION_IN_PROGRESS"
  | "ALREADY_STARTED"
  | "BOOTSTRAP_AFTER_ENUMERATION"
  | "OPTIONS_INVALID";

/** An owned dispatch with no claimed exchange at the decision (audit; never usable evidence). */
export interface CpmmUnclaimedDispatch {
  readonly kind: CpmmHistoryRequestKind;
  readonly seq: number;
  readonly jsonRpcId: number;
  readonly dispatchedAtMs: number;
  /**
   * NOT_SETTLED: the session had not completed it when the operation decided (genuinely
   * unsettled); EVIDENCE_NOT_CLAIMED: it completed but no exchange evidence was claimed; otherwise
   * the claim issue (EVIDENCE_ENTRY_MISMATCH:<field> or EVIDENCE_BODY_MISMATCH).
   */
  readonly reason: string;
}

/**
 * Frozen snapshots of the inputs the operation held, taken by the collector (never the caller's
 * objects). A field is `null` when the value was not established, not consumed or not applicable;
 * no effective value is ever filled in.
 */
export interface CpmmHistoryOperationInputs {
  /** The collector's own copy of the binding when validated at construction; otherwise null. */
  readonly binding: CpmmAdapterBinding | null;
  /** Enumeration: the constructor value when a safe non-negative integer; bootstrap: null. */
  readonly acquisitionContextSlot: number | null;
  /**
   * Enumeration: the collector's copy of the supplied claim, taken once when the operation body
   * starts and used for every check and analysis step; null unless that copy is a valid claim.
   */
  readonly anchor: CpmmAnchorClaim | null;
  /** NOT_APPLICABLE (bootstrap), NOT_CONSUMED (the body never ran), VALID or INVALID. */
  readonly anchorStatus: "NOT_APPLICABLE" | "NOT_CONSUMED" | "VALID" | "INVALID";
  /** The effective absolute deadline; null after a start clock failure or OPTIONS_INVALID. */
  readonly deadlineMs: number | null;
  readonly deadlineSupplied: boolean;
  readonly signalSupplied: boolean;
}

/**
 * CLAIMED: dispatched with a claimed exchange. UNCLAIMED: dispatched without one (`detail` is the
 * unclaimed reason). DECLINED: never dispatched, and the session's dispatch promise was observed to
 * settle before the decision (`detail` is the session's refusal code; DISPATCH_EXCEPTION when it
 * rejected or threw; DISPATCH_NOT_RECORDED when it reported a dispatch that never reached the
 * dispatch record, a session contract violation). PENDING: never dispatched and no settlement
 * observed before the decision. A sticky owned refusal alone never makes a request DECLINED.
 */
export type CpmmHistoryRequestDisposition = "CLAIMED" | "UNCLAIMED" | "DECLINED" | "PENDING";

/** One owned request slot, in creation order, as it stood at the decision. */
export interface CpmmHistoryRequestRecord {
  readonly kind: CpmmHistoryRequestKind;
  readonly jsonRpcId: number;
  /** The guarded clock reading the collector used when constructing the request. */
  readonly createdAtMs: number;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly dispatchedSeq: number | null;
  readonly disposition: CpmmHistoryRequestDisposition;
  readonly detail: string | null;
  /** The owned refusal the collector made sticky while the request was queued, or null. */
  readonly stickyRefusal: string | null;
}

/** The frozen ledger snapshot the final cross-check used; `endLength` is derived from it. */
export interface CpmmHistoryLedgerSnapshot {
  readonly startLength: number;
  readonly endLength: number;
  /** Every entry from `startLength` on (owned and unrelated), with exactly the ledger fields. */
  readonly entries: readonly PaperRequestLedgerEntry[];
}

export interface CpmmHistoryOperationResult {
  readonly operation: "BOOTSTRAP" | "ENUMERATION";
  /** The first failure, or the analysis outcome when there was none. */
  readonly outcome: string;
  /** Every failure in order (append-only; the first cause keeps its place). */
  readonly failures: readonly string[];
  /**
   * Every owned exchange claimed before the decision, once each, in dispatch order: including
   * those a failure, cancellation or deadline kept the analysis from using. Audit evidence only;
   * the operation is usable only when `usable` is true.
   */
  readonly exchanges: readonly CpmmHistoryExchange[];
  /** Owned dispatches with no claimed exchange at the decision, in dispatch order. */
  readonly unclaimedDispatches: readonly CpmmUnclaimedDispatch[];
  readonly bootstrap: CpmmBootstrapAnalysis | null;
  readonly evidence: CpmmWitnessedHistoryEvidence | null;
  /** True only for a failure-free ANCHOR_WITNESSED enumeration with the cutoff bound. */
  readonly usable: boolean;
  readonly startedAtMs: number | null;
  readonly decidedAtMs: number | null;
  /** Null for usage refusals, which consumed nothing. */
  readonly inputs: CpmmHistoryOperationInputs | null;
  /** Every owned request slot in creation order (empty for usage refusals). */
  readonly requests: readonly CpmmHistoryRequestRecord[];
  /** Null for usage refusals, which read no ledger. */
  readonly ledger: CpmmHistoryLedgerSnapshot | null;
  /**
   * The session-open value sampled once at the decision boundary (after the final clock read);
   * null when the operation sent nothing and the state was not sampled. This is the collector's
   * observation; any later stop-reason read by a caller is a separate, later fact.
   */
  readonly sessionOpenAtDecision: boolean | null;
  readonly nonCertifications: typeof CPMM_HISTORY_NON_CERTIFICATIONS;
}

interface OwnedSlot {
  readonly kind: CpmmHistoryRequestKind;
  readonly url: string;
  readonly requestBody: string;
  readonly jsonRpcId: number;
  readonly maxResponseBytes: number;
  readonly createdAtMs: number;
  readonly timeoutMs: number;
  /** Set once while queued; the session declines the request whenever it reaches it. */
  stickyRefusal: string | null;
  /** A settlement of session.dispatch observed before the decision with no dispatch record. */
  declined: string | null;
  dispatched: PaperRequestLedgerEntry | null;
  dispatchDuplicated: boolean;
  record: CpmmHistoryExchange | null;
  issue: string | null;
  /** Set once the owning operation has decided; later evidence never changes a result. */
  closed: boolean;
}

const DISPATCH_FIELDS = [
  "seq",
  "lane",
  "owner",
  "purpose",
  "requestedIdentity",
  "jsonRpcId",
  "dispatchedAtMs",
] as const;
const LEDGER_FIELDS = [
  ...DISPATCH_FIELDS,
  "completedAtMs",
  "httpStatus",
  "bodyComplete",
  "error",
] as const;

/** Owned refusal codes; never a session-terminal code, so a refusal never stops the session. */
const OWNED_REFUSAL = Object.freeze({
  cancelled: "CPMM_HISTORY_OPERATOR_CANCELLED",
  deadline: "CPMM_HISTORY_DEADLINE_EXPIRED",
  closed: "CPMM_HISTORY_OPERATION_CLOSED",
});

/** A primitive value as read; an object or function becomes undefined (never a valid field). */
const primitiveField = (v: unknown): unknown =>
  v !== null && (typeof v === "object" || typeof v === "function") ? undefined : v;

/**
 * The collector's own frozen copy of a supplied anchor claim: each known field read exactly once,
 * primitives only, so the caller's object is never frozen or re-read. The copy is valid exactly
 * when the supplied fields are (object-valued fields are invalid either way); a non-record is null.
 */
function copyAnchorClaim(a: unknown): CpmmAnchorClaim | null {
  if (!isRecord(a)) return null;
  const source = primitiveField(a.source);
  const copy: Record<string, unknown> = {
    source,
    signature: primitiveField(a.signature),
    slot: primitiveField(a.slot),
    blockTimeSec: primitiveField(a.blockTimeSec),
  };
  if (source === "BOOTSTRAP_PAGE") copy.bootstrapSeq = primitiveField(a.bootstrapSeq);
  if (source === "LEDGER_RECORD") copy.ledgerSequence = primitiveField(a.ledgerSequence);
  return Object.freeze(copy) as unknown as CpmmAnchorClaim;
}

/** Exactly the ledger fields of an entry, as a new frozen object. */
const ledgerProjection = (e: PaperRequestLedgerEntry): PaperRequestLedgerEntry =>
  Object.freeze(
    Object.fromEntries(LEDGER_FIELDS.map((k) => [k, e[k]])),
  ) as unknown as PaperRequestLedgerEntry;

/**
 * One collector per (session, binding). Wire `onExchangeComplete` into the session at construction,
 * directly or as one observer of createExchangeObserverFanOut. It never throws and returns nothing.
 */
export class CpmmWitnessedHistoryCollector {
  readonly #session: PaperRequestSession;
  readonly #rpcUrl: string;
  readonly #binding: CpmmAdapterBinding;
  readonly #bindingValid: boolean;
  readonly #acquisitionContextSlot: number;
  readonly #timers: PaperRequestSessionTimers;
  readonly #slots: OwnedSlot[] = [];
  #dispatchedCount = 0;
  #inProgress = false;
  #bootstrapStarted = false;
  #enumerationStarted = false;
  #bootstrapResult: CpmmHistoryOperationResult | null = null;

  public constructor(options: CpmmWitnessedHistoryCollectorOptions) {
    if (!isRecord(options) || !(options.session instanceof PaperRequestSession)) {
      throw new Error("[CPMM_HISTORY_INIT] session must be a PaperRequestSession");
    }
    if (typeof options.rpcUrl !== "string" || options.rpcUrl === "") {
      throw new Error("[CPMM_HISTORY_INIT] rpcUrl is required");
    }
    const t = options.timers;
    if (
      !isRecord(t) ||
      typeof t.setTimeout !== "function" ||
      typeof t.clearTimeout !== "function"
    ) {
      throw new Error("[CPMM_HISTORY_INIT] timers are required");
    }
    this.#session = options.session;
    this.#rpcUrl = options.rpcUrl;
    this.#binding = Object.freeze({
      poolAddress: String(options.binding?.poolAddress),
      candidateMint: String(options.binding?.candidateMint),
    });
    this.#bindingValid = validateCpmmHistoryBinding(options.binding, options.pool);
    this.#acquisitionContextSlot = options.acquisitionContextSlot;
    this.#timers = t;
  }

  /** The session's exchange observer for this collector. Never throws; returns nothing. */
  public readonly onExchangeComplete = (evidence: PaperRequestExchangeEvidence): void => {
    try {
      this.#observe(evidence);
    } catch {
      // An observer never affects the exchange; ownership problems surface in the result.
    }
  };

  #observe(evidence: PaperRequestExchangeEvidence): void {
    const seq = evidence?.entry?.seq;
    const slot = this.#slots.find((s) => s.dispatched !== null && s.dispatched.seq === seq);
    if (!slot || slot.closed) return; // Unrelated owners, or late evidence after the decision.
    if (slot.record !== null || slot.issue === "EVIDENCE_DUPLICATED") {
      slot.issue = "EVIDENCE_DUPLICATED";
      return;
    }
    const dispatched = slot.dispatched!;
    const mismatch = DISPATCH_FIELDS.find((k) => evidence.entry[k] !== dispatched[k]);
    if (mismatch) {
      slot.issue ??= `EVIDENCE_ENTRY_MISMATCH:${mismatch}`;
      return;
    }
    const body = evidence.body;
    if (
      evidence.method !== "POST" ||
      evidence.url !== slot.url ||
      evidence.requestBody !== slot.requestBody ||
      evidence.maxResponseBytes !== slot.maxResponseBytes ||
      (body !== null && (!Buffer.isBuffer(body) || body.length > slot.maxResponseBytes))
    ) {
      slot.issue ??= "EVIDENCE_BODY_MISMATCH";
      return;
    }
    slot.record = deepFreeze({
      kind: slot.kind,
      entry: { ...evidence.entry },
      requestBody: slot.requestBody,
      bodyState: evidence.bodyState,
      body: body === null ? null : Buffer.from(body),
      observedBodyBytes: evidence.observedBodyBytes,
      maxResponseBytes: evidence.maxResponseBytes,
    });
  }

  /** At most one head page (1 request, 10,000 ms); never chained into the enumeration. */
  public bootstrap(options: CpmmHistoryOperationOptions = {}): Promise<CpmmHistoryOperationResult> {
    const refused = this.#usage("BOOTSTRAP");
    if (refused) return Promise.resolve(refused);
    this.#bootstrapStarted = true;
    return this.#operate(
      "BOOTSTRAP",
      options,
      CPMM_HISTORY_LIMITS.bootstrapDeadlineMs,
      async (op) => {
        const r = await op.request("BOOTSTRAP_PAGE", (id) =>
          cpmmBootstrapPageBody(this.#binding.poolAddress, id),
        );
        if ("failure" in r) return op.fail(r.failure);
        op.exchanges.push(r.exchange);
        op.setBootstrap(analyzeCpmmBootstrap(this.#binding, r.exchange));
      },
    ).then((result) => {
      this.#bootstrapResult = result;
      return result;
    });
  }

  /** Cutoff pair then at most 3 pages (5 requests, 30,000 ms). */
  public enumerate(options: CpmmEnumerateOptions): Promise<CpmmHistoryOperationResult> {
    const refused = this.#usage("ENUMERATION");
    if (refused) return Promise.resolve(refused);
    this.#enumerationStarted = true;
    return this.#operate(
      "ENUMERATION",
      options,
      CPMM_HISTORY_LIMITS.enumerationDeadlineMs,
      async (op) => {
        // One copy of the supplied claim, used for every check below and recorded as consumed.
        const anchor = copyAnchorClaim(options?.anchor) as CpmmAnchorClaim;
        op.setAnchor(anchor);
        if (anchor?.source === "BOOTSTRAP_PAGE") {
          const b = this.#bootstrapResult?.bootstrap;
          const settled =
            b?.outcome === "BOOTSTRAP_ANCHOR" &&
            this.#bootstrapResult?.failures.length === 0 &&
            b.anchor !== null &&
            b.anchor.source === "BOOTSTRAP_PAGE" &&
            b.anchor.bootstrapSeq === anchor.bootstrapSeq &&
            b.anchor.signature === anchor.signature &&
            b.anchor.slot === anchor.slot &&
            b.anchor.blockTimeSec === anchor.blockTimeSec;
          if (!settled) return op.fail("ANCHOR_SOURCE_NOT_SETTLED");
        }
        for (;;) {
          const step = analyzeCpmmEnumeration({
            binding: this.#binding,
            anchor,
            acquisitionContextSlot: this.#acquisitionContextSlot,
            exchanges: op.exchanges,
          });
          if (step.status === "FINAL") return op.setEvidence(step.evidence);
          const next = step.next;
          const build =
            next.kind === "CUTOFF_SLOT"
              ? (id: number) => cpmmCutoffSlotBody(id)
              : next.kind === "CUTOFF_BLOCK_TIME"
                ? (id: number) => cpmmCutoffBlockTimeBody(next.slot, id)
                : (id: number) =>
                    cpmmHistoryPageBody(
                      this.#binding.poolAddress,
                      id,
                      next.minContextSlot,
                      next.before,
                    );
          const r = await op.request(next.kind, build);
          if ("failure" in r) return op.fail(r.failure);
          op.exchanges.push(r.exchange);
        }
      },
    );
  }

  #usage(operation: "BOOTSTRAP" | "ENUMERATION"): CpmmHistoryOperationResult | null {
    const refusal: CpmmHistoryUsageRefusal | null = this.#inProgress
      ? "OPERATION_IN_PROGRESS"
      : operation === "BOOTSTRAP" && this.#enumerationStarted
        ? "BOOTSTRAP_AFTER_ENUMERATION"
        : (operation === "BOOTSTRAP" ? this.#bootstrapStarted : this.#enumerationStarted)
          ? "ALREADY_STARTED"
          : null;
    if (refusal === null) return null;
    return deepFreeze({
      operation,
      outcome: refusal,
      failures: [refusal],
      exchanges: [],
      unclaimedDispatches: [],
      bootstrap: null,
      evidence: null,
      usable: false,
      startedAtMs: null,
      decidedAtMs: null,
      inputs: null,
      requests: [],
      ledger: null,
      sessionOpenAtDecision: null,
      nonCertifications: CPMM_HISTORY_NON_CERTIFICATIONS,
    });
  }

  async #operate(
    operation: "BOOTSTRAP" | "ENUMERATION",
    options: CpmmHistoryOperationOptions,
    limitMs: number,
    body: (op: OperationContext) => Promise<void>,
  ): Promise<CpmmHistoryOperationResult> {
    this.#inProgress = true;
    const session = this.#session;
    const timers = this.#timers;
    const failures: string[] = [];
    const fail = (code: string): void => {
      if (!failures.includes(code)) failures.push(code);
    };
    const exchanges: CpmmHistoryExchange[] = [];
    const ownSlots: OwnedSlot[] = [];
    let bootstrap: CpmmBootstrapAnalysis | null = null;
    let evidence: CpmmWitnessedHistoryEvidence | null = null;
    let anchorConsumed = false;
    let consumedAnchor: CpmmAnchorClaim | null = null;

    // Guarded clock: safe integers that never regress.
    let lastMs: number | null = null;
    const readClock = (): number | null => {
      let v: unknown;
      try {
        v = session.now();
      } catch {
        v = undefined;
      }
      if (typeof v !== "number" || !Number.isSafeInteger(v) || (lastMs !== null && v < lastMs)) {
        fail("CLOCK_FAILURE");
        return null;
      }
      lastMs = v;
      return v;
    };
    // Guarded session-state read: `isOpen()` is true only for an OPEN session with no stop reason;
    // a throwing accessor counts as not open.
    const sessionOpen = (): boolean => {
      try {
        return session.isOpen() === true;
      } catch {
        return false;
      }
    };

    const signal: AbortSignal | undefined = isRecord(options)
      ? (options.signal as AbortSignal | undefined)
      : undefined;
    // Re-read on every use: the caller may abort at any point.
    const callerAborted = (): boolean => signal?.aborted === true;
    const startedAtMs = readClock();
    const ledgerStart = session.getLedgerLength();
    // Read once: the value checked is the value used and recorded.
    const suppliedDeadlineMs = options?.deadlineMs;
    const deadlineMs =
      startedAtMs === null
        ? null
        : suppliedDeadlineMs === undefined
          ? startedAtMs + limitMs
          : suppliedDeadlineMs;
    if (
      startedAtMs !== null &&
      (typeof deadlineMs !== "number" ||
        !Number.isSafeInteger(deadlineMs) ||
        deadlineMs <= startedAtMs ||
        deadlineMs > startedAtMs + limitMs ||
        (signal !== undefined && !(signal instanceof AbortSignal)))
    ) {
      fail("OPTIONS_INVALID");
    }
    // Established only when the start clock read and the options were valid.
    const effectiveDeadlineMs = failures.length === 0 ? (deadlineMs as number) : null;

    // Interruption is tracked by cause: operator cancellation and deadline expiry are failures;
    // the intentional cleanup abort below is not, so ordinary cleanup preserves success.
    const own = new AbortController();
    let operatorCancelled = false;
    let deadlineExpired = false;
    let stopQueueWait: (() => void) | null = null;
    let cleanupBound: (() => void) | null = null;
    const interrupt = () => {
      own.abort();
      stopQueueWait?.();
    };
    const onCancel = () => {
      operatorCancelled = true;
      interrupt();
      // An in-flight owned request gets at most the cleanup grace to settle.
      cleanupBound?.();
    };
    const timerHandles: unknown[] = [];
    let unsettledResolve: (() => void) | null = null;
    const unsettled = new Promise<"UNSETTLED">((resolve) => {
      unsettledResolve = () => resolve("UNSETTLED");
    });
    let cleanupBoundArmed = false;
    let ran = false;
    cleanupBound = () => {
      if (cleanupBoundArmed) return;
      cleanupBoundArmed = true;
      timerHandles.push(
        timers.setTimeout(() => unsettledResolve?.(), CPMM_HISTORY_LIMITS.cleanupGraceMs),
      );
    };

    const request = async (
      kind: CpmmHistoryRequestKind,
      build: (id: number) => string,
    ): Promise<{ exchange: CpmmHistoryExchange } | { failure: string }> => {
      if (operatorCancelled || callerAborted()) return { failure: "OPERATOR_CANCELLED" };
      if (deadlineExpired) return { failure: "DEADLINE_EXPIRED" };
      if (this.#dispatchedCount >= CPMM_HISTORY_LIMITS.instanceMaxRequests) {
        return { failure: "INSTANCE_CEILING_REACHED" };
      }
      const now = readClock();
      if (now === null) return { failure: "CLOCK_FAILURE" };
      if (now >= deadlineMs!) {
        deadlineExpired = true;
        return { failure: "DEADLINE_EXPIRED" };
      }
      const id = session.nextJsonRpcId();
      const maxResponseBytes =
        kind === "PAGE" || kind === "BOOTSTRAP_PAGE"
          ? CPMM_HISTORY_LIMITS.pageMaxResponseBytes
          : CPMM_HISTORY_LIMITS.cutoffMaxResponseBytes;
      const remaining = Math.max(1, deadlineMs! - now);
      const timeoutMs = Math.min(CPMM_HISTORY_LIMITS.requestTimeoutMs, remaining);
      const slot: OwnedSlot = {
        kind,
        url: this.#rpcUrl,
        requestBody: build(id),
        jsonRpcId: id,
        maxResponseBytes,
        createdAtMs: now,
        timeoutMs,
        stickyRefusal: null,
        declined: null,
        dispatched: null,
        dispatchDuplicated: false,
        record: null,
        issue: null,
        closed: false,
      };
      this.#slots.push(slot);
      ownSlots.push(slot);
      // Sticky: once set, the session declines this queued request whenever it reaches it.
      const ownedRefusal = (): string | null => {
        if (slot.stickyRefusal) return slot.stickyRefusal;
        if (operatorCancelled || callerAborted()) return OWNED_REFUSAL.cancelled;
        if (deadlineExpired) return OWNED_REFUSAL.deadline;
        return null;
      };
      const queue = new Promise<{ refused: string }>((resolve) => {
        stopQueueWait = () => {
          if (slot.dispatched) return; // In flight: the abort settles it (bounded below).
          slot.stickyRefusal = operatorCancelled ? OWNED_REFUSAL.cancelled : OWNED_REFUSAL.deadline;
          resolve({ refused: slot.stickyRefusal });
        };
      });
      const dispatch: PaperRequestDispatch = {
        lane: CPMM_HISTORY_LANE,
        owner: CPMM_HISTORY_OWNER,
        purpose: CPMM_HISTORY_PURPOSES[kind],
        requestedIdentity: this.#binding.poolAddress,
        url: this.#rpcUrl,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: slot.requestBody,
        jsonRpcId: id,
        timeoutMs,
        maxResponseBytes,
        refusal: ownedRefusal,
        waitSignals: [own.signal],
        linkSignals: () => [own.signal],
        onDispatched: (entry) => {
          const copy = Object.freeze({ ...entry });
          if (slot.dispatched !== null || this.#slots.some((s) => s.dispatched?.seq === copy.seq)) {
            slot.dispatchDuplicated = true;
            if (slot.dispatched !== null) return;
          }
          slot.dispatched = copy;
          this.#dispatchedCount++;
        },
      };
      // A settlement with no dispatch record, observed before the decision, is a decline; once
      // the operation has decided, nothing here changes its metadata.
      const observeDecline = (code: () => string): void => {
        if (slot.closed || slot.dispatched !== null || slot.declined !== null) return;
        try {
          slot.declined = code();
        } catch {
          slot.declined = "DISPATCH_EXCEPTION";
        }
      };
      let pending: Promise<PaperRequestExchange>;
      try {
        pending = session.dispatch(dispatch);
      } catch (err) {
        observeDecline(() => "DISPATCH_EXCEPTION");
        throw err;
      }
      const complete = pending.then(
        (exchange) => {
          observeDecline(() =>
            isRecord(exchange) && exchange.dispatched === false
              ? typeof exchange.error === "string"
                ? exchange.error
                : "UNKNOWN"
              : "DISPATCH_NOT_RECORDED",
          );
          return { exchange };
        },
        () => {
          observeDecline(() => "DISPATCH_EXCEPTION");
          return { refused: "DISPATCH_EXCEPTION" };
        },
      );
      let settled: { exchange: PaperRequestExchange } | { refused: string } | "UNSETTLED";
      try {
        settled = await Promise.race([queue, complete, unsettled]);
      } finally {
        stopQueueWait = null;
      }
      if (settled === "UNSETTLED") return { failure: "CLEANUP_UNSETTLED" };
      if ("refused" in settled) {
        return {
          failure:
            settled.refused === OWNED_REFUSAL.cancelled
              ? "OPERATOR_CANCELLED"
              : settled.refused === OWNED_REFUSAL.deadline
                ? "DEADLINE_EXPIRED"
                : settled.refused,
        };
      }
      const x = settled.exchange;
      // Anything settling at or after the absolute deadline, or after a cancellation, counts as
      // that interruption, whatever the transport reported.
      const settledAt = readClock();
      if (operatorCancelled || callerAborted()) return { failure: "OPERATOR_CANCELLED" };
      if (settledAt === null) return { failure: "CLOCK_FAILURE" };
      if (deadlineExpired || settledAt >= deadlineMs!) {
        deadlineExpired = true;
        return { failure: "DEADLINE_EXPIRED" };
      }
      if (!x.dispatched) {
        const code = x.error ?? "UNKNOWN";
        if (code === OWNED_REFUSAL.cancelled || code === "CALLER_CANCELLED") {
          return { failure: operatorCancelled ? "OPERATOR_CANCELLED" : "DEADLINE_EXPIRED" };
        }
        if (code === OWNED_REFUSAL.deadline) return { failure: "DEADLINE_EXPIRED" };
        if (code === "REQUEST_SESSION_STOPPED") return { failure: "SESSION_STOPPED" };
        return { failure: `SESSION_REFUSED:${code}` };
      }
      if (x.error === "REQUEST_ABORTED") {
        if (operatorCancelled) return { failure: "OPERATOR_CANCELLED" };
        if (deadlineExpired) return { failure: "DEADLINE_EXPIRED" };
        if (session.getStopReason() !== null) return { failure: "SESSION_STOPPED" };
      }
      if (slot.dispatchDuplicated) return { failure: "DISPATCH_RECORD_DUPLICATED" };
      if (slot.issue) return { failure: slot.issue };
      if (slot.record === null) return { failure: "EVIDENCE_MISSING" };
      return { exchange: slot.record };
    };

    try {
      if (failures.length > 0) {
        // OPTIONS_INVALID or CLOCK_FAILURE at start: nothing is sent.
      } else if (!this.#bindingValid) {
        fail("POOL_BINDING_REFUSED");
      } else if (callerAborted()) {
        operatorCancelled = true;
        fail("OPERATOR_CANCELLED");
      } else {
        ran = true;
        signal?.addEventListener("abort", onCancel, { once: true });
        timerHandles.push(
          timers.setTimeout(
            () => {
              deadlineExpired = true;
              interrupt();
            },
            Math.max(0, deadlineMs! - startedAtMs!),
          ),
        );
        // Nothing owned outlives the deadline by more than the cleanup grace.
        timerHandles.push(
          timers.setTimeout(
            () => unsettledResolve?.(),
            Math.max(0, deadlineMs! - startedAtMs!) + CPMM_HISTORY_LIMITS.cleanupGraceMs,
          ),
        );
        await body({
          exchanges,
          request,
          fail,
          setBootstrap: (b) => (bootstrap = b),
          setEvidence: (e) => (evidence = e),
          setAnchor: (a) => {
            anchorConsumed = true;
            consumedAnchor = a;
          },
        });
      }
    } catch {
      fail("COLLECTOR_EXCEPTION");
    } finally {
      // Cleanup affects owned work only: own timers, own listener, own controller. The session is
      // never stopped and other owners' requests are never touched.
      for (const h of timerHandles) {
        try {
          timers.clearTimeout(h);
        } catch {
          fail("CLEANUP_FAILED");
        }
      }
      try {
        signal?.removeEventListener("abort", onCancel);
      } catch {
        fail("CLEANUP_FAILED");
      }
      own.abort(); // Intentional: releases any owned wait; never counted as a cancellation.
      for (const s of ownSlots) s.closed = true;
    }

    // Final decision boundary, synchronous from here on.
    // 1. Ledger and evidence reads: each owned seq exactly once in dispatch records, claimed
    //    exchanges and the final session ledger. Unrelated entries are permitted. Every claimed
    //    exchange is retained for audit; every dispatch without one is listed explicitly. The
    //    ledger is read once into a frozen projection; the cross-check and the result both use
    //    that snapshot, and its end bound is derived from it, never from a second session read.
    const ledger = Object.freeze(session.getLedgerSince(ledgerStart).map(ledgerProjection));
    const retained: CpmmHistoryExchange[] = [];
    const unclaimed: CpmmUnclaimedDispatch[] = [];
    const requests: CpmmHistoryRequestRecord[] = [];
    const requestRecord = (
      s: OwnedSlot,
      disposition: CpmmHistoryRequestDisposition,
      detail: string | null,
    ): CpmmHistoryRequestRecord => ({
      kind: s.kind,
      jsonRpcId: s.jsonRpcId,
      createdAtMs: s.createdAtMs,
      timeoutMs: s.timeoutMs,
      maxResponseBytes: s.maxResponseBytes,
      dispatchedSeq: s.dispatched?.seq ?? null,
      disposition,
      detail,
      stickyRefusal: s.stickyRefusal,
    });
    for (const s of ownSlots) {
      if (s.dispatchDuplicated) fail("DISPATCH_RECORD_DUPLICATED");
      if (s.dispatched === null) {
        requests.push(
          s.declined === null
            ? requestRecord(s, "PENDING", null)
            : requestRecord(s, "DECLINED", s.declined),
        );
        continue;
      }
      const matches = ledger.filter((e) => e.seq === s.dispatched!.seq);
      if (s.record !== null) {
        retained.push(s.record);
        requests.push(requestRecord(s, "CLAIMED", null));
      } else {
        const reason =
          s.issue ??
          (matches.length > 0 && matches.every((e) => e.completedAtMs !== null)
            ? "EVIDENCE_NOT_CLAIMED"
            : "NOT_SETTLED");
        unclaimed.push({
          kind: s.kind,
          seq: s.dispatched.seq,
          jsonRpcId: s.jsonRpcId,
          dispatchedAtMs: s.dispatched.dispatchedAtMs,
          reason,
        });
        requests.push(requestRecord(s, "UNCLAIMED", reason));
      }
      if (matches.length === 0) fail("LEDGER_ENTRY_MISSING");
      else if (matches.length > 1) fail("LEDGER_ENTRY_DUPLICATED");
      else if (s.record === null) {
        if (!failures.includes("CLEANUP_UNSETTLED")) fail("EVIDENCE_MISSING");
      } else if (LEDGER_FIELDS.some((k) => matches[0]![k] !== s.record!.entry[k])) {
        fail("LEDGER_EVIDENCE_MISMATCH");
      }
    }
    // 2. One guarded clock read.
    const decidedAtMs = readClock();
    // 3. The actual cancellation state, not a cached flag alone.
    if (operatorCancelled || callerAborted()) fail("OPERATOR_CANCELLED");
    // 4. The deadline, against the same read: success is allowed only strictly before it, so the
    //    cleanup grace bounds cleanup and never extends the period in which success is allowed.
    if (ran && (deadlineExpired || (decidedAtMs !== null && decidedAtMs >= deadlineMs!))) {
      fail("DEADLINE_EXPIRED");
    }
    // 5. The actual session state, sampled after the clock read (which may itself run another
    //    owner's code): a stopped or otherwise non-open session prevents success. The collector
    //    only reads the state; it never stops the shared session.
    //    The one sampled value is also returned; no second state read is made.
    const sessionOpenAtDecision = ran ? sessionOpen() : null;
    if (sessionOpenAtDecision === false) fail("SESSION_STOPPED");
    // 6. The immutable result, with no further await or callback-capable operation.
    const finalEvidence = evidence as CpmmWitnessedHistoryEvidence | null;
    const finalBootstrap = bootstrap as CpmmBootstrapAnalysis | null;
    const finalAnchor = consumedAnchor as CpmmAnchorClaim | null;
    const anchorValid = finalAnchor !== null && anchorClaimValid(finalAnchor);
    const outcome =
      failures[0] ??
      (operation === "BOOTSTRAP"
        ? (finalBootstrap?.outcome ?? "NOT_COMPLETED")
        : (finalEvidence?.outcome ?? "NOT_COMPLETED"));
    const result: CpmmHistoryOperationResult = deepFreeze({
      operation,
      outcome,
      failures: [...failures],
      exchanges: retained,
      unclaimedDispatches: unclaimed,
      bootstrap: finalBootstrap,
      evidence: finalEvidence,
      usable: failures.length === 0 && finalEvidence?.usable === true,
      startedAtMs,
      decidedAtMs,
      inputs: {
        binding: this.#bindingValid ? this.#binding : null,
        acquisitionContextSlot:
          operation === "ENUMERATION" && isSafeNonNegative(this.#acquisitionContextSlot)
            ? this.#acquisitionContextSlot
            : null,
        anchor: anchorValid ? finalAnchor : null,
        anchorStatus:
          operation === "BOOTSTRAP"
            ? "NOT_APPLICABLE"
            : !anchorConsumed
              ? "NOT_CONSUMED"
              : anchorValid
                ? "VALID"
                : "INVALID",
        deadlineMs: effectiveDeadlineMs,
        deadlineSupplied: suppliedDeadlineMs !== undefined,
        signalSupplied: signal !== undefined,
      },
      requests,
      ledger: { startLength: ledgerStart, endLength: ledgerStart + ledger.length, entries: ledger },
      sessionOpenAtDecision,
      nonCertifications: CPMM_HISTORY_NON_CERTIFICATIONS,
    });
    this.#inProgress = false;
    return result;
  }
}

interface OperationContext {
  readonly exchanges: CpmmHistoryExchange[];
  readonly request: (
    kind: CpmmHistoryRequestKind,
    build: (id: number) => string,
  ) => Promise<{ exchange: CpmmHistoryExchange } | { failure: string }>;
  readonly fail: (code: string) => void;
  readonly setBootstrap: (b: CpmmBootstrapAnalysis) => void;
  readonly setEvidence: (e: CpmmWitnessedHistoryEvidence) => void;
  /** The enumeration's single copy of the supplied anchor claim, recorded as consumed. */
  readonly setAnchor: (a: CpmmAnchorClaim | null) => void;
}
