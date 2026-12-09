/**
 * V5 paired harness (implementation plan S8; contract §5.2, §10 "Lab shapes under revision 5.2").
 * The timing labs' shapes (C7–C10), moved inside revision 5.2's dispatch window, run twice on the
 * real session with virtual time: V4 (the tracker and the enumeration only) and V5 (plus the
 * history scheduler). Late callbacks and a shared host pause are injected one cause at a time.
 *
 * Each V5 run is also verified by the history verifier over its own session ledger, so the report
 * fields are checked on real ledgers. **Paired differences are lab results asserted here only;**
 * the report carries observations, never a paired difference, and attribution stays
 * `NOT_ESTABLISHED`. Offline: a fake transport, injected clock and timers, no network.
 */
import { describe, expect, it } from "vitest";

import {
  CPMM_HISTORY_RETRIEVAL_PURPOSE,
  CpmmHistoryRetrievalScheduler,
  cpmmHistoryRetrievalSet,
  type CpmmHistoryPageRecord,
} from "../candidate-scanner/CpmmHistoryRetrievalScheduler.js";
import {
  PAPER_REQUEST_LANES,
  PaperRequestSession,
  type PaperRequestLedgerEntry,
  type PaperRequestSessionLimits,
} from "../candidate-scanner/PaperRequestSession.js";
import {
  CPMM_TX_PURPOSE,
  cpmmGetTransactionRequestBody,
} from "../candidate-scanner/RaydiumCpmmTransactionSourceAdapter.js";
import {
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5 as V5,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL as LABEL,
} from "./cpmm-active-window-composition.js";
import { cpmmActiveWindowProfileSha256 } from "./cpmm-active-window-result-evidence.js";
import {
  CPMM_HISTORY_TRANSACTION_VERSION,
  verifyCpmmHistoryRetrieval,
  type CpmmSealedTrackerResponse,
  type CpmmHistoryRetrievalVerification,
  type CpmmHistoryRetrievalVerificationInput,
} from "./cpmm-history-retrieval-verification.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>;
const T0 = 1_794_829_400_000;
const T_ACK = T0 + 1_000;
const E = T_ACK + 65_000;
const END = E - V5.history.dispatchEndBeforeEnumerationMs;
const PACING = V5.session.lanes.SOLANA_RPC.pacingMs;
const S_SCHED = "a".repeat(64);

/** Virtual time with injected callback lateness (by armed delay and due time) and a host pause. */
function virtualTime(late: (ms: number, dueAt: number) => number) {
  let now = T0;
  let seq = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  const add = (at: number, fn: () => void) => {
    const id = ++seq;
    queue.set(id, { at, fn });
    return id;
  };
  const settle = async () => {
    for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r));
  };
  return {
    clock: () => now,
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const due = now + Math.max(0, ms);
        return add(due + late(ms, due), fn);
      },
      clearTimeout: (h: unknown) => {
        queue.delete(h as number);
      },
    },
    later: (ms: number, fn: () => void) => add(now + ms, fn),
    at: (t: number, fn: () => void) => add(t, fn),
    cancel: (id: number) => queue.delete(id),
    now: () => now,
    /** The host blocks synchronously: the clock moves, nothing else runs. */
    pause: (ms: number) => {
      now += ms;
    },
    async advanceTo(target: number) {
      for (;;) {
        await settle();
        let next: [number, { at: number; fn: () => void }] | null = null;
        for (const e of queue) {
          if (e[1].at > target) continue;
          if (next === null || e[1].at < next[1].at || (e[1].at === next[1].at && e[0] < next[0]))
            next = e;
        }
        if (next === null) break;
        queue.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].fn();
      }
      now = Math.max(now, target);
      await settle();
    },
  };
}

interface Reply {
  readonly delay: number | null;
  /** A failed response: a complete HTTP 200 carrying a JSON-RPC error. */
  readonly rpcError?: boolean;
}
interface Shape {
  /** Eligible history signatures on the bootstrap page. */
  readonly page: number;
  readonly history?: Reply;
  /** The tracker reports itself busy (no lane use) until this time, delaying history's start. */
  readonly ownerBusyUntil?: number;
  /**
   * Tracker notifications (absolute virtual time) and their response delays; `settleAfterMs`
   * keeps the owner settling the account that long after the HTTP response, with the resolution
   * record still `PENDING`. `signature` (default `TRACKED_n`) may name a history signature.
   */
  readonly notifications: readonly {
    at: number;
    reply: Reply;
    signature?: string;
    pauseAfterMs?: number;
    settleAfterMs?: number;
  }[];
  /** Lateness added to a callback armed with this delay and due at this time. */
  readonly late?: (ms: number, dueAt: number) => number;
}

