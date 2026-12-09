/**
 * S0 V4 baseline for PaperRequestSession (V5 offline foundation; offline, synthetic, virtual time).
 *
 * Captured at 9cc5078 before any V5 change. Each scenario drives the real session with a virtual
 * clock that counts its reads, injected timers that count what the session arms, and a fake
 * transport; no network, credential or real timer decides anything. The golden records, per
 * scenario, every exchange result, the session status (ledger, refusals by reason, counters), the
 * number of clock reads and the number of timers armed. V4-R2: after a V5 change, the same
 * scenarios without the new dispatch-window fields must reproduce these bytes exactly.
 *
 * Set V5_S0_WRITE_GOLDENS=1 to (re)write the golden; otherwise the golden is compared.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PAPER_REQUEST_LANES,
  PaperRequestSession,
  type PaperRequestDispatch,
  type PaperRequestExchange,
  type PaperRequestSessionLimits,
} from "./PaperRequestSession.js";

export const V4_BASELINE_GOLDEN = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "__goldens__",
  "paper-request-session-v4-baseline.json",
);

const T0 = 1_000_000;
const PACING_MS = 2_500;

export function baselineLimits(o: { maxHttp?: number; laneMax?: number } = {}) {
  const lanes: Record<string, unknown> = {};
  for (const lane of PAPER_REQUEST_LANES) {
    lanes[lane] =
      lane === "SOLANA_RPC"
        ? { maxAttempts: o.laneMax ?? 6, pacingMs: PACING_MS, maxResponseBytes: 16_384 }
        : { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 };
  }
  return {
    lifetimeMs: 120_000,
    maxHttpAttempts: o.maxHttp ?? 8,
    requestTimeoutMs: 10_000,
    lanes: lanes as PaperRequestSessionLimits["lanes"],
  } satisfies PaperRequestSessionLimits;
}

/** Virtual time: one ordered queue for the session's timers and the fake transport's replies. */
export function virtualTime() {
  let now = T0;
  let reads = 0;
  let armed = 0;
  let seq = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  const add = (at: number, fn: () => void) => {
    const id = ++seq;
    queue.set(id, { at, fn });
    return id;
  };
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r));
  };
  return {
    clock: () => {
      reads++;
      return now;
    },
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        armed++;
        return add(now + Math.max(0, ms), fn);
      },
      clearTimeout: (h: unknown) => {
        queue.delete(h as number);
      },
    },
    later: (ms: number, fn: () => void) => add(now + ms, fn),
    cancel: (id: number) => queue.delete(id),
    now: () => now,
    reads: () => reads,
    armed: () => armed,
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

type VT = ReturnType<typeof virtualTime>;

/** A transport that answers each POST after its scripted delay, or never; honours abort. */
export function fakeTransport(vt: VT, delays: (number | null)[]) {
  let calls = 0;
  const fetchFn = ((_url: string, init: RequestInit) => {
    const delay = calls < delays.length ? delays[calls]! : 100;
    calls++;
    return new Promise<Response>((resolve, reject) => {
      const signal = init.signal as AbortSignal;
      let id: number | null = null;
      if (delay !== null) {
        id = vt.later(delay, () =>
          resolve(new Response('{"jsonrpc":"2.0","id":1,"result":null}', { status: 200 })),
        );
      }
      signal.addEventListener(
        "abort",
        () => {
          if (id !== null) vt.cancel(id);
          reject(new DOMException("aborted", "AbortError"));
        },
        { once: true },
      );
    });
  }) as unknown as typeof fetch;
  return { fetchFn, calls: () => calls };
}

export function req(n: number, extra: Partial<PaperRequestDispatch> = {}): PaperRequestDispatch {
  return {
    lane: "SOLANA_RPC",
    owner: "FLOW",
    purpose: "SYNTHETIC_PURPOSE",
    requestedIdentity: `SYNTHETIC_${n}`,
    url: "https://synthetic.invalid/rpc",
    method: "POST",
    body: `{"jsonrpc":"2.0","id":${n}}`,
    jsonRpcId: n,
    ...extra,
  };
}

const plain = (x: PaperRequestExchange) => ({
  dispatched: x.dispatched,
  ok: x.ok,
  status: x.status ?? null,
  bodyComplete: x.bodyComplete,
  error: x.error ?? null,
  seq: x.entry?.seq ?? null,
});

export interface BaselineScenario {
  readonly name: string;
  readonly limits?: { maxHttp?: number; laneMax?: number };
  readonly delays: (number | null)[];
  /** Issues the scenario's requests; `decorate` adds fields to every request (V4-R2 reruns). */
  readonly run: (
    s: PaperRequestSession,
    vt: VT,
    decorate: (r: PaperRequestDispatch) => PaperRequestDispatch,
  ) => Promise<PaperRequestExchange[]>;
  readonly until: number;
}

