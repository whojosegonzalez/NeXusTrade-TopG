/**
 * Watch entry point (offline): collector → validator → sealer composed by `runFreshAmmV4Watch`.
 * Every dependency is injected and SYNTHETIC: a scripted in-memory WebSocket transport, a mocked
 * fetch and the shared virtual scheduler. Artifacts are written only into this test's own OS
 * temporary directories. No real network, socket, daemon, credential or capture.
 */
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import {
  WATCH_CLI_SHUTDOWN_TIMEOUT_MS,
  WATCH_EXIT_CODES,
  WATCH_RUN_POLICY,
  WATCH_USAGE,
  buildWatchPlan,
  endWatchCliProcess,
  printableError,
  runFreshAmmV4Watch,
  type FreshAmmV4WatchDeps,
  type FreshAmmV4WatchResult,
  type WatchCliProcess,
  type WatchRunStageBoundary,
} from "./fresh-amm-v4-watch.js";
import { WATCH_EVIDENCE_FILES, verifyWatchEvidence } from "./fresh-amm-v4-watch-evidence.js";
import {
  SOLANA_ENDPOINT_ERRORS,
  resolveSolanaEndpoints,
} from "./paper-single-candidate-diagnostic.js";
import {
  ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER,
  REVIEWED_TREE_MODIFICATIONS,
  evaluateWatchedPilotHandoff,
  type GitRunner,
} from "./paper-pilot-handoff.js";
import {
  DEFAULT_CREATION_WATCH_LIMITS,
  FOUR_HOUR_CREATION_WATCH_LIMITS,
  FOUR_HOUR_RECONNECT_WATCH_LIMITS,
  EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
} from "../candidate-scanner/BoundedAmmV4CreationWatch.js";
import {
  DEFAULT_WATCH_VALIDATION_LIMITS,
  DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
  FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY,
  FOUR_HOUR_REVIEWED_WATCH_POLICY,
  OVERALL_SESSION_DEADLINE_MS,
  REVIEWED_WATCH_POLICY,
  reviewedSubscriptionPayload,
} from "../candidate-scanner/AmmV4WatchCandidateValidation.js";
import type { ISolanaKeepaliveWebSocketTransport } from "../candidate-scanner/RaydiumTransportObservationProbe.js";
import {
  PRECHECK_ROOT_SEGMENTS,
  RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION,
} from "./fresh-amm-v4-precheck.js";
import {
  MINT,
  POOL,
  START_MS,
  TEST_RPC_URL,
  VirtualScheduler,
  drive,
  initTransactionResult,
  marketResponse,
} from "./fresh-amm-v4-precheck.test-support.js";
import { serializeJsonPreservingBigInts } from "../research/pilot/RaydiumAmmV4SnapshotAcquisition.js";

type Loose = ReturnType<typeof JSON.parse>;

const SIG =
  "CeD7gRMFdZKnrBxCWczhvDmfAz4ke5NFKvqAi9jSwzCQReUhecVgBJb112WuuR9eVmzFDwMsQDWEa1WWhbF3aoB";
const RPC_KEY = "SYNTHETIC-watch-entry-key-987";
const RPC_URL = `${TEST_RPC_URL}/?key=${RPC_KEY}`;
const WS_URL = RPC_URL.replace(/^http:/i, "ws:");
const SECRETS = [RPC_URL, WS_URL, RPC_KEY];
const NOTIFY_AT = START_MS + 10_000;
const RUN = [...PRECHECK_ROOT_SEGMENTS, "watch-run-01"].join("/");

// ---------------------------------------------------------------------------------------------
// SYNTHETIC harness
// ---------------------------------------------------------------------------------------------

class ScriptedTransport implements ISolanaKeepaliveWebSocketTransport {
  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners: Record<string, ((...args: never[]) => void)[]> = {};
  constructor(private readonly o: { throwOnClose?: boolean; stayOpen?: boolean } = {}) {}
  on = ((event: string, listener: (...args: never[]) => void) => {
    (this.listeners[event] ??= []).push(listener);
  }) as ISolanaKeepaliveWebSocketTransport["on"];
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    if (this.o.throwOnClose) throw new Error("SYNTHETIC close failure");
    this.readyState = 3;
  }
  terminate(): void {
    if (!this.o.stayOpen) this.readyState = 3;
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
  /** The provider drops the connection (SYNTHETIC abnormal closure). */
  drop(): void {
    this.readyState = 3;
    for (const l of this.listeners.close ?? []) (l as (c: number, r: string) => void)(1006, "");
  }
  listenerCount(): number {
    return Object.values(this.listeners).reduce((n, ls) => n + ls.length, 0);
  }
}

const ACK = JSON.stringify({ jsonrpc: "2.0", id: 1, result: 42 });
const NOTIFICATION = JSON.stringify({
  jsonrpc: "2.0",
  method: "logsNotification",
  params: {
    subscription: 42,
    result: {
      context: { slot: 250_000 },
      value: { err: null, signature: SIG, logs: ["Program log: initialize2"] },
    },
  },
});

interface FetchOptions {
  rpcStatus?: number;
  rpcDelayMs?: number;
  marketDelayMs?: number;
  marketThrows?: boolean;
  /** Shifts every synthetic chain and market time (a capture late in a long watch). */
  chainShiftMs?: number;
  /** Replaces the market body (e.g. a pool DexScreener has not listed). */
  marketBody?: unknown;
}

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function harness(
  o: {
    script?: readonly { atMs: number; data: string }[];
    transport?: { throwOnClose?: boolean; stayOpen?: boolean };
    fetch?: FetchOptions;
    env?: Record<string, string | undefined>;
    expectWsUrl?: string;
  } = {},
) {
  const projectRoot = mkdtempSync(path.join(os.tmpdir(), "watch-entry-test-"));
  roots.push(projectRoot);
  const sched = new VirtualScheduler(START_MS);
  const lines: string[] = [];
  const transports: ScriptedTransport[] = [];
  const calls: { url: string; body: string | null }[] = [];
  let loads = 0;
  const controller = new AbortController();
  const script = o.script ?? [
    { atMs: 600, data: ACK },
    { atMs: 10_000, data: NOTIFICATION },
  ];
  for (const s of script) {
    sched.at(START_MS + s.atMs, () => {
      const t = transports[0];
      if (t && t.readyState === 1) t.message(s.data);
    });
  }
  const delay = (ms: number, signal?: AbortSignal | null) =>
    new Promise<void>((resolve, reject) => {
      const id = sched.add(() => resolve(), ms, "harness");
      signal?.addEventListener(
        "abort",
        () => {
          sched.clear(id);
          reject(new Error("aborted"));
        },
        { once: true },
      );
    });
  const f = o.fetch ?? {};
  const fetchFn = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const body = typeof init?.body === "string" ? init.body : null;
    calls.push({ url, body });
    if (url.startsWith(TEST_RPC_URL)) {
      await delay(f.rpcDelayMs ?? 100, init?.signal);
      if (f.rpcStatus !== undefined && f.rpcStatus !== 200) {
        return new Response(JSON.stringify({ error: "SYNTHETIC" }), { status: f.rpcStatus });
      }
      const id = (JSON.parse(String(body)) as { id: number }).id;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: initTransactionResult({
            signature: SIG,
            slot: 250_000,
            blockTime: Math.floor((START_MS + (f.chainShiftMs ?? 0)) / 1000) - 300,
            openTime: Math.floor((START_MS + (f.chainShiftMs ?? 0)) / 1000) - 290,
          }),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.startsWith("https://api.dexscreener.com/")) {
      await delay(f.marketDelayMs ?? 100, init?.signal);
      if (f.marketThrows) throw new Error("SYNTHETIC network failure");
      const market = f.marketBody ?? marketResponse(START_MS + (f.chainShiftMs ?? 0) - 300_000);
      return new Response(JSON.stringify(market), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`SYNTHETIC: unexpected URL ${url}`);
  }) as unknown as typeof fetch;

  const deps = (extra: Partial<FreshAmmV4WatchDeps> = {}): FreshAmmV4WatchDeps => ({
    env: o.env ?? { SOLANA_RPC_URL: RPC_URL },
    loadEnvironment: () => {
      loads++;
    },
    createWebSocketTransport: (url: string) => {
      expect(url).toBe(o.expectWsUrl ?? WS_URL);
      const t = new ScriptedTransport(o.transport);
      transports.push(t);
      sched.add(() => t.open(), 0, "harness");
      return t;
    },
    fetchFn,
    clock: () => sched.now,
    timers: {
      setTimeout: (fn: () => void, ms: number) => sched.add(fn, ms, "provider"),
      clearTimeout: (h: unknown) => sched.clear(h),
    },
    projectRoot,
    signal: controller.signal,
    log: (line: string) => lines.push(line),
    ...extra,
  });
  const run = (args: readonly string[], extra: Partial<FreshAmmV4WatchDeps> = {}) =>
    drive(sched, runFreshAmmV4Watch(args, deps(extra)));
  return {
    projectRoot,
    sched,
    lines,
    transports,
    calls,
    controller,
    loads: () => loads,
    run,
    abs: (rel: string) => path.join(projectRoot, ...rel.split("/")),
  };
}

type Harness = ReturnType<typeof harness>;

function listFiles(dir: string, rel = ""): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((d) => {
    const p = rel ? `${rel}/${d.name}` : d.name;
    return d.isDirectory() ? listFiles(dir, p) : [p];
  });
}

/** No credential form in any printed line or in any stored file. */
function expectNoSecrets(h: Harness) {
  for (const line of h.lines) for (const s of SECRETS) expect(line.includes(s), line).toBe(false);
  if (!existsSync(h.abs(RUN))) return;
  for (const f of listFiles(h.abs(RUN))) {
    const text = readFileSync(path.join(h.abs(RUN), ...f.split("/")), "utf8");
    for (const s of SECRETS) expect(text.includes(s), `${s} in ${f}`).toBe(false);
  }
}

/** Owned timers and transports are gone when the run returns. */
function expectCleanedUp(h: Harness, r: FreshAmmV4WatchResult) {
  expect(h.sched.count("provider")).toBe(0);
  for (const t of h.transports) expect(t.readyState).toBe(3);
  expect(r.cleanup?.transportsStillOpen).toBe(0);
}

const readJson = (h: Harness, rel: string): Loose =>
  JSON.parse(readFileSync(path.join(h.abs(RUN), ...rel.split("/")), "utf8"));

/** A fake git runner for which the code pin passes (handoff assertions only). */
const allowedGit: GitRunner = (args) => {
  if (args[0] === "diff" && args[1] === "--name-status") {
    return {
      status: 0,
      stdout: [
        ...ALLOWED_ADDITIONS_SINCE_REVIEWED_RUNNER.map((f) => `A\t${f}`),
        ...Object.keys(REVIEWED_TREE_MODIFICATIONS).map((f) => `M\t${f}`),
      ].join("\n"),
    };
  }
  if (args[0] === "ls-tree") {
    return {
      status: 0,
      stdout: Object.entries(REVIEWED_TREE_MODIFICATIONS)
        .map(([file, e]) => `${e.mode} ${e.type} ${e.oid}\t${file}`)
        .join("\n"),
    };
  }
  return { status: 0, stdout: args[0] === "rev-parse" ? "a".repeat(40) : "" };
};

