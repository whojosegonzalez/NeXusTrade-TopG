/**
 * [SYNTHETIC TEST CONTEXT] Bounded CPMM LP screen, contract revision 4 acceptance cases LS01-LS43
 * (docs/research-planning/cpmm-lp-screen-step7-contract.md).
 *
 * Offline only. Every pool, vault, mint, response, credential and time here is SYNTHETIC. The
 * transport is an injected fake fetch, the clock and timers are a virtual scheduler, and the real
 * `PaperRequestSession` sits between them. Acquisition dependencies are sealed by the accepted
 * acquisition sealer into temporary directories. Nothing reads `data/`, the network or a credential
 * file, and nothing is written outside the temporary directories.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createAuthoritativeCpmmSplVaultBuffer,
  createAuthoritativeRaydiumCpmmBuffer,
  FIXTURE_CPMM_POOL_ADDRESS,
  FIXTURE_CPMM_TOKEN_0_VAULT,
  FIXTURE_CPMM_TOKEN_1_VAULT,
} from "../research/pilot/fixtures/AuthoritativeCpmmFixtures.js";
import { CpmmPoolAccountAcquisition } from "../candidate-scanner/CpmmPoolAccountAcquisition.js";
import {
  PaperRequestSession,
  type PaperRequestDispatch,
  type PaperRequestExchange,
} from "../candidate-scanner/PaperRequestSession.js";
import { sealCpmmPoolAcquisitionEvidence } from "./cpmm-pool-acquisition-evidence.js";
import {
  CPMM_LP_SCREEN_COMPONENT_SOURCES,
  CPMM_LP_SCREEN_COMPONENT_VERSIONS,
} from "./cpmm-lp-screen-components.js";
import {
  LP_SCREEN_EXIT_CODES as X,
  LP_SCREEN_LIMITS,
  LP_SCREEN_NON_CERTIFICATIONS,
  LP_SCREEN_PURPOSES,
  cpmmLpMintAddress,
  lpScreenBatchRequestBody,
  lpScreenDiscoveryRequestBody,
  lpScreenGateAdmits,
  lpScreenPlanDigest,
  lpScreenSection,
  rankLpScreenPasses,
  reconstructBatchInputs,
  runCpmmLpScreenCli,
  verifyLpScreenEvidence,
  type LpScreenCliDeps,
  type LpScreenRunResult,
  type LpScreenSessionFactory,
  type LpScreenVerification,
} from "./cpmm-lp-screen.js";

// ---------------------------------------------------------------------------------------------
// Synthetic identities and fixtures
// ---------------------------------------------------------------------------------------------

const CPMM_PROGRAM = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
const CPMM_AUTHORITY = "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL";
const SPL_TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const WSOL = "So11111111111111111111111111111111111111112";
const POOL = FIXTURE_CPMM_POOL_ADDRESS;
const VAULT0 = FIXTURE_CPMM_TOKEN_0_VAULT;
const VAULT1 = FIXTURE_CPMM_TOKEN_1_VAULT;
/** Sorts before WSOL, so it is token_0. */
const CANDIDATE = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const OTHER_MINT = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
const OTHER_VAULT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

const SECRET = "lpScr33nSecr3tKey4242";
const RPC_URL = `https://rpc.lp-screen.example.test/?api-key=${SECRET}`;

const START = 1_800_000_000_000;
const DEADLINE = START + LP_SCREEN_LIMITS.lifetimeMs;
const ACQ_SLOT = 300_000_000;
const DISC_SLOT = 300_000_500;
const BATCH_SLOT = 300_000_600;
const ROOT_SEGMENTS = ["data", "research", "cpmm-lp-screens"];
const ACQ_SEGMENTS = ["data", "research", "cpmm-acquisitions"];

let LP_MINT = "";
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

const TMP = mkdtempSync(path.join(tmpdir(), "cpmm-lp-screen-test-"));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});
let dirCounter = 0;
const freshDir = (label: string) => {
  const d = path.join(TMP, `${label}-${++dirCounter}`);
  mkdirSync(d);
  return d;
};

interface PoolOptions {
  lpMint?: string;
  lpSupply?: bigint;
  token1Mint?: string;
  vault0?: string;
  length?: number;
}

function poolBytes(o: PoolOptions = {}): Buffer {
  if (o.length !== undefined) return Buffer.alloc(o.length);
  return createAuthoritativeRaydiumCpmmBuffer({
    authBump: 253,
    token0MintBase58: CANDIDATE,
    token1MintBase58: o.token1Mint ?? WSOL,
    token0VaultBase58: o.vault0 ?? VAULT0,
    token1VaultBase58: VAULT1,
    token0ProgramBase58: SPL_TOKEN,
    mint0Decimals: 6,
    mint1Decimals: 9,
    lpMintDecimals: 9,
    lpMintBase58: o.lpMint ?? LP_MINT,
    lpSupply: o.lpSupply ?? 1_000_100n,
    status: 0,
    creatorFeeOn: 0,
    enableCreatorFee: false,
  });
}

const vaultBytes = (mint: string, raw: bigint) =>
  createAuthoritativeCpmmSplVaultBuffer({
    mintBase58: mint,
    ownerBase58: CPMM_AUTHORITY,
    rawAmount: raw,
    state: 1,
  });

/** 82-byte SPL mint at literal offsets: 0 tag, 4 authority, 36 supply, 44 decimals, 45 init. */
function mintBytes(supply: bigint): Buffer {
  const full = Buffer.alloc(82);
  full.set([1, 0, 0, 0], 0);
  full.set(new PublicKey(CPMM_AUTHORITY).toBytes(), 4);
  full.writeBigUInt64LE(supply, 36);
  full[44] = 9;
  full[45] = 1;
  return full;
}

function account(bytes: Buffer, owner: string) {
  return {
    data: [bytes.toString("base64"), "base64"],
    executable: false,
    lamports: 2_039_280,
    owner,
    rentEpoch: 0,
    space: bytes.length,
  };
}

const rpcBody = (id: unknown, slot: number, value: unknown, apiVersion = "2.2.0") =>
  JSON.stringify({ jsonrpc: "2.0", id, result: { context: { slot, apiVersion }, value } });

interface BatchOptions {
  mintSupply?: bigint;
  lpSupply?: bigint;
  slot?: number;
  apiVersion?: string;
}
const batchValue = (o: BatchOptions = {}) => [
  account(poolBytes({ lpSupply: o.lpSupply ?? 1_000_100n }), CPMM_PROGRAM),
  account(vaultBytes(CANDIDATE, 10_000_000_000n), SPL_TOKEN),
  account(vaultBytes(WSOL, 50_000_000_000n), SPL_TOKEN),
  account(mintBytes(o.mintSupply ?? 50_000n), SPL_TOKEN),
];
const batchBody = (id: unknown, o: BatchOptions = {}) =>
  rpcBody(id, o.slot ?? BATCH_SLOT, batchValue(o), o.apiVersion);
const discoveryBody = (
  id: unknown,
  pool: Buffer = poolBytes(),
  owner = CPMM_PROGRAM,
  apiVersion?: string,
) => rpcBody(id, DISC_SLOT, [account(pool, owner)], apiVersion);

// ---------------------------------------------------------------------------------------------
// Virtual time, fake transport and signals
// ---------------------------------------------------------------------------------------------

interface VirtualTimer {
  readonly at: number;
  readonly seq: number;
  readonly fn: () => void;
  cancelled: boolean;
}

/**
 * `@solana/web3.js` 3.x derives PDAs through `crypto.subtle`, which completes on the thread pool in
 * real time. The scheduler waits for those calls before stepping virtual time, so a slow digest can
 * neither look idle nor let a timer fire early.
 */
let realAsyncPending = 0;
function trackSubtleCrypto(): () => void {
  const subtle = globalThis.crypto.subtle as unknown as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >;
  const originals = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  for (const name of ["digest", "importKey"]) {
    const original = subtle[name]!;
    originals.set(name, original);
    Object.defineProperty(subtle, name, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        realAsyncPending++;
        return original.apply(subtle, args).finally(() => realAsyncPending--);
      },
    });
  }
  return () => {
    for (const name of originals.keys()) delete subtle[name];
  };
}
let restoreSubtleCrypto: (() => void) | null = null;
beforeAll(() => {
  restoreSubtleCrypto = trackSubtleCrypto();
});
afterAll(() => restoreSubtleCrypto?.());

function virtualTime(start: number) {
  let now = start;
  let seq = 0;
  let armed: number[] = [];
  const queue: VirtualTimer[] = [];
  const clock = () => {
    if (armed.length > 0) now = armed.shift()!;
    return now;
  };
  const timers = {
    setTimeout: (fn: () => void, ms: number) => {
      const t: VirtualTimer = { at: now + Math.max(0, ms), seq: ++seq, fn, cancelled: false };
      queue.push(t);
      return t;
    },
    clearTimeout: (handle: unknown) => {
      if (handle) (handle as VirtualTimer).cancelled = true;
    },
  };
  async function run<T>(p: Promise<T>): Promise<T> {
    let settled = false;
    p.then(
      () => (settled = true),
      () => (settled = true),
    );
    for (let step = 0; step < 10_000; step++) {
      let realWaits = 0;
      for (let i = 0; i < 40; i++) {
        await new Promise<void>((r) => setImmediate(r));
        if (settled) return p;
        if (realAsyncPending > 0) {
          if (++realWaits > 20_000) throw new Error("virtual time: real async work never settled");
          await new Promise<void>((r) => setTimeout(r, 1));
          i = -1;
        }
      }
      const live = queue.filter((t) => !t.cancelled).sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = live[0];
      if (next === undefined) throw new Error("virtual time: nothing left to run");
      queue.splice(queue.indexOf(next), 1);
      now = Math.max(now, next.at);
      next.fn();
    }
    throw new Error("virtual time: runaway");
  }
  return {
    clock,
    timers,
    run,
    set: (ms: number) => {
      now = ms;
    },
    /** The next reads return these values in order (then the last value stays). */
    arm: (...readings: number[]) => {
      armed = readings;
    },
  };
}

interface Reply {
  status?: number;
  body?: string | Buffer;
  headers?: Record<string, string>;
  latencyMs?: number;
  bumpToMs?: number;
  hang?: boolean;
  onCall?: () => void;
}
interface SentRequest {
  readonly id: number;
  readonly keys: string[];
  readonly minContextSlot: number | undefined;
  readonly body: string;
}
type Responder = (req: SentRequest) => Reply;

const defaultDiscovery: Responder = (r) => ({ body: discoveryBody(r.id), latencyMs: 300 });
const defaultBatch: Responder = (r) => ({ body: batchBody(r.id), latencyMs: 400 });

function fakeSignals(o: { failRemove?: boolean } = {}) {
  const listeners = new Map<string, () => void>();
  return {
    on: (s: string, f: () => void) => {
      listeners.set(s, f);
    },
    removeListener: (s: string) => {
      if (o.failRemove) throw new Error("synthetic remove failure");
      listeners.delete(s);
    },
    emit: (s = "SIGINT") => listeners.get(s)?.(),
  };
}

interface Harness {
  readonly root: string;
  readonly vt: ReturnType<typeof virtualTime>;
  readonly calls: SentRequest[];
  readonly urls: string[];
  readonly signals: ReturnType<typeof fakeSignals>;
  readonly fetch: typeof fetch;
  discovery: Responder;
  batch: Responder;
}

function harness(
  o: { discovery?: Responder; batch?: Responder; failRemove?: boolean } = {},
): Harness {
  const root = freshDir("root");
  mkdirSync(path.join(root, ...ROOT_SEGMENTS), { recursive: true });
  mkdirSync(path.join(root, ...ACQ_SEGMENTS), { recursive: true });
  const vt = virtualTime(START);
  const calls: SentRequest[] = [];
  const urls: string[] = [];
  const h: Harness = {
    root,
    vt,
    calls,
    urls,
    signals: fakeSignals({ failRemove: o.failRemove ?? false }),
    discovery: o.discovery ?? defaultDiscovery,
    batch: o.batch ?? defaultBatch,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(String(url));
      const body = String(init?.body);
      const parsed = JSON.parse(body) as {
        id: number;
        params: [string[], { minContextSlot?: number }];
      };
      const req: SentRequest = {
        id: parsed.id,
        keys: parsed.params[0],
        minContextSlot: parsed.params[1].minContextSlot,
        body,
      };
      calls.push(req);
      const reply = (req.keys.length === 1 ? h.discovery : h.batch)(req);
      reply.onCall?.();
      if (reply.bumpToMs !== undefined) vt.set(reply.bumpToMs);
      return new Promise<Response>((resolve, reject) => {
        const signal = init?.signal;
        const onAbort = () => reject(new DOMException("aborted", "AbortError"));
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        if (reply.hang) return;
        const deliver = () =>
          resolve(
            new Response(
              typeof reply.body === "string" || reply.body === undefined
                ? (reply.body ?? "")
                : new Uint8Array(reply.body),
              {
                status: reply.status ?? 200,
                ...(reply.headers ? { headers: reply.headers } : {}),
              },
            ),
          );
        if (!reply.latencyMs) deliver();
        else vt.timers.setTimeout(deliver, reply.latencyMs);
      });
    }) as typeof fetch,
  };
  return h;
}

