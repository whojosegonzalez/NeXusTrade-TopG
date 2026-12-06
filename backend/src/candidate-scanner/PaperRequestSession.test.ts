/**
 * PaperRequestSession dispatch-timestamp deadline guard (offline, synthetic, injected clock).
 *
 * The final admission recheck and the dispatch timestamp are two separate clock reads. These tests
 * drive the clock across the session deadline between them and require that a dispatch timestamp at
 * or past the deadline produces no fetch, no budget attempt and no ledger entry, while a timestamp of
 * deadline - 1 still dispatches. The fetch is an injected counter; no network or credential is used.
 */
import { describe, expect, it } from "vitest";
import {
  PAPER_REQUEST_LANES,
  PaperRequestSession,
  type PaperRequestDispatch,
  type PaperRequestExchangeEvidence,
  type PaperRequestSessionLimits,
} from "./PaperRequestSession.js";

const LIFETIME_MS = 25_000;
const T0 = 1_000_000;
const DEADLINE = T0 + LIFETIME_MS;
const PACING_MS = 2_500;

function limits(): PaperRequestSessionLimits {
  const lanes: Record<string, unknown> = {};
  for (const lane of PAPER_REQUEST_LANES) {
    lanes[lane] =
      lane === "SOLANA_RPC"
        ? { maxAttempts: 2, pacingMs: PACING_MS, maxResponseBytes: 16_384 }
        : { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 };
  }
  return {
    lifetimeMs: LIFETIME_MS,
    maxHttpAttempts: 2,
    requestTimeoutMs: 10_000,
    lanes: lanes as PaperRequestSessionLimits["lanes"],
  };
}

/** Timers that never fire: lifetime expiry is observed only through the clock. */
const INERT_TIMERS = { setTimeout: () => ({}), clearTimeout: () => undefined };

/**
 * A clock that returns `base` until armed, then returns the queued readings in order (the last one
 * repeats). Arming happens inside the dispatch precondition, so the queued readings are exactly the
 * final admission recheck and the dispatch timestamp.
 */
function armedClock() {
  let base = T0;
  let queue: number[] = [];
  return {
    set(ms: number) {
      base = ms;
    },
    arm(...readings: number[]) {
      queue = readings;
    },
    read: () => {
      if (queue.length === 0) return base;
      const next = queue.length > 1 ? queue.shift()! : queue[0]!;
      base = next;
      return next;
    },
  };
}

function harness() {
  const clock = armedClock();
  let fetches = 0;
  const evidence: PaperRequestExchangeEvidence[] = [];
  const fetchFn = (async () => {
    fetches++;
    return new Response('{"jsonrpc":"2.0","id":1,"result":null}', { status: 200 });
  }) as unknown as typeof fetch;
  const session = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    fetchFn,
    limits: limits(),
    clock: clock.read,
    timers: INERT_TIMERS,
    onExchangeComplete: (e) => evidence.push(e),
  });
  return { session, clock, evidence, fetches: () => fetches };
}

function request(purpose: string, precondition?: () => string | null): PaperRequestDispatch {
  return {
    lane: "SOLANA_RPC",
    owner: "SECURITY",
    purpose,
    requestedIdentity: "SYNTHETIC_POOL",
    url: "https://synthetic.invalid/rpc",
    method: "POST",
    body: '{"jsonrpc":"2.0","id":1}',
    jsonRpcId: 1,
    ...(precondition ? { precondition } : {}),
  };
}

