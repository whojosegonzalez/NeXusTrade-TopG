/**
 * V5 history retrieval (contract docs/research-planning/cpmm-v5-history-retrieval-step8-contract.md
 * §3, §4, §6, §8.4): the history set from the bootstrap page, the dispatch budget `H`, tracker-idle
 * first selection, the stop after the `H`-th charged dispatch, the close and the attempt log.
 *
 * Offline and report-only. History calls `session.dispatch` directly with its own purpose: it never
 * goes through the transaction adapter, the resolution ledger or the rolling flow tracker, and none
 * of them is imported here. Nothing here moves `D`, `W`, Q or any eligibility decision.
 */
import {
  CPMM_TX_PURPOSE,
  cpmmGetTransactionRequestBody,
  type CpmmMaxSupportedTransactionVersion,
} from "./RaydiumCpmmTransactionSourceAdapter.js";
import type {
  PaperRequestExchange,
  PaperRequestExchangeEvidence,
  PaperRequestLedgerEntry,
  PaperRequestSession,
  PaperRequestSessionTimers,
} from "./PaperRequestSession.js";

export const CPMM_HISTORY_RETRIEVAL_PURPOSE = "CPMM_HISTORY_GET_TRANSACTION" as const;

/** Contract §9: every history constant, as the frozen V5 profile's `history` member holds them. */
export interface CpmmHistoryRetrievalLimits {
  readonly maxDispatches: number;
  readonly selectionLookbackMs: number;
  readonly requestTimeoutMs: number;
  readonly dispatchEndBeforeEnumerationMs: number;
  readonly close: "AT_ENUMERATION_START";
  readonly maxOutstanding: 1;
  readonly selectOnlyWhenTrackerIdle: true;
  readonly skipWithUsableTrackerEvidence: true;
  readonly retryCompletedTrackerFailures: true;
  readonly revisitSkipped: false;
  readonly returnUnusedToTracker: false;
  readonly purpose: typeof CPMM_HISTORY_RETRIEVAL_PURPOSE;
}

export const CPMM_HISTORY_RETRIEVAL_LIMIT_KEYS = Object.freeze([
  "maxDispatches",
  "selectionLookbackMs",
  "requestTimeoutMs",
  "dispatchEndBeforeEnumerationMs",
  "close",
  "maxOutstanding",
  "selectOnlyWhenTrackerIdle",
  "skipWithUsableTrackerEvidence",
  "retryCompletedTrackerFailures",
  "revisitSkipped",
  "returnUnusedToTracker",
  "purpose",
] as const);

/** IR-3: the idle poll interval while history waits for the tracker (`decisionPollMs`). */
export const CPMM_HISTORY_IDLE_POLL_MS = 100;

// ---------------------------------------------------------------------------------------------
// The history set (contract §3): pure, shared by the scheduler and the verifier
// ---------------------------------------------------------------------------------------------

export interface CpmmHistoryPageRecord {
  readonly signature: string;
  readonly slot: number;
  readonly blockTime: number | null;
  readonly err: unknown;
}

export interface CpmmHistorySetEntry {
  /** 1 is the newest eligible record. */
  readonly rank: number;
  readonly signature: string;
  readonly slot: number;
  readonly blockTimeSec: number | null;
}

export interface CpmmHistorySet {
  readonly bootstrapCompletedAtMs: number;
  /** `bootstrapCompletedAtMs − selectionLookbackMs`. */
  readonly lookbackStartMs: number;
  readonly eligible: readonly CpmmHistorySetEntry[];
  readonly excluded: readonly {
    readonly signature: string;
    readonly reason: "FAILED" | "OLDER_THAN_LOOKBACK";
  }[];
  /** `min(maxDispatches, eligible.length)`. */
  readonly H: number;
}

/**
 * Contract §3: the page's records newest first, down to (not including) the first record whose
 * known block time is earlier than the lookback start; failed records are never eligible; a null
 * block time above that point is included. Pure; never throws for valid input.
 */