const rpcMethods = (h: Harness) =>
  h.calls
    .filter((c) => c.url.startsWith(TEST_RPC_URL))
    .map((c) => (JSON.parse(String(c.body)) as { method: string }).method);

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("fresh AMM v4 watch entry point (offline)", () => {
  it("E-01: help, dry run and verify are inert; conflicting modes are refused", async () => {
    const h = harness();
    const help = await h.run(["--help"]);
    expect(help).toMatchObject({ mode: "HELP", exitCode: WATCH_EXIT_CODES.OK });
    expect(h.lines[0]).toBe(WATCH_USAGE);
    expect(h.lines.join("\n")).toContain("PAPER_FRESH_AMM_V4_WATCH_RUN_PLAN");

    const dry = await h.run(["--out-dir", RUN]);
    expect(dry).toMatchObject({ mode: "DRY_RUN", exitCode: 0 });
    expect(dry.planDigestSha256).toMatch(/^[0-9a-f]{64}$/);
    const plan = JSON.parse(h.lines[h.lines.length - 1]!) as Loose;
    expect(plan).toMatchObject({ mode: "DRY_RUN", outDir: RUN });
    // The plan states the reviewed, fixed limits.
    expect(plan.policy.webSocket).toMatchObject({
      connections: 1,
      subscriptions: 1,
      reconnects: 0,
      retries: 0,
      maxQualifyingNotifications: 1,
      feeDestination: RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION,
      limits: { ...DEFAULT_CREATION_WATCH_LIMITS },
    });
    expect(plan.policy.validation).toMatchObject({
      transactionRetrievals: 1,
      marketRequests: 1,
      signaturePages: 0,
      limits: { ...DEFAULT_WATCH_VALIDATION_LIMITS },
      overallSessionDeadlineMs: 930_000,
    });
    expect(WATCH_RUN_POLICY.webSocket.limits.watchCeilingMs).toBe(900_000);
    expect(WATCH_RUN_POLICY.validation.limits).toMatchObject({
      maxHttpAttempts: 2,
      requestTimeoutMs: 10_000,
      rpcMaxResponseBytes: 1_048_576,
      dexscreenerMaxResponseBytes: 1_048_576,
      validationWindowMs: 30_000,
    });
    expect(OVERALL_SESSION_DEADLINE_MS).toBe(930_000);

    // Verify on a missing run reads nothing else and reports an integrity failure.
    const verify = await h.run(["--verify", RUN]);
    expect(verify).toMatchObject({
      mode: "VERIFY",
      exitCode: WATCH_EXIT_CODES.INTEGRITY_FAILED,
      verification: { integrity: { ok: false, problems: ["OUTPUT_DIRECTORY_MISSING"] } },
    });

    // Nothing was loaded, opened, requested or written.
    expect(h.loads()).toBe(0);
    expect(h.transports).toEqual([]);
    expect(h.calls).toEqual([]);
    expect(readdirSync(h.projectRoot)).toEqual([]);
    expectNoSecrets(h);

    for (const args of [
      ["--help", "--live"],
      ["--help", "--out-dir", RUN],
      ["--verify", RUN, "--live"],
      ["--verify", RUN, "--out-dir", RUN],
      ["--live"],
      [],
      ["--out-dir", RUN, "--out-dir", RUN],
      ["--out-dir", RUN, "positional"],
      ["--out-dir", RUN, "--reconnect"],
      ["--verify", ""],
    ]) {
      await expect(h.run(args), args.join(" ")).rejects.toThrow(/^\[CLI_INVALID_ARG\]/);
    }
    expect(h.loads()).toBe(0);
    expect(h.transports).toEqual([]);
  });

  it("E-02: invalid output locations and configuration are refused before any transport or write", async () => {
    const h = harness();
    for (const out of [
      "data/research/single-candidate/watch",
      PRECHECK_ROOT_SEGMENTS.join("/"),
      `${RUN}/nested`,
      [...PRECHECK_ROOT_SEGMENTS, "bad name"].join("/"),
      [...PRECHECK_ROOT_SEGMENTS, ".hidden"].join("/"),
      "../outside",
    ]) {
      await expect(h.run(["--out-dir", out, "--live"]), out).rejects.toThrow(
        /^\[CLI_INVALID_ARG\]/,
      );
    }
    mkdirSync(h.abs(RUN), { recursive: true });
    await expect(h.run(["--out-dir", RUN, "--live"])).rejects.toThrow(/^\[OUTPUT_EXISTS\]/);
    await expect(h.run(["--out-dir", RUN])).rejects.toThrow(/^\[OUTPUT_EXISTS\]/);
    expect(h.loads()).toBe(0);
    rmSync(h.abs(RUN), { recursive: true });

    for (const env of [
      {},
      { SOLANA_RPC_URL: "" },
      { SOLANA_RPC_URL: "wss://synthetic.invalid/?key=SYNTHETIC-not-http" },
      { SOLANA_RPC_URL: "ftp://synthetic.invalid" },
      { SOLANA_RPC_URL: "http://" },
    ]) {
      const c = harness({ env });
      const err = await c.run(["--out-dir", RUN, "--live"]).catch((e: unknown) => e);
      expect(err, JSON.stringify(env)).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(
        "[MISSING_CONFIGURATION] SOLANA_RPC_URL (http or https) is required for --live",
      );
      expect(printableError(err)).toBe((err as Error).message);
      expect(c.loads()).toBe(1);
      expect(c.transports).toEqual([]);
      expect(c.calls).toEqual([]);
      expect(readdirSync(c.projectRoot)).toEqual([]);
    }
    // Errors from elsewhere print only their code.
    expect(printableError(new Error(`[TRANSPORT_X] ${RPC_URL}`))).toBe("[TRANSPORT_X]");
    expect(printableError(new Error(`free text ${RPC_KEY}`))).toBe("[UNEXPECTED_ERROR]");
  });

  it("E-03: a captured notification is validated, sealed and verified as a confirmed selection", async () => {
    const h = harness();
    const stages: WatchRunStageBoundary[] = [];
    const r = await h.run(["--out-dir", RUN, "--live"], { onStage: (s) => stages.push(s) });
    expect(r).toMatchObject({
      mode: "LIVE",
      exitCode: WATCH_EXIT_CODES.OK,
      outDir: RUN,
      watchStatus: "NOTIFICATION_CAPTURED",
      validationOutcome: "TARGET_SELECTED",
      terminalCause: { code: "COMPLETED", stage: "VALIDATION", detail: null },
      cancellationAfterValidation: false,
      seal: { ok: true, status: "SEALED" },
      verification: {
        integrity: { ok: true, problems: [] },
        completeness: { sufficientForSelection: true, reasons: [] },
        rederivation: "REPRODUCED",
        selectionConfirmed: true,
        confirmedTarget: { poolId: POOL, mintAddress: MINT },
      },
      cleanup: { transportsOpened: 1, transportsForceClosed: 0, transportsStillOpen: 0 },
    });
    expect(stages).toEqual(["BEFORE_WATCH", "AFTER_WATCH", "AFTER_VALIDATION", "BEFORE_SEAL"]);
    expect(h.loads()).toBe(1);

    // One connection, one subscription on the pinned fee destination; no signature page.
    expect(h.transports).toHaveLength(1);
    expect(h.transports[0]!.sent).toHaveLength(1);
    expect(JSON.parse(h.transports[0]!.sent[0]!)).toMatchObject({
      method: "logsSubscribe",
      params: [
        { mentions: [RAYDIUM_AMM_V4_CREATE_POOL_FEE_DESTINATION] },
        { commitment: "confirmed" },
      ],
    });
    expect(rpcMethods(h)).toEqual(["getTransaction"]);
    expect(h.calls.map((c) => c.url)).toEqual([
      RPC_URL,
      `https://api.dexscreener.com/latest/dex/tokens/${MINT}`,
    ]);

    // The sealed run is exactly what the reviewed verifier confirms, and holds no credential.
    const v = verifyWatchEvidence(h.abs(RUN));
    expect(v.selectionConfirmed).toBe(true);
    expect(readJson(h, WATCH_EVIDENCE_FILES.plan)).toMatchObject({
      kind: "PAPER_FRESH_AMM_V4_WATCH_RUN_PLAN",
      mode: "LIVE",
    });
    const validation = readJson(h, WATCH_EVIDENCE_FILES.validation);
    expect(validation.result.validationDeadlineAtMs).toBe(NOTIFY_AT + 30_000);
    expectNoSecrets(h);
    expectCleanedUp(h, r);
    expect(h.lines.join("\n")).toContain("no Stage B launch");
    expect(h.lines.some((l) => l.includes("Selection: CONFIRMED"))).toBe(true);
  });

  it("E-04: no qualifying notification ends at the 900 s ceiling, seals without validation and is not confirmed", async () => {
    const h = harness({ script: [{ atMs: 600, data: ACK }] });
    const r = await h.run(["--out-dir", RUN, "--live"]);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "NO_QUALIFYING_NOTIFICATION_OBSERVED",
      validationOutcome: null,
      terminalCause: { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH" },
      seal: { ok: true },
      verification: {
        integrity: { ok: true },
        completeness: { sufficientForSelection: false },
        selectionConfirmed: false,
        confirmedTarget: null,
      },
    });
    const watch = readJson(h, WATCH_EVIDENCE_FILES.watchObservations);
    expect(JSON.stringify(watch)).toContain(`"endedAtMs":${START_MS + 900_000}`);
    expect(h.calls).toEqual([]);
    expect(h.transports).toHaveLength(1);
    expectNoSecrets(h);
    expectCleanedUp(h, r);
  });

  it("E-05: cancellation is sealed with its true cause at every stage and boundary", async () => {
    const cases: [
      string,
      (h: Harness) => Partial<FreshAmmV4WatchDeps>,
      Record<string, unknown>,
      number,
    ][] = [
      [
        "before the watch starts",
        (h) => ({ onStage: (s) => s === "BEFORE_WATCH" && h.controller.abort() }),
        {
          watchStatus: "OPERATOR_CANCELLED",
          terminalCause: { code: "OPERATOR_CANCELLED", stage: "WATCH" },
        },
        0,
      ],
      [
        "during the watch",
        (h) => {
          h.sched.at(START_MS + 5_000, () => h.controller.abort());
          return {};
        },
        {
          watchStatus: "OPERATOR_CANCELLED",
          terminalCause: { code: "OPERATOR_CANCELLED", stage: "WATCH" },
        },
        0,
      ],
      [
        "after capture, before validation",
        (h) => ({ onStage: (s) => s === "AFTER_WATCH" && h.controller.abort() }),
        {
          watchStatus: "NOTIFICATION_CAPTURED",
          validationOutcome: null,
          terminalCause: { code: "OPERATOR_CANCELLED", stage: "RUN" },
        },
        0,
      ],
      [
        "during validation (transaction request in flight)",
        (h) => {
          h.sched.at(NOTIFY_AT + 500, () => h.controller.abort());
          return {};
        },
        {
          validationOutcome: "OPERATOR_CANCELLED",
          terminalCause: { code: "OPERATOR_CANCELLED", stage: "VALIDATION" },
        },
        1,
      ],
    ];
    for (const [label, setup, expected, requests] of cases) {
      const h = harness({ fetch: { rpcDelayMs: 1_000 } });
      const r = await h.run(["--out-dir", RUN, "--live"], setup(h));
      expect(r, label).toMatchObject({
        exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
        seal: { ok: true },
        verification: { integrity: { ok: true }, selectionConfirmed: false },
        ...expected,
      });
      expect(h.calls, label).toHaveLength(requests);
      if (label === "before the watch starts") expect(h.transports, label).toEqual([]);
      expectNoSecrets(h);
      expectCleanedUp(h, r);
    }

    // After validation finished, from either hook (the review reproduction): the completed
    // validation and both exchanges are sealed unchanged, but the run is sealed as cancelled at
    // RUN, is not selected, is not confirmed and is refused by the watched handoff.
    for (const boundary of ["AFTER_VALIDATION", "BEFORE_SEAL"] as const) {
      const h = harness();
      const r = await h.run(["--out-dir", RUN, "--live"], {
        onStage: (s) => s === boundary && h.controller.abort(),
      });
      expect(r, boundary).toMatchObject({
        exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
        validationOutcome: "TARGET_SELECTED",
        terminalCause: {
          code: "OPERATOR_CANCELLED",
          stage: "RUN",
          detail: "Operator cancellation after validation finished, before sealing",
        },
        cancellationAfterValidation: true,
        seal: { ok: true, status: "SEALED" },
        verification: {
          integrity: { ok: true, problems: [] },
          completeness: {
            sufficientForSelection: false,
            reasons: ["TERMINAL_CAUSE:OPERATOR_CANCELLED"],
          },
          rederivation: "REPRODUCED",
          selectionConfirmed: false,
          confirmedTarget: null,
        },
      });
      expect(h.calls, boundary).toHaveLength(2);
      expect(readJson(h, WATCH_EVIDENCE_FILES.selection), boundary).toMatchObject({
        selected: false,
        recordedOutcome: "TARGET_SELECTED",
        runOutcome: "OPERATOR_CANCELLED",
        terminalCause: { code: "OPERATOR_CANCELLED", stage: "RUN" },
      });
      // Usable completed evidence is retained...
      const v = verifyWatchEvidence(h.abs(RUN));
      expect(readJson(h, WATCH_EVIDENCE_FILES.validation).result).toMatchObject({
        outcome: "TARGET_SELECTED",
        target: { poolId: POOL, mintAddress: MINT },
      });
      expect(existsSync(path.join(h.abs(RUN), "exchanges", "0001.json"))).toBe(true);
      expect(existsSync(path.join(h.abs(RUN), "exchanges", "0002.json"))).toBe(true);
      expect(v).toMatchObject({ verified: true, selectionConfirmed: false, confirmedTarget: null });
      // ...without authorizing continuation.
      const handoff = evaluateWatchedPilotHandoff({
        projectRoot: h.projectRoot,
        watchEvidenceDir: RUN,
        pilotOutDir: "data/research/single-candidate/pilot-after-cancel",
        pinnedCommit: "a".repeat(40),
        clock: () => (Math.floor((START_MS - 300_000) / 1000) + 300) * 1000,
        git: allowedGit,
      });
      expect(handoff.decision, boundary).toBe("REFUSED");
      expect(handoff.poolId, boundary).toBeUndefined();
      expect(handoff.mintAddress, boundary).toBeUndefined();
      expect(handoff.refusals, boundary).toEqual([
        "WATCH_EVIDENCE_INCOMPLETE:TERMINAL_CAUSE:OPERATOR_CANCELLED",
        "WATCH_SELECTION_NOT_CONFIRMED",
      ]);
      expect(
        h.lines.some((l) => l.includes("sealed as OPERATOR_CANCELLED and is not actionable")),
        boundary,
      ).toBe(true);
      expectNoSecrets(h);
      expectCleanedUp(h, r);
      // Verifying the cancelled run reports exit 3; after tampering, the integrity exit 4.
      expect((await h.run(["--verify", RUN])).exitCode, boundary).toBe(
        WATCH_EXIT_CODES.NOT_CONFIRMED,
      );
      const selection = path.join(h.abs(RUN), WATCH_EVIDENCE_FILES.selection);
      writeFileSync(selection, readFileSync(selection, "utf8").replace(POOL, MINT));
      expect((await h.run(["--verify", RUN])).exitCode, boundary).toBe(
        WATCH_EXIT_CODES.INTEGRITY_FAILED,
      );
    }

    // An earlier cause is kept when cancellation is also observed before sealing.
    const earlier: [string, Parameters<typeof harness>[0], Record<string, unknown>][] = [
      [
        "no capture",
        { script: [{ atMs: 600, data: ACK }] },
        { terminalCause: { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH" } },
      ],
      [
        "failed cleanup",
        { transport: { throwOnClose: true, stayOpen: true } },
        { terminalCause: { code: "RUN_FAILED", stage: "WATCH" } },
      ],
    ];
    for (const [label, options, expected] of earlier) {
      const h = harness(options);
      const r = await h.run(["--out-dir", RUN, "--live"], {
        onStage: (s) => s === "BEFORE_SEAL" && h.controller.abort(),
      });
      expect(r, label).toMatchObject({
        exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
        cancellationAfterValidation: false,
        seal: { ok: true },
        ...expected,
      });
    }
    // A cancelled validation keeps its VALIDATION-stage cause.
    const inValidation = harness({ fetch: { rpcDelayMs: 1_000 } });
    inValidation.sched.at(NOTIFY_AT + 500, () => inValidation.controller.abort());
    const cancelled = await inValidation.run(["--out-dir", RUN, "--live"]);
    expect(cancelled).toMatchObject({
      terminalCause: { code: "OPERATOR_CANCELLED", stage: "VALIDATION" },
      cancellationAfterValidation: false,
    });

    // A write failure keeps its exit code for a cancelled run; sealing itself is not interrupted
    // (the failure is the writer's, reported once, with the cancelled cause).
    const failing = harness();
    let writes = 0;
    const w = await failing.run(["--out-dir", RUN, "--live"], {
      onStage: (s) => s === "BEFORE_SEAL" && failing.controller.abort(),
      writeEvidenceFile: (file, content, options) => {
        writes++;
        if (file.replace(/\\/g, "/").endsWith("exchanges/0002.json")) {
          throw new Error("SYNTHETIC disk full");
        }
        writeFileSync(file, content, options);
      },
    });
    expect(writes).toBeGreaterThan(1);
    expect(failing.calls).toHaveLength(2);
    expect(w).toMatchObject({
      exitCode: WATCH_EXIT_CODES.SEAL_FAILED,
      terminalCause: { code: "OPERATOR_CANCELLED", stage: "RUN" },
      seal: { ok: false, status: "ARTIFACT_WRITE_FAILED" },
    });
  });

  it("E-06: request failures are recorded once, sealed as validation rejections and never retried", async () => {
    const rpc = harness({ fetch: { rpcStatus: 503 } });
    const a = await rpc.run(["--out-dir", RUN, "--live"]);
    expect(a).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      validationOutcome: "TRANSACTION_REQUEST_FAILED",
      terminalCause: { code: "COMPLETED", stage: "VALIDATION" },
      verification: {
        integrity: { ok: true },
        rederivation: "REPRODUCED",
        selectionConfirmed: false,
      },
    });
    expect(rpc.calls).toHaveLength(1);
    expectCleanedUp(rpc, a);

    const market = harness({ fetch: { marketThrows: true } });
    const b = await market.run(["--out-dir", RUN, "--live"]);
    expect(b).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      validationOutcome: "MARKET_REQUEST_FAILED",
      verification: { integrity: { ok: true }, selectionConfirmed: false },
    });
    expect(market.calls).toHaveLength(2);
    expect(readJson(market, "exchanges/0002.json").error).not.toBeNull();
    expectNoSecrets(market);
    expectCleanedUp(market, b);

    // A request slower than the 10 s timeout is cut off, not retried.
    const slow = harness({ fetch: { rpcDelayMs: 12_000 } });
    const c = await slow.run(["--out-dir", RUN, "--live"]);
    expect(c.validationOutcome).toBe("TRANSACTION_REQUEST_FAILED");
    expect(slow.calls).toHaveLength(1);
    expect(readJson(slow, "exchanges/0001.json").error).toBe("REQUEST_TIMED_OUT");
    expectCleanedUp(slow, c);
  });

  it("E-07: the validation deadline (notification + 30 s, never beyond watch start + 930 s) bounds the stages", async () => {
    // A slow boundary after capture consumes the window: nothing is sent.
    const late = harness();
    const a = await late.run(["--out-dir", RUN, "--live"], {
      onStage: (s) => {
        if (s === "AFTER_WATCH") late.sched.now = NOTIFY_AT + 31_000;
      },
    });
    expect(a).toMatchObject({
      validationOutcome: "VALIDATION_DEADLINE_EXPIRED",
      terminalCause: { code: "COMPLETED", stage: "VALIDATION" },
      verification: { integrity: { ok: true }, selectionConfirmed: false },
    });
    expect(late.calls).toEqual([]);
    expectCleanedUp(late, a);

    // The deadline cuts off an in-flight request.
    const inflight = harness({ fetch: { rpcDelayMs: 9_000 } });
    const b = await inflight.run(["--out-dir", RUN, "--live"], {
      onStage: (s) => {
        if (s === "AFTER_WATCH") inflight.sched.now = NOTIFY_AT + 25_000;
      },
    });
    expect(b.validationOutcome).toBe("VALIDATION_DEADLINE_EXPIRED");
    expect(inflight.calls).toHaveLength(1);
    const validation = readJson(inflight, WATCH_EVIDENCE_FILES.validation);
    expect(validation.result.validationDeadlineAtMs).toBe(NOTIFY_AT + 30_000);
    expect(validation.result.completedAtMs).toBeLessThanOrEqual(NOTIFY_AT + 30_000);
    expectCleanedUp(inflight, b);

    // A notification just before the ceiling: the deadline is the earlier of the two bounds.
    const edge = harness({
      script: [
        { atMs: 600, data: ACK },
        { atMs: 899_000, data: NOTIFICATION },
      ],
    });
    const c = await edge.run(["--out-dir", RUN, "--live"]);
    const deadline = readJson(edge, WATCH_EVIDENCE_FILES.validation).result.validationDeadlineAtMs;
    expect(deadline).toBe(Math.min(START_MS + 899_000 + 30_000, START_MS + 930_000));
    expect(deadline).toBeLessThanOrEqual(START_MS + OVERALL_SESSION_DEADLINE_MS);
    expect(c.seal?.ok).toBe(true);
    expectCleanedUp(edge, c);
  });

  it("E-08: a capture whose cleanup failed is sealed as a run failure without validation", async () => {
    const h = harness({ transport: { throwOnClose: true, stayOpen: true } });
    const r = await h.run(["--out-dir", RUN, "--live"]);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "NOTIFICATION_CAPTURED",
      validationOutcome: null,
      terminalCause: { code: "RUN_FAILED", stage: "WATCH" },
      seal: { ok: true },
      verification: { integrity: { ok: true }, selectionConfirmed: false },
    });
    expect(r.terminalCause?.detail).toMatch(/^COLLECTOR_CLEANUP_NOT_SETTLED/);
    expect(h.calls).toEqual([]);
    // The entry point tried to close what the collector could not, and reports the result.
    expect(r.cleanup).toEqual({
      transportsOpened: 1,
      transportsForceClosed: 1,
      transportsStillOpen: 1,
    });
    expect(h.sched.count("provider")).toBe(0);
    expectNoSecrets(h);
  });

  it("E-09: an artifact-write failure is explicit and never triggers reacquisition", async () => {
    const h = harness();
    let writes = 0;
    const r = await h.run(["--out-dir", RUN, "--live"], {
      writeEvidenceFile: (file, content, options) => {
        writes++;
        if (file.replace(/\\/g, "/").endsWith("exchanges/0002.json")) {
          throw new Error("SYNTHETIC disk full");
        }
        writeFileSync(file, content, options);
      },
    });
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.SEAL_FAILED,
      validationOutcome: "TARGET_SELECTED",
      terminalCause: { code: "COMPLETED", stage: "VALIDATION" },
      seal: { ok: false, status: "ARTIFACT_WRITE_FAILED", manifestSha256: null },
    });
    expect(r.verification).toBeUndefined();
    expect(writes).toBeGreaterThan(0);
    expect(h.transports).toHaveLength(1);
    expect(h.calls).toHaveLength(2);
    expect(existsSync(path.join(h.abs(RUN), WATCH_EVIDENCE_FILES.manifest))).toBe(false);
    expectNoSecrets(h);
    expectCleanedUp(h, r);

    // The output directory appearing during the run is refused by the sealer, also not retried.
    const raced = harness();
    const s = await raced.run(["--out-dir", RUN, "--live"], {
      onStage: (stage) => stage === "BEFORE_SEAL" && mkdirSync(raced.abs(RUN), { recursive: true }),
    });
    expect(s).toMatchObject({ exitCode: WATCH_EXIT_CODES.SEAL_FAILED, seal: { ok: false } });
    expect(raced.calls).toHaveLength(2);
    expect(readdirSync(raced.abs(RUN))).toEqual([]);
  });

  it("E-10: --verify reports integrity, completeness and selection separately, offline", async () => {
    const h = harness();
    await h.run(["--out-dir", RUN, "--live"]);
    const loadsAfterLive = h.loads();
    h.lines.length = 0;
    const ok = await h.run(["--verify", RUN]);
    expect(ok).toMatchObject({
      mode: "VERIFY",
      exitCode: WATCH_EXIT_CODES.OK,
      verification: { integrity: { ok: true }, selectionConfirmed: true },
    });
    expect(h.lines).toEqual([
      "[VERIFY] Integrity: OK",
      "[VERIFY] Completeness: SUFFICIENT",
      "[VERIFY] Re-derivation: REPRODUCED",
      `[VERIFY] Selection: CONFIRMED (PROVISIONAL target: pool ${POOL} mint ${MINT})`,
    ]);
    const selection = path.join(h.abs(RUN), WATCH_EVIDENCE_FILES.selection);
    writeFileSync(selection, readFileSync(selection, "utf8").replace(POOL, MINT));
    const bad = await h.run(["--verify", RUN]);
    expect(bad).toMatchObject({
      exitCode: WATCH_EXIT_CODES.INTEGRITY_FAILED,
      verification: { integrity: { ok: false }, selectionConfirmed: false, confirmedTarget: null },
    });
    await expect(h.run(["--verify", "data/research/single-candidate/x"])).rejects.toThrow(
      /^\[CLI_INVALID_ARG\]/,
    );
    expect(h.loads()).toBe(loadsAfterLive);
    expect(h.transports).toHaveLength(1);
  });
  it("E-11: an explicit WebSocket endpoint is used as configured; Alchemy needs it; HTTP stays on the RPC endpoint", async () => {
    // Distinct hosts and credentials: HTTP on the RPC host, the watch on the streaming host.
    const STREAM_KEY = "SYNTHETIC-stream-key-246813579";
    const STREAM_URL = `wss://stream.synthetic.invalid/v2/${STREAM_KEY}`;
    const h = harness({
      env: { SOLANA_RPC_URL: RPC_URL, SOLANA_WS_URL: STREAM_URL },
      expectWsUrl: STREAM_URL,
    });
    const r = await h.run(["--out-dir", RUN, "--live"]);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.OK,
      validationOutcome: "TARGET_SELECTED",
      verification: { integrity: { ok: true }, selectionConfirmed: true },
    });
    expect(h.transports).toHaveLength(1);
    // The two requests go to the RPC endpoint and the market endpoint only, exactly as before.
    expect(h.calls.map((c) => c.url)).toEqual([
      RPC_URL,
      `https://api.dexscreener.com/latest/dex/tokens/${MINT}`,
    ]);
    expect(rpcMethods(h)).toEqual(["getTransaction"]);
    // Neither credential, nor either URL, is printed or stored.
    const secrets = [...SECRETS, STREAM_URL, STREAM_KEY];
    for (const line of h.lines) for (const s of secrets) expect(line.includes(s), line).toBe(false);
    for (const f of listFiles(h.abs(RUN))) {
      const text = readFileSync(path.join(h.abs(RUN), ...f.split("/")), "utf8");
      for (const s of secrets) expect(text.includes(s), `${s} in ${f}`).toBe(false);
    }
    expect(readJson(h, WATCH_EVIDENCE_FILES.plan).endpoints.webSocket).toMatch(
      /^SOLANA_WS_URL \(configuration; never printed\), required for Alchemy RPC hosts/,
    );
    expectCleanedUp(h, r);

    // A transport failure whose message carries the explicit endpoint: the sealer redacts the
    // WebSocket credential it was given, in the sealed cause and the observations.
    const failing = harness({
      env: { SOLANA_RPC_URL: RPC_URL, SOLANA_WS_URL: STREAM_URL },
      expectWsUrl: STREAM_URL,
    });
    const f = await failing.run(["--out-dir", RUN, "--live"], {
      createWebSocketTransport: (url: string) => {
        throw new Error(`SYNTHETIC connect failure to ${url}`);
      },
    });
    expect(f).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "TRANSPORT_ERROR",
      terminalCause: { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH" },
      seal: { ok: true },
    });
    expect(f.terminalCause?.detail).toContain("SYNTHETIC connect failure");
    expect(failing.calls).toEqual([]);
    for (const line of failing.lines)
      for (const s of secrets) expect(line.includes(s), line).toBe(false);
    for (const file of listFiles(failing.abs(RUN))) {
      const text = readFileSync(path.join(failing.abs(RUN), ...file.split("/")), "utf8");
      for (const s of secrets) expect(text.includes(s), `${s} in ${file}`).toBe(false);
    }
    expect(JSON.stringify(readJson(failing, WATCH_EVIDENCE_FILES.watchObservations))).toContain(
      "SYNTHETIC connect failure to [REDACTED]",
    );

    // Refused before any transport, request or write.
    const ALCHEMY_RPC = "https://solana-mainnet.g.alchemy.com/v2/SYNTHETIC-alchemy-key-1357";
    for (const [env, message] of [
      [{ SOLANA_RPC_URL: ALCHEMY_RPC }, SOLANA_ENDPOINT_ERRORS.wsRequired],
      [{ SOLANA_RPC_URL: ALCHEMY_RPC, SOLANA_WS_URL: "" }, SOLANA_ENDPOINT_ERRORS.wsRequired],
      [
        { SOLANA_RPC_URL: ALCHEMY_RPC, SOLANA_WS_URL: "ws://stream.synthetic.invalid/x" },
        SOLANA_ENDPOINT_ERRORS.wsDowngrade,
      ],
      [
        { SOLANA_RPC_URL: RPC_URL, SOLANA_WS_URL: "https://stream.synthetic.invalid/x" },
        SOLANA_ENDPOINT_ERRORS.wsInvalid,
      ],
      [{ SOLANA_RPC_URL: RPC_URL, SOLANA_WS_URL: "wss://" }, SOLANA_ENDPOINT_ERRORS.wsInvalid],
      [
        { SOLANA_RPC_URL: RPC_URL, SOLANA_WS_URL: " wss://stream.synthetic.invalid/x" },
        SOLANA_ENDPOINT_ERRORS.wsInvalid,
      ],
      [{ SOLANA_WS_URL: STREAM_URL }, SOLANA_ENDPOINT_ERRORS.rpc],
    ] as const) {
      const c = harness({ env });
      const err = await c.run(["--out-dir", RUN, "--live"]).catch((e: unknown) => e);
      expect((err as Error).message, JSON.stringify(Object.keys(env))).toBe(message);
      expect(printableError(err)).toBe(message);
      expect(c.loads()).toBe(1);
      expect(c.transports).toEqual([]);
      expect(c.calls).toEqual([]);
      expect(readdirSync(c.projectRoot)).toEqual([]);
    }
    // The Alchemy RPC host with its explicit streaming endpoint is accepted (no request here).
    expect(
      resolveSolanaEndpoints({ SOLANA_RPC_URL: ALCHEMY_RPC, SOLANA_WS_URL: STREAM_URL }),
    ).toEqual({ ok: true, rpcUrl: ALCHEMY_RPC, wsUrl: STREAM_URL, wsSource: "SOLANA_WS_URL" });
  });
});

