/**
 * Watch evidence artifact layer (offline). Discovery evidence is GENUINE output of the reviewed
 * collector on a scripted in-memory transport; validation is the reviewed executor against a
 * scripted fetch on the shared virtual scheduler. Every key, response and value is SYNTHETIC.
 * Artifacts are written only into this test's own OS temporary directories. No real network,
 * socket, daemon, credential or capture.
 */
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import {
  sealWatchEvidence,
  terminalCauseProblem,
  verifyWatchEvidence,
  WATCH_EVIDENCE_FILES,
  WATCH_EVIDENCE_REQUIRED_FILES,
  WATCH_PLAN_POLICY_4H_R1_M210,
  WATCH_PLAN_POLICY_8H_R1_M210,
  type SealWatchEvidenceInput,
  type WatchRunTerminalCause,
} from "./fresh-amm-v4-watch-evidence.js";
import {
  executeWatchCandidateValidation,
  DEFAULT_WATCH_VALIDATION_LIMITS,
  DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
  FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  MARKET_DISPATCH_CUTOFF_REACHED,
  MARKET_DISPATCH_WINDOW_EMPTY,
  FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY,
  FOUR_HOUR_REVIEWED_WATCH_POLICY,
  REVIEWED_WATCH_POLICY,
  type ReviewedWatchPolicy,
  type WatchCandidateValidationResult,
  type WatchEvidenceContext,
} from "../candidate-scanner/AmmV4WatchCandidateValidation.js";
import {
  BoundedAmmV4CreationWatch,
  FOUR_HOUR_CREATION_WATCH_LIMITS,
  FOUR_HOUR_RECONNECT_WATCH_LIMITS,
  EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
  type BoundedAmmV4CreationWatchLimits,
} from "../candidate-scanner/BoundedAmmV4CreationWatch.js";
import { WATCH_EXIT_CODES, buildWatchPlan, runFreshAmmV4Watch } from "./fresh-amm-v4-watch.js";
import type { ISolanaKeepaliveWebSocketTransport } from "../candidate-scanner/RaydiumTransportObservationProbe.js";
import { PRECHECK_ROOT_SEGMENTS } from "./fresh-amm-v4-precheck.js";
import {
  START_MS,
  TEST_RPC_URL,
  VirtualScheduler,
  drive,
  initTransactionResult,
  marketResponse,
} from "./fresh-amm-v4-precheck.test-support.js";

type Loose = ReturnType<typeof JSON.parse>;

const SIG =
  "CeD7gRMFdZKnrBxCWczhvDmfAz4ke5NFKvqAi9jSwzCQReUhecVgBJb112WuuR9eVmzFDwMsQDWEa1WWhbF3aoB";
const NOTIFY_AT = START_MS + 10_000;
const RPC_KEY = "SYNTHETIC-secret-key-123";
const WSS_KEY = "SYNTHETIC-wss-key-456789";
const RPC_URL = `${TEST_RPC_URL}/?key=${RPC_KEY}`;
const WSS_URL = `wss://synthetic.invalid/watch?api-key=${WSS_KEY}`;
const CREDENTIALS = Object.freeze({ rpcUrl: RPC_URL, wssUrl: WSS_URL });
const SECRETS = [RPC_URL, WSS_URL, RPC_KEY, WSS_KEY];
const PLAN = Object.freeze({
  kind: "SYNTHETIC_WATCH_RUN_PLAN",
  mode: "OFFLINE_TEST",
  watch: "one logsSubscribe, reviewed limits",
});
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

// ---------------------------------------------------------------------------------------------
// SYNTHETIC collector + validator harness (copied from the reviewed validation tests)
// ---------------------------------------------------------------------------------------------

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
  /** The provider drops the connection (SYNTHETIC abnormal closure, or the code and reason given). */
  drop(code = 1006, reason = ""): void {
    this.readyState = 3;
    for (const l of this.listeners.close ?? []) (l as (c: number, r: string) => void)(code, reason);
  }
}

const ACK = JSON.stringify({ jsonrpc: "2.0", id: 1, result: 42 });
const notificationFrame = (logs: readonly string[] = ["Program log: initialize2"]) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "logsNotification",
    params: {
      subscription: 42,
      result: { context: { slot: 250_000 }, value: { err: null, signature: SIG, logs } },
    },
  });

async function captureWatch(
  o: {
    script?: readonly { atMs: number; data: string }[];
    limits?: Partial<BoundedAmmV4CreationWatchLimits>;
    abortAtMs?: number;
    dropAtMs?: number;
  } = {},
) {
  const sched = new VirtualScheduler(START_MS);
  const transport = new ScriptedTransport();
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
  const script = o.script ?? [
    { atMs: 600, data: ACK },
    { atMs: 10_000, data: notificationFrame() },
  ];
  for (const s of script) sched.at(START_MS + s.atMs, () => transport.message(s.data));
  if (o.abortAtMs !== undefined) sched.at(START_MS + o.abortAtMs, () => controller.abort());
  if (o.dropAtMs !== undefined) sched.at(START_MS + o.dropAtMs, () => transport.drop());
  const watchResult = await drive(sched, running);
  const timers = {
    setTimeout: (fn: () => void, ms: number) => sched.add(fn, ms, "provider"),
    clearTimeout: (h: unknown) => sched.clear(h),
  };
  return { sched, timers, watchResult };
}
type Env = Awaited<ReturnType<typeof captureWatch>>;