export function cpmmHistoryRetrievalSet(
  records: readonly CpmmHistoryPageRecord[],
  bootstrapCompletedAtMs: number,
  limits: Pick<CpmmHistoryRetrievalLimits, "maxDispatches" | "selectionLookbackMs">,
): CpmmHistorySet {
  const lookbackStartMs = bootstrapCompletedAtMs - limits.selectionLookbackMs;
  const eligible: CpmmHistorySetEntry[] = [];
  const excluded: { signature: string; reason: "FAILED" | "OLDER_THAN_LOOKBACK" }[] = [];
  let older = false;
  for (const r of records) {
    if (!older && r.blockTime !== null && r.blockTime * 1000 < lookbackStartMs) older = true;
    if (older) excluded.push({ signature: r.signature, reason: "OLDER_THAN_LOOKBACK" });
    else if (r.err !== null && r.err !== undefined) {
      excluded.push({ signature: r.signature, reason: "FAILED" });
    } else {
      eligible.push({
        rank: eligible.length + 1,
        signature: r.signature,
        slot: r.slot,
        blockTimeSec: r.blockTime,
      });
    }
  }
  return deepFreeze({
    bootstrapCompletedAtMs,
    lookbackStartMs,
    eligible,
    excluded,
    H: Math.min(limits.maxDispatches, eligible.length),
  });
}

// ---------------------------------------------------------------------------------------------
// A getTransaction response, read the same way by the scheduler and the verifier
// ---------------------------------------------------------------------------------------------

export type CpmmTransactionResponseView =
  | { readonly kind: "TRANSACTION"; readonly signature: string | null }
  | { readonly kind: "NULL_RESULT" }
  | { readonly kind: "RPC_ERROR" }
  | { readonly kind: "MALFORMED" };

/**
 * A complete HTTP 200 JSON-RPC body: a transaction result (with its first signature, or null when
 * it has none), a null result, an error object, or malformed (including a different id).
 */
export function cpmmTransactionResponseView(
  body: string,
  jsonRpcId: number | string | null,
): CpmmTransactionResponseView {
  let m: unknown;
  try {
    m = JSON.parse(body);
  } catch {
    return { kind: "MALFORMED" };
  }
  if (!isRec(m) || m.jsonrpc !== "2.0" || m.id !== jsonRpcId) return { kind: "MALFORMED" };
  const hasError = Object.prototype.hasOwnProperty.call(m, "error");
  const hasResult = Object.prototype.hasOwnProperty.call(m, "result");
  if (hasError === hasResult) return { kind: "MALFORMED" };
  if (hasError) return isRec(m.error) ? { kind: "RPC_ERROR" } : { kind: "MALFORMED" };
  if (m.result === null) return { kind: "NULL_RESULT" };
  if (!isRec(m.result)) return { kind: "MALFORMED" };
  const tx = m.result.transaction;
  const sigs = isRec(tx) ? tx.signatures : undefined;
  const first = Array.isArray(sigs) ? (sigs[0] as unknown) : undefined;
  return { kind: "TRANSACTION", signature: typeof first === "string" ? first : null };
}

/** Usable evidence (contract §4.2): a successful, complete, signature-matched exchange. */
export function cpmmTransactionExchangeUsable(
  entry: PaperRequestLedgerEntry,
  bodyState: string,
  body: Uint8Array | null,
): boolean {
  if (
    entry.httpStatus !== 200 ||
    !entry.bodyComplete ||
    entry.error !== null ||
    entry.completedAtMs === null ||
    bodyState !== "COMPLETE" ||
    body === null
  ) {
    return false;
  }
  const v = cpmmTransactionResponseView(Buffer.from(body).toString("utf8"), entry.jsonRpcId);
  return v.kind === "TRANSACTION" && v.signature === entry.requestedIdentity;
}