// ---------------------------------------------------------------------------------------------
// The four-hour policy (--policy 4h): virtual-clock rehearsals through the real composition
// ---------------------------------------------------------------------------------------------

describe("fresh AMM v4 watch entry point: four-hour policy (offline rehearsals)", () => {
  const LATE_AT_MS = 14_399_000;
  const SHIFT = LATE_AT_MS - 10_000;
  const LIVE_4H = ["--out-dir", RUN, "--policy", "4h", "--live"];
  const lateNotification = [
    { atMs: 600, data: ACK },
    { atMs: LATE_AT_MS, data: NOTIFICATION },
  ];
  /** The handoff on the sealed run, evaluated at `ageSec` after the pair was created. */
  const handoffAt = (h: Harness, pairCreatedAtMs: number, ageSec: number) =>
    evaluateWatchedPilotHandoff({
      projectRoot: h.projectRoot,
      watchEvidenceDir: RUN,
      pilotOutDir: "data/research/single-candidate/pilot-4h",
      pinnedCommit: "a".repeat(40),
      clock: () => pairCreatedAtMs + ageSec * 1000,
      git: allowedGit,
    });

  it("E-12: --policy selects a reviewed plan; the 15-minute plan is byte-identical to the reviewed one", async () => {
    const h = harness();
    // The reviewed watch-03 dry-run plan digest, with and without the explicit default.
    const W03 = [...PRECHECK_ROOT_SEGMENTS, "fresh-amm-v4-watch-03"].join("/");
    const REVIEWED_W03_DRY_RUN = "05d4604ede05f4c86df373b93791303f99ebbc3259e2beae1e74de1d90764d87";
    expect((await h.run(["--out-dir", W03])).planDigestSha256).toBe(REVIEWED_W03_DRY_RUN);
    expect((await h.run(["--out-dir", W03, "--policy", "15m"])).planDigestSha256).toBe(
      REVIEWED_W03_DRY_RUN,
    );
    expect(h.lines.some((l) => l.includes("Watch policy:"))).toBe(false);

    // The four-hour plan: same rules, only the duration, keepalive, control-frame and backstop.
    const W04 = [...PRECHECK_ROOT_SEGMENTS, "fresh-amm-v4-watch-04"].join("/");
    const dry4h = await h.run(["--out-dir", W04, "--policy", "4h"]);
    expect(dry4h).toMatchObject({ mode: "DRY_RUN", exitCode: 0 });
    expect(dry4h.planDigestSha256).toBe(
      "a817eb86627a52e6bb465c0a52ea30af7a71587eddc7b87a60cfef5217b5bad5",
    );
    expect(h.lines).toContain("[DRY_RUN] Watch policy: AMM_V4_WATCH_4H_V1");
    const plan4h = JSON.parse(h.lines[h.lines.length - 1]!) as Loose;
    const plan15 = JSON.parse(JSON.stringify(WATCH_RUN_POLICY)) as Loose;
    expect(plan4h.policy.id).toBe("AMM_V4_WATCH_4H_V1");
    expect(plan4h.policy.webSocket.limits).toEqual({ ...FOUR_HOUR_CREATION_WATCH_LIMITS });
    expect(plan4h.policy.validation.overallSessionDeadlineMs).toBe(14_430_000);
    expect(plan4h.policy.validation.deadline).toBe(
      "min(notification receipt + 30 s, watch start + 14,430 s)",
    );
    // Everything else in the policy is the reviewed 15-minute policy.
    const strip = (p: Loose) => {
      const c = JSON.parse(JSON.stringify(p)) as Loose;
      delete c.id;
      delete c.webSocket.limits;
      delete c.validation.overallSessionDeadlineMs;
      delete c.validation.deadline;
      return c;
    };
    expect(strip(plan4h.policy)).toEqual(strip(plan15));
    expect(plan4h.policy.validation.limits).toEqual({ ...DEFAULT_WATCH_VALIDATION_LIMITS });
    expect(plan4h.policy.webSocket).toMatchObject({
      connections: 1,
      subscriptions: 1,
      reconnects: 0,
      retries: 0,
      maxQualifyingNotifications: 1,
    });

    for (const args of [
      ["--out-dir", RUN, "--policy", "2h"],
      ["--out-dir", RUN, "--policy", ""],
      ["--out-dir", RUN, "--policy", "4H"],
      ["--out-dir", RUN, "--policy", "4h", "--policy", "4h"],
      ["--verify", RUN, "--policy", "4h"],
      ["--help", "--policy", "4h"],
      ["--policy", "4h", "--live"],
    ]) {
      await expect(h.run(args), args.join(" ")).rejects.toThrow(/^\[CLI_INVALID_ARG\]/);
    }
    expect(h.loads()).toBe(0);
    expect(h.transports).toEqual([]);
    expect(h.calls).toEqual([]);
    expect(readdirSync(h.projectRoot)).toEqual([]);
  });

  it("E-13: rehearsal - a quiet four hours ends at 14,400 s, seals under the four-hour policy and is not handed off", async () => {
    const h = harness({ script: [{ atMs: 600, data: ACK }] });
    const r = await h.run(LIVE_4H);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "NO_QUALIFYING_NOTIFICATION_OBSERVED",
      validationOutcome: null,
      terminalCause: { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH" },
      seal: { ok: true },
      verification: { integrity: { ok: true }, selectionConfirmed: false },
    });
    expect(h.lines).toContain("[LIVE] Watch policy: AMM_V4_WATCH_4H_V1");
    const watch = readJson(h, WATCH_EVIDENCE_FILES.watchObservations);
    expect(watch.reviewedWatchPolicy).toEqual(FOUR_HOUR_REVIEWED_WATCH_POLICY);
    expect(watch.watchResult.observations).toMatchObject({
      durationMs: 14_400_000,
      clientPingsSentCount: 719,
      matchedPongsCount: 719,
      messagesReceivedCount: 1,
    });
    expect(readJson(h, WATCH_EVIDENCE_FILES.context).reviewedWatchPolicy).toEqual(
      FOUR_HOUR_REVIEWED_WATCH_POLICY,
    );
    expect(readJson(h, WATCH_EVIDENCE_FILES.plan).policy.id).toBe("AMM_V4_WATCH_4H_V1");
    expect(h.calls).toEqual([]);
    expect(h.transports).toHaveLength(1);
    expect(h.transports[0]!.sent).toHaveLength(1);
    // --verify needs no policy: the sealed run names its own.
    expect((await h.run(["--verify", RUN])).exitCode).toBe(WATCH_EXIT_CODES.NOT_CONFIRMED);
    const handoff = handoffAt(h, START_MS, 300);
    expect(handoff.decision).toBe("REFUSED");
    expect(handoff.refusals).toContain("WATCH_SELECTION_NOT_CONFIRMED");
    expectNoSecrets(h);
    expectCleanedUp(h, r);
  });

  it("E-14: rehearsal - a disconnect three hours in ends the watch once, with no reconnect and no request", async () => {
    const h = harness({ script: [{ atMs: 600, data: ACK }] });
    // Off the 20 s ping grid (no tie with a keepalive ping).
    h.sched.at(START_MS + 3 * 3_600_000 + 5_000, () => h.transports[0]!.drop());
    const r = await h.run(LIVE_4H);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "TRANSPORT_CLOSED",
      validationOutcome: null,
      terminalCause: { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH" },
      seal: { ok: true },
      verification: { integrity: { ok: true }, selectionConfirmed: false },
      cleanup: { transportsOpened: 1, transportsStillOpen: 0 },
    });
    const obs = readJson(h, WATCH_EVIDENCE_FILES.watchObservations).watchResult.observations;
    expect(obs.durationMs).toBe(3 * 3_600_000 + 5_000);
    expect(obs.clientPingsSentCount).toBe(540);
    expect(h.transports).toHaveLength(1);
    expect(h.transports[0]!.sent).toHaveLength(1);
    expect(h.calls).toEqual([]);
    expect(handoffAt(h, START_MS, 300).decision).toBe("REFUSED");
    expectNoSecrets(h);
    expectCleanedUp(h, r);
  });

  it("E-15: rehearsal - an eligible notification 1 s before the ceiling is validated, sealed, handed off and later expires", async () => {
    const h = harness({ script: lateNotification, fetch: { chainShiftMs: SHIFT } });
    const r = await h.run(LIVE_4H);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.OK,
      watchStatus: "NOTIFICATION_CAPTURED",
      validationOutcome: "TARGET_SELECTED",
      verification: {
        integrity: { ok: true, problems: [] },
        rederivation: "REPRODUCED",
        selectionConfirmed: true,
        confirmedTarget: { poolId: POOL, mintAddress: MINT },
      },
    });
    const validation = readJson(h, WATCH_EVIDENCE_FILES.validation);
    expect(validation.result.validationDeadlineAtMs).toBe(START_MS + LATE_AT_MS + 30_000);
    expect(validation.result.discovery.notificationReceivedAtMs).toBe(START_MS + LATE_AT_MS);
    expect(h.calls).toHaveLength(2);
    expect(rpcMethods(h)).toEqual(["getTransaction"]);
    expect(readJson(h, WATCH_EVIDENCE_FILES.context).reviewedWatchPolicy).toEqual(
      FOUR_HOUR_REVIEWED_WATCH_POLICY,
    );

    // The unchanged handoff (window 240-760 s on pairCreatedAt) on the four-hour evidence.
    const pairCreatedAtMs = START_MS + SHIFT - 300_000;
    const early = handoffAt(h, pairCreatedAtMs, 100);
    expect(early.decision).toBe("WAIT");
    expect(early.waitMs).toBe(140_000);
    const allowed = handoffAt(h, pairCreatedAtMs, 330);
    expect(allowed).toMatchObject({
      decision: "ALLOWED",
      poolId: POOL,
      mintAddress: MINT,
      evidenceSource: "WATCH_EVIDENCE",
    });
    // A handoff that is too late (the window closed while the operator waited) expires.
    const expired = handoffAt(h, pairCreatedAtMs, 761);
    expect(expired.decision).toBe("REFUSED");
    expect(expired.refusals).toContain("START_WINDOW_EXPIRED");
    expectNoSecrets(h);
    expectCleanedUp(h, r);
  });

  it("E-16: rehearsal - a pool DexScreener has not listed halts after the two reads and is never handed off", async () => {
    const h = harness({
      script: lateNotification,
      fetch: { chainShiftMs: SHIFT, marketBody: { schemaVersion: "1.0.0", pairs: null } },
    });
    const r = await h.run(LIVE_4H);
    expect(r.exitCode).toBe(WATCH_EXIT_CODES.NOT_CONFIRMED);
    expect(r.watchStatus).toBe("NOTIFICATION_CAPTURED");
    // A valid response that lists no pair for the mint is a market non-match (no fallback read).
    expect(r.validationOutcome).toBe("MARKET_NONMATCH");
    expect(r.verification).toMatchObject({ integrity: { ok: true }, selectionConfirmed: false });
    expect(h.calls).toHaveLength(2);
    const handoff = handoffAt(h, START_MS + SHIFT - 300_000, 330);
    expect(handoff.decision).toBe("REFUSED");
    expect(handoff.poolId).toBeUndefined();
    expectNoSecrets(h);
    expectCleanedUp(h, r);
  });

  it("E-17: the original policy is untouched: a default run seals the original record and stops at 900 s", async () => {
    const h = harness({ script: [{ atMs: 600, data: ACK }] });
    const r = await h.run(["--out-dir", RUN, "--live"]);
    expect(r.exitCode).toBe(WATCH_EXIT_CODES.NOT_CONFIRMED);
    expect(h.lines.some((l) => l.includes("Watch policy:"))).toBe(false);
    expect(readJson(h, WATCH_EVIDENCE_FILES.context).reviewedWatchPolicy).toEqual(
      REVIEWED_WATCH_POLICY,
    );
    expect(readJson(h, WATCH_EVIDENCE_FILES.plan).policy.webSocket.limits).toEqual({
      ...DEFAULT_CREATION_WATCH_LIMITS,
    });
    const obs = readJson(h, WATCH_EVIDENCE_FILES.watchObservations).watchResult.observations;
    expect(obs.durationMs).toBe(900_000);
    expect(obs.clientPingsSentCount).toBe(44);
    // A capture 1 s before the four-hour ceiling is impossible here: the default watch ended.
    const late = harness({ script: lateNotification, fetch: { chainShiftMs: SHIFT } });
    const lr = await late.run(["--out-dir", RUN, "--live"]);
    expect(lr.watchStatus).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(late.calls).toEqual([]);
  });

  // -------------------------------------------------------------------------------------------
  // The one-reconnect policy (`--policy 4h-r1`, AMM_V4_WATCH_4H_R1_V1)
  // -------------------------------------------------------------------------------------------

  const LIVE_R1 = ["--out-dir", RUN, "--policy", "4h-r1", "--live"];
  const ACK_2 = JSON.stringify({ jsonrpc: "2.0", id: 2, result: 42 });
  /** Drops connection 1 at `dropAtMs`; the replacement (opened at once) is acknowledged 300 ms later. */
  function dropAndReacknowledge(h: Harness, dropAtMs: number) {
    h.sched.at(START_MS + dropAtMs, () => h.transports[0]!.drop());
    h.sched.at(START_MS + dropAtMs + 1_300, () => h.transports[1]?.message(ACK_2));
  }

  it("E-18: --policy 4h-r1 selects the one-reconnect plan; the 15-minute and four-hour plans are unchanged", async () => {
    const h = harness();
    const W05 = [...PRECHECK_ROOT_SEGMENTS, "fresh-amm-v4-watch-05"].join("/");
    const dry = await h.run(["--out-dir", W05, "--policy", "4h-r1"]);
    expect(dry).toMatchObject({ mode: "DRY_RUN", exitCode: 0 });
    expect(h.lines).toContain("[DRY_RUN] Watch policy: AMM_V4_WATCH_4H_R1_V1");
    const planR1 = JSON.parse(h.lines[h.lines.length - 1]!) as Loose;
    expect(planR1.policy.id).toBe("AMM_V4_WATCH_4H_R1_V1");
    expect(planR1.policy.webSocket).toMatchObject({
      connections: 2,
      maxActiveConnections: 1,
      subscriptions: 2,
      maxActiveSubscriptions: 1,
      reconnects: 1,
      reconnectTrigger: "PEER_CLOSE_AFTER_ACK",
      reconnectDelayMs: 1_000,
      retries: 0,
      maxQualifyingNotifications: 1,
    });
    expect(planR1.policy.webSocket.limits).toEqual({ ...FOUR_HOUR_RECONNECT_WATCH_LIMITS });
    expect(planR1.sequence.join("\n")).toContain("at most one reconnect");
    expect(planR1.boundaries.join("\n")).toContain("no second reconnect");

    // Against the four-hour plan for the same directory: only the policy id, the connection
    // budget, the two reconnect limits and the two reconnect sentences differ.
    const dry4h = await h.run(["--out-dir", W05, "--policy", "4h"]);
    const plan4h = JSON.parse(h.lines[h.lines.length - 1]!) as Loose;
    expect(dry4h.planDigestSha256).not.toBe(dry.planDigestSha256);
    const strip = (p: Loose) => {
      const c = JSON.parse(JSON.stringify(p)) as Loose;
      delete c.policy.id;
      for (const k of [
        "connections",
        "maxActiveConnections",
        "subscriptions",
        "maxActiveSubscriptions",
        "reconnects",
        "reconnectTrigger",
        "reconnectDelayMs",
      ]) {
        delete c.policy.webSocket[k];
      }
      delete c.policy.webSocket.limits.maxReconnects;
      delete c.policy.webSocket.limits.reconnectDelayMs;
      c.sequence.splice(1, 1);
      c.boundaries.splice(0, 1);
      return c;
    };
    expect(strip(planR1)).toEqual(strip(plan4h));
    expect(planR1.policy.validation).toEqual(plan4h.policy.validation);

    // The reviewed digests of the two earlier plans still hold.
    const W03 = [...PRECHECK_ROOT_SEGMENTS, "fresh-amm-v4-watch-03"].join("/");
    const W04 = [...PRECHECK_ROOT_SEGMENTS, "fresh-amm-v4-watch-04"].join("/");
    expect((await h.run(["--out-dir", W03])).planDigestSha256).toBe(
      "05d4604ede05f4c86df373b93791303f99ebbc3259e2beae1e74de1d90764d87",
    );
    expect((await h.run(["--out-dir", W04, "--policy", "4h"])).planDigestSha256).toBe(
      "a817eb86627a52e6bb465c0a52ea30af7a71587eddc7b87a60cfef5217b5bad5",
    );
    for (const args of [
      ["--out-dir", RUN, "--policy", "4h-r2"],
      ["--out-dir", RUN, "--policy", "4H-R1"],
      ["--out-dir", RUN, "--policy", "4h-r1", "--policy", "4h-r1"],
      ["--verify", RUN, "--policy", "4h-r1"],
    ]) {
      await expect(h.run(args), args.join(" ")).rejects.toThrow(/^\[CLI_INVALID_ARG\]/);
    }
    expect(WATCH_USAGE).toContain("--policy 15m|4h|4h-r1");
    expect(h.loads()).toBe(0);
    expect(h.transports).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("E-19: rehearsal - a drop at 3 h reconnects once, the gap is reported, the quiet run seals under 4h-r1 and is not handed off", async () => {
    const h = harness({ script: [{ atMs: 600, data: ACK }] });
    // Off the 20 s ping grid (no tie with a keepalive ping).
    const dropAt = 3 * 3_600_000 + 5_000;
    dropAndReacknowledge(h, dropAt);
    const r = await h.run(LIVE_R1);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "NO_QUALIFYING_NOTIFICATION_OBSERVED",
      validationOutcome: null,
      terminalCause: { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH" },
      seal: { ok: true },
      verification: { integrity: { ok: true, problems: [] }, selectionConfirmed: false },
      cleanup: { transportsOpened: 2, transportsStillOpen: 0 },
    });
    expect(h.lines).toContain("[LIVE] Watch policy: AMM_V4_WATCH_4H_R1_V1");
    expect(h.lines).toContain(
      "[LIVE] Reconnect: 1 (disconnected 1300 ms; subscribed 14398100 ms of the 14400000 ms watch)",
    );
    expect(h.transports).toHaveLength(2);
    expect(h.transports[1]!.sent).toEqual([reviewedSubscriptionPayload(2)]);
    expect(h.calls).toEqual([]);
    const watch = readJson(h, WATCH_EVIDENCE_FILES.watchObservations);
    expect(watch.reviewedWatchPolicy).toEqual(FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY);
    expect(watch.watchResult.observations).toMatchObject({
      durationMs: 14_400_000,
      reconnectsUsed: 1,
      subscribedMs: 14_398_100,
      disconnectedIntervals: [
        { fromMs: START_MS + dropAt, toMs: START_MS + dropAt + 1_300, durationMs: 1_300 },
      ],
    });
    expect(readJson(h, WATCH_EVIDENCE_FILES.report).reconnect).toEqual({
      reconnectsUsed: 1,
      disconnectedMs: 1_300,
      subscribedMs: 14_398_100,
      watchMs: 14_400_000,
    });
    expect((await h.run(["--verify", RUN])).exitCode).toBe(WATCH_EXIT_CODES.NOT_CONFIRMED);
    const handoff = handoffAt(h, START_MS, 300);
    expect(handoff.decision).toBe("REFUSED");
    expect(handoff.refusals).toContain("WATCH_SELECTION_NOT_CONFIRMED");
    expectNoSecrets(h);
    expectCleanedUp(h, r);
  });

  it("E-20: rehearsal - a capture on the replacement is validated, sealed, confirmed and handed off", async () => {
    const at = 3 * 3_600_000 + 15_000;
    const shift = at - 10_000;
    const h = harness({ script: [{ atMs: 600, data: ACK }], fetch: { chainShiftMs: shift } });
    dropAndReacknowledge(h, 3 * 3_600_000 + 5_000);
    // The provider reuses subscription id 42 on the new connection.
    h.sched.at(START_MS + at, () => h.transports[1]?.message(NOTIFICATION));
    const r = await h.run(LIVE_R1);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.OK,
      watchStatus: "NOTIFICATION_CAPTURED",
      validationOutcome: "TARGET_SELECTED",
      verification: {
        integrity: { ok: true, problems: [] },
        rederivation: "REPRODUCED",
        selectionConfirmed: true,
        confirmedTarget: { poolId: POOL, mintAddress: MINT },
      },
      cleanup: { transportsOpened: 2, transportsStillOpen: 0 },
    });
    expect(h.lines).toContain(
      `[LIVE] Reconnect: 1 (disconnected 1300 ms; subscribed ${at - 600 - 1_300} ms of the ${at} ms watch)`,
    );
    expect(rpcMethods(h)).toEqual(["getTransaction"]);
    expect((await h.run(["--verify", RUN])).exitCode).toBe(WATCH_EXIT_CODES.OK);
    const allowed = handoffAt(h, START_MS + shift - 300_000, 330);
    expect(allowed).toMatchObject({
      decision: "ALLOWED",
      poolId: POOL,
      mintAddress: MINT,
      evidenceSource: "WATCH_EVIDENCE",
    });
    // An altered copy (the stated gap removed) is refused by the same handoff.
    const reportPath = path.join(h.abs(RUN), WATCH_EVIDENCE_FILES.report);
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as Loose;
    report.reconnect.disconnectedMs = 0;
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    expect(handoffAt(h, START_MS + shift - 300_000, 330).decision).toBe("REFUSED");
    expectNoSecrets(h);
    expectCleanedUp(h, r);
  });

  it("E-21: rehearsal - a second drop ends the watch at once with no third connection and no request", async () => {
    const h = harness({ script: [{ atMs: 600, data: ACK }] });
    dropAndReacknowledge(h, 600_005);
    h.sched.at(START_MS + 7_200_005, () => h.transports[1]!.drop());
    const r = await h.run(LIVE_R1);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "TRANSPORT_CLOSED",
      verification: { integrity: { ok: true, problems: [] }, selectionConfirmed: false },
      cleanup: { transportsOpened: 2, transportsStillOpen: 0 },
    });
    expect(h.transports).toHaveLength(2);
    expect(h.calls).toEqual([]);
    expect(h.lines).toContain(
      `[LIVE] Reconnect: 1 (disconnected 1300 ms; subscribed ${7_200_005 - 600 - 1_300} ms of the 7200005 ms watch)`,
    );
    // The four-hour policy prints no reconnect line (and never reconnects: E-14).
    const h4 = harness({ script: [{ atMs: 600, data: ACK }] });
    h4.sched.at(START_MS + 600_005, () => h4.transports[0]!.drop());
    await h4.run(["--out-dir", RUN, "--policy", "4h", "--live"]);
    expect(h4.lines.some((l) => l.includes("Reconnect"))).toBe(false);
    expect(h4.transports).toHaveLength(1);
    expectNoSecrets(h);
    expectCleanedUp(h, r);
  });
  // -------------------------------------------------------------------------------------------
  // The delayed-market policy (`--policy 4h-r1-m210`, AMM_V4_WATCH_4H_R1_M210_V1)
  // -------------------------------------------------------------------------------------------

  const LIVE_M210 = ["--out-dir", RUN, "--policy", "4h-r1-m210", "--live"];
  /** The sealed market exchange (dispatch and completion times). */
  const marketExchange = (h: Harness) => readJson(h, "exchanges/0002.json");

  it("E-22: --policy 4h-r1-m210 changes only the validation block and sentence; the 4h-r1 plan digests are unchanged", async () => {
    const h = harness();
    const W05 = [...PRECHECK_ROOT_SEGMENTS, "fresh-amm-v4-watch-05"].join("/");
    const W06 = [...PRECHECK_ROOT_SEGMENTS, "fresh-amm-v4-watch-06"].join("/");
    // Watch 05's reviewed dry-run digest (packet README section 6) still holds for 4h-r1.
    const dryR1 = await h.run(["--out-dir", W05, "--policy", "4h-r1"]);
    expect(dryR1.planDigestSha256).toBe(
      "28dc18c31064b2b5466cab92f5bd891fd2c8af7ec662930551e74514ad42c2b3",
    );
    const planR1 = JSON.parse(h.lines[h.lines.length - 1]!) as Loose;
    const dry = await h.run(["--out-dir", W06, "--policy", "4h-r1-m210"]);
    expect(dry).toMatchObject({ mode: "DRY_RUN", exitCode: 0 });
    expect(h.lines).toContain("[DRY_RUN] Watch policy: AMM_V4_WATCH_4H_R1_M210_V1");
    const plan = JSON.parse(h.lines[h.lines.length - 1]!) as Loose;
    expect(plan.policy.id).toBe("AMM_V4_WATCH_4H_R1_M210_V1");
    // The watch itself is exactly the one-reconnect watch.
    expect(plan.policy.webSocket).toEqual(planR1.policy.webSocket);
    expect(plan.policy.validation).toEqual({
      transactionRetrievals: 1,
      marketRequests: 1,
      signaturePages: 0,
      limits: { ...DELAYED_MARKET_WATCH_VALIDATION_LIMITS },
      marketDispatch: {
        transaction: "immediately after settled cleanup",
        market: "one request, only for a qualifying initialization",
        notBefore: "notification receipt + 210 s (inclusive)",
        dispatchDelayAfterReceiptMs: 210_000,
        cutoff: "effective validation deadline - 10 s request timeout (exclusive)",
      },
      deadline: "min(notification receipt + 225 s, watch start + 14,625 s)",
      overallSessionDeadlineMs: 14_625_000,
    });
    expect(plan.policy.validation.limits.maxHttpAttempts).toBe(2);
    expect(plan.startWindow).toEqual(planR1.startWindow);
    // Besides the out-dir, the policy id and the validation block, only the validation sentence differs.
    const strip = (p: Loose) => {
      const c = JSON.parse(JSON.stringify(p)) as Loose;
      delete c.outDir;
      delete c.policy.id;
      delete c.policy.validation;
      c.sequence.splice(2, 1);
      return c;
    };
    expect(strip(plan)).toEqual(strip(planR1));
    expect(plan.sequence[2]).toContain("dispatched no earlier than notification receipt + 210 s");
    expect(planR1.sequence[2]).toBe(
      "Validation only after a captured notification and settled cleanup: one getTransaction, then one market request only for a qualifying AMM v4 initialization",
    );
    for (const args of [
      ["--out-dir", RUN, "--policy", "4h-r1-m200"],
      ["--out-dir", RUN, "--policy", "4H-R1-M210"],
      ["--verify", RUN, "--policy", "4h-r1-m210"],
    ]) {
      await expect(h.run(args), args.join(" ")).rejects.toThrow(/^\[CLI_INVALID_ARG\]/);
    }
    expect(WATCH_USAGE).toContain("--policy 15m|4h|4h-r1|4h-r1-m210");
    expect(h.loads()).toBe(0);
    expect(h.transports).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("E-23: rehearsal - SYNTHETIC fresh listing: market at receipt + 210 s, sealed, confirmed, handed off (WAIT, then ALLOWED with 519 s left)", async () => {
    const at = 10_000;
    const r = START_MS + at;
    // SYNTHETIC: block time at the receipt second, pairCreatedAt = receipt (exact pool and mint).
    const h = harness({ fetch: { chainShiftMs: at + 300_000 } });
    const run = await h.run(LIVE_M210);
    expect(run).toMatchObject({
      exitCode: WATCH_EXIT_CODES.OK,
      watchStatus: "NOTIFICATION_CAPTURED",
      validationOutcome: "TARGET_SELECTED",
      verification: {
        integrity: { ok: true, problems: [] },
        rederivation: "REPRODUCED",
        selectionConfirmed: true,
        confirmedTarget: { poolId: POOL, mintAddress: MINT },
      },
    });
    expect(h.lines).toContain("[LIVE] Watch policy: AMM_V4_WATCH_4H_R1_M210_V1");
    expect(h.lines).toContain("[LIVE] Reconnect: 0");
    expect(rpcMethods(h)).toEqual(["getTransaction"]);
    expect(h.calls).toHaveLength(2);
    const validation = readJson(h, WATCH_EVIDENCE_FILES.validation);
    expect(validation.result.validationDeadlineAtMs).toBe(r + 225_000);
    expect(marketExchange(h)).toMatchObject({
      dispatchedAtMs: r + 210_000,
      completedAtMs: r + 210_100,
    });
    expect(readJson(h, WATCH_EVIDENCE_FILES.context).reviewedWatchPolicy).toEqual(
      FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
    );
    expect((await h.run(["--verify", RUN])).exitCode).toBe(WATCH_EXIT_CODES.OK);

    // The unchanged handoff (240-760 s on pairCreatedAt). First check ~2 s after the market
    // response (seal, verify, clock recheck): WAIT, well inside the one bounded wait.
    const first = handoffAt(h, r, 212);
    expect(first).toMatchObject({ decision: "WAIT", waitMs: 28_000 });
    // After the one wait (waitMs + 1 s): ALLOWED at age 241 s, leaving 519 s of the window.
    const allowed = handoffAt(h, r, 241);
    expect(allowed).toMatchObject({
      decision: "ALLOWED",
      poolId: POOL,
      mintAddress: MINT,
      evidenceSource: "WATCH_EVIDENCE",
    });
    expect(handoffAt(h, r, 760).decision).toBe("ALLOWED");
    const expired = handoffAt(h, r, 761);
    expect(expired.decision).toBe("REFUSED");
    expect(expired.refusals).toContain("START_WINDOW_EXPIRED");
    expectNoSecrets(h);
    expectCleanedUp(h, run);
  });

  it("E-24: rehearsal - Watch 05's pairs:null body at receipt + 210 s halts after the two reads and is never handed off", async () => {
    const at = 10_000;
    const h = harness({
      fetch: { chainShiftMs: at + 300_000, marketBody: { schemaVersion: "1.0.0", pairs: null } },
    });
    const run = await h.run(LIVE_M210);
    expect(run.exitCode).toBe(WATCH_EXIT_CODES.NOT_CONFIRMED);
    expect(run.validationOutcome).toBe("MARKET_NONMATCH");
    expect(readJson(h, WATCH_EVIDENCE_FILES.validation).result.reason).toBe("MALFORMED_RESPONSE");
    expect(marketExchange(h)).toMatchObject({
      dispatchedAtMs: START_MS + at + 210_000,
      response: {
        body: '{"schemaVersion":"1.0.0","pairs":null}',
        receivedBytesSha256: "3ed91fc5d32dde18de933f252927edabd035d03668a2fd13a17c6c17c2c58e0d",
      },
    });
    expect(run.verification).toMatchObject({
      integrity: { ok: true },
      rederivation: "REPRODUCED",
      selectionConfirmed: false,
    });
    expect(h.calls).toHaveLength(2);
    const handoff = handoffAt(h, START_MS + at, 241);
    expect(handoff.decision).toBe("REFUSED");
    expect(handoff.poolId).toBeUndefined();
    expectCleanedUp(h, run);
  });

  it("E-25: rehearsal - a capture 1 s before the four-hour ceiling keeps the full 225 s; the market goes at watch start + 14,609 s", async () => {
    const r = START_MS + LATE_AT_MS;
    const h = harness({ script: lateNotification, fetch: { chainShiftMs: LATE_AT_MS + 300_000 } });
    const run = await h.run(LIVE_M210);
    expect(run).toMatchObject({
      exitCode: WATCH_EXIT_CODES.OK,
      validationOutcome: "TARGET_SELECTED",
      verification: { integrity: { ok: true, problems: [] }, selectionConfirmed: true },
    });
    const validation = readJson(h, WATCH_EVIDENCE_FILES.validation);
    expect(validation.result.validationDeadlineAtMs).toBe(r + 225_000);
    expect(marketExchange(h).dispatchedAtMs).toBe(START_MS + 14_609_000);
    expect(handoffAt(h, r, 212).decision).toBe("WAIT");
    expect(handoffAt(h, r, 241).decision).toBe("ALLOWED");
    expectCleanedUp(h, run);
  });
  it("E-26: rehearsal - Ctrl+C during the 210 s wait seals OPERATOR_CANCELLED with one request and is never handed off", async () => {
    const at = 10_000;
    const r = START_MS + at;
    const h = harness({ fetch: { chainShiftMs: at + 300_000 } });
    h.sched.at(r + 100_000, () => h.controller.abort());
    const run = await h.run(LIVE_M210);
    expect(run).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "NOTIFICATION_CAPTURED",
      validationOutcome: "OPERATOR_CANCELLED",
      terminalCause: { code: "OPERATOR_CANCELLED", stage: "VALIDATION" },
      seal: { ok: true },
      verification: { integrity: { ok: true, problems: [] }, selectionConfirmed: false },
    });
    expect(rpcMethods(h)).toEqual(["getTransaction"]);
    expect(h.calls).toHaveLength(1);
    expect(readJson(h, WATCH_EVIDENCE_FILES.validation).result.reason).toBe(
      "OPERATOR_CANCELLED: during the scheduled market-check wait",
    );
    expect(handoffAt(h, r, 241).decision).toBe("REFUSED");
    expectNoSecrets(h);
    expectCleanedUp(h, run);
  });

  // -------------------------------------------------------------------------------------------
  // The eight-hour delayed-market policy (`--policy 8h-r1-m210`, AMM_V4_WATCH_8H_R1_M210_V1)
  // -------------------------------------------------------------------------------------------

  const LIVE_8H = ["--out-dir", RUN, "--policy", "8h-r1-m210", "--live"];
  const CEILING_8H = 28_800_000;
  const LATE_8H_MS = 28_799_000;
  const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

  it("E-27: --policy 8h-r1-m210 changes only the collector limits and the backstop; every reviewed plan digest, Watch 11's three included, is unchanged", async () => {
    const h = harness();
    const dirOf = (n: string) => [...PRECHECK_ROOT_SEGMENTS, `fresh-amm-v4-watch-${n}`].join("/");
    // The reviewed dry-run digests of the earlier policies (packets 03, 04, 05 and 11).
    expect((await h.run(["--out-dir", dirOf("03")])).planDigestSha256).toBe(
      "05d4604ede05f4c86df373b93791303f99ebbc3259e2beae1e74de1d90764d87",
    );
    expect((await h.run(["--out-dir", dirOf("04"), "--policy", "4h"])).planDigestSha256).toBe(
      "a817eb86627a52e6bb465c0a52ea30af7a71587eddc7b87a60cfef5217b5bad5",
    );
    expect((await h.run(["--out-dir", dirOf("05"), "--policy", "4h-r1"])).planDigestSha256).toBe(
      "28dc18c31064b2b5466cab92f5bd891fd2c8af7ec662930551e74514ad42c2b3",
    );
    const dryM210 = await h.run(["--out-dir", dirOf("11"), "--policy", "4h-r1-m210"]);
    expect(dryM210.planDigestSha256).toBe(
      "71cf3024ad64d6b54b07578accbd6f3e1d614294ac1d8d54ea95ea88a0634695",
    );
    const planM210 = JSON.parse(h.lines[h.lines.length - 1]!) as Loose;
    // Watch 11's printed live digest and its sealed plan.json (the live plan and a newline).
    const live11 = serializeJsonPreservingBigInts(
      buildWatchPlan(dirOf("11"), "LIVE", "4h-r1-m210"),
    );
    expect(sha256(live11)).toBe("c7d9d905574af91b41c1435ed39b9837aea2453c996d8b64499a35b8a6ae2b60");
    expect(sha256(live11 + "\n")).toBe(
      "ac5813c740c4bd7e18cd1e2565bab3966a65814b86bbd8bf030fce6b2b599e57",
    );

    const dry = await h.run(["--out-dir", dirOf("11"), "--policy", "8h-r1-m210"]);
    expect(dry).toMatchObject({ mode: "DRY_RUN", exitCode: 0 });
    expect(dry.planDigestSha256).not.toBe(dryM210.planDigestSha256);
    expect(h.lines).toContain("[DRY_RUN] Watch policy: AMM_V4_WATCH_8H_R1_M210_V1");
    const plan = JSON.parse(h.lines[h.lines.length - 1]!) as Loose;
    expect(plan.policy.id).toBe("AMM_V4_WATCH_8H_R1_M210_V1");
    expect(plan.policy.webSocket.limits).toEqual({ ...EIGHT_HOUR_RECONNECT_WATCH_LIMITS });
    expect(plan.policy.webSocket).toMatchObject({
      connections: 2,
      maxActiveConnections: 1,
      reconnects: 1,
      reconnectDelayMs: 1_000,
      retries: 0,
      maxQualifyingNotifications: 1,
    });
    expect(plan.policy.validation).toMatchObject({
      transactionRetrievals: 1,
      marketRequests: 1,
      signaturePages: 0,
      limits: { ...DELAYED_MARKET_WATCH_VALIDATION_LIMITS },
      marketDispatch: { dispatchDelayAfterReceiptMs: 210_000 },
      deadline: "min(notification receipt + 225 s, watch start + 29,025 s)",
      overallSessionDeadlineMs: 29_025_000,
    });
    // Besides the id, the collector limits and the backstop, it is the four-hour delayed-market
    // plan: the same reads, schedule, start window, sequence and boundaries.
    const strip = (p: Loose) => {
      const c = JSON.parse(JSON.stringify(p)) as Loose;
      delete c.policy.id;
      delete c.policy.webSocket.limits;
      delete c.policy.validation.deadline;
      delete c.policy.validation.overallSessionDeadlineMs;
      return c;
    };
    expect(strip(plan)).toEqual(strip(planM210));

    for (const args of [
      ["--out-dir", RUN, "--policy", "8h"],
      ["--out-dir", RUN, "--policy", "8h-r1"],
      ["--out-dir", RUN, "--policy", "8H-R1-M210"],
      ["--out-dir", RUN, "--policy", "8h-r1-m210", "--policy", "8h-r1-m210"],
      ["--verify", RUN, "--policy", "8h-r1-m210"],
      ["--help", "--policy", "8h-r1-m210"],
    ]) {
      await expect(h.run(args), args.join(" ")).rejects.toThrow(/^\[CLI_INVALID_ARG\]/);
    }
    await expect(h.run(["--out-dir", RUN, "--policy", "12h"])).rejects.toThrow(
      "--policy must be 15m, 4h, 4h-r1, 4h-r1-m210 or 8h-r1-m210",
    );
    expect(WATCH_USAGE).toContain("--policy 15m|4h|4h-r1|4h-r1-m210|8h-r1-m210");
    expect(WATCH_USAGE).toContain("8h-r1-m210 = 4h-r1-m210 with a 28,800 s watch, 1,440 pings");
    expect(h.loads()).toBe(0);
    expect(h.transports).toEqual([]);
    expect(h.calls).toEqual([]);
    expect(readdirSync(h.projectRoot)).toEqual([]);
  });

  it("E-28: rehearsal - a quiet eight hours ends at 28,800 s on one connection, seals under 8h-r1-m210, verifies (exit 3) and is not handed off", async () => {
    const h = harness({ script: [{ atMs: 600, data: ACK }] });
    const r = await h.run(LIVE_8H);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "NO_QUALIFYING_NOTIFICATION_OBSERVED",
      validationOutcome: null,
      terminalCause: { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH" },
      seal: { ok: true },
      verification: { integrity: { ok: true, problems: [] }, selectionConfirmed: false },
      cleanup: { transportsOpened: 1, transportsStillOpen: 0 },
    });
    expect(h.lines).toContain("[LIVE] Watch policy: AMM_V4_WATCH_8H_R1_M210_V1");
    expect(h.lines).toContain("[LIVE] Reconnect: 0");
    const watch = readJson(h, WATCH_EVIDENCE_FILES.watchObservations);
    expect(watch.reviewedWatchPolicy).toEqual(
      EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
    );
    expect(watch.watchResult.observations).toMatchObject({
      durationMs: CEILING_8H,
      clientPingsSentCount: 1_439,
      matchedPongsCount: 1_439,
      messagesReceivedCount: 1,
      reconnectsUsed: 0,
      subscribedMs: CEILING_8H - 600,
    });
    expect(readJson(h, WATCH_EVIDENCE_FILES.context).reviewedWatchPolicy).toEqual(
      EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
    );
    expect(readJson(h, WATCH_EVIDENCE_FILES.plan).policy.id).toBe("AMM_V4_WATCH_8H_R1_M210_V1");
    expect(h.calls).toEqual([]);
    expect(h.transports).toHaveLength(1);
    expect((await h.run(["--verify", RUN])).exitCode).toBe(WATCH_EXIT_CODES.NOT_CONFIRMED);
    const handoff = handoffAt(h, START_MS, 300);
    expect(handoff.decision).toBe("REFUSED");
    expect(handoff.refusals).toContain("WATCH_SELECTION_NOT_CONFIRMED");
    expectNoSecrets(h);
    expectCleanedUp(h, r);
  });

  it("E-29: rehearsal - a capture 1 s before the eight-hour ceiling keeps the full 225 s; the market goes at watch start + 29,009 s; sealed, confirmed and handed off on the unchanged start window", async () => {
    const r = START_MS + LATE_8H_MS;
    const h = harness({
      script: [
        { atMs: 600, data: ACK },
        { atMs: LATE_8H_MS, data: NOTIFICATION },
      ],
      fetch: { chainShiftMs: LATE_8H_MS + 300_000 },
    });
    const run = await h.run(LIVE_8H);
    expect(run).toMatchObject({
      exitCode: WATCH_EXIT_CODES.OK,
      watchStatus: "NOTIFICATION_CAPTURED",
      validationOutcome: "TARGET_SELECTED",
      verification: {
        integrity: { ok: true, problems: [] },
        rederivation: "REPRODUCED",
        selectionConfirmed: true,
        confirmedTarget: { poolId: POOL, mintAddress: MINT },
      },
    });
    expect(rpcMethods(h)).toEqual(["getTransaction"]);
    expect(h.calls).toHaveLength(2);
    expect(readJson(h, WATCH_EVIDENCE_FILES.validation).result.validationDeadlineAtMs).toBe(
      r + 225_000,
    );
    expect(marketExchange(h).dispatchedAtMs).toBe(START_MS + 29_009_000);
    expect((await h.run(["--verify", RUN])).exitCode).toBe(WATCH_EXIT_CODES.OK);
    // The unchanged handoff (240-760 s on pairCreatedAt): WAIT, then ALLOWED after the one wait.
    expect(handoffAt(h, r, 212)).toMatchObject({ decision: "WAIT", waitMs: 28_000 });
    expect(handoffAt(h, r, 241)).toMatchObject({
      decision: "ALLOWED",
      poolId: POOL,
      mintAddress: MINT,
      evidenceSource: "WATCH_EVIDENCE",
    });
    expect(handoffAt(h, r, 761).decision).toBe("REFUSED");
    expectNoSecrets(h);
    expectCleanedUp(h, run);
  });

  it("E-30: rehearsal - near the original eight-hour deadline: a drop 3 s before reconnects once and still ends at 28,800 s; a drop 0.5 s before reopens nothing; neither is handed off", async () => {
    const dropAt = CEILING_8H - 3_000;
    const h = harness({ script: [{ atMs: 600, data: ACK }] });
    dropAndReacknowledge(h, dropAt);
    const r = await h.run(LIVE_8H);
    expect(r).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "NO_QUALIFYING_NOTIFICATION_OBSERVED",
      verification: { integrity: { ok: true, problems: [] }, selectionConfirmed: false },
      cleanup: { transportsOpened: 2, transportsStillOpen: 0 },
    });
    expect(h.lines).toContain(
      `[LIVE] Reconnect: 1 (disconnected 1300 ms; subscribed ${CEILING_8H - 600 - 1_300} ms of the ${CEILING_8H} ms watch)`,
    );
    expect(h.transports[1]!.sent).toEqual([reviewedSubscriptionPayload(2)]);
    const obs = readJson(h, WATCH_EVIDENCE_FILES.watchObservations).watchResult.observations;
    expect(obs.durationMs).toBe(CEILING_8H);
    expect(obs.connections[1]).toMatchObject({
      attemptedAtMs: START_MS + dropAt + 1_000,
      ackDeadlineAtMs: START_MS + CEILING_8H,
      endedAtMs: START_MS + CEILING_8H,
    });
    expect(h.calls).toEqual([]);
    expect(handoffAt(h, START_MS, 300).decision).toBe("REFUSED");
    expectNoSecrets(h);
    expectCleanedUp(h, r);

    const h2 = harness({ script: [{ atMs: 600, data: ACK }] });
    h2.sched.at(START_MS + CEILING_8H - 500, () => h2.transports[0]!.drop());
    const r2 = await h2.run(LIVE_8H);
    expect(r2).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "NO_QUALIFYING_NOTIFICATION_OBSERVED",
      verification: { integrity: { ok: true, problems: [] }, selectionConfirmed: false },
      cleanup: { transportsOpened: 1, transportsStillOpen: 0 },
    });
    expect(h2.transports).toHaveLength(1);
    expect(h2.calls).toEqual([]);
    expectCleanedUp(h2, r2);
  });

  it("E-31: rehearsal - Ctrl+C during the 210 s wait near eight hours seals OPERATOR_CANCELLED with one request and is never handed off", async () => {
    const r = START_MS + LATE_8H_MS;
    const h = harness({
      script: [
        { atMs: 600, data: ACK },
        { atMs: LATE_8H_MS, data: NOTIFICATION },
      ],
      fetch: { chainShiftMs: LATE_8H_MS + 300_000 },
    });
    h.sched.at(r + 100_000, () => h.controller.abort());
    const run = await h.run(LIVE_8H);
    expect(run).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      watchStatus: "NOTIFICATION_CAPTURED",
      validationOutcome: "OPERATOR_CANCELLED",
      terminalCause: { code: "OPERATOR_CANCELLED", stage: "VALIDATION" },
      seal: { ok: true },
      verification: { integrity: { ok: true, problems: [] }, selectionConfirmed: false },
    });
    expect(rpcMethods(h)).toEqual(["getTransaction"]);
    expect(h.calls).toHaveLength(1);
    expect(handoffAt(h, r, 241).decision).toBe("REFUSED");
    expectNoSecrets(h);
    expectCleanedUp(h, run);
  });
});

