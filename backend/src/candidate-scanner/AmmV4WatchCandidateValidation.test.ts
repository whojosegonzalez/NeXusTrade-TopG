/**
 * Watched candidate validation (offline). Positive discovery evidence is GENUINE collector output:
 * the reviewed BoundedAmmV4CreationWatch runs against a scripted in-memory transport on the shared
 * virtual scheduler. Negative cases clone that output and change one thing. Every response, key and
 * value is SYNTHETIC; no real network, socket or daemon.
 */
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  validateWatchedDiscoveryEvidence,
  evaluateWatchCandidateEvidence,
  executeWatchCandidateValidation,
  precheckExchangeFromEvidence,
  computeWatchValidationDeadline,
  PROVISIONAL_TARGET_DISCLAIMER,
  DEFAULT_WATCH_VALIDATION_LIMITS,
  REVIEWED_SUBSCRIPTION_PAYLOAD,
  REVIEWED_WATCH_POLICY,
  FOUR_HOUR_REVIEWED_WATCH_POLICY,
  OVERALL_SESSION_DEADLINE_MS,
  REVIEWED_WATCH_RUN_POLICIES,
  WATCH_RUN_POLICY_15M,
  WATCH_RUN_POLICY_4H,
  WATCH_RUN_POLICY_4H_R1,
  WATCH_RUN_POLICY_4H_R1_M210,
  WATCH_RUN_POLICY_8H_R1_M210,
  WATCH_TIMING_TOLERANCE_MS,
  DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
  FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY,
  FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  MARKET_DISPATCH_CUTOFF_REACHED,
  MARKET_DISPATCH_WINDOW_EMPTY,
  computeWatchMarketDispatchWindow,
  resolveWatchValidationLimits,
  reviewedWatchRunPolicyForRecord,
  watchHistoryPolicyViolations,
  type ReviewedWatchRunPolicy,
  type WatchCandidateValidationResult,
} from "./AmmV4WatchCandidateValidation.js";
import {
  RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION,
  PLANNING_START_WINDOW,
  RPC_URL_PLACEHOLDER,
  type PrecheckExchange,
} from "../scripts/fresh-amm-v4-precheck.js";
import { WSOL_MINT } from "../research/pilot/RaydiumAmmParser.js";
import {
  BoundedAmmV4CreationWatch,
  DEFAULT_CREATION_WATCH_LIMITS,
  FOUR_HOUR_CREATION_WATCH_LIMITS,
  FOUR_HOUR_RECONNECT_WATCH_LIMITS,
  EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
  type BoundedAmmV4CreationWatchLimits,
  type BoundedAmmV4CreationWatchResult,
} from "./BoundedAmmV4CreationWatch.js";
import type { ISolanaKeepaliveWebSocketTransport } from "./RaydiumTransportObservationProbe.js";
import type { PaperRequestExchangeEvidence } from "./PaperRequestSession.js";
import {
  START_MS,
  TEST_RPC_URL,
  VirtualScheduler,
  drive,
  initTransactionResult,
  marketResponse,
  POOL,
  MINT,
} from "../scripts/fresh-amm-v4-precheck.test-support.js";

/** Parsed or cloned JSON shapes, checked by the assertions. */
type Loose = ReturnType<typeof JSON.parse>;

const VALID_SIG_A =
  "CeD7gRMFdZKnrBxCWczhvDmfAz4ke5NFKvqAi9jSwzCQReUhecVgBJb112WuuR9eVmzFDwMsQDWEa1WWhbF3aoB";
const VALID_SIG_B =
  "QHREMqhWG7eahNuQ2EzQqSYKLy8WH9jVerfLRJTttyPorHxQJDzMMcB1142poqJHzYyVSsijoS1U9222QBV6AbM";
const NOTIFY_AT = START_MS + 10_000;
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** SYNTHETIC scripted WebSocket transport (in memory). */
class ScriptedTransport implements ISolanaKeepaliveWebSocketTransport {
  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners: Record<string, ((...args: never[]) => void)[]> = {};

  on = ((event: string, listener: (...args: never[]) => void) => {
    (this.listeners[event] ??= []).push(listener);
  }) as ISolanaKeepaliveWebSocketTransport["on"];

  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
  terminate(): void {
    this.readyState = 3;
  }
  ping(data?: Buffer): void {
    for (const l of this.listeners.pong ?? []) (l as (d: Buffer) => void)(data ?? Buffer.alloc(0));
  }
  open(): void {
    this.readyState = 1;
    for (const l of this.listeners.open ?? []) (l as () => void)();
  }
  message(data: string | Buffer): void {
    for (const l of this.listeners.message ?? []) (l as (d: string | Buffer) => void)(data);
  }
}

const ACK = JSON.stringify({ jsonrpc: "2.0", id: 1, result: 42 });
function notificationFrame(
  o: {
    subscription?: number;
    slot?: number;
    signature?: string;
    err?: unknown;
    jsonrpc?: string;
  } = {},
): string {
  return JSON.stringify({
    jsonrpc: o.jsonrpc ?? "2.0",
    method: "logsNotification",
    params: {
      subscription: o.subscription ?? 42,
      result: {
        context: { slot: o.slot ?? 250_000 },
        value: {
          err: o.err === undefined ? null : o.err,
          signature: o.signature ?? VALID_SIG_A,
          logs: ["Program log: initialize2"],
        },
      },
    },
  });
}
const DEFAULT_SCRIPT = [
  { atMs: 600, data: ACK },
  { atMs: 10_000, data: notificationFrame() },
];

/** Runs the REVIEWED collector against a scripted transport and returns its genuine result. */
async function captureWatch(
  script: readonly { atMs: number; data: string }[] = DEFAULT_SCRIPT,
  limits?: Partial<BoundedAmmV4CreationWatchLimits>,
) {
  const sched = new VirtualScheduler(START_MS);
  const transport = new ScriptedTransport();
  const watch = new BoundedAmmV4CreationWatch({
    wssUrl: "wss://synthetic.invalid/watch",
    clock: () => sched.now,
    timers: {
      setTimeout: (fn: () => void, ms: number) => sched.add(fn, ms, "harness"),
      clearTimeout: (h: unknown) => sched.clear(h),
    },
    transportFactory: () => transport,
    ...(limits ? { limits } : {}),
  });
  const running = watch.start();
  transport.open();
  for (const s of script) sched.at(START_MS + s.atMs, () => transport.message(s.data));
  const watchResult = await drive(sched, running);
  const timers = {
    setTimeout: (fn: () => void, ms: number) => sched.add(fn, ms, "provider"),
    clearTimeout: (h: unknown) => sched.clear(h),
  };
  return { sched, timers, watchResult, transport };
}

const advanceTo = (sched: VirtualScheduler, atMs: number) =>
  drive(sched, new Promise<void>((resolve) => sched.at(atMs, resolve)));

/** A mutable clone of genuine (deep-frozen) collector output. */
function tamper(
  r: BoundedAmmV4CreationWatchResult,
  edit: (x: Loose) => void,
): BoundedAmmV4CreationWatchResult {
  const copy = structuredClone(r) as Loose;
  edit(copy);
  return copy as BoundedAmmV4CreationWatchResult;
}

/** Recomputes the collector's message and byte counters from the frames (isolates other defects). */
function recount(x: Loose): void {
  const incoming = (x.observations.applicationFrames as Loose[]).filter(
    (f) => f.direction === "INCOMING",
  );
  x.observations.messagesReceivedCount = incoming.length;
  x.observations.payloadBytesReceived = incoming.reduce(
    (n: number, f: Loose) => n + (f.byteLength as number),
    0,
  );
}

function setPayload(x: Loose, index: number, payload: string): void {
  const f = x.observations.applicationFrames[index];
  f.payload = payload;
  f.byteLength = Buffer.byteLength(payload, "utf8");
  recount(x);
}

