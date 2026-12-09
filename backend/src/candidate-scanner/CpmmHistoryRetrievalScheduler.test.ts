/**
 * V5 history scheduler (contract docs/research-planning/cpmm-v5-history-retrieval-step8-contract.md
 * §3, §4, §6, §8.4): the history set, the response view, tracker-idle-first selection, the stop
 * after the `H`-th charged dispatch, the dispatch window, the close and the 22-retrieval ceiling.
 *
 * Offline and synthetic: the real session on virtual time, a fake transport that never touches the
 * network, and a fake tracker view. No credential, provider or RPC request is involved.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CPMM_HISTORY_IDLE_POLL_MS,
  CPMM_HISTORY_RETRIEVAL_PURPOSE,
  CpmmHistoryRetrievalScheduler,
  cpmmHistoryRetrievalSet,
  cpmmTransactionExchangeUsable,
  cpmmTransactionResponseView,
  type CpmmHistoryPageRecord,
  type CpmmHistoryRetrievalLimits,
} from "./CpmmHistoryRetrievalScheduler.js";
import {
  PAPER_REQUEST_LANES,
  PaperRequestSession,
  type PaperRequestExchangeEvidence,
  type PaperRequestLedgerEntry,
  type PaperRequestSessionLimits,
} from "./PaperRequestSession.js";
import { CPMM_TX_PURPOSE } from "./RaydiumCpmmTransactionSourceAdapter.js";

const HL: CpmmHistoryRetrievalLimits = Object.freeze({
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
});
const T0 = 1_000_000;
const T_ACK = T0 + 1_000;
const E = T_ACK + 65_000;
const END = E - HL.dispatchEndBeforeEnumerationMs;
const PACING = 2_500;

/** Virtual time with enough settle rounds for the scheduler's chained awaits. */
function virtualTime() {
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
      setTimeout: (fn: () => void, ms: number) => add(now + Math.max(0, ms), fn),
      clearTimeout: (h: unknown) => {
        queue.delete(h as number);
      },
    },
    later: (ms: number, fn: () => void) => add(now + ms, fn),
    cancel: (id: number) => queue.delete(id),
    now: () => now,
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

const txBody = (sig: string, id: number) =>
  JSON.stringify({ jsonrpc: "2.0", id, result: { slot: 1, transaction: { signatures: [sig] } } });

interface Reply {
  readonly delay: number | null;
  readonly status?: number;
  readonly text?: (sig: string, id: number) => string;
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

const sig = (n: number) => `SIG${String(n).padStart(3, "0")}`;
/** Newest first; block times inside the lookback unless overridden. */
function page(n: number, extra: Partial<CpmmHistoryPageRecord>[] = []): CpmmHistoryPageRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    signature: sig(i + 1),
    slot: 1_000 - i,
    blockTime: Math.floor(T0 / 1000) - 10 - i,
    err: null,
    ...(extra[i] ?? {}),
  }));
}