export const BASELINE_SCENARIOS: readonly BaselineScenario[] = [
  {
    name: "paced-pair",
    delays: [100, 100],
    until: T0 + 10_000,
    run: async (s, vt, d) => {
      const a = s.dispatch(d(req(1)));
      const b = s.dispatch(d(req(2)));
      await vt.advanceTo(T0 + 10_000);
      return Promise.all([a, b]);
    },
  },
  {
    name: "slow-response-holds-the-lane",
    delays: [7_000, 100],
    until: T0 + 20_000,
    run: async (s, vt, d) => {
      const a = s.dispatch(d(req(1)));
      await vt.advanceTo(T0 + 108);
      const b = s.dispatch(d(req(2)));
      await vt.advanceTo(T0 + 20_000);
      return Promise.all([a, b]);
    },
  },
  {
    name: "owner-timeout",
    delays: [null, 100],
    until: T0 + 20_000,
    run: async (s, vt, d) => {
      const a = s.dispatch(d(req(1, { timeoutMs: 5_000 })));
      const b = s.dispatch(d(req(2)));
      await vt.advanceTo(T0 + 20_000);
      return Promise.all([a, b]);
    },
  },
  {
    name: "linked-abort",
    delays: [null],
    until: T0 + 5_000,
    run: async (s, vt, d) => {
      const c = new AbortController();
      const a = s.dispatch(d(req(1, { linkSignals: () => [c.signal] })));
      await vt.advanceTo(T0 + 1_000);
      c.abort();
      await vt.advanceTo(T0 + 5_000);
      return Promise.all([a]);
    },
  },
  {
    name: "owner-refusal-before-and-after-pacing",
    delays: [100, 100],
    until: T0 + 10_000,
    run: async (s, vt, d) => {
      let calls = 0;
      const a = s.dispatch(d(req(1)));
      const b = s.dispatch(d(req(2, { refusal: () => (++calls >= 2 ? "OWNER_LATE" : null) })));
      const c = s.dispatch(d(req(3, { refusal: () => "OWNER_EARLY" })));
      await vt.advanceTo(T0 + 10_000);
      return Promise.all([a, b, c]);
    },
  },
  {
    name: "precondition-decline",
    delays: [100],
    until: T0 + 5_000,
    run: async (s, vt, d) => {
      const a = s.dispatch(d(req(1, { precondition: () => "PRECONDITION_DECLINED" })));
      await vt.advanceTo(T0 + 5_000);
      return Promise.all([a]);
    },
  },
  {
    name: "wait-signal-cancels-pacing",
    delays: [100, 100],
    until: T0 + 10_000,
    run: async (s, vt, d) => {
      const c = new AbortController();
      const a = s.dispatch(d(req(1)));
      const b = s.dispatch(d(req(2, { waitSignals: [c.signal] })));
      await vt.advanceTo(T0 + 1_000);
      c.abort();
      await vt.advanceTo(T0 + 10_000);
      return Promise.all([a, b]);
    },
  },
  {
    name: "lane-ceiling",
    limits: { maxHttp: 8, laneMax: 2 },
    delays: [100, 100, 100],
    until: T0 + 12_000,
    run: async (s, vt, d) => {
      const a = s.dispatch(d(req(1)));
      const b = s.dispatch(d(req(2)));
      const c = s.dispatch(d(req(3)));
      await vt.advanceTo(T0 + 12_000);
      return Promise.all([a, b, c]);
    },
  },
];

export async function runBaseline(
  sc: BaselineScenario,
  decorate: (r: PaperRequestDispatch) => PaperRequestDispatch = (r) => r,
) {
  const vt = virtualTime();
  const t = fakeTransport(vt, sc.delays);
  const s = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    fetchFn: t.fetchFn,
    limits: baselineLimits(sc.limits),
    clock: vt.clock,
    timers: vt.timers,
  });
  s.open();
  const results = await sc.run(s, vt, decorate);
  const st = s.getStatus();
  return {
    results: results.map(plain),
    status: {
      state: st.state,
      stopReason: st.stopReason,
      httpAttempts: st.httpAttempts,
      budgetManagerAttempts: st.budgetManagerAttempts,
      attemptsByLane: st.attemptsByLane,
      maxConcurrentByLane: st.maxConcurrentByLane,
      inFlight: st.inFlight,
      ledger: st.ledger,
      refusalsByReason: st.refusalsByReason,
    },
    fetchCalls: t.calls(),
    clockReads: vt.reads(),
    timersArmed: vt.armed(),
  };
}

export async function runAllBaselines(
  decorate?: (r: PaperRequestDispatch) => PaperRequestDispatch,
) {
  const out: Record<string, unknown> = {};
  for (const sc of BASELINE_SCENARIOS) out[sc.name] = await runBaseline(sc, decorate);
  return JSON.parse(JSON.stringify(out)) as Record<string, unknown>;
}