function makeMockFetch(
  sched: VirtualScheduler,
  o: {
    rpcStatus?: number;
    rpcRawBody?: Buffer;
    rpcHeaders?: Record<string, string>;
    marketResponse?: unknown;
    marketRawBody?: Buffer;
    calls?: string[];
    /** Shifts the synthetic chain times (a capture late in a long watch). */
    chainShiftMs?: number;
  } = {},
) {
  const delay = (signal?: AbortSignal | null) =>
    new Promise<void>((resolve, reject) => {
      const id = sched.add(() => resolve(), 100, "harness");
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
    o.calls?.push(url);
    await delay(init?.signal);
    if (url.startsWith(TEST_RPC_URL)) {
      if (o.rpcStatus !== undefined && o.rpcStatus !== 200) {
        return new Response(JSON.stringify({ error: "RPC error" }), { status: o.rpcStatus });
      }
      if (o.rpcRawBody) return new Response(new Uint8Array(o.rpcRawBody), { status: 200 });
      const id = (JSON.parse(String(init?.body)) as { id: number }).id;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: initTransactionResult({
            signature: SIG,
            slot: 250_000,
            blockTime: Math.floor((START_MS + (o.chainShiftMs ?? 0)) / 1000) - 300,
            openTime: Math.floor((START_MS + (o.chainShiftMs ?? 0)) / 1000) - 290,
          }),
        }),
        { status: 200, headers: { "content-type": "application/json", ...o.rpcHeaders } },
      );
    }
    if (o.marketRawBody) return new Response(new Uint8Array(o.marketRawBody), { status: 200 });
    return new Response(JSON.stringify(o.marketResponse ?? marketResponse(START_MS - 300_000)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

function validate(
  env: Env,
  fetchFn: typeof fetch,
  extra: {
    abortSignal?: AbortSignal;
    limits?: WatchEvidenceContext["limits"];
    watchPolicy?: ReviewedWatchPolicy;
  } = {},
): Promise<WatchCandidateValidationResult> {
  return drive(
    env.sched,
    executeWatchCandidateValidation({
      watchResult: env.watchResult,
      rpcUrl: RPC_URL,
      clock: () => env.sched.now,
      timers: env.timers,
      fetchFn,
      ...extra,
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Temporary project roots and artifact helpers
// ---------------------------------------------------------------------------------------------

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
function tempRoot(): string {
  const r = mkdtempSync(path.join(os.tmpdir(), "watch-evidence-test-"));
  roots.push(r);
  return r;
}
const runDir = (root: string, name: string) => path.join(root, ...PRECHECK_ROOT_SEGMENTS, name);

const COMPLETED: WatchRunTerminalCause = { code: "COMPLETED", stage: "VALIDATION", detail: null };

function seal(over: Partial<SealWatchEvidenceInput> & Pick<SealWatchEvidenceInput, "watchResult">) {
  const projectRoot = over.projectRoot ?? tempRoot();
  const runName = over.runName ?? "watch-run-01";
  const result = sealWatchEvidence({
    projectRoot,
    runName,
    plan: PLAN,
    validation: null,
    terminalCause: COMPLETED,
    credentials: CREDENTIALS,
    clock: () => START_MS + 60_000,
    ...over,
  });
  return { result, projectRoot, dir: runDir(projectRoot, runName) };
}

function listFiles(dir: string, rel = ""): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((d) => {
    const p = rel ? `${rel}/${d.name}` : d.name;
    return d.isDirectory() ? listFiles(dir, p) : [p];
  });
}

/** Every stored byte (and every base64 body decoded) is free of every credential form. */
function expectNoSecrets(dir: string): void {
  for (const f of listFiles(dir)) {
    const text = readFileSync(path.join(dir, ...f.split("/")), "utf8");
    for (const s of SECRETS) expect(text.includes(s), `${s} in ${f}`).toBe(false);
    const doc = JSON.parse(text) as Loose;
    if (doc?.response?.bodyEncoding === "base64") {
      const decoded = Buffer.from(doc.response.body as string, "base64").toString("latin1");
      for (const s of SECRETS) expect(decoded.includes(s), `${s} decoded in ${f}`).toBe(false);
    }
  }
}

const readJson = (dir: string, rel: string): Loose =>
  JSON.parse(readFileSync(path.join(dir, ...rel.split("/")), "utf8"));

/** Copies a sealed run (offline tampering fixtures). */
function copyRun(dir: string, name: string): string {
  const target = path.join(path.dirname(dir), name);
  cpSync(dir, target, { recursive: true });
  return target;
}

/**
 * Re-forges a sealed run: edits JSON documents and recomputes their manifest entries, so the
 * hashes agree and only the edited semantics differ.
 */
function reforge(dir: string, edits: Record<string, (doc: Loose) => void>): void {
  const manifest = readJson(dir, WATCH_EVIDENCE_FILES.manifest);
  for (const [rel, edit] of Object.entries(edits)) {
    const doc = readJson(dir, rel);
    edit(doc);
    const content = JSON.stringify(doc, null, 2) + "\n";
    writeFileSync(path.join(dir, ...rel.split("/")), content);
    const entry = (manifest.files as Loose[]).find((e) => e.path === rel);
    if (entry) {
      entry.sha256 = sha256(content);
      entry.bytes = Buffer.byteLength(content);
    }
  }
  writeFileSync(path.join(dir, WATCH_EVIDENCE_FILES.manifest), JSON.stringify(manifest, null, 2));
}

function editManifest(dir: string, edit: (m: Loose) => void): void {
  const m = readJson(dir, WATCH_EVIDENCE_FILES.manifest);
  edit(m);
  writeFileSync(path.join(dir, WATCH_EVIDENCE_FILES.manifest), JSON.stringify(m, null, 2));
}

async function selectedRun() {
  const env = await captureWatch();
  const calls: string[] = [];
  const validation = await validate(env, makeMockFetch(env.sched, { calls }));
  expect(validation.outcome).toBe("TARGET_SELECTED");
  return { env, validation, calls };
}

const LIMIT_64 = Object.freeze({ dexscreenerMaxResponseBytes: 64 });

/** A market body cut at 64 bytes by the reviewed validator, sealed under the same limits. */
async function partialMarketRun(raw: Buffer) {
  const env = await captureWatch();
  const validation = await validate(env, makeMockFetch(env.sched, { marketRawBody: raw }), {
    limits: LIMIT_64,
  });
  const sealed = seal({
    watchResult: env.watchResult,
    validation,
    policyContext: { limits: LIMIT_64 },
  });
  return { validation, ...sealed };
}

/** A selected run whose market body echoes the RPC key (plain and escaped): it is redacted. */
async function redactedMarketRun() {
  const env = await captureWatch();
  const marketText = JSON.stringify({
    ...(marketResponse(START_MS - 300_000) as Record<string, unknown>),
    token: "SYNTHETIC-generic-token-field",
    echo: `request key ${RPC_KEY}`,
  });
  const validation = await validate(
    env,
    makeMockFetch(env.sched, { marketRawBody: Buffer.from(marketText, "utf8") }),
  );
  expect(validation.outcome).toBe("TARGET_SELECTED");
  return { validation, ...seal({ watchResult: env.watchResult, validation }) };
}

let forgeries = 0;
/** Verifies a re-forged copy (consistent hashes) and returns its verification. */
function verifyForged(dir: string, edits: Record<string, (doc: Loose) => void>) {
  const d = copyRun(dir, `forged-${++forgeries}`);
  reforge(d, edits);
  return verifyWatchEvidence(d);
}

/** Both copies of the recorded validation result (validation.json and selection.json). */
const editRecorded = (edit: (r: Loose) => void): Record<string, (doc: Loose) => void> => ({
  [WATCH_EVIDENCE_FILES.validation]: (doc) => edit(doc.result),
  [WATCH_EVIDENCE_FILES.selection]: (doc) => edit(doc),
});

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("fresh AMM v4 watch evidence (offline sealing and verification)", () => {
  it("W-01: a selected run seals exclusively, round-trips and re-derives the recorded target", async () => {
    const { env, validation, calls } = await selectedRun();
    const { result, dir, projectRoot } = seal({ watchResult: env.watchResult, validation });
    expect(result).toMatchObject({
      ok: true,
      status: "SEALED",
      sealed: true,
      recordedOutcome: "TARGET_SELECTED",
    });
    expect(calls).toHaveLength(2); // sealing triggers no acquisition

    const files = listFiles(dir).sort();
    expect(files).toEqual(
      [
        ...WATCH_EVIDENCE_REQUIRED_FILES,
        WATCH_EVIDENCE_FILES.manifest,
        "exchanges/0001.json",
        "exchanges/0002.json",
      ].sort(),
    );
    expectNoSecrets(dir);

    // Observations, identity, raw bodies, context and termination are preserved.
    const watch = readJson(dir, WATCH_EVIDENCE_FILES.watchObservations);
    expect(watch.watchResult.observations.applicationFrames).toEqual(
      JSON.parse(JSON.stringify(env.watchResult.observations.applicationFrames)),
    );
    expect(watch.frameRedactions).toEqual([]);
    const tx = readJson(dir, "exchanges/0001.json");
    expect(tx.request).toEqual({
      method: "POST",
      url: "SOLANA_RPC_URL (configuration; not recorded)",
      headersRecorded: false,
      rpcMethod: "getTransaction",
      rpcParams: validation.exchanges[0]!.request.rpcParams,
    });
    expect(tx.response).toMatchObject({
      bodyState: "COMPLETE",
      bodyEncoding: "utf8",
      bodyRedacted: false,
      reproducesReceivedDigest: true,
      receivedDigestScope: "ORIGINAL_COMPLETE_BODY_BYTES",
      body: validation.exchanges[0]!.response.body,
    });
    expect(tx.response.sanitizedBytesSha256).toBe(tx.response.receivedBytesSha256);
    const context = readJson(dir, WATCH_EVIDENCE_FILES.context);
    expect(context.recordedValidationDeadlineAtMs).toBe(NOTIFY_AT + 30_000);
    expect(context.recomputedValidationDeadlineAtMs).toBe(NOTIFY_AT + 30_000);
    const selection = readJson(dir, WATCH_EVIDENCE_FILES.selection);
    expect(selection).toMatchObject({
      discoveryMode: "WATCH_LOGS_SUBSCRIBE",
      terminalCause: COMPLETED,
      runOutcome: "TARGET_SELECTED",
      watchStatus: "NOTIFICATION_CAPTURED",
      selected: true,
    });
    expect(selection.target).toEqual(JSON.parse(JSON.stringify(validation.target)));
    const report = readJson(dir, WATCH_EVIDENCE_FILES.report);
    expect(report.redaction).toMatchObject({
      applied: false,
      reproducible: true,
      limitation: null,
    });
    expect(report.planDigestSha256).toBe(sha256(readFileSync(path.join(dir, "plan.json"))));

    const v = verifyWatchEvidence(dir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.completeness).toEqual({ sufficientForSelection: true, reasons: [] });
    expect(v.rederivation).toMatchObject({
      status: "REPRODUCED",
      rederivedOutcome: "TARGET_SELECTED",
    });
    expect(v).toMatchObject({
      verified: true,
      selectionConfirmed: true,
      runOutcome: "TARGET_SELECTED",
    });

    // Never overwrite: the same directory is refused and the sealed bytes are unchanged.
    const manifestBefore = readFileSync(path.join(dir, WATCH_EVIDENCE_FILES.manifest));
    const again = seal({ projectRoot, watchResult: env.watchResult, validation });
    expect(again.result).toMatchObject({
      ok: false,
      status: "OUTPUT_DIRECTORY_UNAVAILABLE",
      sealed: false,
    });
    expect(readFileSync(path.join(dir, WATCH_EVIDENCE_FILES.manifest)).equals(manifestBefore)).toBe(
      true,
    );

    // A policy context that does not reproduce the recorded deadline is refused before writing.
    const wrongContext = seal({
      watchResult: env.watchResult,
      validation,
      policyContext: { overallDeadlineAtMs: NOTIFY_AT + 5_000 },
    });
    expect(wrongContext.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    expect(existsSync(wrongContext.dir)).toBe(false);
    // Exchange records that disagree with the validation result are refused.
    const mismatched = seal({
      watchResult: env.watchResult,
      validation,
      exchanges: validation.exchanges.slice(0, 1),
    });
    expect(mismatched.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    expect(existsSync(mismatched.dir)).toBe(false);
  });

  it("W-02: a watch that ended without a notification seals truthfully and is not eligible for selection", async () => {
    // The reviewed 15-minute policy, run to its ceiling on the virtual clock.
    const env = await captureWatch({ script: [{ atMs: 600, data: ACK }] });
    expect(env.watchResult.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(env.watchResult.observations.durationMs).toBe(900_000);
    const cause: WatchRunTerminalCause = {
      code: "WATCH_ENDED_WITHOUT_CAPTURE",
      stage: "WATCH",
      detail: null,
    };
    const { result, dir } = seal({ watchResult: env.watchResult, terminalCause: cause });
    expect(result).toMatchObject({ ok: true, sealed: true, recordedOutcome: null });
    expect(listFiles(dir).some((f) => f.startsWith("exchanges/"))).toBe(false);
    expect(readJson(dir, WATCH_EVIDENCE_FILES.validation)).toMatchObject({
      recorded: false,
      result: null,
    });
    expect(readJson(dir, WATCH_EVIDENCE_FILES.requestLedger)).toMatchObject({
      httpAttempts: 0,
      entries: [],
    });

    const v = verifyWatchEvidence(dir);
    expect(v.integrity.ok).toBe(true);
    expect(v.completeness.sufficientForSelection).toBe(false);
    expect(v.completeness.reasons).toEqual([
      "TERMINAL_CAUSE:WATCH_ENDED_WITHOUT_CAPTURE",
      "WATCH_DID_NOT_CAPTURE:NO_QUALIFYING_NOTIFICATION_OBSERVED",
      "VALIDATION_NOT_RECORDED",
      "OUTCOME:NONE",
    ]);
    expect(v.rederivation.status).toBe("NOT_ELIGIBLE");
    expect(v).toMatchObject({
      verified: true,
      selectionConfirmed: false,
      runOutcome: "WATCH_ENDED_WITHOUT_CAPTURE",
    });

    // Mislabelled causes are refused before anything is written.
    for (const wrong of [
      COMPLETED,
      { code: "OPERATOR_CANCELLED", stage: "WATCH", detail: null },
    ] as const) {
      const s = seal({ watchResult: env.watchResult, terminalCause: wrong });
      expect(s.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
      expect(existsSync(s.dir)).toBe(false);
    }

    // A history collected under an unreviewed 20 s ceiling cannot pass as the 15-minute policy.
    const short = await captureWatch({
      script: [{ atMs: 600, data: ACK }],
      limits: { watchCeilingMs: 20_000 },
    });
    const sv = verifyWatchEvidence(
      seal({ watchResult: short.watchResult, terminalCause: cause }).dir,
    );
    expect(sv.integrity.problems).toEqual([
      "WATCH_OUTSIDE_POLICY:WATCH_STARTED_CEILING_MISMATCH",
      "WATCH_OUTSIDE_POLICY:CEILING_NOT_REACHED",
    ]);
    expect(sv).toMatchObject({ verified: false, selectionConfirmed: false });
  });

  it("W-03: cancellation and run failure are preserved; usable partial evidence never becomes TARGET_SELECTED", async () => {
    // (a) Operator cancellation during the watch.
    const cancelledWatch = await captureWatch({
      script: [{ atMs: 600, data: ACK }],
      abortAtMs: 5_000,
    });
    expect(cancelledWatch.watchResult.status).toBe("OPERATOR_CANCELLED");
    const watchCause: WatchRunTerminalCause = {
      code: "OPERATOR_CANCELLED",
      stage: "WATCH",
      detail: "operator stop",
    };
    const a = seal({ watchResult: cancelledWatch.watchResult, terminalCause: watchCause });
    expect(a.result).toMatchObject({ ok: true, runCause: watchCause });
    const va = verifyWatchEvidence(a.dir);
    expect(va).toMatchObject({
      verified: true,
      selectionConfirmed: false,
      runOutcome: "OPERATOR_CANCELLED",
    });
    expect(va.terminalCause).toEqual(watchCause);
    const relabelled = seal({
      watchResult: cancelledWatch.watchResult,
      terminalCause: { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH", detail: null },
    });
    expect(relabelled.result).toMatchObject({
      status: "SEAL_INPUT_INVALID",
      reason: expect.stringContaining("CANCELLATION_NOT_PRESERVED"),
    });

    // (b) Operator cancellation while the transaction request is in flight.
    const inflight = await captureWatch();
    const controller = new AbortController();
    inflight.sched.at(NOTIFY_AT + 50, () => controller.abort());
    const cancelled = await validate(inflight, makeMockFetch(inflight.sched), {
      abortSignal: controller.signal,
    });
    expect(cancelled.outcome).toBe("OPERATOR_CANCELLED");
    const validationCause: WatchRunTerminalCause = {
      code: "OPERATOR_CANCELLED",
      stage: "VALIDATION",
      detail: null,
    };
    const b = seal({
      watchResult: inflight.watchResult,
      validation: cancelled,
      terminalCause: validationCause,
    });
    expect(b.result).toMatchObject({ ok: true, recordedOutcome: "OPERATOR_CANCELLED" });
    expect(readJson(b.dir, "exchanges/0001.json")).toMatchObject({ error: "REQUEST_ABORTED" });
    const vb = verifyWatchEvidence(b.dir);
    expect(vb.rederivation).toMatchObject({
      status: "NOT_ELIGIBLE",
      recordedOutcome: "OPERATOR_CANCELLED",
    });
    expect(vb.completeness.reasons).toContain("TERMINAL_CAUSE:OPERATOR_CANCELLED");
    expect(vb.completeness.reasons).toContain("OUTCOME:OPERATOR_CANCELLED");
    expect(vb).toMatchObject({
      verified: true,
      selectionConfirmed: false,
      recordedOutcome: "OPERATOR_CANCELLED",
    });

    // (c) Cancelled after complete, usable evidence: the outcome stays cancelled, no target.
    const { env, validation } = await selectedRun();
    const cancelledAfter: WatchCandidateValidationResult = {
      ...validation,
      ok: false,
      outcome: "OPERATOR_CANCELLED",
      reason: "OPERATOR_CANCELLED: INTERRUPTED_AFTER_RESPONSE",
      target: null,
    };
    const asCompleted = seal({
      watchResult: env.watchResult,
      validation: cancelledAfter,
      terminalCause: COMPLETED,
    });
    expect(asCompleted.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    const c = seal({
      watchResult: env.watchResult,
      validation: cancelledAfter,
      terminalCause: validationCause,
    });
    expect(c.result.ok).toBe(true);
    expect(readJson(c.dir, WATCH_EVIDENCE_FILES.selection)).toMatchObject({
      selected: false,
      target: null,
      runOutcome: "OPERATOR_CANCELLED",
    });
    const vc = verifyWatchEvidence(c.dir);
    expect(vc.rederivation.status).toBe("NOT_ELIGIBLE");
    expect(vc).toMatchObject({
      recordedOutcome: "OPERATOR_CANCELLED",
      runOutcome: "OPERATOR_CANCELLED",
      selectionConfirmed: false,
    });
    expect(vc.completeness.sufficientForSelection).toBe(false);

    // (d) A run failure after a selected validation keeps the failure; the detail is redacted.
    const failure: WatchRunTerminalCause = {
      code: "RUN_FAILED",
      stage: "RUN",
      detail: `handoff step failed while using ${RPC_URL}`,
    };
    const d = seal({ watchResult: env.watchResult, validation, terminalCause: failure });
    expect(d.result.ok).toBe(true);
    expectNoSecrets(d.dir);
    expect(readJson(d.dir, WATCH_EVIDENCE_FILES.selection)).toMatchObject({
      selected: false,
      runOutcome: "RUN_FAILED",
      recordedOutcome: "TARGET_SELECTED",
      terminalCause: { code: "RUN_FAILED", detail: "handoff step failed while using [REDACTED]" },
    });
    const vd = verifyWatchEvidence(d.dir);
    expect(vd.rederivation.status).toBe("REPRODUCED"); // the validation component itself reproduces
    expect(vd.completeness.reasons).toEqual(["TERMINAL_CAUSE:RUN_FAILED"]);
    expect(vd).toMatchObject({
      verified: true,
      selectionConfirmed: false,
      runOutcome: "RUN_FAILED",
    });
    const noDetail = seal({
      watchResult: env.watchResult,
      validation,
      terminalCause: { code: "RUN_FAILED", stage: "RUN", detail: " " },
    });
    expect(noDetail.result).toMatchObject({ status: "SEAL_INPUT_INVALID" });

    // (e) Re-forged records with consistent hashes are contradicted by re-derivation.
    const stopped = copyRun(c.dir, "reforged-stopped");
    reforge(stopped, {
      [WATCH_EVIDENCE_FILES.validation]: (doc) => {
        doc.result.outcome = "SESSION_STOPPED";
      },
      [WATCH_EVIDENCE_FILES.selection]: (doc) => {
        doc.terminalCause = COMPLETED;
        doc.recordedOutcome = "SESSION_STOPPED";
        doc.runOutcome = "SESSION_STOPPED";
      },
      [WATCH_EVIDENCE_FILES.report]: (doc) => {
        doc.terminalCause = COMPLETED;
        doc.recordedOutcome = "SESSION_STOPPED";
        doc.runOutcome = "SESSION_STOPPED";
      },
    });
    const vs = verifyWatchEvidence(stopped);
    expect(vs.integrity.ok).toBe(true);
    expect(vs.rederivation).toMatchObject({
      status: "MISMATCH",
      rederivedOutcome: "TARGET_SELECTED",
    });
    expect(vs).toMatchObject({
      verified: false,
      selectionConfirmed: false,
      recordedOutcome: "SESSION_STOPPED",
    });

    const sealedOk = seal({ watchResult: env.watchResult, validation });
    const forgedTarget = copyRun(sealedOk.dir, "reforged-target");
    const otherPool = "11111111111111111111111111111112";
    reforge(forgedTarget, {
      [WATCH_EVIDENCE_FILES.validation]: (doc) => {
        doc.result.target.poolId = otherPool;
      },
      [WATCH_EVIDENCE_FILES.selection]: (doc) => {
        doc.target.poolId = otherPool;
      },
    });
    const vt = verifyWatchEvidence(forgedTarget);
    expect(vt.integrity.ok).toBe(true);
    expect(vt.rederivation.status).toBe("MISMATCH");
    expect(vt).toMatchObject({ verified: false, selectionConfirmed: false });
  });

  it("W-04: partial bodies keep their retained prefix, prefix-only digest scope and truthful outcome", async () => {
    const limits = { dexscreenerMaxResponseBytes: 64 };
    const env = await captureWatch();
    const validation = await validate(env, makeMockFetch(env.sched), { limits });
    expect(validation.outcome).not.toBe("TARGET_SELECTED");
    const { result, dir } = seal({
      watchResult: env.watchResult,
      validation,
      policyContext: { limits },
    });
    expect(result.ok).toBe(true);
    const market = readJson(dir, "exchanges/0002.json");
    expect(market.response).toMatchObject({
      bodyState: "PARTIAL_OVERFLOW",
      completeEvidence: false,
      retainedBytes: 64,
      maxResponseBytes: 64,
      receivedDigestScope: "ORIGINAL_RETAINED_PREFIX_BYTES_ONLY",
      bodyRedacted: false,
      reproducesReceivedDigest: true,
    });
    expect(market.response.receivedBytesSha256).toBe(
      validation.exchanges[1]!.response.receivedBytesSha256,
    );
    const v = verifyWatchEvidence(dir);
    expect(v.rederivation).toMatchObject({
      status: "REPRODUCED",
      rederivedOutcome: validation.outcome,
    });
    expect(v.completeness.reasons).toEqual([
      "PARTIAL_OR_UNREAD_BODY:2:PARTIAL_OVERFLOW",
      `OUTCOME:${validation.outcome}`,
    ]);
    expect(v).toMatchObject({ verified: true, selectionConfirmed: false });
    // The stricter supplied limit is part of the sealed policy context.
    expect(
      readJson(dir, WATCH_EVIDENCE_FILES.context).resolvedLimits.dexscreenerMaxResponseBytes,
    ).toBe(64);

    // A retained prefix that ends inside a credential: the trailing fragment is redacted too.
    const echo = await captureWatch();
    const raw = Buffer.from(`${"x".repeat(58)}${RPC_KEY} and more bytes after the cut`, "utf8");
    const cut = await validate(echo, makeMockFetch(echo.sched, { marketRawBody: raw }), { limits });
    const sealedCut = seal({
      watchResult: echo.watchResult,
      validation: cut,
      policyContext: { limits },
    });
    expect(sealedCut.result.ok).toBe(true);
    const cutMarket = readJson(sealedCut.dir, "exchanges/0002.json");
    expect(cut.exchanges[1]!.response.body).toBe(`${"x".repeat(58)}${RPC_KEY.slice(0, 6)}`);
    expect(cutMarket.response).toMatchObject({
      bodyState: "PARTIAL_OVERFLOW",
      bodyRedacted: true,
      reproducesReceivedDigest: false,
      body: `${"x".repeat(58)}[REDACTED_PARTIAL]`,
    });
    expect(cutMarket.response.receivedBytesSha256).toBe(sha256(raw.subarray(0, 64)));
    expect(cutMarket.response.sanitizedBytesSha256).toBe(
      sha256(Buffer.from(cutMarket.response.body, "utf8")),
    );
    const vc = verifyWatchEvidence(sealedCut.dir);
    expect(vc.completeness.reasons).toContain("BODY_REDACTED:2");
    // The incomplete body decides the outcome before redaction matters, so it still reproduces.
    expect(vc.rederivation).toMatchObject({ status: "REPRODUCED", rederivedOutcome: cut.outcome });
  });

  it("W-05: a write failure is explicit, never retried, never sealed, and keeps the run cause", async () => {
    const { env, validation, calls } = await selectedRun();
    const attempts: string[] = [];
    const failing: SealWatchEvidenceInput["writeEvidenceFile"] = (file, content, options) => {
      const rel = file.split(path.sep).slice(-2).join("/");
      attempts.push(rel);
      // Every evidence write is an exclusive create.
      expect(options).toEqual({ encoding: "utf8", flag: "wx" });
      if (rel === "exchanges/0002.json") {
        throw Object.assign(new Error(`EIO: device failure near ${RPC_URL}`), { code: "EIO" });
      }
      writeFileSync(file, content, options);
    };
    const { result, dir, projectRoot } = seal({
      watchResult: env.watchResult,
      validation,
      writeEvidenceFile: failing,
    });
    expect(result).toMatchObject({
      ok: false,
      status: "ARTIFACT_WRITE_FAILED",
      sealed: false,
      failedFile: "exchanges/0002.json",
      runCause: COMPLETED,
      recordedOutcome: "TARGET_SELECTED",
      filesWritten: ["plan.json", "context.json", "watch-observations.json", "exchanges/0001.json"],
    });
    expect(attempts.filter((a) => a === "exchanges/0002.json")).toHaveLength(1);
    expect(attempts.some((a) => a.endsWith(WATCH_EVIDENCE_FILES.manifest))).toBe(false);
    expect(JSON.stringify(result).includes(RPC_KEY)).toBe(false);
    expect(existsSync(path.join(dir, WATCH_EVIDENCE_FILES.manifest))).toBe(false);
    expect(calls).toHaveLength(2); // no further acquisition

    const v = verifyWatchEvidence(dir);
    expect(v.integrity).toEqual({ ok: false, problems: ["MANIFEST_MISSING"] });
    expect(v.rederivation.status).toBe("NOT_ATTEMPTED");
    expect(v).toMatchObject({ verified: false, selectionConfirmed: false });
    // The partial directory is never reused or overwritten.
    const again = seal({ projectRoot, watchResult: env.watchResult, validation });
    expect(again.result).toMatchObject({ status: "OUTPUT_DIRECTORY_UNAVAILABLE" });
    expect(existsSync(path.join(dir, WATCH_EVIDENCE_FILES.manifest))).toBe(false);

    // Credentials must be supplied explicitly and are never echoed in a refusal.
    const missing = seal({ watchResult: env.watchResult, validation, credentials: {} });
    expect(missing.result).toMatchObject({ status: "SEAL_INPUT_INVALID" });
    const short = seal({
      watchResult: env.watchResult,
      validation,
      credentials: { ...CREDENTIALS, additional: ["abc12"] },
    });
    expect(short.result).toMatchObject({ status: "SEAL_INPUT_INVALID" });
    expect(JSON.stringify(short.result).includes("abc12")).toBe(false);
    expect(existsSync(missing.dir) || existsSync(short.dir)).toBe(false);
  });

  it("W-06: verification fails closed on corrupted references, outside paths, links, duplicates and extra files", async () => {
    const { env, validation } = await selectedRun();
    const { dir } = seal({ watchResult: env.watchResult, validation });
    expect(verifyWatchEvidence(dir).selectionConfirmed).toBe(true);
    let n = 0;
    const problemsAfter = (mutate: (d: string) => void): readonly string[] => {
      const d = copyRun(dir, `case-${++n}`);
      mutate(d);
      const v = verifyWatchEvidence(d);
      expect(v.integrity.ok).toBe(false);
      expect(v).toMatchObject({ verified: false, selectionConfirmed: false });
      expect(v.rederivation.status).toBe("NOT_ATTEMPTED");
      return v.integrity.problems;
    };
    const append = (d: string, rel: string, extra: string) =>
      writeFileSync(
        path.join(d, ...rel.split("/")),
        readFileSync(path.join(d, ...rel.split("/")), "utf8") + extra,
      );

    // Modified content.
    expect(problemsAfter((d) => append(d, WATCH_EVIDENCE_FILES.selection, " "))).toEqual([
      "SIZE_MISMATCH:selection.json",
    ]);
    expect(
      problemsAfter((d) => {
        const p = path.join(d, "exchanges", "0002.json");
        const t = readFileSync(p, "utf8");
        writeFileSync(p, t.replace("FRESH", "FRESX"));
      }),
    ).toEqual(["HASH_MISMATCH:exchanges/0002.json"]);
    // Extra files and directories at any depth.
    expect(problemsAfter((d) => writeFileSync(path.join(d, "extra.txt"), "x"))).toEqual([
      "UNLISTED_FILE:extra.txt",
    ]);
    expect(
      problemsAfter((d) => writeFileSync(path.join(d, "exchanges", "0003.json"), "{}")),
    ).toEqual(["UNLISTED_FILE:exchanges/0003.json"]);
    expect(
      problemsAfter((d) => {
        mkdirSync(path.join(d, "exchanges", "nested"));
        writeFileSync(path.join(d, "exchanges", "nested", "a.json"), "{}");
      }),
    ).toEqual(["UNLISTED_DIRECTORY:exchanges/nested", "UNLISTED_FILE:exchanges/nested/a.json"]);
    // Outside, absolute and traversal paths are rejected without being read.
    const outside = path.join(path.dirname(dir), "outside.json");
    writeFileSync(outside, "{}");
    for (const bad of [
      "../outside.json",
      outside,
      "exchanges\\0001.json",
      "./plan.json",
      "exchanges/../plan.json",
    ]) {
      const problems = problemsAfter((d) =>
        editManifest(d, (m) => {
          m.files.push({ path: bad, category: "EVIDENCE", sha256: sha256("{}"), bytes: 2 });
        }),
      );
      expect(problems).toEqual([`UNSAFE_PATH:${bad}`]);
    }
    // Duplicates (also by case), missing required entries, schema and version.
    expect(
      problemsAfter((d) =>
        editManifest(d, (m) => {
          m.files.push({ ...m.files[0] });
        }),
      ),
    ).toEqual(["DUPLICATE_ENTRY:plan.json"]);
    expect(
      problemsAfter((d) =>
        editManifest(d, (m) => {
          m.files.push({ ...m.files[0], path: "PLAN.json" });
        }),
      ),
    ).toEqual(["DUPLICATE_ENTRY:PLAN.json"]);
    expect(
      problemsAfter((d) => {
        editManifest(d, (m) => {
          m.files = m.files.filter((e: Loose) => e.path !== "context.json");
        });
        rmSync(path.join(d, "context.json"));
      }),
    ).toEqual(["REQUIRED_ENTRY_MISSING:context.json"]);
    expect(problemsAfter((d) => editManifest(d, (m) => void (m.version = 2)))).toEqual([
      "MANIFEST_VERSION_UNSUPPORTED",
    ]);
    expect(problemsAfter((d) => editManifest(d, (m) => void (m.kind = "OTHER")))).toEqual([
      "MANIFEST_KIND_INVALID",
    ]);
    // A malformed entry lists nothing: its file is then both unlisted and a missing requirement.
    expect(problemsAfter((d) => editManifest(d, (m) => void (m.files[0].extra = 1)))).toEqual([
      "MANIFEST_ENTRY_MALFORMED",
      "REQUIRED_ENTRY_MISSING:plan.json",
      "UNLISTED_FILE:plan.json",
    ]);
    expect(problemsAfter((d) => rmSync(path.join(d, WATCH_EVIDENCE_FILES.manifest)))).toEqual([
      "MANIFEST_MISSING",
    ]);
    expect(
      problemsAfter((d) => writeFileSync(path.join(d, WATCH_EVIDENCE_FILES.manifest), "{")),
    ).toEqual(["MANIFEST_NOT_JSON"]);
    // Links: a hard link to a listed file (works without privileges on NTFS and POSIX).
    expect(
      problemsAfter((d) =>
        linkSync(path.join(d, "plan.json"), path.join(path.dirname(d), `plan-link-${n}.json`)),
      ),
    ).toEqual(["LINK_REJECTED:plan.json"]);

    // Corrupted references with consistent hashes (re-forged), caught before responses are consumed.
    expect(
      problemsAfter((d) =>
        reforge(d, {
          [WATCH_EVIDENCE_FILES.requestExchanges]: (doc) => {
            doc.exchanges[0].file = "exchanges/0002.json";
          },
        }),
      ),
    ).toContain("EXCHANGE_INDEX_REFERENCE_INVALID:1");
    expect(
      problemsAfter((d) =>
        reforge(d, {
          [WATCH_EVIDENCE_FILES.requestExchanges]: (doc) => {
            doc.exchanges = doc.exchanges.slice(0, 1);
            doc.missingExchangeCount = 1;
          },
          [WATCH_EVIDENCE_FILES.requestLedger]: (doc) => {
            doc.entries = doc.entries.slice(0, 1);
          },
        }),
      ),
    ).toContain("UNINDEXED_RESPONSE:exchanges/0002.json");
    expect(
      problemsAfter((d) =>
        reforge(d, {
          [WATCH_EVIDENCE_FILES.report]: (doc) => {
            doc.files.plan = "other-plan.json";
          },
        }),
      ),
    ).toEqual(["REPORT_FILE_REFERENCES_INVALID"]);
    expect(
      problemsAfter((d) =>
        reforge(d, {
          [WATCH_EVIDENCE_FILES.plan]: (doc) => {
            doc.mode = "CHANGED";
          },
        }),
      ),
    ).toEqual(["PLAN_DIGEST_MISMATCH:manifest", "PLAN_DIGEST_MISMATCH:report"]);
    expect(
      problemsAfter((d) =>
        reforge(d, {
          [WATCH_EVIDENCE_FILES.requestLedger]: (doc) => {
            doc.entries[0].dispatchedAtMs += 1;
          },
        }),
      ),
    ).toEqual(["EXCHANGE_LEDGER_MISMATCH:1:dispatchedAtMs"]);
    expect(
      problemsAfter((d) =>
        reforge(d, {
          [WATCH_EVIDENCE_FILES.requestLedger]: (doc) => {
            doc.entries[1].purpose = "PRECHECK_TRANSACTION";
          },
        }),
      ),
    ).toContain("LEDGER_INDEX_MISMATCH:2");
    expect(
      problemsAfter((d) =>
        reforge(d, {
          "exchanges/0002.json": (doc) => {
            doc.response.body = doc.response.body.replace("FRESH", "FRESX");
          },
        }),
      ),
    ).toEqual(["EXCHANGE_BODY_DIGEST_MISMATCH:2"]);
    expect(
      problemsAfter((d) =>
        reforge(d, {
          "exchanges/0001.json": (doc) => {
            doc.request.headers = { authorization: "x" };
          },
        }),
      ),
    ).toEqual(["REQUEST_HEADERS_RECORDED:1"]);
    expect(
      problemsAfter((d) =>
        reforge(d, {
          [WATCH_EVIDENCE_FILES.report]: (doc) => {
            doc.selected = false;
          },
        }),
      ),
    ).toEqual(["SELECTED_FLAG_INVALID"]);
    expect(
      problemsAfter((d) =>
        reforge(d, {
          [WATCH_EVIDENCE_FILES.report]: (doc) => {
            doc.terminalCause = {
              code: "WATCH_ENDED_WITHOUT_CAPTURE",
              stage: "WATCH",
              detail: null,
            };
          },
        }),
      ),
    ).toContain("TERMINAL_CAUSE:WATCH_CAUSE_INCONSISTENT");

    // The untouched original still verifies.
    expect(verifyWatchEvidence(dir)).toMatchObject({ verified: true, selectionConfirmed: true });
    expect(statSync(outside).size).toBe(2);
  });

  it("W-07: credential-bearing UTF-8 bodies, non-text bodies and frames are redacted before encoding; generic fields survive", async () => {
    // (a) UTF-8 market body echoing the key (plain and \u-escaped) next to a generic `token` field.
    const env = await captureWatch();
    const marketText = JSON.stringify({
      ...(marketResponse(START_MS - 300_000) as Record<string, unknown>),
      token: "SYNTHETIC-generic-token-field",
      echo: `request key ${RPC_KEY}`,
      escaped: "ESCAPED_PLACEHOLDER",
    }).replace("ESCAPED_PLACEHOLDER", `\\u0053${RPC_KEY.slice(1)}`);
    const live = await validate(
      env,
      makeMockFetch(env.sched, { marketRawBody: Buffer.from(marketText, "utf8") }),
    );
    expect(live.outcome).toBe("TARGET_SELECTED");
    const a = seal({ watchResult: env.watchResult, validation: live });
    expect(a.result).toMatchObject({
      ok: true,
      redaction: { applied: true, bodies: [2], reproducible: false },
    });
    expectNoSecrets(a.dir);
    const market = readJson(a.dir, "exchanges/0002.json");
    expect(market.response).toMatchObject({
      bodyEncoding: "utf8",
      bodyRedacted: true,
      reproducesReceivedDigest: false,
    });
    expect(market.response.receivedBytesSha256).toBe(sha256(Buffer.from(marketText, "utf8")));
    expect(market.response.sanitizedBytesSha256).not.toBe(market.response.receivedBytesSha256);
    const stored = JSON.parse(market.response.body) as Loose;
    expect(stored.token).toBe("SYNTHETIC-generic-token-field");
    expect(stored.echo).toBe("request key [REDACTED]");
    expect(stored.escaped).toBe("[REDACTED]");
    const report = readJson(a.dir, WATCH_EVIDENCE_FILES.report);
    expect(report.redaction.limitation).toMatch(/exact re-derivation is not possible/);
    const va = verifyWatchEvidence(a.dir);
    expect(va.integrity.ok).toBe(true);
    expect(va.rederivation).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      rederivedReason: "BODY_REDACTED",
    });
    expect(va.completeness.reasons).toEqual(["BODY_REDACTED:2"]);
    expect(va).toMatchObject({
      verified: true,
      selectionConfirmed: false,
      recordedOutcome: "TARGET_SELECTED",
    });

    // (b) Non-text RPC body carrying the key: redacted on bytes, stored as sanitized base64.
    const binEnv = await captureWatch();
    const rawRpc = Buffer.concat([
      Buffer.from([0xff, 0xfe, 0x00]),
      Buffer.from(RPC_KEY, "utf8"),
      Buffer.from([0x80, 0x01]),
    ]);
    const bin = await validate(binEnv, makeMockFetch(binEnv.sched, { rpcRawBody: rawRpc }));
    expect(bin.exchanges[0]!.response.bodyEncoding).toBe("base64");
    const b = seal({ watchResult: binEnv.watchResult, validation: bin, terminalCause: COMPLETED });
    expect(b.result.ok).toBe(true);
    expectNoSecrets(b.dir);
    const rpc = readJson(b.dir, "exchanges/0001.json");
    expect(rpc.response).toMatchObject({
      bodyEncoding: "base64",
      bodyRedacted: true,
      reproducesReceivedDigest: false,
    });
    const decoded = Buffer.from(rpc.response.body, "base64");
    expect(
      decoded.equals(
        Buffer.concat([
          Buffer.from([0xff, 0xfe, 0x00]),
          Buffer.from("[REDACTED]"),
          Buffer.from([0x80, 0x01]),
        ]),
      ),
    ).toBe(true);
    expect(rpc.response.receivedBytesSha256).toBe(sha256(rawRpc));
    expect(rpc.response.sanitizedBytesSha256).toBe(sha256(decoded));
    const vb = verifyWatchEvidence(b.dir);
    expect(vb.integrity.ok).toBe(true);
    // A non-text body never qualifies, redacted or not, so the recorded rejection reproduces.
    expect(bin.outcome).not.toBe("TARGET_SELECTED");
    expect(vb.rederivation).toMatchObject({
      status: "REPRODUCED",
      rederivedOutcome: bin.outcome,
      rederivedReason: bin.reason,
    });
    expect(vb.completeness.reasons).toContain("BODY_REDACTED:1");
    expect(vb.selectionConfirmed).toBe(false);

    // (c) A watch frame echoing a credential: redacted before storage, original digest kept.
    const frameEnv = await captureWatch({
      script: [
        { atMs: 600, data: ACK },
        { atMs: 10_000, data: notificationFrame([`Program log: ${WSS_KEY}`]) },
      ],
    });
    expect(frameEnv.watchResult.status).toBe("NOTIFICATION_CAPTURED");
    const frameValidation = await validate(frameEnv, makeMockFetch(frameEnv.sched));
    const c = seal({ watchResult: frameEnv.watchResult, validation: frameValidation });
    expect(c.result.ok).toBe(true);
    expectNoSecrets(c.dir);
    const watch = readJson(c.dir, WATCH_EVIDENCE_FILES.watchObservations);
    const original = frameEnv.watchResult.observations.applicationFrames[2]!;
    expect(watch.frameRedactions).toEqual([
      expect.objectContaining({
        index: 2,
        originalSha256: sha256(original.payload as string),
        originalByteLength: original.byteLength,
      }),
    ]);
    expect(watch.watchResult.observations.applicationFrames[2].byteLength).toBe(
      original.byteLength,
    );
    expect(watch.watchResult.observations.applicationFrames[2].payload).toContain(
      "Program log: [REDACTED]",
    );
    const vc = verifyWatchEvidence(c.dir);
    expect(vc.rederivation.status).toBe("LIMITED_BY_REDACTION");
    expect(vc.completeness.reasons).toEqual(
      expect.arrayContaining(["FRAME_REDACTED:2", "LITERAL_REDACTION:watch-observations.json"]),
    );
    expect(vc).toMatchObject({ verified: true, selectionConfirmed: false });
  });

  it("W-08: escaped and mixed credential fragments at the end of a partial body are redacted, also when cut inside an escape", async () => {
    const tail = " and more bytes after the cut";
    const cases = [
      // The review reproduction: an escaped first character, then literal characters.
      { raw: `${"x".repeat(50)}\\u0053${RPC_KEY.slice(1)}${tail}`, keep: 50 },
      // Mixed literal/escaped characters (upper-case hex), cut inside the next escape sequence.
      { raw: `${"x".repeat(52)}SY\\u004ETH\\u0045${RPC_KEY.slice(6)}${tail}`, keep: 52 },
      // Four literal characters, cut right after the backslash that starts an escape.
      { raw: `${"x".repeat(59)}SYNT\\u0048${RPC_KEY.slice(5)}${tail}`, keep: 59 },
      // Every character escaped (lower-case hex), cut inside the fifth escape.
      {
        raw: `${"x".repeat(37)}\\u0053\\u0059\\u004e\\u0054\\u0048${RPC_KEY.slice(5)}${tail}`,
        keep: 37,
      },
    ];
    for (const c of cases) {
      const raw = Buffer.from(c.raw, "utf8");
      const run = await partialMarketRun(raw);
      expect(run.result.ok).toBe(true);
      expect(run.validation.exchanges[1]!.response.body).toBe(c.raw.slice(0, 64));
      expectNoSecrets(run.dir);
      const market = readJson(run.dir, "exchanges/0002.json");
      const body = `${"x".repeat(c.keep)}[REDACTED_PARTIAL]`;
      expect(market.response).toMatchObject({
        bodyState: "PARTIAL_OVERFLOW",
        completeEvidence: false,
        retainedBytes: 64,
        maxResponseBytes: 64,
        receivedDigestScope: "ORIGINAL_RETAINED_PREFIX_BYTES_ONLY",
        bodyEncoding: "utf8",
        storedBytes: Buffer.byteLength(body),
        bodyRedacted: true,
        reproducesReceivedDigest: false,
        body,
      });
      // The original-prefix digest is kept; the sanitized digest covers exactly the stored bytes.
      expect(market.response.receivedBytesSha256).toBe(sha256(raw.subarray(0, 64)));
      expect(market.response.sanitizedBytesSha256).toBe(sha256(Buffer.from(body, "utf8")));
      const report = readJson(run.dir, WATCH_EVIDENCE_FILES.report);
      expect(report.redaction).toMatchObject({ applied: true, bodies: [2], reproducible: false });
      const v = verifyWatchEvidence(run.dir);
      expect(v.integrity).toEqual({ ok: true, problems: [] });
      expect(v.completeness.reasons).toContain("BODY_REDACTED:2");
      // The overflow decides the outcome before the body is read, so it still reproduces.
      expect(v.rederivation).toMatchObject({
        status: "REPRODUCED",
        rederivedOutcome: run.validation.outcome,
      });
    }

    // Fewer than four credential characters before the cut stay below the fragment threshold.
    const short = `${"x".repeat(57)}SYN\\u0054${RPC_KEY.slice(4)}${tail}`;
    const below = await partialMarketRun(Buffer.from(short, "utf8"));
    expect(readJson(below.dir, "exchanges/0002.json").response).toMatchObject({
      body: short.slice(0, 64),
      bodyRedacted: false,
      reproducesReceivedDigest: true,
    });
  });

  it("W-09: exchange evidence is bound to the independently resolved limits and consistent body accounting", async () => {
    const { env, validation } = await selectedRun();
    // Both actual bodies are far larger than the 64-byte limits forged below.
    const bodies = validation.exchanges.map((e) => Number(e.response.retainedBytes));
    expect(bodies.every((n) => n > 64)).toBe(true);

    // (a) The review reproduction: limits far below the actual bodies are refused before writing.
    const tooSmall = seal({
      watchResult: env.watchResult,
      validation,
      policyContext: { limits: { rpcMaxResponseBytes: 64, dexscreenerMaxResponseBytes: 64 } },
    });
    expect(tooSmall.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    if (tooSmall.result.ok) throw new Error("unreachable");
    expect(tooSmall.result.reason).toContain("DECLARED_LIMIT_MISMATCH");
    expect(tooSmall.result.reason).toContain("RETAINED_EXCEEDS_LIMIT");
    expect(existsSync(tooSmall.dir)).toBe(false);

    // (b) Evidence acquired under a stricter limit cannot be sealed under the default context.
    const partial = await partialMarketRun(Buffer.from("y".repeat(200), "utf8"));
    expect(partial.result.ok).toBe(true);
    const env64 = await captureWatch();
    const v64 = await validate(
      env64,
      makeMockFetch(env64.sched, { marketRawBody: Buffer.from("y".repeat(200)) }),
      { limits: LIMIT_64 },
    );
    const defaultContext = seal({ watchResult: env64.watchResult, validation: v64 });
    expect(defaultContext.result).toMatchObject({
      status: "SEAL_INPUT_INVALID",
      reason: expect.stringContaining("exchange 2 body accounting"),
    });
    expect(existsSync(defaultContext.dir)).toBe(false);

    // (c) Contradictory supplied response metadata is refused before writing.
    const contradictory = (edit: (r: Loose) => void): WatchCandidateValidationResult => {
      const v = JSON.parse(JSON.stringify(validation)) as Loose;
      edit(v.exchanges[1].response);
      return v as WatchCandidateValidationResult;
    };
    for (const edit of [
      (r: Loose) => void (r.completeEvidence = false),
      (r: Loose) => void (r.receivedDigestScope = "ORIGINAL_RETAINED_PREFIX_BYTES_ONLY"),
      (r: Loose) => void (r.maxResponseBytes = 1),
      (r: Loose) => void (r.observedBytes = 0),
      (r: Loose) => void (r.storedBytes += 1),
    ]) {
      const s = seal({ watchResult: env.watchResult, validation: contradictory(edit) });
      expect(s.result).toMatchObject({ status: "SEAL_INPUT_INVALID" });
      expect(existsSync(s.dir)).toBe(false);
    }

    // (d) Verification enforces the same accounting independently (re-forged, consistent hashes).
    const { dir } = seal({ watchResult: env.watchResult, validation });
    expect(verifyWatchEvidence(dir).selectionConfirmed).toBe(true);
    const problemsOf = (edits: Record<string, (doc: Loose) => void>) => {
      const v = verifyForged(dir, edits);
      expect(v).toMatchObject({ verified: false, selectionConfirmed: false });
      expect(v.rederivation.status).toBe("NOT_ATTEMPTED");
      return v.integrity.problems;
    };
    const market = (edit: (r: Loose) => void) => ({
      "exchanges/0002.json": (doc: Loose) => edit(doc.response),
    });
    // The review reproduction: all four contradictions at once.
    expect(
      problemsOf(
        market((r) => {
          r.completeEvidence = false;
          r.receivedDigestScope = "ORIGINAL_RETAINED_PREFIX_BYTES_ONLY";
          r.maxResponseBytes = 1;
          r.observedBytes = 0;
        }),
      ),
    ).toEqual([
      "EXCHANGE_BODY_ACCOUNTING_INVALID:2:DECLARED_LIMIT_MISMATCH",
      "EXCHANGE_BODY_ACCOUNTING_INVALID:2:COMPLETE_EVIDENCE_FLAG",
      "EXCHANGE_BODY_ACCOUNTING_INVALID:2:OBSERVED_BYTES",
      "EXCHANGE_BODY_ACCOUNTING_INVALID:2:DIGEST_SCOPE",
    ]);
    const single: [(r: Loose) => void, string[]][] = [
      [(r) => void (r.completeEvidence = false), ["COMPLETE_EVIDENCE_FLAG"]],
      [
        (r) => void (r.receivedDigestScope = "ORIGINAL_RETAINED_PREFIX_BYTES_ONLY"),
        ["DIGEST_SCOPE"],
      ],
      [(r) => void (r.maxResponseBytes = 1), ["DECLARED_LIMIT_MISMATCH"]],
      [(r) => void (r.observedBytes = 0), ["OBSERVED_BYTES"]],
      [(r) => void (r.storedBytes += 1), ["STORED_BYTES"]],
      [(r) => void (r.retainedBytes += 1), ["OBSERVED_BYTES", "UNREDACTED_BODY_DIGEST"]],
      [(r) => void (r.reproducesReceivedDigest = false), ["UNREDACTED_BODY_DIGEST"]],
      [(r) => void (r.bodyEncoding = "base64"), ["BODY_UNDECODABLE"]],
    ];
    for (const [edit, names] of single) {
      const problems = problemsOf(market(edit));
      expect(problems).toEqual(
        names[0] === "BODY_UNDECODABLE"
          ? ["EXCHANGE_BODY_UNDECODABLE:2"]
          : names.map((n) => `EXCHANGE_BODY_ACCOUNTING_INVALID:2:${n}`),
      );
    }
    // A complete body recorded with an overflow error (ledger kept consistent).
    expect(
      problemsOf({
        "exchanges/0001.json": (doc) => void (doc.error = "RESPONSE_TOO_LARGE"),
        [WATCH_EVIDENCE_FILES.requestLedger]: (doc) =>
          void (doc.entries[0].error = "RESPONSE_TOO_LARGE"),
      }),
    ).toEqual(["EXCHANGE_BODY_ACCOUNTING_INVALID:1:COMPLETE_BODY_WITH_ERROR"]);

    // (e) Limits forged into the sealed context: the bodies exceed them, even when the declared
    //     limits are forged too; and the recorded resolved limits are only compared, never trusted.
    const forgedLimits = { rpcMaxResponseBytes: 64, dexscreenerMaxResponseBytes: 64 };
    const contextEdit = (doc: Loose) => {
      doc.suppliedContext.limits = forgedLimits;
      Object.assign(doc.resolvedLimits, forgedLimits);
    };
    expect(problemsOf({ [WATCH_EVIDENCE_FILES.context]: contextEdit })).toEqual([
      "EXCHANGE_BODY_ACCOUNTING_INVALID:1:DECLARED_LIMIT_MISMATCH",
      "EXCHANGE_BODY_ACCOUNTING_INVALID:1:RETAINED_EXCEEDS_LIMIT",
      "EXCHANGE_BODY_ACCOUNTING_INVALID:2:DECLARED_LIMIT_MISMATCH",
      "EXCHANGE_BODY_ACCOUNTING_INVALID:2:RETAINED_EXCEEDS_LIMIT",
    ]);
    expect(
      problemsOf({
        [WATCH_EVIDENCE_FILES.context]: contextEdit,
        "exchanges/0001.json": (doc) => void (doc.response.maxResponseBytes = 64),
        "exchanges/0002.json": (doc) => void (doc.response.maxResponseBytes = 64),
      }),
    ).toEqual([
      "EXCHANGE_BODY_ACCOUNTING_INVALID:1:RETAINED_EXCEEDS_LIMIT",
      "EXCHANGE_BODY_ACCOUNTING_INVALID:2:RETAINED_EXCEEDS_LIMIT",
    ]);
    expect(
      problemsOf({
        [WATCH_EVIDENCE_FILES.context]: (doc) => void (doc.resolvedLimits.rpcMaxResponseBytes = 64),
      }),
    ).toEqual(["CONTEXT_RESOLVED_LIMITS_MISMATCH"]);
    expect(
      problemsOf({
        [WATCH_EVIDENCE_FILES.context]: (doc) => void (doc.recordedValidationDeadlineAtMs += 1),
      }),
    ).toEqual(["CONTEXT_DEADLINE_MISMATCH"]);

    // (f) A partial body must retain exactly the limit of a larger observed body.
    expect(verifyWatchEvidence(partial.dir).integrity.ok).toBe(true);
    const partialForged = verifyForged(partial.dir, {
      "exchanges/0002.json": (doc) => void (doc.response.observedBytes = 64),
    });
    expect(partialForged.integrity.problems).toEqual([
      "EXCHANGE_BODY_ACCOUNTING_INVALID:2:OBSERVED_BYTES",
    ]);
    const partialWithoutError = verifyForged(partial.dir, {
      "exchanges/0002.json": (doc) => void (doc.error = null),
      [WATCH_EVIDENCE_FILES.requestLedger]: (doc) => void (doc.entries[1].error = null),
    });
    expect(partialWithoutError.integrity.problems).toEqual([
      "EXCHANGE_BODY_ACCOUNTING_INVALID:2:PARTIAL_BODY_ERROR",
    ]);
  });

  it("W-10: redaction is a limitation only for the evidence it touched; independent contradictions stay MISMATCH", async () => {
    const run = await redactedMarketRun();
    const base = verifyWatchEvidence(run.dir);
    expect(base.rederivation).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      rederivedReason: "BODY_REDACTED",
    });
    expect(base).toMatchObject({ verified: true, selectionConfirmed: false });

    // (a) The review reproduction: the discovery slot +99, while the untouched frames derive the
    //     original slot. The market-body redaction cannot explain it.
    const slot = verifyForged(
      run.dir,
      editRecorded((r) => void (r.discovery.slot += 99)),
    );
    expect(slot.integrity.ok).toBe(true);
    expect(slot.rederivation.status).toBe("MISMATCH");
    expect(slot.rederivation.detail).toMatch(/fields redaction cannot change/);
    expect(slot).toMatchObject({ verified: false, selectionConfirmed: false });
    // Discovery strings come from unredacted frames: a body redaction cannot excuse them either.
    const logs = verifyForged(
      run.dir,
      editRecorded((r) => void (r.discovery.logs = ["Program log: forged"])),
    );
    expect(logs.rederivation.status).toBe("MISMATCH");
    expect(logs.rederivation.detail).toBe(
      "Re-derived discovery strings differ from the recorded discovery",
    );

    // (b) The transaction-derived target parts re-derive from the unredacted transaction body.
    const pool = verifyForged(
      run.dir,
      editRecorded((r) => void (r.target.poolId = "11111111111111111111111111111112")),
    );
    expect(pool.rederivation.status).toBe("MISMATCH");
    expect(pool).toMatchObject({ verified: false, selectionConfirmed: false });
    const block = verifyForged(
      run.dir,
      editRecorded((r) => void (r.target.initialization.transactionBlockTimeSec += 1)),
    );
    expect(block.rederivation.status).toBe("MISMATCH");
    const received = verifyForged(
      run.dir,
      editRecorded((r) => void (r.target.market.receivedAtMs += 1)),
    );
    expect(received.rederivation.status).toBe("MISMATCH");

    // (c) A recorded outcome that cannot follow the qualifying, unredacted transaction is not
    //     explained by the market-body redaction.
    const nonmatch = {
      recordedOutcome: "TRANSACTION_NONMATCH",
      runOutcome: "TRANSACTION_NONMATCH",
      reason: "DECODED_NONMATCH:NO_AMM_V4_INITIALIZE2",
    };
    const failed = verifyForged(run.dir, {
      [WATCH_EVIDENCE_FILES.validation]: (doc) =>
        void Object.assign(doc.result, {
          ok: false,
          outcome: nonmatch.recordedOutcome,
          reason: nonmatch.reason,
          target: null,
        }),
      [WATCH_EVIDENCE_FILES.selection]: (doc) =>
        void Object.assign(doc, { ...nonmatch, selected: false, target: null }),
      [WATCH_EVIDENCE_FILES.report]: (doc) =>
        void Object.assign(doc, {
          recordedOutcome: nonmatch.recordedOutcome,
          runOutcome: nonmatch.runOutcome,
          selected: false,
        }),
    });
    expect(failed.integrity.ok).toBe(true);
    expect(failed.rederivation.status).toBe("MISMATCH");
    expect(failed.verified).toBe(false);

    // (d) The deadline depends only on numbers and the policy context: never a redaction limit.
    const deadline = verifyForged(run.dir, {
      [WATCH_EVIDENCE_FILES.validation]: (doc) => void (doc.result.validationDeadlineAtMs -= 1),
      [WATCH_EVIDENCE_FILES.context]: (doc) => {
        doc.recordedValidationDeadlineAtMs -= 1;
        doc.recomputedValidationDeadlineAtMs -= 1;
      },
    });
    expect(deadline.rederivation).toMatchObject({
      status: "MISMATCH",
      detail: "Re-derived validation deadline differs from the recorded deadline",
    });

    // (e) Values that only the redacted market body determines remain a stated limitation.
    const indicator = verifyForged(
      run.dir,
      editRecorded((r) => void (r.target.market.informationalIndicators.liquidityUsd += 1)),
    );
    expect(indicator.rederivation.status).toBe("LIMITED_BY_REDACTION");
    expect(indicator).toMatchObject({ verified: true, selectionConfirmed: false });

    // (f) Redacted frames: the recorded discovery's numbers must agree with the sealed watch
    //     metadata, and the unredacted exchanges are still checked against the recorded result.
    const frameEnv = await captureWatch({
      script: [
        { atMs: 600, data: ACK },
        { atMs: 10_000, data: notificationFrame([`Program log: ${WSS_KEY}`]) },
      ],
    });
    const frameValidation = await validate(frameEnv, makeMockFetch(frameEnv.sched));
    const frames = seal({ watchResult: frameEnv.watchResult, validation: frameValidation });
    expect(verifyWatchEvidence(frames.dir).rederivation.status).toBe("LIMITED_BY_REDACTION");
    const frameSlot = verifyForged(
      frames.dir,
      editRecorded((r) => void (r.discovery.slot += 99)),
    );
    expect(frameSlot.rederivation.status).toBe("MISMATCH");
    expect(frameSlot.rederivation.detail).toMatch(/contradict the sealed watch metadata/);
    const framePool = verifyForged(
      frames.dir,
      editRecorded((r) => void (r.target.poolId = "11111111111111111111111111111112")),
    );
    expect(framePool.rederivation.status).toBe("MISMATCH");
    expect(framePool).toMatchObject({ verified: false, selectionConfirmed: false });

    // (g) A redaction claim cannot be invented to unlock the limitation.
    const { env, validation } = await selectedRun();
    const clean = seal({ watchResult: env.watchResult, validation });
    const claimed = verifyForged(clean.dir, {
      [WATCH_EVIDENCE_FILES.report]: (doc) =>
        void (doc.redaction.literalByFile[WATCH_EVIDENCE_FILES.validation] = 1),
    });
    expect(claimed.integrity.problems).toEqual([
      "REDACTION_CLAIM_UNSUPPORTED:validation.json",
      "REDACTION_CLAIM_MISMATCH:flags",
    ]);
  });

  it("W-11: exchange-record redaction excuses only differences in fields the derivation reads", async () => {
    // The review reproduction: the RPC key in the transaction response's allowlisted retry-after
    // header, sealed normally. Both bodies stay unredacted.
    const env = await captureWatch();
    const validation = await validate(
      env,
      makeMockFetch(env.sched, { rpcHeaders: { "retry-after": RPC_KEY } }),
    );
    expect(validation.outcome).toBe("TARGET_SELECTED");
    const run = seal({ watchResult: env.watchResult, validation });
    expect(run.result.ok).toBe(true);
    expectNoSecrets(run.dir);
    const txFile = readJson(run.dir, "exchanges/0001.json");
    expect(txFile.response.headers["retry-after"]).toBe("[REDACTED]");
    expect(txFile.response.bodyRedacted).toBe(false);
    expect(readJson(run.dir, "exchanges/0002.json").response.bodyRedacted).toBe(false);
    const report = readJson(run.dir, WATCH_EVIDENCE_FILES.report);
    expect(report.redaction.literalByFile["exchanges/0001.json"]).toBe(1);
    expect(report.redaction.bodies).toEqual([]);

    // (a) Genuine, unchanged target: the derivation reads no header, so it re-derives exactly;
    //     the conservative selection restriction still withholds confirmation.
    const genuine = verifyWatchEvidence(run.dir);
    expect(genuine.integrity.ok).toBe(true);
    expect(genuine.rederivation).toMatchObject({
      status: "REPRODUCED",
      recordedOutcome: "TARGET_SELECTED",
      rederivedOutcome: "TARGET_SELECTED",
    });
    expect(genuine.completeness.reasons).toContain("LITERAL_REDACTION:exchanges/0001.json");
    expect(genuine).toMatchObject({ verified: true, selectionConfirmed: false });

    // (b) The review reproduction: a forged pool address. The unredacted transaction body proves
    //     the original pool; a redacted header cannot explain the change.
    const pool = verifyForged(
      run.dir,
      editRecorded((r) => void (r.target.poolId = "11111111111111111111111111111112")),
    );
    expect(pool.integrity.ok).toBe(true);
    expect(pool.rederivation.status).toBe("MISMATCH");
    expect(pool.rederivation.detail).toMatch(/consumed no redacted evidence/);
    expect(pool).toMatchObject({ verified: false, selectionConfirmed: false });
    const block = verifyForged(
      run.dir,
      editRecorded((r) => void (r.target.initialization.transactionBlockTimeSec += 1)),
    );
    expect(block.rederivation.status).toBe("MISMATCH");
    const indicator = verifyForged(
      run.dir,
      editRecorded((r) => void (r.target.market.informationalIndicators.liquidityUsd += 1)),
    );
    expect(indicator.rederivation.status).toBe("MISMATCH");
    expect(indicator.verified).toBe(false);

    // (c) A redacted field the derivation does read (the market request URL) is a limitation,
    //     while every fact the unredacted transaction derives is still checked.
    const marketUrlRedacted = {
      "exchanges/0002.json": (doc: Loose) =>
        void (doc.request.url = String(doc.request.url).replace(
          String(validation.target!.mintAddress),
          "[REDACTED]",
        )),
      [WATCH_EVIDENCE_FILES.report]: (doc: Loose) =>
        void (doc.redaction.literalByFile["exchanges/0002.json"] = 1),
    };
    const urlLimited = verifyForged(run.dir, marketUrlRedacted);
    expect(urlLimited.integrity.ok).toBe(true);
    expect(urlLimited.rederivation).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      rederivedReason: "MARKET_REQUEST_NOT_FOR_DECODED_MINT",
    });
    expect(urlLimited.rederivation.detail).toMatch(/exchange 2: request\.url/);
    expect(urlLimited).toMatchObject({ verified: true, selectionConfirmed: false });
    const urlPool = verifyForged(run.dir, {
      ...marketUrlRedacted,
      ...editRecorded((r) => void (r.target.poolId = "11111111111111111111111111111112")),
    });
    expect(urlPool.rederivation.status).toBe("MISMATCH");
    expect(urlPool.rederivation.detail).toMatch(/unredacted transaction evidence/);
    expect(urlPool).toMatchObject({ verified: false, selectionConfirmed: false });
    const nonmatch = {
      recordedOutcome: "TRANSACTION_NONMATCH",
      runOutcome: "TRANSACTION_NONMATCH",
      reason: "DECODED_NONMATCH:NO_AMM_V4_INITIALIZE2",
    };
    const urlStage = verifyForged(run.dir, {
      ...marketUrlRedacted,
      [WATCH_EVIDENCE_FILES.validation]: (doc) =>
        void Object.assign(doc.result, {
          ok: false,
          outcome: nonmatch.recordedOutcome,
          reason: nonmatch.reason,
          target: null,
        }),
      [WATCH_EVIDENCE_FILES.selection]: (doc) =>
        void Object.assign(doc, { ...nonmatch, selected: false, target: null }),
      [WATCH_EVIDENCE_FILES.report]: (doc) => {
        marketUrlRedacted[WATCH_EVIDENCE_FILES.report](doc);
        Object.assign(doc, {
          recordedOutcome: nonmatch.recordedOutcome,
          runOutcome: nonmatch.runOutcome,
          selected: false,
        });
      },
    });
    expect(urlStage.integrity.ok).toBe(true);
    expect(urlStage.rederivation.status).toBe("MISMATCH");
    expect(urlStage.rederivation.detail).toMatch(/stops at the transaction stage/);
    // Both bodies are unredacted, so the whole target re-derives with the URL at its qualifying
    // value: even a market-derived value cannot be changed under a redacted request URL.
    const urlIndicator = verifyForged(run.dir, {
      ...marketUrlRedacted,
      ...editRecorded((r) => void (r.target.market.informationalIndicators.liquidityUsd += 1)),
    });
    expect(urlIndicator.rederivation.status).toBe("MISMATCH");
    expect(urlIndicator.rederivation.detail).toMatch(/at their qualifying values/);

    // (d) A redacted transaction request field the decode reads (the requested signature): the
    //     unredacted transaction body still proves the initialization.
    const paramRedacted = {
      "exchanges/0001.json": (doc: Loose) => void (doc.request.rpcParams[0] = "[REDACTED]"),
      [WATCH_EVIDENCE_FILES.report]: (doc: Loose) =>
        void (doc.redaction.literalByFile["exchanges/0001.json"] = 2),
    };
    const paramLimited = verifyForged(run.dir, paramRedacted);
    expect(paramLimited.integrity.ok).toBe(true);
    expect(paramLimited.rederivation).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      rederivedReason: "TRANSACTION_REQUEST_IDENTITY_INVALID",
    });
    expect(paramLimited.rederivation.detail).toMatch(/exchange 1: request\.rpcParams/);
    expect(paramLimited).toMatchObject({ verified: true, selectionConfirmed: false });
    const paramPool = verifyForged(run.dir, {
      ...paramRedacted,
      ...editRecorded((r) => void (r.target.poolId = "11111111111111111111111111111112")),
    });
    expect(paramPool.rederivation.status).toBe("MISMATCH");
    expect(paramPool).toMatchObject({ verified: false, selectionConfirmed: false });
    // A redacted string that cannot hold the qualifying value ("0" is not base58) means the
    // original request could not have qualified either.
    const paramImpossible = verifyForged(run.dir, {
      ...paramRedacted,
      "exchanges/0001.json": (doc: Loose) => void (doc.request.rpcParams[0] = "0[REDACTED]"),
    });
    expect(paramImpossible.rederivation.status).toBe("MISMATCH");
    // Markers without a literal-redaction claim for that file are not redaction at all.
    const unclaimed = verifyForged(run.dir, {
      "exchanges/0002.json": marketUrlRedacted["exchanges/0002.json"],
    });
    expect(unclaimed.integrity.ok).toBe(true);
    expect(unclaimed.rederivation.status).toBe("MISMATCH");
    // A redacted JSON-RPC id is a string, but the sealed body answers a numeric id: the original
    // request could not have qualified, so a recorded target is a contradiction.
    const idRedacted = verifyForged(run.dir, {
      "exchanges/0001.json": (doc: Loose) => void (doc.jsonRpcId = "[REDACTED]"),
      [WATCH_EVIDENCE_FILES.report]: (doc: Loose) =>
        void (doc.redaction.literalByFile["exchanges/0001.json"] = 2),
    });
    expect(idRedacted.integrity.ok).toBe(true);
    expect(idRedacted.rederivation.status).toBe("MISMATCH");
    expect(idRedacted.rederivation.detail).toMatch(/does not qualify/);
  });
  it("W-12: cancellation after a completed validation is sealed at RUN, keeps the evidence and is never confirmed", async () => {
    const cancelledRun: WatchRunTerminalCause = {
      code: "OPERATOR_CANCELLED",
      stage: "RUN",
      detail: "Operator cancellation after validation finished, before sealing",
    };
    // The minimal extension: RUN-stage cancellation after capture, with or without a finished
    // validation; every other combination stays inconsistent.
    const captured = "NOTIFICATION_CAPTURED";
    expect(terminalCauseProblem(cancelledRun, captured, "TARGET_SELECTED")).toBeNull();
    expect(terminalCauseProblem(cancelledRun, captured, "MARKET_NONMATCH")).toBeNull();
    expect(terminalCauseProblem(cancelledRun, captured, null)).toBeNull();
    expect(terminalCauseProblem(cancelledRun, captured, "OPERATOR_CANCELLED")).toBe(
      "CANCELLATION_CAUSE_INCONSISTENT",
    );
    expect(terminalCauseProblem(cancelledRun, "NO_QUALIFYING_NOTIFICATION_OBSERVED", null)).toBe(
      "CANCELLATION_CAUSE_INCONSISTENT",
    );
    expect(terminalCauseProblem(cancelledRun, "OPERATOR_CANCELLED", null)).toBe(
      "CANCELLATION_CAUSE_INCONSISTENT",
    );
    expect(
      terminalCauseProblem({ ...cancelledRun, stage: "WATCH" }, captured, "TARGET_SELECTED"),
    ).toBe("CANCELLATION_CAUSE_INCONSISTENT");
    expect(
      terminalCauseProblem({ ...cancelledRun, stage: "VALIDATION" }, captured, "TARGET_SELECTED"),
    ).toBe("CANCELLATION_CAUSE_INCONSISTENT");
    expect(terminalCauseProblem(COMPLETED, captured, "OPERATOR_CANCELLED")).toBe(
      "CANCELLATION_NOT_PRESERVED",
    );

    // A completed, selected validation sealed under a RUN-stage cancellation.
    const { env, validation } = await selectedRun();
    const { result, dir } = seal({
      watchResult: env.watchResult,
      validation,
      terminalCause: cancelledRun,
    });
    expect(result).toMatchObject({
      ok: true,
      runCause: cancelledRun,
      recordedOutcome: "TARGET_SELECTED",
    });
    expect(readJson(dir, WATCH_EVIDENCE_FILES.selection)).toMatchObject({
      selected: false,
      recordedOutcome: "TARGET_SELECTED",
      runOutcome: "OPERATOR_CANCELLED",
      terminalCause: cancelledRun,
    });
    // The usable completed evidence is retained unchanged...
    expect(readJson(dir, WATCH_EVIDENCE_FILES.validation).result).toMatchObject({
      outcome: "TARGET_SELECTED",
      target: validation.target,
    });
    expect(readJson(dir, "exchanges/0001.json").purpose).toBe("PRECHECK_TRANSACTION");
    expect(readJson(dir, "exchanges/0002.json").purpose).toBe("PRECHECK_MARKET");
    // ...re-derives exactly, and is still never confirmed or released.
    const v = verifyWatchEvidence(dir);
    expect(v).toMatchObject({
      integrity: { ok: true, problems: [] },
      completeness: {
        sufficientForSelection: false,
        reasons: ["TERMINAL_CAUSE:OPERATOR_CANCELLED"],
      },
      rederivation: { status: "REPRODUCED" },
      runOutcome: "OPERATOR_CANCELLED",
      recordedOutcome: "TARGET_SELECTED",
      verified: true,
      selectionConfirmed: false,
      confirmedTarget: null,
    });
    expect(v.terminalCause).toEqual(cancelledRun);

    // Strict consistency is retained at sealing: a cancelled validation keeps its own stage.
    const cancelledValidation: WatchCandidateValidationResult = {
      ...validation,
      ok: false,
      outcome: "OPERATOR_CANCELLED",
      reason: "OPERATOR_CANCELLED: INTERRUPTED_AFTER_RESPONSE",
      target: null,
    };
    const wrongStage = seal({
      watchResult: env.watchResult,
      validation: cancelledValidation,
      terminalCause: cancelledRun,
    });
    expect(wrongStage.result).toMatchObject({
      ok: false,
      status: "SEAL_INPUT_INVALID",
      reason: expect.stringContaining("CANCELLATION_CAUSE_INCONSISTENT"),
    });
    expect(existsSync(wrongStage.dir)).toBe(false);

    // Relabelling the sealed cancellation as completion (consistent hashes) is caught by the
    // selection and report consistency checks unless every copy is forged.
    const relabelled = copyRun(dir, "cancelled-relabelled");
    reforge(relabelled, {
      [WATCH_EVIDENCE_FILES.selection]: (doc) => {
        doc.selected = true;
      },
    });
    const vr = verifyWatchEvidence(relabelled);
    expect(vr.integrity.ok).toBe(false);
    expect(vr).toMatchObject({ selectionConfirmed: false, confirmedTarget: null });
  });
});

// ---------------------------------------------------------------------------------------------
// Reviewed watch policies: each sealed run is bound to (and verified under) its own policy
// ---------------------------------------------------------------------------------------------

describe("fresh AMM v4 watch evidence: policy binding (15 min and 4 h)", () => {
  const LATE_AT_MS = 14_399_000;
  const SHIFT = LATE_AT_MS - 10_000;
  const FOUR_HOUR = Object.freeze({ watchPolicy: FOUR_HOUR_REVIEWED_WATCH_POLICY });
  const PLAN_4H = buildWatchPlan("data/research/prechecks/watch-run-4h", "LIVE", "4h");
  const PLAN_15M = buildWatchPlan("data/research/prechecks/watch-run-15m", "LIVE", "15m");

  /** A genuine four-hour run whose notification arrives 14,399 s after watch start. */
  async function lateFourHourRun() {
    const env = await captureWatch({
      script: [
        { atMs: 600, data: ACK },
        { atMs: LATE_AT_MS, data: notificationFrame() },
      ],
      limits: FOUR_HOUR_CREATION_WATCH_LIMITS,
    });
    const validation = await validate(
      env,
      makeMockFetch(env.sched, {
        chainShiftMs: SHIFT,
        marketResponse: marketResponse(START_MS + SHIFT - 300_000),
      }),
      { watchPolicy: FOUR_HOUR_REVIEWED_WATCH_POLICY },
    );
    expect(validation.outcome).toBe("TARGET_SELECTED");
    return { env, validation };
  }
  const seal4h = (env: Env, validation: WatchCandidateValidationResult | null, over = {}) =>
    seal({
      watchResult: env.watchResult,
      validation,
      plan: PLAN_4H,
      policyContext: FOUR_HOUR,
      clock: () => START_MS + LATE_AT_MS + 60_000,
      ...over,
    });

  it("W-13: a four-hour run seals its policy and verifies under it (selected and quiet)", async () => {
    const { env, validation } = await lateFourHourRun();
    const { result, dir } = seal4h(env, validation);
    expect(result).toMatchObject({
      ok: true,
      status: "SEALED",
      recordedOutcome: "TARGET_SELECTED",
    });
    expect(readJson(dir, WATCH_EVIDENCE_FILES.context).reviewedWatchPolicy).toEqual(
      FOUR_HOUR_REVIEWED_WATCH_POLICY,
    );
    expect(readJson(dir, WATCH_EVIDENCE_FILES.watchObservations).reviewedWatchPolicy).toEqual(
      FOUR_HOUR_REVIEWED_WATCH_POLICY,
    );
    expect(readJson(dir, "plan.json").policy.id).toBe("AMM_V4_WATCH_4H_V1");
    expect(readJson(dir, WATCH_EVIDENCE_FILES.context).recomputedValidationDeadlineAtMs).toBe(
      START_MS + LATE_AT_MS + 30_000,
    );
    const v = verifyWatchEvidence(dir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v).toMatchObject({ verified: true, selectionConfirmed: true });
    expect(v.rederivation.status).toBe("REPRODUCED");

    // A quiet four hours (no notification) seals truthfully and is not eligible for selection.
    const quiet = await captureWatch({
      script: [{ atMs: 600, data: ACK }],
      limits: FOUR_HOUR_CREATION_WATCH_LIMITS,
    });
    expect(quiet.watchResult.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(quiet.watchResult.observations.durationMs).toBe(14_400_000);
    const q = seal4h(quiet, null, {
      terminalCause: { code: "WATCH_ENDED_WITHOUT_CAPTURE", stage: "WATCH", detail: null },
    });
    expect(q.result).toMatchObject({ ok: true, status: "SEALED" });
    const qv = verifyWatchEvidence(q.dir);
    expect(qv.integrity).toEqual({ ok: true, problems: [] });
    expect(qv).toMatchObject({
      verified: true,
      selectionConfirmed: false,
      runOutcome: "WATCH_ENDED_WITHOUT_CAPTURE",
    });
    expect(qv.rederivation.status).toBe("NOT_ELIGIBLE");

    // The original policy still seals its original record (unchanged for Watches 01-03 and new runs).
    const short = await selectedRun();
    const s15 = seal({
      watchResult: short.env.watchResult,
      validation: short.validation,
      plan: PLAN_15M,
    });
    expect(readJson(s15.dir, WATCH_EVIDENCE_FILES.context).reviewedWatchPolicy).toEqual(
      REVIEWED_WATCH_POLICY,
    );
    expect(verifyWatchEvidence(s15.dir)).toMatchObject({
      verified: true,
      selectionConfirmed: true,
    });
  });

  it("W-14: sealing refuses an unreviewed policy, a contradicting plan or the wrong policy for the evidence", async () => {
    const { env, validation } = await lateFourHourRun();
    const unreviewed = seal4h(env, validation, {
      policyContext: {
        watchPolicy: { ...FOUR_HOUR_REVIEWED_WATCH_POLICY, watchCeilingMs: 86_400_000 },
      },
    });
    expect(unreviewed.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    expect(JSON.stringify(unreviewed.result)).toContain("WATCH_POLICY_NOT_REVIEWED");
    expect(existsSync(unreviewed.dir)).toBe(false);

    const wrongPlan = seal4h(env, validation, { plan: PLAN_15M });
    expect(wrongPlan.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    expect(JSON.stringify(wrongPlan.result)).toContain("PLAN_POLICY_MISMATCH");
    expect(existsSync(wrongPlan.dir)).toBe(false);

    // The four-hour evidence under the original policy: the recorded deadline does not reproduce.
    const asOriginal = seal4h(env, validation, { plan: PLAN_15M, policyContext: {} });
    expect(asOriginal.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    expect(JSON.stringify(asOriginal.result)).toContain(
      "POLICY_CONTEXT_DOES_NOT_MATCH_RECORDED_DEADLINE",
    );
    expect(existsSync(asOriginal.dir)).toBe(false);
  });

  /** Records the re-forged plan's digest in the report and manifest, then verifies. */
  const withPlanDigest = (d: string) => {
    const digest = sha256(readFileSync(path.join(d, "plan.json")));
    reforge(d, { [WATCH_EVIDENCE_FILES.report]: (r) => (r.planDigestSha256 = digest) });
    editManifest(d, (m) => (m.planDigestSha256 = digest));
    return verifyWatchEvidence(d);
  };

  it("W-15: verification binds the run to its sealed record; a changed record cannot widen or narrow it", async () => {
    const { env, validation } = await lateFourHourRun();
    const { dir } = seal4h(env, validation);
    const original = REVIEWED_WATCH_POLICY as unknown as Loose;
    const invented = { ...FOUR_HOUR_REVIEWED_WATCH_POLICY, watchCeilingMs: 86_400_000 };

    // The context alone changed: it disagrees with the observations (and the plan).
    const contextOnly = verifyForged(dir, {
      [WATCH_EVIDENCE_FILES.context]: (c) => (c.reviewedWatchPolicy = original),
    });
    expect(contextOnly.integrity.ok).toBe(false);
    expect(contextOnly.integrity.problems).toContain("OBSERVATIONS_POLICY_MISMATCH");
    expect(contextOnly.integrity.problems).toContain("PLAN_POLICY_MISMATCH");

    // The observations alone changed.
    const observationsOnly = verifyForged(dir, {
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) => (w.reviewedWatchPolicy = original),
    });
    expect(observationsOnly.integrity.problems).toEqual(["OBSERVATIONS_POLICY_MISMATCH"]);

    // An invented policy recorded consistently is not a reviewed policy.
    const inventedBoth = verifyForged(dir, {
      [WATCH_EVIDENCE_FILES.context]: (c) => (c.reviewedWatchPolicy = invented),
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) => (w.reviewedWatchPolicy = invented),
    });
    expect(inventedBoth.integrity.problems).toContain("CONTEXT_POLICY_MISMATCH");

    // Both records changed to the original policy: the four-hour plan contradicts them, and so
    // does the four-hour history (its ceiling, duration, pings and control frames).
    const historyOutside15m = [
      "WATCH_OUTSIDE_POLICY:WATCH_STARTED_CEILING_MISMATCH",
      "WATCH_OUTSIDE_POLICY:DURATION_EXCEEDS_CEILING",
      "WATCH_OUTSIDE_POLICY:CLIENT_PINGS_EXCEED_LIMIT",
      "WATCH_OUTSIDE_POLICY:CONTROL_FRAMES_EXCEED_LIMIT",
    ];
    const bothRecords = verifyForged(dir, {
      [WATCH_EVIDENCE_FILES.context]: (c) => (c.reviewedWatchPolicy = original),
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) => (w.reviewedWatchPolicy = original),
    });
    expect(bothRecords.integrity.problems).toEqual(["PLAN_POLICY_MISMATCH", ...historyOutside15m]);

    // Everything re-forged consistently to the original policy (records, plan, digests): the
    // sealed history itself cannot have come from the original collector, so integrity fails
    // before any re-derivation.
    const full = copyRun(dir, "forged-full-policy");
    reforge(full, {
      [WATCH_EVIDENCE_FILES.context]: (c) => (c.reviewedWatchPolicy = original),
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) => (w.reviewedWatchPolicy = original),
      "plan.json": (p) => (p.policy = JSON.parse(JSON.stringify(PLAN_15M.policy))),
    });
    const fv = withPlanDigest(full);
    expect(fv.integrity).toEqual({ ok: false, problems: historyOutside15m });
    expect(fv.rederivation.status).toBe("NOT_ATTEMPTED");
    expect(fv).toMatchObject({ verified: false, selectionConfirmed: false });

    // A short (15-minute) run re-forged to claim the four-hour policy: the plan contradicts it, and
    // so does the history's recorded ceiling.
    const short = await selectedRun();
    const s15 = seal({
      watchResult: short.env.watchResult,
      validation: short.validation,
      plan: PLAN_15M,
    });
    const claim4h = verifyForged(s15.dir, {
      [WATCH_EVIDENCE_FILES.context]: (c) =>
        (c.reviewedWatchPolicy = { ...FOUR_HOUR_REVIEWED_WATCH_POLICY }),
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) =>
        (w.reviewedWatchPolicy = { ...FOUR_HOUR_REVIEWED_WATCH_POLICY }),
    });
    expect(claim4h.integrity.problems).toEqual([
      "PLAN_POLICY_MISMATCH",
      "WATCH_OUTSIDE_POLICY:WATCH_STARTED_CEILING_MISMATCH",
    ]);
  });

  // Reviewer findings on 1b24d80 (each reproduced a false pass with recomputed digests).
  const ENDED: WatchRunTerminalCause = {
    code: "WATCH_ENDED_WITHOUT_CAPTURE",
    stage: "WATCH",
    detail: null,
  };
  const clone = (v: unknown): Loose => JSON.parse(JSON.stringify(v));
  let relabels = 0;
  /**
   * A consistent re-forgery: both policy records, the plan's stated policy (or none) and every
   * digest, as a forger with write access would produce it.
   */
  const relabel = (
    dir: string,
    record: unknown,
    planPolicy: unknown,
    more: Record<string, (doc: Loose) => void> = {},
  ) => {
    const d = copyRun(dir, `relabel-${++relabels}`);
    reforge(d, {
      [WATCH_EVIDENCE_FILES.context]: (c) => (c.reviewedWatchPolicy = clone(record)),
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) => (w.reviewedWatchPolicy = clone(record)),
      "plan.json": (p) => {
        if (planPolicy === undefined) delete p.policy;
        else p.policy = clone(planPolicy);
      },
      ...more,
    });
    return withPlanDigest(d);
  };
  /** Only the plan's stated policy changes (the records keep the sealed policy). */
  const editPlanPolicy = (dir: string, edit: (policy: Loose, plan: Loose) => void) => {
    const d = copyRun(dir, `plan-edit-${++relabels}`);
    reforge(d, { "plan.json": (p) => edit(p.policy, p) });
    return withPlanDigest(d);
  };
  const outsidePolicy = (v: { integrity: { problems: readonly string[] } }) =>
    v.integrity.problems
      .filter((p) => p.startsWith("WATCH_OUTSIDE_POLICY:"))
      .map((p) => p.slice("WATCH_OUTSIDE_POLICY:".length));
  const failsClosed = (v: ReturnType<typeof verifyWatchEvidence>) => {
    expect(v.integrity.ok).toBe(false);
    expect(v).toMatchObject({
      verified: false,
      selectionConfirmed: false,
      confirmedTarget: null,
      rederivation: { status: "NOT_ATTEMPTED" },
    });
  };

  it("W-16: a quiet or disconnected run relabelled to the other policy fails integrity before any NOT_ELIGIBLE answer", async () => {
    const record15 = REVIEWED_WATCH_POLICY;
    const record4h = FOUR_HOUR_REVIEWED_WATCH_POLICY;

    // A quiet four hours (719 pings, 14,400 s) relabelled as fifteen minutes.
    const quiet4h = await captureWatch({
      script: [{ atMs: 600, data: ACK }],
      limits: FOUR_HOUR_CREATION_WATCH_LIMITS,
    });
    expect(quiet4h.watchResult.observations.clientPingsSentCount).toBe(719);
    const q4 = seal4h(quiet4h, null, { terminalCause: ENDED });
    expect(verifyWatchEvidence(q4.dir)).toMatchObject({
      integrity: { ok: true, problems: [] },
      rederivation: { status: "NOT_ELIGIBLE" },
    });
    for (const planPolicy of [PLAN_15M.policy, undefined]) {
      const v = relabel(q4.dir, record15, planPolicy);
      failsClosed(v);
      expect(v.integrity.problems.every((p) => p.startsWith("WATCH_OUTSIDE_POLICY:"))).toBe(true);
      expect(outsidePolicy(v)).toEqual(
        expect.arrayContaining([
          "WATCH_STARTED_CEILING_MISMATCH",
          "DURATION_EXCEEDS_CEILING",
          "CLIENT_PINGS_EXCEED_LIMIT",
          "CONTROL_FRAMES_EXCEED_LIMIT",
        ]),
      );
    }
    // Also with the start event's ceiling rewritten, and with the duration rewritten to 900 s:
    // the counters and the keepalive history still contradict fifteen minutes.
    const startEdited = relabel(q4.dir, record15, PLAN_15M.policy, {
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) => {
        w.reviewedWatchPolicy = clone(record15);
        w.watchResult.observations.events[0].details.watchCeilingMs = 900_000;
      },
    });
    failsClosed(startEdited);
    expect(outsidePolicy(startEdited)).not.toContain("WATCH_STARTED_CEILING_MISMATCH");
    expect(outsidePolicy(startEdited)).toEqual(
      expect.arrayContaining(["DURATION_EXCEEDS_CEILING", "CLIENT_PINGS_EXCEED_LIMIT"]),
    );
    const shortened = relabel(q4.dir, record15, PLAN_15M.policy, {
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) => {
        w.reviewedWatchPolicy = clone(record15);
        const o = w.watchResult.observations;
        o.events[0].details.watchCeilingMs = 900_000;
        o.endedAtMs = o.startedAtMs + 900_000;
        o.durationMs = 900_000;
        for (const e of o.events)
          if (e.type === "WATCH_TERMINATED") e.details.endedAtMs = o.endedAtMs;
      },
    });
    failsClosed(shortened);
    expect(outsidePolicy(shortened)).not.toContain("DURATION_EXCEEDS_CEILING");
    expect(outsidePolicy(shortened)).toEqual(
      expect.arrayContaining(["CLIENT_PINGS_EXCEED_LIMIT", "EVENT_AFTER_TERMINATION"]),
    );

    // A four-hour watch the provider dropped at 3 h 0 min 5 s (540 pings), relabelled.
    const dropped4h = await captureWatch({
      script: [{ atMs: 600, data: ACK }],
      limits: FOUR_HOUR_CREATION_WATCH_LIMITS,
      dropAtMs: 3 * 3_600_000 + 5_000,
    });
    expect(dropped4h.watchResult).toMatchObject({ status: "TRANSPORT_CLOSED" });
    expect(dropped4h.watchResult.observations.clientPingsSentCount).toBe(540);
    const d4 = seal4h(dropped4h, null, { terminalCause: ENDED });
    expect(verifyWatchEvidence(d4.dir).integrity).toEqual({ ok: true, problems: [] });
    const d4as15 = relabel(d4.dir, record15, PLAN_15M.policy);
    failsClosed(d4as15);
    expect(outsidePolicy(d4as15)).toEqual(
      expect.arrayContaining([
        "WATCH_STARTED_CEILING_MISMATCH",
        "DURATION_EXCEEDS_CEILING",
        "CLIENT_PINGS_EXCEED_LIMIT",
      ]),
    );

    // The reverse: fifteen quiet minutes (or a drop at 600 s) cannot claim the four-hour policy.
    const quiet15 = await captureWatch({ script: [{ atMs: 600, data: ACK }] });
    const q15 = seal({ watchResult: quiet15.watchResult, plan: PLAN_15M, terminalCause: ENDED });
    expect(verifyWatchEvidence(q15.dir).integrity).toEqual({ ok: true, problems: [] });
    const q15as4h = relabel(q15.dir, record4h, PLAN_4H.policy);
    failsClosed(q15as4h);
    expect(outsidePolicy(q15as4h)).toEqual(
      expect.arrayContaining(["WATCH_STARTED_CEILING_MISMATCH", "CEILING_NOT_REACHED"]),
    );
    const dropped15 = await captureWatch({ script: [{ atMs: 600, data: ACK }], dropAtMs: 600_000 });
    const d15 = seal({ watchResult: dropped15.watchResult, plan: PLAN_15M, terminalCause: ENDED });
    expect(verifyWatchEvidence(d15.dir).integrity).toEqual({ ok: true, problems: [] });
    const d15as4h = relabel(d15.dir, record4h, PLAN_4H.policy);
    failsClosed(d15as4h);
    expect(outsidePolicy(d15as4h)).toEqual(["WATCH_STARTED_CEILING_MISMATCH"]);
  });

  it("W-17: a four-hour plan that claims extra connections, reads or any other policy change is refused", async () => {
    const { env, validation } = await lateFourHourRun();
    const { dir } = seal4h(env, validation);

    const connections = editPlanPolicy(dir, (p) => (p.webSocket.connections = 2));
    failsClosed(connections);
    expect(connections.integrity.problems).toEqual(["PLAN_POLICY_MISMATCH"]);
    const reads = editPlanPolicy(dir, (p) => (p.validation.transactionRetrievals = 2));
    failsClosed(reads);
    expect(reads.integrity.problems).toEqual(["PLAN_POLICY_MISMATCH"]);

    // Every stated field is bound, not only the limits and the backstop.
    const leaves: string[][] = [];
    const walk = (v: unknown, at: string[]) => {
      if (v !== null && typeof v === "object") {
        for (const [k, c] of Object.entries(v)) walk(c, [...at, k]);
      } else leaves.push(at);
    };
    walk(PLAN_4H.policy, []);
    expect(leaves.length).toBeGreaterThan(25);
    for (const leaf of leaves) {
      const v = editPlanPolicy(dir, (p) => {
        let o = p;
        for (const k of leaf.slice(0, -1)) o = o[k];
        const k = leaf[leaf.length - 1]!;
        o[k] = typeof o[k] === "number" ? o[k] + 1 : `${String(o[k])}x`;
      });
      expect(v.integrity.problems, leaf.join(".")).toEqual(["PLAN_POLICY_MISMATCH"]);
    }
    // An added field is a change too.
    const added = editPlanPolicy(dir, (p) => (p.webSocket.fallbackConnections = 1));
    expect(added.integrity.problems).toEqual(["PLAN_POLICY_MISMATCH"]);

    // Sealing refuses the same plans before anything is written.
    for (const edit of [
      (p: Loose) => (p.policy.webSocket.connections = 2),
      (p: Loose) => (p.policy.validation.transactionRetrievals = 2),
    ]) {
      const plan = clone(PLAN_4H);
      edit(plan);
      const r = seal4h(env, validation, { plan });
      expect(r.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
      expect(JSON.stringify(r.result)).toContain("PLAN_POLICY_MISMATCH");
      expect(existsSync(r.dir)).toBe(false);
    }

    // A plan that states the original policy must state all of it as well.
    const short = await selectedRun();
    const s15 = seal({
      watchResult: short.env.watchResult,
      validation: short.validation,
      plan: PLAN_15M,
    });
    const extra15 = editPlanPolicy(s15.dir, (p) => (p.webSocket.connections = 2));
    failsClosed(extra15);
    expect(extra15.integrity.problems).toEqual(["PLAN_POLICY_MISMATCH"]);
  });

  it("W-18: four-hour evidence must state its full policy; removing it is refused", async () => {
    const { env, validation } = await lateFourHourRun();
    const { dir } = seal4h(env, validation);

    const removed = editPlanPolicy(dir, (_p, plan) => delete plan.policy);
    failsClosed(removed);
    expect(removed.integrity.problems).toEqual(["PLAN_POLICY_MISMATCH"]);
    const emptied = editPlanPolicy(dir, (_p, plan) => (plan.policy = {}));
    expect(emptied.integrity.problems).toEqual(["PLAN_POLICY_MISMATCH"]);

    const plan = clone(PLAN_4H);
    delete plan.policy;
    const r = seal4h(env, validation, { plan });
    expect(r.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    expect(JSON.stringify(r.result)).toContain("PLAN_POLICY_MISMATCH");
    expect(existsSync(r.dir)).toBe(false);

    // Unchanged for the original policy: a synthetic plan that states no policy still seals and
    // verifies (the watch CLI's plans always state the full policy).
    const short = await selectedRun();
    const s15 = seal({ watchResult: short.env.watchResult, validation: short.validation });
    expect(verifyWatchEvidence(s15.dir)).toMatchObject({
      integrity: { ok: true, problems: [] },
      verified: true,
      selectionConfirmed: true,
    });
  });

  // -------------------------------------------------------------------------------------------
  // The one-reconnect policy (AMM_V4_WATCH_4H_R1_V1, `--policy 4h-r1`)
  // -------------------------------------------------------------------------------------------

  const CEILING = 14_400_000;
  const R1 = Object.freeze({ watchPolicy: FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY });
  const PLAN_R1 = buildWatchPlan("data/research/prechecks/watch-run-4h-r1", "LIVE", "4h-r1");
  const ACK_2 = JSON.stringify({ jsonrpc: "2.0", id: 2, result: 42 });
  type Step = {
    atMs: number;
    on: 1 | 2;
    /** "none": nothing happens (only `before` runs, ahead of timers due at the same time). */
    act: "open" | "drop" | "message" | "none";
    data?: string;
    code?: number;
    /** Runs in the same scheduler callback, right before the action. */
    before?: () => void;
  };

  /** A one-reconnect watch with two scripted transports (each answers its own pings). */
  async function captureReconnectWatch(
    script: readonly Step[],
    o: {
      clock?: (sched: VirtualScheduler) => () => number;
      /** An error the factory throws on the given call. */
      factoryError?: (call: number) => Error | undefined;
      /** An error the given connection's send throws (the frame is then not sent). */
      sendError?: (connection: number) => Error | undefined;
    } = {},
  ) {
    const sched = new VirtualScheduler(START_MS);
    const transports = [new ScriptedTransport(), new ScriptedTransport()];
    /** When the factory and each send were actually called (virtual time, not a clock read). */
    const factoryAt: number[] = [];
    const sends: { connection: number; atMs: number; data: string; failed: boolean }[] = [];
    let calls = 0;
    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://synthetic.invalid/watch",
      clock: o.clock ? o.clock(sched) : () => sched.now,
      timers: {
        setTimeout: (fn: () => void, ms: number) => sched.add(fn, ms, "harness"),
        clearTimeout: (h: unknown) => sched.clear(h),
      },
      transportFactory: () => {
        const connection = ++calls;
        factoryAt.push(sched.now);
        const err = o.factoryError?.(connection);
        if (err !== undefined) throw err;
        const t = transports[connection - 1]!;
        const send = t.send.bind(t);
        t.send = (data: string) => {
          const failure = o.sendError?.(connection);
          sends.push({ connection, atMs: sched.now, data, failed: failure !== undefined });
          if (failure !== undefined) throw failure;
          send(data);
        };
        return t;
      },
      limits: FOUR_HOUR_RECONNECT_WATCH_LIMITS,
    });
    const running = watch.start();
    for (const s of script) {
      sched.at(START_MS + s.atMs, () => {
        const t = transports[s.on - 1]!;
        s.before?.();
        if (s.act === "open") t.open();
        else if (s.act === "drop") t.drop(s.code, s.data);
        else if (s.act === "message") t.message(s.data!);
      });
    }
    const watchResult = await drive(sched, running);
    const timers = {
      setTimeout: (fn: () => void, ms: number) => sched.add(fn, ms, "provider"),
      clearTimeout: (h: unknown) => sched.clear(h),
    };
    return { sched, timers, watchResult, factoryAt, sends, calls: () => calls };
  }
  type ReconnectEnv = Awaited<ReturnType<typeof captureReconnectWatch>>;
  /**
   * The factory and transport were called exactly when the sealed evidence says: each factory call
   * at its attempt, each subscribe send at its frame and (when it succeeded) its dispatch; all of
   * them strictly before the cutoff.
   */
  const callsMatchEvidence = (env: ReconnectEnv) => {
    const o = env.watchResult.observations;
    expect(env.factoryAt).toEqual(
      o.events.filter((e) => e.type === "CONNECTION_ATTEMPT").map((e) => e.timestampMs),
    );
    for (const c of [1, 2]) {
      const sent = env.sends.filter((x) => x.connection === c);
      expect(
        o.applicationFrames
          .filter((fr) => fr.connection === c && fr.direction === "OUTGOING")
          .map((fr) => [fr.timestampMs, fr.payload]),
      ).toEqual(sent.map((x) => [x.atMs, x.data]));
      expect(
        o.events
          .filter((e) => e.type === "SUBSCRIBE_DISPATCHED" && e.details?.connection === c)
          .map((e) => e.timestampMs),
      ).toEqual(sent.filter((x) => !x.failed).map((x) => x.atMs));
    }
    for (const t of [...env.factoryAt, ...env.sends.map((x) => x.atMs)]) {
      expect(t).toBeLessThan(START_MS + CEILING);
    }
  };
  /** Watch 04's first connection (ack +600 ms), dropped at +399,855 ms; reconnected after 1 s. */
  const RECOVERED: readonly Step[] = [
    { atMs: 0, on: 1, act: "open" },
    { atMs: 600, on: 1, act: "message", data: ACK },
    { atMs: 399_855, on: 1, act: "drop" },
    { atMs: 400_975, on: 2, act: "open" },
    { atMs: 401_155, on: 2, act: "message", data: ACK_2 },
  ];
  const sealR1 = (
    env: { watchResult: SealWatchEvidenceInput["watchResult"] },
    validation: WatchCandidateValidationResult | null,
    over: Partial<SealWatchEvidenceInput> = {},
  ) =>
    seal({
      watchResult: env.watchResult,
      validation,
      plan: PLAN_R1,
      policyContext: R1,
      terminalCause: ENDED,
      clock: () => START_MS + CEILING + 60_000,
      ...over,
    });

  it("RV-01: a reconnected quiet four hours seals under 4h-r1, states its gap and verifies with integrity OK, not confirmed", async () => {
    const env = await captureReconnectWatch(RECOVERED);
    expect(env.calls()).toBe(2);
    expect(env.watchResult.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(env.watchResult.observations.reconnectsUsed).toBe(1);
    const { result, dir } = sealR1(env, null);
    expect(result).toMatchObject({ ok: true, status: "SEALED" });
    expect(readJson(dir, WATCH_EVIDENCE_FILES.context).reviewedWatchPolicy).toEqual(
      FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY,
    );
    expect(readJson(dir, "plan.json").policy.id).toBe("AMM_V4_WATCH_4H_R1_V1");
    expect(readJson(dir, "plan.json").policy.webSocket).toMatchObject({
      connections: 2,
      maxActiveConnections: 1,
      subscriptions: 2,
      maxActiveSubscriptions: 1,
      reconnects: 1,
      reconnectTrigger: "PEER_CLOSE_AFTER_ACK",
      reconnectDelayMs: 1_000,
      retries: 0,
    });
    expect(readJson(dir, WATCH_EVIDENCE_FILES.report).reconnect).toEqual({
      reconnectsUsed: 1,
      disconnectedMs: 1_300,
      subscribedMs: CEILING - 600 - 1_300,
      watchMs: CEILING,
    });
    const v = verifyWatchEvidence(dir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v).toMatchObject({
      verified: true,
      selectionConfirmed: false,
      runOutcome: "WATCH_ENDED_WITHOUT_CAPTURE",
    });
    expect(v.rederivation.status).toBe("NOT_ELIGIBLE");
  });

  it("RV-02: honest unsuccessful reconnect runs verify with integrity OK and selection unconfirmed", async () => {
    const runs: Record<string, readonly Step[]> = {
      // The replacement is lost too (terminal TRANSPORT_CLOSED).
      secondLoss: [...RECOVERED, { atMs: 3_600_000, on: 2, act: "drop" }],
      // The ceiling falls inside the 1,000 ms delay.
      endedInGap: [
        { atMs: 0, on: 1, act: "open" },
        { atMs: 600, on: 1, act: "message", data: ACK },
        { atMs: CEILING - 500, on: 1, act: "drop" },
      ],
      // The replacement never opens and is lost before it does.
      closedBeforeOpen: [
        { atMs: 0, on: 1, act: "open" },
        { atMs: 600, on: 1, act: "message", data: ACK },
        { atMs: 399_855, on: 1, act: "drop" },
        { atMs: 401_355, on: 2, act: "drop" },
      ],
      // The replacement's request 2 is rejected before any acknowledgement.
      rejected: [
        ...RECOVERED.slice(0, 4),
        {
          atMs: 401_155,
          on: 2,
          act: "message",
          data: JSON.stringify({ jsonrpc: "2.0", id: 2, error: { code: -32602, message: "x" } }),
        },
      ],
      // The replacement is never acknowledged within 5,000 ms of its attempt.
      ackTimeout: RECOVERED.slice(0, 4),
    };
    const expected: Record<string, string> = {
      secondLoss: "TRANSPORT_CLOSED",
      endedInGap: "NO_QUALIFYING_NOTIFICATION_OBSERVED",
      closedBeforeOpen: "TRANSPORT_CLOSED",
      rejected: "SUBSCRIBE_REJECTED",
      ackTimeout: "SUBSCRIBE_ACK_TIMEOUT",
    };
    for (const [name, script] of Object.entries(runs)) {
      const env = await captureReconnectWatch(script);
      expect(env.watchResult.status, name).toBe(expected[name]);
      const { result, dir } = sealR1(env, null, { runName: `r1-${name}` });
      expect(result, name).toMatchObject({ ok: true, status: "SEALED" });
      const v = verifyWatchEvidence(dir);
      expect(v.integrity, name).toEqual({ ok: true, problems: [] });
      expect(v, name).toMatchObject({ verified: true, selectionConfirmed: false });
      expect(v.rederivation.status, name).toBe("NOT_ELIGIBLE");
    }
  });

  it("RV-03: a capture on the replacement (reused subscription id) is validated, sealed and confirmed", async () => {
    const at = 3_600_000;
    const shift = at - 10_000;
    const env = await captureReconnectWatch([
      ...RECOVERED,
      { atMs: at, on: 2, act: "message", data: notificationFrame() },
    ]);
    expect(env.watchResult.status).toBe("NOTIFICATION_CAPTURED");
    const validation = await validate(
      env,
      makeMockFetch(env.sched, {
        chainShiftMs: shift,
        marketResponse: marketResponse(START_MS + shift - 300_000),
      }),
      { watchPolicy: FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY },
    );
    expect(validation.outcome).toBe("TARGET_SELECTED");
    const { result, dir } = sealR1(env, validation, {
      terminalCause: COMPLETED,
      clock: () => START_MS + at + 60_000,
    });
    expect(result).toMatchObject({
      ok: true,
      status: "SEALED",
      recordedOutcome: "TARGET_SELECTED",
    });
    const v = verifyWatchEvidence(dir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v).toMatchObject({ verified: true, selectionConfirmed: true });
    expect(v.rederivation.status).toBe("REPRODUCED");
    // The same capture is not valid under the single-connection four-hour policy.
    const as4h = await validate(env, makeMockFetch(env.sched, { chainShiftMs: shift }), {
      watchPolicy: FOUR_HOUR_REVIEWED_WATCH_POLICY,
    });
    expect(as4h.outcome).not.toBe("TARGET_SELECTED");
  });

  it("RV-04: relabelling between 4h and 4h-r1 fails integrity both ways; the stated gap cannot be rewritten", async () => {
    // A reconnected run relabelled as the single-connection four-hour policy.
    const env = await captureReconnectWatch(RECOVERED);
    const r1 = sealR1(env, null);
    const asFourHour = relabel(r1.dir, FOUR_HOUR_REVIEWED_WATCH_POLICY, PLAN_4H.policy);
    failsClosed(asFourHour);
    expect(outsidePolicy(asFourHour)).toContain("RECONNECT_NOT_IN_POLICY");

    // A single-connection four-hour run (dropped at 3 h) relabelled as the one-reconnect policy.
    const dropped = await captureWatch({
      script: [{ atMs: 600, data: ACK }],
      limits: FOUR_HOUR_CREATION_WATCH_LIMITS,
      dropAtMs: 3 * 3_600_000 + 5_000,
    });
    const d4 = seal4h(dropped, null, { terminalCause: ENDED });
    expect(verifyWatchEvidence(d4.dir).integrity).toEqual({ ok: true, problems: [] });
    const asR1 = relabel(d4.dir, FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY, PLAN_R1.policy);
    failsClosed(asR1);
    expect(outsidePolicy(asR1)).toContain("RECONNECT_RECORD_MALFORMED");
    expect(asR1.integrity.problems).toContain("REPORT_RECONNECT_SUMMARY_MISMATCH");

    // A record that claims two reconnects binds no reviewed policy at all.
    const twoReconnects = relabel(
      r1.dir,
      {
        ...FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY,
        reconnect: { ...FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY.reconnect, maxReconnects: 2 },
      },
      PLAN_R1.policy,
    );
    failsClosed(twoReconnects);
    expect(JSON.stringify(twoReconnects.integrity.problems)).toContain("POLICY");

    // The report's gap summary rewritten (digests recomputed): it must equal the observations.
    const hidden = verifyForged(r1.dir, {
      [WATCH_EVIDENCE_FILES.report]: (r) => (r.reconnect.disconnectedMs = 0),
    });
    failsClosed(hidden);
    expect(hidden.integrity.problems).toContain("REPORT_RECONNECT_SUMMARY_MISMATCH");
    // A reconnect summary added to a single-connection report is refused as well.
    const added = verifyForged(d4.dir, {
      [WATCH_EVIDENCE_FILES.report]: (r) =>
        (r.reconnect = { reconnectsUsed: 0, disconnectedMs: 0, subscribedMs: 0, watchMs: 0 }),
    });
    failsClosed(added);
    expect(added.integrity.problems).toContain("REPORT_RECONNECT_SUMMARY_MISMATCH");
    // The gap hidden inside the sealed observations (subscribed time) is a history violation.
    const subscribed = verifyForged(r1.dir, {
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) =>
        (w.watchResult.observations.subscribedMs += 1_300),
    });
    failsClosed(subscribed);
    expect(outsidePolicy(subscribed)).toContain("RECONNECT_RECORD_MISMATCH");
  });

  /** A SYNTHETIC 7-byte credential (supplied for redaction); "[REDACTED]" is 10 bytes. */
  const CLOSE_SECRET = "Zq7Xw4p";
  /** A close reason of exactly 123 bytes on the wire that carries the credential. */
  const reasonWith = (label: string) => {
    const head = `${label}; token=${CLOSE_SECRET}; `;
    return head + "x".repeat(123 - Buffer.byteLength(head));
  };

  it("RV-05: a close reason redacted when sealed is recorded as redacted and still verifies, not confirmed; only a recorded reason earns the marker allowance; the wire-length check and record agreement hold", async () => {
    const first = reasonWith("going away");
    const second = reasonWith("internal error");
    expect([Buffer.byteLength(first), Buffer.byteLength(second)]).toEqual([123, 123]);
    const env = await captureReconnectWatch([
      { atMs: 0, on: 1, act: "open" },
      { atMs: 600, on: 1, act: "message", data: ACK },
      { atMs: 399_855, on: 1, act: "drop", code: 1001, data: first },
      { atMs: 400_975, on: 2, act: "open" },
      { atMs: 401_155, on: 2, act: "message", data: ACK_2 },
      { atMs: 3 * 3_600_000, on: 2, act: "drop", code: 1011, data: second },
    ]);
    expect(env.watchResult.status).toBe("TRANSPORT_CLOSED");
    expect(env.watchResult.observations.connections?.map((c) => c.closeReason)).toEqual([
      first,
      second,
    ]);
    const credentials = { ...CREDENTIALS, additional: [CLOSE_SECRET] };
    const { result, dir } = sealR1(env, null, { credentials });
    expect(result).toMatchObject({ ok: true, status: "SEALED" });

    // The credential is absent from every stored file (as are the endpoint credentials).
    for (const file of listFiles(dir)) {
      const text = readFileSync(path.join(dir, ...file.split("/")), "utf8");
      expect(text.includes(CLOSE_SECRET), file).toBe(false);
    }
    expectNoSecrets(dir);

    // Stored: each reason redacted (126 bytes), identical in the loss event and the record, and
    // recorded as redacted with its original wire length.
    const doc = readJson(dir, WATCH_EVIDENCE_FILES.watchObservations);
    const stored = doc.watchResult.observations;
    const lossIndexes = (stored.events as Loose[]).flatMap((e, i) =>
      e.type === "TRANSPORT_LOST" ? [i] : [],
    );
    const redactedFirst = first.replace(CLOSE_SECRET, "[REDACTED]");
    const redactedSecond = second.replace(CLOSE_SECRET, "[REDACTED]");
    expect(lossIndexes.map((i) => stored.events[i].details.reason)).toEqual([
      redactedFirst,
      redactedSecond,
    ]);
    expect(lossIndexes.map((i) => Buffer.byteLength(stored.events[i].details.reason))).toEqual([
      126, 126,
    ]);
    expect((stored.connections as Loose[]).map((c) => c.closeReason)).toEqual([
      redactedFirst,
      redactedSecond,
    ]);
    expect(doc.closeReasonRedactions).toEqual([
      { eventIndex: lossIndexes[0], connection: 1, originalByteLength: 123 },
      { eventIndex: lossIndexes[1], connection: 2, originalByteLength: 123 },
    ]);

    // The unsuccessful watch verifies: integrity OK, not eligible, selection unconfirmed.
    const verified = {
      integrity: { ok: true, problems: [] },
      verified: true,
      selectionConfirmed: false,
      confirmedTarget: null,
      rederivation: { status: "NOT_ELIGIBLE" },
      runOutcome: "WATCH_ENDED_WITHOUT_CAPTURE",
    };
    expect(verifyWatchEvidence(dir)).toMatchObject(verified);

    // A genuine 123-byte reason whose own text contains "[REDACTED]" (no credential in it): stored
    // as sent, not recorded as redacted, and it verifies.
    const literal = "server said [REDACTED]; ";
    const literalReason = literal + "z".repeat(123 - Buffer.byteLength(literal));
    const plain = await captureReconnectWatch([
      { atMs: 0, on: 1, act: "open" },
      { atMs: 600, on: 1, act: "message", data: ACK },
      { atMs: 399_855, on: 1, act: "drop", code: 1001, data: literalReason },
      { atMs: 400_975, on: 2, act: "open" },
      { atMs: 401_155, on: 2, act: "message", data: ACK_2 },
      { atMs: 3 * 3_600_000, on: 2, act: "drop", code: 1011, data: "going away" },
    ]);
    const plainSealed = sealR1(plain, null, { credentials, runName: "r1-literal-marker" });
    expect(plainSealed.result).toMatchObject({ ok: true, status: "SEALED" });
    const plainDoc = readJson(plainSealed.dir, WATCH_EVIDENCE_FILES.watchObservations);
    expect(plainDoc.closeReasonRedactions).toEqual([]);
    expect(plainDoc.watchResult.observations.connections[0].closeReason).toBe(literalReason);
    expect(verifyWatchEvidence(plainSealed.dir)).toMatchObject(verified);

    // Forged (digests recomputed). A reason is judged by its stored bytes unless recorded as
    // redacted: a 126-byte reason containing a literal "[REDACTED]" fails without a record.
    const setFirstReason = (reason: string) => ({
      [WATCH_EVIDENCE_FILES.watchObservations]: (w: Loose) => {
        const o = w.watchResult.observations;
        (o.events as Loose[]).find((e) => e.type === "TRANSPORT_LOST").details.reason = reason;
        o.connections[0].closeReason = reason;
      },
    });
    const outside = (
      v: ReturnType<typeof verifyWatchEvidence>,
      expected: string[],
      label: string,
    ) => {
      failsClosed(v);
      expect(outsidePolicy(v), label).toEqual(expected);
    };
    const literal126 = "y".repeat(116) + "[REDACTED]";
    expect(Buffer.byteLength(literal126)).toBe(126);
    outside(
      verifyForged(plainSealed.dir, setFirstReason(literal126)),
      ["RECONNECT_SEQUENCE_INVALID"],
      "126 bytes with a literal marker, no record",
    );
    outside(
      verifyForged(plainSealed.dir, setFirstReason("y".repeat(124))),
      ["RECONNECT_SEQUENCE_INVALID"],
      "124 plain bytes",
    );
    expect(verifyForged(plainSealed.dir, setFirstReason("y".repeat(123))).integrity).toEqual({
      ok: true,
      problems: [],
    });
    // The redacted run with its records removed: its 126-byte reasons are judged as sent.
    const setRecords = (edit: (records: Loose[]) => void) => ({
      [WATCH_EVIDENCE_FILES.watchObservations]: (w: Loose) => edit(w.closeReasonRedactions),
    });
    outside(
      verifyForged(
        dir,
        setRecords((r) => r.splice(0, 2)),
      ),
      ["RECONNECT_SEQUENCE_INVALID"],
      "records removed",
    );
    // A record that states an original over the limit, or one its stored text cannot come from.
    outside(
      verifyForged(
        dir,
        setRecords((r) => (r[0].originalByteLength = 124)),
      ),
      ["RECONNECT_SEQUENCE_INVALID"],
      "original over 123 bytes",
    );
    outside(
      verifyForged(
        dir,
        setRecords((r) => (r[0].originalByteLength = 100)),
      ),
      ["RECONNECT_SEQUENCE_INVALID"],
      "original shorter than its stored text allows",
    );
    // A record naming an event that is not a loss.
    outside(
      verifyForged(
        dir,
        setRecords((r) => (r[0].eventIndex = 1)),
      ),
      ["RECONNECT_SEQUENCE_INVALID"],
      "record on a non-loss event",
    );
    // A record added for a reason that carries no marker at all.
    const noMarker = verifyForged(plainSealed.dir, {
      [WATCH_EVIDENCE_FILES.watchObservations]: (w: Loose) => {
        const events = w.watchResult.observations.events as Loose[];
        const i = events.map((e) => e.type).lastIndexOf("TRANSPORT_LOST");
        w.closeReasonRedactions.push({ eventIndex: i, connection: 2, originalByteLength: 10 });
      },
    });
    outside(noMarker, ["RECONNECT_SEQUENCE_INVALID"], "record on a reason without a marker");
    // A record on the literal-marker reason, which the redaction accounting does not support.
    const unsupported = verifyForged(
      plainSealed.dir,
      setRecords((r) =>
        r.push({ eventIndex: lossIndexes[0], connection: 1, originalByteLength: 123 }),
      ),
    );
    failsClosed(unsupported);
    expect(unsupported.integrity.problems).toEqual(["REDACTION_CLAIM_MISMATCH:closeReasons"]);
    // Malformed records: missing, out of order, an extra field, the wrong connection.
    for (const [label, edits] of Object.entries({
      missing: {
        [WATCH_EVIDENCE_FILES.watchObservations]: (w: Loose) => delete w.closeReasonRedactions,
      },
      order: setRecords((r) => r.reverse()),
      extra: setRecords((r) => (r[0].originalSha256 = "0".repeat(64))),
      connection: setRecords((r) => (r[0].connection = 2)),
    })) {
      const v = verifyForged(dir, edits);
      failsClosed(v);
      expect(v.integrity.problems, label).toContain("CLOSE_REASON_REDACTIONS_MALFORMED");
    }
    // The loss event and its connection record must agree.
    const disagree = verifyForged(dir, {
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) =>
        (w.watchResult.observations.connections[0].closeReason = "going away"),
    });
    failsClosed(disagree);
    expect(outsidePolicy(disagree)).toEqual(["RECONNECT_RECORD_MISMATCH"]);

    // Records exist only under the one-reconnect policy.
    const fourHour = await captureWatch({
      script: [{ atMs: 600, data: ACK }],
      limits: FOUR_HOUR_CREATION_WATCH_LIMITS,
      dropAtMs: 3 * 3_600_000,
    });
    const d4 = seal4h(fourHour, null, { terminalCause: ENDED, runName: "4h-no-records" });
    expect(
      "closeReasonRedactions" in readJson(d4.dir, WATCH_EVIDENCE_FILES.watchObservations),
    ).toBe(false);
    const added = verifyForged(d4.dir, {
      [WATCH_EVIDENCE_FILES.watchObservations]: (w: Loose) => (w.closeReasonRedactions = []),
    });
    failsClosed(added);
    expect(added.integrity.problems).toContain("CLOSE_REASON_REDACTIONS_MALFORMED");
  });

  it("RV-06: the clock reaching the cutoff inside a callback seals honestly: no factory call or subscribe send at or after it, each recorded when it was made; a bundle with an operation at or after the cutoff, or a frame that disagrees with its dispatch, never verifies; honest factory and send failures verify", async () => {
    const cutoff = START_MS + CEILING;
    /**
     * A clock that moves on 1 ms (to the cutoff) at its `read`-th read once armed: "before" returns
     * the later time, "after" returns the earlier time and moves on at once (work the handler does
     * after that read, such as preparing a call). `jumpedAt` is the virtual time it moved on from.
     */
    const jumping = () => {
      let armed: { read: number; when: "before" | "after" } | null = null;
      let reads = 0;
      let jumpedAt: number | null = null;
      return {
        arm:
          (read: number, when: "before" | "after" = "before") =>
          () => {
            armed = { read, when };
            reads = 0;
          },
        jumpedAt: () => jumpedAt,
        clock: (sched: VirtualScheduler) => () => {
          if (armed === null || ++reads !== armed.read) return sched.now;
          const when = armed.when;
          armed = null;
          jumpedAt = sched.now;
          if (when === "before") sched.now += 1;
          const t = sched.now;
          if (when === "after") sched.now += 1;
          return t;
        },
      };
    };
    const verifiesUnconfirmed = (env: ReconnectEnv, label: string) => {
      callsMatchEvidence(env);
      const { result, dir } = sealR1(env, null, { runName: `r1-${label}` });
      expect(result, label).toMatchObject({ ok: true, status: "SEALED" });
      expect(verifyWatchEvidence(dir), label).toMatchObject({
        integrity: { ok: true, problems: [] },
        verified: true,
        selectionConfirmed: false,
      });
      return dir;
    };
    const of2 = (env: ReconnectEnv, type: string) =>
      env.watchResult.observations.events.filter(
        (e) => e.type === type && e.details?.connection === 2,
      );
    /**
     * Runs `step` (at cutoff - 1 ms) with the clock moving on before each of its reads, then without,
     * then right after its first read (while the handler prepares its call).
     */
    const atEachRead = async (base: readonly Step[], step: Omit<Step, "before">, reads: number) => {
      const runs: ReconnectEnv[] = [];
      for (let read = 1; read <= reads + 2; read++) {
        const j = jumping();
        const arm =
          read <= reads ? j.arm(read) : read === reads + 2 ? j.arm(1, "after") : undefined;
        const env = await captureReconnectWatch([...base, arm ? { ...step, before: arm } : step], {
          clock: j.clock,
        });
        expect(j.jumpedAt(), `run ${read}`).toBe(arm ? cutoff - 1 : null);
        runs.push(env);
      }
      return runs;
    };
    const acked: Step[] = [
      { atMs: 0, on: 1, act: "open" },
      { atMs: 600, on: 1, act: "message", data: ACK },
    ];

    // The attempt: the reconnect timer fires 1 ms before the cutoff (two reads: the deadline check,
    // then the factory-call boundary). A step at the same time arms the clock just before it.
    const attempts = await atEachRead(
      [...acked, { atMs: CEILING - 1_001, on: 1, act: "drop" }],
      { atMs: CEILING - 1, on: 1, act: "none" },
      2,
    );
    // Runs: the clock moving on before read 1, before read 2, not at all, after read 1.
    attempts.forEach((env, k) => {
      const called = k === 2;
      expect(env.calls(), `attempt run ${k + 1}`).toBe(called ? 2 : 1);
      expect(env.factoryAt.at(-1)).toBe(called ? cutoff - 1 : START_MS);
      verifiesUnconfirmed(env, `attempt-${k + 1}`);
    });

    // The open: the replacement opens 1 ms before the cutoff (two reads: the open, then the
    // subscribe-call boundary after the frame is prepared).
    const opens = await atEachRead(
      [...acked, { atMs: CEILING - 2_000, on: 1, act: "drop" }],
      { atMs: CEILING - 1, on: 2, act: "open" },
      2,
    );
    const sealedOpen: string[] = [];
    opens.forEach((env, k) => {
      const sent2 = env.sends.filter((x) => x.connection === 2);
      const sentAt = k === 2 ? [cutoff - 1] : [];
      expect(of2(env, "TRANSPORT_OPENED").map((e) => e.timestampMs)).toEqual(
        k === 0 ? [] : [cutoff - 1],
      );
      expect(sent2.map((x) => x.atMs)).toEqual(sentAt);
      expect(of2(env, "SUBSCRIBE_DISPATCHED").map((e) => e.timestampMs)).toEqual(sentAt);
      sealedOpen.push(verifiesUnconfirmed(env, `open-${k + 1}`));
    });

    // The acknowledgement arrives 1 ms before the cutoff (one read).
    const acks = await atEachRead(
      [
        ...acked,
        { atMs: CEILING - 3_000, on: 1, act: "drop" },
        { atMs: CEILING - 1_500, on: 2, act: "open" },
      ],
      { atMs: CEILING - 1, on: 2, act: "message", data: ACK_2 },
      1,
    );
    const sealedAck: string[] = [];
    acks.forEach((env, k) => {
      expect(of2(env, "SUBSCRIBE_ACKNOWLEDGED").map((e) => e.timestampMs)).toEqual(
        k === 0 ? [] : [cutoff - 1],
      );
      sealedAck.push(verifiesUnconfirmed(env, `ack-${k + 1}`));
    });

    // Honest factory and send failures, on the replacement and on the first connection.
    const boom = new Error("socket gone");
    const failures = {
      factory2: await captureReconnectWatch(RECOVERED.slice(0, 3), {
        factoryError: (c) => (c === 2 ? new Error("dns failure") : undefined),
      }),
      send2: await captureReconnectWatch(RECOVERED.slice(0, 4), {
        sendError: (c) => (c === 2 ? boom : undefined),
      }),
      send1: await captureReconnectWatch(RECOVERED.slice(0, 1), {
        sendError: (c) => (c === 1 ? boom : undefined),
      }),
    };
    for (const [name, env] of Object.entries(failures)) {
      expect(env.watchResult.status, name).toBe("TRANSPORT_ERROR");
      verifiesUnconfirmed(env, name);
    }
    // The failed send was made at the open (the frame records it there); nothing was dispatched.
    const failedSend = failures.send2.sends.filter((x) => x.connection === 2);
    expect(failedSend).toMatchObject([{ connection: 2, atMs: START_MS + 400_975, failed: true }]);
    expect(JSON.parse(failedSend[0]!.data)).toMatchObject({ id: 2, method: "logsSubscribe" });

    // Re-forged consistently (records and digests recomputed): each fails integrity.
    const obsOf = (w: Loose) => w.watchResult.observations;
    const evOf = (w: Loose, type: string) =>
      (obsOf(w).events as Loose[]).find((e) => e.type === type && e.details?.connection === 2);
    const frameOf = (w: Loose, direction: string, connection = 2) =>
      (obsOf(w).applicationFrames as Loose[]).find(
        (fr) => fr.connection === connection && fr.direction === direction,
      );
    const sent = sealedOpen[2]!;
    const forgedObs = (d: string, edit: (w: Loose) => void) =>
      verifyForged(d, { [WATCH_EVIDENCE_FILES.watchObservations]: edit });
    const outside = (v: ReturnType<typeof verifyWatchEvidence>) => {
      failsClosed(v);
      return [...outsidePolicy(v)].sort();
    };
    // The subscribe frame alone at the cutoff (its dispatch 1 ms before it).
    expect(outside(forgedObs(sent, (w) => (frameOf(w, "OUTGOING").timestampMs = cutoff)))).toEqual([
      "OUTGOING_FRAMES_INVALID",
    ]);
    // A first-connection frame 1 ms after its dispatch.
    expect(outside(forgedObs(sent, (w) => (frameOf(w, "OUTGOING", 1).timestampMs += 1)))).toEqual([
      "OUTGOING_FRAMES_INVALID",
    ]);
    // The dispatch with its frame and record at the cutoff.
    expect(
      outside(
        forgedObs(sent, (w) => {
          evOf(w, "SUBSCRIBE_DISPATCHED").timestampMs = cutoff;
          frameOf(w, "OUTGOING").timestampMs = cutoff;
          obsOf(w).connections[1].subscribeDispatchedAtMs = cutoff;
        }),
      ),
    ).toEqual(["OUTGOING_FRAMES_INVALID", "RECONNECT_SEQUENCE_INVALID"]);
    // The attempt moved with its open and dispatch (an attempt cannot follow them).
    expect(
      outside(
        forgedObs(sent, (w) => {
          for (const type of ["CONNECTION_ATTEMPT", "TRANSPORT_OPENED", "SUBSCRIBE_DISPATCHED"]) {
            evOf(w, type).timestampMs = cutoff;
          }
          frameOf(w, "OUTGOING").timestampMs = cutoff;
          Object.assign(obsOf(w).connections[1], {
            attemptedAtMs: cutoff,
            openedAtMs: cutoff,
            subscribeDispatchedAtMs: cutoff,
          });
        }),
      ),
    ).toContain("RECONNECT_SEQUENCE_INVALID");
    // The acknowledgement at the cutoff.
    const ackAtCutoff = verifyForged(sealedAck[1]!, {
      [WATCH_EVIDENCE_FILES.watchObservations]: (w) => {
        const o = obsOf(w);
        evOf(w, "SUBSCRIBE_ACKNOWLEDGED").timestampMs = cutoff;
        frameOf(w, "INCOMING").timestampMs = cutoff;
        o.connections[1].acknowledgedAtMs = cutoff;
        o.disconnectedIntervals[0].toMs = cutoff;
        o.disconnectedIntervals[0].durationMs += 1;
        o.subscribedMs -= 1;
      },
      [WATCH_EVIDENCE_FILES.report]: (r) => {
        r.reconnect.disconnectedMs += 1;
        r.reconnect.subscribedMs -= 1;
      },
    });
    expect(outside(ackAtCutoff)).toEqual(["ACKNOWLEDGEMENT_INCONSISTENT"]);
    expect(ackAtCutoff.integrity.problems).not.toContain("REPORT_RECONNECT_SUMMARY_MISMATCH");
  });
  // -------------------------------------------------------------------------------------------
  // The delayed-market policy (AMM_V4_WATCH_4H_R1_M210_V1, `--policy 4h-r1-m210`)
  // -------------------------------------------------------------------------------------------

  const M210 = Object.freeze({
    watchPolicy: FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  });
  const PLAN_M210 = buildWatchPlan(
    "data/research/prechecks/watch-run-4h-r1-m210",
    "LIVE",
    "4h-r1-m210",
  );
  /** Watch 05's sealed market response, byte for byte (the one observed input in these tests). */
  const WATCH05_PAIRS_NULL = Buffer.from('{"schemaVersion":"1.0.0","pairs":null}', "utf8");
  /** SYNTHETIC: a pool created at the receipt second, listed at exactly its pool and mint. */
  const freshAt = (env: Env, o: { marketRawBody?: Buffer; calls?: string[] } = {}) =>
    makeMockFetch(env.sched, {
      chainShiftMs: 310_000,
      marketResponse: marketResponse(NOTIFY_AT),
      ...o,
    });
  /** The reviewed executor under the delayed-market policy (optional timers and caller deadline). */
  const validateM210 = (
    env: Env,
    fetchFn: typeof fetch,
    o: { timers?: Env["timers"]; overallDeadlineAtMs?: number } = {},
  ) =>
    drive(
      env.sched,
      executeWatchCandidateValidation({
        watchResult: env.watchResult,
        rpcUrl: RPC_URL,
        clock: () => env.sched.now,
        timers: o.timers ?? env.timers,
        fetchFn,
        watchPolicy: M210.watchPolicy,
        ...(o.overallDeadlineAtMs !== undefined
          ? { overallDeadlineAtMs: o.overallDeadlineAtMs }
          : {}),
      }),
    );
  const captureM210 = () => captureWatch({ limits: FOUR_HOUR_RECONNECT_WATCH_LIMITS });
  const sealM210 = (
    env: Env,
    validation: WatchCandidateValidationResult | null,
    over: Partial<SealWatchEvidenceInput> = {},
  ) =>
    seal({
      watchResult: env.watchResult,
      validation,
      plan: PLAN_M210,
      policyContext: M210,
      clock: () => NOTIFY_AT + 300_000,
      ...over,
    });

  it("DE-01: a SYNTHETIC listing at receipt + 210 s seals under 4h-r1-m210 and is confirmed under that policy only", async () => {
    const env = await captureM210();
    const calls: string[] = [];
    const validation = await validateM210(env, freshAt(env, { calls }));
    expect(validation).toMatchObject({ outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(validation.exchanges[1]!.dispatchedAtMs).toBe(NOTIFY_AT + 210_000);
    expect(calls).toHaveLength(2);
    // The plan states the full delayed-market policy.
    expect(PLAN_M210.policy).toBe(WATCH_PLAN_POLICY_4H_R1_M210);
    expect(PLAN_M210.policy.validation).toMatchObject({
      limits: DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
      deadline: "min(notification receipt + 225 s, watch start + 14,625 s)",
      overallSessionDeadlineMs: 14_625_000,
      marketDispatch: { dispatchDelayAfterReceiptMs: 210_000 },
    });
    const { result, dir } = sealM210(env, validation, { terminalCause: COMPLETED });
    expect(result).toMatchObject({
      ok: true,
      status: "SEALED",
      recordedOutcome: "TARGET_SELECTED",
    });
    const context = readJson(dir, WATCH_EVIDENCE_FILES.context);
    expect(context).toMatchObject({
      reviewedWatchPolicy: FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      resolvedLimits: DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
      defaultValidationLimits: DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
      recordedValidationDeadlineAtMs: NOTIFY_AT + 225_000,
      recomputedValidationDeadlineAtMs: NOTIFY_AT + 225_000,
    });
    const v = verifyWatchEvidence(dir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v).toMatchObject({
      verified: true,
      selectionConfirmed: true,
      rederivation: { status: "REPRODUCED" },
      completeness: { sufficientForSelection: true, reasons: [] },
    });
    expect(v.confirmedTarget).toEqual(validation.target);
    expectNoSecrets(dir);

    // Sealing refuses a plan that states another policy, and the wrong policy for the evidence.
    const wrongPlan = sealM210(env, validation, {
      terminalCause: COMPLETED,
      runName: "m210-wrong-plan",
      plan: PLAN_R1,
    });
    expect(wrongPlan.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    expect(JSON.stringify(wrongPlan.result)).toContain("PLAN_POLICY_MISMATCH");
    const wrongPolicy = sealM210(env, validation, {
      terminalCause: COMPLETED,
      runName: "m210-as-r1",
      plan: PLAN_R1,
      policyContext: R1,
    });
    expect(wrongPolicy.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    expect(JSON.stringify(wrongPolicy.result)).toContain(
      "POLICY_CONTEXT_DOES_NOT_MATCH_RECORDED_DEADLINE",
    );
  });

  it("DE-02: Watch 05's sealed pairs:null response, re-timed to receipt + 210 s, seals and re-derives MARKET_NONMATCH / MALFORMED_RESPONSE", async () => {
    const env = await captureM210();
    const validation = await validateM210(env, freshAt(env, { marketRawBody: WATCH05_PAIRS_NULL }));
    expect(validation).toMatchObject({
      outcome: "MARKET_NONMATCH",
      reason: "MALFORMED_RESPONSE",
      httpAttempts: 2,
    });
    const { result, dir } = sealM210(env, validation, { terminalCause: COMPLETED });
    expect(result).toMatchObject({ ok: true, recordedOutcome: "MARKET_NONMATCH" });
    const v = verifyWatchEvidence(dir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v).toMatchObject({
      verified: true,
      selectionConfirmed: false,
      confirmedTarget: null,
      completeness: { sufficientForSelection: false, reasons: ["OUTCOME:MARKET_NONMATCH"] },
      rederivation: {
        status: "REPRODUCED",
        rederivedOutcome: "MARKET_NONMATCH",
        rederivedReason: "MALFORMED_RESPONSE",
      },
    });
    expect(readJson(dir, "exchanges/0002.json").response).toMatchObject({
      body: '{"schemaVersion":"1.0.0","pairs":null}',
      receivedBytesSha256: "3ed91fc5d32dde18de933f252927edabd035d03668a2fd13a17c6c17c2c58e0d",
    });
  });

  it("DE-03: a missed cutoff and an empty window seal honestly with one request and are never confirmed", async () => {
    // The scheduled wait wakes at the cutoff (receipt + 215 s): nothing is sent.
    const env = await captureM210();
    const timers = {
      setTimeout: (fn: () => void, ms: number) =>
        env.sched.add(
          fn,
          ms >= 200_000 && ms < 211_000 ? NOTIFY_AT + 215_000 - env.sched.now : ms,
          "provider",
        ),
      clearTimeout: (h: unknown) => env.sched.clear(h),
    };
    const missed = await validateM210(env, freshAt(env), { timers });
    expect(missed).toMatchObject({
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: MARKET_DISPATCH_CUTOFF_REACHED,
      httpAttempts: 1,
    });
    const m = sealM210(env, missed, { terminalCause: COMPLETED, runName: "m210-missed" });
    expect(m.result).toMatchObject({ ok: true, recordedOutcome: "VALIDATION_DEADLINE_EXPIRED" });
    const vm = verifyWatchEvidence(m.dir);
    expect(vm.integrity).toEqual({ ok: true, problems: [] });
    // An acquisition event the exchange records alone cannot show: preserved, never confirmed.
    expect(vm).toMatchObject({
      selectionConfirmed: false,
      rederivation: { status: "NOT_ELIGIBLE", recordedOutcome: "VALIDATION_DEADLINE_EXPIRED" },
    });

    // A caller deadline at receipt + 220 s leaves no dispatch time: decided from the numbers.
    const env2 = await captureM210();
    const empty = await validateM210(env2, freshAt(env2), {
      overallDeadlineAtMs: NOTIFY_AT + 220_000,
    });
    expect(empty).toMatchObject({
      outcome: "VALIDATION_DEADLINE_EXPIRED",
      reason: MARKET_DISPATCH_WINDOW_EMPTY,
      httpAttempts: 1,
    });
    const e = sealM210(env2, empty, {
      terminalCause: COMPLETED,
      runName: "m210-empty",
      policyContext: { ...M210, overallDeadlineAtMs: NOTIFY_AT + 220_000 },
    });
    expect(e.result).toMatchObject({ ok: true });
    const ve = verifyWatchEvidence(e.dir);
    expect(ve.integrity).toEqual({ ok: true, problems: [] });
    expect(ve).toMatchObject({
      selectionConfirmed: false,
      rederivation: {
        status: "REPRODUCED",
        rederivedOutcome: "VALIDATION_DEADLINE_EXPIRED",
        rederivedReason: MARKET_DISPATCH_WINDOW_EMPTY,
      },
    });
  });

  it("DE-04: relabelling between 4h-r1 and 4h-r1-m210 fails both ways", async () => {
    const env = await captureM210();
    const validation = await validateM210(env, freshAt(env));
    const sealed = sealM210(env, validation, { terminalCause: COMPLETED });
    // Delayed evidence relabelled as the one-reconnect policy (record and plan policy).
    const asR1 = relabel(sealed.dir, FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY, PLAN_R1.policy);
    failsClosed(asR1);
    expect(asR1.integrity.problems).toContain("CONTEXT_POLICY_MISMATCH");
    // ... also with the context limits rewritten to the defaults: the market request lies after
    // the 30 s deadline, so the selection cannot be re-derived.
    const asR1Full = relabel(
      sealed.dir,
      FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY,
      PLAN_R1.policy,
      {
        [WATCH_EVIDENCE_FILES.context]: (c) => {
          c.reviewedWatchPolicy = clone(FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY);
          c.resolvedLimits = clone(DEFAULT_WATCH_VALIDATION_LIMITS);
          c.defaultValidationLimits = clone(DEFAULT_WATCH_VALIDATION_LIMITS);
        },
      },
    );
    expect(asR1Full).toMatchObject({
      verified: false,
      selectionConfirmed: false,
      confirmedTarget: null,
    });

    // An immediate one-reconnect run relabelled as delayed: its market request is before 210 s.
    const env2 = await captureM210();
    const immediate = await validate(env2, freshAt(env2), R1);
    expect(immediate.outcome).toBe("TARGET_SELECTED");
    const r1 = sealR1(env2, immediate, {
      terminalCause: COMPLETED,
      clock: () => NOTIFY_AT + 60_000,
      runName: "r1-immediate",
    });
    expect(verifyWatchEvidence(r1.dir)).toMatchObject({ verified: true, selectionConfirmed: true });
    const asM210 = relabel(
      r1.dir,
      FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      PLAN_M210.policy,
    );
    failsClosed(asM210);
    expect(asM210.integrity.problems).toContain("CONTEXT_POLICY_MISMATCH");
    const asM210Full = relabel(
      r1.dir,
      FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      PLAN_M210.policy,
      {
        [WATCH_EVIDENCE_FILES.context]: (c) => {
          c.reviewedWatchPolicy = clone(FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY);
          c.resolvedLimits = clone(DELAYED_MARKET_WATCH_VALIDATION_LIMITS);
          c.defaultValidationLimits = clone(DELAYED_MARKET_WATCH_VALIDATION_LIMITS);
        },
      },
    );
    expect(asM210Full).toMatchObject({
      verified: false,
      selectionConfirmed: false,
      confirmedTarget: null,
    });
  });
  it("DE-05: a recorded market dispatch outside the window is a policy violation even when the operator cancelled after it; the cancellation is preserved", async () => {
    const env = await captureM210();
    const selected = await validateM210(env, freshAt(env));
    expect(selected.outcome).toBe("TARGET_SELECTED");
    const cause: WatchRunTerminalCause = {
      code: "OPERATOR_CANCELLED",
      stage: "VALIDATION",
      detail: null,
    };
    /** The selected run's records with the market request moved, then cancelled after its response. */
    const cancelledAfterDispatchAt = (dispatchedAtMs: number): WatchCandidateValidationResult => ({
      ...selected,
      ok: false,
      outcome: "OPERATOR_CANCELLED",
      reason: "OPERATOR_CANCELLED: INTERRUPTED_AFTER_RESPONSE",
      target: null,
      exchanges: selected.exchanges.map((e, i) =>
        i === 1 ? { ...e, dispatchedAtMs, completedAtMs: dispatchedAtMs + 100 } : e,
      ),
      completedAtMs: Math.max(selected.completedAtMs, dispatchedAtMs + 101),
    });
    /** The CLI's offline `--verify` on a sealed run (its exit code and report). */
    const cliVerify = (projectRoot: string, dir: string) =>
      runFreshAmmV4Watch(["--verify", path.relative(projectRoot, dir)], {
        projectRoot,
        log: () => {},
      });
    for (const [label, at, violation] of [
      ["early (Watch 05 timing, receipt + 118 ms)", NOTIFY_AT + 118, "2:BEFORE_SCHEDULED_DISPATCH"],
      ["1 ms early", NOTIFY_AT + 209_999, "2:BEFORE_SCHEDULED_DISPATCH"],
      ["at the cutoff", NOTIFY_AT + 215_000, "2:AT_OR_AFTER_DISPATCH_CUTOFF"],
    ] as const) {
      const sealed = sealM210(env, cancelledAfterDispatchAt(at), {
        terminalCause: cause,
        runName: `m210-cancel-after-${at - NOTIFY_AT}`,
      });
      expect(sealed.result, label).toMatchObject({
        ok: true,
        recordedOutcome: "OPERATOR_CANCELLED",
      });
      const v = verifyWatchEvidence(sealed.dir);
      expect(v, label).toMatchObject({
        integrity: { ok: false, problems: [`MARKET_DISPATCH_OUTSIDE_POLICY:${violation}`] },
        verified: false,
        selectionConfirmed: false,
        confirmedTarget: null,
        // The cancellation is preserved: recorded outcome, terminal cause and its re-derivation.
        recordedOutcome: "OPERATOR_CANCELLED",
        terminalCause: { code: "OPERATOR_CANCELLED", stage: "VALIDATION" },
        rederivation: { status: "NOT_ELIGIBLE", recordedOutcome: "OPERATOR_CANCELLED" },
      });
      expect(v.completeness.reasons, label).toEqual(
        expect.arrayContaining([
          "TERMINAL_CAUSE:OPERATOR_CANCELLED",
          "OUTCOME:OPERATOR_CANCELLED",
          `MARKET_DISPATCH_OUTSIDE_POLICY:${violation}`,
        ]),
      );
      expect(await cliVerify(sealed.projectRoot, sealed.dir), label).toMatchObject({
        exitCode: WATCH_EXIT_CODES.INTEGRITY_FAILED,
        verification: { selectionConfirmed: false, confirmedTarget: null },
      });
    }
    // Inside the window (both bounds), the same cancellation verifies with no violation.
    for (const at of [NOTIFY_AT + 210_000, NOTIFY_AT + 214_999]) {
      const sealed = sealM210(env, cancelledAfterDispatchAt(at), {
        terminalCause: cause,
        runName: `m210-cancel-inside-${at - NOTIFY_AT}`,
      });
      expect(verifyWatchEvidence(sealed.dir)).toMatchObject({
        integrity: { ok: true, problems: [] },
        verified: true,
        selectionConfirmed: false,
        recordedOutcome: "OPERATOR_CANCELLED",
      });
      expect((await cliVerify(sealed.projectRoot, sealed.dir)).exitCode).toBe(
        WATCH_EXIT_CODES.NOT_CONFIRMED,
      );
    }

    // The recorded timestamp must itself be a nonnegative safe integer before it is compared with
    // the window. Missing, nonnumeric and fractional values (the exchange record and its ledger
    // entry re-forged together, manifest hashes recomputed) fail integrity by name.
    const base = sealM210(env, cancelledAfterDispatchAt(NOTIFY_AT + 210_000), {
      terminalCause: cause,
      runName: "m210-cancel-timestamp-base",
    });
    expect(verifyWatchEvidence(base.dir).integrity).toEqual({ ok: true, problems: [] });
    const bad: [string, (o: Loose) => void][] = [
      ["missing", (o) => delete o.dispatchedAtMs],
      ["nonnumeric", (o) => (o.dispatchedAtMs = String(NOTIFY_AT + 210_000))],
      ["fractional", (o) => (o.dispatchedAtMs = NOTIFY_AT + 210_000.5)],
    ];
    for (const [label, set] of bad) {
      const d = copyRun(base.dir, `m210-cancel-timestamp-${label}`);
      reforge(d, {
        "exchanges/0002.json": set,
        [WATCH_EVIDENCE_FILES.requestLedger]: (l) => set((l.entries as Loose[])[1]!),
      });
      const v = verifyWatchEvidence(d);
      expect(v, label).toMatchObject({
        integrity: { ok: false, problems: ["MARKET_DISPATCH_TIMESTAMP_INVALID:2"] },
        verified: false,
        selectionConfirmed: false,
        confirmedTarget: null,
        recordedOutcome: "OPERATOR_CANCELLED",
        terminalCause: { code: "OPERATOR_CANCELLED", stage: "VALIDATION" },
        rederivation: { status: "NOT_ELIGIBLE", recordedOutcome: "OPERATOR_CANCELLED" },
      });
      expect(v.completeness.reasons, label).toEqual([
        "TERMINAL_CAUSE:OPERATOR_CANCELLED",
        "OUTCOME:OPERATOR_CANCELLED",
        "MARKET_DISPATCH_TIMESTAMP_INVALID:2",
      ]);
      expect(await cliVerify(base.projectRoot, d), label).toMatchObject({
        mode: "VERIFY",
        exitCode: WATCH_EXIT_CODES.INTEGRITY_FAILED,
        verification: {
          integrity: { ok: false, problems: ["MARKET_DISPATCH_TIMESTAMP_INVALID:2"] },
          selectionConfirmed: false,
          confirmedTarget: null,
        },
      });
    }
  });

  it("DE-06: a cancellation during the 210 s wait seals and verifies as a valid, unconfirmed run", async () => {
    const env = await captureM210();
    const controller = new AbortController();
    env.sched.at(NOTIFY_AT + 100_000, () => controller.abort());
    const calls: string[] = [];
    const cancelled = await drive(
      env.sched,
      executeWatchCandidateValidation({
        watchResult: env.watchResult,
        rpcUrl: RPC_URL,
        clock: () => env.sched.now,
        timers: env.timers,
        fetchFn: freshAt(env, { calls }),
        watchPolicy: M210.watchPolicy,
        abortSignal: controller.signal,
      }),
    );
    expect(cancelled).toMatchObject({
      outcome: "OPERATOR_CANCELLED",
      reason: "OPERATOR_CANCELLED: during the scheduled market-check wait",
      httpAttempts: 1,
    });
    expect(calls).toHaveLength(1);
    const sealed = sealM210(env, cancelled, {
      terminalCause: { code: "OPERATOR_CANCELLED", stage: "VALIDATION", detail: null },
      runName: "m210-cancel-during-wait",
    });
    expect(sealed.result).toMatchObject({ ok: true, recordedOutcome: "OPERATOR_CANCELLED" });
    const v = verifyWatchEvidence(sealed.dir);
    expect(v).toMatchObject({
      integrity: { ok: true, problems: [] },
      verified: true,
      selectionConfirmed: false,
      confirmedTarget: null,
      recordedOutcome: "OPERATOR_CANCELLED",
      terminalCause: { code: "OPERATOR_CANCELLED", stage: "VALIDATION" },
      rederivation: { status: "NOT_ELIGIBLE", recordedOutcome: "OPERATOR_CANCELLED" },
    });
    expect(v.completeness.reasons).toEqual([
      "TERMINAL_CAUSE:OPERATOR_CANCELLED",
      "OUTCOME:OPERATOR_CANCELLED",
    ]);
    const cli = await runFreshAmmV4Watch(
      ["--verify", path.relative(sealed.projectRoot, sealed.dir)],
      { projectRoot: sealed.projectRoot, log: () => {} },
    );
    expect(cli).toMatchObject({
      exitCode: WATCH_EXIT_CODES.NOT_CONFIRMED,
      verification: { integrity: { ok: true, problems: [] }, selectionConfirmed: false },
    });
  });

  // -------------------------------------------------------------------------------------------
  // The eight-hour delayed-market policy (AMM_V4_WATCH_8H_R1_M210_V1, `--policy 8h-r1-m210`)
  // -------------------------------------------------------------------------------------------

  const M8 = Object.freeze({
    watchPolicy: EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  });
  const PLAN_8H = buildWatchPlan(
    "data/research/prechecks/watch-run-8h-r1-m210",
    "LIVE",
    "8h-r1-m210",
  );
  /** A capture 1 s before the eight-hour ceiling. */
  const LATE_8H_MS = 28_799_000;
  const LATE_8H_R = START_MS + LATE_8H_MS;
  const captureLate8h = () =>
    captureWatch({
      script: [
        { atMs: 600, data: ACK },
        { atMs: LATE_8H_MS, data: notificationFrame() },
      ],
      limits: EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
    });
  const captureQuiet8h = () =>
    captureWatch({ script: [{ atMs: 600, data: ACK }], limits: EIGHT_HOUR_RECONNECT_WATCH_LIMITS });
  /** SYNTHETIC: a pool created at the late receipt second, listed at exactly its pool and mint. */
  const freshLate8h = (env: Env, o: { calls?: string[] } = {}) =>
    makeMockFetch(env.sched, {
      chainShiftMs: LATE_8H_MS + 300_000,
      marketResponse: marketResponse(LATE_8H_R),
      ...o,
    });
  const validateM8 = (env: Env, fetchFn: typeof fetch, abortSignal?: AbortSignal) =>
    drive(
      env.sched,
      executeWatchCandidateValidation({
        watchResult: env.watchResult,
        rpcUrl: RPC_URL,
        clock: () => env.sched.now,
        timers: env.timers,
        fetchFn,
        watchPolicy: M8.watchPolicy,
        ...(abortSignal ? { abortSignal } : {}),
      }),
    );
  const sealM8 = (
    env: Env,
    validation: WatchCandidateValidationResult | null,
    over: Partial<SealWatchEvidenceInput> = {},
  ) =>
    seal({
      watchResult: env.watchResult,
      validation,
      plan: PLAN_8H,
      policyContext: M8,
      clock: () => LATE_8H_R + 300_000,
      ...over,
    });

  it("DH-01: a SYNTHETIC listing 1 s before the eight-hour ceiling seals under 8h-r1-m210, states the full plan policy and is confirmed under that policy only", async () => {
    const env = await captureLate8h();
    expect(env.watchResult.status).toBe("NOTIFICATION_CAPTURED");
    const calls: string[] = [];
    const validation = await validateM8(env, freshLate8h(env, { calls }));
    expect(validation).toMatchObject({ outcome: "TARGET_SELECTED", httpAttempts: 2 });
    expect(validation.exchanges[1]!.dispatchedAtMs).toBe(LATE_8H_R + 210_000);
    expect(validation.exchanges[1]!.dispatchedAtMs).toBe(START_MS + 29_009_000);
    expect(calls).toHaveLength(2);
    // The plan states the full eight-hour policy: the delayed-market plan with the eight-hour
    // collector limits and backstop, and nothing else changed.
    expect(PLAN_8H.policy).toBe(WATCH_PLAN_POLICY_8H_R1_M210);
    expect(PLAN_8H.policy).toEqual({
      id: "AMM_V4_WATCH_8H_R1_M210_V1",
      webSocket: {
        ...WATCH_PLAN_POLICY_4H_R1_M210.webSocket,
        limits: EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
      },
      validation: {
        ...WATCH_PLAN_POLICY_4H_R1_M210.validation,
        deadline: "min(notification receipt + 225 s, watch start + 29,025 s)",
        overallSessionDeadlineMs: 29_025_000,
      },
    });
    expect(WATCH_PLAN_POLICY_4H_R1_M210.validation).toMatchObject({
      deadline: "min(notification receipt + 225 s, watch start + 14,625 s)",
      overallSessionDeadlineMs: 14_625_000,
    });
    const { result, dir, projectRoot } = sealM8(env, validation, { terminalCause: COMPLETED });
    expect(result).toMatchObject({
      ok: true,
      status: "SEALED",
      recordedOutcome: "TARGET_SELECTED",
    });
    expect(readJson(dir, WATCH_EVIDENCE_FILES.context)).toMatchObject({
      reviewedWatchPolicy: EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      resolvedLimits: DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
      defaultValidationLimits: DELAYED_MARKET_WATCH_VALIDATION_LIMITS,
      recordedValidationDeadlineAtMs: LATE_8H_R + 225_000,
      recomputedValidationDeadlineAtMs: LATE_8H_R + 225_000,
    });
    const v = verifyWatchEvidence(dir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v).toMatchObject({
      verified: true,
      selectionConfirmed: true,
      rederivation: { status: "REPRODUCED" },
      completeness: { sufficientForSelection: true, reasons: [] },
    });
    expect(v.confirmedTarget).toEqual(validation.target);
    expectNoSecrets(dir);
    const cli = await runFreshAmmV4Watch(["--verify", path.relative(projectRoot, dir)], {
      projectRoot,
      log: () => {},
    });
    expect(cli.exitCode).toBe(WATCH_EXIT_CODES.OK);

    // Sealing refuses the four-hour delayed-market plan, or that policy, for this evidence.
    const wrongPlan = sealM8(env, validation, {
      terminalCause: COMPLETED,
      runName: "m8-wrong-plan",
      plan: PLAN_M210,
    });
    expect(wrongPlan.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
    expect(JSON.stringify(wrongPlan.result)).toContain("PLAN_POLICY_MISMATCH");
    const wrongPolicy = sealM8(env, validation, {
      terminalCause: COMPLETED,
      runName: "m8-as-m210",
      plan: PLAN_M210,
      policyContext: M210,
    });
    expect(wrongPolicy.result).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID" });
  });

  it("DH-02: a quiet eight hours seals and verifies with integrity OK and no selection; relabelled to or from the four-hour delayed-market policy it fails integrity", async () => {
    const quiet = await captureQuiet8h();
    expect(quiet.watchResult.observations).toMatchObject({
      durationMs: 28_800_000,
      clientPingsSentCount: 1_439,
      reconnectsUsed: 0,
    });
    const q8 = sealM8(quiet, null, { terminalCause: ENDED, runName: "m8-quiet" });
    expect(q8.result).toMatchObject({ ok: true });
    expect(verifyWatchEvidence(q8.dir)).toMatchObject({
      integrity: { ok: true, problems: [] },
      selectionConfirmed: false,
      confirmedTarget: null,
      rederivation: { status: "NOT_ELIGIBLE" },
    });
    const cli = await runFreshAmmV4Watch(["--verify", path.relative(q8.projectRoot, q8.dir)], {
      projectRoot: q8.projectRoot,
      log: () => {},
    });
    expect(cli.exitCode).toBe(WATCH_EXIT_CODES.NOT_CONFIRMED);

    // Eight quiet hours claimed as four: the history contradicts every four-hour ceiling.
    const asM210 = relabel(
      q8.dir,
      FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      PLAN_M210.policy,
    );
    failsClosed(asM210);
    expect(outsidePolicy(asM210)).toEqual(
      expect.arrayContaining([
        "WATCH_STARTED_CEILING_MISMATCH",
        "DURATION_EXCEEDS_CEILING",
        "CLIENT_PINGS_EXCEED_LIMIT",
      ]),
    );
    // ... also with the start event's ceiling rewritten.
    const startEdited = relabel(
      q8.dir,
      FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      PLAN_M210.policy,
      {
        [WATCH_EVIDENCE_FILES.watchObservations]: (w) => {
          w.reviewedWatchPolicy = clone(FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY);
          w.watchResult.observations.events[0].details.watchCeilingMs = 14_400_000;
        },
      },
    );
    failsClosed(startEdited);
    expect(outsidePolicy(startEdited)).toEqual(
      expect.arrayContaining(["DURATION_EXCEEDS_CEILING", "CLIENT_PINGS_EXCEED_LIMIT"]),
    );
    // The record relabelled but the plan left at eight hours, and a mixed record.
    const recordOnly = relabel(
      q8.dir,
      FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      PLAN_8H.policy,
    );
    failsClosed(recordOnly);
    expect(recordOnly.integrity.problems).toContain("PLAN_POLICY_MISMATCH");
    for (const mixed of [
      { ...M8.watchPolicy, policyId: M210.watchPolicy.policyId },
      { ...M210.watchPolicy, policyId: M8.watchPolicy.policyId },
    ]) {
      failsClosed(relabel(q8.dir, mixed, PLAN_8H.policy));
    }

    // The reverse: four quiet hours cannot claim the eight-hour policy.
    const quiet4 = await captureWatch({
      script: [{ atMs: 600, data: ACK }],
      limits: FOUR_HOUR_RECONNECT_WATCH_LIMITS,
    });
    const q4 = sealM210(quiet4, null, {
      terminalCause: ENDED,
      runName: "m210-quiet",
      clock: () => START_MS + 14_500_000,
    });
    expect(verifyWatchEvidence(q4.dir).integrity).toEqual({ ok: true, problems: [] });
    const q4as8 = relabel(q4.dir, M8.watchPolicy, PLAN_8H.policy);
    failsClosed(q4as8);
    expect(outsidePolicy(q4as8)).toEqual(
      expect.arrayContaining(["WATCH_STARTED_CEILING_MISMATCH", "CEILING_NOT_REACHED"]),
    );
  });

  it("DH-03: a confirmed capture after four hours, relabelled as the four-hour delayed-market policy, fails both as recorded and with its start event rewritten", async () => {
    const env = await captureLate8h();
    const validation = await validateM8(env, freshLate8h(env));
    const sealed = sealM8(env, validation, { terminalCause: COMPLETED, runName: "m8-late" });
    expect(verifyWatchEvidence(sealed.dir)).toMatchObject({ selectionConfirmed: true });
    const asM210 = relabel(
      sealed.dir,
      FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      PLAN_M210.policy,
    );
    failsClosed(asM210);
    // Both delayed-market policies share their validation limits, so the context agrees; the watch
    // history contradicts the four-hour collector limits.
    expect(asM210.integrity.problems).toEqual([
      "WATCH_OUTSIDE_POLICY:WATCH_STARTED_CEILING_MISMATCH",
      "WATCH_OUTSIDE_POLICY:DURATION_EXCEEDS_CEILING",
      "WATCH_OUTSIDE_POLICY:CLIENT_PINGS_EXCEED_LIMIT",
    ]);
    const full = relabel(
      sealed.dir,
      FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      PLAN_M210.policy,
      {
        [WATCH_EVIDENCE_FILES.watchObservations]: (w) => {
          w.reviewedWatchPolicy = clone(FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY);
          w.watchResult.observations.events[0].details.watchCeilingMs = 14_400_000;
        },
      },
    );
    expect(full).toMatchObject({
      verified: false,
      selectionConfirmed: false,
      confirmedTarget: null,
    });
    expect(full.integrity.ok).toBe(false);
    expect(outsidePolicy(full)).toEqual(
      expect.arrayContaining(["DURATION_EXCEEDS_CEILING", "CLIENT_PINGS_EXCEED_LIMIT"]),
    );
  });

  it("DH-04: a cancellation during the 210 s wait near eight hours seals and verifies as a valid, unconfirmed run", async () => {
    const env = await captureLate8h();
    const controller = new AbortController();
    env.sched.at(LATE_8H_R + 100_000, () => controller.abort());
    const calls: string[] = [];
    const cancelled = await validateM8(env, freshLate8h(env, { calls }), controller.signal);
    expect(cancelled).toMatchObject({
      outcome: "OPERATOR_CANCELLED",
      reason: "OPERATOR_CANCELLED: during the scheduled market-check wait",
      httpAttempts: 1,
    });
    expect(calls).toHaveLength(1);
    const sealed = sealM8(env, cancelled, {
      terminalCause: { code: "OPERATOR_CANCELLED", stage: "VALIDATION", detail: null },
      runName: "m8-cancel-during-wait",
    });
    expect(sealed.result).toMatchObject({ ok: true, recordedOutcome: "OPERATOR_CANCELLED" });
    expect(verifyWatchEvidence(sealed.dir)).toMatchObject({
      integrity: { ok: true, problems: [] },
      verified: true,
      selectionConfirmed: false,
      confirmedTarget: null,
      recordedOutcome: "OPERATOR_CANCELLED",
      rederivation: { status: "NOT_ELIGIBLE", recordedOutcome: "OPERATOR_CANCELLED" },
    });
  });
});