function harness(o: { records: CpmmHistoryPageRecord[]; reply?: (sig: string) => Reply }) {
  const vt = virtualTime();
  const tracker = {
    active: 0,
    queued: 0,
    records: [] as { signature: string; disposition: string }[],
  };
  const fetched: string[] = [];
  const fetchFn = ((_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body)) as { id: number; params: [string] };
    const s = b.params[0];
    fetched.push(s);
    const r = o.reply?.(s) ?? { delay: 300 };
    return new Promise<Response>((resolve, reject) => {
      const signal = init.signal as AbortSignal;
      let h: number | null = null;
      if (r.delay !== null) {
        h = vt.later(r.delay, () =>
          resolve(
            new Response((r.text ?? txBody)(s, b.id), {
              status: r.status ?? 200,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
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
  const evidence: PaperRequestExchangeEvidence[] = [];
  const session = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    fetchFn,
    limits: limits(),
    clock: vt.clock,
    timers: vt.timers,
    onExchangeComplete: (e) => {
      evidence.push(e);
      sched?.observe(e);
    },
  });
  session.open();
  const set = cpmmHistoryRetrievalSet(o.records, T0, HL);
  sched = new CpmmHistoryRetrievalScheduler({
    session,
    rpcUrl: "https://synthetic.invalid/rpc",
    timers: vt.timers,
    limits: HL,
    set,
    trackerCapacityTotal: 22,
    maxSupportedTransactionVersion: 0,
    bootstrapSeq: 1,
  });
  const s = sched;
  const view = {
    ownerStatus: () => ({ activeOutstanding: tracker.active, queued: tracker.queued }),
    records: () => tracker.records,
  };
  return {
    vt,
    session,
    sched: s,
    tracker,
    fetched,
    evidence,
    set,
    start: async () => {
      await vt.advanceTo(T_ACK);
      s.start({ tAckMs: T_ACK, enumerationAtMs: E, tracker: view });
    },
    history: (): PaperRequestLedgerEntry[] =>
      session.getLedgerSince(0).filter((e) => e.purpose === CPMM_HISTORY_RETRIEVAL_PURPOSE),
  };
}

/** A tracker exchange's evidence, as the session would report it, for the observer. */
function trackerEvidence(signature: string, completedAtMs: number, ok = true) {
  const entry = {
    seq: 900,
    lane: "SOLANA_RPC",
    owner: "FLOW",
    purpose: CPMM_TX_PURPOSE,
    requestedIdentity: signature,
    jsonRpcId: 77,
    dispatchedAtMs: completedAtMs - 200,
    completedAtMs,
    httpStatus: ok ? 200 : 500,
    bodyComplete: true,
    error: null,
  } as unknown as PaperRequestLedgerEntry;
  return {
    entry,
    method: "POST",
    url: "https://synthetic.invalid/rpc",
    requestBody: "{}",
    responseHeaders: {},
    bodyState: "COMPLETE",
    body: Buffer.from(txBody(signature, 77)),
    observedBodyBytes: 0,
    maxResponseBytes: 65_536,
  } as unknown as PaperRequestExchangeEvidence;
}

describe("V5 history set (contract §3)", () => {
  it("is newest first, cut at the first known block time older than the lookback; failed excluded; null block times kept", () => {
    const old = Math.floor((T0 - HL.selectionLookbackMs) / 1000) - 1;
    const set = cpmmHistoryRetrievalSet(
      page(6, [
        {},
        { err: { InstructionError: [0, "x"] } },
        { blockTime: null },
        {},
        { blockTime: old },
        { blockTime: null },
      ]),
      T0,
      HL,
    );
    expect(set.eligible.map((e) => [e.rank, e.signature, e.blockTimeSec === null])).toEqual([
      [1, "SIG001", false],
      [2, "SIG003", true],
      [3, "SIG004", false],
    ]);
    expect(set.excluded).toEqual([
      { signature: "SIG002", reason: "FAILED" },
      { signature: "SIG005", reason: "OLDER_THAN_LOOKBACK" },
      // A null block time below the cut stays excluded.
      { signature: "SIG006", reason: "OLDER_THAN_LOOKBACK" },
    ]);
    expect(set.H).toBe(3);
    expect(set.lookbackStartMs).toBe(T0 - 240_000);
    expect(Object.isFrozen(set) && Object.isFrozen(set.eligible[0])).toBe(true);
  });

  it("H = min(8, eligible)", () => {
    expect(cpmmHistoryRetrievalSet([], T0, HL).H).toBe(0);
    expect(cpmmHistoryRetrievalSet(page(5), T0, HL).H).toBe(5);
    expect(cpmmHistoryRetrievalSet(page(20), T0, HL).H).toBe(8);
  });
});

describe("V5 transaction response view", () => {
  it("separates a transaction, a null result, an RPC error and malformed bodies", () => {
    expect(cpmmTransactionResponseView(txBody("A", 5), 5)).toEqual({
      kind: "TRANSACTION",
      signature: "A",
    });
    expect(cpmmTransactionResponseView('{"jsonrpc":"2.0","id":5,"result":null}', 5)).toEqual({
      kind: "NULL_RESULT",
    });
    expect(
      cpmmTransactionResponseView('{"jsonrpc":"2.0","id":5,"error":{"code":-32000}}', 5),
    ).toEqual({ kind: "RPC_ERROR" });
    expect(cpmmTransactionResponseView('{"jsonrpc":"2.0","id":5,"result":{}}', 5)).toEqual({
      kind: "TRANSACTION",
      signature: null,
    });
    for (const bad of [
      "not json",
      '{"jsonrpc":"2.0","id":6,"result":null}',
      '{"jsonrpc":"1.0","id":5,"result":null}',
      '{"jsonrpc":"2.0","id":5,"result":null,"error":{}}',
      '{"jsonrpc":"2.0","id":5}',
      '{"jsonrpc":"2.0","id":5,"error":"x"}',
      '{"jsonrpc":"2.0","id":5,"result":7}',
    ]) {
      expect(cpmmTransactionResponseView(bad, 5)).toEqual({ kind: "MALFORMED" });
    }
  });

  it("usable evidence needs a complete 200 transaction whose signature is the requested one", () => {
    const e = trackerEvidence("A", T0);
    expect(cpmmTransactionExchangeUsable(e.entry, "COMPLETE", e.body)).toBe(true);
    expect(
      cpmmTransactionExchangeUsable({ ...e.entry, requestedIdentity: "B" }, "COMPLETE", e.body),
    ).toBe(false);
    expect(cpmmTransactionExchangeUsable({ ...e.entry, httpStatus: 500 }, "COMPLETE", e.body)).toBe(
      false,
    );
    expect(cpmmTransactionExchangeUsable(e.entry, "PARTIAL_OVERFLOW", e.body)).toBe(false);
    expect(
      cpmmTransactionExchangeUsable({ ...e.entry, completedAtMs: null }, "COMPLETE", e.body),
    ).toBe(false);
  });
});

describe("V5 history scheduler (contract §4, §6)", () => {
  it("dispatches in rank order, one at a time, inside [tAck, E − 20 s), and stops after the H-th", async () => {
    const h = harness({ records: page(10) });
    expect(h.sched.H).toBe(8);
    expect(h.sched.capacity()).toBe(14);
    await h.start();
    await h.vt.advanceTo(E);
    const L = h.history();
    expect(L.map((e) => e.requestedIdentity)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map(sig));
    for (let i = 0; i < L.length; i++) {
      expect(L[i]!.dispatchedAtMs).toBeGreaterThanOrEqual(T_ACK);
      expect(L[i]!.dispatchedAtMs).toBeLessThan(END);
      // maxOutstanding 1: each dispatch follows the previous completion.
      if (i > 0) expect(L[i]!.dispatchedAtMs).toBeGreaterThanOrEqual(L[i - 1]!.completedAtMs!);
    }
    expect(h.sched.counters()).toMatchObject({ H: 8, dispatched: 8, complete: 8, inFlight: 0 });
    h.sched.close("ENUMERATION_START");
    const rec = h.sched.record() as {
      classifications: { rank: number; classification: string; phase: string }[];
      close: unknown;
    };
    expect(rec.classifications).toEqual([
      expect.objectContaining({ rank: 9, classification: "HISTORY_CAP", phase: "CLOSE" }),
      expect.objectContaining({ rank: 10, classification: "HISTORY_CAP", phase: "CLOSE" }),
    ]);
    expect(rec.close).toEqual({ atMs: E, cause: "ENUMERATION_START" });
    expect(h.sched.capturedExchanges()).toHaveLength(8);
    await h.sched.settled();
  });

  it("yields while the tracker is busy and dispatches nothing until it is idle", async () => {
    const h = harness({ records: page(3) });
    h.tracker.active = 1;
    await h.start();
    await h.vt.advanceTo(T_ACK + 3_000);
    expect(h.history()).toHaveLength(0);
    h.tracker.active = 0;
    await h.vt.advanceTo(E);
    const L = h.history();
    expect(L).toHaveLength(3);
    expect(L[0]!.dispatchedAtMs).toBeGreaterThanOrEqual(T_ACK + 3_000);
    expect(L[0]!.dispatchedAtMs).toBeLessThanOrEqual(T_ACK + 3_000 + CPMM_HISTORY_IDLE_POLL_MS);
    const attempts = (h.sched.record() as { attempts: { kind: string }[] }).attempts;
    expect(attempts[0]).toMatchObject({ kind: "YIELD", reason: "HISTORY_YIELDED", rank: 1 });
    h.sched.close("ENUMERATION_START");
  });

  it("a tracker that turns busy during the pacing wait refuses the dispatch uncharged; the same head is retried", async () => {
    const h = harness({ records: page(2) });
    await h.start();
    await h.vt.advanceTo(T_ACK + 1_000);
    expect(h.history()).toHaveLength(1);
    h.tracker.queued = 1;
    await h.vt.advanceTo(T_ACK + 4_000);
    expect(h.history()).toHaveLength(1);
    h.tracker.queued = 0;
    await h.vt.advanceTo(E);
    const L = h.history();
    expect(L.map((e) => e.requestedIdentity)).toEqual([sig(1), sig(2)]);
    expect(L[1]!.dispatchedAtMs).toBeGreaterThanOrEqual(T_ACK + 4_000);
    expect(h.sched.counters().refusedByReason).toEqual({ HISTORY_YIELDED: 1 });
    expect(h.session.getStatus().httpAttempts).toBe(2);
    h.sched.close("ENUMERATION_START");
  });

  it("skips a head the tracker already covers, before entry and at dispatch time", async () => {
    const h = harness({ records: page(4) });
    h.sched.observe(trackerEvidence(sig(2), T0 + 500));
    await h.start();
    // SIG004 becomes covered while SIG003's request is in its pacing wait or earlier.
    await h.vt.advanceTo(T_ACK + 2_600);
    h.sched.observe(trackerEvidence(sig(4), h.vt.now()));
    await h.vt.advanceTo(E);
    expect(h.history().map((e) => e.requestedIdentity)).toEqual([sig(1), sig(3)]);
    const rec = h.sched.record() as {
      classifications: { signature: string; classification: string; phase: string }[];
    };
    expect(rec.classifications).toEqual([
      expect.objectContaining({
        signature: sig(2),
        classification: "HISTORY_COVERED",
        phase: "RUN",
      }),
      expect.objectContaining({
        signature: sig(4),
        classification: "HISTORY_COVERED",
        phase: "RUN",
      }),
    ]);
    expect(h.sched.counters()).toMatchObject({ H: 4, dispatched: 2, skipped: 2 });
    h.sched.close("ENUMERATION_START");
    expect((h.sched.record() as { classifications: unknown[] }).classifications).toHaveLength(2);
  });

  it("a failed tracker exchange is not usable evidence: the signature is still retrieved", async () => {
    const h = harness({ records: page(1) });
    h.sched.observe(trackerEvidence(sig(1), T0 + 500, false));
    await h.start();
    await h.vt.advanceTo(E);
    expect(h.history().map((e) => e.requestedIdentity)).toEqual([sig(1)]);
    h.sched.close("ENUMERATION_START");
  });

  it("times out a history request at 5 s, stricter than the session's 10 s", async () => {
    const h = harness({ records: page(1), reply: () => ({ delay: null }) });
    await h.start();
    await h.vt.advanceTo(E);
    const [e] = h.history();
    expect(e!.error).toBe("REQUEST_TIMED_OUT");
    expect(e!.completedAtMs! - e!.dispatchedAtMs).toBe(HL.requestTimeoutMs);
    h.sched.close("ENUMERATION_START");
  });

  it("stops at the dispatch window's end: nothing is charged at or after E − 20 s", async () => {
    const h = harness({ records: page(3), reply: () => ({ delay: null }) });
    h.tracker.active = 1;
    await h.start();
    await h.vt.advanceTo(END - 1_000);
    h.tracker.active = 0;
    await h.vt.advanceTo(E);
    const L = h.history();
    expect(L).toHaveLength(1);
    expect(L[0]!.dispatchedAtMs).toBeLessThan(END);
    const attempts = (h.sched.record() as { attempts: { kind: string; reason: string | null }[] })
      .attempts;
    expect(attempts.at(-1)).toMatchObject({ kind: "REFUSED", reason: "HISTORY_CLOSED" });
    h.sched.close("ENUMERATION_START");
    const rec = h.sched.record() as { classifications: { rank: number; classification: string }[] };
    expect(rec.classifications.map((c) => [c.rank, c.classification])).toEqual([
      [2, "HISTORY_NOT_REACHED"],
      [3, "HISTORY_NOT_REACHED"],
    ]);
  });

  it("the close aborts an in-flight request (charged) and classifies the rest: covered, reserved, not reached", async () => {
    const h = harness({ records: page(4), reply: () => ({ delay: null }) });
    await h.start();
    await h.vt.advanceTo(T_ACK + 1_000);
    h.tracker.records.push({ signature: sig(3), disposition: "PENDING" });
    h.sched.observe(trackerEvidence(sig(2), h.vt.now()));
    h.sched.close("OBSERVATION_HOOK_ENDED");
    await h.vt.advanceTo(T_ACK + 2_000);
    await h.sched.settled();
    const L = h.history();
    expect(L).toHaveLength(1);
    expect(L[0]!.error).toBe("REQUEST_ABORTED");
    const rec = h.sched.record() as {
      classifications: { rank: number; classification: string; phase: string }[];
      close: { cause: string };
    };
    expect(rec.close.cause).toBe("OBSERVATION_HOOK_ENDED");
    expect(rec.classifications.map((c) => [c.rank, c.classification, c.phase])).toEqual([
      [2, "HISTORY_COVERED", "CLOSE"],
      [3, "HISTORY_TRACKER_RESERVED", "CLOSE"],
      [4, "HISTORY_NOT_REACHED", "CLOSE"],
    ]);
    // A second close is a no-op.
    h.sched.close("RUN_ENDED");
    expect((h.sched.record() as { close: { cause: string } }).close.cause).toBe(
      "OBSERVATION_HOOK_ENDED",
    );
  });

  it("the observer records unknown and duplicate history sequence numbers as failures", async () => {
    const h = harness({ records: page(1) });
    await h.start();
    await h.vt.advanceTo(E);
    const own = h.evidence.find((e) => e.entry.purpose === CPMM_HISTORY_RETRIEVAL_PURPOSE)!;
    h.sched.observe(own);
    h.sched.observe({ ...own, entry: { ...own.entry, seq: 555 } });
    expect((h.sched.record() as { observerFailures: string[] }).observerFailures).toEqual([
      `DUPLICATE_SEQ:${own.entry.seq}`,
      "UNKNOWN_SEQ:555",
    ]);
    h.sched.close("ENUMERATION_START");
  });

  it("H = 0: nothing is dispatched and the tracker keeps the full 22", async () => {
    const h = harness({ records: [] });
    expect(h.sched.capacity()).toBe(22);
    await h.start();
    await h.vt.advanceTo(E);
    expect(h.history()).toHaveLength(0);
    h.sched.close("ENUMERATION_START");
    expect(h.sched.counters()).toMatchObject({ H: 0, dispatched: 0 });
  });

  it("property: the tracker's capacity plus history's charged dispatches never exceeds 22", async () => {
    let seed = 0x5eed;
    const rnd = () => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
      return seed / 0x80000000;
    };
    for (let c = 0; c < 40; c++) {
      const n = Math.floor(rnd() * 13);
      const delays = Array.from({ length: n }, () => {
        const x = rnd();
        return x < 0.2 ? null : Math.floor(x * 6_000);
      });
      const h = harness({
        records: page(n),
        reply: (s) => ({ delay: delays[Number(s.slice(3)) - 1] ?? 300 }),
      });
      h.tracker.active = rnd() < 0.5 ? 1 : 0;
      await h.start();
      for (let t = T_ACK + 5_000; t < E; t += 5_000) {
        h.tracker.active = rnd() < 0.3 ? 1 : 0;
        await h.vt.advanceTo(t);
      }
      h.tracker.active = 0;
      await h.vt.advanceTo(E);
      h.sched.close("ENUMERATION_START");
      await h.vt.advanceTo(E + 1_000);
      const L = h.history();
      expect(h.sched.H).toBe(Math.min(8, n));
      expect(h.sched.capacity() + h.sched.H).toBe(22);
      expect(L.length).toBeLessThanOrEqual(h.sched.H);
      expect(h.sched.capacity() + L.length).toBeLessThanOrEqual(22);
      for (const e of L) {
        expect(e.dispatchedAtMs).toBeGreaterThanOrEqual(T_ACK);
        expect(e.dispatchedAtMs).toBeLessThan(END);
      }
    }
  }, 60_000);
});

describe("V5 history scheduler boundaries", () => {
  it("imports neither the resolution ledger nor the flow tracker", () => {
    const src = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "CpmmHistoryRetrievalScheduler.ts"),
      "utf8",
    );
    const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).sort();
    expect(imports).toEqual([
      "./PaperRequestSession.js",
      "./RaydiumCpmmTransactionSourceAdapter.js",
    ]);
  });
});