// ---------------------------------------------------------------------------------------------
// The scheduler
// ---------------------------------------------------------------------------------------------

export type CpmmHistoryClassification =
  | "HISTORY_COVERED"
  | "HISTORY_TRACKER_RESERVED"
  | "HISTORY_CAP"
  | "HISTORY_NOT_REACHED";

export type CpmmHistoryAttemptKind = "YIELD" | "SKIP" | "ENTER" | "DISPATCHED" | "REFUSED";

export interface CpmmHistoryAttempt {
  readonly n: number;
  readonly kind: CpmmHistoryAttemptKind;
  /** Host-recorded, from the session clock. */
  readonly atMs: number | null;
  readonly rank: number;
  readonly signature: string;
  readonly reason: string | null;
  readonly seq: number | null;
}

export interface CpmmHistoryDispatchRecord {
  readonly rank: number;
  readonly signature: string;
  readonly seq: number;
  readonly jsonRpcId: number;
  readonly dispatchedAtMs: number;
}

export interface CpmmHistoryCapturedExchange {
  readonly entry: PaperRequestLedgerEntry;
  readonly requestBody: string | null;
  readonly bodyState: "COMPLETE" | "PARTIAL_OVERFLOW" | "NOT_READ";
  readonly body: Buffer | null;
}

/** What the tracker exposes to history: read-only snapshots, never the mutable owner or ledger. */
export interface CpmmHistoryTrackerView {
  readonly ownerStatus: () => { readonly activeOutstanding: number; readonly queued: number };
  /** The resolution ledger's records (signature and disposition only are read). */
  readonly records: () => readonly { readonly signature: string; readonly disposition: string }[];
}

export interface CpmmHistorySchedulerOptions {
  readonly session: PaperRequestSession;
  readonly rpcUrl: string;
  readonly timers: PaperRequestSessionTimers;
  readonly limits: CpmmHistoryRetrievalLimits;
  readonly set: CpmmHistorySet;
  /** The configured adapter capacity (`22` under V5); the tracker gets `total − H`. */
  readonly trackerCapacityTotal: number;
  readonly maxSupportedTransactionVersion: CpmmMaxSupportedTransactionVersion;
  readonly bootstrapSeq: number;
}

export interface CpmmHistorySchedulerCounters {
  readonly H: number;
  readonly dispatched: number;
  readonly complete: number;
  readonly inFlight: number;
  readonly skipped: number;
  readonly yielded: number;
  readonly refusedByReason: Readonly<Record<string, number>>;
}

export class CpmmHistoryRetrievalScheduler {
  public readonly H: number;
  public readonly trackerCapacity: number;
  private readonly o: CpmmHistorySchedulerOptions;
  private readonly closeController = new AbortController();
  private tracker: CpmmHistoryTrackerView | null = null;
  private tAckMs: number | null = null;
  private enumerationAtMs: number | null = null;
  private dispatchEndMs: number | null = null;
  private closed = false;
  private closeInfo: { atMs: number | null; cause: string } | null = null;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private pollHandle: unknown = null;
  private readonly attempts: CpmmHistoryAttempt[] = [];
  private readonly dispatched: CpmmHistoryDispatchRecord[] = [];
  private readonly classifications: {
    rank: number;
    signature: string;
    classification: CpmmHistoryClassification;
    atMs: number | null;
    phase: "RUN" | "CLOSE";
  }[] = [];
  private readonly usable = new Map<string, number>();
  private readonly captures = new Map<number, CpmmHistoryCapturedExchange>();
  private readonly observerFailures: string[] = [];
  private readonly refusedByReason: Record<string, number> = {};

  constructor(options: CpmmHistorySchedulerOptions) {
    this.o = options;
    this.H = options.set.H;
    this.trackerCapacity = options.trackerCapacityTotal - options.set.H;
  }

  /** The adapter capacity for the epoch (S2): `22 − H`, fixed before the adapter exists. */
  public capacity(): number {
    return this.trackerCapacity;
  }