describe("PaperRequestSession dispatch timestamp deadline guard", () => {
  it("refuses a first dispatch whose timestamp reaches the deadline after the final recheck", async () => {
    const h = harness();
    h.session.open();
    expect(h.session.getDeadlineMs()).toBe(DEADLINE);
    const before = h.session.getStatus();
    const ex = await h.session.dispatch(
      request("CPMM_LP_SCREEN_BATCH", () => {
        h.clock.arm(DEADLINE - 1, DEADLINE);
        return null;
      }),
    );
    expect(ex).toEqual({
      dispatched: false,
      ok: false,
      bodyComplete: false,
      error: "LIFETIME_EXPIRED",
    });
    const after = h.session.getStatus();
    expect(h.fetches()).toBe(0);
    expect(h.session.getLedgerLength()).toBe(0);
    expect(h.session.getLedgerSince(0)).toEqual([]);
    expect(after.httpAttempts).toBe(0);
    expect(after.budgetManagerAttempts).toBe(before.budgetManagerAttempts);
    expect(after.budgetManagerAttempts).toBe(0);
    expect(h.evidence).toEqual([]);
    expect(after.state).toBe("STOPPED");
    expect(after.stopReason).toBe("LIFETIME_EXPIRED");
    expect(h.session.isOpen()).toBe(false);
  });

  it("refuses a dispatch timestamp past the deadline", async () => {
    const h = harness();
    h.session.open();
    const ex = await h.session.dispatch(
      request("CPMM_LP_SCREEN_BATCH", () => {
        h.clock.arm(DEADLINE - 1, DEADLINE + 7);
        return null;
      }),
    );
    expect(ex.dispatched).toBe(false);
    expect(ex.error).toBe("LIFETIME_EXPIRED");
    expect(h.fetches()).toBe(0);
    expect(h.session.getLedgerLength()).toBe(0);
    expect(h.session.getStatus().budgetManagerAttempts).toBe(0);
  });

  it("adds no fetch, budget attempt or ledger entry after an earlier successful dispatch", async () => {
    const h = harness();
    h.session.open();
    const first = await h.session.dispatch(request("CPMM_LP_SCREEN_DISCOVERY"));
    expect(first.dispatched).toBe(true);
    expect(first.ok).toBe(true);
    const before = h.session.getStatus();
    expect(h.fetches()).toBe(1);
    expect(before.httpAttempts).toBe(1);
    expect(before.budgetManagerAttempts).toBe(1);
    const ledgerBefore = h.session.getLedgerSince(0);

    // Past the lane pacing, so the dispatch loop proceeds without sleeping.
    h.clock.set(T0 + PACING_MS + 1);
    const second = await h.session.dispatch(
      request("CPMM_LP_SCREEN_BATCH", () => {
        h.clock.arm(DEADLINE - 1, DEADLINE);
        return null;
      }),
    );
    expect(second.dispatched).toBe(false);
    expect(second.error).toBe("LIFETIME_EXPIRED");
    const after = h.session.getStatus();
    expect(h.fetches()).toBe(1);
    expect(after.httpAttempts).toBe(1);
    expect(after.budgetManagerAttempts).toBe(before.budgetManagerAttempts);
    expect(h.session.getLedgerSince(0)).toEqual(ledgerBefore);
    expect(h.evidence).toHaveLength(1);
    expect(after.stopReason).toBe("LIFETIME_EXPIRED");
  });

  it("still dispatches when the timestamp is deadline - 1 (control)", async () => {
    const h = harness();
    h.session.open();
    const ex = await h.session.dispatch(
      request("CPMM_LP_SCREEN_BATCH", () => {
        h.clock.arm(DEADLINE - 1, DEADLINE - 1);
        return null;
      }),
    );
    expect(ex.dispatched).toBe(true);
    expect(ex.ok).toBe(true);
    expect(h.fetches()).toBe(1);
    const ledger = h.session.getLedgerSince(0);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.dispatchedAtMs).toBe(DEADLINE - 1);
    expect(ledger[0]!.dispatchedAtMs).toBeLessThan(DEADLINE);
    expect(h.session.getStatus().budgetManagerAttempts).toBe(1);
    expect(h.session.getStatus().stopReason).toBeNull();
  });

  it("still dispatches at deadline - 1 after an earlier successful dispatch (control)", async () => {
    const h = harness();
    h.session.open();
    expect((await h.session.dispatch(request("CPMM_LP_SCREEN_DISCOVERY"))).dispatched).toBe(true);
    h.clock.set(T0 + PACING_MS + 1);
    const ex = await h.session.dispatch(
      request("CPMM_LP_SCREEN_BATCH", () => {
        h.clock.arm(DEADLINE - 1, DEADLINE - 1);
        return null;
      }),
    );
    expect(ex.dispatched).toBe(true);
    expect(h.fetches()).toBe(2);
    expect(h.session.getLedgerSince(0).map((e) => e.dispatchedAtMs)).toEqual([T0, DEADLINE - 1]);
    expect(h.session.getStatus().budgetManagerAttempts).toBe(2);
  });
});