function limits(): PaperRequestSessionLimits {
  const lanes: Record<string, unknown> = {};
  for (const lane of PAPER_REQUEST_LANES) {
    lanes[lane] =
      lane === "SOLANA_RPC"
        ? { maxAttempts: 40, pacingMs: PACING, maxResponseBytes: 65_536 }
        : { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 };
  }
  return {
    lifetimeMs: 200_000,
    maxHttpAttempts: 40,
    requestTimeoutMs: 10_000,
    lanes: lanes as PaperRequestSessionLimits["lanes"],
  };
}

const hsig = (n: number) => `HISTORY_${String(n).padStart(3, "0")}`;
const tsig = (n: number) => `TRACKED_${String(n).padStart(3, "0")}`;
const page = (n: number): CpmmHistoryPageRecord[] =>
  Array.from({ length: n }, (_, i) => ({
    signature: hsig(i + 1),
    slot: 1_000 - i,
    blockTime: Math.floor(T0 / 1000) - 10 - i,
    err: null,
  }));

interface RunResult {
  readonly ledger: readonly PaperRequestLedgerEntry[];
  readonly transitions: readonly Doc[];
  readonly enumerationDispatchedAtMs: number;
  readonly trackerDispatchedAtMs: readonly number[];
  readonly report: CpmmHistoryRetrievalVerification | null;
  /** The verifier input the report was made from (to judge a hand-built claim on the same run). */
  readonly input: CpmmHistoryRetrievalVerificationInput | null;
}