  /** IR-3: every lane completion. Tracker evidence by signature; history exchanges by seq. */
  public observe(e: PaperRequestExchangeEvidence): void {
    const entry = e.entry;
    if (entry.purpose === CPMM_TX_PURPOSE) {
      if (
        !this.usable.has(entry.requestedIdentity) &&
        cpmmTransactionExchangeUsable(entry, e.bodyState, e.body)
      ) {
        this.usable.set(entry.requestedIdentity, entry.completedAtMs!);
      }
    } else if (entry.purpose === CPMM_HISTORY_RETRIEVAL_PURPOSE) {
      if (this.captures.has(entry.seq)) this.observerFailures.push(`DUPLICATE_SEQ:${entry.seq}`);
      else if (!this.dispatched.some((d) => d.seq === entry.seq)) {
        this.observerFailures.push(`UNKNOWN_SEQ:${entry.seq}`);
      } else {
        this.captures.set(entry.seq, {
          entry: { ...entry },
          requestBody: e.requestBody,
          bodyState: e.bodyState,
          body: e.body === null ? null : Buffer.from(e.body),
        });
      }
    }
    this.wake?.();
  }

  /** Starts history at `tAck` (contract §4.1); not awaited. Called at most once. */
  public start(at: {
    readonly tAckMs: number;
    readonly enumerationAtMs: number;
    readonly tracker: CpmmHistoryTrackerView;
  }): void {
    if (this.loop !== null || this.closed) return;
    this.tAckMs = at.tAckMs;
    this.enumerationAtMs = at.enumerationAtMs;
    this.dispatchEndMs = at.enumerationAtMs - this.o.limits.dispatchEndBeforeEnumerationMs;
    this.tracker = at.tracker;
    this.loop = this.run().catch(() => {
      this.observerFailures.push("LOOP_THREW");
    });
  }

  /** Settles when the selection loop has ended (immediately when it never started). */
  public settled(): Promise<void> {
    return this.loop ?? Promise.resolve();
  }

  public isClosed(): boolean {
    return this.closed;
  }

  /**
   * Contract §6: synchronous. A queued request is refused at the head (not charged), an in-flight
   * one is aborted (charged); then every eligible signature not dispatched and not skipped during
   * the run gets its final classification, first match.
   */
  public close(cause: string): void {
    if (this.closed) return;
    this.closed = true;
    const C = this.now();
    this.closeInfo = { atMs: C, cause };
    this.closeController.abort();
    this.stopWaiting();
    const done = new Set([
      ...this.dispatched.map((d) => d.signature),
      ...this.classifications.map((c) => c.signature),
    ]);
    for (const s of this.o.set.eligible) {
      if (done.has(s.signature)) continue;
      const classification: CpmmHistoryClassification = this.usable.has(s.signature)
        ? "HISTORY_COVERED"
        : this.trackerPending(s.signature)
          ? "HISTORY_TRACKER_RESERVED"
          : this.dispatched.length >= this.H
            ? "HISTORY_CAP"
            : "HISTORY_NOT_REACHED";
      this.classifications.push({
        rank: s.rank,
        signature: s.signature,
        classification,
        atMs: C,
        phase: "CLOSE",
      });
    }
  }

  /** IR-6: the history counters at `D` (records only; never part of readiness). */
  public counters(): CpmmHistorySchedulerCounters {
    const complete = this.dispatched.filter(
      (d) => this.captures.get(d.seq)?.entry.completedAtMs != null,
    ).length;
    return {
      H: this.H,
      dispatched: this.dispatched.length,
      complete,
      inFlight: this.dispatched.length - complete,
      skipped: this.classifications.filter((c) => c.phase === "RUN").length,
      yielded: this.attempts.filter((a) => a.kind === "YIELD").length,
      refusedByReason: { ...this.refusedByReason },
    };
  }

