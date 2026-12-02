/**
 * Bounded CPMM pool connection owner (assessment §8.38.17 item 15). Isolated and unwired.
 *
 * - Owns one injected, dormant, detachable transport for one exact-pool subscription and one run.
 *   It never sees a URL or credential, makes no HTTP request, and never opens, stops or dispatches
 *   through the shared session; it reads the session's clock, deadline and stop state only.
 * - Every incoming message goes through the collector; every accepted envelope reaches
 *   `ledger.account()` with the run's gate, or is counted as explicitly unprocessed.
 * - Deadlines are computed once at start. Timers only wake the owner: every callback and every
 *   return from external code re-checks the clock, session, cancellation and ownership, and an
 *   overdue deadline is applied before anything is admitted, ingested or credited, so a delayed
 *   timer never extends one. The clock is monotonic as observed: an invalid or regressed reading
 *   is latched as blocking uncertainty and never moves a reported instant backwards.
 * - Settlement waits while any external transport call (factory, registration, start, send,
 *   ping, pong, close, terminate, readyState, dispose, listener disposers) is still running, and
 *   the settlement instant is read after the final disposal bookkeeping.
 * - Attempts and resolution slots are reserved before external calls, so re-entrant callbacks
 *   cannot exceed any limit. The first terminal cause is kept apart from later uncertainty.
 * - Nothing here establishes notification completeness, a quiet window, a replayable capture or
 *   qualification.
 */
import type {
  CpmmAccountResult,
  CpmmAccountingDisposition,
  CpmmNotificationEnvelope,
  CpmmResolutionAccountingLedger,
} from "./CpmmResolutionAccountingLedger.js";
import type {
  CpmmCollectionEpochReport,
  CpmmEpochCloseReason,
  CpmmFrameResult,
  CpmmPoolNotificationCollector,
} from "./CpmmPoolNotificationCollector.js";
import { CPMM_WINDOW_SCOPED_FAILURES, type CpmmWindowSemantics } from "./CpmmWindowPlacement.js";
import type { PaperRequestSession, PaperRequestSessionTimers } from "./PaperRequestSession.js";
import type {
  CpmmAdapterBinding,
  CpmmLifecycleGate,
} from "./RaydiumCpmmTransactionSourceAdapter.js";

// ---------------------------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------------------------

/** Dormant until start(); credential-free; every listener is detachable. */
export interface CpmmOwnerTransport {
  /** 0 CONNECTING, 1 OPEN, 2 CLOSING, 3 CLOSED. Read only after terminate() during cleanup. */
  readonly readyState: number;
  /** One time: begins connecting. */
  start(): void;
  /** One text frame. `done(false)` reports local completion, anything else a local failure. */
  send(data: string, done: (failed: boolean) => void): void;
  ping(payload: Uint8Array, done: (failed: boolean) => void): void;
  pong(payload: Uint8Array, done: (failed: boolean) => void): void;
  close(code: 1000): void;
  terminate(): void;
  /** Releases a transport that was never started. */
  dispose(): void;
  on(event: "open", listener: () => void): () => void;
  on(event: "message", listener: (data: unknown) => void): () => void;
  on(event: "error", listener: () => void): () => void;
  on(event: "close", listener: (code: unknown) => void): () => void;
  on(event: "ping", listener: (payload: unknown) => void): () => void;
  on(event: "pong", listener: (payload: unknown) => void): () => void;
}

/** Synchronous; no URL argument; returns a dormant transport that has done no I/O. */
export type CpmmOwnerTransportFactory = () => CpmmOwnerTransport;

/** Injected positive safe integers; no defaults and no live values. */
export interface CpmmConnectionOwnerLimits {
  /** start + observationMs is the nominal observation end. */
  readonly observationMs: number;
  /** From start, before the transport exists; < observationMs. */
  readonly ackTimeoutMs: number;
  /** The bounded tail after the nominal end; the hard intake end follows it. */
  readonly unsubscribeAckTimeoutMs: number;
  readonly pingIntervalMs: number;
  /** < pingIntervalMs. */
  readonly pongTimeoutMs: number;
  /** >= ceil(observationMs / pingIntervalMs). */
  readonly maxPings: number;
  /** Explicit pong replies to incoming pings. */
  readonly maxPongReplies: number;
  /** Incoming pings plus pongs (solicited, unsolicited and unmatched). */
  readonly maxControlFrames: number;
  /** 8..125: checked before any control payload is copied or compared. */
  readonly maxControlPayloadBytes: number;
  readonly maxOutstandingResolutions: number;
  readonly maxRetainedUnprocessed: number;
  readonly drainMs: number;
  readonly cleanupTimeoutMs: number;
}

export interface CpmmOwnerPendingQueueOptions {
  readonly maxQueuedResolutions: number;
  readonly maxQueueWaitMs: number;
  readonly maxRetainedTransitions: number;
}

export interface CpmmConnectionOwnerOptions {
  readonly windowSemantics?: CpmmWindowSemantics;
  /** Already opened by its owner; never opened, stopped or dispatched through here. */
  readonly session: PaperRequestSession;
  /** Exclusive to this owner for the run. */
  readonly collector: CpmmPoolNotificationCollector;
  /** Exclusive to this owner for the run. */
  readonly ledger: CpmmResolutionAccountingLedger;
  /** The caller's adapter.getBinding(). */
  readonly binding: CpmmAdapterBinding;
  readonly transportFactory: CpmmOwnerTransportFactory;
  readonly timers: PaperRequestSessionTimers;
  readonly signal?: AbortSignal | undefined;
  /** The same number for the collector and the ledger. */
  readonly epoch: number;
  readonly subscribeRequestId: number;
  readonly unsubscribeRequestId: number;
  readonly limits: CpmmConnectionOwnerLimits;
  /** Opt-in pre-handoff FIFO queue for burst handling; omitted keeps legacy direct overflow. */
  readonly pendingQueue?: CpmmOwnerPendingQueueOptions | undefined;
}

export type CpmmOwnerPhase =
  | "BEFORE_TRANSPORT"
  | "CONNECTING"
  | "AWAITING_ACK"
  | "OBSERVING"
  | "UNSUBSCRIBING"
  | "DRAINING"
  | "CLEANUP";

export type CpmmOwnerTerminalCause =
  | "OBSERVATION_COMPLETED"
  | "START_REFUSED"
  | "CANCELLED"
  | "SESSION_STOPPED"
  | "TRANSPORT_FACTORY_FAILED"
  | "TRANSPORT_ERROR"
  | "TRANSPORT_CLOSED"
  | "SUBSCRIBE_SEND_FAILED"
  | "ACK_TIMEOUT"
  | "SUBSCRIBE_REJECTED"
  | "COLLECTION_DIRTY"
  | "ACQUISITION_LIMIT"
  | "PROCESSING_OVERFLOW"
  | "CONTROL_FRAME_LIMIT"
  | "KEEPALIVE_TIMEOUT"
  | "KEEPALIVE_SEND_FAILED"
  | "EPOCH_OWNERSHIP_LOST"
  | "OWNER_INTERNAL_ERROR";

/** Recorded after (or alongside) the first cause; never replaces it. */
export type CpmmOwnerUncertainty =
  | "COLLECTOR_CLOSE_REFUSED"
  | "UNSUBSCRIBE_NOT_ACKNOWLEDGED"
  | "DEADLINE_OVERRUN"
  | "FRAMES_AFTER_INTAKE"
  | "LOCAL_SEND_FAILED"
  | "LOCAL_COMPLETION_UNRESOLVED"
  | "UNPROCESSED_ENVELOPES"
  | "ACCOUNT_CALL_FAILED"
  | "DRAIN_EXPIRED"
  | "CLEANUP_FAILED"
  | "DISPOSE_FAILED"
  | "EPOCH_OWNERSHIP_LOST"
  | "LEDGER_COUNTER_INCONSISTENT"
  | "CANCELLED_AFTER_TERMINAL"
  | "SESSION_STOPPED_AFTER_TERMINAL"
  | "CLOCK_INVALID"
  | "CLOCK_REGRESSED"
  | "QUEUE_WAIT_TIMEOUT"
  | "QUEUE_TRANSITION_TRUNCATED";

export type CpmmLocalOutcome = "NOT_ATTEMPTED" | "THREW" | "COMPLETED" | "FAILED" | "UNRESOLVED";

export interface CpmmOwnerAttempt {
  /** The collector built the bytes. */
  readonly prepared: boolean;
  readonly reservedAtMs: number | null;
  readonly local: CpmmLocalOutcome;
  readonly localAtMs: number | null;
  /** From the collector only; never implied by a local completion. */
  readonly observed: "NOT_OBSERVED" | "ACKNOWLEDGED" | "REJECTED" | "MALFORMED";
}

export interface CpmmControlAttempts {
  readonly reserved: number;
  readonly threw: number;
  readonly completed: number;
  readonly failed: number;
  readonly unresolved: number;
}

export type CpmmUnprocessedReason =
  | "CAPACITY"
  | "INTAKE_STOPPED"
  | "OWNERSHIP_LOST"
  | "QUEUE_TIMEOUT"
  | "QUEUE_ABORTED"
  | "QUEUE_DRAIN_EXPIRED";

export interface CpmmUnprocessedEnvelope {
  readonly frameSequence: number;
  readonly signature: string;
  readonly slot: number;
  readonly receivedAtMs: number;
  readonly reason: CpmmUnprocessedReason;
}

export type CpmmOwnerQueueTransitionKind =
  | "ENQUEUED"
  | "DIRECT_ACCOUNT_START"
  | "DEQUEUED_ACCOUNT_START"
  | "ACCOUNT_SETTLED"
  | "ACCOUNT_THREW"
  | "ACCOUNT_REJECTED"
  | "ABANDONED";

export interface CpmmOwnerQueueTransition {
  readonly seq: number;
  readonly kind: CpmmOwnerQueueTransitionKind;
  readonly atMs: number;
  readonly frameSequence: number;
  readonly notificationSequence: number;
  readonly signature: string;
  readonly slot: number;
  readonly receivedAtMs: number;
  readonly queuedAtMs: number | null;
  readonly expiresAtMs: number | null;
  readonly waitMs: number | null;
  readonly queueDepth: number | null;
  readonly disposition: CpmmAccountingDisposition | null;
  readonly outcome: CpmmAccountResult["status"] | null;
  readonly reason: CpmmUnprocessedReason | null;
  readonly queued: boolean;
}

export interface CpmmOwnerQueueReport {
  readonly enabled: true;
  readonly limits: CpmmOwnerPendingQueueOptions;
  readonly enqueued: number;
  readonly directStarts: number;
  readonly dequeued: number;
  readonly maxDepthObserved: number;
  readonly maxWaitMsObserved: number;
  readonly pendingAtSettlement: number;
  readonly unprocessed: {
    readonly queueTimeout: number;
    readonly queueAborted: number;
    readonly queueDrainExpired: number;
  };
  readonly transitionsObserved: number;
  readonly transitionsRetainedCount: number;
  readonly transitionsDropped: number;
  readonly transitionsComplete: boolean;
  readonly frontierComplete: boolean;
  readonly transitions: readonly CpmmOwnerQueueTransition[];
}

export interface CpmmOwnerReadinessSnapshot {
  readonly phase: CpmmOwnerPhase;
  readonly settled: boolean;
  readonly intakeStopped: boolean;
  readonly terminalCause: CpmmOwnerTerminalCause | null;
  readonly terminalCode: string | null;
  readonly queueEnabled: boolean;
  readonly envelopesAccepted: number;
  readonly activeOutstanding: number;
  readonly queued: number;
  readonly maxQueuedResolutions: number;
  readonly maxQueueDepthObserved: number;
  readonly enqueued: number;
  readonly directStarts: number;
  readonly dequeued: number;
  readonly oldestQueuedReceivedAtMs: number | null;
  readonly oldestQueuedAtMs: number | null;
  readonly oldestQueuedExpiresAtMs: number | null;
  readonly accountAttempts: number;
  readonly accountThrew: number;
  readonly accountRejected: number;
  readonly settledCounts: Readonly<CpmmConnectionRunReport["handoff"]["settled"]>;
  readonly unprocessedTotal: number;
  readonly transitionsObserved: number;
  readonly transitionsRetainedCount: number;
  readonly transitionsDropped: number;
  readonly transitionsTruncated: boolean;
  readonly transitionPrefix: readonly CpmmOwnerQueueTransition[];
}

/** Summed over this run's own RECORDED (terminal) results; duplicates add nothing. */
export interface CpmmOwnedEventCounts {
  readonly recordsOwned: number;
  readonly byDisposition: Readonly<Record<CpmmAccountingDisposition, number>>;
  readonly total: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly unattempted: number;
  readonly indeterminate: number;
}

export interface CpmmOwnerDeadlines {
  readonly startedAtMs: number;
  readonly ackDeadlineMs: number;
  readonly nominalEndMs: number;
  readonly intakeEndMs: number;
  readonly drainDeadlineMs: number;
  readonly runCeilingMs: number;
  readonly sessionDeadlineMs: number;
}

export type CpmmOwnerCleanupStatus =
  | "NOT_NEEDED"
  | "DISPOSED_UNSTARTED"
  | "DISPOSE_FAILED"
  | "SETTLED"
  | "SETTLED_AFTER_TERMINATE"
  | "FAILED_STILL_OPEN";