// ---------------------------------------------------------------------------------------------
// Acquisition dependencies, sealed by the accepted sealer
// ---------------------------------------------------------------------------------------------

let ACQ_DIR = "";
let OTHER_ACQ_DIR = "";

async function sealAcquisition(runId: string, slot: number): Promise<string> {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(500_000);
  const projectRoot = freshDir("acq");
  const acquirer = new CpmmPoolAccountAcquisition();
  const limits = {
    pacingMs: 2500,
    timeoutMs: 1000,
    maxResponseBytes: 4096,
    deadlineMs: Date.now() + 8000,
  };
  const accounts = [
    { address: POOL, data: poolBytes(), owner: CPMM_PROGRAM },
    { address: VAULT0, data: vaultBytes(CANDIDATE, 10_000_000_000n), owner: SPL_TOKEN },
    { address: VAULT1, data: vaultBytes(WSOL, 50_000_000_000n), owner: SPL_TOKEN },
  ];
  const session = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    clock: () => Date.now(),
    timers: { setTimeout, clearTimeout },
    limits: {
      lifetimeMs: 10_000,
      maxHttpAttempts: 2,
      requestTimeoutMs: limits.timeoutMs,
      lanes: {
        SOLANA_RPC: { pacingMs: 2500, maxResponseBytes: 4096, maxAttempts: 2 },
        RUGCHECK: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
        SOLANA_TRACKER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
        DEXSCREENER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
      },
    },
    fetchFn: async (_url, init) => {
      const { id, params } = JSON.parse(String(init?.body)) as { id: number; params: [string[]] };
      return new Response(
        rpcBody(
          id,
          slot,
          params[0].map((address) => {
            const a = accounts.find((entry) => entry.address === address)!;
            return account(a.data, a.owner);
          }),
        ),
      );
    },
    onExchangeComplete: (e) => acquirer.onExchangeComplete(e),
  });
  try {
    session.open();
    const pending = acquirer.acquire({
      session,
      target: { poolAddress: POOL, candidateMint: CANDIDATE },
      url: RPC_URL,
      deadlineMs: limits.deadlineMs,
      timeoutMs: limits.timeoutMs,
      maxResponseBytes: limits.maxResponseBytes,
      timers: { setTimeout, clearTimeout },
    });
    await vi.advanceTimersByTimeAsync(3000);
    const result = await pending;
    const sealed = sealCpmmPoolAcquisitionEvidence({
      projectRoot,
      runId,
      target: { poolAddress: POOL, candidateMint: CANDIDATE },
      limits,
      ledger: session.getLedgerSince(0),
      result,
      credentials: { urls: [RPC_URL], additional: [SECRET] },
    });
    if (!sealed.ok) throw new Error(`acquisition fixture seal failed: ${sealed.code}`);
    return sealed.outDir;
  } finally {
    session.stop("TEST_DONE");
    vi.useRealTimers();
  }
}

beforeAll(async () => {
  const [pda] = await PublicKey.findProgramAddress(
    [Buffer.from("pool_lp_mint"), new PublicKey(POOL).toBytes()],
    new PublicKey(CPMM_PROGRAM),
  );
  LP_MINT = pda.toBase58();
  ACQ_DIR = await sealAcquisition("acq-lp-screen", ACQ_SLOT);
  OTHER_ACQ_DIR = await sealAcquisition("acq-lp-screen-other", ACQ_SLOT + 1);
});

/** Copies a sealed acquisition into the harness root; returns its project-relative path. */
function installAcquisition(h: Harness, from = ACQ_DIR, name = path.basename(from)): string {
  cpSync(from, path.join(h.root, ...ACQ_SEGMENTS, name), { recursive: true });
  return [...ACQ_SEGMENTS, name].join("/");
}

// ---------------------------------------------------------------------------------------------
// CLI helpers and bundle editing
// ---------------------------------------------------------------------------------------------

const outArg = (runId = "cpmm-lp-screen-01") => [...ROOT_SEGMENTS, runId].join("/");
const discoveryArgs = (runId?: string) => [
  "--pool",
  POOL,
  "--mint",
  CANDIDATE,
  "--out-dir",
  outArg(runId),
];
const retainedArgs = (acq: string, runId?: string) => [
  ...discoveryArgs(runId),
  "--acquisition-dir",
  acq,
];

function cliDeps(h: Harness, extra: Partial<LpScreenCliDeps> = {}): LpScreenCliDeps {
  return {
    projectRoot: h.root,
    env: { SOLANA_RPC_URL: RPC_URL },
    loadEnvironment: () => undefined,
    fetchFn: h.fetch,
    clock: h.vt.clock,
    timers: h.vt.timers,
    signals: h.signals,
    log: () => undefined,
    ...extra,
  };
}

async function live(h: Harness, args: string[], extra: Partial<LpScreenCliDeps> = {}) {
  return h.vt.run(runCpmmLpScreenCli([...args, "--live"], cliDeps(h, extra)));
}

const runDir = (h: Harness, r: LpScreenRunResult) => path.join(h.root, ...r.outDir!.split("/"));
const acqPath = (h: Harness, rel: string) => path.join(h.root, ...rel.split("/"));

async function verifyRun(h: Harness, r: LpScreenRunResult, acq: string | null = null) {
  return verifyLpScreenEvidence(runDir(h, r), {
    acquisitionDir: acq === null ? null : acqPath(h, acq),
  });
}

/** Loosely typed evidence JSON, edited field by field in the tamper tests. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

function readJson(dir: string, name: string): Json {
  return JSON.parse(readFileSync(path.join(dir, ...name.split("/")), "utf8")) as Json;
}
function writeJson(dir: string, name: string, value: unknown): void {
  writeFileSync(path.join(dir, ...name.split("/")), JSON.stringify(value, null, 2) + "\n");
}
function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "exchanges")
      for (const inner of readdirSync(path.join(dir, name))) out.push(`exchanges/${inner}`);
    else out.push(name);
  }
  return out.sort();
}
/** Recomputes the manifest over the current files, as a resealing editor would. */
function reseal(dir: string): void {
  const files = listFiles(dir)
    .filter((f) => f !== "evidence-manifest.json")
    .map((f) => {
      const bytes = readFileSync(path.join(dir, ...f.split("/")));
      return { path: f, sha256: sha(bytes), bytes: bytes.length };
    });
  writeJson(dir, "evidence-manifest.json", { kind: "CPMM_LP_SCREEN_MANIFEST", version: 1, files });
}
function resealPlan(dir: string): void {
  const plan = readJson(dir, "plan.json");
  delete plan.planDigestSha256;
  writeJson(dir, "plan.json", { ...plan, planDigestSha256: lpScreenPlanDigest(plan) });
}
/** Copies a sealed bundle to a fresh location with the same run-ID basename. */
function copyBundle(h: Harness, r: LpScreenRunResult): string {
  const to = path.join(freshDir("tamper"), path.basename(runDir(h, r)));
  cpSync(runDir(h, r), to, { recursive: true });
  return to;
}
function editExchangeBody(dir: string, file: string, body: Buffer): void {
  const ex = readJson(dir, file);
  ex.response.storedBase64 = body.toString("base64");
  ex.response.storedBytes = body.length;
  ex.response.storedSha256 = sha(body);
  ex.response.retainedSha256 = sha(body);
  ex.response.retainedBytes = body.length;
  ex.response.observedBytes = body.length;
  writeJson(dir, file, ex);
}
function allEvidenceText(dir: string): string {
  return listFiles(dir)
    .map((f) => {
      const text = readFileSync(path.join(dir, ...f.split("/")), "utf8");
      const decoded = [...text.matchAll(/"storedBase64": "([A-Za-z0-9+/=]*)"/g)]
        .map((m) => Buffer.from(m[1]!, "base64").toString("latin1"))
        .join("\n");
      return `${text}\n${decoded}`;
    })
    .join("\n");
}

function sessionHooks(hooks: {
  capture?: (s: PaperRequestSession) => void;
  precondition?: (purpose: string) => (() => string | null) | undefined;
  afterDispatch?: (purpose: string, result: PaperRequestExchange) => void;
  sessionClockShift?: number;
}): LpScreenSessionFactory {
  return (opts) => {
    const shift = hooks.sessionClockShift ?? 0;
    const s = new PaperRequestSession(
      shift === 0 ? opts : { ...opts, clock: () => opts.clock!() + shift },
    );
    hooks.capture?.(s);
    const dispatch = s.dispatch.bind(s);
    s.dispatch = async (req: PaperRequestDispatch) => {
      const pre = hooks.precondition?.(req.purpose);
      const r = await dispatch(pre ? { ...req, precondition: pre } : req);
      hooks.afterDispatch?.(req.purpose, r);
      return r;
    };
    return s;
  };
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("CPMM LP screen: inert modes, retained path and the acquisition dependency", () => {
  it("LS01: import, --help and dry runs on both paths load, open, send and write nothing", async () => {
    const h = harness();
    const acq = installAcquisition(h);
    const before = listFiles(path.join(h.root, ...ROOT_SEGMENTS));
    const loadEnvironment = vi.fn();
    const help = await runCpmmLpScreenCli(["--help"], cliDeps(h, { loadEnvironment }));
    expect(help.exitCode).toBe(X.OK);
    expect(help.planDigestSha256).toMatch(/^[0-9a-f]{64}$/);
    for (const args of [discoveryArgs(), retainedArgs(acq)]) {
      const logs: string[] = [];
      const r = await runCpmmLpScreenCli(
        args,
        cliDeps(h, { loadEnvironment, log: (l) => logs.push(l) }),
      );
      expect(r.mode).toBe("DRY_RUN");
      expect(r.exitCode).toBe(X.OK);
      expect(logs.some((l) => l.includes(`Plan digest (sha256): ${r.planDigestSha256}`))).toBe(
        true,
      );
    }
    expect(loadEnvironment).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(0);
    expect(listFiles(path.join(h.root, ...ROOT_SEGMENTS))).toEqual(before);
  });

  it("LS02/LS35: retained path sends exactly one batch at the acquisition floor and reproduces PASS", async () => {
    const h = harness();
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq));
    expect(r.exitCode).toBe(X.OK);
    expect(h.calls).toHaveLength(1);
    expect(h.urls).toEqual([RPC_URL]);
    expect(h.calls[0]!.keys).toEqual([POOL, VAULT0, VAULT1, LP_MINT]);
    expect(h.calls[0]!.minContextSlot).toBe(ACQ_SLOT);
    expect(h.calls.some((c) => c.keys.includes(CANDIDATE))).toBe(false);
    expect(r.run!.screen.screenResult).toBe("PASS");
    expect(r.run!.screen.burnedShare).toEqual({ burned: "950000", issued: "1000000" });
    expect(r.run!.screen.burnedShareBasisPoints).toBe(9500);
    expect(r.run!.screen.marginBasisPoints).toBe(500);
    const plan = readJson(runDir(h, r), "plan.json");
    expect(plan.acquisition).toMatchObject({
      contextSlot: ACQ_SLOT,
      vault0: VAULT0,
      vault1: VAULT1,
    });
    const v = await runCpmmLpScreenCli(["--verify", r.outDir!, "--acquisition-dir", acq], {
      projectRoot: h.root,
      log: () => undefined,
    });
    expect(v.exitCode).toBe(X.OK);
    expect(v.verification!.computedStatus).toBe("REPRODUCED");
    expect(lpScreenGateAdmits(v.verification!)).toBe(true);
    const screen = readJson(runDir(h, r), "screen.json");
    expect(screen.nonCertifications).toEqual(LP_SCREEN_NON_CERTIFICATIONS);
    expect(Object.values(screen.nonCertifications).every((x) => x === false)).toBe(true);
    expect(allEvidenceText(runDir(h, r))).not.toContain(SECRET);
  });

  it("LS03: an acquisition slot days older than the batch slot is accepted as the floor", async () => {
    const h = harness({ batch: (q) => ({ body: batchBody(q.id, { slot: ACQ_SLOT + 600_000 }) }) });
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq));
    expect(h.calls[0]!.minContextSlot).toBe(ACQ_SLOT);
    expect(r.run!.screen.screenResult).toBe("PASS");
    expect(r.exitCode).toBe(X.OK);
  });

  it("LS04: a retained bundle needs --acquisition-dir; a discovery bundle refuses it (exit 1)", async () => {
    const h = harness();
    const acq = installAcquisition(h);
    const retained = await live(h, retainedArgs(acq, "cpmm-lp-screen-01"));
    const discovery = await live(h, discoveryArgs("cpmm-lp-screen-02"));
    const a = await verifyRun(h, retained, null);
    expect([a.exitCode, a.failure]).toEqual([X.INVALID, "ACQUISITION_DEPENDENCY_REQUIRED"]);
    const b = await verifyRun(h, discovery, acq);
    expect([b.exitCode, b.failure]).toEqual([X.INVALID, "ACQUISITION_DEPENDENCY_NOT_APPLICABLE"]);
    const cli = await runCpmmLpScreenCli(["--verify", retained.outDir!], {
      projectRoot: h.root,
      log: () => undefined,
    });
    expect(cli.exitCode).toBe(X.INVALID);
  });

  it("LS05: another valid acquisition, or one resealed after a byte change, is a digest mismatch (exit 4)", async () => {
    const h = harness();
    const acq = installAcquisition(h);
    const other = installAcquisition(h, OTHER_ACQ_DIR);
    const r = await live(h, retainedArgs(acq));
    const v = await verifyRun(h, r, other);
    expect([v.exitCode, v.failure]).toEqual([X.CONTRADICTION, "ACQUISITION_DIGEST_MISMATCH"]);
    // A byte change inside the bound acquisition after the run fails its own integrity check.
    const brokenDir = acqPath(h, acq);
    const victim = readdirSync(brokenDir).find(
      (f) => f.endsWith(".json") && !f.includes("manifest"),
    )!;
    const text = readFileSync(path.join(brokenDir, victim), "utf8");
    writeFileSync(path.join(brokenDir, victim), text.replace(/"(\d)/, '"9'));
    const w = await verifyRun(h, r, acq);
    expect(w.exitCode).toBe(X.CONTRADICTION);
    expect(w.failure).toMatch(/^ACQUISITION_(NOT_VERIFIED|DIGEST_MISMATCH)$/);
  });

  it("LS06: the plan's slot or a vault edited and resealed is a binding mismatch (exit 4)", async () => {
    const h = harness();
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq));
    for (const edit of [
      // The declared requests are edited with the acquisition, so the plan stays canonical
      // and the edit reaches the acquisition binding (an incoherent edit is PLAN:REQUESTS, LV3).
      (p: Json) => {
        p.acquisition.contextSlot = ACQ_SLOT - 1;
        p.requests[0].minContextSlot = ACQ_SLOT - 1;
      },
      (p: Json) => {
        p.acquisition.vault0 = OTHER_VAULT;
        p.requests[0].keys[1] = OTHER_VAULT;
      },
    ]) {
      const dir = copyBundle(h, r);
      const plan = readJson(dir, "plan.json");
      edit(plan);
      writeJson(dir, "plan.json", plan);
      resealPlan(dir);
      reseal(dir);
      const v = await verifyLpScreenEvidence(dir, { acquisitionDir: acqPath(h, acq) });
      expect([v.exitCode, v.failure]).toEqual([X.CONTRADICTION, "ACQUISITION_BINDING_MISMATCH"]);
    }
  });

  it("LS07: an acquisition for another mint, or one failing integrity, is refused before configuration", async () => {
    const h = harness();
    const acq = installAcquisition(h);
    const loadEnvironment = vi.fn();
    const otherMint = await live(
      h,
      ["--pool", POOL, "--mint", OTHER_MINT, "--out-dir", outArg(), "--acquisition-dir", acq],
      { loadEnvironment },
    );
    expect(otherMint.exitCode).toBe(X.INVALID);
    expect(otherMint.error).toMatch(/ACQUISITION_TARGET_MISMATCH/);
    const broken = installAcquisition(h, ACQ_DIR, "acq-lp-screen-broken");
    const brokenDir = acqPath(h, broken);
    rmSync(path.join(brokenDir, readdirSync(brokenDir).find((f) => f.includes("manifest"))!));
    const failing = await live(h, retainedArgs(broken), { loadEnvironment });
    expect(failing.exitCode).toBe(X.INVALID);
    expect(failing.error).toMatch(/ACQUISITION_NOT_VERIFIED/);
    expect(loadEnvironment).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(0);
    expect(existsSync(path.join(h.root, ...ROOT_SEGMENTS, "cpmm-lp-screen-01"))).toBe(false);
  });
});

