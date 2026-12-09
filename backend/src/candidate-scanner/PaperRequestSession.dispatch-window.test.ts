/**
 * S1: the opt-in dispatch-time window of PaperRequestSession (V5 offline foundation; offline,
 * synthetic, virtual time). Contract docs/research-planning/cpmm-v5-history-retrieval-step8-contract.md
 * revision 5.2, §4.3, rows V5-T6 and V5-T7 (session level), the Lab C6 race and V4-R2.
 *
 * A request may carry an exclusive `dispatchBeforeMs` and an inclusive `dispatchNotBeforeMs`. The
 * session compares both with the dispatch timestamp itself (the same clock value the ledger
 * records), after its lifetime check and before it charges the dispatch. A timestamp outside the
 * window is refused `DISPATCH_WINDOW_CLOSED`: never charged, no ledger entry, the session keeps
 * running. Without the fields nothing changes, and with them no extra clock read is made.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PaperRequestSession,
  type PaperRequestDispatch,
  type PaperRequestSessionTimers,
} from "./PaperRequestSession.js";
import {
  baselineLimits,
  fakeTransport,
  req,
  runAllBaselines,
  V4_BASELINE_GOLDEN,
  virtualTime,
} from "./PaperRequestSession.v4-baseline.test-support.js";

const T0 = 1_000_000;
const PACING_MS = 2_500;

function harness(delays: (number | null)[] = []) {
  const vt = virtualTime();
  const t = fakeTransport(vt, delays);
  const s = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    fetchFn: t.fetchFn,
    limits: baselineLimits(),
    clock: vt.clock,
    timers: vt.timers,
  });
  s.open();
  return { vt, t, s };
}

/** Expect a refusal that charged nothing, wrote no ledger entry and left the session running. */
function expectUncharged(
  h: ReturnType<typeof harness>,
  before: { http: number; budget: number; ledger: number; calls: number },
) {
  const st = h.s.getStatus();
  expect(st.httpAttempts).toBe(before.http);
  expect(st.budgetManagerAttempts).toBe(before.budget);
  expect(st.ledger.length).toBe(before.ledger);
  expect(h.t.calls()).toBe(before.calls);
  expect(st.state).toBe("OPEN");
  expect(st.stopReason).toBeNull();
}
const snapshot = (h: ReturnType<typeof harness>) => {
  const st = h.s.getStatus();
  return {
    http: st.httpAttempts,
    budget: st.budgetManagerAttempts,
    ledger: st.ledger.length,
    calls: h.t.calls(),
  };
};

/** Lab C6 harness: a clock that advances 1 ms per read, inert timers, and an owner check that reads the clock. */
const steppingRun = async (o: {
  ownerDeadline?: number;
  dispatchBeforeMs?: number;
  lifetimeMs?: number;
}) => {
  let now = T0;
  const ownerReads: number[] = [];
  const clock = () => now++;
  const timers: PaperRequestSessionTimers = { setTimeout: () => ({}), clearTimeout: () => {} };
  let calls = 0;
  const fetchFn = (async () => {
    calls++;
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const s = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    fetchFn,
    limits: {
      ...baselineLimits(),
      ...(o.lifetimeMs === undefined ? {} : { lifetimeMs: o.lifetimeMs }),
    },
    clock,
    timers,
  });
  s.open();
  const request: PaperRequestDispatch = req(1, {
    refusal: () => {
      const t = clock();
      ownerReads.push(t);
      return o.ownerDeadline !== undefined && t >= o.ownerDeadline ? "OWNER_DEADLINE" : null;
    },
    ...(o.dispatchBeforeMs === undefined ? {} : { dispatchBeforeMs: o.dispatchBeforeMs }),
  });
  const x = await s.dispatch(request);
  return { x, ownerReads, calls, st: s.getStatus() };
};