describe("fresh AMM v4 watch CLI ending (offline; fake process and timer)", () => {
  const RESULT_CODES: readonly number[] = [
    WATCH_EXIT_CODES.OK,
    WATCH_EXIT_CODES.INVALID,
    WATCH_EXIT_CODES.NOT_CONFIRMED,
    WATCH_EXIT_CODES.INTEGRITY_FAILED,
    WATCH_EXIT_CODES.SEAL_FAILED,
  ];
  function ending(code: number) {
    const exits: (number | undefined)[] = [];
    const reports: string[] = [];
    const timers: { fn: () => void; ms: number; unrefs: number }[] = [];
    const proc: WatchCliProcess = {
      exitCode: undefined,
      exit: (c?: number): never => {
        exits.push(c);
        return undefined as never;
      },
    };
    endWatchCliProcess(code, {
      proc,
      setTimer: (fn, ms) => {
        const t = { fn, ms, unrefs: 0 };
        timers.push(t);
        return { unref: () => (t.unrefs += 1) };
      },
      report: (line) => reports.push(line),
    });
    return { proc, exits, reports, timers };
  }

  it("X-01: each result code is set for Node's natural shutdown, with no immediate exit and one unreferenced 10 s timer", () => {
    expect(WATCH_CLI_SHUTDOWN_TIMEOUT_MS).toBe(10_000);
    expect(RESULT_CODES).toEqual([0, 1, 3, 4, 5]);
    for (const code of RESULT_CODES) {
      const e = ending(code);
      expect(e.proc.exitCode, `code ${code}`).toBe(code);
      expect(e.exits).toEqual([]);
      expect(e.reports).toEqual([]);
      expect(e.timers.map((t) => ({ ms: t.ms, unrefs: t.unrefs }))).toEqual([
        { ms: 10_000, unrefs: 1 },
      ]);
    }
  });

  it("X-02: the shutdown timeout reports itself and exits 6 whatever the intended code was, 0 included", () => {
    expect(WATCH_EXIT_CODES.SHUTDOWN_TIMEOUT).toBe(6);
    expect(new Set(RESULT_CODES).has(WATCH_EXIT_CODES.SHUTDOWN_TIMEOUT)).toBe(false);
    for (const code of RESULT_CODES) {
      const e = ending(code);
      e.timers[0]!.fn();
      expect(e.exits, `code ${code}`).toEqual([6]);
      expect(e.proc.exitCode).toBe(6);
      expect(e.reports).toEqual([
        `[FRESH_AMM_V4_WATCH_SHUTDOWN_TIMEOUT] the process did not end within 10000 ms after its result (intended exit ${code}); exiting with 6`,
      ]);
      expect(e.timers).toHaveLength(1);
    }
    expect(WATCH_USAGE).toContain("6 the process did not end within 10 s");
  });

  it("X-03: the entry point ends only through endWatchCliProcess, never through an immediate process.exit()", () => {
    const src = readFileSync(new URL("./fresh-amm-v4-watch.ts", import.meta.url), "utf8");
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(code.match(/\bprocess\.exit\(/g) ?? []).toEqual([]);
    expect(code.match(/\bendWatchCliProcess\([^)]*\);/g) ?? []).toEqual([
      "endWatchCliProcess(r.exitCode);",
      "endWatchCliProcess(WATCH_EXIT_CODES.INVALID);",
    ]);
  });

  it("X-04: an eight-hour rehearsal ends through the same natural shutdown: nothing it owns is left running, its code (3) is set without an immediate exit, and a stuck process still exits 6", async () => {
    const h = harness({ script: [{ atMs: 600, data: ACK }] });
    const r = await h.run(["--out-dir", RUN, "--policy", "8h-r1-m210", "--live"]);
    expect(r.exitCode).toBe(WATCH_EXIT_CODES.NOT_CONFIRMED);
    // Nothing the run owns can keep the process alive: no provider timer, no open transport.
    expect(h.sched.count("provider")).toBe(0);
    expect(h.transports.every((t) => t.readyState === 3)).toBe(true);
    expect(r.cleanup).toMatchObject({ transportsStillOpen: 0 });
    const e = ending(r.exitCode);
    expect(e.proc.exitCode).toBe(WATCH_EXIT_CODES.NOT_CONFIRMED);
    expect(e.exits).toEqual([]);
    expect(e.timers.map((t) => ({ ms: t.ms, unrefs: t.unrefs }))).toEqual([
      { ms: WATCH_CLI_SHUTDOWN_TIMEOUT_MS, unrefs: 1 },
    ]);
    e.timers[0]!.fn();
    expect(e.exits).toEqual([WATCH_EXIT_CODES.SHUTDOWN_TIMEOUT]);
    expect(e.proc.exitCode).toBe(WATCH_EXIT_CODES.SHUTDOWN_TIMEOUT);
  });
});