describe("CPMM LP screen: discovery path, rebuild and binding", () => {
  it("LS08/LS35: discovery sends two paced requests; the batch is byte-equal to the rebuild", async () => {
    const h = harness();
    const r = await live(h, discoveryArgs());
    expect(r.exitCode).toBe(X.OK);
    expect(h.calls).toHaveLength(2);
    const [d, b] = r.run!.ledger;
    expect(b!.dispatchedAtMs - d!.dispatchedAtMs).toBeGreaterThanOrEqual(2_500);
    expect(h.calls[0]!.body).toBe(lpScreenDiscoveryRequestBody(h.calls[0]!.id, POOL));
    expect(h.calls[1]!.body).toBe(
      lpScreenBatchRequestBody(h.calls[1]!.id, [POOL, VAULT0, VAULT1, LP_MINT], DISC_SLOT),
    );
    const v = await verifyRun(h, r);
    expect([v.exitCode, v.computedStatus]).toEqual([X.OK, "REPRODUCED"]);
  });

  it("LS09: a batch request naming other vaults, LP mint or floor, resealed, fails binding after the rebuild", async () => {
    const h = harness();
    const r = await live(h, discoveryArgs());
    const id = h.calls[1]!.id;
    for (const body of [
      lpScreenBatchRequestBody(id, [POOL, OTHER_VAULT, VAULT1, LP_MINT], DISC_SLOT),
      lpScreenBatchRequestBody(id, [POOL, VAULT0, VAULT1, OTHER_VAULT], DISC_SLOT),
      lpScreenBatchRequestBody(id, [POOL, VAULT0, VAULT1, LP_MINT], DISC_SLOT - 1),
    ]) {
      const dir = copyBundle(h, r);
      const ex = readJson(dir, "exchanges/lp-batch.json");
      ex.request = { body, sha256: sha(body) };
      writeJson(dir, "exchanges/lp-batch.json", ex);
      reseal(dir);
      const v = await verifyLpScreenEvidence(dir, { acquisitionDir: null });
      expect([v.exitCode, v.failure]).toEqual([
        X.CONTRADICTION,
        "EXCHANGE_BINDING_FAILED:2:REQUEST",
      ]);
    }
  });

  it("LS10: an edited discovery response rebuilds other vaults and the unchanged batch then fails binding", async () => {
    const h = harness();
    const r = await live(h, discoveryArgs());
    const dir = copyBundle(h, r);
    editExchangeBody(
      dir,
      "exchanges/discovery.json",
      Buffer.from(discoveryBody(h.calls[0]!.id, poolBytes({ vault0: OTHER_VAULT }))),
    );
    reseal(dir);
    const v = await verifyLpScreenEvidence(dir, { acquisitionDir: null });
    expect([v.exitCode, v.failure]).toEqual([X.CONTRADICTION, "EXCHANGE_BINDING_FAILED:2:REQUEST"]);
  });

  it("LS11: a non-PDA LP mint, wrong mints, wrong owner or length are faithful discovery refusals (exit 3)", async () => {
    const cases: [Buffer, string, RegExp][] = [
      [poolBytes({ lpMint: OTHER_VAULT }), CPMM_PROGRAM, /^DISCOVERY_REFUSED:LP_MINT_NOT_PDA$/],
      [
        poolBytes({ token1Mint: OTHER_MINT }),
        CPMM_PROGRAM,
        /^DISCOVERY_REFUSED:POOL_MINTS_NOT_CANDIDATE_AND_WSOL$/,
      ],
      [poolBytes(), SPL_TOKEN, /^DISCOVERY_REFUSED:POOL_PARSE_/],
      [
        poolBytes({ length: 600 }),
        CPMM_PROGRAM,
        /^DISCOVERY_REFUSED:POOL_PARSE_INVALID_BUFFER_LENGTH$/,
      ],
    ];
    for (const [pool, owner, expected] of cases) {
      const h = harness({ discovery: (q) => ({ body: discoveryBody(q.id, pool, owner) }) });
      const r = await live(h, discoveryArgs());
      expect(r.run!.outcome).toMatch(expected);
      expect(h.calls).toHaveLength(1);
      expect(r.exitCode).toBe(X.NO_SCREEN_RESULT);
      const v = await verifyRun(h, r);
      expect([v.exitCode, v.computedStatus]).toEqual([X.NO_SCREEN_RESULT, "REPRODUCED"]);
    }
  });

  it("LS12: a discovery response echoing the credential is used as received, stored redacted, verify exit 2", async () => {
    const h = harness({
      discovery: (q) => ({
        body: discoveryBody(q.id, poolBytes(), CPMM_PROGRAM, `echo-${SECRET}`),
      }),
    });
    const r = await live(h, discoveryArgs());
    expect(h.calls).toHaveLength(2);
    expect(r.run!.screen.screenResult).toBe("PASS");
    const ex = readJson(runDir(h, r), "exchanges/discovery.json");
    expect(["REDACTED", "WITHHELD"]).toContain(ex.response.state);
    expect(r.exitCode).toBe(X.EVIDENCE_LIMITED);
    const v = await verifyRun(h, r);
    expect(v.exitCode).toBe(X.EVIDENCE_LIMITED);
    expect(allEvidenceText(runDir(h, r))).not.toContain(SECRET);
    expect(allEvidenceText(runDir(h, r))).not.toContain(SECRET.slice(0, 8));
  });

  it("LS13: a batch with a discovery response the rebuild refuses is a batch without valid discovery", async () => {
    const h = harness();
    const r = await live(h, discoveryArgs());
    const dir = copyBundle(h, r);
    editExchangeBody(
      dir,
      "exchanges/discovery.json",
      Buffer.from(discoveryBody(h.calls[0]!.id, poolBytes({ lpMint: OTHER_VAULT }))),
    );
    reseal(dir);
    const v = await verifyLpScreenEvidence(dir, { acquisitionDir: null });
    expect([v.exitCode, v.failure]).toEqual([X.CONTRADICTION, "BATCH_WITHOUT_VALID_DISCOVERY"]);
  });

  it("LS39: a complete HTTP 500 discovery, HTML or rebuildable, is NO_BATCH and is never rebuilt", async () => {
    for (const body of ["<html><body>Internal error</body></html>", null]) {
      const h = harness({
        discovery: (q) => ({ status: 500, body: body ?? discoveryBody(q.id) }),
      });
      const r = await live(h, discoveryArgs());
      expect(r.run!.outcome).toBe("NO_BATCH:DISCOVERY_HTTP:500");
      expect(h.calls).toHaveLength(1);
      expect(r.run!.ledger).toHaveLength(1);
      expect(r.run!.discovery).toEqual({ classification: "DISCOVERY_HTTP:500", rebuild: null });
      const ex = readJson(runDir(h, r), "exchanges/discovery.json");
      expect(ex.response.bodyState).toBe("COMPLETE");
      expect(ex.response.state).toBe("ORIGINAL");
      expect(r.exitCode).toBe(X.NO_SCREEN_RESULT);
      const v = await verifyRun(h, r);
      expect([v.exitCode, v.computedStatus]).toEqual([X.NO_SCREEN_RESULT, "REPRODUCED"]);
    }
  });

  it("LS40: discovery classification order precedes the rebuild", async () => {
    const big = `{"jsonrpc":"2.0","id":1,"result":{"pad":"${"a".repeat(20_000)}"}}`;
    const cases: [Responder, RegExp][] = [
      [() => ({ hang: true }), /^NO_BATCH:DISCOVERY_TRANSPORT:REQUEST_TIMED_OUT$/],
      [() => ({ status: 429, body: "slow down" }), /^NO_BATCH:DISCOVERY_HTTP:429$/],
      [() => ({ body: big }), /^NO_BATCH:DISCOVERY_BODY_INCOMPLETE:RESPONSE_TOO_LARGE$/],
      [
        (q) => ({ body: discoveryBody(q.id), headers: { "content-length": "20000" } }),
        /^NO_BATCH:DISCOVERY_BODY_INCOMPLETE:RESPONSE_TOO_LARGE$/,
      ],
      [(q) => ({ body: discoveryBody(q.id + 1) }), /^DISCOVERY_REFUSED:RESPONSE_ID_MISMATCH$/],
    ];
    for (const [discovery, expected] of cases) {
      const h = harness({ discovery });
      const r = await live(h, discoveryArgs());
      expect(r.run!.outcome).toMatch(expected);
      expect(h.calls.filter((c) => c.keys.length === 4)).toHaveLength(0);
      expect(r.exitCode).toBe(X.NO_SCREEN_RESULT);
      const v = await verifyRun(h, r);
      expect([v.exitCode, v.computedStatus]).toEqual([X.NO_SCREEN_RESULT, "REPRODUCED"]);
    }
  });

  it("LS41: a 500 discovery edited to a batch run or to DISCOVERY_REFUSED is contradicted", async () => {
    const h = harness({ discovery: () => ({ status: 500, body: "<html>err</html>" }) });
    const r = await live(h, discoveryArgs());
    // (a) a batch entry and file added, outcome EVALUATED.
    const a = copyBundle(h, r);
    const ledger = readJson(a, "ledger.json");
    const d = ledger.entries[0];
    const batch = {
      ...d,
      seq: 2,
      purpose: LP_SCREEN_PURPOSES.batch,
      jsonRpcId: d.jsonRpcId + 1,
      dispatchedAtMs: d.dispatchedAtMs + 2_500,
      completedAtMs: d.dispatchedAtMs + 2_900,
      httpStatus: null,
      bodyComplete: false,
      error: "REQUEST_TIMED_OUT",
    };
    ledger.entries.push(batch);
    writeJson(a, "ledger.json", ledger);
    const body = lpScreenBatchRequestBody(
      batch.jsonRpcId,
      [POOL, VAULT0, VAULT1, LP_MINT],
      DISC_SLOT,
    );
    writeJson(a, "exchanges/lp-batch.json", {
      kind: "CPMM_LP_SCREEN_EXCHANGE",
      version: 1,
      seq: 2,
      purpose: batch.purpose,
      jsonRpcId: batch.jsonRpcId,
      httpStatus: null,
      bodyComplete: false,
      error: batch.error,
      completedAtMs: batch.completedAtMs,
      request: { body, sha256: sha(body) },
      response: {
        bodyState: "NOT_READ",
        maxResponseBytes: 16_384,
        observedBytes: null,
        retainedBytes: 0,
        retainedSha256: null,
        state: "NOT_CAPTURED",
        withheldReason: null,
        storedBase64: null,
        storedBytes: null,
        storedSha256: null,
      },
    });
    const screen = readJson(a, "screen.json");
    screen.outcome = "EVALUATED";
    writeJson(a, "screen.json", screen);
    reseal(a);
    const va = await verifyLpScreenEvidence(a, { acquisitionDir: null });
    expect([va.exitCode, va.failure]).toEqual([X.CONTRADICTION, "DISCOVERY_OUTCOME_CONTRADICTED"]);
    // (b) the outcome edited to DISCOVERY_REFUSED.
    const b = copyBundle(h, r);
    const s2 = readJson(b, "screen.json");
    s2.outcome = "DISCOVERY_REFUSED:LP_MINT_NOT_PDA";
    s2.screen.notEvaluatedReason = s2.outcome;
    writeJson(b, "screen.json", s2);
    reseal(b);
    const vb = await verifyLpScreenEvidence(b, { acquisitionDir: null });
    expect([vb.exitCode, vb.failure]).toEqual([X.CONTRADICTION, "DISCOVERY_OUTCOME_CONTRADICTED"]);
  });

  it("rebuild: the shared reconstruction returns the discovery vaults, LP mint and slot", async () => {
    const r = await reconstructBatchInputs(Buffer.from(discoveryBody(4)), 4, POOL, CANDIDATE);
    expect(r).toEqual({
      ok: true,
      inputs: { vault0: VAULT0, vault1: VAULT1, lpMint: LP_MINT, contextSlot: DISC_SLOT },
    });
    expect(await cpmmLpMintAddress(POOL)).toBe(LP_MINT);
  });
});