  /** The history exchanges captured by the observer, in dispatch order. */
  public capturedExchanges(): readonly CpmmHistoryCapturedExchange[] {
    return this.dispatched
      .map((d) => this.captures.get(d.seq))
      .filter((x): x is CpmmHistoryCapturedExchange => x !== undefined);
  }

  /** The scheduler record (`history-scheduler.json`, contract §8.4), plain data. */
  public record(): Record<string, unknown> {
    return JSON.parse(
      JSON.stringify({
        kind: "CPMM_HISTORY_SCHEDULER_RECORD",
        version: 1,
        limits: this.o.limits,
        H: this.H,
        trackerCapacity: this.trackerCapacity,
        trackerCapacityTotal: this.o.trackerCapacityTotal,
        bootstrap: {
          seq: this.o.bootstrapSeq,
          completedAtMs: this.o.set.bootstrapCompletedAtMs,
          lookbackStartMs: this.o.set.lookbackStartMs,
        },
        eligible: this.o.set.eligible,
        excluded: this.o.set.excluded,
        tAckMs: this.tAckMs,
        enumerationAtMs: this.enumerationAtMs,
        historyDispatchEndMs: this.dispatchEndMs,
        close: this.closeInfo,
        attempts: this.attempts,
        dispatched: this.dispatched,
        classifications: this.classifications,
        observerFailures: this.observerFailures,
      }),
    ) as Record<string, unknown>;
  }

  // --- private ---------------------------------------------------------------------------------

  private now(): number | null {
    try {
      const t = this.o.session.now();
      return Number.isSafeInteger(t) ? t : null;
    } catch {
      return null;
    }
  }

  private trackerIdle(): boolean {
    if (this.tracker === null) return false;
    try {
      const s = this.tracker.ownerStatus();
      return s.activeOutstanding === 0 && s.queued === 0;
    } catch {
      return false;
    }
  }

  private trackerPending(signature: string): boolean {
    if (this.tracker === null) return false;
    try {
      return this.tracker
        .records()
        .some((r) => r.signature === signature && r.disposition === "PENDING");
    } catch {
      return false;
    }
  }

  private log(
    kind: CpmmHistoryAttemptKind,
    head: CpmmHistorySetEntry,
    reason: string | null = null,
    seq: number | null = null,
  ): void {
    this.attempts.push({
      n: this.attempts.length + 1,
      kind,
      atMs: this.now(),
      rank: head.rank,
      signature: head.signature,
      reason,
      seq,
    });
  }

  private stopWaiting(): void {
    if (this.pollHandle !== null) {
      try {
        this.o.timers.clearTimeout(this.pollHandle);
      } catch {
        // The wait ends either way.
      }
      this.pollHandle = null;
    }
    this.wake?.();
  }

  /** IR-3: resolves true once the tracker is idle, false at the close. */
  private waitIdle(): Promise<boolean> {
    return new Promise((resolve) => {
      let finished = false;
      const finish = (v: boolean) => {
        if (finished) return;
        finished = true;
        this.wake = null;
        if (this.pollHandle !== null) {
          try {
            this.o.timers.clearTimeout(this.pollHandle);
          } catch {
            // Nothing else holds the timer.
          }
          this.pollHandle = null;
        }
        resolve(v);
      };
      const check = (): void => {
        if (this.closed) return finish(false);
        if (this.trackerIdle()) return finish(true);
      };
      const poll = (): void => {
        this.pollHandle = null;
        check();
        if (finished) return;
        try {
          this.pollHandle = this.o.timers.setTimeout(poll, CPMM_HISTORY_IDLE_POLL_MS);
        } catch {
          finish(false);
        }
      };
      this.wake = check;
      poll();
    });
  }