export interface CpmmConnectionRunReport {
  readonly binding: CpmmAdapterBinding;
  readonly epoch: number;
  /** Null only for a refusal before the deadlines were computed. */
  readonly deadlines: CpmmOwnerDeadlines | null;
  readonly settledAtMs: number;
  readonly terminal: {
    readonly cause: CpmmOwnerTerminalCause;
    /** Fixed codes only. */
    readonly code: string | null;
    readonly phase: CpmmOwnerPhase;
    readonly atMs: number;
  };
  /** First-seen order, no repeats. */
  readonly uncertainties: readonly CpmmOwnerUncertainty[];
  readonly intake: {
    readonly stoppedAtMs: number | null;
    readonly trigger: "UNSUBSCRIBE_RESPONSE" | "INTAKE_DEADLINE" | "TERMINAL" | null;
    readonly framesAfterIntake: number;
    readonly controlFramesAfterIntake: number;
  };
  readonly transport: {
    readonly constructed: boolean;
    readonly started: boolean;
    readonly openedAtMs: number | null;
    readonly eventsBeforeStart: number;
    readonly disposeFailures: number;
  };
  readonly outgoing: {
    readonly subscribe: CpmmOwnerAttempt;
    readonly unsubscribe: CpmmOwnerAttempt;
    /** <= 2. */
    readonly applicationFramesReserved: number;
    readonly pings: CpmmControlAttempts;
    readonly pongReplies: CpmmControlAttempts;
    readonly pongsMatched: number;
    readonly pongsUnmatched: number;
    /** Second and later local-completion callbacks for one attempt (ignored). */
    readonly duplicateCompletions: number;
  };
  readonly incoming: {
    readonly messageEvents: number;
    readonly passedToCollector: number;
    readonly messagesBeforeStart: number;
    readonly pingsReceived: number;
    readonly pongsReceived: number;
    readonly controlFrames: number;
  };
  readonly handoff: {
    readonly envelopesAccepted: number;
    readonly unprocessed: {
      readonly capacity: number;
      readonly intakeStopped: number;
      readonly ownershipLost: number;
      readonly retained: readonly CpmmUnprocessedEnvelope[];
      readonly dropped: number;
    };
    readonly accountAttempts: number;
    readonly accountThrew: number;
    readonly accountRejected: number;
    readonly settled: {
      readonly recorded: number;
      readonly duplicate: number;
      readonly invalid: number;
      readonly capacityRefused: number;
    };
    readonly outstandingAtSettlement: number;
    readonly queue?: CpmmOwnerQueueReport;
  };
  readonly events: CpmmOwnedEventCounts;
  readonly ownership: {
    readonly collectorIntact: boolean;
    readonly ledgerEpochIntact: boolean;
    /** Never negative. */
    readonly ledgerExternalOccurrences: number;
    readonly ledgerCountersConsistent: boolean;
  };
  readonly collector: CpmmCollectionEpochReport | null;
  readonly collectorClose: {
    readonly status: "CLOSED" | "REFUSED" | "ALREADY_CLOSED" | "NOT_OPENED";
    readonly reason: CpmmEpochCloseReason | null;
    readonly atMs: number | null;
  };
  readonly drain: {
    readonly status: "NOT_NEEDED" | "COMPLETED" | "EXPIRED" | "ABORTED";
    readonly outstandingAtDeadline: number;
  };
  readonly cleanup: {
    readonly status: CpmmOwnerCleanupStatus;
    readonly startedAtMs: number | null;
    readonly deadlineMs: number | null;
    readonly endedAtMs: number | null;
    readonly closeThrew: boolean;
    readonly terminateAttempted: boolean;
    readonly terminateThrew: boolean;
    readonly closeCode: number | null;
    readonly closeObservedAtMs: number | null;
  };
  readonly cancellation: {
    readonly requestedAtMs: number | null;
    readonly phase: CpmmOwnerPhase | null;
  };
  readonly sessionStopObserved: boolean;
  readonly connectionRunClean: boolean;
  readonly notificationCompletenessEstablished: false;
  readonly quietWindowEstablished: false;
  readonly qualificationEligible: false;
  readonly replayableCaptureEstablished: false;
  readonly ledgerAccountingAssessed: false;
}

/** Callbacks actually invoked after settlement. */
export interface CpmmOwnerLateEvents {
  readonly open: number;
  readonly message: number;
  readonly error: number;
  readonly close: number;
  readonly ping: number;
  readonly pong: number;
  readonly localCompletion: number;
  readonly accountSettlement: number;
  readonly timer: number;
  readonly abort: number;
  readonly sessionStop: number;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const WS_CONTROL_PAYLOAD_LIMIT = 125;
const PING_PAYLOAD_BYTES = 8;
const MAX_APPLICATION_FRAMES = 2;
const ADVANCE_ROUNDS = 64;
const ACCOUNTING_DISPOSITIONS: readonly CpmmAccountingDisposition[] = [
  "PENDING",
  "INGESTED",
  "INGESTION_INCOMPLETE",
  "POLICY_PENDING",
  "UNRESOLVED",
];

const isSafeNonNegative = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isSafePositive = (v: unknown): v is number => isSafeNonNegative(v) && v >= 1;

function safeAdd(a: number, b: number): number | null {
  const s = a + b;
  return Number.isSafeInteger(s) ? s : null;
}

/** Exact increment that stays at MAX_SAFE_INTEGER instead of losing precision. */
const inc = (v: number, d = 1): number =>
  v > Number.MAX_SAFE_INTEGER - d ? Number.MAX_SAFE_INTEGER : v + d;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/** Own data properties of a plain object, or null (no accessors are invoked). */
function readData(v: unknown): Record<string, unknown> | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return null;
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const k of Reflect.ownKeys(v)) {
    if (typeof k !== "string") return null;
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!d || !("value" in d)) return null;
    out[k] = d.value;
  }
  return out;
}

function sameBinding(a: CpmmAdapterBinding, b: unknown): boolean {
  const r = readData(b);
  return (
    r !== null &&
    Object.keys(r).length === 2 &&
    r.poolAddress === a.poolAddress &&
    r.candidateMint === a.candidateMint
  );
}

// Genuine byte views through intrinsics captured at module load (the collector's approach): a
// shadowed own property is ignored and a proxy is refused before any trap runs.
const NativeUint8Array = Uint8Array;
const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype) as object;
function intrinsicGetter(key: PropertyKey): (this: unknown) => unknown {
  const get = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, key)?.get;
  if (typeof get !== "function") throw new Error(`[CPMM_OWNER_INIT] missing intrinsic`);
  return get;
}
const typedArrayName = intrinsicGetter(Symbol.toStringTag);
const typedArrayBuffer = intrinsicGetter("buffer");
const typedArrayByteOffset = intrinsicGetter("byteOffset");
const typedArrayByteLength = intrinsicGetter("byteLength");
const typedArraySet = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, "set")!.value as (
  this: Uint8Array,
  source: ArrayLike<number>,
) => void;

type ControlPayload =
  | { readonly kind: "OK"; readonly bytes: Uint8Array }
  | { readonly kind: "INVALID" | "OVERSIZE" };