describe("CPMM LP screen: faithful provider refusals and byte accounting", () => {
  const malformed: [string, Responder, RegExp][] = [
    ["non-JSON", () => ({ body: "not json at all" }), /^EVALUATOR_REFUSED:RESPONSE_NOT_JSON$/],
    [
      "non-UTF-8",
      () => ({ body: Buffer.from([0xff, 0xfe, 0x7b, 0x80]) }),
      /^EVALUATOR_REFUSED:RESPONSE_NOT_JSON$/,
    ],
    [
      "JSON-RPC error",
      (q) => ({
        body: JSON.stringify({ jsonrpc: "2.0", id: q.id, error: { code: -32000, message: "x" } }),
      }),
      /^EVALUATOR_REFUSED:JSON_RPC_ERROR$/,
    ],
    [
      "id mismatch",
      (q) => ({ body: batchBody(q.id + 7) }),
      /^EVALUATOR_REFUSED:JSON_RPC_ID_MISMATCH$/,
    ],
    [
      "three accounts",
      (q) => ({ body: rpcBody(q.id, BATCH_SLOT, batchValue().slice(0, 3)) }),
      /^EVALUATOR_REFUSED:ACCOUNT_SET_INVALID$/,
    ],
    [
      "null account",
      (q) => ({ body: rpcBody(q.id, BATCH_SLOT, [...batchValue().slice(0, 3), null]) }),
      /^EVALUATOR_REFUSED:ACCOUNT_NOT_FOUND:3$/,
    ],
    [
      "wrong owner",
      (q) => {
        const value = batchValue();
        value[3] = account(mintBytes(50_000n), TOKEN_2022);
        return { body: rpcBody(q.id, BATCH_SLOT, value) };
      },
      /^EVALUATOR_REFUSED:LP_MINT_PROGRAM_UNSUPPORTED$/,
    ],
    [
      "slot below floor",
      (q) => ({ body: batchBody(q.id, { slot: ACQ_SLOT - 1 }) }),
      /^EVALUATOR_REFUSED:CONTEXT_SLOT_BELOW_MINIMUM$/,
    ],
    [
      "HTTP 429",
      () => ({ status: 429, body: "rate limited" }),
      /^EVALUATOR_REFUSED:REQUEST_NOT_OK$/,
    ],
    [
      "HTTP 500 HTML",
      () => ({ status: 500, body: "<html>oops</html>" }),
      /^EVALUATOR_REFUSED:REQUEST_NOT_OK$/,
    ],
  ];

  it("LS14: faithful malformed batch responses are stored exactly and reproduce as refusals (exit 3, never 4)", async () => {
    for (const [label, batch, expected] of malformed) {
      const h = harness({ batch });
      const acq = installAcquisition(h);
      const r = await live(h, retainedArgs(acq));
      expect(r.run!.screen.notEvaluatedReason, label).toMatch(expected);
      expect(r.exitCode, label).toBe(X.NO_SCREEN_RESULT);
      const ex = readJson(runDir(h, r), "exchanges/lp-batch.json");
      if (ex.response.bodyState !== "NOT_READ") {
        expect(ex.response.state, label).toBe("ORIGINAL");
        expect(ex.response.storedSha256, label).toBe(ex.response.retainedSha256);
      }
      const v = await verifyRun(h, r, acq);
      expect([v.exitCode, v.computedStatus], label).toEqual([X.NO_SCREEN_RESULT, "REPRODUCED"]);
    }
  });

  it("LS15: faithful malformed discovery responses are discovery refusals (exit 3, never 4)", async () => {
    const cases: [Responder, string][] = [
      [() => ({ body: "garbage" }), "DISCOVERY_REFUSED:RESPONSE_NOT_JSON"],
      [
        (q) => ({
          body: JSON.stringify({ jsonrpc: "2.0", id: q.id, error: { code: -32005, message: "x" } }),
        }),
        "DISCOVERY_REFUSED:RESPONSE_RPC_ERROR",
      ],
      [
        (q) => ({ body: rpcBody(q.id, DISC_SLOT, [null]) }),
        "DISCOVERY_REFUSED:RESPONSE_ACCOUNT_MISSING:POOL",
      ],
    ];
    for (const [discovery, expected] of cases) {
      const h = harness({ discovery });
      const r = await live(h, discoveryArgs());
      expect(r.run!.outcome).toBe(expected);
      expect(r.exitCode).toBe(X.NO_SCREEN_RESULT);
      const v = await verifyRun(h, r);
      expect(v.exitCode).toBe(X.NO_SCREEN_RESULT);
    }
  });

  it("LS16: a changed stored byte or an edited refusal code, resealed, is a contradiction (exit 4)", async () => {
    const h = harness({ batch: malformed[2]![1] });
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq));
    const a = copyBundle(h, r);
    const ex = readJson(a, "exchanges/lp-batch.json");
    const bytes = Buffer.from(ex.response.storedBase64, "base64");
    bytes[bytes.length - 2] = 0x20;
    ex.response.storedBase64 = bytes.toString("base64");
    ex.response.storedSha256 = sha(bytes);
    writeJson(a, "exchanges/lp-batch.json", ex);
    reseal(a);
    const va = await verifyLpScreenEvidence(a, { acquisitionDir: acqPath(h, acq) });
    expect([va.exitCode, va.failure]).toEqual([
      X.CONTRADICTION,
      "BYTE_ACCOUNTING_FAILED:1:ORIGINAL_SHA256",
    ]);
    const b = copyBundle(h, r);
    const screen = readJson(b, "screen.json");
    screen.screen.evaluation.code = "JSON_RPC_ID_MISMATCH";
    screen.screen.notEvaluatedReason = "EVALUATOR_REFUSED:JSON_RPC_ID_MISMATCH";
    writeJson(b, "screen.json", screen);
    reseal(b);
    const vb = await verifyLpScreenEvidence(b, { acquisitionDir: acqPath(h, acq) });
    expect([vb.exitCode, vb.failure, vb.computedStatus]).toEqual([
      X.CONTRADICTION,
      "MISMATCH:SCREEN",
      "MISMATCH",
    ]);
  });

  it("LS17: exchange fields that differ from the ledger, or an edited request with a matching digest, fail binding", async () => {
    const h = harness();
    const r = await live(h, discoveryArgs());
    const edits: [string, (e: Json) => void, string][] = [
      ["exchanges/lp-batch.json", (e) => (e.jsonRpcId += 1), "EXCHANGE_BINDING_FAILED:2:JSONRPCID"],
      [
        "exchanges/lp-batch.json",
        (e) => (e.httpStatus = 201),
        "EXCHANGE_BINDING_FAILED:2:HTTPSTATUS",
      ],
      [
        "exchanges/lp-batch.json",
        (e) => (e.bodyComplete = false),
        "EXCHANGE_BINDING_FAILED:2:BODYCOMPLETE",
      ],
      [
        "exchanges/lp-batch.json",
        (e) => (e.completedAtMs += 1),
        "EXCHANGE_BINDING_FAILED:2:COMPLETEDATMS",
      ],
      [
        "exchanges/discovery.json",
        (e) => {
          const body = (e.request.body as string).replace('"confirmed"', '"processed"');
          e.request = { body, sha256: sha(body) };
        },
        "EXCHANGE_BINDING_FAILED:1:REQUEST",
      ],
    ];
    for (const [file, edit, expected] of edits) {
      const dir = copyBundle(h, r);
      const ex = readJson(dir, file);
      edit(ex);
      writeJson(dir, file, ex);
      reseal(dir);
      const v = await verifyLpScreenEvidence(dir, { acquisitionDir: null });
      expect([v.exitCode, v.failure]).toEqual([X.CONTRADICTION, expected]);
    }
  });

  it("LS18: genuine overflows of 16,385 and 40,000 bytes keep exactly a 16,384-byte prefix and reproduce (exit 3)", async () => {
    for (const size of [16_385, 40_000]) {
      const body = Buffer.alloc(size, 0x61);
      body.write('{"jsonrpc":"2.0","id":1,"pad":"', 0);
      const h = harness({ batch: () => ({ body }) });
      const acq = installAcquisition(h);
      const r = await live(h, retainedArgs(acq));
      const ex = readJson(runDir(h, r), "exchanges/lp-batch.json");
      expect(ex.response).toMatchObject({
        bodyState: "PARTIAL_OVERFLOW",
        observedBytes: size,
        retainedBytes: 16_384,
        retainedSha256: sha(body.subarray(0, 16_384)),
        state: "ORIGINAL",
      });
      expect(ex.error).toBe("RESPONSE_TOO_LARGE");
      expect(r.run!.screen.notEvaluatedReason).toBe("EVALUATOR_REFUSED:RESPONSE_INCOMPLETE");
      expect(r.exitCode).toBe(X.NO_SCREEN_RESULT);
      const v = await verifyRun(h, r, acq);
      expect([v.exitCode, v.computedStatus]).toEqual([X.NO_SCREEN_RESULT, "REPRODUCED"]);
    }
  });

  it("LS19: a short prefix, a reduced observed count or a relabelled body state fails byte accounting (exit 4)", async () => {
    const body = Buffer.alloc(40_000, 0x61);
    const h = harness({ batch: () => ({ body }) });
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq));
    const edits: [(e: Json) => void, string][] = [
      (() => {
        const cut = body.subarray(0, 16_383);
        return [
          (e: Json) => {
            e.response.storedBase64 = cut.toString("base64");
            e.response.storedBytes = cut.length;
            e.response.storedSha256 = sha(cut);
            e.response.retainedSha256 = sha(cut);
            e.response.retainedBytes = cut.length;
          },
          "BYTE_ACCOUNTING_FAILED:1:OVERFLOW_PREFIX_LENGTH",
        ] as [(e: Json) => void, string];
      })(),
      [(e) => (e.response.observedBytes = 16_384), "BYTE_ACCOUNTING_FAILED:1:OVERFLOW_OBSERVED"],
      [(e) => (e.response.bodyState = "COMPLETE"), "BYTE_ACCOUNTING_FAILED:1:BODY_COMPLETE"],
    ];
    for (const [edit, expected] of edits) {
      const dir = copyBundle(h, r);
      const ex = readJson(dir, "exchanges/lp-batch.json");
      edit(ex);
      writeJson(dir, "exchanges/lp-batch.json", ex);
      reseal(dir);
      const v = await verifyLpScreenEvidence(dir, { acquisitionDir: acqPath(h, acq) });
      expect([v.exitCode, v.failure, v.computedStatus]).toEqual([
        X.CONTRADICTION,
        expected,
        "NOT_RECOMPUTED",
      ]);
    }
  });

  it("LS20: exactly 16,384 bytes is COMPLETE and evaluated", async () => {
    const h = harness({
      batch: (q) => {
        const json = batchBody(q.id);
        return { body: json + " ".repeat(16_384 - Buffer.byteLength(json)) };
      },
    });
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq));
    const ex = readJson(runDir(h, r), "exchanges/lp-batch.json");
    expect(ex.response).toMatchObject({
      bodyState: "COMPLETE",
      observedBytes: 16_384,
      retainedBytes: 16_384,
    });
    expect(r.run!.screen.screenResult).toBe("PASS");
    expect(r.exitCode).toBe(X.OK);
  });

  it("LS21: NOT_READ from a timeout and from a deadline abort is NOT_CAPTURED; a tampered NOT_READ is exit 4", async () => {
    const timeout = harness({ batch: () => ({ hang: true }) });
    const acq = installAcquisition(timeout);
    const t = await live(timeout, retainedArgs(acq));
    const tx = readJson(runDir(timeout, t), "exchanges/lp-batch.json");
    expect(tx.error).toBe("REQUEST_TIMED_OUT");
    expect(tx.response).toMatchObject({
      bodyState: "NOT_READ",
      state: "NOT_CAPTURED",
      retainedBytes: 0,
      retainedSha256: null,
      storedSha256: null,
    });
    expect(t.exitCode).toBe(X.NO_SCREEN_RESULT);
    expect((await verifyRun(timeout, t, acq)).exitCode).toBe(X.NO_SCREEN_RESULT);

    // The discovery stalls the clock to T0 + 16,000; the batch is then aborted at the deadline.
    const abort = harness({
      discovery: (q) => ({ body: discoveryBody(q.id), bumpToMs: START + 16_000 }),
      batch: () => ({ hang: true }),
    });
    const a = await live(abort, discoveryArgs());
    const ax = readJson(runDir(abort, a), "exchanges/lp-batch.json");
    expect(ax.response).toMatchObject({
      bodyState: "NOT_READ",
      state: "NOT_CAPTURED",
      retainedBytes: 0,
    });
    expect(ax.error).toBe("REQUEST_ABORTED");
    expect(a.run!.screen.notEvaluatedReason).toBe("SCREEN_INSTANT_AFTER_DEADLINE");
    expect(a.exitCode).toBe(X.NO_SCREEN_RESULT);
    expect((await verifyRun(abort, a)).exitCode).toBe(X.NO_SCREEN_RESULT);

    const dir = copyBundle(timeout, t);
    const ex = readJson(dir, "exchanges/lp-batch.json");
    ex.response.retainedBytes = 3;
    writeJson(dir, "exchanges/lp-batch.json", ex);
    reseal(dir);
    const v = await verifyLpScreenEvidence(dir, { acquisitionDir: acqPath(timeout, acq) });
    expect([v.exitCode, v.failure]).toEqual([
      X.CONTRADICTION,
      "BYTE_ACCOUNTING_FAILED:1:NOT_READ_RETAINED",
    ]);
    const dir2 = copyBundle(timeout, t);
    const ex2 = readJson(dir2, "exchanges/lp-batch.json");
    ex2.response.storedBase64 = Buffer.from("x").toString("base64");
    writeJson(dir2, "exchanges/lp-batch.json", ex2);
    reseal(dir2);
    expect(
      (await verifyLpScreenEvidence(dir2, { acquisitionDir: acqPath(timeout, acq) })).exitCode,
    ).toBe(X.CONTRADICTION);
  });

  it("LS22: ledger gaps, extra entries, other lanes, owners or purposes, early dispatches and a bad anchor are exit 4", async () => {
    const h = harness();
    const r = await live(h, discoveryArgs());
    const edits: ((l: Json, s: Json) => void)[] = [
      (l) => (l.entries[1].seq = 3),
      (l) => l.entries.push({ ...l.entries[1], seq: 3 }),
      (l) => (l.entries[0].lane = "RUGCHECK"),
      (l) => (l.entries[0].owner = "FLOW"),
      (l) => (l.entries[0].purpose = "CPMM_POOL_VAULT_DISCOVERY"),
      (l) => {
        const [a, b] = l.entries;
        l.entries = [
          { ...b, seq: 1 },
          { ...a, seq: 2 },
        ];
      },
      (l, s) => (l.entries[0].dispatchedAtMs = s.T0 - 1),
      (_l, s) => (s.deadlineMs = s.T0 + 25_001),
    ];
    for (const edit of edits) {
      const dir = copyBundle(h, r);
      const ledger = readJson(dir, "ledger.json");
      const screen = readJson(dir, "screen.json");
      edit(ledger, screen);
      writeJson(dir, "ledger.json", ledger);
      writeJson(dir, "screen.json", screen);
      reseal(dir);
      const v = await verifyLpScreenEvidence(dir, { acquisitionDir: null });
      expect(v.exitCode).toBe(X.CONTRADICTION);
      expect(v.failure).toMatch(/^(LEDGER|INTEGRITY):/);
    }
  });
});