  private async run(): Promise<void> {
    const eligible = this.o.set.eligible;
    let i = 0;
    while (!this.closed && this.dispatched.length < this.H && i < eligible.length) {
      const head = eligible[i]!;
      if (!this.trackerIdle()) {
        this.log("YIELD", head, "HISTORY_YIELDED");
        if (!(await this.waitIdle())) break;
      }
      if (this.closed) break;
      const t = this.now();
      if (t === null || t >= this.dispatchEndMs!) {
        this.log("REFUSED", head, "HISTORY_CLOSED");
        this.count("HISTORY_CLOSED");
        break;
      }
      if (this.usable.has(head.signature)) {
        this.skip(head);
        i++;
        continue;
      }
      this.log("ENTER", head);
      const x = await this.dispatchOne(head);
      if (x.dispatched) {
        i++;
        continue;
      }
      const reason =
        x.error === "DISPATCH_WINDOW_CLOSED"
          ? "HISTORY_DISPATCH_WINDOW_CLOSED"
          : (x.error ?? "UNKNOWN");
      this.count(reason);
      if (reason === "HISTORY_YIELDED") {
        this.log("YIELD", head, reason);
        if (!(await this.waitIdle())) break;
        continue;
      }
      if (reason === "HISTORY_COVERED") {
        this.skip(head);
        i++;
        continue;
      }
      this.log("REFUSED", head, reason);
      break;
    }
  }

  private skip(head: CpmmHistorySetEntry): void {
    this.log("SKIP", head, "HISTORY_COVERED");
    this.classifications.push({
      rank: head.rank,
      signature: head.signature,
      classification: "HISTORY_COVERED",
      atMs: this.now(),
      phase: "RUN",
    });
  }

  private count(reason: string): void {
    this.refusedByReason[reason] = (this.refusedByReason[reason] ?? 0) + 1;
  }

  private async dispatchOne(head: CpmmHistorySetEntry): Promise<PaperRequestExchange> {
    const s = this.o.session;
    const id = s.nextJsonRpcId();
    const signal = this.closeController.signal;
    try {
      return await s.dispatch({
        lane: "SOLANA_RPC",
        owner: "FLOW",
        purpose: CPMM_HISTORY_RETRIEVAL_PURPOSE,
        requestedIdentity: head.signature,
        url: this.o.rpcUrl,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: cpmmGetTransactionRequestBody(
          head.signature,
          id,
          this.o.maxSupportedTransactionVersion,
        ),
        jsonRpcId: id,
        // Contract §4.1, condition 4 first: the tracker idle, then the window, then the evidence.
        refusal: () => {
          if (!this.trackerIdle()) return "HISTORY_YIELDED";
          if (this.closed) return "HISTORY_CLOSED";
          const t = this.now();
          if (t === null || t < this.tAckMs!) return "HISTORY_NOT_STARTED";
          if (t >= this.dispatchEndMs!) return "HISTORY_CLOSED";
          if (this.usable.has(head.signature)) return "HISTORY_COVERED";
          return null;
        },
        waitSignals: [signal],
        linkSignals: () => [signal],
        onDispatched: (entry) => {
          this.dispatched.push({
            rank: head.rank,
            signature: head.signature,
            seq: entry.seq,
            jsonRpcId: id,
            dispatchedAtMs: entry.dispatchedAtMs,
          });
          this.attempts.push({
            n: this.attempts.length + 1,
            kind: "DISPATCHED",
            atMs: entry.dispatchedAtMs,
            rank: head.rank,
            signature: head.signature,
            reason: null,
            seq: entry.seq,
          });
        },
        timeoutMs: this.o.limits.requestTimeoutMs,
        // Contract §4.3: judged at the dispatch timestamp, before charging.
        dispatchNotBeforeMs: this.tAckMs!,
        dispatchBeforeMs: this.dispatchEndMs!,
      });
    } catch {
      return { dispatched: false, ok: false, bodyComplete: false, error: "DISPATCH_THREW" };
    }
  }
}

function isRec(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function deepFreeze<T>(v: T): T {
  if (typeof v === "object" && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}