describe("S1: opt-in dispatch window at the dispatch timestamp (contract rev 5.2 §4.3)", () => {
  it("V5-T6: the end is exclusive. A timestamp of dispatchBeforeMs − 1 dispatches and is the ledger's dispatchedAtMs", async () => {
    const h = harness();
    const p = h.s.dispatch(req(1, { dispatchBeforeMs: T0 + 1 }));
    await h.vt.advanceTo(T0 + 1_000);
    const x = await p;
    expect(x.dispatched).toBe(true);
    expect(x.entry?.dispatchedAtMs).toBe(T0);
    expect(h.s.getStatus().httpAttempts).toBe(1);
    expect(h.s.getStatus().refusalsByReason).toEqual({});
  });

  it("V5-T6: a timestamp equal to dispatchBeforeMs is refused DISPATCH_WINDOW_CLOSED, uncharged, and the session keeps running", async () => {
    const h = harness();
    const before = snapshot(h);
    const p = h.s.dispatch(req(1, { dispatchBeforeMs: T0 }));
    await h.vt.advanceTo(T0 + 1_000);
    const x = await p;
    expect(x).toEqual({
      dispatched: false,
      ok: false,
      bodyComplete: false,
      error: "DISPATCH_WINDOW_CLOSED",
    });
    expectUncharged(h, before);
    expect(h.s.getStatus().refusalsByReason).toEqual({ DISPATCH_WINDOW_CLOSED: 1 });
    // The next request, without a window, dispatches at once: the refusal did not pace the lane.
    const q = h.s.dispatch(req(2));
    await h.vt.advanceTo(T0 + 5_000);
    const y = await q;
    expect(y.dispatched).toBe(true);
    expect(y.entry?.seq).toBe(1);
    expect(y.entry?.dispatchedAtMs).toBe(T0 + 1_000);
  });

  it("V5-T6: a request paced past its end is refused at the paced timestamp, not before the wait", async () => {
    const h = harness([100, 100]);
    const a = h.s.dispatch(req(1));
    // Paced to T0 + 2,500, which equals its exclusive end.
    const b = h.s.dispatch(req(2, { dispatchBeforeMs: T0 + PACING_MS }));
    // Paced to T0 + 2,500 as well (the refused request did not move the lane's last dispatch).
    const c = h.s.dispatch(req(3, { dispatchBeforeMs: T0 + PACING_MS + 1 }));
    await h.vt.advanceTo(T0 + 10_000);
    const [x, y, z] = await Promise.all([a, b, c]);
    expect(x.entry?.dispatchedAtMs).toBe(T0);
    expect(y.error).toBe("DISPATCH_WINDOW_CLOSED");
    expect(z.dispatched).toBe(true);
    expect(z.entry?.seq).toBe(2);
    expect(z.entry?.dispatchedAtMs).toBe(T0 + PACING_MS);
    const st = h.s.getStatus();
    expect(st.httpAttempts).toBe(2);
    expect(st.ledger.map((e) => e.requestedIdentity)).toEqual(["SYNTHETIC_1", "SYNTHETIC_3"]);
  });

  it("V5-T7: the start is inclusive. dispatchNotBeforeMs itself dispatches; one ms later as a start refuses", async () => {
    const h = harness();
    const p = h.s.dispatch(req(1, { dispatchNotBeforeMs: T0 }));
    await h.vt.advanceTo(T0 + 1_000);
    expect((await p).entry?.dispatchedAtMs).toBe(T0);

    const g = harness();
    const before = snapshot(g);
    const q = g.s.dispatch(req(1, { dispatchNotBeforeMs: T0 + 1 }));
    await g.vt.advanceTo(T0 + 1_000);
    expect((await q).error).toBe("DISPATCH_WINDOW_CLOSED");
    expectUncharged(g, before);
  });

  it("Lab C6: an owner check passing at deadline − 2 is followed by a dispatch stamped exactly at the deadline; the session window refuses it uncharged", async () => {
    // Discover the deterministic dispatch timestamp.
    const probe = await steppingRun({});
    const stamp = probe.x.entry!.dispatchedAtMs;
    expect(probe.ownerReads.at(-1)).toBe(stamp - 2);

    // V4 behaviour (no session window): the owner's own deadline check passes at deadline − 2, and
    // the dispatch is stamped exactly at the deadline and charged. This is the C6 race.
    const v4 = await steppingRun({ ownerDeadline: stamp });
    expect(v4.ownerReads.at(-1)).toBe(stamp - 2);
    expect(v4.x.dispatched).toBe(true);
    expect(v4.x.entry?.dispatchedAtMs).toBe(stamp);
    expect(v4.st.httpAttempts).toBe(1);

    // S1: the same race with the session window at the same deadline is refused at the timestamp.
    const s1 = await steppingRun({ ownerDeadline: stamp, dispatchBeforeMs: stamp });
    expect(s1.ownerReads.at(-1)).toBe(stamp - 2);
    expect(s1.x.error).toBe("DISPATCH_WINDOW_CLOSED");
    expect(s1.calls).toBe(0);
    expect(s1.st.httpAttempts).toBe(0);
    expect(s1.st.budgetManagerAttempts).toBe(0);
    expect(s1.st.ledger).toEqual([]);
    expect(s1.st.state).toBe("OPEN");
    expect(s1.st.refusalsByReason).toEqual({ DISPATCH_WINDOW_CLOSED: 1 });
  });

  it("the lifetime check runs first: a dispatch stamped exactly at the session deadline is LIFETIME_EXPIRED (terminal), even when the window also excludes it", async () => {
    const probe = await steppingRun({});
    const stamp = probe.x.entry!.dispatchedAtMs;
    const openedAt = probe.st.openedAtMs!;
    const r = await steppingRun({ lifetimeMs: stamp - openedAt, dispatchBeforeMs: stamp });
    expect(r.st.deadlineMs).toBe(stamp);
    expect(r.x.error).toBe("LIFETIME_EXPIRED");
    expect(r.st.stopReason).toBe("LIFETIME_EXPIRED");
    expect(r.st.refusalsByReason).toEqual({ LIFETIME_EXPIRED: 1 });
    expect(r.calls).toBe(0);
    expect(r.st.ledger).toEqual([]);
  });

  it("an invalid window is refused DISPATCH_WINDOW_INVALID before any clock read: uncharged, no ledger entry, session running", async () => {
    const invalid: Partial<PaperRequestDispatch>[] = [
      { dispatchBeforeMs: 1.5 },
      { dispatchBeforeMs: Number.NaN },
      { dispatchBeforeMs: Number.POSITIVE_INFINITY },
      { dispatchNotBeforeMs: -0.5 },
      { dispatchNotBeforeMs: Number.MAX_SAFE_INTEGER + 2 },
      { dispatchBeforeMs: "1000" as unknown as number },
      { dispatchNotBeforeMs: T0 + 10, dispatchBeforeMs: T0 + 10 },
      { dispatchNotBeforeMs: T0 + 11, dispatchBeforeMs: T0 + 10 },
    ];
    const h = harness();
    for (const [i, extra] of invalid.entries()) {
      const before = snapshot(h);
      const reads = h.vt.reads();
      const x = await h.s.dispatch(req(i + 1, extra));
      expect(x.error).toBe("DISPATCH_WINDOW_INVALID");
      expect(h.vt.reads()).toBe(reads);
      expectUncharged(h, before);
    }
    expect(h.s.getStatus().refusalsByReason).toEqual({ DISPATCH_WINDOW_INVALID: invalid.length });
  });

  it("V4-R2: without the fields the S0 golden is reproduced (results, ledger, refusals, clock reads, timers)", async () => {
    expect(await runAllBaselines()).toEqual(JSON.parse(readFileSync(V4_BASELINE_GOLDEN, "utf8")));
  });

  it("V4-R2: with an always-open window on every request, the S0 golden is reproduced byte for byte, clock reads included", async () => {
    const open = await runAllBaselines((r) => ({
      ...r,
      dispatchNotBeforeMs: 0,
      dispatchBeforeMs: Number.MAX_SAFE_INTEGER,
    }));
    expect(open).toEqual(JSON.parse(readFileSync(V4_BASELINE_GOLDEN, "utf8")));
  });
});