describe("CPMM LP screen: deadline anchor, screen instant and cancellation", () => {
  it("LS23: T0 and the deadline are the session's recorded open time, not a separate clock reading", async () => {
    let captured: PaperRequestSession | null = null;
    const h = harness();
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq), {
      createSession: sessionHooks({ capture: (s) => (captured = s), sessionClockShift: -7 }),
    });
    const status = (captured as unknown as PaperRequestSession).getStatus();
    expect(r.run!.T0).toBe(status.openedAtMs);
    expect(r.run!.T0).toBe(START - 7);
    expect(r.run!.deadlineMs).toBe(status.deadlineMs);
    const screen = readJson(runDir(h, r), "screen.json");
    expect([screen.T0, screen.deadlineMs]).toEqual([START - 7, START - 7 + 25_000]);
    expect((await verifyRun(h, r, acq)).exitCode).toBe(X.OK);
  });

  /** Discovery path: the discovery stalls the clock to `discoveryAt`, the batch completes at `completedAt`, then the clock moves to `s`. */
  async function screenAt(
    discoveryAt: number,
    completedAt: number,
    s: number,
    batch: BatchOptions = {},
  ) {
    const h = harness({
      discovery: (q) => ({ body: discoveryBody(q.id), bumpToMs: discoveryAt }),
      batch: (q) => ({ body: batchBody(q.id, batch), bumpToMs: completedAt }),
    });
    const r = await live(h, discoveryArgs(), {
      createSession: sessionHooks({
        afterDispatch: (purpose) => {
          if (purpose === LP_SCREEN_PURPOSES.batch) h.vt.set(s);
        },
      }),
    });
    return { h, r };
  }

  it("LS24: a late S records the evaluator result but is NOT_EVALUATED (exit 3, reproduced)", async () => {
    for (const [d, s] of [
      [START + 10_500, START + 25_000],
      [START + 11_500, START + 26_000],
    ] as const) {
      const { h, r } = await screenAt(d, START + 24_990, s);
      expect(r.run!.screenInstantMs).toBe(s);
      expect(r.run!.screen.evaluation!.status).toBe("QUALIFIED");
      expect(r.run!.screen.screenResult).toBe("NOT_EVALUATED");
      expect(r.run!.screen.notEvaluatedReason).toBe("SCREEN_INSTANT_AFTER_DEADLINE");
      expect(r.exitCode).toBe(X.NO_SCREEN_RESULT);
      const v = await verifyRun(h, r);
      expect([v.exitCode, v.computedStatus]).toEqual([X.NO_SCREEN_RESULT, "REPRODUCED"]);
      expect(lpScreenGateAdmits(v)).toBe(false);
    }
  });

  it("LS25: a late-S QUALIFIED edited to PASS and resealed is a recomputation mismatch (exit 4)", async () => {
    const { h, r } = await screenAt(START + 10_500, START + 24_990, START + 25_000);
    const dir = copyBundle(h, r);
    const screen = readJson(dir, "screen.json");
    screen.screen.screenResult = "PASS";
    screen.screen.notEvaluatedReason = null;
    screen.screen.marginBasisPoints = 500;
    writeJson(dir, "screen.json", screen);
    reseal(dir);
    const v = await verifyLpScreenEvidence(dir, { acquisitionDir: null });
    expect([v.exitCode, v.failure, v.computedStatus]).toEqual([
      X.CONTRADICTION,
      "MISMATCH:SCREEN",
      "MISMATCH",
    ]);
  });

  it("LS26: S at T0 + 24,999 is definitive (exit 0)", async () => {
    const { h, r } = await screenAt(START + 10_500, START + 24_990, START + 24_999);
    expect(r.run!.screen.screenResult).toBe("PASS");
    expect(r.exitCode).toBe(X.OK);
    expect((await verifyRun(h, r)).exitCode).toBe(X.OK);
  });

  it("LS27: a 5,001 ms stall after a 10,000 ms completion is stale at S; S is never replaced by completion", async () => {
    const h = harness({ batch: (q) => ({ body: batchBody(q.id), bumpToMs: START + 10_000 }) });
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq), {
      createSession: sessionHooks({
        afterDispatch: (purpose) => {
          if (purpose === LP_SCREEN_PURPOSES.batch) h.vt.set(START + 15_001);
        },
      }),
    });
    expect(r.run!.ledger[0]!.completedAtMs).toBe(START + 10_000);
    expect(r.run!.screenInstantMs).toBe(START + 15_001);
    expect(r.run!.screen.notEvaluatedReason).toBe("EVALUATOR_REFUSED:STALE_RETRIEVAL_EVIDENCE");
    expect(r.exitCode).toBe(X.NO_SCREEN_RESULT);
    expect((await verifyRun(h, r, acq)).exitCode).toBe(X.NO_SCREEN_RESULT);
  });

  it("LS28: a cancellation after the batch settled and before S wins (exit 6)", async () => {
    const h = harness();
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq), {
      createSession: sessionHooks({
        afterDispatch: (purpose) => {
          if (purpose === LP_SCREEN_PURPOSES.batch) h.signals.emit("SIGINT");
        },
      }),
    });
    expect(r.run!.outcome).toBe("CANCELLED:AFTER_BATCH_SETTLED");
    expect(r.run!.screenInstantMs).toBeNull();
    expect(r.run!.screen.evaluation).toBeNull();
    expect(r.run!.ledger[0]!.bodyComplete).toBe(true);
    expect(r.exitCode).toBe(X.CANCELLED);
    expect((await verifyRun(h, r, acq)).exitCode).toBe(X.CANCELLED);
  });

  it("LS29: signals before dispatch, during discovery, between requests and during the batch; and after S", async () => {
    // Before dispatch.
    const before = harness();
    const controller = new AbortController();
    controller.abort();
    const b = await live(before, discoveryArgs(), { signal: controller.signal });
    expect([b.run!.outcome, before.calls.length, b.exitCode]).toEqual([
      "CANCELLED:BEFORE_DISPATCH",
      0,
      X.CANCELLED,
    ]);
    expect((await verifyRun(before, b)).exitCode).toBe(X.CANCELLED);
    // During discovery.
    const during = harness();
    during.discovery = () => ({ hang: true, onCall: () => during.signals.emit("SIGINT") });
    const d = await live(during, discoveryArgs());
    expect([d.run!.outcome, d.exitCode]).toEqual(["CANCELLED:DURING_DISCOVERY", X.CANCELLED]);
    expect((await verifyRun(during, d)).exitCode).toBe(X.CANCELLED);
    // Between requests.
    const between = harness();
    const w = await live(between, discoveryArgs(), {
      createSession: sessionHooks({
        afterDispatch: (purpose) => {
          if (purpose === LP_SCREEN_PURPOSES.discovery) between.signals.emit("SIGINT");
        },
      }),
    });
    expect([w.run!.outcome, between.calls.length, w.exitCode]).toEqual([
      "CANCELLED:BETWEEN_REQUESTS",
      1,
      X.CANCELLED,
    ]);
    expect((await verifyRun(between, w)).exitCode).toBe(X.CANCELLED);
    // During the batch.
    const batch = harness();
    batch.batch = () => ({ hang: true, onCall: () => batch.signals.emit("SIGINT") });
    const bt = await live(batch, discoveryArgs());
    expect([bt.run!.outcome, bt.exitCode]).toEqual(["CANCELLED:DURING_BATCH", X.CANCELLED]);
    expect((await verifyRun(batch, bt)).exitCode).toBe(X.CANCELLED);
    // After S: the outcome stands.
    const after = harness();
    let armed = false;
    const clock = () => {
      const v = after.vt.clock();
      if (armed) {
        armed = false;
        queueMicrotask(() => after.signals.emit("SIGINT"));
      }
      return v;
    };
    const acq = installAcquisition(after);
    const s = await live(after, retainedArgs(acq), {
      clock,
      createSession: sessionHooks({
        afterDispatch: (purpose) => {
          if (purpose === LP_SCREEN_PURPOSES.batch) armed = true;
        },
      }),
    });
    expect([s.run!.outcome, s.run!.screen.screenResult, s.exitCode]).toEqual([
      "EVALUATED",
      "PASS",
      X.OK,
    ]);
    // A cleanup failure turns 0 into 7 but never a cancellation into 7.
    const c1 = harness({ failRemove: true });
    const acq1 = installAcquisition(c1);
    expect((await live(c1, retainedArgs(acq1))).exitCode).toBe(X.CLEANUP_FAILED);
    const c2 = harness({ failRemove: true });
    const cancelled = new AbortController();
    cancelled.abort();
    expect((await live(c2, discoveryArgs(), { signal: cancelled.signal })).exitCode).toBe(
      X.CANCELLED,
    );
  });

  it("LS42: a deadline crossing at the dispatch timestamp sends nothing and records nothing", async () => {
    const crossing = (h: Harness, target: string, sessions: PaperRequestSession[]) =>
      sessionHooks({
        capture: (s) => sessions.push(s),
        precondition: (purpose) =>
          purpose === target
            ? () => {
                h.vt.arm(DEADLINE - 1, DEADLINE);
                return null;
              }
            : undefined,
      });
    // Retained batch.
    const r1 = harness();
    const acq = installAcquisition(r1);
    const s1: PaperRequestSession[] = [];
    const a = await live(r1, retainedArgs(acq), {
      createSession: crossing(r1, LP_SCREEN_PURPOSES.batch, s1),
    });
    expect(r1.calls).toHaveLength(0);
    expect(a.run!.ledger).toHaveLength(0);
    expect(s1[0]!.getStatus().budgetManagerAttempts).toBe(0);
    expect(s1[0]!.getStatus().httpAttempts).toBe(0);
    expect(a.run!.outcome).toBe("NO_BATCH:DEADLINE_BEFORE_DISPATCH");
    expect(a.exitCode).toBe(X.NO_SCREEN_RESULT);
    expect((await verifyRun(r1, a, acq)).exitCode).toBe(X.NO_SCREEN_RESULT);
    // Discovery request.
    const r2 = harness();
    const s2: PaperRequestSession[] = [];
    const b = await live(r2, discoveryArgs(), {
      createSession: crossing(r2, LP_SCREEN_PURPOSES.discovery, s2),
    });
    expect(r2.calls).toHaveLength(0);
    expect(b.run!.ledger).toHaveLength(0);
    expect(s2[0]!.getStatus().budgetManagerAttempts).toBe(0);
    expect(b.run!.outcome).toBe("NO_BATCH:DEADLINE_BEFORE_DISPATCH");
    expect((await verifyRun(r2, b)).exitCode).toBe(X.NO_SCREEN_RESULT);
    // The batch after a successful discovery: no additional fetch, budget attempt or ledger entry.
    const r3 = harness();
    const s3: PaperRequestSession[] = [];
    const c = await live(r3, discoveryArgs(), {
      createSession: crossing(r3, LP_SCREEN_PURPOSES.batch, s3),
    });
    expect(r3.calls).toHaveLength(1);
    expect(c.run!.ledger.map((e) => e.purpose)).toEqual([LP_SCREEN_PURPOSES.discovery]);
    expect(s3[0]!.getStatus().budgetManagerAttempts).toBe(1);
    expect(s3[0]!.getStatus().httpAttempts).toBe(1);
    expect(s3[0]!.getStatus().stopReason).toBe("LIFETIME_EXPIRED");
    expect(c.run!.discovery!.rebuild!.ok).toBe(true);
    expect(c.run!.outcome).toBe("NO_BATCH:DEADLINE_BEFORE_DISPATCH");
    expect(c.exitCode).toBe(X.NO_SCREEN_RESULT);
    expect((await verifyRun(r3, c)).exitCode).toBe(X.NO_SCREEN_RESULT);
    for (const s of [...s1, ...s2, ...s3])
      expect(s.getStatus().stopReason).toBe("LIFETIME_EXPIRED");
  });

  it("LS43: a dispatch timestamp of deadline - 1 still dispatches", async () => {
    const h = harness({ batch: (q) => ({ body: batchBody(q.id) }) });
    const acq = installAcquisition(h);
    const r = await live(h, retainedArgs(acq), {
      createSession: sessionHooks({
        precondition: () => () => {
          h.vt.arm(DEADLINE - 1, DEADLINE - 1);
          return null;
        },
      }),
    });
    expect(h.calls).toHaveLength(1);
    expect(r.run!.ledger[0]!.dispatchedAtMs).toBe(DEADLINE - 1);
    expect(r.run!.screen.screenResult).toBe("PASS");
    expect(r.exitCode).toBe(X.OK);
    expect((await verifyRun(h, r, acq)).exitCode).toBe(X.OK);
  });
});