/** The length is checked against `max` before anything is copied or compared. */
function boundedControlPayload(v: unknown, max: number): ControlPayload {
  try {
    if (Reflect.apply(typedArrayName, v, []) !== "Uint8Array") return { kind: "INVALID" };
    const length = Reflect.apply(typedArrayByteLength, v, []);
    const offset = Reflect.apply(typedArrayByteOffset, v, []);
    if (!isSafeNonNegative(length) || !isSafeNonNegative(offset)) return { kind: "INVALID" };
    if (length > max) return { kind: "OVERSIZE" };
    const buffer = Reflect.apply(typedArrayBuffer, v, []) as ArrayBufferLike;
    const copy = new NativeUint8Array(length);
    Reflect.apply(typedArraySet, copy, [new NativeUint8Array(buffer, offset, length)]);
    return { kind: "OK", bytes: copy };
  } catch {
    return { kind: "INVALID" };
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const COLLECTOR_REASON: Readonly<Record<CpmmOwnerTerminalCause, CpmmEpochCloseReason>> = {
  OBSERVATION_COMPLETED: "OWNER_CLOSED",
  START_REFUSED: "CANCELLED",
  CANCELLED: "CANCELLED",
  SESSION_STOPPED: "CANCELLED",
  TRANSPORT_FACTORY_FAILED: "TRANSPORT_ERROR",
  TRANSPORT_ERROR: "TRANSPORT_ERROR",
  TRANSPORT_CLOSED: "TRANSPORT_CLOSED",
  SUBSCRIBE_SEND_FAILED: "TRANSPORT_ERROR",
  ACK_TIMEOUT: "ACK_TIMEOUT",
  SUBSCRIBE_REJECTED: "CANCELLED",
  COLLECTION_DIRTY: "CANCELLED",
  ACQUISITION_LIMIT: "LIMIT_EXCEEDED",
  PROCESSING_OVERFLOW: "LIMIT_EXCEEDED",
  CONTROL_FRAME_LIMIT: "LIMIT_EXCEEDED",
  KEEPALIVE_TIMEOUT: "KEEPALIVE_TIMEOUT",
  KEEPALIVE_SEND_FAILED: "CANCELLED",
  EPOCH_OWNERSHIP_LOST: "CANCELLED",
  OWNER_INTERNAL_ERROR: "CANCELLED",
};

type LateKind = keyof CpmmOwnerLateEvents;
type MutableLate = { -readonly [K in LateKind]: number };
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type AttemptState = Mutable<Omit<CpmmOwnerAttempt, "local">> & {
  local: CpmmLocalOutcome | "PENDING";
};
type ControlState = Mutable<CpmmControlAttempts> & { pending: number };

/** The session keeps only this holder (and the late counters) after settlement. */
interface StopHolder {
  run: { readonly notify: () => void } | null;
  readonly late: MutableLate;
}

function sessionStopListener(holder: StopHolder): (reason: string) => void {
  return () => {
    const r = holder.run;
    if (r) r.notify();
    else holder.late.sessionStop = inc(holder.late.sessionStop);
  };
}

const LIMIT_KEYS = [
  "observationMs",
  "ackTimeoutMs",
  "unsubscribeAckTimeoutMs",
  "pingIntervalMs",
  "pongTimeoutMs",
  "maxPings",
  "maxPongReplies",
  "maxControlFrames",
  "maxControlPayloadBytes",
  "maxOutstandingResolutions",
  "maxRetainedUnprocessed",
  "drainMs",
  "cleanupTimeoutMs",
] as const;

const OPTION_KEYS = [
  "session",
  "collector",
  "ledger",
  "binding",
  "transportFactory",
  "timers",
  "signal",
  "epoch",
  "subscribeRequestId",
  "unsubscribeRequestId",
  "limits",
  "pendingQueue",
] as const;

const QUEUE_OPTION_KEYS = [
  "maxQueuedResolutions",
  "maxQueueWaitMs",
  "maxRetainedTransitions",
] as const;

interface QueuedResolutionEntry {
  readonly envelope: CpmmNotificationEnvelope;
  readonly frameSequence: number;
  readonly notificationSequence: number;
  readonly signature: string;
  readonly slot: number;
  readonly receivedAtMs: number;
  readonly queuedAtMs: number;
  readonly expiresAtMs: number;
}

interface DispatchedResolutionContext {
  readonly frameSequence: number;
  readonly notificationSequence: number;
  readonly signature: string;
  readonly slot: number;
  readonly receivedAtMs: number;
  readonly queuedAtMs: number | null;
  readonly expiresAtMs: number | null;
  readonly dequeuedAtMs: number | null;
  readonly queued: boolean;
}

const hasMethods = (o: unknown, names: readonly string[]): boolean =>
  o !== null &&
  typeof o === "object" &&
  names.every((n) => typeof (o as Record<string, unknown>)[n] === "function");

// ---------------------------------------------------------------------------------------------
// Owner
// ---------------------------------------------------------------------------------------------

export class CpmmPoolConnectionOwner {
  private readonly session: PaperRequestSession;
  private readonly collector: CpmmPoolNotificationCollector;
  private readonly ledger: CpmmResolutionAccountingLedger;
  private readonly binding: CpmmAdapterBinding;
  private readonly factory: CpmmOwnerTransportFactory;
  private readonly timers: PaperRequestSessionTimers;
  private readonly signal: AbortSignal | undefined;
  private readonly epoch: number;
  private readonly subscribeRequestId: number;
  private readonly unsubscribeRequestId: number;
  private readonly limits: CpmmConnectionOwnerLimits;
  private readonly queueConfig: CpmmOwnerPendingQueueOptions | null;
  private readonly windowScoped: boolean;

  // run
  private runPromise: Promise<CpmmConnectionRunReport> | null = null;
  private resolveRun: ((r: CpmmConnectionRunReport) => void) | null = null;
  private finalReport: CpmmConnectionRunReport | null = null;
  private readonly late: MutableLate = {
    open: 0,
    message: 0,
    error: 0,
    close: 0,
    ping: 0,
    pong: 0,
    localCompletion: 0,
    accountSettlement: 0,
    timer: 0,
    abort: 0,
    sessionStop: 0,
  };
  private readonly holder: StopHolder;
  private settled = false;
  /** True from the start of settlement until the report is frozen (then `settled`). */
  private finalizing = false;
  private settledAt = 0;
  private phase: CpmmOwnerPhase = "BEFORE_TRANSPORT";
  private deadlines: CpmmOwnerDeadlines | null = null;
  private terminal: CpmmConnectionRunReport["terminal"] | null = null;
  private readonly uncertainties: CpmmOwnerUncertainty[] = [];
  private advancing = false;
  /** > 0 while external transport code is running; settlement and cleanup start wait for 0. */
  private busy = 0;
  /** Counts external calls, so a step re-reads the clock after any of them returns. */
  private callouts = 0;
  private advanceAgain = false;
  private nestedAdvanceRequests = 0;
  private lastNow = 0;
  private clockInvalid = false;
  private clockRegressed = false;

  // transport
  private transport: CpmmOwnerTransport | null = null;
  private transportConstructed = false;
  private started = false;
  private openedAtMs: number | null = null;
  private eventsBeforeStart = 0;
  private messagesBeforeStart = 0;
  private disposeFailures = 0;
  private intakeDisposers: (() => void)[] = [];
  private lifecycleDisposers: (() => void)[] = [];
  private abortListener: (() => void) | null = null;
  private wakeHandle: unknown = null;
  private wakeArmed = false;

  // ownership
  private collectorOpened = false;
  private expectedCollectorVersion = 0;
  private collectorIntact = true;
  private ledgerOpened = false;
  private ledgerEpochIntact = true;
  private ledgerOccurrences0 = 0;
  private ledgerOpenRefused0 = 0;
  private ledgerExternal = 0;
  private ledgerConsistent = true;
  private ownershipLost = false;
  private collectorClose: Mutable<CpmmConnectionRunReport["collectorClose"]> = {
    status: "NOT_OPENED",
    reason: null,
    atMs: null,
  };
  private subscribeText = "";

  // intake
  private intakeStopped = false;
  private intakeStoppedAt: number | null = null;
  private intakeTrigger: CpmmConnectionRunReport["intake"]["trigger"] = null;
  private framesAfterIntake = 0;
  private controlFramesAfterIntake = 0;
  private acked = false;

  // outgoing
  private readonly subscribe: AttemptState = {
    prepared: false,
    reservedAtMs: null,
    local: "NOT_ATTEMPTED",
    localAtMs: null,
    observed: "NOT_OBSERVED",
  };
  private readonly unsubscribe: AttemptState = {
    prepared: false,
    reservedAtMs: null,
    local: "NOT_ATTEMPTED",
    localAtMs: null,
    observed: "NOT_OBSERVED",
  };
  private appReserved = 0;
  private readonly pings: ControlState = {
    reserved: 0,
    threw: 0,
    completed: 0,
    failed: 0,
    unresolved: 0,
    pending: 0,
  };
  private readonly pongReplies: ControlState = {
    reserved: 0,
    threw: 0,
    completed: 0,
    failed: 0,
    unresolved: 0,
    pending: 0,
  };
  private pongsMatched = 0;
  private pongsUnmatched = 0;
  private duplicateCompletions = 0;
  private outstandingPing: Uint8Array | null = null;
  private pongDeadline: number | null = null;
  private nextPingAt: number | null = null;
  private pingSeq = 0;

  // incoming
  private messageEvents = 0;
  private passed = 0;
  private pingsReceived = 0;
  private pongsReceived = 0;
  private controlFrames = 0;

  // handoff
  private readonly runAbort = new AbortController();
  private readonly gate: CpmmLifecycleGate;
  private envelopes = 0;
  private unprocCapacity = 0;
  private unprocIntake = 0;
  private unprocOwnership = 0;
  private unprocQueueTimeout = 0;
  private unprocQueueAborted = 0;
  private unprocQueueDrainExpired = 0;
  private pendingQueue: QueuedResolutionEntry[] = [];
  private queueEnqueued = 0;
  private directStarts = 0;
  private queueDequeued = 0;
  private maxQueueDepthObserved = 0;
  private maxQueueWaitMsObserved = 0;
  private queueTransitionSeq = 0;
  private queueTransitions: CpmmOwnerQueueTransition[] = [];
  private queueTransitionsDropped = 0;
  private pumpingQueue = false;
  private retained: CpmmUnprocessedEnvelope[] = [];
  private dropped = 0;
  private attempts = 0;
  private accountCallsInProgress = 0;
  private threw = 0;
  private rejected = 0;
  private readonly settledCounts = { recorded: 0, duplicate: 0, invalid: 0, capacityRefused: 0 };
  private outstanding = 0;
  private readonly events = {
    recordsOwned: 0,
    byDisposition: Object.fromEntries(ACCOUNTING_DISPOSITIONS.map((d) => [d, 0])) as Record<
      CpmmAccountingDisposition,
      number
    >,
    total: 0,
    accepted: 0,
    rejected: 0,
    unattempted: 0,
    indeterminate: 0,
  };
  private drainStatus: "NOT_NEEDED" | "PENDING" | "COMPLETED" | "EXPIRED" | "ABORTED" =
    "NOT_NEEDED";
  private outstandingAtDeadline = 0;
  private drainExpired = false;

  // cleanup
  private cleanupStatus: CpmmOwnerCleanupStatus | "NOT_STARTED" | "PENDING" = "NOT_STARTED";
  private cleanupStartedAt: number | null = null;
  private cleanupDeadline: number | null = null;
  private cleanupEndedAt: number | null = null;
  private closeThrew = false;
  private terminateAttempted = false;
  private terminateThrew = false;
  private closeCode: number | null = null;
  private closeObservedAt: number | null = null;

  // cancellation and session stop
  private cancellation: Mutable<CpmmConnectionRunReport["cancellation"]> = {
    requestedAtMs: null,
    phase: null,
  };
  private cancelSeen = false;
  private sessionStopSeen = false;

  constructor(options: CpmmConnectionOwnerOptions) {
    const fail = (msg: string): never => {
      throw new Error(`[CPMM_OWNER_INIT] ${msg}`);
    };
    const o = readData(options);
    if (!o) throw new Error("[CPMM_OWNER_INIT] options must be a plain object of data");
    for (const k of Object.keys(o)) {
      if (k !== "windowSemantics" && !(OPTION_KEYS as readonly string[]).includes(k))
        fail(`unknown option ${k}`);
    }
    this.windowScoped = o.windowSemantics === CPMM_WINDOW_SCOPED_FAILURES;
    if (o.windowSemantics !== undefined && !this.windowScoped) fail("invalid window semantics");
    for (const k of OPTION_KEYS) {
      if (k !== "signal" && k !== "pendingQueue" && !(k in o)) fail(`missing option ${k}`);
    }
    if (!hasMethods(o.session, ["now", "isOpen", "getDeadlineMs", "getStopReason", "onStop"])) {
      fail("session must be a PaperRequestSession");
    }
    if (
      !hasMethods(o.collector, [
        "openEpoch",
        "acceptFrame",
        "unsubscribeFrame",
        "closeEpoch",
        "epochReport",
        "getBinding",
      ])
    ) {
      fail("collector must be a CpmmPoolNotificationCollector");
    }
    if (!hasMethods(o.ledger, ["openEpoch", "account", "epochs", "counters", "getBinding"])) {
      fail("ledger must be a CpmmResolutionAccountingLedger");
    }
    if (typeof o.transportFactory !== "function") fail("transportFactory must be a function");
    if (!hasMethods(o.timers, ["setTimeout", "clearTimeout"])) fail("timers are required");
    if (o.signal !== undefined && !(o.signal instanceof AbortSignal)) {
      fail("signal must be an AbortSignal");
    }
    const b = readData(o.binding);
    if (
      !b ||
      Object.keys(b).length !== 2 ||
      typeof b.poolAddress !== "string" ||
      typeof b.candidateMint !== "string" ||
      b.poolAddress.length === 0 ||
      b.candidateMint.length === 0
    ) {
      fail("binding must be exactly { poolAddress, candidateMint }");
    }
    if (!isSafeNonNegative(o.epoch)) fail("epoch must be a non-negative safe integer");
    if (!isSafePositive(o.subscribeRequestId) || !isSafePositive(o.unsubscribeRequestId)) {
      fail("request IDs must be positive safe integers");
    }
    if (o.subscribeRequestId === o.unsubscribeRequestId) fail("request IDs must differ");
    const l = readData(o.limits);
    if (!l || Object.keys(l).length !== LIMIT_KEYS.length) {
      fail(`limits must be exactly ${LIMIT_KEYS.join(", ")}`);
    }
    for (const k of LIMIT_KEYS) {
      if (!isSafePositive(l![k])) fail(`${k} must be a positive safe integer`);
    }
    const limits = Object.freeze(
      Object.fromEntries(LIMIT_KEYS.map((k) => [k, l![k] as number])),
    ) as unknown as CpmmConnectionOwnerLimits;
    if (limits.ackTimeoutMs >= limits.observationMs) fail("ackTimeoutMs must be < observationMs");
    if (limits.pongTimeoutMs >= limits.pingIntervalMs) {
      fail("pongTimeoutMs must be < pingIntervalMs");
    }
    if (limits.maxPings < Math.ceil(limits.observationMs / limits.pingIntervalMs)) {
      fail("maxPings must be >= ceil(observationMs / pingIntervalMs)");
    }
    if (
      limits.maxControlPayloadBytes < PING_PAYLOAD_BYTES ||
      limits.maxControlPayloadBytes > WS_CONTROL_PAYLOAD_LIMIT
    ) {
      fail("maxControlPayloadBytes must be within 8..125");
    }
    let queueConfig: CpmmOwnerPendingQueueOptions | null = null;
    if (o.pendingQueue !== undefined) {
      const q = readData(o.pendingQueue);
      if (!q || Object.keys(q).length !== QUEUE_OPTION_KEYS.length) {
        fail(`pendingQueue must be exactly ${QUEUE_OPTION_KEYS.join(", ")}`);
      }
      for (const k of QUEUE_OPTION_KEYS) {
        if (!isSafePositive(q![k])) fail(`pendingQueue.${k} must be a positive safe integer`);
      }
      const cfg = Object.freeze({
        maxQueuedResolutions: q!.maxQueuedResolutions as number,
        maxQueueWaitMs: q!.maxQueueWaitMs as number,
        maxRetainedTransitions: q!.maxRetainedTransitions as number,
      });
      if (limits.maxRetainedUnprocessed < cfg.maxQueuedResolutions + 1) {
        fail("maxRetainedUnprocessed must be >= pendingQueue.maxQueuedResolutions + 1");
      }
      queueConfig = cfg;
    }
    this.session = o.session as PaperRequestSession;
    this.collector = o.collector as CpmmPoolNotificationCollector;
    this.ledger = o.ledger as CpmmResolutionAccountingLedger;
    this.binding = Object.freeze({
      poolAddress: b!.poolAddress as string,
      candidateMint: b!.candidateMint as string,
    });
    this.factory = o.transportFactory as CpmmOwnerTransportFactory;
    this.timers = o.timers as PaperRequestSessionTimers;
    this.signal = o.signal as AbortSignal | undefined;
    this.epoch = o.epoch as number;
    this.subscribeRequestId = o.subscribeRequestId as number;
    this.unsubscribeRequestId = o.unsubscribeRequestId as number;
    this.limits = limits;
    this.queueConfig = queueConfig;
    this.holder = { run: null, late: this.late };
    this.gate = Object.freeze({
      signal: this.runAbort.signal,
      refusal: () => (this.gateRefuses() ? "OWNER_TERMINATED" : null),
    });
  }

  /** One execution: every call, including re-entrant ones, returns the same promise. */
  public run(): Promise<CpmmConnectionRunReport> {
    if (this.runPromise) return this.runPromise;
    this.runPromise = new Promise<CpmmConnectionRunReport>((resolve) => {
      this.resolveRun = resolve;
    });
    this.guard(() => this.begin());
    return this.runPromise;
  }

  public lateEvents(): CpmmOwnerLateEvents {
    return Object.freeze({ ...this.late });
  }

  /** Pure, side-effect-free snapshot; never reads the clock, pumps work, or calls transports. */
  public getReadinessSnapshot(): CpmmOwnerReadinessSnapshot {
    const queueReport = this.finalReport?.handoff.queue;
    const transitions = queueReport ? [...queueReport.transitions] : [...this.queueTransitions];
    const head = this.pendingQueue[0] ?? null;
    const unprocessedTotal =
      this.unprocCapacity +
      this.unprocIntake +
      this.unprocOwnership +
      this.unprocQueueTimeout +
      this.unprocQueueAborted +
      this.unprocQueueDrainExpired;
    return deepFreeze({
      phase: this.phase,
      settled: this.settled,
      intakeStopped: this.intakeStopped,
      terminalCause: this.terminal ? this.terminal.cause : null,
      terminalCode: this.terminal ? this.terminal.code : null,
      queueEnabled: this.queueConfig !== null,
      envelopesAccepted: this.envelopes,
      activeOutstanding: this.outstanding,
      queued: this.pendingQueue.length,
      maxQueuedResolutions: this.queueConfig ? this.queueConfig.maxQueuedResolutions : 0,
      maxQueueDepthObserved: this.maxQueueDepthObserved,
      enqueued: this.queueEnqueued,
      directStarts: this.directStarts,
      dequeued: this.queueDequeued,
      oldestQueuedReceivedAtMs: head ? head.receivedAtMs : null,
      oldestQueuedAtMs: head ? head.queuedAtMs : null,
      oldestQueuedExpiresAtMs: head ? head.expiresAtMs : null,
      accountAttempts: this.attempts,
      accountThrew: this.threw,
      accountRejected: this.rejected,
      settledCounts: { ...this.settledCounts },
      unprocessedTotal,
      transitionsObserved: this.queueTransitionSeq,
      transitionsRetainedCount: transitions.length,
      transitionsDropped: this.queueTransitionsDropped,
      transitionsTruncated: this.queueTransitionsDropped > 0,
      transitionPrefix: transitions,
    });
  }

  // --- infrastructure ---------------------------------------------------------------------------

  private guard(fn: () => void): void {
    try {
      fn();
    } catch {
      this.internalError();
    }
  }

  private internalError(): void {
    try {
      if (!this.terminal) this.terminate("OWNER_INTERNAL_ERROR", "EXCEPTION");
      this.advance();
    } catch {
      this.emergencySettle();
    }
  }

  private emergencySettle(): void {
    if (this.settled) return;
    try {
      if (!this.terminal) {
        this.terminal = {
          cause: "OWNER_INTERNAL_ERROR",
          code: "EXCEPTION",
          phase: this.phase,
          atMs: this.lastNow,
        };
      }
      this.settle();
    } catch {
      // Unreachable by construction; the report builder only reads owner fields.
    }
  }

  private uncertain(u: CpmmOwnerUncertainty): void {
    if (!this.uncertainties.includes(u)) this.uncertainties.push(u);
  }

  /**
   * The authoritative clock, monotonic as observed: an invalid or regressed reading is latched as
   * blocking uncertainty (also after a terminal cause) and the latest valid reading is returned,
   * so no reported instant runs backwards and no deadline is extended.
   */
  private readNow(): number {
    let t: unknown;
    try {
      t = this.session.now();
    } catch {
      t = null;
    }
    if (!isSafePositive(t)) {
      this.clockInvalid = true;
      this.uncertain("CLOCK_INVALID");
      return this.lastNow;
    }
    if (t < this.lastNow) {
      this.clockRegressed = true;
      this.uncertain("CLOCK_REGRESSED");
      return this.lastNow;
    }
    this.lastNow = t;
    return t;
  }

  /** Read by the ledger before ingestion: latched state plus a fresh clock reading. */
  private gateRefuses(): boolean {
    if (
      (this.terminal !== null && this.terminal.cause !== "OBSERVATION_COMPLETED") ||
      this.drainExpired ||
      this.ownershipLost ||
      this.cancelSeen ||
      this.sessionStopSeen
    ) {
      return true;
    }
    // An overdue drain deadline refuses even before its (possibly delayed) wake-up has run.
    const now = this.readNow();
    return (
      this.clockInvalid ||
      this.clockRegressed ||
      (this.deadlines !== null && now >= this.deadlines.drainDeadlineMs)
    );
  }

  /** Runs external transport code; settlement waits until it returns. */
  private callOut<T>(fn: () => T): { ok: true; value: T } | { ok: false } {
    this.busy++;
    this.callouts = inc(this.callouts);
    try {
      return { ok: true, value: fn() };
    } catch {
      return { ok: false };
    } finally {
      this.busy--;
    }
  }

  private abortGate(): void {
    try {
      if (!this.runAbort.signal.aborted) this.runAbort.abort();
    } catch {
      // Listener errors are not the owner's; the gate refusal still applies.
    }
  }

  /** Re-entrancy-safe: a nested call only requests another round. */
  private advance(): void {
    // No step runs while finalizing: intake stays closed and nothing new is acquired.
    if (this.settled || this.finalizing) return;
    if (this.advancing) {
      this.advanceAgain = true;
      this.nestedAdvanceRequests = inc(this.nestedAdvanceRequests);
      return;
    }
    this.advancing = true;
    try {
      let rounds = 0;
      do {
        this.advanceAgain = false;
        this.step();
        rounds++;
      } while (this.advanceAgain && !this.settled && rounds < ADVANCE_ROUNDS);
    } finally {
      this.advancing = false;
    }
  }

  // --- start --------------------------------------------------------------------------------------

  private finishEarly(cause: CpmmOwnerTerminalCause, code: string | null, now: number): void {
    this.terminal = { cause, code, phase: this.phase, atMs: now };
    this.cleanupStatus = "NOT_NEEDED";
    this.settle();
  }

  private begin(): void {
    const t0 = this.readNow();
    if (this.clockInvalid) return this.finishEarly("START_REFUSED", "CLOCK_INVALID", t0);
    let open = false;
    try {
      open = this.session.isOpen() === true && this.session.getStopReason() === null;
    } catch {
      open = false;
    }
    if (!open) return this.finishEarly("START_REFUSED", "SESSION_NOT_OPEN", t0);
    if (this.signal?.aborted) {
      this.cancelSeen = true;
      this.cancellation = { requestedAtMs: t0, phase: this.phase };
      return this.finishEarly("CANCELLED", "ABORTED_BEFORE_START", t0);
    }
    const L = this.limits;
    const ack = safeAdd(t0, L.ackTimeoutMs);
    const nominal = safeAdd(t0, L.observationMs);
    const intake = nominal === null ? null : safeAdd(nominal, L.unsubscribeAckTimeoutMs);
    const drain = intake === null ? null : safeAdd(intake, L.drainMs);
    const ceiling =
      intake === null ? null : safeAdd(intake, Math.max(L.drainMs, L.cleanupTimeoutMs));
    if (ack === null || nominal === null || intake === null || drain === null || ceiling === null) {
      return this.finishEarly("START_REFUSED", "DEADLINE_ARITHMETIC", t0);
    }
    let sessionDeadline: unknown = null;
    try {
      sessionDeadline = this.session.getDeadlineMs();
    } catch {
      sessionDeadline = null;
    }
    if (!isSafePositive(sessionDeadline) || ceiling > sessionDeadline) {
      return this.finishEarly("START_REFUSED", "SESSION_DEADLINE_TOO_SOON", t0);
    }
    this.deadlines = Object.freeze({
      startedAtMs: t0,
      ackDeadlineMs: ack,
      nominalEndMs: nominal,
      intakeEndMs: intake,
      drainDeadlineMs: drain,
      runCeilingMs: ceiling,
      sessionDeadlineMs: sessionDeadline,
    });
    // Identity: all three bindings agree before any epoch is opened.
    if (
      !sameBinding(this.binding, this.collector.getBinding()) ||
      !sameBinding(this.binding, this.ledger.getBinding())
    ) {
      return this.finishEarly("START_REFUSED", "BINDING_MISMATCH", t0);
    }
    // Ownership witnesses, then the two epochs.
    const lc = this.ledger.counters();
    this.ledgerOccurrences0 = lc.occurrences;
    this.ledgerOpenRefused0 = lc.openEpochRefused;
    this.expectedCollectorVersion = inc(this.collector.version);
    const co = this.collector.openEpoch({
      epoch: this.epoch,
      observationStartMs: t0,
      subscribeRequestId: this.subscribeRequestId,
    });
    if (co.status !== "OPENED") {
      return this.finishEarly("START_REFUSED", "COLLECTOR_EPOCH_REFUSED", t0);
    }
    this.collectorOpened = true;
    this.subscribe.prepared = true;
    this.subscribeText = new TextDecoder().decode(co.subscribeFrame);
    const lo = this.ledger.openEpoch({ epoch: this.epoch, observationStartMs: t0 });
    if (lo.status !== "OPENED") {
      this.terminal = {
        cause: "START_REFUSED",
        code: "LEDGER_EPOCH_REFUSED",
        phase: this.phase,
        atMs: t0,
      };
      this.closeCollector("CANCELLED", this.readNow());
      this.cleanupStatus = "NOT_NEEDED";
      return this.settle();
    }
    this.ledgerOpened = true;
    // Lifecycle listeners and the wake timer exist before the transport.
    this.holder.run = { notify: () => this.guard(() => this.advance()) };
    if (this.signal) {
      this.abortListener = () => {
        if (this.settled) this.late.abort = inc(this.late.abort);
        else this.guard(() => this.advance());
      };
      this.signal.addEventListener("abort", this.abortListener, { once: true });
    }
    this.session.onStop(sessionStopListener(this.holder));
    this.phase = "CONNECTING";
    this.advance();
    if (this.terminal) return;
    // A synchronous factory returning a dormant transport. While external startup code runs,
    // cleanup and settlement wait, so a transport returned after termination is still disposed.
    let t: unknown;
    let factoryThrew = false;
    this.busy++;
    try {
      t = this.factory();
    } catch {
      factoryThrew = true;
    } finally {
      this.busy--;
    }
    if (factoryThrew) {
      this.terminate("TRANSPORT_FACTORY_FAILED", "THREW");
      return this.resume();
    }
    if (!hasMethods(t, ["start", "send", "ping", "pong", "close", "terminate", "dispose", "on"])) {
      this.terminate("TRANSPORT_FACTORY_FAILED", "INVALID_TRANSPORT");
      return this.resume();
    }
    this.transport = t as CpmmOwnerTransport;
    this.transportConstructed = true;
    this.resume();
    if (this.terminal) return;
    // Handlers, each with its disposer, before start().
    let registrationFailed = false;
    this.busy++;
    try {
      this.register(this.lifecycleDisposers, "error", "error", () => this.onError());
      this.register(this.lifecycleDisposers, "close", "close", (c: unknown) => this.onClose(c));
      this.register(this.intakeDisposers, "message", "message", (d: unknown) => this.onMessage(d));
      this.register(this.intakeDisposers, "ping", "ping", (p: unknown) =>
        this.onControl("ping", p),
      );
      this.register(this.intakeDisposers, "pong", "pong", (p: unknown) =>
        this.onControl("pong", p),
      );
      this.register(this.lifecycleDisposers, "open", "open", () => this.onOpen());
    } catch {
      registrationFailed = true;
    } finally {
      this.busy--;
    }
    if (registrationFailed) {
      this.disposeAll(this.intakeDisposers);
      this.disposeAll(this.lifecycleDisposers);
      this.terminate("TRANSPORT_ERROR", "HANDLER_REGISTRATION");
      return this.resume();
    }
    this.resume();
    if (this.terminal) return;
    // Reserve the started state before the external call.
    this.started = true;
    this.busy++;
    try {
      this.transport.start();
    } catch {
      this.terminate("TRANSPORT_ERROR", "START_FAILED");
    } finally {
      this.busy--;
    }
    this.resume();
  }

  /** After external startup code returns: a fresh step (which also starts deferred cleanup). */
  private resume(): void {
    this.advance();
  }

  private register(
    into: (() => void)[],
    event: "open" | "message" | "error" | "close" | "ping" | "pong",
    late: LateKind,
    fn: (arg: unknown) => void,
  ): void {
    const t = this.transport!;
    const wrapped = (arg?: unknown): void => {
      if (this.settled) {
        this.late[late] = inc(this.late[late]);
        return;
      }
      if (!this.started) {
        this.eventsBeforeStart = inc(this.eventsBeforeStart);
        if (event === "message") {
          this.messageEvents = inc(this.messageEvents);
          this.messagesBeforeStart = inc(this.messagesBeforeStart);
        }
        this.guard(() => {
          this.terminate("TRANSPORT_ERROR", "EVENT_BEFORE_START");
          this.advance();
        });
        return;
      }
      this.guard(() => fn(arg));
    };
    const d = (t.on as (e: string, l: (arg?: unknown) => void) => unknown)(event, wrapped);
    if (typeof d !== "function") throw new Error("disposer");
    into.push(d as () => void);
  }

  private disposeAll(list: (() => void)[]): void {
    const items = list.splice(0);
    for (const d of items) {
      if (!this.callOut(d).ok) {
        this.disposeFailures = inc(this.disposeFailures);
        this.uncertain("DISPOSE_FAILED");
      }
    }
  }

  // --- authoritative checks ---------------------------------------------------------------------

  /** Read-only: whether the collector and ledger are still exclusively ours. */
  private ownershipState(): {
    collectorOk: boolean;
    ledgerEpochOk: boolean;
    external: number;
    consistent: boolean;
  } {
    let collectorOk = true;
    if (this.collectorOpened) {
      try {
        collectorOk = this.collector.version === this.expectedCollectorVersion;
      } catch {
        collectorOk = false;
      }
    }
    let ledgerEpochOk = true;
    let external = 0;
    let consistent = true;
    if (this.ledgerOpened) {
      try {
        const eps = this.ledger.epochs();
        const last = eps[eps.length - 1];
        const c = this.ledger.counters();
        ledgerEpochOk =
          last !== undefined &&
          last.epoch === this.epoch &&
          last.state === "OPEN" &&
          c.openEpochRefused === this.ledgerOpenRefused0;
        const d = c.occurrences - this.ledgerOccurrences0;
        if (d > this.attempts) external = d - this.attempts;
        // A call still executing synchronously may not have recorded its occurrence yet.
        if (c.saturated || d < this.attempts - this.threw - this.accountCallsInProgress) {
          consistent = false;
        }
      } catch {
        ledgerEpochOk = false;
        consistent = false;
      }
    }
    return { collectorOk, ledgerEpochOk, external, consistent };
  }

  private ownershipOk(): boolean {
    const s = this.ownershipState();
    return s.collectorOk && s.ledgerEpochOk && s.external === 0 && s.consistent;
  }

  private checkOwnership(): void {
    const s = this.ownershipState();
    if (!s.collectorOk) this.collectorIntact = false;
    if (!s.ledgerEpochOk) this.ledgerEpochIntact = false;
    if (s.external > this.ledgerExternal) this.ledgerExternal = s.external;
    if (!s.consistent) {
      this.ledgerConsistent = false;
      this.uncertain("LEDGER_COUNTER_INCONSISTENT");
    }
    if ((!s.collectorOk || !s.ledgerEpochOk || s.external > 0) && !this.ownershipLost) {
      this.ownershipLost = true;
      this.uncertain("EPOCH_OWNERSHIP_LOST");
      if (!this.terminal) this.terminate("EPOCH_OWNERSHIP_LOST", "WITNESS");
      else this.abortDrain();
    }
  }

  private readSessionStopReason(): unknown {
    try {
      return this.session.getStopReason();
    } catch {
      return "UNREADABLE";
    }
  }

  /**
   * Whether external work may start now (no side effects). Messages skip the ownership part: the
   * collector still classifies them, and the check after the call then ends the run, so the
   * envelope is accounted as unprocessed rather than silently refused.
   */
  private admissible(now: number, checkOwnership = true): boolean {
    const stop = this.readSessionStopReason();
    return (
      !this.terminal &&
      !this.settled &&
      !this.clockInvalid &&
      !this.clockRegressed &&
      stop === null &&
      this.signal?.aborted !== true &&
      this.deadlines !== null &&
      now < this.deadlines.intakeEndMs &&
      (this.acked || now < this.deadlines.ackDeadlineMs) &&
      (!checkOwnership || this.ownershipOk())
    );
  }

  private step(): void {
    if (this.settled) return;
    let now = this.readNow();
    // External calls made while enforcing may take time: re-read the clock after they return and
    // enforce again, before anything is settled or a wake-up armed.
    for (let round = 0; round < ADVANCE_ROUNDS; round++) {
      const callouts = this.callouts;
      this.enforce(now);
      if (this.settled || this.callouts === callouts) break;
      now = this.readNow();
    }
    if (this.settled) return;
    if (this.canSettle(now)) {
      this.settle();
      return;
    }
    this.armWake(now);
  }

  /**
   * Observes the clock, ownership, session stop and cancellation (no new acquisition). Before a
   * terminal cause a change ends the run; after one it is recorded as uncertainty.
   */
  private observe(now: number): void {
    if (this.clockInvalid || this.clockRegressed) {
      if (!this.terminal) {
        this.terminate(
          "OWNER_INTERNAL_ERROR",
          this.clockInvalid ? "CLOCK_INVALID" : "CLOCK_REGRESSED",
        );
      } else {
        this.abortDrain();
      }
    }
    this.checkOwnership();
    const stop = this.readSessionStopReason();
    if (stop !== null && !this.sessionStopSeen) {
      this.sessionStopSeen = true;
      if (this.terminal) {
        this.uncertain("SESSION_STOPPED_AFTER_TERMINAL");
        this.abortDrain();
      } else this.terminate("SESSION_STOPPED", null);
    }
    if (this.signal?.aborted && !this.cancelSeen) {
      this.cancelSeen = true;
      this.cancellation = { requestedAtMs: now, phase: this.phase };
      if (this.terminal) {
        this.uncertain("CANCELLED_AFTER_TERMINAL");
        this.abortDrain();
        this.forceTerminate();
      } else this.terminate("CANCELLED", null);
    }
  }

  private expireDrain(now: number): void {
    if (this.drainStatus !== "PENDING") return;
    this.drainStatus = "EXPIRED";
    this.outstandingAtDeadline = this.outstanding;
    this.drainExpired = true;
    this.uncertain("DRAIN_EXPIRED");
    if (this.pendingQueue.length > 0) this.abandonQueue("QUEUE_DRAIN_EXPIRED", now);
    this.abortGate();
  }

  private expireQueueHead(now: number): void {
    if (!this.terminal) {
      this.terminate("PROCESSING_OVERFLOW", "QUEUE_WAIT_TIMEOUT");
    } else if (this.drainStatus === "PENDING") {
      if (this.deadlines && now >= this.deadlines.drainDeadlineMs) {
        this.expireDrain(now);
      } else {
        this.drainStatus = "ABORTED";
        this.outstandingAtDeadline = this.outstanding;
        this.uncertain("QUEUE_WAIT_TIMEOUT");
        this.abandonQueue("QUEUE_TIMEOUT", now);
        this.abortGate();
      }
    }
  }

  /** Applies every check due at `now` (expired deadlines first); never settles. */
  private enforce(initialNow: number): void {
    this.observe(initialNow);
    const now =
      this.queueConfig !== null && this.pendingQueue.length > 0 ? this.readNow() : initialNow;
    const d = this.deadlines;
    if (
      this.queueConfig !== null &&
      this.pendingQueue.length > 0 &&
      now >= this.pendingQueue[0]!.expiresAtMs
    ) {
      this.expireQueueHead(now);
    }
    if (!this.terminal && d) {
      if (!this.acked && now >= d.ackDeadlineMs) {
        this.terminate("ACK_TIMEOUT", this.phase);
      } else if (this.phase === "OBSERVING") {
        if (this.pongDeadline !== null && now >= this.pongDeadline) {
          this.terminate("KEEPALIVE_TIMEOUT", "PONG_DEADLINE");
        } else if (now >= d.nominalEndMs) {
          this.beginUnsubscribe(now);
        } else if (this.nextPingAt !== null && now >= this.nextPingAt) {
          this.sendPing(now);
        }
      }
      if (!this.terminal && this.phase === "UNSUBSCRIBING" && now >= d.intakeEndMs) {
        this.stopIntake("INTAKE_DEADLINE");
      }
    }
    this.pumpQueue();
    if (this.drainStatus === "PENDING" && d) {
      // The deadline is checked before completion is credited.
      if (now >= d.drainDeadlineMs) {
        this.expireDrain(now);
      } else if (this.outstanding === 0 && this.pendingQueue.length === 0) {
        this.drainStatus = "COMPLETED";
      }
    }
    // Cleanup deferred while external code was running starts once it has returned.
    if (this.terminal && this.cleanupStatus === "NOT_STARTED" && this.busy === 0) {
      this.beginCleanup(now);
    }
    if (
      this.cleanupStatus === "PENDING" &&
      this.cleanupDeadline !== null &&
      now >= this.cleanupDeadline
    ) {
      this.forceTerminate();
    }
  }

  private abortDrain(): void {
    if (this.pendingQueue.length > 0) {
      const reason = this.ownershipLost ? "OWNERSHIP_LOST" : "QUEUE_ABORTED";
      this.abandonQueue(reason, this.lastNow);
    }
    if (this.drainStatus === "PENDING") {
      this.drainStatus = "ABORTED";
      this.outstandingAtDeadline = this.outstanding;
    }
    this.abortGate();
  }

  private cleanupResolved(): boolean {
    return this.cleanupStatus !== "NOT_STARTED" && this.cleanupStatus !== "PENDING";
  }

  /** How long aborted resolutions may take to settle before settlement counts them outstanding. */
  private abortedBound(now: number): number {
    const cleanup = this.cleanupDeadline ?? now;
    return this.terminal?.cause === "OBSERVATION_COMPLETED"
      ? Math.max(cleanup, this.deadlines?.drainDeadlineMs ?? cleanup)
      : cleanup;
  }

  private canSettle(now: number): boolean {
    if (this.busy > 0 || !this.terminal || !this.cleanupResolved()) return false;
    switch (this.drainStatus) {
      case "PENDING":
        return false;
      case "ABORTED":
        return this.outstanding === 0 || now >= this.abortedBound(now);
      default:
        return true;
    }
  }

  private armWake(now: number): void {
    const d = this.deadlines;
    if (!d) return;
    const due: number[] = [];
    if (!this.terminal) {
      if (!this.acked) due.push(d.ackDeadlineMs);
      if (this.phase === "OBSERVING") {
        due.push(d.nominalEndMs);
        if (this.nextPingAt !== null) due.push(this.nextPingAt);
        if (this.pongDeadline !== null) due.push(this.pongDeadline);
      }
      if (this.phase === "UNSUBSCRIBING") due.push(d.intakeEndMs);
    }
    if (this.drainStatus === "PENDING") due.push(d.drainDeadlineMs);
    if (this.drainStatus === "ABORTED") due.push(this.abortedBound(now));
    if (
      this.queueConfig !== null &&
      this.pendingQueue.length > 0 &&
      (!this.terminal || this.drainStatus === "PENDING")
    ) {
      due.push(this.pendingQueue[0]!.expiresAtMs);
    }
    if (this.cleanupDeadline !== null && (this.cleanupStatus === "PENDING" || this.terminal)) {
      due.push(this.cleanupDeadline);
    }
    if (this.wakeArmed) {
      this.wakeArmed = false;
      try {
        this.timers.clearTimeout(this.wakeHandle);
      } catch {
        // A failing clearTimeout only risks an extra (harmless or late-counted) wake-up.
      }
    }
    const next = due.filter((x) => x > now);
    const target = next.length > 0 ? Math.min(...next) : due.length > 0 ? now + 1 : null;
    if (target === null) return;
    this.wakeArmed = true;
    this.wakeHandle = this.timers.setTimeout(() => {
      if (this.settled) {
        this.late.timer = inc(this.late.timer);
        return;
      }
      this.wakeArmed = false;
      this.guard(() => this.advance());
    }, target - now);
  }

  // --- transitions --------------------------------------------------------------------------------

  private terminate(cause: CpmmOwnerTerminalCause, code: string | null): void {
    if (this.terminal) return;
    const now = this.readNow();
    this.terminal = { cause, code, phase: this.phase, atMs: now };
    if (cause === "EPOCH_OWNERSHIP_LOST") {
      this.ownershipLost = true;
      this.uncertain("EPOCH_OWNERSHIP_LOST");
    }
    this.nextPingAt = null;
    this.pongDeadline = null;
    this.outstandingPing = null;
    if (this.pendingQueue.length > 0) {
      const reason =
        cause === "EPOCH_OWNERSHIP_LOST"
          ? "OWNERSHIP_LOST"
          : cause === "PROCESSING_OVERFLOW" && code === "QUEUE_WAIT_TIMEOUT"
            ? "QUEUE_TIMEOUT"
            : "QUEUE_ABORTED";
      this.abandonQueue(reason, now);
    }
    this.drainStatus = this.outstanding > 0 ? "ABORTED" : "NOT_NEEDED";
    this.outstandingAtDeadline = this.outstanding;
    if (!this.intakeStopped && this.collectorOpened) this.stopIntake("TERMINAL");
    this.abortGate();
    this.phase = "CLEANUP";
    if (this.busy === 0) this.beginCleanup(now);
  }

  private beginUnsubscribe(now: number): void {
    this.phase = "UNSUBSCRIBING";
    this.nextPingAt = null;
    this.pongDeadline = null;
    this.outstandingPing = null;
    if (now >= this.deadlines!.intakeEndMs) {
      this.uncertain("DEADLINE_OVERRUN");
      this.stopIntake("INTAKE_DEADLINE");
      return;
    }
    this.expectedCollectorVersion = inc(this.expectedCollectorVersion);
    const bytes = this.collector.unsubscribeFrame(this.epoch, this.unsubscribeRequestId);
    if (!bytes) {
      this.expectedCollectorVersion -= 1;
      this.checkOwnership();
      this.stopIntake("INTAKE_DEADLINE");
      return;
    }
    this.checkOwnership();
    this.unsubscribe.prepared = true;
    this.sendApp(this.unsubscribe, new TextDecoder().decode(bytes), "UNSUBSCRIBE", now);
  }

  /** Stops intake once: listeners for intake are detached and the collector epoch is closed. */
  private stopIntake(trigger: "UNSUBSCRIBE_RESPONSE" | "INTAKE_DEADLINE" | "TERMINAL"): void {
    if (this.intakeStopped) return;
    this.intakeStopped = true;
    this.intakeTrigger = trigger;
    this.nextPingAt = null;
    this.pongDeadline = null;
    this.outstandingPing = null;
    this.disposeAll(this.intakeDisposers);
    // One fresh read: the truthful instant of the stop decision.
    const at = this.readNow();
    this.intakeStoppedAt = at;
    const reason =
      trigger === "TERMINAL" ? COLLECTOR_REASON[this.terminal!.cause] : ("OWNER_CLOSED" as const);
    this.closeCollector(reason, at);
    if (trigger === "TERMINAL") return;
    if (this.unsubscribe.observed !== "ACKNOWLEDGED")
      this.uncertain("UNSUBSCRIBE_NOT_ACKNOWLEDGED");
    if (!this.terminal) {
      this.terminal = {
        cause: "OBSERVATION_COMPLETED",
        code: trigger,
        phase: this.phase,
        atMs: at,
      };
    }
    this.phase = "DRAINING";
    this.drainStatus =
      this.outstanding > 0 || this.pendingQueue.length > 0 ? "PENDING" : "COMPLETED";
    if (this.busy === 0) this.beginCleanup(at);
  }

  private closeCollector(reason: CpmmEpochCloseReason, at: number): void {
    if (!this.collectorOpened) return;
    let state: string | null = null;
    try {
      state = this.collector.epochReport(this.epoch)?.state ?? null;
    } catch {
      state = null;
    }
    if (state !== "OPEN") {
      this.collectorClose = { status: "ALREADY_CLOSED", reason: null, atMs: null };
      this.checkOwnership();
      return;
    }
    this.expectedCollectorVersion = inc(this.expectedCollectorVersion);
    const ok = this.collector.closeEpoch(this.epoch, reason, at);
    if (ok) {
      this.collectorClose = { status: "CLOSED", reason, atMs: at };
    } else {
      this.expectedCollectorVersion -= 1;
      this.collectorClose = { status: "REFUSED", reason, atMs: null };
      this.uncertain("COLLECTOR_CLOSE_REFUSED");
    }
    this.checkOwnership();
  }

  // --- outgoing -----------------------------------------------------------------------------------

  private sendApp(
    attempt: AttemptState,
    text: string,
    which: "SUBSCRIBE" | "UNSUBSCRIBE",
    now: number,
  ): void {
    if (this.appReserved >= MAX_APPLICATION_FRAMES || attempt.local !== "NOT_ATTEMPTED") return;
    // Reserve before the external call.
    this.appReserved++;
    attempt.reservedAtMs = now;
    attempt.local = "PENDING";
    let calls = 0;
    const done = (failed: unknown): void => {
      calls++;
      if (this.settled) {
        this.late.localCompletion = inc(this.late.localCompletion);
        return;
      }
      if (calls > 1 || attempt.local !== "PENDING") {
        this.duplicateCompletions = inc(this.duplicateCompletions);
        return;
      }
      this.guard(() => {
        attempt.local = failed === false ? "COMPLETED" : "FAILED";
        attempt.localAtMs = this.readNow();
        if (attempt.local === "FAILED") this.appFailure(which, "LOCAL_FAILURE");
        this.advance();
      });
    };
    const t = this.transport!;
    if (!this.callOut(() => t.send(text, done)).ok) {
      if (attempt.local === "PENDING") {
        attempt.local = "THREW";
        attempt.localAtMs = this.readNow();
      }
      this.appFailure(which, "THREW");
    }
  }

  private appFailure(which: "SUBSCRIBE" | "UNSUBSCRIBE", code: string): void {
    this.uncertain("LOCAL_SEND_FAILED");
    if (which === "SUBSCRIBE") this.terminate("SUBSCRIBE_SEND_FAILED", code);
    else this.terminate("TRANSPORT_ERROR", `UNSUBSCRIBE_SEND_${code}`);
  }

  private sendControl(ctrl: ControlState, kind: "ping" | "pong", payload: Uint8Array): void {
    // Reserve before the external call.
    ctrl.reserved = inc(ctrl.reserved);
    ctrl.pending++;
    let calls = 0;
    let finished = false;
    const fail = (code: string) => {
      this.uncertain("LOCAL_SEND_FAILED");
      this.terminate("KEEPALIVE_SEND_FAILED", code);
    };
    const done = (failed: unknown): void => {
      calls++;
      if (this.settled) {
        this.late.localCompletion = inc(this.late.localCompletion);
        return;
      }
      if (calls > 1 || finished) {
        this.duplicateCompletions = inc(this.duplicateCompletions);
        return;
      }
      finished = true;
      this.guard(() => {
        ctrl.pending--;
        if (failed === false) ctrl.completed = inc(ctrl.completed);
        else {
          ctrl.failed = inc(ctrl.failed);
          fail(kind === "ping" ? "PING_FAILED" : "PONG_REPLY_FAILED");
        }
        this.advance();
      });
    };
    const t = this.transport!;
    const call = kind === "ping" ? () => t.ping(payload, done) : () => t.pong(payload, done);
    if (!this.callOut(call).ok) {
      if (!finished) {
        finished = true;
        ctrl.pending--;
        ctrl.threw = inc(ctrl.threw);
      }
      fail(kind === "ping" ? "PING_THREW" : "PONG_REPLY_THREW");
    }
  }

  private sendPing(now: number): void {
    const d = this.deadlines!;
    const pongBy = safeAdd(now, this.limits.pongTimeoutMs);
    // Only if its pong deadline fits before the nominal observation end.
    if (
      pongBy === null ||
      pongBy >= d.nominalEndMs ||
      this.pings.reserved >= this.limits.maxPings
    ) {
      this.nextPingAt = null;
      return;
    }
    this.pingSeq++;
    const payload = new Uint8Array(PING_PAYLOAD_BYTES);
    new DataView(payload.buffer).setBigUint64(0, BigInt(this.pingSeq));
    this.outstandingPing = payload.slice();
    this.pongDeadline = pongBy;
    this.nextPingAt = safeAdd(now, this.limits.pingIntervalMs);
    this.sendControl(this.pings, "ping", payload);
  }

  // --- incoming -----------------------------------------------------------------------------------

  private onOpen(): void {
    this.advance();
    if (this.terminal || this.phase !== "CONNECTING") return;
    const now = this.readNow();
    if (!this.admissible(now)) {
      this.advance();
      return;
    }
    // Reserve the phase before the external call.
    this.phase = "AWAITING_ACK";
    this.openedAtMs = now;
    this.sendApp(this.subscribe, this.subscribeText, "SUBSCRIBE", now);
    this.advance();
  }

  private onError(): void {
    if (!this.terminal) this.terminate("TRANSPORT_ERROR", "ERROR_EVENT");
    this.advance();
  }

  private onClose(code: unknown): void {
    const now = this.readNow();
    if (this.closeObservedAt === null) {
      this.closeObservedAt = now;
      this.closeCode = isSafeNonNegative(code) ? code : null;
    }
    if (this.cleanupStatus === "PENDING") {
      // An overdue cleanup deadline applies first, even if its wake-up has not run yet.
      if (this.cleanupDeadline !== null && now >= this.cleanupDeadline) this.forceTerminate();
      if (this.cleanupStatus === "PENDING") {
        this.cleanupStatus = this.terminateAttempted ? "SETTLED_AFTER_TERMINATE" : "SETTLED";
        this.cleanupEndedAt = now;
      }
    }
    if (!this.terminal) {
      if (code === 1009) this.terminate("ACQUISITION_LIMIT", "TRANSPORT_PAYLOAD_LIMIT");
      else this.terminate("TRANSPORT_CLOSED", null);
    }
    this.advance();
  }

  private onMessage(data: unknown): void {
    this.messageEvents = inc(this.messageEvents);
    const now = this.readNow();
    if (this.intakeStopped || !this.admissible(now, false)) {
      this.framesAfterIntake = inc(this.framesAfterIntake);
      this.uncertain("FRAMES_AFTER_INTAKE");
      this.advance();
      return;
    }
    // Reserve, then the one collector call.
    this.passed = inc(this.passed);
    this.expectedCollectorVersion = inc(this.expectedCollectorVersion);
    const r = this.collector.acceptFrame({
      epoch: this.epoch,
      bytes: data as Uint8Array,
      receivedAtMs: now,
    });
    this.checkOwnership();
    // Always classified, so every accepted envelope is accounted even after a terminal check.
    this.onClassified(r, now);
    this.advance();
  }

  private onClassified(r: CpmmFrameResult, now: number): void {
    switch (r.disposition) {
      case "NOTIFICATION_ACCEPTED":
        this.envelopes = inc(this.envelopes);
        this.handoff(r, now);
        return;
      case "SUBSCRIBE_ACKNOWLEDGED":
        if (!this.acked) {
          this.acked = true;
          this.subscribe.observed = "ACKNOWLEDGED";
          if (this.phase === "AWAITING_ACK" || this.phase === "CONNECTING") {
            this.phase = "OBSERVING";
            this.nextPingAt = safeAdd(now, this.limits.pingIntervalMs);
          }
        }
        return;
      case "UNSUBSCRIBE_ACKNOWLEDGED":
      case "UNSUBSCRIBE_REJECTED":
        this.unsubscribe.observed =
          r.disposition === "UNSUBSCRIBE_ACKNOWLEDGED" ? "ACKNOWLEDGED" : "REJECTED";
        if (this.phase === "UNSUBSCRIBING") this.stopIntake("UNSUBSCRIBE_RESPONSE");
        return;
      case "SUBSCRIBE_REJECTED":
        this.subscribe.observed = "REJECTED";
        this.terminate("SUBSCRIBE_REJECTED", "REJECTED");
        return;
      case "OVERSIZE_FRAME":
      case "EPOCH_LIMIT_EXCEEDED":
        this.terminate("ACQUISITION_LIMIT", r.disposition);
        return;
      case "STALE_EPOCH":
      case "EPOCH_NOT_OPEN":
        this.ownershipLost = true;
        this.collectorIntact = false;
        this.uncertain("EPOCH_OWNERSHIP_LOST");
        this.terminate("EPOCH_OWNERSHIP_LOST", r.disposition);
        return;
      default: {
        const code = r.status === "RECORDED" ? r.code : null;
        if (code === "SUBSCRIBE_RESPONSE_SHAPE") {
          this.subscribe.observed = "MALFORMED";
          this.terminate("SUBSCRIBE_REJECTED", "MALFORMED");
          return;
        }
        if (code === "UNSUBSCRIBE_RESPONSE_SHAPE") this.unsubscribe.observed = "MALFORMED";
        // Fail fast: the epoch can no longer be collection-clean.
        this.terminate("COLLECTION_DIRTY", r.disposition);
      }
    }
  }

  private recordTransition(entry: Omit<CpmmOwnerQueueTransition, "seq">): void {
    const q = this.queueConfig;
    if (!q) return;
    this.queueTransitionSeq = inc(this.queueTransitionSeq);
    if (this.queueTransitions.length < q.maxRetainedTransitions) {
      this.queueTransitions.push(
        Object.freeze({
          seq: this.queueTransitionSeq,
          ...entry,
        }),
      );
    } else {
      this.queueTransitionsDropped = inc(this.queueTransitionsDropped);
      this.uncertain("QUEUE_TRANSITION_TRUNCATED");
    }
  }

  private unprocessed(
    n: {
      frameSequence: number;
      sequence?: number;
      signature: string;
      slot: number;
      receivedAtMs: number;
    },
    reason: CpmmUnprocessedReason,
    atMs?: number,
    queuedAtMs: number | null = null,
    expiresAtMs: number | null = null,
    waitMs: number | null = null,
  ): void {
    if (reason === "CAPACITY") this.unprocCapacity = inc(this.unprocCapacity);
    else if (reason === "INTAKE_STOPPED") this.unprocIntake = inc(this.unprocIntake);
    else if (reason === "OWNERSHIP_LOST") this.unprocOwnership = inc(this.unprocOwnership);
    else if (reason === "QUEUE_TIMEOUT") this.unprocQueueTimeout = inc(this.unprocQueueTimeout);
    else if (reason === "QUEUE_ABORTED") this.unprocQueueAborted = inc(this.unprocQueueAborted);
    else this.unprocQueueDrainExpired = inc(this.unprocQueueDrainExpired);
    if (this.retained.length < this.limits.maxRetainedUnprocessed) {
      this.retained.push(
        Object.freeze({
          frameSequence: n.frameSequence,
          signature: n.signature,
          slot: n.slot,
          receivedAtMs: n.receivedAtMs,
          reason,
        }),
      );
    } else this.dropped = inc(this.dropped);
    if (this.queueConfig !== null) {
      this.recordTransition({
        kind: "ABANDONED",
        atMs: atMs ?? this.lastNow,
        frameSequence: n.frameSequence,
        notificationSequence: n.sequence ?? n.frameSequence,
        signature: n.signature,
        slot: n.slot,
        receivedAtMs: n.receivedAtMs,
        queuedAtMs,
        expiresAtMs,
        waitMs,
        queueDepth: this.pendingQueue.length,
        disposition: null,
        outcome: null,
        reason,
        queued: queuedAtMs !== null,
      });
    }
    this.uncertain("UNPROCESSED_ENVELOPES");
  }

  private abandonQueue(
    defaultReason: "QUEUE_TIMEOUT" | "QUEUE_ABORTED" | "QUEUE_DRAIN_EXPIRED" | "OWNERSHIP_LOST",
    now: number,
  ): void {
    const items = this.pendingQueue;
    this.pendingQueue = [];
    for (const item of items) {
      const expired = now >= item.expiresAtMs;
      const reason: CpmmUnprocessedReason =
        defaultReason === "QUEUE_TIMEOUT"
          ? expired
            ? "QUEUE_TIMEOUT"
            : "QUEUE_ABORTED"
          : defaultReason;
      const waitMs = Math.max(0, now - item.queuedAtMs);
      this.maxQueueWaitMsObserved = Math.max(this.maxQueueWaitMsObserved, waitMs);
      this.unprocessed(
        {
          frameSequence: item.frameSequence,
          sequence: item.notificationSequence,
          signature: item.signature,
          slot: item.slot,
          receivedAtMs: item.receivedAtMs,
        },
        reason,
        now,
        item.queuedAtMs,
        item.expiresAtMs,
        waitMs,
      );
    }
  }

  private verifyDequeueBoundary():
    | { ok: true; now: number; head: QueuedResolutionEntry }
    | { ok: false } {
    for (let probe = 0; probe < ADVANCE_ROUNDS; probe++) {
      const reenters0 = this.nestedAdvanceRequests;
      const expectedHead = this.pendingQueue[0] ?? null;
      if (!expectedHead) return { ok: false };
      const probeNow = this.readNow();
      this.observe(probeNow);
      if (
        this.queueConfig === null ||
        this.settled ||
        this.finalizing ||
        this.pendingQueue.length === 0 ||
        this.outstanding >= this.limits.maxOutstandingResolutions ||
        this.ownershipLost ||
        this.clockInvalid ||
        this.clockRegressed ||
        this.sessionStopSeen ||
        this.cancelSeen ||
        this.runAbort.signal.aborted
      ) {
        return { ok: false };
      }
      // Capture guarded time after all ownership/session-state external reads, then validate
      // reentrancy, clock errors, cancellation, queue identity, and deadlines purely before exit.
      const now = this.readNow();
      if (
        now !== probeNow ||
        this.nestedAdvanceRequests !== reenters0 ||
        this.pendingQueue[0] !== expectedHead ||
        this.clockInvalid ||
        this.clockRegressed ||
        this.signal?.aborted === true ||
        this.runAbort.signal.aborted
      ) {
        if (this.settled || this.finalizing) return { ok: false };
        continue;
      }
      if (now >= expectedHead.expiresAtMs) {
        this.expireQueueHead(now);
        return { ok: false };
      }
      const d = this.deadlines;
      if (!this.terminal && d) {
        if (!this.acked && now >= d.ackDeadlineMs) {
          this.terminate("ACK_TIMEOUT", this.phase);
          return { ok: false };
        }
        if (this.phase === "OBSERVING") {
          if (this.pongDeadline !== null && now >= this.pongDeadline) {
            this.terminate("KEEPALIVE_TIMEOUT", "PONG_DEADLINE");
            return { ok: false };
          }
          if (now >= d.nominalEndMs) {
            this.beginUnsubscribe(now);
            continue;
          }
        }
        if (this.phase === "UNSUBSCRIBING" && now >= d.intakeEndMs) {
          this.stopIntake("INTAKE_DEADLINE");
          continue;
        }
      }
      if (this.terminal) {
        if (
          this.terminal.cause !== "OBSERVATION_COMPLETED" ||
          this.drainStatus !== "PENDING" ||
          !d
        ) {
          return { ok: false };
        }
        if (now >= d.drainDeadlineMs) {
          this.expireDrain(now);
          return { ok: false };
        }
      }
      return { ok: true, now, head: expectedHead };
    }
    return { ok: false };
  }

  private pumpQueue(): void {
    if (this.queueConfig === null || this.pumpingQueue) return;
    this.pumpingQueue = true;
    try {
      while (
        this.pendingQueue.length > 0 &&
        this.outstanding < this.limits.maxOutstandingResolutions &&
        !this.settled &&
        !this.finalizing
      ) {
        const boundary = this.verifyDequeueBoundary();
        if (!boundary.ok || this.pendingQueue[0] !== boundary.head) break;
        const now = boundary.now;
        const head = this.pendingQueue.shift()!;
        this.queueDequeued = inc(this.queueDequeued);
        const waitMs = Math.max(0, now - head.queuedAtMs);
        this.maxQueueWaitMsObserved = Math.max(this.maxQueueWaitMsObserved, waitMs);
        const ctx: DispatchedResolutionContext = {
          frameSequence: head.frameSequence,
          notificationSequence: head.notificationSequence,
          signature: head.signature,
          slot: head.slot,
          receivedAtMs: head.receivedAtMs,
          queuedAtMs: head.queuedAtMs,
          expiresAtMs: head.expiresAtMs,
          dequeuedAtMs: now,
          queued: true,
        };
        this.recordTransition({
          kind: "DEQUEUED_ACCOUNT_START",
          atMs: now,
          frameSequence: head.frameSequence,
          notificationSequence: head.notificationSequence,
          signature: head.signature,
          slot: head.slot,
          receivedAtMs: head.receivedAtMs,
          queuedAtMs: head.queuedAtMs,
          expiresAtMs: head.expiresAtMs,
          waitMs,
          queueDepth: this.pendingQueue.length,
          disposition: null,
          outcome: null,
          reason: null,
          queued: true,
        });
        this.dispatchToLedger(head.envelope, ctx);
      }
    } finally {
      this.pumpingQueue = false;
    }
  }

  private dispatchToLedger(
    envelope: CpmmNotificationEnvelope,
    ctx: DispatchedResolutionContext,
  ): void {
    // Reserve the slot before the external call.
    this.attempts = inc(this.attempts);
    this.outstanding++;
    this.callouts = inc(this.callouts);
    let p: Promise<CpmmAccountResult>;
    this.accountCallsInProgress++;
    try {
      p = this.ledger.account(envelope, this.gate);
    } catch {
      const threwAt = this.queueConfig !== null ? this.readNow() : 0;
      this.accountCallsInProgress--;
      this.threw = inc(this.threw);
      this.outstanding--;
      this.uncertain("ACCOUNT_CALL_FAILED");
      if (this.queueConfig !== null && !this.settled) {
        this.recordTransition({
          kind: "ACCOUNT_THREW",
          atMs: threwAt,
          frameSequence: ctx.frameSequence,
          notificationSequence: ctx.notificationSequence,
          signature: ctx.signature,
          slot: ctx.slot,
          receivedAtMs: ctx.receivedAtMs,
          queuedAtMs: ctx.queuedAtMs,
          expiresAtMs: ctx.expiresAtMs,
          waitMs:
            ctx.queuedAtMs !== null && ctx.dequeuedAtMs !== null
              ? Math.max(0, ctx.dequeuedAtMs - ctx.queuedAtMs)
              : null,
          queueDepth: this.pendingQueue.length,
          disposition: null,
          outcome: null,
          reason: null,
          queued: ctx.queued,
        });
      }
      this.checkOwnership();
      return;
    }
    this.accountCallsInProgress--;
    this.checkOwnership();
    Promise.resolve(p).then(
      (res) => this.onAccountSettled(res, ctx),
      () => this.onAccountRejected(ctx),
    );
  }

  /** Every accepted envelope reaches the ledger or is counted as explicitly unprocessed. */
  private handoff(r: CpmmFrameResult, now: number): void {
    if (r.status !== "ACCEPTED_NOTIFICATION") return;
    const n = r.notification;
    if (this.ownershipLost || !this.ownershipOk()) {
      this.unprocessed(n, "OWNERSHIP_LOST", now);
      this.checkOwnership();
      return;
    }
    if (this.terminal || this.intakeStopped) {
      this.unprocessed(n, "INTAKE_STOPPED", now);
      return;
    }
    if (this.queueConfig === null) {
      if (this.outstanding >= this.limits.maxOutstandingResolutions) {
        this.unprocessed(n, "CAPACITY", now);
        this.terminate("PROCESSING_OVERFLOW", "OUTSTANDING_LIMIT");
        return;
      }
      this.dispatchToLedger(r.envelope, {
        frameSequence: n.frameSequence,
        notificationSequence: n.sequence,
        signature: n.signature,
        slot: n.slot,
        receivedAtMs: n.receivedAtMs,
        queuedAtMs: null,
        expiresAtMs: null,
        dequeuedAtMs: null,
        queued: false,
      });
      return;
    }
    const handoffNow = this.readNow();
    this.observe(handoffNow);
    if (this.ownershipLost || !this.ownershipOk()) {
      this.unprocessed(n, "OWNERSHIP_LOST", handoffNow);
      this.checkOwnership();
      return;
    }
    if (this.terminal || this.intakeStopped) {
      this.unprocessed(n, "INTAKE_STOPPED", handoffNow);
      return;
    }
    // Queue enabled: check head expiry before admitting or overtaking queued work.
    if (this.pendingQueue.length > 0 && handoffNow >= this.pendingQueue[0]!.expiresAtMs) {
      this.terminate("PROCESSING_OVERFLOW", "QUEUE_WAIT_TIMEOUT");
      this.unprocessed(n, "INTAKE_STOPPED", handoffNow);
      return;
    }
    // Existing queued work cannot be overtaken by new arrivals.
    if (this.pendingQueue.length > 0 || this.outstanding >= this.limits.maxOutstandingResolutions) {
      if (this.pendingQueue.length >= this.queueConfig.maxQueuedResolutions) {
        this.unprocessed(n, "CAPACITY", handoffNow);
        this.terminate("PROCESSING_OVERFLOW", "QUEUE_FULL");
        return;
      }
      const expiresAtMs = safeAdd(handoffNow, this.queueConfig.maxQueueWaitMs)!;
      const entry: QueuedResolutionEntry = {
        envelope: r.envelope,
        frameSequence: n.frameSequence,
        notificationSequence: n.sequence,
        signature: n.signature,
        slot: n.slot,
        receivedAtMs: n.receivedAtMs,
        queuedAtMs: handoffNow,
        expiresAtMs,
      };
      this.pendingQueue.push(entry);
      this.queueEnqueued = inc(this.queueEnqueued);
      if (this.pendingQueue.length > this.maxQueueDepthObserved) {
        this.maxQueueDepthObserved = this.pendingQueue.length;
      }
      this.recordTransition({
        kind: "ENQUEUED",
        atMs: handoffNow,
        frameSequence: n.frameSequence,
        notificationSequence: n.sequence,
        signature: n.signature,
        slot: n.slot,
        receivedAtMs: n.receivedAtMs,
        queuedAtMs: handoffNow,
        expiresAtMs,
        waitMs: 0,
        queueDepth: this.pendingQueue.length,
        disposition: null,
        outcome: null,
        reason: null,
        queued: true,
      });
      return;
    }
    this.directStarts = inc(this.directStarts);
    const ctx: DispatchedResolutionContext = {
      frameSequence: n.frameSequence,
      notificationSequence: n.sequence,
      signature: n.signature,
      slot: n.slot,
      receivedAtMs: n.receivedAtMs,
      queuedAtMs: null,
      expiresAtMs: null,
      dequeuedAtMs: null,
      queued: false,
    };
    this.recordTransition({
      kind: "DIRECT_ACCOUNT_START",
      atMs: handoffNow,
      frameSequence: n.frameSequence,
      notificationSequence: n.sequence,
      signature: n.signature,
      slot: n.slot,
      receivedAtMs: n.receivedAtMs,
      queuedAtMs: null,
      expiresAtMs: null,
      waitMs: null,
      queueDepth: 0,
      disposition: null,
      outcome: null,
      reason: null,
      queued: false,
    });
    this.dispatchToLedger(r.envelope, ctx);
  }

  private onAccountSettled(res: CpmmAccountResult, ctx: DispatchedResolutionContext): void {
    this.finishAccountOutcome(ctx, res);
  }

  private onAccountRejected(ctx: DispatchedResolutionContext): void {
    this.finishAccountOutcome(ctx);
  }

  private finishAccountOutcome(ctx: DispatchedResolutionContext, res?: CpmmAccountResult): void {
    if (this.settled) {
      this.late.accountSettlement = inc(this.late.accountSettlement);
      return;
    }
    this.guard(() => {
      // Overdue deadlines first: an expired drain (or abort bound) may settle the run, and then
      // this result is a late event rather than a credit.
      this.advance();
      if (this.settled) {
        this.late.accountSettlement = inc(this.late.accountSettlement);
        return;
      }
      // Read the clock before decrementing outstanding or appending the outcome transition so no
      // external clock callback can observe counters updated ahead of the transition log.
      const eventAt = this.queueConfig !== null ? this.readNow() : 0;
      if (
        this.queueConfig !== null &&
        this.drainStatus === "PENDING" &&
        this.deadlines !== null &&
        eventAt >= this.deadlines.drainDeadlineMs
      ) {
        this.advance();
      }
      if (this.settled) {
        this.late.accountSettlement = inc(this.late.accountSettlement);
        return;
      }
      this.outstanding--;
      const waitMs =
        ctx.queuedAtMs !== null && ctx.dequeuedAtMs !== null
          ? Math.max(0, ctx.dequeuedAtMs - ctx.queuedAtMs)
          : null;
      if (res !== undefined) {
        let disposition: CpmmAccountingDisposition | null = null;
        switch (res.status) {
          case "RECORDED": {
            this.settledCounts.recorded = inc(this.settledCounts.recorded);
            const rec = res.record;
            disposition = rec.disposition;
            this.events.recordsOwned = inc(this.events.recordsOwned);
            this.events.byDisposition[rec.disposition] = inc(
              this.events.byDisposition[rec.disposition],
            );
            this.events.total = inc(this.events.total, rec.ingestion.total);
            this.events.accepted = inc(this.events.accepted, rec.ingestion.accepted);
            this.events.rejected = inc(this.events.rejected, rec.ingestion.rejected);
            this.events.unattempted = inc(this.events.unattempted, rec.ingestion.unattempted);
            this.events.indeterminate = inc(this.events.indeterminate, rec.ingestion.indeterminate);
            break;
          }
          case "DUPLICATE":
            this.settledCounts.duplicate = inc(this.settledCounts.duplicate);
            break;
          case "INVALID":
            this.settledCounts.invalid = inc(this.settledCounts.invalid);
            break;
          default:
            this.settledCounts.capacityRefused = inc(this.settledCounts.capacityRefused);
        }
        if (this.queueConfig !== null) {
          this.recordTransition({
            kind: "ACCOUNT_SETTLED",
            atMs: eventAt,
            frameSequence: ctx.frameSequence,
            notificationSequence: ctx.notificationSequence,
            signature: ctx.signature,
            slot: ctx.slot,
            receivedAtMs: ctx.receivedAtMs,
            queuedAtMs: ctx.queuedAtMs,
            expiresAtMs: ctx.expiresAtMs,
            waitMs,
            queueDepth: this.pendingQueue.length,
            disposition,
            outcome: res.status,
            reason: null,
            queued: ctx.queued,
          });
        }
      } else {
        this.rejected = inc(this.rejected);
        this.uncertain("ACCOUNT_CALL_FAILED");
        if (this.queueConfig !== null) {
          this.recordTransition({
            kind: "ACCOUNT_REJECTED",
            atMs: eventAt,
            frameSequence: ctx.frameSequence,
            notificationSequence: ctx.notificationSequence,
            signature: ctx.signature,
            slot: ctx.slot,
            receivedAtMs: ctx.receivedAtMs,
            queuedAtMs: ctx.queuedAtMs,
            expiresAtMs: ctx.expiresAtMs,
            waitMs,
            queueDepth: this.pendingQueue.length,
            disposition: null,
            outcome: null,
            reason: null,
            queued: ctx.queued,
          });
        }
      }
      this.advance();
    });
  }

  private onControl(kind: "ping" | "pong", payload: unknown): void {
    if (this.intakeStopped) {
      this.controlFramesAfterIntake = inc(this.controlFramesAfterIntake);
      this.uncertain("FRAMES_AFTER_INTAKE");
      return;
    }
    // Count (reserve) before any copy or comparison.
    this.controlFrames = inc(this.controlFrames);
    if (kind === "ping") this.pingsReceived = inc(this.pingsReceived);
    else this.pongsReceived = inc(this.pongsReceived);
    if (this.controlFrames > this.limits.maxControlFrames) {
      this.terminate("CONTROL_FRAME_LIMIT", "INCOMING_CONTROL_FRAMES");
      this.advance();
      return;
    }
    const v = boundedControlPayload(payload, this.limits.maxControlPayloadBytes);
    if (v.kind !== "OK") {
      if (kind === "pong") this.pongsUnmatched = inc(this.pongsUnmatched);
      if (v.kind === "OVERSIZE") this.terminate("CONTROL_FRAME_LIMIT", "CONTROL_PAYLOAD_OVERSIZE");
      else this.terminate("TRANSPORT_ERROR", "CONTROL_PAYLOAD_INVALID");
      this.advance();
      return;
    }
    const now = this.readNow();
    if (kind === "pong") {
      if (
        this.outstandingPing !== null &&
        this.pongDeadline !== null &&
        now < this.pongDeadline &&
        equalBytes(this.outstandingPing, v.bytes)
      ) {
        this.pongsMatched = inc(this.pongsMatched);
        this.outstandingPing = null;
        this.pongDeadline = null;
      } else {
        this.pongsUnmatched = inc(this.pongsUnmatched);
      }
    } else if (this.admissible(now)) {
      if (this.pongReplies.reserved >= this.limits.maxPongReplies) {
        this.terminate("CONTROL_FRAME_LIMIT", "PONG_REPLY_LIMIT");
      } else {
        this.sendControl(this.pongReplies, "pong", v.bytes);
      }
    }
    this.advance();
  }

  // --- cleanup and settlement --------------------------------------------------------------------

  private beginCleanup(now: number): void {
    if (this.cleanupStatus !== "NOT_STARTED") return;
    this.cleanupStartedAt = now;
    const ceiling = this.deadlines?.runCeilingMs ?? now;
    const own = safeAdd(now, this.limits.cleanupTimeoutMs) ?? ceiling;
    this.cleanupDeadline = Math.min(own, Math.max(ceiling, now));
    const t = this.transport;
    if (!t) {
      this.cleanupStatus = "NOT_NEEDED";
      this.cleanupEndedAt = now;
      return;
    }
    if (!this.started) {
      if (this.callOut(() => t.dispose()).ok) {
        this.cleanupStatus = "DISPOSED_UNSTARTED";
      } else {
        this.cleanupStatus = "DISPOSE_FAILED";
        this.uncertain("CLEANUP_FAILED");
      }
      this.cleanupEndedAt = this.readNow();
      return;
    }
    if (this.closeObservedAt !== null) {
      this.cleanupStatus = "SETTLED";
      this.cleanupEndedAt = now;
      return;
    }
    // The state exists before close(), which may emit `close` synchronously.
    this.cleanupStatus = "PENDING";
    if (!this.callOut(() => t.close(1000)).ok) {
      // A known cleanup exception: recorded before settlement can happen, and never clean.
      this.closeThrew = true;
      this.uncertain("CLEANUP_FAILED");
    }
  }

  private forceTerminate(): void {
    if (this.cleanupStatus !== "PENDING" || this.terminateAttempted) return;
    this.terminateAttempted = true;
    const t = this.transport!;
    if (!this.callOut(() => t.terminate()).ok) {
      this.terminateThrew = true;
      this.uncertain("CLEANUP_FAILED");
    }
    if (this.cleanupStatus !== "PENDING") return;
    const rs = this.callOut(() => t.readyState);
    this.cleanupStatus = rs.ok && rs.value === 3 ? "SETTLED_AFTER_TERMINATE" : "FAILED_STILL_OPEN";
    this.cleanupEndedAt = this.readNow();
    if (this.cleanupStatus === "FAILED_STILL_OPEN") this.uncertain("CLEANUP_FAILED");
  }

  /**
   * Finalization, then the frozen report. While finalizing, re-entrant settlement and stepping are
   * refused (intake stays closed and nothing new is acquired), but callbacks are still the run's:
   * external code run by the final disposers is observed by fresh checks before the report is
   * frozen. Only callbacks after the freeze are late events.
   */
  private settle(): void {
    if (this.settled || this.finalizing) return;
    this.finalizing = true;
    if (this.cleanupStatus === "NOT_STARTED") this.cleanupStatus = "NOT_NEEDED";
    // External finalization: listener disposers may run arbitrary code synchronously.
    this.disposeAll(this.intakeDisposers);
    this.disposeAll(this.lifecycleDisposers);
    if (this.abortListener && this.signal) {
      this.signal.removeEventListener("abort", this.abortListener);
      this.abortListener = null;
    }
    if (this.wakeArmed) {
      this.wakeArmed = false;
      try {
        this.timers.clearTimeout(this.wakeHandle);
      } catch {
        // Counted as a late timer if it still fires.
      }
    }
    // Fresh checks after the external calls: clock, ownership, session stop and cancellation.
    // The first terminal cause is kept; later blocking changes become uncertainty.
    this.observe(this.readNow());
    for (const a of [this.subscribe, this.unsubscribe]) {
      if (a.local === "PENDING") {
        a.local = "UNRESOLVED";
        this.uncertain("LOCAL_COMPLETION_UNRESOLVED");
      }
    }
    for (const c of [this.pings, this.pongReplies]) {
      if (c.pending > 0) {
        c.unresolved = inc(c.unresolved, c.pending);
        c.pending = 0;
        this.uncertain("LOCAL_COMPLETION_UNRESOLVED");
      }
    }
    // Evidence read after the final checks, so the report agrees with them.
    let collectorReport: CpmmCollectionEpochReport | null = null;
    if (this.collectorOpened) {
      try {
        collectorReport = this.collector.epochReport(this.epoch);
      } catch {
        collectorReport = null;
      }
    }
    // The actual settlement instant, read after the finalization bookkeeping above.
    this.settledAt = this.readNow();
    if (this.pendingQueue.length > 0) {
      this.abandonQueue("QUEUE_ABORTED", this.settledAt);
    }
    if (this.deadlines !== null && this.settledAt > this.deadlines.runCeilingMs) {
      this.uncertain("DEADLINE_OVERRUN");
    }
    // Frozen from here on: anything invoked later is a late event.
    this.settled = true;
    this.finalizing = false;
    const report = this.buildReport(collectorReport);
    this.finalReport = report;
    // Release heavy run state; the session keeps only the holder and the late counters.
    this.holder.run = null;
    this.transport = null;
    this.retained = [];
    this.pendingQueue = [];
    this.queueTransitions = [];
    this.subscribeText = "";
    this.outstandingPing = null;
    const resolve = this.resolveRun;
    this.resolveRun = null;
    resolve?.(report);
  }

  private buildReport(collector: CpmmCollectionEpochReport | null): CpmmConnectionRunReport {
    const attempt = (a: AttemptState): CpmmOwnerAttempt => ({
      prepared: a.prepared,
      reservedAtMs: a.reservedAtMs,
      local: a.local === "PENDING" ? "UNRESOLVED" : a.local,
      localAtMs: a.localAtMs,
      observed: a.observed,
    });
    const control = (c: ControlState): CpmmControlAttempts => ({
      reserved: c.reserved,
      threw: c.threw,
      completed: c.completed,
      failed: c.failed,
      unresolved: c.unresolved,
    });
    const terminal = this.terminal ?? {
      cause: "OWNER_INTERNAL_ERROR" as const,
      code: "NO_TERMINAL",
      phase: this.phase,
      atMs: this.settledAt,
    };
    const drain = this.drainStatus === "PENDING" ? ("ABORTED" as const) : this.drainStatus;
    const cleanupStatus: CpmmOwnerCleanupStatus =
      this.cleanupStatus === "NOT_STARTED"
        ? "NOT_NEEDED"
        : this.cleanupStatus === "PENDING"
          ? "FAILED_STILL_OPEN"
          : this.cleanupStatus;
    const subscribe = attempt(this.subscribe);
    const unsubscribe = attempt(this.unsubscribe);
    const pings = control(this.pings);
    const pongReplies = control(this.pongReplies);
    const unprocessedTotal =
      this.unprocCapacity +
      this.unprocIntake +
      this.unprocOwnership +
      this.unprocQueueTimeout +
      this.unprocQueueAborted +
      this.unprocQueueDrainExpired;
    const clean =
      terminal.cause === "OBSERVATION_COMPLETED" &&
      this.intakeTrigger === "UNSUBSCRIBE_RESPONSE" &&
      unsubscribe.observed === "ACKNOWLEDGED" &&
      this.collectorClose.status === "CLOSED" &&
      collector !== null &&
      (this.windowScoped
        ? collector.operationalCollectionClean === true
        : collector.collectionClean) &&
      subscribe.local === "COMPLETED" &&
      unsubscribe.local === "COMPLETED" &&
      pings.completed === pings.reserved &&
      pongReplies.completed === pongReplies.reserved &&
      this.pongsMatched === pings.reserved &&
      this.pongsUnmatched === 0 &&
      this.duplicateCompletions === 0 &&
      drain === "COMPLETED" &&
      unprocessedTotal === 0 &&
      this.threw === 0 &&
      this.rejected === 0 &&
      this.outstanding === 0 &&
      this.pendingQueue.length === 0 &&
      cleanupStatus === "SETTLED" &&
      this.collectorIntact &&
      this.ledgerEpochIntact &&
      this.ledgerExternal === 0 &&
      this.ledgerConsistent &&
      this.eventsBeforeStart === 0 &&
      this.framesAfterIntake === 0 &&
      this.controlFramesAfterIntake === 0 &&
      this.disposeFailures === 0 &&
      this.cancellation.requestedAtMs === null &&
      !this.sessionStopSeen &&
      this.uncertainties.length === 0;
    return deepFreeze({
      binding: { ...this.binding },
      epoch: this.epoch,
      deadlines: this.deadlines ? { ...this.deadlines } : null,
      settledAtMs: this.settledAt,
      terminal: { ...terminal },
      uncertainties: [...this.uncertainties],
      intake: {
        stoppedAtMs: this.intakeStoppedAt,
        trigger: this.intakeTrigger,
        framesAfterIntake: this.framesAfterIntake,
        controlFramesAfterIntake: this.controlFramesAfterIntake,
      },
      transport: {
        constructed: this.transportConstructed,
        started: this.started,
        openedAtMs: this.openedAtMs,
        eventsBeforeStart: this.eventsBeforeStart,
        disposeFailures: this.disposeFailures,
      },
      outgoing: {
        subscribe,
        unsubscribe,
        applicationFramesReserved: this.appReserved,
        pings,
        pongReplies,
        pongsMatched: this.pongsMatched,
        pongsUnmatched: this.pongsUnmatched,
        duplicateCompletions: this.duplicateCompletions,
      },
      incoming: {
        messageEvents: this.messageEvents,
        passedToCollector: this.passed,
        messagesBeforeStart: this.messagesBeforeStart,
        pingsReceived: this.pingsReceived,
        pongsReceived: this.pongsReceived,
        controlFrames: this.controlFrames,
      },
      handoff: {
        envelopesAccepted: this.envelopes,
        unprocessed: {
          capacity: this.unprocCapacity,
          intakeStopped: this.unprocIntake,
          ownershipLost: this.unprocOwnership,
          retained: [...this.retained],
          dropped: this.dropped,
        },
        accountAttempts: this.attempts,
        accountThrew: this.threw,
        accountRejected: this.rejected,
        settled: { ...this.settledCounts },
        outstandingAtSettlement: this.outstanding,
        ...(this.queueConfig === null
          ? {}
          : {
              queue: {
                enabled: true as const,
                limits: { ...this.queueConfig },
                enqueued: this.queueEnqueued,
                directStarts: this.directStarts,
                dequeued: this.queueDequeued,
                maxDepthObserved: this.maxQueueDepthObserved,
                maxWaitMsObserved: this.maxQueueWaitMsObserved,
                pendingAtSettlement: this.pendingQueue.length,
                unprocessed: {
                  queueTimeout: this.unprocQueueTimeout,
                  queueAborted: this.unprocQueueAborted,
                  queueDrainExpired: this.unprocQueueDrainExpired,
                },
                transitionsObserved: this.queueTransitionSeq,
                transitionsRetainedCount: this.queueTransitions.length,
                transitionsDropped: this.queueTransitionsDropped,
                transitionsComplete: this.queueTransitionsDropped === 0,
                frontierComplete:
                  this.queueTransitionsDropped === 0 &&
                  this.dropped === 0 &&
                  !this.clockInvalid &&
                  !this.clockRegressed &&
                  this.collectorIntact &&
                  this.ledgerEpochIntact,
                transitions: [...this.queueTransitions],
              },
            }),
      },
      events: {
        recordsOwned: this.events.recordsOwned,
        byDisposition: { ...this.events.byDisposition },
        total: this.events.total,
        accepted: this.events.accepted,
        rejected: this.events.rejected,
        unattempted: this.events.unattempted,
        indeterminate: this.events.indeterminate,
      },
      ownership: {
        collectorIntact: this.collectorIntact,
        ledgerEpochIntact: this.ledgerEpochIntact,
        ledgerExternalOccurrences: this.ledgerExternal,
        ledgerCountersConsistent: this.ledgerConsistent,
      },
      collector,
      collectorClose: { ...this.collectorClose },
      drain: { status: drain, outstandingAtDeadline: this.outstandingAtDeadline },
      cleanup: {
        status: cleanupStatus,
        startedAtMs: this.cleanupStartedAt,
        deadlineMs: this.cleanupDeadline,
        endedAtMs: this.cleanupEndedAt,
        closeThrew: this.closeThrew,
        terminateAttempted: this.terminateAttempted,
        terminateThrew: this.terminateThrew,
        closeCode: this.closeCode,
        closeObservedAtMs: this.closeObservedAt,
      },
      cancellation: { ...this.cancellation },
      sessionStopObserved: this.sessionStopSeen,
      connectionRunClean: clean,
      notificationCompletenessEstablished: false,
      quietWindowEstablished: false,
      qualificationEligible: false,
      replayableCaptureEstablished: false,
      ledgerAccountingAssessed: false,
    });
  }
}