function makeMockFetch(
  sched: VirtualScheduler,
  options?: {
    rpcStatus?: number;
    rpcResponse?: unknown;
    marketStatus?: number;
    marketResponse?: unknown;
    marketRawBody?: Buffer;
    delayMs?: number;
    onCall?: (info: { url: string; method: string; body: unknown }) => void;
  },
) {
  const delay = (signal?: AbortSignal | null) =>
    new Promise<void>((resolve, reject) => {
      const id = sched.add(() => resolve(), options?.delayMs ?? 100, "harness");
      signal?.addEventListener(
        "abort",
        () => {
          sched.clear(id);
          reject(new Error("aborted"));
        },
        { once: true },
      );
    });

  return (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const isRpc = url.startsWith(TEST_RPC_URL);
    let parsedBody: unknown = null;
    if (init?.body) {
      try {
        parsedBody = JSON.parse(String(init.body));
      } catch {
        parsedBody = String(init.body);
      }
    }
    options?.onCall?.({ url, method: init?.method ?? "GET", body: parsedBody });
    await delay(init?.signal);

    if (isRpc) {
      const status = options?.rpcStatus ?? 200;
      if (status !== 200) {
        return new Response(JSON.stringify({ error: "RPC error" }), {
          status,
          headers: { "content-type": "application/json" },
        });
      }
      const reqId = (parsedBody as { id?: number } | null)?.id ?? 1;
      const resp = options?.rpcResponse ?? {
        jsonrpc: "2.0",
        id: reqId,
        result: initTransactionResult({
          signature: VALID_SIG_A,
          slot: 250_000,
          blockTime: Math.floor(START_MS / 1000) - 300,
          openTime: Math.floor(START_MS / 1000) - 290,
        }),
      };
      return new Response(JSON.stringify(resp), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    const status = options?.marketStatus ?? 200;
    if (status !== 200) return new Response("Market error", { status });
    if (options?.marketRawBody)
      return new Response(new Uint8Array(options.marketRawBody), { status: 200 });
    const resp = options?.marketResponse ?? marketResponse(START_MS - 300_000);
    return new Response(JSON.stringify(resp), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

type Env = Awaited<ReturnType<typeof captureWatch>>;
function validate(
  env: Env,
  extra: Partial<Parameters<typeof executeWatchCandidateValidation>[0]> & {
    fetchFn: typeof fetch;
  },
): Promise<WatchCandidateValidationResult> {
  return drive(
    env.sched,
    executeWatchCandidateValidation({
      watchResult: env.watchResult,
      rpcUrl: `${TEST_RPC_URL}/?key=SYNTHETIC-secret-key-123`,
      clock: () => env.sched.now,
      timers: env.timers,
      ...extra,
    }),
  );
}

/** An AbortController whose currently registered abort listeners can be counted. */
function trackedController() {
  const controller = new AbortController();
  const signal = controller.signal;
  const registered = new Set<unknown>();
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((type: string, listener: unknown, opts?: unknown) => {
    if (type === "abort") registered.add(listener);
    add(type, listener as EventListener, opts as AddEventListenerOptions);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, listener: unknown, opts?: unknown) => {
    if (type === "abort") registered.delete(listener);
    remove(type, listener as EventListener, opts as EventListenerOptions);
  }) as typeof signal.removeEventListener;
  return { controller, registered };
}

describe("AmmV4WatchCandidateValidation", () => {
  it("TC-V01: genuine collector evidence validates to TARGET_SELECTED with distinct timestamps and exactly 2 HTTP requests", async () => {
    const env = await captureWatch();
    // The positive fixture is real collector output.
    expect(env.watchResult.status).toBe("NOTIFICATION_CAPTURED");
    expect(env.transport.sent).toEqual([REVIEWED_SUBSCRIPTION_PAYLOAD]);

    const calls: { url: string; method: string }[] = [];
    const result = await validate(env, {
      fetchFn: makeMockFetch(env.sched, { onCall: (c) => calls.push(c) }),
    });

    expect(result).toMatchObject({ ok: true, outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain(TEST_RPC_URL);
    expect(calls[1]!.url).toContain("https://api.dexscreener.com/latest/dex/tokens/");
    expect(result.validationDeadlineAtMs).toBe(NOTIFY_AT + 30_000);

    const target = result.target!;
    expect(target).toMatchObject({
      poolId: POOL,
      mintAddress: MINT,
      quoteMint: WSOL_MINT,
      orientation: "CANDIDATE_BASE_WSOL_QUOTE",
      eligibility: PROVISIONAL_TARGET_DISCLAIMER,
    });
    expect(target.initialization).toMatchObject({
      signature: VALID_SIG_A,
      slot: 250_000,
      transactionBlockTimeSec: Math.floor(START_MS / 1000) - 300,
      instructionRequestedOpenTimeSec: Math.floor(START_MS / 1000) - 290,
    });
    expect(target.market.pairCreatedAtMs).toBe(START_MS - 300_000);
    expect(target.market.runnerOpenTimeSec).toBe(Math.floor((START_MS - 300_000) / 1000));
    expect(target.startWindow).toMatchObject({
      basis: PLANNING_START_WINDOW.basis,
      minAgeSec: PLANNING_START_WINDOW.minAgeSec,
      maxAgeSec: PLANNING_START_WINDOW.maxAgeSec,
    });
    expect(DEFAULT_WATCH_VALIDATION_LIMITS).toMatchObject({
      validationWindowMs: 30_000,
      maxHttpAttempts: 2,
    });

    const direct = validateWatchedDiscoveryEvidence(env.watchResult);
    expect(direct).toMatchObject({
      ok: true,
      discovery: {
        signature: VALID_SIG_A,
        subscriptionId: 42,
        notificationReceivedAtMs: NOTIFY_AT,
        watchStartedAtMs: START_MS,
      },
    });
    expect(result.exchanges.map((e) => e.purpose)).toEqual([
      "PRECHECK_TRANSACTION",
      "PRECHECK_MARKET",
    ]);
    expect(result.exchanges[0]!.request.url).toBe(RPC_URL_PLACEHOLDER);
    expect(JSON.stringify(result).includes("SYNTHETIC-secret-key-123")).toBe(false);
  });

  it("TC-V02: pre-send rejection on unsuitable watch status or null notification with zero HTTP sends", async () => {
    const env = await captureWatch();
    const calls: unknown[] = [];
    const fetchFn = makeMockFetch(env.sched, { onCall: (c) => calls.push(c) });
    for (const watchResult of [
      tamper(env.watchResult, (x) => {
        x.status = "KEEPALIVE_TIMEOUT";
      }),
      tamper(env.watchResult, (x) => {
        x.notification = null;
      }),
    ]) {
      const r = await validate({ ...env, watchResult }, { fetchFn });
      expect(r).toMatchObject({
        ok: false,
        outcome: "DISCOVERY_EVIDENCE_INVALID",
        httpAttempts: 0,
      });
    }
    expect(calls).toHaveLength(0);
  });

  it("TC-V03: pre-send rejection on tampered discovery frames and metadata with zero HTTP sends", async () => {
    const env = await captureWatch();
    const calls: unknown[] = [];
    const fetchFn = makeMockFetch(env.sched, { onCall: (c) => calls.push(c) });
    const cases: [string, BoundedAmmV4CreationWatchResult, string][] = [
      [
        "other fee destination",
        tamper(env.watchResult, (x) =>
          setPayload(
            x,
            0,
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "logsSubscribe",
              params: [
                { mentions: ["11111111111111111111111111111111"] },
                { commitment: "confirmed" },
              ],
            }),
          ),
        ),
        "DISCOVERY_TAMPERED",
      ],
      [
        "observation subscription id",
        tamper(env.watchResult, (x) => {
          x.observations.subscriptionId = 999;
        }),
        "DISCOVERY_TAMPERED",
      ],
      [
        "failed last notification",
        tamper(env.watchResult, (x) =>
          setPayload(x, 2, notificationFrame({ err: { InstructionError: [0, "Custom"] } })),
        ),
        "DISCOVERY_EVIDENCE_INVALID",
      ],
      [
        "metadata signature",
        tamper(env.watchResult, (x) => {
          x.notification.signature = VALID_SIG_B;
        }),
        "DISCOVERY_TAMPERED",
      ],
      [
        "metadata slot",
        tamper(env.watchResult, (x) => {
          x.notification.slot = 999_999;
        }),
        "DISCOVERY_TAMPERED",
      ],
    ];
    for (const [label, watchResult, outcome] of cases) {
      const r = await validate({ ...env, watchResult }, { fetchFn });
      expect(r.outcome, label).toBe(outcome);
      expect(r.httpAttempts, label).toBe(0);
    }
    expect(calls).toHaveLength(0);
  });

  it("TC-V04: pre-send rejection on collector cleanup failure with zero HTTP sends", async () => {
    const env = await captureWatch();
    const calls: unknown[] = [];
    const r = await validate(
      {
        ...env,
        watchResult: tamper(env.watchResult, (x) => {
          x.observations.cleanupFailed = true;
          x.observations.cleanupFailureReason = "SYNTHETIC close failure";
        }),
      },
      { fetchFn: makeMockFetch(env.sched, { onCall: (c) => calls.push(c) }) },
    );
    expect(r).toMatchObject({ outcome: "DISCOVERY_EVIDENCE_INVALID", httpAttempts: 0 });
    expect(calls).toHaveLength(0);
  });

  it("TC-V05: pre-send rejection on an expired validation deadline (receipt + 30 s from the frame)", async () => {
    const env = await captureWatch();
    await advanceTo(env.sched, NOTIFY_AT + 30_000);
    const calls: unknown[] = [];
    const r = await validate(env, {
      fetchFn: makeMockFetch(env.sched, { onCall: (c) => calls.push(c) }),
    });
    expect(r).toMatchObject({
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      httpAttempts: 0,
      validationDeadlineAtMs: NOTIFY_AT + 30_000,
    });
    expect(calls).toHaveLength(0);
    expect(env.sched.count("provider")).toBe(0);
  });

  it("TC-V06: Solana RPC failure halts with exactly 1 attempt and zero DexScreener calls", async () => {
    const env = await captureWatch();
    const calls: { url: string }[] = [];
    const r = await validate(env, {
      fetchFn: makeMockFetch(env.sched, { rpcStatus: 500, onCall: (c) => calls.push(c) }),
    });
    expect(r).toMatchObject({ ok: false, outcome: "TRANSACTION_REQUEST_FAILED", httpAttempts: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain(TEST_RPC_URL);
  });

  it("TC-V07: a non-matching transaction halts with exactly 1 attempt", async () => {
    const env = await captureWatch();
    const calls: unknown[] = [];
    const r = await validate(env, {
      fetchFn: makeMockFetch(env.sched, {
        rpcResponse: {
          jsonrpc: "2.0",
          id: 1,
          result: initTransactionResult({
            signature: VALID_SIG_A,
            slot: 250_000,
            blockTime: Math.floor(START_MS / 1000) - 300,
            feeDestination: "11111111111111111111111111111111",
          }),
        },
        onCall: (c) => calls.push(c),
      }),
    });
    expect(r).toMatchObject({ ok: false, outcome: "TRANSACTION_NONMATCH", httpAttempts: 1 });
    expect(r.reason).toContain("FEE_DESTINATION_MISMATCH");
    expect(calls).toHaveLength(1);
  });

  it("TC-V08: market request failure or non-match halts after 2 attempts", async () => {
    const a = await captureWatch();
    expect(
      await validate(a, { fetchFn: makeMockFetch(a.sched, { marketStatus: 500 }) }),
    ).toMatchObject({ outcome: "MARKET_REQUEST_FAILED", httpAttempts: 2 });
    const b = await captureWatch();
    expect(
      await validate(b, {
        fetchFn: makeMockFetch(b.sched, { marketResponse: { schemaVersion: "1.0.0", pairs: [] } }),
      }),
    ).toMatchObject({ outcome: "MARKET_NONMATCH", reason: "NO_PAIRS", httpAttempts: 2 });
  });

  it("TC-V09: a closed start window preserves the candidate target with a false outcome", async () => {
    const env = await captureWatch();
    const oldPairCreatedAtMs = START_MS - 800_000;
    const r = await validate(env, {
      fetchFn: makeMockFetch(env.sched, { marketResponse: marketResponse(oldPairCreatedAtMs) }),
    });
    expect(r).toMatchObject({
      ok: false,
      outcome: "START_WINDOW_ALREADY_CLOSED",
      reason: "PAIR_CREATED_AT_AGE_BEYOND_WINDOW",
      httpAttempts: 2,
    });
    expect(r.target!.market.pairCreatedAtMs).toBe(oldPairCreatedAtMs);
  });

  it("TC-V10: the first 429 halts dispatch immediately", async () => {
    const env = await captureWatch();
    const calls: string[] = [];
    const fetchFn = (async (input: unknown): Promise<Response> => {
      calls.push(String(input));
      await new Promise<void>((resolve) => env.sched.add(() => resolve(), 100, "harness"));
      return new Response("Too Many Requests", { status: 429, headers: { "retry-after": "5" } });
    }) as unknown as typeof fetch;
    const r = await validate(env, { fetchFn });
    expect(r).toMatchObject({ outcome: "TRANSACTION_REQUEST_FAILED", httpAttempts: 1 });
    expect(r.reason).toBe("REQUEST_FAILED:HTTP_429_RECEIVED");
    expect(calls).toHaveLength(1);
    expect(env.sched.count("provider")).toBe(0);
  });

  it("TC-V11: an operator abort before dispatch sends nothing", async () => {
    const env = await captureWatch();
    const { controller, registered } = trackedController();
    controller.abort();
    const calls: unknown[] = [];
    const r = await validate(env, {
      fetchFn: makeMockFetch(env.sched, { onCall: (c) => calls.push(c) }),
      abortSignal: controller.signal,
    });
    expect(r).toMatchObject({ outcome: "OPERATOR_CANCELLED", httpAttempts: 0 });
    expect(calls).toHaveLength(0);
    expect(registered.size).toBe(0);
    expect(env.sched.count("provider")).toBe(0);
  });

  it("TC-V12: offline pure derivation reproduces the live result from recorded evidence", async () => {
    const env = await captureWatch();
    const live = await validate(env, { fetchFn: makeMockFetch(env.sched) });
    expect(live.ok).toBe(true);
    const pure = evaluateWatchCandidateEvidence(live.discovery!, live.exchanges);
    expect(pure.outcome).toBe(live.outcome);
    expect(pure.target).toEqual(live.target);
  });
});

describe("AmmV4WatchCandidateValidation hardening (review of 5ec9ee8)", () => {
  it("TC-V13: receipt time comes from the retained frame; substituted, future or inconsistent timestamps are rejected before sending", async () => {
    const env = await captureWatch();
    const calls: unknown[] = [];
    const fetchFn = makeMockFetch(env.sched, { onCall: (c) => calls.push(c) });

    // The reviewer's reproduction: only notification.receivedAtMs moved to +70 s; started at +40 s.
    await advanceTo(env.sched, START_MS + 40_000 - 1);
    const substituted = tamper(env.watchResult, (x) => {
      x.notification.receivedAtMs = START_MS + 70_000;
    });
    expect(await validate({ ...env, watchResult: substituted }, { fetchFn })).toMatchObject({
      outcome: "DISCOVERY_TAMPERED",
      httpAttempts: 0,
    });

    // Every summary field shifted consistently: the retained frame still says +10 s.
    const shifted = tamper(env.watchResult, (x) => {
      const t = START_MS + 70_000;
      x.notification.receivedAtMs = t;
      x.observations.endedAtMs = t;
      x.observations.durationMs = t - START_MS;
      for (const e of x.observations.events as Loose[]) {
        if (e.type === "NOTIFICATION_QUALIFYING") e.details.receivedAtMs = t;
        if (e.type === "WATCH_TERMINATED") e.details.endedAtMs = t;
      }
    });
    expect(validateWatchedDiscoveryEvidence(shifted)).toMatchObject({
      ok: false,
      status: "DISCOVERY_TAMPERED",
    });
    expect(calls).toHaveLength(0);

    // Future evidence relative to the validation clock is rejected.
    expect(
      validateWatchedDiscoveryEvidence(env.watchResult, { nowMs: NOTIFY_AT - 1 }),
    ).toMatchObject({ ok: false, status: "DISCOVERY_EVIDENCE_INVALID" });

    // The deadline is the strictest of the evidence-derived and caller limits.
    const discovery = (validateWatchedDiscoveryEvidence(env.watchResult) as Loose).discovery;
    expect(computeWatchValidationDeadline(discovery)).toBe(NOTIFY_AT + 30_000);
    expect(
      computeWatchValidationDeadline(discovery, { limits: { validationWindowMs: 60_000 } }),
    ).toBe(NOTIFY_AT + 30_000); // loosening is capped
    expect(
      computeWatchValidationDeadline(discovery, { overallDeadlineAtMs: NOTIFY_AT + 5_000 }),
    ).toBe(NOTIFY_AT + 5_000);
    expect(() =>
      computeWatchValidationDeadline(discovery, { limits: { maxHttpAttempts: 0 } }),
    ).toThrow(/WATCH_VALIDATION_CONFIG_INVALID/);

    // With genuine evidence the run proceeds until exactly receipt + 30 s.
    const fresh = await captureWatch();
    await advanceTo(fresh.sched, NOTIFY_AT + 30_000 - 1);
    const late = await validate(fresh, { fetchFn: makeMockFetch(fresh.sched, { delayMs: 10 }) });
    expect(late.validationDeadlineAtMs).toBe(NOTIFY_AT + 30_000);
    expect(late.outcome).toBe("VALIDATION_DEADLINE_EXPIRED");
    expect(late.httpAttempts).toBe(1); // dispatched, then cut off at the deadline
    expect(fresh.sched.count("provider")).toBe(0);
  });

  it("TC-V14: discovery verification rejects histories the reviewed collector could not have produced", async () => {
    const env = await captureWatch();
    const calls: unknown[] = [];
    const fetchFn = makeMockFetch(env.sched, { onCall: (c) => calls.push(c) });
    const cases: [string, BoundedAmmV4CreationWatchResult, string][] = [
      [
        "extra mention and processed commitment",
        tamper(env.watchResult, (x) =>
          setPayload(
            x,
            0,
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "logsSubscribe",
              params: [
                {
                  mentions: [
                    RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION,
                    "11111111111111111111111111111111",
                  ],
                },
                { commitment: "processed" },
              ],
            }),
          ),
        ),
        "DISCOVERY_TAMPERED",
      ],
      [
        "overflow frame before the acknowledgement",
        tamper(env.watchResult, (x) => {
          x.observations.applicationFrames.splice(1, 0, {
            direction: "INCOMING",
            timestampMs: START_MS + 300,
            byteLength: 2_000_000,
            payload: null,
            isComplete: false,
            overflow: true,
            overflowReason: "PAYLOAD_BYTE_CEILING_EXCEEDED",
          });
          recount(x);
        }),
        "DISCOVERY_EVIDENCE_INVALID",
      ],
      [
        "second outgoing frame",
        tamper(env.watchResult, (x) => {
          x.observations.applicationFrames.splice(2, 0, {
            ...x.observations.applicationFrames[0],
            timestampMs: START_MS + 700,
          });
        }),
        "DISCOVERY_EVIDENCE_INVALID",
      ],
      [
        "terminating frame between acknowledgement and notification",
        tamper(env.watchResult, (x) => {
          const payload = notificationFrame({ jsonrpc: "1.0" });
          x.observations.applicationFrames.splice(2, 0, {
            direction: "INCOMING",
            timestampMs: START_MS + 5_000,
            byteLength: Buffer.byteLength(payload),
            payload,
            isComplete: true,
          });
          recount(x);
        }),
        "DISCOVERY_EVIDENCE_INVALID",
      ],
      [
        "earlier qualifying notification",
        tamper(env.watchResult, (x) => {
          const payload = notificationFrame({ signature: VALID_SIG_B });
          x.observations.applicationFrames.splice(2, 0, {
            direction: "INCOMING",
            timestampMs: START_MS + 5_000,
            byteLength: Buffer.byteLength(payload),
            payload,
            isComplete: true,
          });
          recount(x);
        }),
        "DISCOVERY_EVIDENCE_INVALID",
      ],
      [
        "byte length not the payload's",
        tamper(env.watchResult, (x) => {
          x.observations.applicationFrames[2].byteLength += 1;
          recount(x);
        }),
        "DISCOVERY_EVIDENCE_INVALID",
      ],
      [
        "message counter",
        tamper(env.watchResult, (x) => {
          x.observations.messagesReceivedCount += 1;
        }),
        "DISCOVERY_TAMPERED",
      ],
      [
        "late acknowledgement",
        tamper(env.watchResult, (x) => {
          x.observations.applicationFrames[1].timestampMs = START_MS + 5_000;
        }),
        "DISCOVERY_EVIDENCE_INVALID",
      ],
      [
        "frames out of order",
        tamper(env.watchResult, (x) => {
          x.observations.applicationFrames[1].timestampMs = START_MS + 9_000;
          x.observations.applicationFrames[2].timestampMs = START_MS + 8_000;
        }),
        "DISCOVERY_EVIDENCE_INVALID",
      ],
      [
        "missing capture event",
        tamper(env.watchResult, (x) => {
          x.observations.events = (x.observations.events as Loose[]).filter(
            (e) => e.type !== "NOTIFICATION_QUALIFYING",
          );
        }),
        "DISCOVERY_TAMPERED",
      ],
    ];
    for (const [label, watchResult, outcome] of cases) {
      const r = await validate({ ...env, watchResult }, { fetchFn });
      expect(r.outcome, label).toBe(outcome);
      expect(r.httpAttempts, label).toBe(0);
    }
    expect(calls).toHaveLength(0);

    // Positive: a genuine history with ignored, rejected and failed frames before the capture.
    const busy = await captureWatch([
      { atMs: 600, data: ACK },
      {
        atMs: 2_000,
        data: JSON.stringify({ jsonrpc: "2.0", method: "slotNotification", params: {} }),
      },
      { atMs: 3_000, data: notificationFrame({ subscription: 7 }) },
      { atMs: 4_000, data: notificationFrame({ err: { InstructionError: [0, "Custom"] } }) },
      { atMs: 10_000, data: notificationFrame() },
    ]);
    expect(busy.watchResult.observations).toMatchObject({
      messagesReceivedCount: 5,
      rejectedNotificationsCount: 1,
      failedNotificationsCount: 1,
    });
    expect(validateWatchedDiscoveryEvidence(busy.watchResult).ok).toBe(true);
    expect(await validate(busy, { fetchFn: makeMockFetch(busy.sched) })).toMatchObject({
      outcome: "TARGET_SELECTED",
    });
  });

  it("TC-V15: the owned session is stopped and its listener removed on every exit; in-flight cancellation is classified as operator cancellation", async () => {
    // Success.
    const ok = await captureWatch();
    const a = trackedController();
    const success = await validate(ok, {
      fetchFn: makeMockFetch(ok.sched),
      abortSignal: a.controller.signal,
    });
    expect(success.outcome).toBe("TARGET_SELECTED");
    expect(ok.sched.count("provider")).toBe(0);
    expect(a.registered.size).toBe(0);

    // Request failure.
    const failing = await captureWatch();
    const b = trackedController();
    expect(
      (
        await validate(failing, {
          fetchFn: makeMockFetch(failing.sched, { rpcStatus: 500 }),
          abortSignal: b.controller.signal,
        })
      ).outcome,
    ).toBe("TRANSACTION_REQUEST_FAILED");
    expect(failing.sched.count("provider")).toBe(0);
    expect(b.registered.size).toBe(0);

    // Operator cancellation while the RPC request is in flight.
    const inflight = await captureWatch();
    const c = trackedController();
    inflight.sched.at(NOTIFY_AT + 50, () => c.controller.abort());
    const calls: string[] = [];
    const cancelled = await validate(inflight, {
      fetchFn: makeMockFetch(inflight.sched, { onCall: (x) => calls.push(x.url) }),
      abortSignal: c.controller.signal,
    });
    expect(cancelled).toMatchObject({ ok: false, outcome: "OPERATOR_CANCELLED", httpAttempts: 1 });
    expect(cancelled.reason).toBe("OPERATOR_CANCELLED: REQUEST_ABORTED");
    expect(cancelled.exchanges).toHaveLength(1);
    expect(cancelled.exchanges[0]).toMatchObject({
      purpose: "PRECHECK_TRANSACTION",
      error: "REQUEST_ABORTED",
    });
    expect(calls).toHaveLength(1); // no market request
    expect(inflight.sched.count("provider")).toBe(0);
    expect(c.registered.size).toBe(0);
  });

  it("TC-V16: pure derivation enforces the request, ordering, identity and deadline rules of acquisition", async () => {
    const env = await captureWatch();
    const live = await validate(env, { fetchFn: makeMockFetch(env.sched) });
    expect(live.outcome).toBe("TARGET_SELECTED");
    const d = live.discovery!;
    const [tx, market] = live.exchanges as PrecheckExchange[];
    const edit = (ex: PrecheckExchange, change: (x: Loose) => void): PrecheckExchange => {
      const copy = structuredClone(ex) as Loose;
      change(copy);
      return copy;
    };
    const cases: [
      string,
      PrecheckExchange[],
      string,
      Parameters<typeof evaluateWatchCandidateEvidence>[2]?,
    ][] = [
      [
        "duplicate third market exchange",
        [tx!, market!, edit(market!, (x) => (x.seq = 3))],
        "REQUEST_BOUND_EXCEEDED",
      ],
      ["duplicate sequence", [tx!, edit(market!, (x) => (x.seq = 1))], "EXCHANGE_SEQUENCE_INVALID"],
      [
        "market completed 60 s after receipt",
        [
          tx!,
          edit(market!, (x) => {
            // Within the per-request timeout, so only the deadline rule applies.
            x.dispatchedAtMs = d.notificationReceivedAtMs + 59_900;
            x.completedAtMs = d.notificationReceivedAtMs + 60_000;
          }),
        ],
        "EXCHANGE_2_AFTER_VALIDATION_DEADLINE",
      ],
      [
        "out of order",
        [edit(market!, (x) => (x.seq = 1)), edit(tx!, (x) => (x.seq = 2))],
        "TRANSACTION_REQUEST_IDENTITY_INVALID",
      ],
      [
        "transaction for another signature",
        [edit(tx!, (x) => (x.request.rpcParams[0] = VALID_SIG_B)), market!],
        "TRANSACTION_REQUEST_IDENTITY_INVALID",
      ],
      [
        "unredacted RPC URL",
        [edit(tx!, (x) => (x.request.url = TEST_RPC_URL)), market!],
        "TRANSACTION_REQUEST_IDENTITY_INVALID",
      ],
      [
        "market before transaction completed",
        [tx!, edit(market!, (x) => (x.dispatchedAtMs = (tx!.completedAtMs as number) - 1))],
        "MARKET_REQUEST_BEFORE_TRANSACTION_COMPLETED",
      ],
      [
        "transaction before the notification",
        [edit(tx!, (x) => (x.dispatchedAtMs = d.notificationReceivedAtMs - 1)), market!],
        "EXCHANGE_1_DISPATCHED_BEFORE_NOTIFICATION",
      ],
      [
        "market after a failed transaction",
        [edit(tx!, (x) => (x.httpStatus = 500)), market!],
        "MARKET_REQUEST_WITHOUT_QUALIFIED_TRANSACTION",
      ],
      [
        "market for another mint",
        [
          tx!,
          edit(
            market!,
            (x) => (x.request.url = "https://api.dexscreener.com/latest/dex/tokens/other"),
          ),
        ],
        "MARKET_REQUEST_NOT_FOR_DECODED_MINT",
      ],
      [
        "caller deadline before market completion",
        [tx!, market!],
        "EXCHANGE_2_AFTER_VALIDATION_DEADLINE",
        { overallDeadlineAtMs: (market!.completedAtMs as number) - 1 },
      ],
    ];
    for (const [label, exchanges, reason, context] of cases) {
      expect(evaluateWatchCandidateEvidence(d, exchanges, context), label).toMatchObject({
        ok: false,
        outcome: "EXCHANGE_EVIDENCE_INVALID",
        reason,
        target: null,
      });
    }
    // The untouched evidence still reproduces the live selection.
    expect(evaluateWatchCandidateEvidence(d, [tx!, market!]).target).toEqual(live.target);
  });

  it("TC-V17: non-UTF-8 response bytes are preserved losslessly and never qualify as JSON", async () => {
    const bytes = Buffer.from([255, 65, 66]);
    const evidence = (body: Buffer, bodyState: "COMPLETE" | "PARTIAL_OVERFLOW" = "COMPLETE") =>
      ({
        entry: {
          seq: 2,
          lane: "DEXSCREENER",
          owner: "SPOT",
          purpose: "PRECHECK_MARKET",
          requestedIdentity: MINT,
          jsonRpcId: null,
          dispatchedAtMs: NOTIFY_AT,
          completedAtMs: NOTIFY_AT + 50,
          httpStatus: 200,
          bodyComplete: bodyState === "COMPLETE",
          error: bodyState === "COMPLETE" ? null : "RESPONSE_TOO_LARGE",
        },
        method: "GET",
        url: "https://api.dexscreener.com/latest/dex/tokens/x",
        requestBody: null,
        responseHeaders: {},
        bodyState,
        body,
        observedBodyBytes: bodyState === "COMPLETE" ? body.length : body.length + 10,
        maxResponseBytes: 1_048_576,
      }) as PaperRequestExchangeEvidence;

    const nonText = precheckExchangeFromEvidence(evidence(bytes));
    expect(nonText.response).toMatchObject({
      bodyEncoding: "base64",
      retainedBytes: 3,
      storedBytes: 3,
      reproducesReceivedDigest: true,
      receivedDigestScope: "ORIGINAL_COMPLETE_BODY_BYTES",
    });
    const decoded = Buffer.from(nonText.response.body!, "base64");
    expect(decoded.equals(bytes)).toBe(true);
    expect(sha256(decoded)).toBe(nonText.response.receivedBytesSha256);

    const text = precheckExchangeFromEvidence(evidence(Buffer.from('{"a":"é"}', "utf8")));
    expect(text.response.bodyEncoding).toBe("utf8");
    expect(sha256(Buffer.from(text.response.body!, "utf8"))).toBe(
      text.response.receivedBytesSha256,
    );

    const partial = precheckExchangeFromEvidence(
      evidence(Buffer.from('{"a":', "utf8"), "PARTIAL_OVERFLOW"),
    );
    expect(partial.response).toMatchObject({
      completeEvidence: false,
      receivedDigestScope: "ORIGINAL_RETAINED_PREFIX_BYTES_ONLY",
      observedBytes: 15,
    });

    // End to end: a non-UTF-8 market body is unusable evidence, not JSON.
    const env = await captureWatch();
    const r = await validate(env, { fetchFn: makeMockFetch(env.sched, { marketRawBody: bytes }) });
    expect(r).toMatchObject({ outcome: "MARKET_EVIDENCE_UNAVAILABLE", reason: "BODY_NOT_TEXT" });
    expect(r.exchanges[1]!.response.bodyEncoding).toBe("base64");
  });
});

describe("AmmV4WatchCandidateValidation deadline corrections (review of 92f6c9f)", () => {
  const DEADLINE = NOTIFY_AT + 30_000;

  it("TC-V18: the immutable absolute deadline is enforced after verification, at every admission and in flight", async () => {
    // (a) The deadline passes during verification/setup: first read deadline - 1, then +2 ms.
    const setup = await captureWatch();
    await advanceTo(setup.sched, DEADLINE - 1);
    let reads = 0;
    const a = trackedController();
    const setupCalls: unknown[] = [];
    const crossed = await validate(setup, {
      fetchFn: makeMockFetch(setup.sched, { onCall: (c) => setupCalls.push(c) }),
      clock: () => (++reads === 1 ? setup.sched.now : setup.sched.now + 2),
      abortSignal: a.controller.signal,
    });
    expect(crossed).toMatchObject({
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      httpAttempts: 0,
      validationDeadlineAtMs: DEADLINE,
    });
    expect(setupCalls).toHaveLength(0);
    expect(setup.sched.count("provider")).toBe(0);
    expect(a.registered.size).toBe(0);

    // (b) The deadline passes between the two requests: the market request is never admitted.
    const between = await captureWatch();
    await advanceTo(between.sched, DEADLINE - 5_000);
    let skew = 0;
    const b = trackedController();
    const betweenCalls: string[] = [];
    const cut = await validate(between, {
      fetchFn: makeMockFetch(between.sched, {
        delayMs: 4_999,
        onCall: (c) => betweenCalls.push(c.url),
      }),
      clock: () => between.sched.now + skew,
      onExchangeComplete: () => {
        skew = 2; // the clock reads deadline + 1 when the market request would be admitted
      },
      abortSignal: b.controller.signal,
    });
    expect(cut).toMatchObject({
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: "VALIDATION_DEADLINE_EXPIRED",
      httpAttempts: 1,
    });
    expect(betweenCalls).toHaveLength(1);
    expect(cut.exchanges).toHaveLength(1);
    expect(cut.exchanges[0]).toMatchObject({ purpose: "PRECHECK_TRANSACTION", error: null });
    expect(between.sched.count("provider")).toBe(0);
    expect(b.registered.size).toBe(0);

    // (c) A request still in flight is aborted at the original absolute deadline.
    const inflight = await captureWatch();
    await advanceTo(inflight.sched, DEADLINE - 5_000);
    const c = trackedController();
    const aborted = await validate(inflight, {
      fetchFn: makeMockFetch(inflight.sched, { delayMs: 8_000 }),
      abortSignal: c.controller.signal,
    });
    expect(aborted).toMatchObject({ outcome: "VALIDATION_DEADLINE_EXPIRED", httpAttempts: 1 });
    expect(aborted.exchanges[0]).toMatchObject({
      error: "REQUEST_ABORTED",
      completedAtMs: DEADLINE,
    });
    expect(inflight.sched.now).toBe(DEADLINE);
    expect(inflight.sched.count("provider")).toBe(0);
    expect(c.registered.size).toBe(0);
    // Offline re-derivation reaches the same classification.
    expect(evaluateWatchCandidateEvidence(aborted.discovery!, aborted.exchanges).outcome).toBe(
      "VALIDATION_DEADLINE_EXPIRED",
    );

    // (d) The clock steps forward 2 ms during session setup (after the remaining-time read and
    // before the session opens). The session's relative lifetime would then end 2 ms after the
    // deadline; the deadline guard still aborts the in-flight request at the absolute deadline.
    const drifting = await captureWatch();
    await advanceTo(drifting.sched, DEADLINE - 5_000);
    let clockReads = 0;
    const stepped = await validate(drifting, {
      fetchFn: makeMockFetch(drifting.sched, { delayMs: 8_000 }),
      // Reads: 1 verification, 2 fresh check, 3 remaining time; from read 4 (session open) +2 ms.
      clock: () => drifting.sched.now + (++clockReads >= 4 ? 2 : 0),
    });
    expect(stepped.outcome).toBe("VALIDATION_DEADLINE_EXPIRED");
    expect(stepped.exchanges[0]).toMatchObject({
      error: "REQUEST_ABORTED",
      completedAtMs: DEADLINE,
    });
    expect(drifting.sched.count("provider")).toBe(0);
  });

  it("TC-V19: pure derivation applies the per-request timeout; timeout records never qualify as late successes", async () => {
    const env = await captureWatch();
    const live = await validate(env, { fetchFn: makeMockFetch(env.sched) });
    expect(live.outcome).toBe("TARGET_SELECTED");
    const d = live.discovery!;
    const [tx, market] = live.exchanges as PrecheckExchange[];
    const edit = (ex: PrecheckExchange, change: (x: Loose) => void): PrecheckExchange => {
      const copy = structuredClone(ex) as Loose;
      change(copy);
      return copy;
    };

    // The reviewer's reproduction: a 20 s transaction, then the market request, all inside 30 s.
    const slowTx = edit(tx!, (x) => (x.completedAtMs = x.dispatchedAtMs + 20_000));
    const afterSlow = edit(market!, (x) => {
      x.dispatchedAtMs = slowTx.completedAtMs as number;
      x.completedAtMs = (slowTx.completedAtMs as number) + 100;
    });
    expect((afterSlow.completedAtMs as number) < DEADLINE).toBe(true);
    expect(evaluateWatchCandidateEvidence(d, [slowTx, afterSlow])).toMatchObject({
      ok: false,
      outcome: "EXCHANGE_EVIDENCE_INVALID",
      reason: "EXCHANGE_1_EXCEEDED_REQUEST_TIMEOUT",
    });

    // A stricter supplied timeout applies too (the live exchanges took 100 ms each).
    expect(
      evaluateWatchCandidateEvidence(d, [tx!, market!], { limits: { requestTimeoutMs: 50 } }),
    ).toMatchObject({
      outcome: "EXCHANGE_EVIDENCE_INVALID",
      reason: "EXCHANGE_1_EXCEEDED_REQUEST_TIMEOUT",
    });
    // ...and a looser one is capped at the reviewed 10 s.
    expect(
      evaluateWatchCandidateEvidence(d, [slowTx, afterSlow], {
        limits: { requestTimeoutMs: 60_000 },
      }).reason,
    ).toBe("EXCHANGE_1_EXCEEDED_REQUEST_TIMEOUT");

    // A timeout record that still carries a body never qualifies as a successful response.
    const timedOut = edit(tx!, (x) => {
      x.error = "REQUEST_TIMED_OUT";
      x.completedAtMs = x.dispatchedAtMs + 10_000;
    });
    expect(evaluateWatchCandidateEvidence(d, [timedOut])).toMatchObject({
      ok: false,
      outcome: "TRANSACTION_REQUEST_FAILED",
      reason: "REQUEST_FAILED:REQUEST_TIMED_OUT",
    });
    const marketAfterTimeout = edit(market!, (x) => {
      x.dispatchedAtMs = timedOut.completedAtMs as number;
      x.completedAtMs = (timedOut.completedAtMs as number) + 100;
    });
    expect(evaluateWatchCandidateEvidence(d, [timedOut, marketAfterTimeout])).toMatchObject({
      outcome: "EXCHANGE_EVIDENCE_INVALID",
      reason: "MARKET_REQUEST_WITHOUT_QUALIFIED_TRANSACTION",
    });

    // Live: a response slower than the timeout is recorded truthfully and re-derives the same way.
    const slow = await captureWatch();
    const timeout = await validate(slow, {
      fetchFn: makeMockFetch(slow.sched, { delayMs: 10_500 }),
    });
    expect(timeout).toMatchObject({
      outcome: "TRANSACTION_REQUEST_FAILED",
      reason: "REQUEST_FAILED:REQUEST_TIMED_OUT",
      httpAttempts: 1,
    });
    const record = timeout.exchanges[0]!;
    expect(record).toMatchObject({ error: "REQUEST_TIMED_OUT" });
    expect((record.completedAtMs as number) - record.dispatchedAtMs).toBe(10_000);
    expect(evaluateWatchCandidateEvidence(timeout.discovery!, timeout.exchanges)).toMatchObject({
      outcome: "TRANSACTION_REQUEST_FAILED",
      reason: "REQUEST_FAILED:REQUEST_TIMED_OUT",
    });
    expect(slow.sched.count("provider")).toBe(0);
  });
});

describe("AmmV4WatchCandidateValidation reviewed watch policies (15 min and 4 h)", () => {
  /** A notification 14,399 s after watch start: one second before the four-hour ceiling. */
  const LATE_AT_MS = 14_399_000;
  /** Every synthetic chain/market time shifted so the pool is ~300 s old at the late notification. */
  const SHIFT = LATE_AT_MS - 10_000;
  const lateScript = [
    { atMs: 600, data: ACK },
    { atMs: LATE_AT_MS, data: notificationFrame() },
  ];
  const lateFetch = (env: Env, onCall?: (c: { url: string }) => void) =>
    makeMockFetch(env.sched, {
      rpcResponse: {
        jsonrpc: "2.0",
        id: 1,
        result: initTransactionResult({
          signature: VALID_SIG_A,
          slot: 250_000,
          blockTime: Math.floor((START_MS + SHIFT) / 1000) - 300,
          openTime: Math.floor((START_MS + SHIFT) / 1000) - 290,
        }),
      },
      marketResponse: marketResponse(START_MS + SHIFT - 300_000),
      ...(onCall ? { onCall } : {}),
    });

  it("TC-V20: the reviewed policies are a closed set bound by their exact sealed record", () => {
    // The original record is unchanged (Watches 01-03 sealed exactly this).
    expect(REVIEWED_WATCH_POLICY).toEqual({
      watchCeilingMs: 900_000,
      ackTimeoutMs: 5_000,
      maxIncomingMessages: 100,
      maxPayloadBytes: 1_048_576,
    });
    expect(FOUR_HOUR_REVIEWED_WATCH_POLICY).toEqual({
      policyId: "AMM_V4_WATCH_4H_V1",
      watchCeilingMs: 14_400_000,
      ackTimeoutMs: 5_000,
      maxIncomingMessages: 100,
      maxPayloadBytes: 1_048_576,
    });
    // The one-reconnect policy joins as a third entry, the delayed-market policy as a fourth and
    // the eight-hour delayed-market policy as a fifth; the earlier entries are unchanged.
    expect(REVIEWED_WATCH_RUN_POLICIES).toEqual([
      WATCH_RUN_POLICY_15M,
      WATCH_RUN_POLICY_4H,
      WATCH_RUN_POLICY_4H_R1,
      WATCH_RUN_POLICY_4H_R1_M210,
      WATCH_RUN_POLICY_8H_R1_M210,
    ]);
    expect(Object.isFrozen(REVIEWED_WATCH_RUN_POLICIES)).toBe(true);
    expect(WATCH_RUN_POLICY_15M).toMatchObject({
      id: "AMM_V4_WATCH_15M_V1",
      collectorLimits: DEFAULT_CREATION_WATCH_LIMITS,
      overallSessionDeadlineMs: 930_000,
    });
    expect(OVERALL_SESSION_DEADLINE_MS).toBe(930_000);
    expect(WATCH_RUN_POLICY_4H).toMatchObject({
      id: "AMM_V4_WATCH_4H_V1",
      collectorLimits: FOUR_HOUR_CREATION_WATCH_LIMITS,
      overallSessionDeadlineMs: 14_430_000,
    });
    // Each sealed record agrees with the limits its collector runs with.
    for (const p of REVIEWED_WATCH_RUN_POLICIES) {
      for (const k of [
        "watchCeilingMs",
        "ackTimeoutMs",
        "maxIncomingMessages",
        "maxPayloadBytes",
      ] as const) {
        expect(p.sealed[k], `${p.name} ${k}`).toBe(p.collectorLimits[k]);
      }
      expect(p.overallSessionDeadlineMs).toBe(
        p.collectorLimits.watchCeilingMs + p.validationLimits.validationWindowMs,
      );
    }
    // The three earlier policies keep the default validation limits (30 s window, 930 s or
    // 14,430 s backstop) and dispatch the market request as soon as the transaction qualifies.
    for (const p of [WATCH_RUN_POLICY_15M, WATCH_RUN_POLICY_4H, WATCH_RUN_POLICY_4H_R1]) {
      expect(p.validationLimits, p.name).toBe(DEFAULT_WATCH_VALIDATION_LIMITS);
      expect(p.marketDispatchDelayMs, p.name).toBeNull();
      expect(p.overallSessionDeadlineMs, p.name).toBe(p.collectorLimits.watchCeilingMs + 30_000);
    }
    // Lookup is by content (key order irrelevant); anything else is not reviewed.
    expect(reviewedWatchRunPolicyForRecord({ ...REVIEWED_WATCH_POLICY })).toBe(
      WATCH_RUN_POLICY_15M,
    );
    expect(
      reviewedWatchRunPolicyForRecord({
        maxPayloadBytes: 1_048_576,
        maxIncomingMessages: 100,
        ackTimeoutMs: 5_000,
        watchCeilingMs: 14_400_000,
        policyId: "AMM_V4_WATCH_4H_V1",
      }),
    ).toBe(WATCH_RUN_POLICY_4H);
    for (const record of [
      // The four-hour limits without the id, the id on the original limits, a 1 h policy,
      // a raised message ceiling, extra keys and non-records.
      { ...FOUR_HOUR_REVIEWED_WATCH_POLICY, policyId: undefined },
      { ...REVIEWED_WATCH_POLICY, policyId: "AMM_V4_WATCH_4H_V1" },
      { ...FOUR_HOUR_REVIEWED_WATCH_POLICY, watchCeilingMs: 3_600_000 },
      { ...FOUR_HOUR_REVIEWED_WATCH_POLICY, maxIncomingMessages: 1_600 },
      { ...REVIEWED_WATCH_POLICY, extra: 1 },
      null,
      "AMM_V4_WATCH_4H_V1",
      [],
    ]) {
      expect(reviewedWatchRunPolicyForRecord(record), JSON.stringify(record)).toBeNull();
    }
  });

  it("TC-V21: a capture 14,399 s into a four-hour watch is valid only under the four-hour policy", async () => {
    const env = await captureWatch(lateScript, FOUR_HOUR_CREATION_WATCH_LIMITS);
    expect(env.watchResult.status).toBe("NOTIFICATION_CAPTURED");
    expect(env.watchResult.observations.clientPingsSentCount).toBe(719);

    // Under the four-hour policy the history is one the reviewed collector could have produced.
    const four = validateWatchedDiscoveryEvidence(env.watchResult, {
      watchPolicy: FOUR_HOUR_REVIEWED_WATCH_POLICY,
    });
    expect(four).toMatchObject({
      ok: true,
      discovery: { notificationReceivedAtMs: START_MS + LATE_AT_MS, watchStartedAtMs: START_MS },
    });
    // The same history under the original policy is beyond its 900 s ceiling.
    const original = validateWatchedDiscoveryEvidence(env.watchResult);
    expect(original.ok).toBe(false);
    expect(
      validateWatchedDiscoveryEvidence(env.watchResult, { watchPolicy: REVIEWED_WATCH_POLICY }),
    ).toEqual(original);

    // Deadline: receipt + 30 s (inside the 14,430 s backstop).
    if (!four.ok) throw new Error("unreachable");
    expect(
      computeWatchValidationDeadline(four.discovery, {
        watchPolicy: FOUR_HOUR_REVIEWED_WATCH_POLICY,
      }),
    ).toBe(START_MS + LATE_AT_MS + 30_000);

    // Acquisition under the four-hour policy: the two reads, then the provisional target.
    const calls: { url: string }[] = [];
    const result = await validate(env, {
      fetchFn: lateFetch(env, (c) => calls.push(c)),
      watchPolicy: FOUR_HOUR_REVIEWED_WATCH_POLICY,
    });
    expect(result).toMatchObject({ ok: true, outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(calls).toHaveLength(2);
    expect(result.validationDeadlineAtMs).toBe(START_MS + LATE_AT_MS + 30_000);
    expect(result.target!.poolId).toBe(POOL);

    // Pure re-derivation agrees only with the policy the run was bound to.
    const ctx4 = { watchPolicy: FOUR_HOUR_REVIEWED_WATCH_POLICY };
    expect(evaluateWatchCandidateEvidence(result.discovery!, result.exchanges, ctx4)).toMatchObject(
      {
        outcome: "TARGET_SELECTED",
      },
    );
  });

  it("TC-V22: under the original policy the same late capture is refused before any request", async () => {
    const env = await captureWatch(lateScript, FOUR_HOUR_CREATION_WATCH_LIMITS);
    const calls: { url: string }[] = [];
    const result = await validate(env, { fetchFn: lateFetch(env, (c) => calls.push(c)) });
    expect(result.ok).toBe(false);
    expect(["DISCOVERY_EVIDENCE_INVALID", "DISCOVERY_TAMPERED"]).toContain(result.outcome);
    expect(result.httpAttempts).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("TC-V23: the backstop follows the policy: watch start + 930 s or + 14,430 s", async () => {
    const env = await captureWatch();
    const v = validateWatchedDiscoveryEvidence(env.watchResult);
    if (!v.ok) throw new Error("fixture");
    // Validation limits only tighten, so the backstop binds only for a receipt in the last 30 s.
    const at = (receiptAfterStartMs: number) => ({
      ...v.discovery,
      notificationReceivedAtMs: START_MS + receiptAfterStartMs,
    });
    const four = { watchPolicy: FOUR_HOUR_REVIEWED_WATCH_POLICY };
    expect(computeWatchValidationDeadline(at(905_000))).toBe(START_MS + 930_000);
    expect(computeWatchValidationDeadline(at(905_000), four)).toBe(START_MS + 935_000);
    expect(computeWatchValidationDeadline(at(14_410_000), four)).toBe(START_MS + 14_430_000);
    expect(computeWatchValidationDeadline(at(14_390_000), four)).toBe(START_MS + 14_420_000);
    // A short capture validates identically under either policy (same limits apply to it).
    const under4h = validateWatchedDiscoveryEvidence(env.watchResult, {
      watchPolicy: FOUR_HOUR_REVIEWED_WATCH_POLICY,
    });
    expect(under4h).toEqual(v);
  });

  it("TC-V24: an unreviewed policy is refused before anything is verified or sent", async () => {
    const env = await captureWatch();
    const forged = [
      { ...FOUR_HOUR_REVIEWED_WATCH_POLICY, watchCeilingMs: 86_400_000 },
      { ...REVIEWED_WATCH_POLICY, maxIncomingMessages: 10_000 },
      { ...FOUR_HOUR_REVIEWED_WATCH_POLICY, policyId: "AMM_V4_WATCH_24H" },
    ];
    for (const watchPolicy of forged) {
      expect(() => validateWatchedDiscoveryEvidence(env.watchResult, { watchPolicy })).toThrow(
        /WATCH_VALIDATION_CONFIG_INVALID/,
      );
      const v = validateWatchedDiscoveryEvidence(env.watchResult);
      if (!v.ok) throw new Error("fixture");
      expect(() => computeWatchValidationDeadline(v.discovery, { watchPolicy })).toThrow(
        /WATCH_VALIDATION_CONFIG_INVALID/,
      );
      let sent = 0;
      await expect(
        validate(env, {
          fetchFn: makeMockFetch(env.sched, { onCall: () => sent++ }),
          watchPolicy,
        }),
      ).rejects.toThrow(/WATCH_VALIDATION_CONFIG_INVALID/);
      expect(sent).toBe(0);
    }
  });
});

describe("AmmV4WatchCandidateValidation: every watch history is judged by its bound policy (review of 1b24d80)", () => {
  /** A scripted provider that can also drop, ping, refuse to answer pings or fail. */
  class ProviderTransport implements ISolanaKeepaliveWebSocketTransport {
    readyState = 0;
    answerPings = true;
    private readonly listeners: Record<string, ((...args: never[]) => void)[]> = {};
    on = ((event: string, listener: (...args: never[]) => void) => {
      (this.listeners[event] ??= []).push(listener);
    }) as ISolanaKeepaliveWebSocketTransport["on"];
    send(): void {}
    close(): void {
      this.readyState = 3;
    }
    terminate(): void {
      this.readyState = 3;
    }
    ping(data?: Buffer): void {
      if (this.answerPings) this.emit("pong", data ?? Buffer.alloc(0));
    }
    open(): void {
      this.readyState = 1;
      this.emit("open");
    }
    emit(event: string, ...args: unknown[]): void {
      for (const l of this.listeners[event] ?? []) (l as (...a: unknown[]) => void)(...args);
    }
  }
  type Step = { atMs: number; act: (t: ProviderTransport, abort: () => void) => void };
  const at = (atMs: number, act: Step["act"]): Step => ({ atMs, act });
  const send = (atMs: number, data: string) => at(atMs, (t) => t.emit("message", data));

  /** The reviewed collector's genuine history for a scripted provider. */
  async function history(
    steps: readonly Step[],
    o: { limits?: BoundedAmmV4CreationWatchLimits; answerPings?: boolean } = {},
  ) {
    const sched = new VirtualScheduler(START_MS);
    const transport = new ProviderTransport();
    transport.answerPings = o.answerPings ?? true;
    const controller = new AbortController();
    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://synthetic.invalid/watch",
      clock: () => sched.now,
      timers: {
        setTimeout: (fn: () => void, ms: number) => sched.add(fn, ms, "harness"),
        clearTimeout: (h: unknown) => sched.clear(h),
      },
      transportFactory: () => transport,
      abortSignal: controller.signal,
      ...(o.limits ? { limits: o.limits } : {}),
    });
    const running = watch.start();
    transport.open();
    for (const s of steps)
      sched.at(START_MS + s.atMs, () => s.act(transport, () => controller.abort()));
    return drive(sched, running);
  }
  const FAILED = notificationFrame({ err: { InstructionError: [0, "Custom"] } });
  const POLICIES: readonly ReviewedWatchRunPolicy[] = [WATCH_RUN_POLICY_15M, WATCH_RUN_POLICY_4H];
  const other = (p: ReviewedWatchRunPolicy) =>
    p === WATCH_RUN_POLICY_15M ? WATCH_RUN_POLICY_4H : WATCH_RUN_POLICY_15M;
  const limitsOf = (p: ReviewedWatchRunPolicy) => p.collectorLimits;

  /** Every outcome the reviewed collector can reach under a reviewed policy. */
  async function honestHistories(policy: ReviewedWatchRunPolicy) {
    const limits = limitsOf(policy);
    const ceiling = limits.watchCeilingMs;
    const cases: [string, BoundedAmmV4CreationWatchResult][] = [
      [
        "captured early",
        await history([send(600, ACK), send(10_000, notificationFrame())], { limits }),
      ],
      [
        "captured 1 s before the ceiling",
        await history([send(600, ACK), send(ceiling - 1_000, notificationFrame())], { limits }),
      ],
      ["quiet to the ceiling", await history([send(600, ACK)], { limits })],
      [
        "dropped by the provider",
        await history(
          [
            send(600, ACK),
            at(Math.floor(ceiling * 0.75) + 5_000, (t) => {
              t.readyState = 3;
              t.emit("close", 1006, "");
            }),
          ],
          { limits },
        ),
      ],
      [
        "transport error",
        await history(
          [send(600, ACK), at(300_000, (t) => t.emit("error", new Error("SYNTHETIC reset")))],
          { limits },
        ),
      ],
      [
        "subscription rejected",
        await history(
          [
            send(
              207,
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                error: { code: -32602, message: "SYNTHETIC" },
              }),
            ),
          ],
          { limits },
        ),
      ],
      ["acknowledgement timeout", await history([], { limits })],
      ["malformed frame", await history([send(600, ACK), send(1_000, "not json")], { limits })],
      ["keepalive timeout", await history([send(600, ACK)], { limits, answerPings: false })],
      [
        "cancelled",
        await history([send(600, ACK), at(30_000, (_t, abort) => abort())], { limits }),
      ],
      [
        "failed notifications and an unsolicited pong",
        await history(
          [
            send(600, ACK),
            send(1_000, FAILED),
            at(1_500, (t) => t.emit("pong", Buffer.from("x"))),
            at(2_000, (t) => t.emit("ping")),
            send(10_000, notificationFrame()),
          ],
          { limits },
        ),
      ],
      [
        "message limit",
        await history(
          [
            send(600, ACK),
            ...Array.from({ length: limits.maxIncomingMessages }, (_, i) =>
              send(1_000 + i, FAILED),
            ),
          ],
          { limits },
        ),
      ],
      [
        "payload ceiling",
        await history([send(600, ACK), send(1_000, "x".repeat(limits.maxPayloadBytes + 1))], {
          limits,
        }),
      ],
      [
        "control-frame limit",
        await history(
          [
            send(600, ACK),
            ...Array.from({ length: limits.maxIncomingControlFrames + 1 }, (_, i) =>
              at(1_000 + i, (t) => t.emit("ping")),
            ),
          ],
          { limits },
        ),
      ],
    ];
    return cases;
  }

  it("TC-V25: every honest history passes under its own policy and is refused under the other", async () => {
    expect(WATCH_TIMING_TOLERANCE_MS).toBe(5_000);
    const statuses = new Set<string>();
    for (const policy of POLICIES) {
      for (const [label, r] of await honestHistories(policy)) {
        statuses.add(r.status);
        expect(watchHistoryPolicyViolations(r, policy), `${policy.name} ${label}`).toEqual([]);
        // The other policy's ceiling is recorded nowhere in this history.
        expect(
          watchHistoryPolicyViolations(r, other(policy)),
          `${policy.name} ${label} as ${other(policy).name}`,
        ).toContain("WATCH_STARTED_CEILING_MISMATCH");
      }
    }
    expect([...statuses].sort()).toEqual(
      [
        "CONTROL_FRAME_LIMIT_EXCEEDED",
        "KEEPALIVE_TIMEOUT",
        "MALFORMED_FRAME",
        "MESSAGE_LIMIT_EXCEEDED",
        "NOTIFICATION_CAPTURED",
        "NO_QUALIFYING_NOTIFICATION_OBSERVED",
        "OPERATOR_CANCELLED",
        "PAYLOAD_BYTE_CEILING_EXCEEDED",
        "SUBSCRIBE_ACK_TIMEOUT",
        "SUBSCRIBE_REJECTED",
        "TRANSPORT_CLOSED",
        "TRANSPORT_ERROR",
      ].sort(),
    );

    // The two cases a relabel would need to hide: four quiet hours as 15 minutes, and 15 quiet
    // minutes as four hours.
    const quiet4h = await history([send(600, ACK)], { limits: FOUR_HOUR_CREATION_WATCH_LIMITS });
    expect(quiet4h.observations.clientPingsSentCount).toBe(719);
    expect(watchHistoryPolicyViolations(quiet4h, WATCH_RUN_POLICY_15M)).toEqual([
      "WATCH_STARTED_CEILING_MISMATCH",
      "DURATION_EXCEEDS_CEILING",
      "CLIENT_PINGS_EXCEED_LIMIT",
      "CONTROL_FRAMES_EXCEED_LIMIT",
    ]);
    const quiet15 = await history([send(600, ACK)]);
    expect(watchHistoryPolicyViolations(quiet15, WATCH_RUN_POLICY_4H)).toEqual([
      "WATCH_STARTED_CEILING_MISMATCH",
      "CEILING_NOT_REACHED",
    ]);
  });

  it("TC-V26: each timing and counter rule refuses its own contradiction", async () => {
    const quiet = await history([send(600, ACK)]);
    expect(quiet.observations).toMatchObject({ clientPingsSentCount: 44, durationMs: 900_000 });
    const judge = (edit: (x: Loose) => void) =>
      watchHistoryPolicyViolations(tamper(quiet, edit), WATCH_RUN_POLICY_15M);
    const obs = (x: Loose) => x.observations as Loose;
    const events = (x: Loose) => obs(x).events as Loose[];
    const ofType = (x: Loose, type: string) => events(x).filter((e) => e.type === type);
    const relabelStatus = (x: Loose, status: string) => {
      x.status = status;
      obs(x).terminationStatus = status;
      ofType(x, "WATCH_TERMINATED")[0].details.status = status;
    };

    // Structure: only the structural problem is reported.
    expect(watchHistoryPolicyViolations(null, WATCH_RUN_POLICY_15M)).toEqual([
      "OBSERVATIONS_MALFORMED",
    ]);
    expect(judge((x) => (x.status = "NOTIFICATION_CAPTURED"))).toEqual(["STATUS_INCONSISTENT"]);
    expect(judge((x) => relabelStatus(x, "WATCH_GAVE_UP"))).toEqual(["STATUS_INCONSISTENT"]);
    expect(judge((x) => (obs(x).durationMs -= 1))).toEqual(["WATCH_TIMES_INVALID"]);
    expect(judge((x) => (obs(x).clientPingsSentCount = "44"))).toEqual(["COUNTERS_MALFORMED"]);
    expect(judge((x) => (obs(x).events = {}))).toEqual(["EVENTS_MALFORMED"]);
    expect(judge((x) => (obs(x).applicationFrames[0].direction = "SIDEWAYS"))).toEqual([
      "FRAMES_MALFORMED",
    ]);

    // Ceiling and duration (the tolerance is inclusive on both sides).
    const endAt = (x: Loose, durationMs: number) => {
      obs(x).endedAtMs = obs(x).startedAtMs + durationMs;
      obs(x).durationMs = durationMs;
      ofType(x, "WATCH_TERMINATED")[0].details.endedAtMs = obs(x).endedAtMs;
    };
    const tol = WATCH_TIMING_TOLERANCE_MS;
    expect(judge((x) => endAt(x, 900_000 + tol))).toEqual([]);
    expect(judge((x) => endAt(x, 900_000 + tol + 1))).toEqual(["DURATION_EXCEEDS_CEILING"]);
    expect(judge((x) => endAt(x, 900_000 - tol))).toEqual([]);
    expect(judge((x) => endAt(x, 900_000 - tol - 1))).toEqual(["CEILING_NOT_REACHED"]);
    expect(judge((x) => (events(x)[0].details.watchCeilingMs = 14_400_000))).toEqual([
      "WATCH_STARTED_CEILING_MISMATCH",
    ]);
    expect(judge((x) => events(x).splice(0, 1))).toEqual(["WATCH_STARTED_CEILING_MISMATCH"]);

    // Counters against limits, and the limit statuses' exact overflow.
    expect(judge((x) => (obs(x).clientPingsSentCount = 46))).toEqual([
      "CLIENT_PINGS_EXCEED_LIMIT",
      "PING_EVENTS_INCONSISTENT",
    ]);
    expect(judge((x) => (obs(x).incomingControlFramesCount += 1))).toEqual([
      "CONTROL_FRAME_COUNT_INCONSISTENT",
    ]);
    expect(
      judge((x) => {
        obs(x).serverPingsReceivedCount += 85;
        obs(x).incomingControlFramesCount += 85;
      }),
    ).toEqual(["CONTROL_FRAMES_EXCEED_LIMIT", "CONTROL_FRAME_EVENTS_INCONSISTENT"]);
    expect(judge((x) => (obs(x).payloadBytesReceived = 1_048_577))).toEqual([
      "PAYLOAD_BYTES_EXCEED_LIMIT",
    ]);
    expect(judge((x) => (obs(x).messagesReceivedCount = 101))).toEqual([
      "MESSAGES_EXCEED_LIMIT",
      "MESSAGE_FRAMES_INCONSISTENT",
    ]);
    for (const [status, code] of [
      ["CLIENT_PING_LIMIT_EXCEEDED", "CLIENT_PING_LIMIT_INCONSISTENT"],
      ["CONTROL_FRAME_LIMIT_EXCEEDED", "CONTROL_FRAME_LIMIT_INCONSISTENT"],
      ["MESSAGE_LIMIT_EXCEEDED", "MESSAGE_LIMIT_INCONSISTENT"],
      ["PAYLOAD_BYTE_CEILING_EXCEEDED", "PAYLOAD_LIMIT_INCONSISTENT"],
    ] as const) {
      expect(
        judge((x) => relabelStatus(x, status)),
        status,
      ).toContain(code);
    }

    // Chronology and termination.
    expect(judge((x) => ([events(x)[3], events(x)[4]] = [events(x)[4], events(x)[3]]))).toContain(
      "EVENT_CHRONOLOGY_INVALID",
    );
    expect(
      judge((x) => (ofType(x, "WATCH_TERMINATED")[0].details.status = "TRANSPORT_CLOSED")),
    ).toEqual(["TERMINATION_EVENT_MISMATCH"]);
    expect(judge((x) => (ofType(x, "WATCH_TERMINATED")[0].details.endedAtMs -= 1))).toEqual([
      "TERMINATION_EVENT_MISMATCH",
    ]);
    expect(
      judge((x) => (ofType(x, "CLEANUP_SETTLED")[0].type = "UNEXPECTED_METHOD_IGNORED")),
    ).toEqual(["EVENT_AFTER_TERMINATION"]);

    // Keepalive: no ping before its interval; each matched pong within the pong timeout.
    expect(judge((x) => (ofType(x, "CLIENT_PING_SENT")[9].timestampMs -= tol + 1))).toEqual([
      "KEEPALIVE_CADENCE_INVALID",
    ]);
    expect(judge((x) => (ofType(x, "CLIENT_PING_SENT")[9].timestampMs -= tol))).toEqual([]);
    expect(judge((x) => (ofType(x, "CLIENT_PING_SENT")[9].details.pingNumber = 11))).toEqual([
      "PING_EVENTS_INCONSISTENT",
    ]);
    expect(judge((x) => (ofType(x, "PONG_MATCHED")[9].timestampMs += 10_000 + tol + 1))).toEqual([
      "PONG_TIMING_INVALID",
    ]);
    expect(judge((x) => (obs(x).matchedPongsCount = 43))).toEqual(["PONG_EVENTS_INCONSISTENT"]);
    expect(
      judge((x) => {
        obs(x).pongsReceivedCount += 1;
        obs(x).incomingControlFramesCount += 1;
      }),
    ).toEqual(["CONTROL_FRAME_EVENTS_INCONSISTENT"]);

    // Acknowledgement and frames.
    expect(
      judge(
        (x) =>
          (ofType(x, "SUBSCRIBE_ACKNOWLEDGED")[0].timestampMs = obs(x).startedAtMs + 5_000 + tol),
      ),
    ).toEqual(["ACKNOWLEDGEMENT_INCONSISTENT"]);
    expect(judge((x) => (obs(x).subscriptionId = 7))).toEqual(["ACKNOWLEDGEMENT_INCONSISTENT"]);
    expect(judge((x) => (obs(x).applicationFrames[1].timestampMs = obs(x).endedAtMs + 1))).toEqual([
      "FRAME_CHRONOLOGY_INVALID",
    ]);
    expect(judge((x) => (obs(x).applicationFrames[1].direction = "OUTGOING"))).toEqual([
      "OUTGOING_FRAMES_INVALID",
      "MESSAGE_FRAMES_INCONSISTENT",
    ]);
  });
});

describe("AmmV4WatchCandidateValidation: the delayed market check (AMM_V4_WATCH_4H_R1_M210_V1)", () => {
  const M210 = FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY;
  const R1 = FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY;
  /** Notification receipt (r) of the default script: watch start + 10 s, on a second boundary. */
  const R = NOTIFY_AT;
  /**
   * Watch 05's sealed market response, byte for byte (exchanges/0002.json: HTTP 200, 38 bytes,
   * received 454 ms after the notification). The only observed input here; everything else is
   * SYNTHETIC.
   */
  const WATCH05_PAIRS_NULL = Buffer.from('{"schemaVersion":"1.0.0","pairs":null}', "utf8");
  const WATCH05_PAIRS_NULL_SHA256 =
    "3ed91fc5d32dde18de933f252927edabd035d03668a2fd13a17c6c17c2c58e0d";

  /**
   * SYNTHETIC chain and market for a pool created at receipt `r`: block time at the receipt second,
   * the instruction's open time 28 s earlier, and (unless a raw body is given) a SYNTHETIC
   * DexScreener listing of exactly the decoded pool and mint, created at `r`.
   */
  const freshFetch = (
    env: Env,
    r: number,
    o: { calls?: { url: string }[]; marketRawBody?: Buffer; rpcStatus?: number } = {},
  ) =>
    makeMockFetch(env.sched, {
      rpcResponse: {
        jsonrpc: "2.0",
        id: 1,
        result: initTransactionResult({
          signature: VALID_SIG_A,
          slot: 250_000,
          blockTime: Math.floor(r / 1000),
          openTime: Math.floor(r / 1000) - 28,
        }),
      },
      marketResponse: marketResponse(r),
      ...(o.marketRawBody ? { marketRawBody: o.marketRawBody } : {}),
      ...(o.rpcStatus !== undefined ? { rpcStatus: o.rpcStatus } : {}),
      ...(o.calls ? { onCall: (c: { url: string }) => o.calls!.push(c) } : {}),
    });

  const capture = () => captureWatch(DEFAULT_SCRIPT, FOUR_HOUR_RECONNECT_WATCH_LIMITS);

  /** Timers that fire the scheduled market wait (the one long timer near 210 s) at `wakeAt`. */
  const wakeWaitAt = (env: Env, wakeAt: number, armed: number[] = []) => ({
    setTimeout: (fn: () => void, ms: number) => {
      armed.push(ms);
      const isWait = ms >= 200_000 && ms < 211_000;
      return env.sched.add(fn, isWait ? wakeAt - env.sched.now : ms, "provider");
    },
    clearTimeout: (h: unknown) => env.sched.clear(h),
  });

  it("DM-01: a fourth, distinct reviewed policy: one-reconnect watch, 225 s window, market at receipt + 210 s", () => {
    expect(M210).toEqual({
      policyId: "AMM_V4_WATCH_4H_R1_M210_V1",
      watchCeilingMs: 14_400_000,
      ackTimeoutMs: 5_000,
      maxIncomingMessages: 100,
      maxPayloadBytes: 1_048_576,
      reconnect: R1.reconnect,
      marketCheck: { dispatchDelayAfterReceiptMs: 210_000, validationWindowMs: 225_000 },
    });
    expect(WATCH_RUN_POLICY_4H_R1_M210).toMatchObject({
      name: "4h-r1-m210",
      id: "AMM_V4_WATCH_4H_R1_M210_V1",
      sealed: M210,
      collectorLimits: FOUR_HOUR_RECONNECT_WATCH_LIMITS,
      overallSessionDeadlineMs: 14_625_000,
      validationLimits: DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
      marketDispatchDelayMs: 210_000,
    });
    // Only the window differs from the defaults: still 2 requests, 10 s timeout, same pacing.
    expect(DELAYED_MARKET_WATCH_VALIDATION_LIMITS).toEqual({
      ...DEFAULT_WATCH_VALIDATION_LIMITS,
      validationWindowMs: 225_000,
    });
    expect(DELAYED_MARKET_WATCH_VALIDATION_LIMITS.maxHttpAttempts).toBe(2);
    expect(DELAYED_MARKET_WATCH_VALIDATION_LIMITS.requestTimeoutMs).toBe(10_000);
    // The records select their own policy only; neither can be read as the other.
    expect(reviewedWatchRunPolicyForRecord({ ...M210 })).toBe(WATCH_RUN_POLICY_4H_R1_M210);
    expect(reviewedWatchRunPolicyForRecord({ ...R1 })).toBe(WATCH_RUN_POLICY_4H_R1);
    for (const record of [
      { ...M210, marketCheck: undefined },
      { ...R1, marketCheck: M210.marketCheck },
      { ...M210, marketCheck: { ...M210.marketCheck, dispatchDelayAfterReceiptMs: 0 } },
      { ...M210, marketCheck: { ...M210.marketCheck, validationWindowMs: 600_000 } },
      { ...M210, reconnect: undefined },
    ]) {
      expect(reviewedWatchRunPolicyForRecord(record), JSON.stringify(record)).toBeNull();
    }
    // Overrides only tighten, against the bound policy's own limits; the default is unchanged.
    expect(resolveWatchValidationLimits()).toEqual(DEFAULT_WATCH_VALIDATION_LIMITS);
    expect(resolveWatchValidationLimits({ validationWindowMs: 600_000 })).toMatchObject({
      validationWindowMs: 30_000,
    });
    expect(
      resolveWatchValidationLimits(
        { validationWindowMs: 600_000, maxHttpAttempts: 9, requestTimeoutMs: 60_000 },
        DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
      ),
    ).toMatchObject({ validationWindowMs: 225_000, maxHttpAttempts: 2, requestTimeoutMs: 10_000 });
  });

  it("DM-02: the dispatch window: not before receipt + 210 s, cutoff = effective deadline - 10 s (exclusive)", async () => {
    const env = await capture();
    const v = validateWatchedDiscoveryEvidence(env.watchResult, { watchPolicy: M210 });
    if (!v.ok) throw new Error(`fixture: ${v.reason}`);
    const d = v.discovery;
    expect(d.notificationReceivedAtMs).toBe(R);
    const ctx = { watchPolicy: M210 };
    expect(computeWatchValidationDeadline(d, ctx)).toBe(R + 225_000);
    expect(computeWatchMarketDispatchWindow(d, ctx)).toEqual({
      notBeforeAtMs: R + 210_000,
      cutoffAtMs: R + 215_000,
      validationDeadlineAtMs: R + 225_000,
      open: true,
    });
    // Every earlier policy dispatches at once: no window, and its own 30 s deadline.
    for (const watchPolicy of [
      undefined,
      REVIEWED_WATCH_POLICY,
      FOUR_HOUR_REVIEWED_WATCH_POLICY,
      R1,
    ]) {
      expect(computeWatchMarketDispatchWindow(d, { watchPolicy })).toBeNull();
      expect(computeWatchValidationDeadline(d, { watchPolicy })).toBe(R + 30_000);
    }
    // The cutoff follows the EFFECTIVE deadline: a stricter caller deadline moves it, and a
    // deadline at or before receipt + 220 s leaves no admissible dispatch time.
    expect(
      computeWatchMarketDispatchWindow(d, { ...ctx, overallDeadlineAtMs: R + 220_001 }),
    ).toMatchObject({ cutoffAtMs: R + 210_001, open: true });
    expect(
      computeWatchMarketDispatchWindow(d, { ...ctx, overallDeadlineAtMs: R + 220_000 }),
    ).toMatchObject({ cutoffAtMs: R + 210_000, open: false });
    // A tighter request timeout moves the cutoff later (the window can only tighten overall).
    expect(
      computeWatchMarketDispatchWindow(d, { ...ctx, limits: { requestTimeoutMs: 5_000 } }),
    ).toMatchObject({ cutoffAtMs: R + 220_000 });
  });

  it("DM-03: SYNTHETIC listing: the transaction at once, the market at exactly receipt + 210 s, two requests, a target", async () => {
    const env = await capture();
    const calls: { url: string }[] = [];
    const callTimes: number[] = [];
    const fetchFn = freshFetch(env, R, { calls });
    const result = await validate(env, {
      fetchFn: (async (input: unknown, init?: RequestInit) => {
        callTimes.push(env.sched.now);
        return fetchFn(input as string, init);
      }) as typeof fetch,
      watchPolicy: M210,
    });
    expect(result).toMatchObject({ ok: true, outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(result.validationDeadlineAtMs).toBe(R + 225_000);
    expect(calls.map((c) => c.url.startsWith(TEST_RPC_URL))).toEqual([true, false]);
    expect(callTimes[0]! - R).toBeLessThan(1_000);
    expect(callTimes[1]).toBe(R + 210_000);
    const [tx, market] = result.exchanges;
    expect(tx!.purpose).toBe("PRECHECK_TRANSACTION");
    expect(market).toMatchObject({
      purpose: "PRECHECK_MARKET",
      dispatchedAtMs: R + 210_000,
      completedAtMs: R + 210_100,
    });
    // Exact pool, mint and WSOL quote; the age source is the SYNTHETIC pairCreatedAt (= receipt).
    expect(result.target).toMatchObject({
      poolId: POOL,
      mintAddress: MINT,
      quoteMint: WSOL_MINT,
      market: { pairCreatedAtMs: R, receivedAtMs: R + 210_100, ageSecAtReceipt: 210 },
      startWindow: { opensAtMs: R + 240_000, closesAtMs: R + 760_000 },
    });
    // The pure rules re-derive it from the records under the bound policy only.
    expect(
      evaluateWatchCandidateEvidence(result.discovery!, result.exchanges, { watchPolicy: M210 }),
    ).toMatchObject({ outcome: "TARGET_SELECTED", target: result.target });
    expect(
      evaluateWatchCandidateEvidence(result.discovery!, result.exchanges, { watchPolicy: R1 }),
    ).toMatchObject({
      outcome: "EXCHANGE_EVIDENCE_INVALID",
      reason: "EXCHANGE_2_AFTER_VALIDATION_DEADLINE",
    });
  });

  it("DM-04: Watch 05's sealed pairs:null response stays MARKET_NONMATCH / MALFORMED_RESPONSE under both policies", async () => {
    expect(WATCH05_PAIRS_NULL.length).toBe(38);
    expect(sha256(WATCH05_PAIRS_NULL)).toBe(WATCH05_PAIRS_NULL_SHA256);
    // Delayed: the same bytes at receipt + 210 s (SYNTHETIC timing) are still not a listing.
    const env = await capture();
    const delayed = await validate(env, {
      fetchFn: freshFetch(env, R, { marketRawBody: WATCH05_PAIRS_NULL }),
      watchPolicy: M210,
    });
    expect(delayed).toMatchObject({
      ok: false,
      outcome: "MARKET_NONMATCH",
      reason: "MALFORMED_RESPONSE",
      target: null,
      httpAttempts: 2,
    });
    expect(delayed.exchanges[1]).toMatchObject({
      dispatchedAtMs: R + 210_000,
      response: { receivedBytesSha256: WATCH05_PAIRS_NULL_SHA256, retainedBytes: 38 },
    });
    // Immediate (the one-reconnect policy, as Watch 05 ran): the same outcome within the 30 s window.
    const env2 = await capture();
    const immediate = await validate(env2, {
      fetchFn: freshFetch(env2, R, { marketRawBody: WATCH05_PAIRS_NULL }),
      watchPolicy: R1,
    });
    expect(immediate).toMatchObject({
      outcome: "MARKET_NONMATCH",
      reason: "MALFORMED_RESPONSE",
      httpAttempts: 2,
    });
    expect(immediate.exchanges[1]!.dispatchedAtMs - R).toBeLessThan(1_000);
  });

  it("DM-05: early boundary: a market request before receipt + 210 s is never sent and never verifies", async () => {
    // Acquisition: a wait timer that fires 1 ms early is re-armed; the request goes at 210 s.
    const env = await capture();
    const armed: number[] = [];
    const early = await validate(env, {
      fetchFn: freshFetch(env, R),
      watchPolicy: M210,
      timers: wakeWaitAt(env, R + 209_999, armed),
    });
    expect(early).toMatchObject({ outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(early.exchanges[1]!.dispatchedAtMs).toBe(R + 210_000);
    expect(armed).toContain(1);
    // Evidence: the same records with the market request 1 ms earlier are refused.
    const at = (dispatchedAtMs: number) =>
      early.exchanges.map((ex, i) =>
        i === 1 ? { ...ex, dispatchedAtMs, completedAtMs: dispatchedAtMs + 100 } : ex,
      );
    const ctx = { watchPolicy: M210 };
    expect(evaluateWatchCandidateEvidence(early.discovery!, at(R + 209_999), ctx)).toMatchObject({
      outcome: "EXCHANGE_EVIDENCE_INVALID",
      reason: "MARKET_REQUEST_BEFORE_SCHEDULED_DISPATCH",
    });
    expect(evaluateWatchCandidateEvidence(early.discovery!, at(R + 210_000), ctx)).toMatchObject({
      outcome: "TARGET_SELECTED",
    });
    // An immediate request (Watch 05's timing) is not admissible under this policy.
    expect(evaluateWatchCandidateEvidence(early.discovery!, at(R + 118), ctx)).toMatchObject({
      outcome: "EXCHANGE_EVIDENCE_INVALID",
      reason: "MARKET_REQUEST_BEFORE_SCHEDULED_DISPATCH",
    });
  });

  it("DM-06: late boundary: admitted strictly before receipt + 215 s; at the cutoff nothing is sent", async () => {
    // A wait that wakes 1 ms before the cutoff: the request is admitted and completes in time.
    const env = await capture();
    const last = await validate(env, {
      fetchFn: freshFetch(env, R),
      watchPolicy: M210,
      timers: wakeWaitAt(env, R + 214_999),
    });
    expect(last).toMatchObject({ outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(last.exchanges[1]).toMatchObject({
      dispatchedAtMs: R + 214_999,
      completedAtMs: R + 215_099,
    });
    expect(last.target!.market.ageSecAtReceipt).toBe(215);
    // A wait that wakes at the cutoff (a stalled event loop): refused before admission, one request.
    const env2 = await capture();
    const calls: { url: string }[] = [];
    const missed = await validate(env2, {
      fetchFn: freshFetch(env2, R, { calls }),
      watchPolicy: M210,
      timers: wakeWaitAt(env2, R + 215_000),
    });
    expect(missed).toMatchObject({
      ok: false,
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: MARKET_DISPATCH_CUTOFF_REACHED,
      target: null,
      httpAttempts: 1,
    });
    expect(missed.exchanges).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(missed.completedAtMs).toBe(R + 215_000);
    // Evidence: a market request at or after the cutoff never verifies; one before it does.
    const at = (dispatchedAtMs: number) =>
      last.exchanges.map((ex, i) =>
        i === 1 ? { ...ex, dispatchedAtMs, completedAtMs: dispatchedAtMs + 100 } : ex,
      );
    const ctx = { watchPolicy: M210 };
    expect(evaluateWatchCandidateEvidence(last.discovery!, at(R + 215_000), ctx)).toMatchObject({
      outcome: "EXCHANGE_EVIDENCE_INVALID",
      reason: "MARKET_REQUEST_AT_OR_AFTER_DISPATCH_CUTOFF",
    });
    expect(evaluateWatchCandidateEvidence(last.discovery!, at(R + 214_999), ctx)).toMatchObject({
      outcome: "TARGET_SELECTED",
    });
    // The records of the missed dispatch show no market exchange; the acquisition outcome is the
    // one sealed (the verifier preserves it as an acquisition event).
    expect(evaluateWatchCandidateEvidence(missed.discovery!, missed.exchanges, ctx)).toMatchObject({
      outcome: "MARKET_EVIDENCE_UNAVAILABLE",
    });
  });

  it("DM-07: near four hours: a capture 1 s before the ceiling keeps the full 225 s; the backstop never cuts the schedule", async () => {
    const LATE_AT_MS = 14_399_000;
    const r = START_MS + LATE_AT_MS;
    const env = await captureWatch(
      [
        { atMs: 600, data: ACK },
        { atMs: LATE_AT_MS, data: notificationFrame() },
      ],
      FOUR_HOUR_RECONNECT_WATCH_LIMITS,
    );
    expect(env.watchResult.status).toBe("NOTIFICATION_CAPTURED");
    const result = await validate(env, { fetchFn: freshFetch(env, r), watchPolicy: M210 });
    expect(result).toMatchObject({ outcome: "TARGET_SELECTED", httpAttempts: 2 });
    // min(r + 225 s, watch start + 14,625 s = r + 226 s) = r + 225 s.
    expect(result.validationDeadlineAtMs).toBe(r + 225_000);
    expect(result.exchanges[1]!.dispatchedAtMs).toBe(r + 210_000);
    expect(result.exchanges[1]!.dispatchedAtMs).toBe(START_MS + 14_609_000);
    // Pure boundaries on the same discovery: the latest receipt a valid history can carry is
    // watch start + 14,399,999 ms (frames lie strictly inside the ceiling): its window is open.
    const d = result.discovery!;
    const ctx = { watchPolicy: M210 };
    const atReceipt = (ms: number) => ({ ...d, notificationReceivedAtMs: START_MS + ms });
    expect(computeWatchMarketDispatchWindow(atReceipt(14_399_999), ctx)).toEqual({
      notBeforeAtMs: START_MS + 14_609_999,
      cutoffAtMs: START_MS + 14_614_999,
      validationDeadlineAtMs: START_MS + 14_624_999,
      open: true,
    });
    // Only a receipt the verifier would refuse (5 s past the ceiling) could close it.
    const beyond = atReceipt(14_405_000);
    expect(computeWatchMarketDispatchWindow(beyond, ctx)).toMatchObject({
      validationDeadlineAtMs: START_MS + 14_625_000,
      cutoffAtMs: START_MS + 14_615_000,
      open: false,
    });
    expect(evaluateWatchCandidateEvidence(beyond, [], ctx)).toMatchObject({
      outcome: "TRANSACTION_EVIDENCE_UNAVAILABLE",
    });
  });

  it("DM-08: an effective deadline that leaves no dispatch time sends no market request and waits for nothing", async () => {
    const env = await capture();
    const calls: { url: string }[] = [];
    const result = await validate(env, {
      fetchFn: freshFetch(env, R, { calls }),
      watchPolicy: M210,
      overallDeadlineAtMs: R + 220_000,
    });
    expect(result).toMatchObject({
      ok: false,
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: MARKET_DISPATCH_WINDOW_EMPTY,
      httpAttempts: 1,
    });
    expect(calls).toHaveLength(1);
    expect(result.completedAtMs - R).toBeLessThan(1_000);
    // The pure rules decide the same from the numbers alone.
    expect(
      evaluateWatchCandidateEvidence(result.discovery!, result.exchanges, {
        watchPolicy: M210,
        overallDeadlineAtMs: R + 220_000,
      }),
    ).toMatchObject({
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: MARKET_DISPATCH_WINDOW_EMPTY,
    });
  });

  it("DM-09: cancellation during the scheduled wait ends at once with the transaction evidence only", async () => {
    const env = await capture();
    const { controller, registered } = trackedController();
    env.sched.at(R + 100_000, () => controller.abort());
    const calls: { url: string }[] = [];
    const result = await validate(env, {
      fetchFn: freshFetch(env, R, { calls }),
      watchPolicy: M210,
      abortSignal: controller.signal,
    });
    expect(result).toMatchObject({
      ok: false,
      outcome: "OPERATOR_CANCELLED",
      reason: "OPERATOR_CANCELLED: during the scheduled market-check wait",
      httpAttempts: 1,
    });
    expect(result.completedAtMs).toBe(R + 100_000);
    expect(calls).toHaveLength(1);
    expect(registered.size).toBe(0);
  });

  it("DM-10: a failed or non-qualifying transaction ends validation at once (no wait, no market request)", async () => {
    const env = await capture();
    const calls: { url: string }[] = [];
    const failed = await validate(env, {
      fetchFn: freshFetch(env, R, { calls, rpcStatus: 500 }),
      watchPolicy: M210,
    });
    expect(failed).toMatchObject({ outcome: "TRANSACTION_REQUEST_FAILED", httpAttempts: 1 });
    expect(failed.completedAtMs - R).toBeLessThan(1_000);
    expect(calls).toHaveLength(1);
  });

  it("DM-12: stepping clock: the last owner check passes, the session's dispatch timestamp lands exactly on the cutoff, and nothing is sent or charged", async () => {
    const cutoff = R + 215_000;
    /** From `armAt` on, every clock read is 1 ms later than the one before (deterministic). */
    const stepping = (env: Env, armAt: number) => {
      let k = 0;
      const reads: number[] = [];
      const clock = () => {
        if (env.sched.now < armAt) return env.sched.now;
        const t = env.sched.now + k++;
        reads.push(t);
        return t;
      };
      return { clock, reads };
    };
    const run = async (wakeAt: number) => {
      const env = await capture();
      const calls: { url: string }[] = [];
      const step = stepping(env, wakeAt);
      const result = await validate(env, {
        fetchFn: freshFetch(env, R, { calls }),
        watchPolicy: M210,
        timers: wakeWaitAt(env, wakeAt),
        clock: step.clock,
      });
      return { result, calls, reads: step.reads };
    };

    // Probe: how many stepped reads come before the session's dispatch timestamp.
    const probe = await run(R + 210_000);
    expect(probe.result.outcome).toBe("TARGET_SELECTED");
    const d = probe.result.exchanges[1]!.dispatchedAtMs - (R + 210_000);
    expect(d).toBeGreaterThan(2);
    expect(probe.reads[d]).toBe(probe.result.exchanges[1]!.dispatchedAtMs);

    // The same read pattern one ms earlier: every owner check passes and the timestamp is
    // cutoff - 1, inside the window: dispatched and charged.
    const inside = await run(cutoff - d - 1);
    expect(inside.result).toMatchObject({ outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(inside.result.exchanges[1]!.dispatchedAtMs).toBe(cutoff - 1);

    // Shifted by 1 ms: the owner checks read at most cutoff - 1 (all before the timestamp read) and
    // pass; the session's timestamp is exactly the cutoff and is refused DISPATCH_WINDOW_CLOSED.
    const race = await run(cutoff - d);
    expect(race.reads.slice(0, d).every((t) => t < cutoff)).toBe(true);
    expect(race.reads[d]).toBe(cutoff);
    expect(race.result).toMatchObject({
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: MARKET_DISPATCH_CUTOFF_REACHED,
      httpAttempts: 1,
    });
    expect(race.result.exchanges).toHaveLength(1);
    expect(race.result.exchanges.map((e) => e.lane)).toEqual(["SOLANA_RPC"]);
    expect(race.calls).toHaveLength(1);
  });

  it("DM-11: a wait timer that keeps firing early is re-armed at most 5 times; then nothing is sent (fail closed)", async () => {
    const env = await capture();
    const calls: { url: string }[] = [];
    const waits: number[] = [];
    // Every wait timer (aimed at receipt + 210 s) fires at once, without the clock moving.
    const timers = {
      setTimeout: (fn: () => void, ms: number) => {
        const isWait = env.sched.now + ms === R + 210_000;
        if (isWait) waits.push(ms);
        return env.sched.add(fn, isWait ? 0 : ms, "provider");
      },
      clearTimeout: (h: unknown) => env.sched.clear(h),
    };
    const result = await validate(env, {
      fetchFn: freshFetch(env, R, { calls }),
      watchPolicy: M210,
      timers,
    });
    expect(waits).toHaveLength(5);
    expect(result).toMatchObject({
      outcome: "MARKET_REQUEST_FAILED",
      reason: "MARKET_DISPATCH_BEFORE_SCHEDULE",
      httpAttempts: 1,
    });
    expect(result.exchanges).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(env.sched.now).toBeLessThan(R + 210_000);
    // The records alone (one exchange, an open window) cannot show the refusal: not a selection.
    expect(
      evaluateWatchCandidateEvidence(result.discovery!, result.exchanges, { watchPolicy: M210 })
        .outcome,
    ).not.toBe("TARGET_SELECTED");
  });
});

describe("AmmV4WatchCandidateValidation: the eight-hour delayed-market policy (AMM_V4_WATCH_8H_R1_M210_V1)", () => {
  const M8 = EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY;
  const M210 = FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY;
  const R1 = FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY;
  const CEILING_8H = 28_800_000;
  /** The latest capture these tests use: 1 s before the eight-hour ceiling. */
  const LATE_AT_MS = 28_799_000;
  const LATE_R = START_MS + LATE_AT_MS;
  const LATE_SCRIPT = [
    { atMs: 600, data: ACK },
    { atMs: LATE_AT_MS, data: notificationFrame() },
  ];
  const json = (r: BoundedAmmV4CreationWatchResult) => JSON.parse(JSON.stringify(r)) as unknown;

  /** SYNTHETIC chain and market for a pool created at receipt `r` (as in the DM tests). */
  const freshFetch = (env: Env, r: number, o: { calls?: { url: string }[] } = {}) =>
    makeMockFetch(env.sched, {
      rpcResponse: {
        jsonrpc: "2.0",
        id: 1,
        result: initTransactionResult({
          signature: VALID_SIG_A,
          slot: 250_000,
          blockTime: Math.floor(r / 1000),
          openTime: Math.floor(r / 1000) - 28,
        }),
      },
      marketResponse: marketResponse(r),
      ...(o.calls ? { onCall: (c: { url: string }) => o.calls!.push(c) } : {}),
    });
  /** Timers that fire the scheduled market wait (the one long timer near 210 s) at `wakeAt`. */
  const wakeWaitAt = (env: Env, wakeAt: number) => ({
    setTimeout: (fn: () => void, ms: number) =>
      env.sched.add(fn, ms >= 200_000 && ms < 211_000 ? wakeAt - env.sched.now : ms, "provider"),
    clearTimeout: (h: unknown) => env.sched.clear(h),
  });
  const captureLate = () => captureWatch(LATE_SCRIPT, EIGHT_HOUR_RECONNECT_WATCH_LIMITS);

  /**
   * The reviewed collector against a scripted provider whose wall clock runs `ppm` parts per
   * million faster (or slower, negative) than the monotonic timers. Quiet: only the acknowledgement.
   */
  async function captureSkewed(limits: BoundedAmmV4CreationWatchLimits, ppm: number) {
    const sched = new VirtualScheduler(START_MS);
    const transport = new ScriptedTransport();
    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://synthetic.invalid/watch",
      clock: () => START_MS + Math.round((sched.now - START_MS) * (1 + ppm / 1_000_000)),
      timers: {
        setTimeout: (fn: () => void, ms: number) => sched.add(fn, ms, "harness"),
        clearTimeout: (h: unknown) => sched.clear(h),
      },
      transportFactory: () => transport,
      limits,
    });
    const running = watch.start();
    transport.open();
    sched.at(START_MS + 600, () => transport.message(ACK));
    return drive(sched, running);
  }

  it("EM-01: a fifth, distinct reviewed policy: the delayed-market record with the eight-hour ceiling, 29,025 s backstop; the four earlier policies are unchanged", () => {
    expect(M8).toEqual({
      policyId: "AMM_V4_WATCH_8H_R1_M210_V1",
      watchCeilingMs: 28_800_000,
      ackTimeoutMs: 5_000,
      maxIncomingMessages: 100,
      maxPayloadBytes: 1_048_576,
      reconnect: {
        maxReconnects: 1,
        trigger: "PEER_CLOSE_AFTER_ACK",
        delayMs: 1_000,
        secondRequestId: 2,
      },
      marketCheck: { dispatchDelayAfterReceiptMs: 210_000, validationWindowMs: 225_000 },
    });
    expect(M8.reconnect).toEqual(R1.reconnect);
    expect(M8.marketCheck).toEqual(M210.marketCheck);
    for (const o of [M8, M8.reconnect, M8.marketCheck]) expect(Object.isFrozen(o)).toBe(true);
    expect(WATCH_RUN_POLICY_8H_R1_M210).toEqual({
      name: "8h-r1-m210",
      id: "AMM_V4_WATCH_8H_R1_M210_V1",
      sealed: M8,
      collectorLimits: EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
      overallSessionDeadlineMs: 29_025_000,
      validationLimits: DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
      marketDispatchDelayMs: 210_000,
    });
    expect(Object.isFrozen(WATCH_RUN_POLICY_8H_R1_M210)).toBe(true);
    // The window is exactly the backstop headroom: watch ceiling + 225 s.
    expect(WATCH_RUN_POLICY_8H_R1_M210.overallSessionDeadlineMs - CEILING_8H).toBe(
      DELAYED_MARKET_WATCH_VALIDATION_LIMITS.validationWindowMs,
    );
    // The closed set: the four earlier entries, unchanged and in order, then the new one.
    expect(Object.isFrozen(REVIEWED_WATCH_RUN_POLICIES)).toBe(true);
    expect(REVIEWED_WATCH_RUN_POLICIES).toHaveLength(5);
    const earlier = [
      WATCH_RUN_POLICY_15M,
      WATCH_RUN_POLICY_4H,
      WATCH_RUN_POLICY_4H_R1,
      WATCH_RUN_POLICY_4H_R1_M210,
    ];
    earlier.forEach((p, i) => expect(REVIEWED_WATCH_RUN_POLICIES[i]).toBe(p));
    expect(REVIEWED_WATCH_RUN_POLICIES[4]).toBe(WATCH_RUN_POLICY_8H_R1_M210);
    expect(
      earlier.map((p) => [p.name, p.id, p.overallSessionDeadlineMs, p.marketDispatchDelayMs]),
    ).toEqual([
      ["15m", "AMM_V4_WATCH_15M_V1", 930_000, null],
      ["4h", "AMM_V4_WATCH_4H_V1", 14_430_000, null],
      ["4h-r1", "AMM_V4_WATCH_4H_R1_V1", 14_430_000, null],
      ["4h-r1-m210", "AMM_V4_WATCH_4H_R1_M210_V1", 14_625_000, 210_000],
    ]);
    expect(WATCH_RUN_POLICY_4H_R1_M210.sealed).toBe(M210);
    expect(M210.watchCeilingMs).toBe(14_400_000);
    expect(WATCH_RUN_POLICY_4H_R1_M210.collectorLimits).toBe(FOUR_HOUR_RECONNECT_WATCH_LIMITS);
    // Names, ids and sealed records are unique, and each record selects only its own policy.
    expect(new Set(REVIEWED_WATCH_RUN_POLICIES.map((p) => p.name)).size).toBe(5);
    expect(new Set(REVIEWED_WATCH_RUN_POLICIES.map((p) => p.id)).size).toBe(5);
    for (const p of REVIEWED_WATCH_RUN_POLICIES) {
      expect(reviewedWatchRunPolicyForRecord(JSON.parse(JSON.stringify(p.sealed)))).toBe(p);
    }
  });

  it("EM-02: an altered, relabelled or mixed record is refused: never read as the eight-hour policy or as an earlier one, and nothing is sent", async () => {
    const env = await captureWatch(DEFAULT_SCRIPT, EIGHT_HOUR_RECONNECT_WATCH_LIMITS);
    const altered: unknown[] = [
      { ...M8, policyId: M210.policyId },
      { ...M210, policyId: M8.policyId },
      { ...M8, watchCeilingMs: 14_400_000 },
      { ...M8, watchCeilingMs: 28_800_001 },
      { ...M8, watchCeilingMs: 86_400_000 },
      { ...M8, marketCheck: undefined },
      { ...M8, reconnect: undefined },
      { ...M8, reconnect: { ...M8.reconnect, maxReconnects: 2 } },
      { ...M8, reconnect: { ...M8.reconnect, delayMs: 0 } },
      { ...M8, reconnect: { ...M8.reconnect, secondRequestId: 3 } },
      { ...M8, marketCheck: { ...M8.marketCheck, dispatchDelayAfterReceiptMs: 0 } },
      { ...M8, marketCheck: { ...M8.marketCheck, validationWindowMs: 450_000 } },
      { ...M8, ackTimeoutMs: 10_000 },
      { ...M8, maxIncomingMessages: 200 },
      { ...M8, maxPayloadBytes: 2_097_152 },
      { ...M8, policyId: undefined },
      { ...M8, policyId: "AMM_V4_WATCH_8H_R1_M210_V2" },
      { ...M8, policyId: "AMM_V4_WATCH_8H_V1" },
      { ...M8, extra: 1 },
      { ...R1, watchCeilingMs: 28_800_000 },
      { ...FOUR_HOUR_REVIEWED_WATCH_POLICY, watchCeilingMs: 28_800_000 },
      { ...REVIEWED_WATCH_POLICY, watchCeilingMs: 28_800_000 },
    ];
    for (const record of altered) {
      const label = JSON.stringify(record);
      expect(reviewedWatchRunPolicyForRecord(record), label).toBeNull();
      const watchPolicy = record as typeof M8;
      expect(
        () => validateWatchedDiscoveryEvidence(env.watchResult, { watchPolicy }),
        label,
      ).toThrow(/WATCH_VALIDATION_CONFIG_INVALID/);
      let sent = 0;
      await expect(
        validate(env, { fetchFn: makeMockFetch(env.sched, { onCall: () => sent++ }), watchPolicy }),
        label,
      ).rejects.toThrow(/WATCH_VALIDATION_CONFIG_INVALID/);
      expect(sent, label).toBe(0);
    }
    // Records compare by content: key order alone does not matter.
    const reordered = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(M8).reverse())));
    expect(reviewedWatchRunPolicyForRecord(reordered)).toBe(WATCH_RUN_POLICY_8H_R1_M210);
  });

  it("EM-03: a capture 28,799 s into an eight-hour watch is valid only under the eight-hour policy; under the four-hour delayed-market policy it is refused before any request", async () => {
    const env = await captureLate();
    expect(env.watchResult.status).toBe("NOTIFICATION_CAPTURED");
    expect(env.watchResult.observations.clientPingsSentCount).toBe(1_439);
    expect(validateWatchedDiscoveryEvidence(env.watchResult, { watchPolicy: M8 })).toMatchObject({
      ok: true,
      discovery: { notificationReceivedAtMs: LATE_R, watchStartedAtMs: START_MS },
    });
    for (const [label, watchPolicy] of [
      ["4h-r1-m210", M210],
      ["4h-r1", R1],
      ["4h", FOUR_HOUR_REVIEWED_WATCH_POLICY],
      ["15m", REVIEWED_WATCH_POLICY],
      ["default", undefined],
    ] as const) {
      expect(validateWatchedDiscoveryEvidence(env.watchResult, { watchPolicy }).ok, label).toBe(
        false,
      );
    }
    const refusedCalls: { url: string }[] = [];
    const refused = await validate(env, {
      fetchFn: freshFetch(env, LATE_R, { calls: refusedCalls }),
      watchPolicy: M210,
    });
    expect(refused.ok).toBe(false);
    expect(["DISCOVERY_EVIDENCE_INVALID", "DISCOVERY_TAMPERED"]).toContain(refused.outcome);
    expect(refused.httpAttempts).toBe(0);
    expect(refusedCalls).toHaveLength(0);
  });

  it("EM-04: near eight hours a capture 1 s before the ceiling keeps the full 225 s: the transaction at once, the market at exactly watch start + 29,009 s", async () => {
    const env = await captureLate();
    const calls: { url: string }[] = [];
    const callTimes: number[] = [];
    const fetchFn = freshFetch(env, LATE_R, { calls });
    const result = await validate(env, {
      fetchFn: (async (input: unknown, init?: RequestInit) => {
        callTimes.push(env.sched.now);
        return fetchFn(input as string, init);
      }) as typeof fetch,
      watchPolicy: M8,
    });
    expect(result).toMatchObject({ ok: true, outcome: "TARGET_SELECTED", httpAttempts: 2 });
    // min(r + 225 s, watch start + 29,025 s = r + 226 s) = r + 225 s.
    expect(result.validationDeadlineAtMs).toBe(LATE_R + 225_000);
    expect(calls.map((c) => c.url.startsWith(TEST_RPC_URL))).toEqual([true, false]);
    expect(callTimes[0]! - LATE_R).toBeLessThan(1_000);
    expect(callTimes[1]).toBe(LATE_R + 210_000);
    expect(result.exchanges[1]!.dispatchedAtMs).toBe(START_MS + 29_009_000);
    expect(result.target!.poolId).toBe(POOL);
    // Pure re-derivation agrees only under the eight-hour policy.
    expect(
      evaluateWatchCandidateEvidence(result.discovery!, result.exchanges, { watchPolicy: M8 }),
    ).toMatchObject({ outcome: "TARGET_SELECTED" });
    expect(() =>
      evaluateWatchCandidateEvidence(result.discovery!, result.exchanges, {
        watchPolicy: { ...M8, watchCeilingMs: 14_400_000 },
      }),
    ).toThrow(/WATCH_VALIDATION_CONFIG_INVALID/);
  });

  it("EM-05: deadline boundaries at eight hours: the latest valid receipt keeps an open window; the 29,025 s backstop binds only past the ceiling; a caller deadline can empty the window", async () => {
    const env = await captureWatch(DEFAULT_SCRIPT, EIGHT_HOUR_RECONNECT_WATCH_LIMITS);
    const v = validateWatchedDiscoveryEvidence(env.watchResult, { watchPolicy: M8 });
    if (!v.ok) throw new Error(`fixture: ${v.reason}`);
    const ctx = { watchPolicy: M8 };
    const atReceipt = (ms: number) => ({ ...v.discovery, notificationReceivedAtMs: START_MS + ms });
    // A short capture: the same window as the four-hour delayed-market policy.
    expect(computeWatchMarketDispatchWindow(atReceipt(10_000), ctx)).toEqual({
      notBeforeAtMs: START_MS + 220_000,
      cutoffAtMs: START_MS + 225_000,
      validationDeadlineAtMs: START_MS + 235_000,
      open: true,
    });
    expect(computeWatchMarketDispatchWindow(atReceipt(10_000), { watchPolicy: M210 })).toEqual(
      computeWatchMarketDispatchWindow(atReceipt(10_000), ctx),
    );
    // The latest receipt a valid history can carry (frames lie strictly inside the ceiling).
    expect(computeWatchMarketDispatchWindow(atReceipt(28_799_999), ctx)).toEqual({
      notBeforeAtMs: START_MS + 29_009_999,
      cutoffAtMs: START_MS + 29_014_999,
      validationDeadlineAtMs: START_MS + 29_024_999,
      open: true,
    });
    // Past the ceiling the backstop binds (and the verifier refuses such a receipt anyway).
    expect(computeWatchValidationDeadline(atReceipt(28_810_000), ctx)).toBe(START_MS + 29_025_000);
    expect(computeWatchMarketDispatchWindow(atReceipt(28_805_000), ctx)).toMatchObject({
      validationDeadlineAtMs: START_MS + 29_025_000,
      cutoffAtMs: START_MS + 29_015_000,
      open: false,
    });
    // The four-hour backstop is unchanged: the same late receipt ends at watch start + 14,625 s.
    expect(computeWatchValidationDeadline(atReceipt(14_410_000), { watchPolicy: M210 })).toBe(
      START_MS + 14_625_000,
    );
    expect(computeWatchValidationDeadline(atReceipt(14_410_000), ctx)).toBe(START_MS + 14_635_000);
    // A caller deadline at receipt + 220 s leaves no admissible dispatch: one request, no wait.
    const late = await captureLate();
    const calls: { url: string }[] = [];
    const empty = await validate(late, {
      fetchFn: freshFetch(late, LATE_R, { calls }),
      watchPolicy: M8,
      overallDeadlineAtMs: LATE_R + 220_000,
    });
    expect(empty).toMatchObject({
      ok: false,
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: MARKET_DISPATCH_WINDOW_EMPTY,
      httpAttempts: 1,
    });
    expect(calls).toHaveLength(1);
    expect(empty.completedAtMs - LATE_R).toBeLessThan(1_000);
  });

  it("EM-06: delayed dispatch boundaries at eight hours: never before receipt + 210 s, admitted strictly before receipt + 215 s, nothing at the cutoff", async () => {
    // A wait that fires 1 ms early is re-armed; the request still goes at r + 210 s.
    const a = await captureLate();
    const early = await validate(a, {
      fetchFn: freshFetch(a, LATE_R),
      watchPolicy: M8,
      timers: wakeWaitAt(a, LATE_R + 209_999),
    });
    expect(early).toMatchObject({ outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(early.exchanges[1]!.dispatchedAtMs).toBe(LATE_R + 210_000);
    // Woken 1 ms before the cutoff: admitted.
    const b = await captureLate();
    const last = await validate(b, {
      fetchFn: freshFetch(b, LATE_R),
      watchPolicy: M8,
      timers: wakeWaitAt(b, LATE_R + 214_999),
    });
    expect(last).toMatchObject({ outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(last.exchanges[1]!.dispatchedAtMs).toBe(LATE_R + 214_999);
    // Woken at the cutoff: refused before admission, one request.
    const c = await captureLate();
    const calls: { url: string }[] = [];
    const missed = await validate(c, {
      fetchFn: freshFetch(c, LATE_R, { calls }),
      watchPolicy: M8,
      timers: wakeWaitAt(c, LATE_R + 215_000),
    });
    expect(missed).toMatchObject({
      ok: false,
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: MARKET_DISPATCH_CUTOFF_REACHED,
      httpAttempts: 1,
    });
    expect(calls).toHaveLength(1);
    // Evidence: a market dispatch outside [r + 210 s, r + 215 s) never verifies.
    const at = (dispatchedAtMs: number) =>
      last.exchanges.map((ex, i) =>
        i === 1 ? { ...ex, dispatchedAtMs, completedAtMs: dispatchedAtMs + 100 } : ex,
      );
    const ctx = { watchPolicy: M8 };
    expect(
      evaluateWatchCandidateEvidence(last.discovery!, at(LATE_R + 209_999), ctx),
    ).toMatchObject({
      outcome: "EXCHANGE_EVIDENCE_INVALID",
      reason: "MARKET_REQUEST_BEFORE_SCHEDULED_DISPATCH",
    });
    expect(
      evaluateWatchCandidateEvidence(last.discovery!, at(LATE_R + 215_000), ctx),
    ).toMatchObject({
      outcome: "EXCHANGE_EVIDENCE_INVALID",
      reason: "MARKET_REQUEST_AT_OR_AFTER_DISPATCH_CUTOFF",
    });
    expect(
      evaluateWatchCandidateEvidence(last.discovery!, at(LATE_R + 210_000), ctx),
    ).toMatchObject({ outcome: "TARGET_SELECTED" });
  });

  it("EM-07: cancellation during the scheduled wait near eight hours ends at once with the transaction evidence only", async () => {
    const env = await captureLate();
    const { controller, registered } = trackedController();
    env.sched.at(LATE_R + 100_000, () => controller.abort());
    const calls: { url: string }[] = [];
    const result = await validate(env, {
      fetchFn: freshFetch(env, LATE_R, { calls }),
      watchPolicy: M8,
      abortSignal: controller.signal,
    });
    expect(result).toMatchObject({
      ok: false,
      outcome: "OPERATOR_CANCELLED",
      reason: "OPERATOR_CANCELLED: during the scheduled market-check wait",
      httpAttempts: 1,
    });
    expect(result.completedAtMs).toBe(LATE_R + 100_000);
    expect(calls).toHaveLength(1);
    expect(registered.size).toBe(0);
  });

  it("EM-08: every honest history is judged by its own policy: eight-hour histories pass only the eight-hour rules, and earlier histories never pass them", async () => {
    const quiet8 = await captureWatch(
      [{ atMs: 600, data: ACK }],
      EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
    );
    const late8 = await captureLate();
    expect(quiet8.watchResult.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(quiet8.watchResult.observations.durationMs).toBe(CEILING_8H);
    for (const r of [quiet8.watchResult, late8.watchResult]) {
      expect(watchHistoryPolicyViolations(json(r), WATCH_RUN_POLICY_8H_R1_M210)).toEqual([]);
      for (const p of REVIEWED_WATCH_RUN_POLICIES.slice(0, 4)) {
        expect(watchHistoryPolicyViolations(json(r), p), p.id).not.toEqual([]);
      }
    }
    const quiet4 = await captureWatch([{ atMs: 600, data: ACK }], FOUR_HOUR_RECONNECT_WATCH_LIMITS);
    const quiet15 = await captureWatch([{ atMs: 600, data: ACK }], DEFAULT_CREATION_WATCH_LIMITS);
    expect(
      watchHistoryPolicyViolations(json(quiet4.watchResult), WATCH_RUN_POLICY_4H_R1_M210),
    ).toEqual([]);
    expect(
      watchHistoryPolicyViolations(json(quiet4.watchResult), WATCH_RUN_POLICY_8H_R1_M210),
    ).toEqual(expect.arrayContaining(["WATCH_STARTED_CEILING_MISMATCH", "CEILING_NOT_REACHED"]));
    // A single-connection history has no reconnect record at all.
    expect(
      watchHistoryPolicyViolations(json(quiet15.watchResult), WATCH_RUN_POLICY_8H_R1_M210),
    ).toEqual(["RECONNECT_RECORD_MALFORMED"]);
  });

  it("EM-09: the 5 s timing allowance, reviewed for eight hours: a wall clock within about 174 ppm of the timers passes; beyond it the cumulative duration and keepalive checks fail", async () => {
    const P8 = WATCH_RUN_POLICY_8H_R1_M210;
    expect(WATCH_TIMING_TOLERANCE_MS).toBe(5_000);
    // The allowance is the same; over twice the ceiling it admits half the rate.
    expect((WATCH_TIMING_TOLERANCE_MS / 14_400_000) * 1e6).toBeCloseTo(347.2, 1);
    expect((WATCH_TIMING_TOLERANCE_MS / CEILING_8H) * 1e6).toBeCloseTo(173.6, 1);
    // A quarter of one keepalive interval, under 1% of the shortest reviewed ceiling.
    expect(WATCH_TIMING_TOLERANCE_MS).toBe(DEFAULT_CREATION_WATCH_LIMITS.pingIntervalMs / 4);
    expect(WATCH_TIMING_TOLERANCE_MS).toBeLessThan(
      DEFAULT_CREATION_WATCH_LIMITS.watchCeilingMs / 100,
    );

    const fast170 = await captureSkewed(EIGHT_HOUR_RECONNECT_WATCH_LIMITS, 170);
    expect(fast170.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(fast170.observations.durationMs).toBe(CEILING_8H + 4_896);
    expect(watchHistoryPolicyViolations(json(fast170), P8)).toEqual([]);
    const fast180 = await captureSkewed(EIGHT_HOUR_RECONNECT_WATCH_LIMITS, 180);
    expect(fast180.observations.durationMs).toBe(CEILING_8H + 5_184);
    expect(watchHistoryPolicyViolations(json(fast180), P8)).toEqual(["DURATION_EXCEEDS_CEILING"]);

    const slow170 = await captureSkewed(EIGHT_HOUR_RECONNECT_WATCH_LIMITS, -170);
    expect(slow170.observations.durationMs).toBe(CEILING_8H - 4_896);
    expect(watchHistoryPolicyViolations(json(slow170), P8)).toEqual([]);
    const slow180 = await captureSkewed(EIGHT_HOUR_RECONNECT_WATCH_LIMITS, -180);
    expect(slow180.observations.durationMs).toBe(CEILING_8H - 5_184);
    expect(watchHistoryPolicyViolations(json(slow180), P8)).toEqual(
      expect.arrayContaining(["CEILING_NOT_REACHED", "KEEPALIVE_CADENCE_INVALID"]),
    );

    // The same 180 ppm over four hours stays inside the allowance (2,592 ms).
    const four180 = await captureSkewed(FOUR_HOUR_RECONNECT_WATCH_LIMITS, -180);
    expect(watchHistoryPolicyViolations(json(four180), WATCH_RUN_POLICY_4H_R1_M210)).toEqual([]);
  });
});