describe("CPMM LP screen: run directory, threshold, gate, precedence, ranking and static checks", () => {
  it("LS30: malformed run IDs and paths outside the root are refused with nothing created", async () => {
    const h = harness();
    for (const out of [
      "data/research/cpmm-lp-screens/cpmm-lp-screen-7",
      "data/research/cpmm-lp-screens/cpmm-lp-screen-007",
      "data/research/cpmm-lp-screens/CPMM-lp-screen-07",
      "data/research/other/cpmm-lp-screen-07",
      "data/research/cpmm-lp-screens/nested/cpmm-lp-screen-07",
    ]) {
      const r = await live(h, ["--pool", POOL, "--mint", CANDIDATE, "--out-dir", out]);
      expect(r.exitCode, out).toBe(X.INVALID);
    }
    expect(readdirSync(path.join(h.root, ...ROOT_SEGMENTS))).toEqual([]);
    expect(existsSync(path.join(h.root, "data", "research", "other"))).toBe(false);
    expect(h.calls).toHaveLength(0);
  });

  it("LS31: an existing directory or file, a linked root or a missing root is refused without creation", async () => {
    const h = harness();
    mkdirSync(path.join(h.root, ...ROOT_SEGMENTS, "cpmm-lp-screen-01"));
    writeFileSync(path.join(h.root, ...ROOT_SEGMENTS, "cpmm-lp-screen-02"), "x");
    expect((await live(h, discoveryArgs("cpmm-lp-screen-01"))).error).toMatch(/OUTPUT_EXISTS/);
    expect((await live(h, discoveryArgs("cpmm-lp-screen-02"))).error).toMatch(/OUTPUT_EXISTS/);
    const missing = harness();
    rmSync(path.join(missing.root, ...ROOT_SEGMENTS), { recursive: true });
    const m = await live(missing, discoveryArgs());
    expect([m.exitCode, m.error]).toEqual([
      X.INVALID,
      expect.stringMatching(/LP_SCREEN_ROOT_MISSING/),
    ]);
    expect(existsSync(path.join(missing.root, ...ROOT_SEGMENTS))).toBe(false);
    const linked = harness();
    const real = freshDir("real-root");
    rmSync(path.join(linked.root, ...ROOT_SEGMENTS), { recursive: true });
    let linkMade = true;
    try {
      symlinkSync(real, path.join(linked.root, ...ROOT_SEGMENTS), "junction");
    } catch {
      linkMade = false;
    }
    if (linkMade) {
      const l = await live(linked, discoveryArgs());
      expect([l.exitCode, l.error]).toEqual([
        X.INVALID,
        expect.stringMatching(/LP_SCREEN_ROOT_UNSAFE/),
      ]);
      expect(readdirSync(real)).toEqual([]);
    }
    expect([...h.calls, ...missing.calls, ...linked.calls]).toHaveLength(0);
  });

  it("LS32: the tool checks format and absence only, not sequence", async () => {
    const h = harness();
    mkdirSync(path.join(h.root, ...ROOT_SEGMENTS, "cpmm-lp-screen-03"));
    const r = await live(h, discoveryArgs("cpmm-lp-screen-09"));
    expect(r.exitCode).toBe(X.OK);
    expect(r.outDir).toBe("data/research/cpmm-lp-screens/cpmm-lp-screen-09");
  });

  it("LS33: 0% fails, exactly 90% passes, one unit below fails; basis points never decide", async () => {
    const cases: [bigint, string, number][] = [
      [1_000_000n, "FAIL", 0],
      [100_000n, "PASS", 9_000],
      [100_001n, "FAIL", 8_999],
    ];
    for (const [mintSupply, result, bps] of cases) {
      const h = harness({ batch: (q) => ({ body: batchBody(q.id, { mintSupply }) }) });
      const acq = installAcquisition(h);
      const r = await live(h, retainedArgs(acq));
      expect(r.run!.screen.screenResult).toBe(result);
      expect(r.run!.screen.burnedShareBasisPoints).toBe(bps);
      expect(r.run!.screen.marginBasisPoints).toBe(result === "PASS" ? bps - 9_000 : null);
      expect(r.exitCode).toBe(X.OK);
      const v = await verifyRun(h, r, acq);
      expect(v.exitCode).toBe(X.OK);
      expect(lpScreenGateAdmits(v)).toBe(result === "PASS");
    }
  });

  it("LS34: the gate admits only a fully reproduced PASS", async () => {
    const ok = harness();
    const acq = installAcquisition(ok);
    const pass = await live(ok, retainedArgs(acq));
    expect(lpScreenGateAdmits(await verifyRun(ok, pass, acq))).toBe(true);

    const red = harness({
      batch: (q) => ({ body: batchBody(q.id, { apiVersion: `v-${SECRET}` }) }),
    });
    const acqR = installAcquisition(red);
    const redacted = await live(red, retainedArgs(acqR));
    expect(redacted.run!.screen.screenResult).toBe("PASS");
    const vr = await verifyRun(red, redacted, acqR);
    expect([vr.exitCode, lpScreenGateAdmits(vr)]).toEqual([X.EVIDENCE_LIMITED, false]);
    expect(redacted.exitCode).toBe(X.EVIDENCE_LIMITED);

    const dir = copyBundle(ok, pass);
    const ex = readJson(dir, "exchanges/lp-batch.json");
    const tampered = Buffer.from(batchBody(ex.jsonRpcId, { mintSupply: 1n }));
    editExchangeBody(dir, "exchanges/lp-batch.json", tampered);
    reseal(dir);
    const vt = await verifyLpScreenEvidence(dir, { acquisitionDir: acqPath(ok, acq) });
    expect([vt.exitCode, lpScreenGateAdmits(vt)]).toEqual([X.CONTRADICTION, false]);

    const { h, r } = await (async () => {
      const late = harness({
        discovery: (q) => ({ body: discoveryBody(q.id), bumpToMs: START + 10_500 }),
        batch: (q) => ({ body: batchBody(q.id), bumpToMs: START + 24_990 }),
      });
      const run = await live(late, discoveryArgs(), {
        createSession: sessionHooks({
          afterDispatch: (purpose) => {
            if (purpose === LP_SCREEN_PURPOSES.batch) late.vt.set(START + 25_000);
          },
        }),
      });
      return { h: late, r: run };
    })();
    const vl = await verifyRun(h, r);
    expect([vl.exitCode, lpScreenGateAdmits(vl)]).toEqual([X.NO_SCREEN_RESULT, false]);
  });

  it("LS36: precedence of seal failure, contradiction, cleanup failure and limited evidence", async () => {
    // A seal failure in a cancelled run: 5.
    const s = harness();
    const controller = new AbortController();
    controller.abort();
    const sealFail = await live(s, discoveryArgs(), {
      signal: controller.signal,
      writeFile: () => {
        throw Object.assign(new Error("synthetic"), { code: "EIO" });
      },
    });
    expect([sealFail.run!.outcome, sealFail.exitCode]).toEqual([
      "CANCELLED:BEFORE_DISPATCH",
      X.SEAL_FAILED,
    ]);
    // A cancelled run with tampered evidence: 4.
    const c = harness();
    c.batch = () => ({ hang: true, onCall: () => c.signals.emit("SIGINT") });
    const cancelled = await live(c, discoveryArgs());
    const dir = copyBundle(c, cancelled);
    const screen = readJson(dir, "screen.json");
    screen.cancelRequestedAtMs = screen.T0 - 5;
    writeJson(dir, "screen.json", screen);
    reseal(dir);
    expect((await verifyLpScreenEvidence(dir, { acquisitionDir: null })).exitCode).toBe(
      X.CONTRADICTION,
    );
    // Limited evidence with a cleanup failure: 7.
    const l = harness({
      failRemove: true,
      batch: (q) => ({ body: batchBody(q.id, { apiVersion: `v-${SECRET}` }) }),
    });
    const acq = installAcquisition(l);
    expect((await live(l, retainedArgs(acq))).exitCode).toBe(X.CLEANUP_FAILED);
    // A redacted malformed batch: 2.
    const m = harness({
      batch: (q) => ({
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: q.id,
          error: { code: -32000, message: `bad ${SECRET}` },
        }),
      }),
    });
    const acqM = installAcquisition(m);
    const mr = await live(m, retainedArgs(acqM));
    expect(mr.run!.screen.notEvaluatedReason).toBe("EVALUATOR_REFUSED:JSON_RPC_ERROR");
    expect(mr.exitCode).toBe(X.EVIDENCE_LIMITED);
    expect((await verifyRun(m, mr, acqM)).exitCode).toBe(X.EVIDENCE_LIMITED);
    expect(allEvidenceText(runDir(m, mr))).not.toContain(SECRET);
  });

  it("LS37: ranking orders reproduced PASS bundles by exact fraction, ties by earlier S, and changes nothing", async () => {
    const run = async (lpSupply: bigint, mintSupply: bigint, startOffset = 0) => {
      const h = harness({ batch: (q) => ({ body: batchBody(q.id, { lpSupply, mintSupply }) }) });
      h.vt.set(START + startOffset);
      const acq = installAcquisition(h);
      const r = await live(h, retainedArgs(acq));
      return verifyRun(h, r, acq);
    };
    // 950,000 / 1,000,000 and 1,900,001 / 2,000,000 share 9,500 bps; the second is larger.
    const a = await run(1_000_100n, 50_000n);
    const b = await run(2_000_100n, 99_999n);
    const tieLate = await run(1_000_100n, 50_000n, 5_000);
    const fail = await run(1_000_100n, 500_000n);
    expect([a.recorded!.burnedShareBasisPoints, b.recorded!.burnedShareBasisPoints]).toEqual([
      9_500, 9_500,
    ]);
    const before = JSON.stringify([a, b, tieLate, fail]);
    const ranked = rankLpScreenPasses([tieLate, fail, a, b]);
    expect(ranked.map((x) => [x.burned, x.issued, x.S])).toEqual([
      ["1900001", "2000000", b.recorded!.S],
      ["950000", "1000000", a.recorded!.S],
      ["950000", "1000000", tieLate.recorded!.S],
    ]);
    expect(JSON.stringify([a, b, tieLate, fail])).toBe(before);
  });

  it("LS38: static check: SOLANA_RPC only, no fetch but the injected one, writes only in the run directory", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./cpmm-lp-screen.ts", import.meta.url)),
      "utf8",
    );
    expect(source.match(/lane: "[A-Z_]+"/g)).toEqual(['lane: "SOLANA_RPC"']);
    for (const lane of ["RUGCHECK", "SOLANA_TRACKER", "DEXSCREENER"]) {
      expect(source).toMatch(new RegExp(`${lane}: \\{ maxAttempts: 0,`));
    }
    expect(source).not.toMatch(/[^.\w]fetch\(/);
    expect(source.match(/globalThis\.fetch/g)).toHaveLength(1);
    // Methods and transports are checked in code only: the header comment names what is excluded.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/getTransaction|getSignaturesForAddress|getAccountInfo|WebSocket/);
    const writes = source.match(/(writeFileSync|mkdirSync)\([^)]*\)/g) ?? [];
    expect(writes).toEqual([
      "writeFileSync(f, c, opts)",
      // The pattern stops at the first ")": the call is mkdirSync(path.join(input.outDir, "exchanges")).
      'mkdirSync(path.join(input.outDir, "exchanges")',
      "mkdirSync(outDir)",
    ]);
    expect(source).not.toMatch(/recursive: true/);
    expect(source).toMatch(/write\(path\.join\(input\.outDir/);
  });

  it("pins: every LP-screen component pin is its source's last-change commit", () => {
    const repoRoot = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
    expect(Object.keys(CPMM_LP_SCREEN_COMPONENT_SOURCES).sort()).toEqual(
      Object.keys(CPMM_LP_SCREEN_COMPONENT_VERSIONS).sort(),
    );
    for (const [key, src] of Object.entries(CPMM_LP_SCREEN_COMPONENT_SOURCES)) {
      const pin = CPMM_LP_SCREEN_COMPONENT_VERSIONS[key]!;
      const expected = execFileSync("git", ["log", "-1", "--format=%H", "--", src], {
        cwd: repoRoot,
        encoding: "utf8",
      }).trim();
      const resolved = execFileSync("git", ["rev-parse", "--verify", `${pin}^{commit}`], {
        cwd: repoRoot,
        encoding: "utf8",
      }).trim();
      expect(resolved, `${key}:${src}`).toBe(expected);
    }
  });
});