async function runShape(shape: Shape, v5: boolean): Promise<RunResult> {
  const vt = virtualTime(shape.late ?? (() => 0));
  const owner = { active: 0 };
  const transitions: Doc[] = [];
  const replies = new Map<string, Reply>();
  for (let i = 0; i < shape.page; i++) replies.set(hsig(i + 1), shape.history ?? { delay: 300 });
  shape.notifications.forEach((n, i) => replies.set(n.signature ?? tsig(i + 1), n.reply));
  const fetchFn = ((_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body)) as { id: number; method: string; params: [string] };
    const s = b.method === "getTransaction" ? b.params[0] : "cutoff";
    const r = replies.get(s) ?? { delay: 100 };
    const text =
      b.method === "getTransaction" && r.rpcError === true
        ? JSON.stringify({ jsonrpc: "2.0", id: b.id, error: { code: -32_000, message: "x" } })
        : b.method === "getTransaction"
          ? JSON.stringify({
              jsonrpc: "2.0",
              id: b.id,
              result: { slot: 1, transaction: { signatures: [s] } },
            })
          : JSON.stringify({ jsonrpc: "2.0", id: b.id, result: 5 });
    return new Promise<Response>((resolve, reject) => {
      const signal = init.signal as AbortSignal;
      let h: number | null = null;
      if (r.delay !== null) {
        h = vt.later(r.delay, () => resolve(new Response(text, { status: 200 })));
      }
      signal.addEventListener(
        "abort",
        () => {
          if (h !== null) vt.cancel(h);
          reject(new DOMException("aborted", "AbortError"));
        },
        { once: true },
      );
    });
  }) as unknown as typeof fetch;
  let sched: CpmmHistoryRetrievalScheduler | null = null;
  const session = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    fetchFn,
    limits: limits(),
    clock: vt.clock,
    timers: vt.timers,
    onExchangeComplete: (e) => sched?.observe(e),
  });
  session.open();
  const set = cpmmHistoryRetrievalSet(page(shape.page), T0, V5.history);
  if (v5) {
    sched = new CpmmHistoryRetrievalScheduler({
      session,
      rpcUrl: "https://synthetic.invalid/rpc",
      timers: vt.timers,
      limits: V5.history,
      set,
      trackerCapacityTotal: 22,
      maxSupportedTransactionVersion: CPMM_HISTORY_TRANSACTION_VERSION,
      bootstrapSeq: 1,
    });
  }
  const s = sched;
  const trackerAt: number[] = [];
  const trackerResponses = new Map<number, CpmmSealedTrackerResponse>();
  const trackerRecords: { signature: string; factKind: string | null }[] = [];
  // The resolution ledger's records as the scheduler reads them: written PENDING by the account
  // call, final just before the owner settles the notification.
  const ownerRecords: { signature: string; disposition: string }[] = [];
  let tseq = 0;
  shape.notifications.forEach((n, i) => {
    vt.at(n.at, () => {
      const signature = n.signature ?? tsig(i + 1);
      const submittedAt = vt.now();
      owner.active++;
      transitions.push({
        seq: ++tseq,
        kind: "DIRECT_ACCOUNT_START",
        atMs: submittedAt,
        notificationSequence: i + 1,
        signature,
        receivedAtMs: n.at,
      });
      const record = { signature, disposition: "PENDING" };
      ownerRecords.push(record);
      const id = session.nextJsonRpcId();
      void session
        .dispatch({
          lane: "SOLANA_RPC",
          owner: "FLOW",
          purpose: CPMM_TX_PURPOSE,
          requestedIdentity: signature,
          url: "https://synthetic.invalid/rpc",
          method: "POST",
          body: cpmmGetTransactionRequestBody(signature, id, CPMM_HISTORY_TRANSACTION_VERSION),
          jsonRpcId: id,
        })
        .then((x) => {
          if (x.entry !== undefined) trackerAt.push(x.entry.dispatchedAtMs);
          // The tracker's sealed evidence, as the observation bundle would hold it.
          const failed = n.reply.rpcError === true;
          trackerRecords.push({ signature, factKind: failed ? "RPC_ERROR" : "RESOLVED_SWAPS" });
          if (x.entry !== undefined) {
            trackerResponses.set(
              x.entry.seq,
              x.bodyComplete && x.text !== undefined
                ? { state: "ORIGINAL", text: x.text }
                : { state: "UNAVAILABLE" },
            );
          }
          const settle = () => {
            record.disposition = failed ? "UNRESOLVED" : "INGESTED";
            owner.active--;
            transitions.push({
              seq: ++tseq,
              kind: "ACCOUNT_SETTLED",
              atMs: vt.now(),
              notificationSequence: i + 1,
              signature,
              receivedAtMs: n.at,
              outcome: "RECORDED",
              disposition: record.disposition,
            });
          };
          if (n.settleAfterMs === undefined) settle();
          else vt.later(n.settleAfterMs, settle);
        });
      if (n.pauseAfterMs !== undefined) vt.pause(n.pauseAfterMs);
    });
  });
  if (shape.ownerBusyUntil !== undefined) {
    // A busy tracker leaves a reservation: one started account, settled when the owner is idle.
    owner.active++;
    transitions.push({
      seq: ++tseq,
      kind: "DIRECT_ACCOUNT_START",
      atMs: T0,
      signature: "OWNER_BUSY",
      receivedAtMs: T0,
    });
    vt.at(shape.ownerBusyUntil, () => {
      owner.active--;
      transitions.push({
        seq: ++tseq,
        kind: "ACCOUNT_SETTLED",
        atMs: vt.now(),
        signature: "OWNER_BUSY",
        receivedAtMs: T0,
      });
    });
  }
  await vt.advanceTo(T_ACK);
  s?.start({
    tAckMs: T_ACK,
    enumerationAtMs: E,
    tracker: {
      ownerStatus: () => ({ activeOutstanding: owner.active, queued: 0 }),
      records: () => ownerRecords,
    },
  });
  // The enumeration: history closes in the step that submits it, just before it.
  let enumeration: Promise<{ entry?: PaperRequestLedgerEntry | undefined }> | null = null;
  vt.at(E, () => {
    s?.close("ENUMERATION_START");
    const id = session.nextJsonRpcId();
    enumeration = session.dispatch({
      lane: "SOLANA_RPC",
      owner: "FLOW",
      purpose: "CPMM_HISTORY_CUTOFF_SLOT",
      requestedIdentity: "cutoff",
      url: "https://synthetic.invalid/rpc",
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "getSlot", params: [] }),
      jsonRpcId: id,
    });
  });
  await vt.advanceTo(E + 60_000);
  const en = await enumeration!;
  await s?.settled();
  const ledger = session.getLedgerSince(0);
  let report: CpmmHistoryRetrievalVerification | null = null;
  let input: CpmmHistoryRetrievalVerificationInput | null = null;
  if (s !== null) {
    const exchanges = s.capturedExchanges().map((x) => ({
      seq: x.entry.seq,
      entry: { ...x.entry },
      requestBody: x.requestBody,
      bodyState: x.bodyState,
      body: x.body === null ? null : { state: "ORIGINAL", text: x.body.toString("utf8") },
    }));
    input = {
      frozenLimits: V5 as never,
      frozenLabel: LABEL,
      manifest: {
        profile: {
          label: LABEL,
          profileSha256: cpmmActiveWindowProfileSha256(V5),
          schedulerRecordSha256: S_SCHED,
        },
        retrieval: { status: "PRESENT", schedulerRecordSha256: S_SCHED },
        security: { status: "ABSENT" },
      },
      lifecycle: { profile: { label: LABEL, limits: V5 }, phases: { acknowledgedAtMs: T_ACK } },
      decisionState: {
        decisionTimeMs: E + 30_000,
        collectorEpoch: { acknowledgedAtMs: T_ACK },
        ownerQueue: {
          transitionPrefixAsOfDecision: transitions,
          transitionsTruncatedAtDecision: false,
        },
        enumeration: { cutoff: { blockTimeSec: Math.floor(E / 1000) } },
      },
      observationLedger: { entries: ledger } as never,
      bootstrapPage: { seq: 1, completedAtMs: T0, set },
      trackerEvidence: { responses: trackerResponses, ledgerRecords: trackerRecords },
      bundle: {
        status: "READ",
        manifestSha256: "b".repeat(64),
        scheduler: s.record(),
        schedulerSha256: S_SCHED,
        exchanges: exchanges as never,
      },
    } as CpmmHistoryRetrievalVerificationInput;
    report = verifyCpmmHistoryRetrieval(input);
  }
  return {
    ledger,
    transitions,
    enumerationDispatchedAtMs: en.entry!.dispatchedAtMs,
    trackerDispatchedAtMs: trackerAt,
    report,
    input,
  };
}

const pair = async (shape: Shape) => ({
  v4: await runShape(shape, false),
  v5: await runShape(shape, true),
});
const historyOf = (r: RunResult) =>
  r.ledger.filter((e) => e.purpose === CPMM_HISTORY_RETRIEVAL_PURPOSE);
/** No report field names or carries a paired difference; attribution is never established. */
function reportOnly(report: CpmmHistoryRetrievalVerification) {
  const keys: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "object" && v !== null) {
      for (const [k, x] of Object.entries(v)) {
        keys.push(k);
        walk(x);
      }
    }
  };
  walk(report);
  expect(keys.filter((k) => /paired|difference|delta|attributed/i.test(k))).toEqual([]);
  expect(Object.values(report.attribution)).toEqual(Array(6).fill("NOT_ESTABLISHED"));
}
const trackerRow = (r: RunResult, i = 0) => ((r.report!.timing as Doc).tracker as Doc[])[i]!;

describe("V5 paired harness (S8; lab shapes inside revision 5.2's window)", () => {
  it("V5-T14: no tracker notification during any hold: V4 and V5 identical; requestsOverlappingHolds 0", async () => {
    const { v4, v5 } = await pair({
      page: 2,
      notifications: [{ at: T_ACK + 30_000, reply: { delay: 200 } }],
    });
    expect(historyOf(v5)).toHaveLength(2);
    expect(v5.report!.findings).toEqual([]);
    expect(v5.report!.coverage).toBe("AVAILABLE");
    expect((v5.report!.timing as Doc).requestsOverlappingHolds).toBe(0);
    reportOnly(v5.report!);
    // Lab result (harness only): nothing moved.
    expect(v5.enumerationDispatchedAtMs - v4.enumerationDispatchedAtMs).toBe(0);
    expect(v5.trackerDispatchedAtMs).toEqual(v4.trackerDispatchedAtMs);
  });

  it("V5-T12/V5-T13 (Lab C7's shape, history at the window's end): the tracker waits inside the hold; the 20 s margin keeps the enumeration unmoved", async () => {
    const dispatchAt = END - 100;
    const { v4, v5 } = await pair({
      page: 1,
      history: { delay: 4_900 },
      ownerBusyUntil: dispatchAt - 50,
      notifications: [{ at: dispatchAt + 50, reply: { delay: 2_000 } }],
    });
    const [h] = historyOf(v5);
    expect(h!.dispatchedAtMs).toBe(dispatchAt);
    expect(v5.report!.findings).toEqual([]);
    const row = trackerRow(v5);
    expect(row.laneWaitMs).toBe(4_850);
    expect(row.holdOverlapMs).toBe(4_850);
    expect((v5.report!.timing as Doc).enumeration).toMatchObject({
      enumerationStartWaitMs: 0,
      holdOverlapMs: 0,
    });
    reportOnly(v5.report!);
    // Lab result (harness only): the tracker moved by the overlap; the enumeration did not.
    expect(v5.trackerDispatchedAtMs[0]! - v4.trackerDispatchedAtMs[0]!).toBe(4_850);
    expect(v5.enumerationDispatchedAtMs - v4.enumerationDispatchedAtMs).toBe(0);
  });

  it("V5-T38: a late timeout callback ends a history request alone, inside the window: TIMED_OUT, overrun recorded only", async () => {
    const dispatchAt = E - 30_000;
    const { v4, v5 } = await pair({
      page: 1,
      history: { delay: null },
      ownerBusyUntil: dispatchAt - 50,
      notifications: [{ at: dispatchAt + 50, reply: { delay: 200 } }],
      late: (ms) => (ms === V5.history.requestTimeoutMs ? 2_000 : 0),
    });
    const [h] = historyOf(v5);
    expect(h!.dispatchedAtMs).toBe(dispatchAt);
    expect(h!.error).toBe("REQUEST_TIMED_OUT");
    expect(h!.completedAtMs).toBe(dispatchAt + 7_000);
    const r = v5.report!;
    expect(r.findings).toEqual([`HISTORY_HOLD_OVERRUN:${h!.seq}:2000`]);
    expect(r.coverage).toBe("AVAILABLE");
    expect(r.dispositions[0]!.disposition).toBe("TIMED_OUT");
    expect((r.timing as Doc).history).toEqual([
      {
        seq: h!.seq,
        observedHoldMs: 7_000,
        holdEndedBy: "TIMEOUT",
        timeoutCallbackLatenessMs: 2_000,
        releaseAfterEMs: null,
      },
    ]);
    expect(trackerRow(v5)).toMatchObject({ laneWaitMs: 6_950, holdOverlapMs: 6_950 });
    reportOnly(r);
    expect(v5.trackerDispatchedAtMs[0]! - v4.trackerDispatchedAtMs[0]!).toBe(6_950);
  });

  it("V5-T37 (Lab C8's shape inside the window): no response and a timeout callback 16 s late; the close in the enumeration-start step releases the hold", async () => {
    const dispatchAt = END - 100;
    const { v4, v5 } = await pair({
      page: 1,
      history: { delay: null },
      ownerBusyUntil: dispatchAt - 50,
      notifications: [1_000, 2_000, 3_000].map((d) => ({
        at: dispatchAt + d,
        reply: { delay: 200 },
      })),
      late: (ms) => (ms === V5.history.requestTimeoutMs ? 16_000 : 0),
    });
    const [h] = historyOf(v5);
    expect(h!.error).toBe("REQUEST_ABORTED");
    expect(h!.completedAtMs).toBe(E);
    const r = v5.report!;
    expect(r.dispositions[0]!.disposition).toBe("ABORTED_AT_CLOSE");
    expect((r.timing as Doc).history).toEqual([
      {
        seq: h!.seq,
        observedHoldMs: 20_100,
        holdEndedBy: "CLOSE",
        timeoutCallbackLatenessMs: null,
        releaseAfterEMs: 0,
      },
    ]);
    expect(r.findings).toEqual([`HISTORY_HOLD_OVERRUN:${h!.seq}:15100`]);
    expect(r.coverage).toBe("AVAILABLE");
    reportOnly(r);
    // Lab result (harness only): the held tracker work and the enumeration both moved; measured,
    // not predicted.
    const moved = v5.enumerationDispatchedAtMs - v4.enumerationDispatchedAtMs;
    // The three tracker requests queued during the hold go at E, E + 2,500 and E + 5,000 (V4:
    // long before E); the enumeration follows them. Measured on virtual time.
    expect(v5.trackerDispatchedAtMs.map((t) => t - E)).toEqual([0, 2_500, 5_000]);
    expect(moved).toBe(7_500);
    expect((r.timing as Doc).enumeration.enumerationStartWaitMs).toBe(
      v5.enumerationDispatchedAtMs - E,
    );
  });

  it("V5-T44 (Lab C9): a late pacing callback on a wait history created moves the tracker by more than the hold", async () => {
    const { v4, v5 } = await pair({
      page: 1,
      history: { delay: 100 },
      notifications: [{ at: T_ACK + 50, reply: { delay: 6_000 } }],
      // The pacing callback history created (due when the hold ends) runs 1,500 ms late.
      late: (_ms, due) => (due === T_ACK + PACING ? 1_500 : 0),
    });
    const row = trackerRow(v5);
    expect(row).toMatchObject({ laneWaitMs: 3_950, holdOverlapMs: 2_450, dispatchSlackMs: 1_500 });
    expect((v5.report!.timing as Doc).history[0]).toMatchObject({
      observedHoldMs: 2_500,
      holdEndedBy: "RESPONSE",
    });
    reportOnly(v5.report!);
    // Lab result (harness only): the difference exceeds the hold overlap.
    const diff = v5.trackerDispatchedAtMs[0]! - v4.trackerDispatchedAtMs[0]!;
    expect(diff).toBe(3_950);
    expect(diff).toBeGreaterThan(row.holdOverlapMs as number);
  });

  it("V5-T49 (Lab C10): a shared 30 ms host pause is absorbed inside V5's wait; the difference is less than the overlap", async () => {
    const { v4, v5 } = await pair({
      page: 1,
      history: { delay: 100 },
      notifications: [{ at: T_ACK + 50, reply: { delay: 200 }, pauseAfterMs: 30 }],
    });
    // V4 (harness only): the pause is the whole wait.
    expect(v4.trackerDispatchedAtMs[0]! - (T_ACK + 50)).toBe(30);
    const row = trackerRow(v5);
    expect(row).toMatchObject({ laneWaitMs: 2_450, holdOverlapMs: 2_450, dispatchSlackMs: 0 });
    reportOnly(v5.report!);
    const diff = v5.trackerDispatchedAtMs[0]! - v4.trackerDispatchedAtMs[0]!;
    expect(diff).toBe(2_420);
    expect(diff).toBeLessThan(row.holdOverlapMs as number);
  });

  it("revision 5.3b: the scheduler yields after the tracker's HTTP response while the owner still settles; the yield is CONSISTENT", async () => {
    // The tracker's exchange ends at T_ACK − 700; the owner settles at T_ACK + 200.
    const { v5 } = await pair({
      page: 1,
      notifications: [{ at: T_ACK - 900, reply: { delay: 200 }, settleAfterMs: 900 }],
    });
    const [tracker] = v5.ledger.filter((e) => e.purpose === CPMM_TX_PURPOSE);
    expect(tracker!.completedAtMs).toBe(T_ACK - 700);
    const settled = v5.transitions.find((t) => t.kind === "ACCOUNT_SETTLED")!;
    expect(settled.atMs).toBe(T_ACK + 200);
    const report = v5.report!;
    const yielded = report.attempts.find((a) => a.kind === "YIELD")!;
    expect(yielded.atMs).toBeGreaterThan(tracker!.completedAtMs!);
    expect(yielded.atMs).toBeLessThan(settled.atMs as number);
    expect(yielded.tier).toBe("CONSISTENT");
    // History waited for the settlement, not for the HTTP response.
    const [h] = historyOf(v5);
    expect(h!.dispatchedAtMs).toBeGreaterThanOrEqual(T_ACK + 200);
    expect(report.findings).toEqual([]);
    expect(report.coverage).toBe("AVAILABLE");
    reportOnly(report);
  });

  /** The same run judged with the scheduler's close classification for `rank` replaced. */
  const rejudge = (r: RunResult, rank: number, classification: string) => {
    const input = r.input!;
    const bundle = input.bundle as Doc;
    const scheduler = bundle.scheduler as Doc;
    const v = verifyCpmmHistoryRetrieval({
      ...input,
      bundle: {
        ...bundle,
        scheduler: {
          ...scheduler,
          classifications: (scheduler.classifications as Doc[]).map((c) =>
            c.rank === rank ? { ...c, classification } : c,
          ),
        },
      },
    } as unknown as CpmmHistoryRetrievalVerificationInput);
    return { tier: v.classifications.find((c) => c.rank === rank)!.tier, findings: v.findings };
  };
  const closeRow = (r: RunResult, rank: number) =>
    r.report!.classifications.find((c) => c.rank === rank)!;

  it("revision 5.3c, budget left: a failed tracker response completes before the close while its record is still PENDING; the scheduler keeps HISTORY_TRACKER_RESERVED and the verifier never rejects it", async () => {
    // H 3: ranks 1 and 2 dispatched; the tracker takes rank 3 at T_ACK + 4,000. Its RPC error
    // completes at T_ACK + 5,200; the owner settles at T_ACK + 70,200, after the close at E.
    const { v5 } = await pair({
      page: 3,
      notifications: [
        {
          at: T_ACK + 4_000,
          signature: hsig(3),
          reply: { delay: 200, rpcError: true },
          settleAfterMs: 65_000,
        },
      ],
    });
    const [tracker] = v5.ledger.filter((e) => e.purpose === CPMM_TX_PURPOSE);
    expect(tracker!.completedAtMs).toBe(T_ACK + 5_200);
    expect(historyOf(v5)).toHaveLength(2);
    const row = closeRow(v5, 3);
    expect(row).toMatchObject({ classification: "HISTORY_TRACKER_RESERVED", phase: "CLOSE" });
    // The record turned final between the response and the settlement: not timed by the evidence.
    expect(row.tier).toBe("RECORDED_ONLY");
    expect(v5.report!.findings).toEqual([]);
    expect(rejudge(v5, 3, "HISTORY_NOT_REACHED")).toEqual({
      tier: "RECORDED_ONLY",
      findings: [],
    });
    reportOnly(v5.report!);
  });

  it("revision 5.3c, budget spent: the same pending record keeps HISTORY_TRACKER_RESERVED, and a HISTORY_CAP claim is not VERIFIED; once the failure settles before the close, CAP is", async () => {
    // H 8: ranks 1–8 dispatched by T_ACK + 17,500; the tracker takes rank 9 at T_ACK + 20,000,
    // and its RPC error completes at T_ACK + 20,200.
    const shape = (settleAfterMs: number) => ({
      page: 9,
      notifications: [
        {
          at: T_ACK + 20_000,
          signature: hsig(9),
          reply: { delay: 200, rpcError: true },
          settleAfterMs,
        },
      ],
    });
    const { v5: pending } = await pair(shape(50_000));
    expect(historyOf(pending)).toHaveLength(8);
    const [tracker] = pending.ledger.filter((e) => e.purpose === CPMM_TX_PURPOSE);
    expect(tracker!.completedAtMs).toBe(T_ACK + 20_200);
    expect(closeRow(pending, 9)).toMatchObject({
      classification: "HISTORY_TRACKER_RESERVED",
      tier: "RECORDED_ONLY",
    });
    expect(pending.report!.findings).toEqual([]);
    expect(rejudge(pending, 9, "HISTORY_CAP")).toEqual({ tier: "RECORDED_ONLY", findings: [] });
    reportOnly(pending.report!);
    // Settled at T_ACK + 21,200, well before the close: the record is final, the claim is CAP.
    const { v5: finalized } = await pair(shape(1_000));
    expect(closeRow(finalized, 9)).toMatchObject({
      classification: "HISTORY_CAP",
      tier: "VERIFIED",
    });
    expect(finalized.report!.findings).toEqual([]);
    expect(rejudge(finalized, 9, "HISTORY_TRACKER_RESERVED")).toEqual({
      tier: "UNSUPPORTED",
      findings: ["HISTORY_CLAIM_UNSUPPORTED:HISTORY_TRACKER_RESERVED:9"],
    });
  });
});