describe("CPMM LP screen: verifier review gaps (discovery timing, limited evidence, declared requests)", () => {
  /** Rewrites the recorded screen for another outcome with no screen instant, then reseals. */
  function recordOutcome(dir: string, outcome: string, edit?: (screen: Json) => void): void {
    const screen = readJson(dir, "screen.json");
    screen.outcome = outcome;
    screen.S = null;
    screen.cancelRequestedAtMs = null;
    screen.batchInputs = null;
    screen.screen = lpScreenSection(null, null, screen.deadlineMs, outcome);
    edit?.(screen);
    writeJson(dir, "screen.json", screen);
    reseal(dir);
  }
  /** Removes the batch entry and its exchange, as if no batch had been sent. */
  function dropBatch(dir: string): void {
    const ledger = readJson(dir, "ledger.json");
    ledger.entries = ledger.entries.slice(0, 1);
    writeJson(dir, "ledger.json", ledger);
    rmSync(path.join(dir, "exchanges", "lp-batch.json"));
  }
  const verifyDir = (dir: string, acquisitionDir: string | null = null) =>
    verifyLpScreenEvidence(dir, { acquisitionDir });

  it("LV1: discovery must complete at or before the batch dispatch", async () => {
    const h = harness();
    const r = await live(h, discoveryArgs());
    expect((await verifyRun(h, r)).exitCode).toBe(X.OK);
    const batchDispatch = r.run!.ledger[1]!.dispatchedAtMs;
    const withDiscovery = (edit: (e: Json) => void) => {
      const dir = copyBundle(h, r);
      const ledger = readJson(dir, "ledger.json");
      edit(ledger.entries[0]);
      writeJson(dir, "ledger.json", ledger);
      const ex = readJson(dir, "exchanges/discovery.json");
      edit(ex);
      writeJson(dir, "exchanges/discovery.json", ex);
      reseal(dir);
      return dir;
    };
    // Completion after the batch dispatch, and no completion at all, are refused.
    for (const edit of [
      (e: Json) => (e.completedAtMs = batchDispatch + 1),
      (e: Json) => {
        e.completedAtMs = null;
        e.bodyComplete = false;
        e.error = "REQUEST_TIMED_OUT";
      },
    ]) {
      const v = await verifyDir(withDiscovery(edit));
      expect([v.exitCode, v.failure]).toEqual([
        X.CONTRADICTION,
        "LEDGER:DISCOVERY_NOT_COMPLETE_BEFORE_BATCH",
      ]);
    }
    // Completion exactly at the batch dispatch is accepted and still reproduces.
    const boundary = await verifyDir(withDiscovery((e) => (e.completedAtMs = batchDispatch)));
    expect([boundary.exitCode, boundary.failure, boundary.computedStatus]).toEqual([
      X.OK,
      null,
      "REPRODUCED",
    ]);
  });

  it("LV2: an unrebuildable discovery is limited only when the outcome agrees with the ledger", async () => {
    const h = harness({
      discovery: (q) => ({
        body: discoveryBody(q.id, poolBytes(), CPMM_PROGRAM, `echo-${SECRET}`),
      }),
    });
    const r = await live(h, discoveryArgs());
    expect(readJson(runDir(h, r), "exchanges/discovery.json").response.state).not.toBe("ORIGINAL");
    expect((await verifyRun(h, r)).exitCode).toBe(X.EVIDENCE_LIMITED);

    // Controls: coherent no-batch outcomes over the same redacted discovery stay limited (exit 2).
    for (const outcome of [
      "NO_BATCH:DEADLINE_BEFORE_DISPATCH",
      "NO_BATCH:DISPATCH_REFUSED:BUDGET_MANAGER_DENIED",
    ]) {
      const dir = copyBundle(h, r);
      dropBatch(dir);
      recordOutcome(dir, outcome);
      const v = await verifyDir(dir);
      expect([v.exitCode, v.failure], outcome).toEqual([X.EVIDENCE_LIMITED, null]);
    }

    const cases: [string, (dir: string) => void, string][] = [
      // No batch, but an outcome that only a classified (rules 1 to 3) discovery can give.
      [
        "classified outcome",
        (dir) => {
          dropBatch(dir);
          recordOutcome(dir, "NO_BATCH:DISCOVERY_HTTP:500");
        },
        "DISCOVERY_OUTCOME_CONTRADICTED",
      ],
      // No batch and a refusal outcome, while the recorded derivation rebuilt inputs.
      [
        "refusal over a recorded rebuild",
        (dir) => {
          dropBatch(dir);
          recordOutcome(dir, "DISCOVERY_REFUSED:LP_MINT_NOT_PDA");
        },
        "DISCOVERY_OUTCOME_CONTRADICTED",
      ],
      // A batch entry with a no-batch outcome.
      [
        "batch with a no-batch outcome",
        (dir) => recordOutcome(dir, "NO_BATCH:DEADLINE_BEFORE_DISPATCH"),
        "BATCH_WITHOUT_VALID_DISCOVERY",
      ],
      // A batch entry with a discovery refusal outcome.
      [
        "batch with a refusal outcome",
        (dir) =>
          recordOutcome(dir, "DISCOVERY_REFUSED:LP_MINT_NOT_PDA", (s) => {
            s.discovery = { classification: null, rebuild: { ok: false, code: "LP_MINT_NOT_PDA" } };
          }),
        "BATCH_WITHOUT_VALID_DISCOVERY",
      ],
      // A pre-dispatch no-batch outcome whose recorded derivation refused.
      [
        "no-batch over a recorded refusal",
        (dir) => {
          dropBatch(dir);
          recordOutcome(dir, "NO_BATCH:DEADLINE_BEFORE_DISPATCH", (s) => {
            s.discovery = { classification: null, rebuild: { ok: false, code: "LP_MINT_NOT_PDA" } };
          });
        },
        "BATCH_WITHOUT_VALID_DISCOVERY",
      ],
      // The recorded derivation claims a classification the ledger entry does not give.
      [
        "recorded classification",
        (dir) => {
          const screen = readJson(dir, "screen.json");
          screen.discovery = { classification: "DISCOVERY_HTTP:500", rebuild: null };
          writeJson(dir, "screen.json", screen);
          reseal(dir);
        },
        "MISMATCH:DISCOVERY",
      ],
    ];
    for (const [name, tamper, failure] of cases) {
      const dir = copyBundle(h, r);
      tamper(dir);
      const v = await verifyDir(dir);
      expect([v.exitCode, v.failure], name).toEqual([X.CONTRADICTION, failure]);
    }
  });

  it("LV3: the plan's declared requests must equal the canonical request plan", async () => {
    const h = harness();
    const acq = installAcquisition(h);
    const retained = await live(h, retainedArgs(acq, "cpmm-lp-screen-01"));
    const discovery = await live(h, discoveryArgs("cpmm-lp-screen-02"));
    expect((await verifyRun(h, retained, acq)).exitCode).toBe(X.OK);
    expect((await verifyRun(h, discovery)).exitCode).toBe(X.OK);
    const cases: [LpScreenRunResult, string | null, string, (p: Json) => void][] = [
      [discovery, null, "discovery keys", (p) => (p.requests[0].keys = [OTHER_VAULT])],
      [discovery, null, "discovery dropped", (p) => (p.requests = [p.requests[1]])],
      [discovery, null, "requests reordered", (p) => p.requests.reverse()],
      [discovery, null, "extra request", (p) => p.requests.push(p.requests[1])],
      [discovery, null, "commitment", (p) => (p.requests[1].options.commitment = "finalized")],
      [discovery, null, "method", (p) => (p.requests[1].rpcMethod = "getAccountInfo")],
      [discovery, null, "floor declared", (p) => (p.requests[1].minContextSlot = DISC_SLOT)],
      [retained, acq, "retained floor only", (p) => (p.requests[0].minContextSlot = ACQ_SLOT - 1)],
      [retained, acq, "retained vault only", (p) => (p.requests[0].keys[2] = OTHER_VAULT)],
      [retained, acq, "retained LP mint", (p) => (p.requests[0].keys[3] = OTHER_VAULT)],
      [retained, acq, "acquisition only", (p) => (p.acquisition.vault1 = OTHER_VAULT)],
      [retained, acq, "discovery added", (p) => p.requests.unshift({ ...p.requests[0] })],
    ];
    for (const [run, acqRel, name, edit] of cases) {
      const dir = copyBundle(h, run);
      const plan = readJson(dir, "plan.json");
      edit(plan);
      writeJson(dir, "plan.json", plan);
      resealPlan(dir);
      reseal(dir);
      const v = await verifyDir(dir, acqRel === null ? null : acqPath(h, acqRel));
      expect([v.exitCode, v.failure], name).toEqual([X.CONTRADICTION, "PLAN:REQUESTS"]);
    }
  });

  it("LV4: an unrebuildable discovery's recorded successful rebuild must carry well-formed inputs", async () => {
    const h = harness({
      discovery: (q) => ({
        body: discoveryBody(q.id, poolBytes(), CPMM_PROGRAM, `echo-${SECRET}`),
      }),
    });
    const r = await live(h, discoveryArgs());
    expect(readJson(runDir(h, r), "exchanges/discovery.json").response.state).not.toBe("ORIGINAL");
    // The two recorded outcomes that claim a successful rebuild over a redacted discovery body.
    const bundles: [string, () => string][] = [
      ["EVALUATED", () => copyBundle(h, r)],
      [
        "NO_BATCH:DEADLINE_BEFORE_DISPATCH",
        () => {
          const dir = copyBundle(h, r);
          dropBatch(dir);
          recordOutcome(dir, "NO_BATCH:DEADLINE_BEFORE_DISPATCH");
          return dir;
        },
      ],
    ];
    const withInputs = (make: () => string, edit: (rebuild: Json) => void): string => {
      const dir = make();
      const screen = readJson(dir, "screen.json");
      expect(screen.discovery.rebuild.ok).toBe(true);
      edit(screen.discovery.rebuild);
      writeJson(dir, "screen.json", screen);
      reseal(dir);
      return dir;
    };

    // Controls: well-formed recorded inputs stay evidence-limited and never admit activity screening.
    for (const [outcome, make] of bundles) {
      const v = await verifyDir(withInputs(make, () => undefined));
      expect([v.exitCode, v.failure, lpScreenGateAdmits(v)], outcome).toEqual([
        X.EVIDENCE_LIMITED,
        null,
        false,
      ]);
      expect(v.limitations, outcome).toContain("DISCOVERY_BODY_REDACTED");
    }

    const set = (field: string, value: unknown) => (b: Json) => (b.inputs[field] = value);
    const cases: [string, (b: Json) => void, string][] = [
      ["inputs missing", (b) => delete b.inputs, "INPUTS"],
      ["inputs null", (b) => (b.inputs = null), "INPUTS"],
      ["inputs array", (b) => (b.inputs = []), "INPUTS"],
      ["extra key", set("pool", OTHER_VAULT), "INPUTS"],
      ["contextSlot missing", (b) => delete b.inputs.contextSlot, "INPUTS"],
      ["vault0 missing", (b) => delete b.inputs.vault0, "INPUTS"],
      ["vault0 number", set("vault0", 7), "VAULT0"],
      ["vault0 null", set("vault0", null), "VAULT0"],
      ["vault0 empty", set("vault0", ""), "VAULT0"],
      ["vault0 non-base58", set("vault0", "0OIl".repeat(11)), "VAULT0"],
      ["vault1 too short", set("vault1", "DezXAZ8z7Pnrn"), "VAULT1"],
      ["vault1 non-base58", set("vault1", `${OTHER_VAULT.slice(0, -1)}0`), "VAULT1"],
      ["lpMint other address", set("lpMint", OTHER_VAULT), "LP_MINT"],
      ["lpMint null", set("lpMint", null), "LP_MINT"],
      ["contextSlot zero", set("contextSlot", 0), "CONTEXT_SLOT"],
      ["contextSlot negative", set("contextSlot", -DISC_SLOT), "CONTEXT_SLOT"],
      ["contextSlot string", set("contextSlot", String(DISC_SLOT)), "CONTEXT_SLOT"],
      ["contextSlot fraction", set("contextSlot", DISC_SLOT + 0.5), "CONTEXT_SLOT"],
      ["contextSlot unsafe", set("contextSlot", Number.MAX_SAFE_INTEGER + 1), "CONTEXT_SLOT"],
      ["contextSlot null", set("contextSlot", null), "CONTEXT_SLOT"],
    ];
    for (const [outcome, make] of bundles) {
      for (const [name, edit, field] of cases) {
        const v = await verifyDir(withInputs(make, edit));
        expect([v.exitCode, v.failure, lpScreenGateAdmits(v)], `${outcome}: ${name}`).toEqual([
          X.CONTRADICTION,
          `DISCOVERY_REBUILD_INPUTS_INVALID:${field}`,
          false,
        ]);
      }
    }
  }, 60_000);

  it("LV5: a sent batch over an unrebuildable discovery is bound to the recorded rebuild inputs", async () => {
    const redacted = () =>
      harness({
        discovery: (q) => ({
          body: discoveryBody(q.id, poolBytes(), CPMM_PROGRAM, `echo-${SECRET}`),
        }),
      });
    const evaluated = redacted();
    const ev = await live(evaluated, discoveryArgs());
    const duringBatch = redacted();
    duringBatch.batch = () => ({ hang: true, onCall: () => duringBatch.signals.emit("SIGINT") });
    const db = await live(duringBatch, discoveryArgs());
    const afterBatch = redacted();
    const ab = await live(afterBatch, discoveryArgs(), {
      createSession: sessionHooks({
        afterDispatch: (purpose) => {
          if (purpose === LP_SCREEN_PURPOSES.batch) afterBatch.signals.emit("SIGINT");
        },
      }),
    });
    const between = redacted();
    const bw = await live(between, discoveryArgs(), {
      createSession: sessionHooks({
        afterDispatch: (purpose) => {
          if (purpose === LP_SCREEN_PURPOSES.discovery) between.signals.emit("SIGINT");
        },
      }),
    });
    const batchRuns: [string, Harness, LpScreenRunResult, number][] = [
      ["EVALUATED", evaluated, ev, X.EVIDENCE_LIMITED],
      ["CANCELLED:DURING_BATCH", duringBatch, db, X.CANCELLED],
      ["CANCELLED:AFTER_BATCH_SETTLED", afterBatch, ab, X.CANCELLED],
    ];
    for (const [outcome, h, r] of batchRuns) {
      expect(r.run!.outcome).toBe(outcome);
      expect(readJson(runDir(h, r), "exchanges/discovery.json").response.state).not.toBe(
        "ORIGINAL",
      );
    }

    // Controls: consistent bundles keep their outcome; the evaluated one stays limited because its
    // inputs were not rebuilt, and none of them admits activity screening.
    for (const [outcome, h, r, exit] of batchRuns) {
      const v = await verifyRun(h, r);
      expect([v.exitCode, v.failure, lpScreenGateAdmits(v)], outcome).toEqual([exit, null, false]);
      expect(v.limitations, outcome).toContain("DISCOVERY_BODY_REDACTED");
    }
    const evaluatedV = await verifyRun(evaluated, ev);
    expect(evaluatedV.computedStatus).toBe("EVIDENCE_LIMITED");
    expect(evaluatedV.limitations).toContain("BATCH_INPUTS_NOT_REBUILT");
    expect(bw.run!.outcome).toBe("CANCELLED:BETWEEN_REQUESTS");
    const bv = await verifyRun(between, bw);
    expect([bv.exitCode, bv.failure, lpScreenGateAdmits(bv)]).toEqual([X.CANCELLED, null, false]);

    const MISMATCH = "DISCOVERY_REBUILD_INPUTS_MISMATCH:BATCH_INPUTS";
    const REQUEST = "EXCHANGE_BINDING_FAILED:2:REQUEST";
    const rebuildInputs = (s: Json) => s.discovery.rebuild.inputs;
    const requestOf = (dir: string) => readJson(dir, "exchanges/lp-batch.json");
    const setRequest = (dir: string, body: string) => {
      const ex = requestOf(dir);
      ex.request = { body, sha256: sha(body) };
      writeJson(dir, "exchanges/lp-batch.json", ex);
    };
    const cases: [string, (s: Json, dir: string, id: number) => void, string][] = [
      // Well-formed recorded inputs that disagree with the recorded batch inputs.
      ["vault0 disagrees", (s) => (rebuildInputs(s).vault0 = OTHER_VAULT), MISMATCH],
      ["vault1 disagrees", (s) => (rebuildInputs(s).vault1 = OTHER_VAULT), MISMATCH],
      ["slot disagrees", (s) => (rebuildInputs(s).contextSlot = DISC_SLOT - 1), MISMATCH],
      ["batchInputs vault", (s) => (s.batchInputs.requestedAddresses[2] = OTHER_VAULT), MISMATCH],
      ["batchInputs slot", (s) => (s.batchInputs.minContextSlot = DISC_SLOT + 1), MISMATCH],
      ["batchInputs reordered", (s) => s.batchInputs.requestedAddresses.reverse(), MISMATCH],
      ["batchInputs null", (s) => (s.batchInputs = null), MISMATCH],
      // Records agree with each other, but not with the batch request actually sent.
      [
        "both records name another vault",
        (s) => {
          rebuildInputs(s).vault0 = OTHER_VAULT;
          s.batchInputs.requestedAddresses[1] = OTHER_VAULT;
        },
        REQUEST,
      ],
      [
        "both records name another slot",
        (s) => {
          rebuildInputs(s).contextSlot = DISC_SLOT - 1;
          s.batchInputs.minContextSlot = DISC_SLOT - 1;
        },
        REQUEST,
      ],
      [
        "request names another vault",
        (_s, dir, id) =>
          setRequest(
            dir,
            lpScreenBatchRequestBody(id, [POOL, VAULT0, OTHER_VAULT, LP_MINT], DISC_SLOT),
          ),
        REQUEST,
      ],
      [
        "request names another slot",
        (_s, dir, id) =>
          setRequest(
            dir,
            lpScreenBatchRequestBody(id, [POOL, VAULT0, VAULT1, LP_MINT], DISC_SLOT + 1),
          ),
        REQUEST,
      ],
      [
        "request carries another JSON-RPC id",
        (_s, dir, id) =>
          setRequest(
            dir,
            lpScreenBatchRequestBody(id + 1, [POOL, VAULT0, VAULT1, LP_MINT], DISC_SLOT),
          ),
        REQUEST,
      ],
    ];
    for (const [outcome, h, r] of batchRuns) {
      const id = r.run!.ledger[1]!.jsonRpcId as number;
      // The untampered request is exactly the canonical one for the recorded inputs and ledger id.
      expect(requestOf(runDir(h, r)).request.body, outcome).toBe(
        lpScreenBatchRequestBody(id, [POOL, VAULT0, VAULT1, LP_MINT], DISC_SLOT),
      );
      for (const [name, edit, failure] of cases) {
        const dir = copyBundle(h, r);
        const screen = readJson(dir, "screen.json");
        edit(screen, dir, id);
        writeJson(dir, "screen.json", screen);
        reseal(dir);
        const v = await verifyDir(dir);
        expect([v.exitCode, v.failure, lpScreenGateAdmits(v)], `${outcome}: ${name}`).toEqual([
          X.CONTRADICTION,
          failure,
          false,
        ]);
      }
    }
  }, 60_000);

  it("LV6: with no batch entry the recorded batch inputs must be explicitly null", async () => {
    const redacted = () =>
      harness({
        discovery: (q) => ({
          body: discoveryBody(q.id, poolBytes(), CPMM_PROGRAM, `echo-${SECRET}`),
        }),
      });
    const sent = redacted();
    const sr = await live(sent, discoveryArgs());
    const noBatch = (outcome: string) => () => {
      const dir = copyBundle(sent, sr);
      dropBatch(dir);
      recordOutcome(dir, outcome);
      return dir;
    };
    const between = redacted();
    const bw = await live(between, discoveryArgs(), {
      createSession: sessionHooks({
        afterDispatch: (purpose) => {
          if (purpose === LP_SCREEN_PURPOSES.discovery) between.signals.emit("SIGINT");
        },
      }),
    });
    const failed = harness({ discovery: () => ({ status: 500, body: "<html>err</html>" }) });
    const fr = await live(failed, discoveryArgs());
    const early = harness();
    const controller = new AbortController();
    controller.abort();
    const er = await live(early, discoveryArgs(), { signal: controller.signal });
    const rebuilt = harness();
    const rr = await live(rebuilt, discoveryArgs());
    const rebuiltNoBatch = () => {
      const dir = copyBundle(rebuilt, rr);
      dropBatch(dir);
      recordOutcome(dir, "NO_BATCH:DEADLINE_BEFORE_DISPATCH");
      return dir;
    };

    // [name, bundle factory, exit of the untampered bundle]
    const bundles: [string, () => string, number][] = [
      ["redacted, deadline", noBatch("NO_BATCH:DEADLINE_BEFORE_DISPATCH"), X.EVIDENCE_LIMITED],
      [
        "redacted, budget refusal",
        noBatch("NO_BATCH:DISPATCH_REFUSED:BUDGET_MANAGER_DENIED"),
        X.EVIDENCE_LIMITED,
      ],
      ["redacted, cancelled between requests", () => copyBundle(between, bw), X.CANCELLED],
      ["classified discovery (500)", () => copyBundle(failed, fr), X.NO_SCREEN_RESULT],
      ["no discovery entry (cancelled first)", () => copyBundle(early, er), X.CANCELLED],
      ["rebuilt discovery, deadline", rebuiltNoBatch, X.NO_SCREEN_RESULT],
    ];
    expect([bw.run!.outcome, fr.run!.outcome, er.run!.outcome]).toEqual([
      "CANCELLED:BETWEEN_REQUESTS",
      "NO_BATCH:DISCOVERY_HTTP:500",
      "CANCELLED:BEFORE_DISPATCH",
    ]);
    const populated = {
      requestedAddresses: [POOL, VAULT0, VAULT1, LP_MINT],
      minContextSlot: DISC_SLOT,
    };
    const withBatchInputs = (make: () => string, edit: (s: Json) => void): string => {
      const dir = make();
      const screen = readJson(dir, "screen.json");
      expect(
        readJson(dir, "ledger.json").entries.some(
          (e: Json) => e.purpose === LP_SCREEN_PURPOSES.batch,
        ),
      ).toBe(false);
      expect(screen.batchInputs).toBeNull();
      edit(screen);
      writeJson(dir, "screen.json", screen);
      reseal(dir);
      return dir;
    };

    for (const [name, make, exit] of bundles) {
      // Control: the untampered no-batch bundle keeps its exit, and never admits activity screening.
      const c = await verifyDir(withBatchInputs(make, () => undefined));
      expect([c.exitCode, c.failure, lpScreenGateAdmits(c)], name).toEqual([exit, null, false]);
      for (const [edit, label] of [
        [(s: Json) => (s.batchInputs = populated), "populated"],
        [(s: Json) => (s.batchInputs = { ...populated, minContextSlot: DISC_SLOT + 1 }), "other"],
        [(s: Json) => delete s.batchInputs, "missing"],
      ] as const) {
        const v = await verifyDir(withBatchInputs(make, edit));
        expect([v.exitCode, v.failure, lpScreenGateAdmits(v)], `${name}: ${label}`).toEqual([
          X.CONTRADICTION,
          "MISMATCH:BATCH_INPUTS",
          false,
        ]);
      }
    }
  }, 60_000);
});

// Keeps the helper type referenced for readers of failing assertions.
export type { LpScreenVerification };
