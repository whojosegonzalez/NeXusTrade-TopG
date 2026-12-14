/**
 * Step 7: offline tests of the thin CPMM active-window composition CLI (contract
 * docs/research-planning/cpmm-active-window-cli-step7-contract.md, CL01–CL18).
 *
 * Live runs use only synthetic injected dependencies: a scripted in-memory fetch, a fake `ws`-like
 * client, a virtual clock, injected timers, a fake signal source and an injected configuration.
 * The accepted composition and verifier do all the work. Offline guard only: no socket, provider
 * request, real configuration, credential file, real clock or `data/`.
 *
 * Provenance: the fake client, pool, swap, transaction and frame fixtures and the virtual-clock
 * driver are ported from the accepted `cpmm-active-window-composition.test.ts` (accepted through
 * 56120d3); that file is unchanged.
 */
import { createHook } from "node:async_hooks";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encodeBase58 } from "../providers/solana-rpc/SolanaRpcMintAccountParser.js";
import {
  FIXTURE_CPMM_POOL_ADDRESS,
  FIXTURE_CPMM_TOKEN_0_VAULT,
  FIXTURE_CPMM_TOKEN_1_VAULT,
  createAuthoritativeCpmmSplVaultBuffer,
  createAuthoritativeRaydiumCpmmBuffer,
} from "../research/pilot/fixtures/AuthoritativeCpmmFixtures.js";
import type {
  CpmmWsClientConstructor,
  CpmmWsClientEvent,
  CpmmWsClientLike,
  CpmmWsClientOptions,
} from "../candidate-scanner/CpmmPoolWebSocketTransport.js";
import type { PaperRequestSessionTimers } from "../candidate-scanner/PaperRequestSession.js";
import {
  CPMM_WINDOW_SCOPED_FAILURES,
  cpmmCorroboratedSlots,
} from "../candidate-scanner/CpmmWindowPlacement.js";
import { CpmmResolutionAccountingLedger } from "../candidate-scanner/CpmmResolutionAccountingLedger.js";
import {
  CANONICAL_CPMM_AUTH_BUMP,
  adaptRaydiumCpmmPoolState,
} from "../candidate-scanner/RaydiumCpmmPoolStateAdapter.js";
import {
  CPMM_SWAP_BASE_INPUT_DISCRIMINATOR,
  CPMM_SWAP_EVENT_DISCRIMINATOR,
  RAYDIUM_CPMM_AUTHORITY,
  RAYDIUM_CPMM_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from "../candidate-scanner/RaydiumCpmmSwapDecoder.js";
import {
  pageResponse,
  scalarResponse,
  syntheticSignature,
  type SyntheticHistoryRecord,
} from "../candidate-scanner/fixtures/SyntheticCpmmHistoryFixture.js";
import {
  CPMM_OBSERVATION_COMPONENT_SOURCES,
  CPMM_OBSERVATION_COMPONENT_VERSIONS,
  CPMM_OBSERVATION_DEPENDENCY_ERRORS,
  CPMM_OBSERVATION_PROFILE_LIMITS,
  CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS,
} from "./cpmm-pool-observation.js";
import {
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL,
  CPMM_RUGCHECK_ORIGIN,
  CPMM_SOLANA_TRACKER_ORIGIN,
} from "./cpmm-active-window-composition.js";
import {
  syntheticMintAccountResponse,
  syntheticRugCheckReport,
  syntheticSolanaTrackerBundlersPayload,
} from "../candidate-scanner/fixtures/SyntheticPaperSecurityEvidenceFixture.js";
import { CPMM_LP_MINT_SEED_PINNED, verifyCpmmSecurityEvidence } from "./cpmm-security-evidence.js";
import {
  CPMM_EVIDENCE_FILES,
  verifyCpmmObservationEvidence,
} from "./cpmm-pool-observation-evidence.js";
import type { CpmmConnectionRunReport } from "../candidate-scanner/CpmmPoolConnectionOwner.js";
import {
  CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
  CPMM_ACTIVE_WINDOW_RESULT_FILES,
} from "./cpmm-active-window-result-evidence.js";
import {
  CPMM_ACTIVE_WINDOW_ANALYSIS_ERRORS,
  CPMM_ACTIVE_WINDOW_CLI_EXIT_CODES,
  CPMM_ACTIVE_WINDOW_CLI_USAGE,
  CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_SOURCES,
  CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_VERSIONS,
  CPMM_ACTIVE_WINDOW_DECISION_TIME_LINE,
  CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_SOURCES,
  CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_VERSIONS,
  CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_SOURCES,
  CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS,
  buildCpmmActiveWindowPlan,
  cpmmActiveWindowCliExitCode,
  cpmmActiveWindowLiveReport,
  cpmmActiveWindowVerifyReport,
  printableCpmmActiveWindowError,
  runCpmmActiveWindowCli,
  type CpmmActiveWindowCliDeps,
  type CpmmActiveWindowCliResult,
} from "./cpmm-active-window.js";

// ---------------------------------------------------------------------------------------------
// Fixtures (ported)
// ---------------------------------------------------------------------------------------------

/** Built at runtime: a synthetic credential value, never a real one. */
const SECRET = ["synthetic", "cli", "window", "credential", "0123456789"].join("-");
const HOST = "rpc.example.test";
const RPC_URL = `https://${HOST}/?api-key=${SECRET}`;
const STREAM_URL = `wss://${HOST}/ws?api-key=${SECRET}`;
const ENV = Object.freeze({ SOLANA_RPC_URL: RPC_URL, SOLANA_WS_URL: STREAM_URL });
const X = CPMM_ACTIVE_WINDOW_CLI_EXIT_CODES;
const SUB_REQ = 1;
const UNSUB_REQ = 2;
const SUB = 4242;
const OBSERVATION_MS = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1.owner.observationMs;
const CLI_PATH = fileURLToPath(new URL("./cpmm-active-window.ts", import.meta.url));
const BACKEND_DIR = path.resolve(path.dirname(CLI_PATH), "..", "..");

/**
 * Libuv threadpool work the code under test awaits (the WebCrypto digest behind
 * `PublicKey.findProgramAddress` in the composition's `beforeObservation`, and async fs if any
 * appears) completes in real time, not within a fixed number of event-loop turns. The virtual
 * clock must not move while any is outstanding (the composition harness's rule since b8ba8f9).
 */
const outstandingRealWork = new Set<number>();
const REAL_WORK_TYPES = new Set(["HASHREQUEST", "FSREQCALLBACK", "FSREQPROMISE"]);
createHook({
  init(id, type) {
    if (REAL_WORK_TYPES.has(type)) outstandingRealWork.add(id);
  },
  before(id) {
    outstandingRealWork.delete(id);
  },
  destroy(id) {
    outstandingRealWork.delete(id);
  },
}).enable();
const flush = async (rounds = 8) => {
  for (;;) {
    for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
    if (outstandingRealWork.size === 0) return;
    while (outstandingRealWork.size > 0) await new Promise((r) => setImmediate(r));
  }
};
const TMP = mkdtempSync(path.join(tmpdir(), "cpmm-active-window-cli-test-"));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});
let dirCounter = 0;
const freshRoot = () => {
  const d = path.join(TMP, `root-${++dirCounter}`);
  mkdirSync(d);
  return d;
};

type Cb = (err?: unknown) => void;
class FakeClient implements CpmmWsClientLike {
  public readonly listeners = new Map<string, ((...a: unknown[]) => void)[]>();
  public stallClose = false;
  public terminateCalls = 0;
  #rs = 0;
  #binaryType = "nodebuffer";
  constructor(
    public readonly address: string,
    public readonly options: CpmmWsClientOptions,
  ) {}
  get readyState(): number {
    return this.#rs;
  }
  get binaryType(): string {
    return this.#binaryType;
  }
  set binaryType(v: string) {
    this.#binaryType = v;
  }
  on(event: CpmmWsClientEvent, listener: (...a: unknown[]) => void): this {
    const ls = this.listeners.get(event) ?? [];
    ls.push(listener);
    this.listeners.set(event, ls);
    return this;
  }
  emit(event: string, ...args: unknown[]): void {
    const ls = this.listeners.get(event) ?? [];
    if (event === "error" && ls.length === 0) throw args[0];
    for (const l of [...ls]) l(...args);
  }
  send(_data: string, cb: Cb): void {
    queueMicrotask(() => cb());
  }
  ping(data: Uint8Array, _mask: boolean, cb: Cb): void {
    queueMicrotask(() => cb());
    const echo = Buffer.from(data);
    queueMicrotask(() => this.emit("pong", echo));
  }
  pong(_data: Uint8Array, _mask: boolean, cb: Cb): void {
    queueMicrotask(() => cb());
  }
  close(): void {
    if (this.stallClose) return;
    this.#rs = 3;
    this.emit("close", 1000, Buffer.from("bye"));
  }
  terminate(): void {
    this.terminateCalls++;
    this.#rs = 2;
  }
  open(): void {
    this.#rs = 1;
    this.emit("open");
  }
  message(data: unknown): void {
    this.emit("message", data, false);
  }
  drop(): void {
    this.#rs = 3;
    this.emit("close", 1006, Buffer.from(""));
  }
}

const u64 = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const key = (n: number) => {
  const b = new Uint8Array(32);
  b[0] = 0xa0;
  b[1] = n;
  b[31] = 7;
  return new PublicKey(b).toBase58();
};
const signatureOf = (n: number) => {
  const b = new Uint8Array(64);
  b[0] = 0x5a;
  b[1] = n;
  b[63] = 3;
  return encodeBase58(b);
};
const PAYER = key(1);
const USER_WSOL = key(4);
const USER_TOKEN = key(5);
const AMM_CONFIG = key(6);
const OBSERVATION = key(7);
const CANDIDATE = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const ACCOUNT_SLOT = 300_000_000;
const vault = (mint: string, raw: bigint) =>
  createAuthoritativeCpmmSplVaultBuffer({
    mintBase58: mint,
    ownerBase58: RAYDIUM_CPMM_AUTHORITY,
    rawAmount: raw,
    state: 1,
  });
const ACCOUNTS = [
  {
    address: FIXTURE_CPMM_POOL_ADDRESS,
    owner: RAYDIUM_CPMM_PROGRAM_ID,
    data: createAuthoritativeRaydiumCpmmBuffer({
      authBump: CANONICAL_CPMM_AUTH_BUMP,
      token0MintBase58: CANDIDATE,
      token1MintBase58: WSOL_MINT,
      mint0Decimals: 6,
      mint1Decimals: 9,
      status: 0,
      creatorFeeOn: 0,
      enableCreatorFee: false,
    }),
  },
  {
    address: FIXTURE_CPMM_TOKEN_0_VAULT,
    owner: SPL_TOKEN_PROGRAM_ID,
    data: vault(CANDIDATE, 10_000_000_000n),
  },
  {
    address: FIXTURE_CPMM_TOKEN_1_VAULT,
    owner: SPL_TOKEN_PROGRAM_ID,
    data: vault(WSOL_MINT, 50_000_000_000n),
  },
];
const TARGET = { poolAddress: FIXTURE_CPMM_POOL_ADDRESS, candidateMint: CANDIDATE };
const POOL = (() => {
  const raw = (i: number) => ({
    address: ACCOUNTS[i]!.address,
    data: ACCOUNTS[i]!.data,
    ownerProgramId: ACCOUNTS[i]!.owner,
    slot: ACCOUNT_SLOT,
  });
  const r = adaptRaydiumCpmmPoolState({
    target: TARGET,
    poolAccount: raw(0),
    vault0Account: raw(1),
    vault1Account: raw(2),
  });
  if (!r.ok) throw new Error(`fixture refused: ${r.refusalCode}`);
  return r;
})();

interface Ix {
  program: string;
  accounts: string[];
  data: Uint8Array;
  children?: Ix[];
  logData?: string[];
}
function swapBuy(inAmount = 1_000_000_000n, outAmount = 2_500_000n): Ix {
  const event = Buffer.concat([
    Buffer.from(CPMM_SWAP_EVENT_DISCRIMINATOR),
    Buffer.from(new PublicKey(POOL.poolAddress).toBytes()),
    u64(123n),
    u64(456n),
    u64(inAmount),
    u64(outAmount),
    u64(0n),
    u64(0n),
    Buffer.from([1]),
    Buffer.from(new PublicKey(WSOL_MINT).toBytes()),
    Buffer.from(new PublicKey(POOL.candidateMint).toBytes()),
    u64(7n),
    u64(0n),
    Buffer.from([0]),
  ]);
  const tc = (amount: bigint, decimals: number) =>
    Buffer.concat([Buffer.from([12]), u64(amount), Buffer.from([decimals])]);
  return {
    program: RAYDIUM_CPMM_PROGRAM_ID,
    accounts: [
      PAYER,
      RAYDIUM_CPMM_AUTHORITY,
      AMM_CONFIG,
      POOL.poolAddress,
      USER_WSOL,
      USER_TOKEN,
      POOL.quoteVaultAddress,
      POOL.baseVaultAddress,
      SPL_TOKEN_PROGRAM_ID,
      SPL_TOKEN_PROGRAM_ID,
      WSOL_MINT,
      POOL.candidateMint,
      OBSERVATION,
    ],
    data: Buffer.concat([
      Buffer.from(CPMM_SWAP_BASE_INPUT_DISCRIMINATOR),
      u64(inAmount),
      u64(outAmount - 1n),
    ]),
    logData: [event.toString("base64")],
    children: [
      {
        program: SPL_TOKEN_PROGRAM_ID,
        accounts: [USER_WSOL, WSOL_MINT, POOL.quoteVaultAddress, PAYER],
        data: tc(inAmount, 9),
      },
      {
        program: SPL_TOKEN_PROGRAM_ID,
        accounts: [POOL.baseVaultAddress, POOL.candidateMint, USER_TOKEN, RAYDIUM_CPMM_AUTHORITY],
        data: tc(outAmount, POOL.baseDecimals),
      },
    ],
  };
}
const TX_ERROR = { InstructionError: [0, { Custom: 6001 }] };
function txResult(sig: string, slot: number, blockTime: number, kind?: Arrival["kind"]): unknown {
  const top: Ix[] = [
    kind === "unsupported"
      ? { program: RAYDIUM_CPMM_PROGRAM_ID, accounts: [POOL.poolAddress], data: Buffer.alloc(8) }
      : swapBuy(),
  ];
  const keys: string[] = [PAYER];
  const add = (k: string) => {
    if (!keys.includes(k)) keys.push(k);
  };
  const collect = (ix: Ix) => {
    add(ix.program);
    ix.accounts.forEach(add);
    ix.children?.forEach(collect);
  };
  top.forEach(collect);
  const compile = (ix: Ix, stackHeight: number | null) => ({
    programIdIndex: keys.indexOf(ix.program),
    accounts: ix.accounts.map((a) => keys.indexOf(a)),
    data: encodeBase58(ix.data),
    stackHeight,
  });
  const logs: string[] = [];
  const log = (ix: Ix, depth: number) => {
    logs.push(`Program ${ix.program} invoke [${depth}]`);
    for (const d of ix.logData ?? []) logs.push(`Program data: ${d}`);
    for (const c of ix.children ?? []) log(c, depth + 1);
    logs.push(`Program ${ix.program} consumed 1000 of 200000 compute units`);
    logs.push(`Program ${ix.program} success`);
  };
  top.forEach((t) => log(t, 1));
  return {
    slot,
    blockTime,
    version: 1,
    transaction: {
      signatures: [sig],
      message: {
        header: {
          numRequiredSignatures: 1,
          numReadonlySignedAccounts: 0,
          numReadonlyUnsignedAccounts: 0,
        },
        accountKeys: keys,
        recentBlockhash: key(99),
        instructions: top.map((t) => compile(t, null)),
        transactionConfig: {
          priorityFee: 5_000,
          computeUnitLimit: 200_000,
          loadedAccountsDataSizeLimit: null,
          heapSize: null,
        },
      },
    },
    meta: {
      err: kind === "failed" ? TX_ERROR : null,
      fee: 5000,
      innerInstructions: top
        .map((t, index) => ({
          index,
          instructions: (t.children ?? []).map((c) => compile(c, 2)),
        }))
        .filter((g) => g.instructions.length > 0),
      loadedAddresses: { writable: [], readonly: [] },
      logMessages: logs,
    },
  };
}
const enc = (v: unknown) => Buffer.from(JSON.stringify(v));
const ackFrame = () => enc({ jsonrpc: "2.0", id: SUB_REQ, result: SUB });
const unsubAck = () => enc({ jsonrpc: "2.0", id: UNSUB_REQ, result: true });
const notif = (sig: string, slot: number, error: unknown = null) =>
  enc({
    jsonrpc: "2.0",
    method: "logsNotification",
    params: {
      subscription: SUB,
      result: {
        context: { slot },
        value: { signature: sig, err: error, logs: ["Program log: swap"] },
      },
    },
  });
interface RpcRequest {
  readonly id: number;
  readonly method: string;
  readonly params: unknown[];
}
function accountsResponse(req: RpcRequest): Response {
  const keys = req.params[0] as string[];
  return Response.json({
    jsonrpc: "2.0",
    id: req.id,
    result: {
      context: { slot: ACCOUNT_SLOT, apiVersion: "2.0.0" },
      value: keys.map((address) => {
        const a = ACCOUNTS.find((entry) => entry.address === address)!;
        return {
          data: [a.data.toString("base64"), "base64"],
          owner: a.owner,
          lamports: 1,
          executable: false,
          rentEpoch: 0,
          space: a.data.length,
        };
      }),
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Synthetic dependencies and the virtual-clock driver
// ---------------------------------------------------------------------------------------------

const T0 = 1_794_829_400_000;
const SLOT = 312_000_000;
const S_C = SLOT + 100;
const STEP = 250;
const E_REL = 65_000;
const A: SyntheticHistoryRecord = {
  signature: syntheticSignature(77),
  slot: SLOT - 50,
  blockTime: Math.floor(T0 / 1000) - 10,
};
const OLDER: SyntheticHistoryRecord = {
  signature: syntheticSignature(78),
  slot: SLOT - 80,
  blockTime: Math.floor(T0 / 1000) - 40,
};

class FakeSignals {
  public readonly listeners = new Map<string, Set<() => void>>();
  constructor(private readonly fail: { install?: string; remove?: string } = {}) {}
  on(event: string, listener: () => void): unknown {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
    if (event === this.fail.install) throw new Error(`install ${SECRET}`);
    return this;
  }
  removeListener(event: string, listener: () => void): unknown {
    if (event === this.fail.remove) throw new Error(`remove ${SECRET}`);
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  emit(event: string): void {
    for (const l of [...(this.listeners.get(event) ?? [])]) l();
  }
  count(): number {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0);
  }
}

interface Arrival {
  n: number;
  at: number;
  late?: boolean;
  chainAt?: number;
  txDelayMs?: number;
  kind?: "failed" | "unsupported" | "not-found";
  notifiedFailure?: boolean;
  differentNotificationError?: boolean;
  slot?: number;
}
interface Scenario {
  arrivals?: Arrival[];
  bootstrapPage?: SyntheticHistoryRecord[];
  /** The enumeration page lacks the bootstrap anchor (ANCHOR_NOT_FOUND). */
  noAnchor?: boolean;
  extraHistory?: SyntheticHistoryRecord[];
  events?: { at: number; fn: (h: Harness) => void }[];
  signals?: FakeSignals;
  root?: string;
  runId?: string;
  /** Deliver the fixtures explicitly via events or the clock, not via the default timeline. */
  manualArrivals?: boolean;
  clock?: (h: Harness) => () => number;
  /** Stage 4c: answers a request before the scripted methods (undefined falls through). */
  rpc?: (req: RpcRequest) => Response | undefined;
  /** T3: answers a GET provider request; undefined is refused. */
  provider?: (url: string) => Response | undefined;
}
type Harness = ReturnType<typeof harness>;
function harness(s: Scenario) {
  const state = { now: T0 };
  let nextTimer = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  const calls: (RpcRequest & { at: number })[] = [];
  const providerCalls: { url: string; headers: Record<string, string> }[] = [];
  const instances: FakeClient[] = [];
  const lines: string[] = [];
  const used = { loadEnvironment: 0, fetch: 0, ws: 0 };
  const h = {
    state,
    calls,
    providerCalls,
    instances,
    lines,
    used,
    root: s.root ?? freshRoot(),
    signals: s.signals ?? new FakeSignals(),
    clientAt: null as number | null,
    ackAt: null as number | null,
    cutoff: null as number | null,
    get client(): FakeClient {
      return instances[0]!;
    },
    /** Virtual timers still queued (the driver waits in real time while there are none). */
    pendingTimers: () => queue.size,
    timers: undefined as unknown as PaperRequestSessionTimers,
    to: async (_t: number) => {
      void _t;
    },
  };
  h.timers = {
    setTimeout: (fn, ms) => {
      const id = ++nextTimer;
      queue.set(id, { at: state.now + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout: (handle) => {
      queue.delete(handle as number);
    },
  };
  h.to = async (t: number) => {
    for (;;) {
      await flush();
      let best: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of queue) {
        if (entry[1].at <= t && (!best || entry[1].at < best[1].at)) best = entry;
      }
      if (!best) break;
      queue.delete(best[0]);
      if (best[1].at > state.now) state.now = best[1].at;
      best[1].fn();
    }
    if (t > state.now) state.now = t;
    await flush();
  };
  const arrivals = s.arrivals ?? [];
  const slotOf = (a: Arrival) => a.slot ?? (a.late ? S_C + 50 + a.n : SLOT + a.n);
  const btOf = (a: Arrival) => Math.floor((h.ackAt! + (a.chainAt ?? a.at)) / 1000) - 1;
  const bySig = new Map(arrivals.map((a) => [signatureOf(a.n), a]));
  const fetchFn = (async (_url: unknown, init?: RequestInit) => {
    used.fetch++;
    if (init?.method === "GET") {
      providerCalls.push({
        url: String(_url),
        headers: { ...(init.headers as Record<string, string> | undefined) },
      });
      const answer = s.provider?.(String(_url));
      if (answer !== undefined) return answer;
      throw new Error("UNSCRIPTED_PROVIDER_REQUEST");
    }
    const req = JSON.parse(String(init?.body)) as RpcRequest;
    calls.push({ ...req, at: state.now });
    const reply = (text: string) => new Response(text, { status: 200 });
    const custom = s.rpc?.(req);
    if (custom !== undefined) return custom;
    if (req.method === "getMultipleAccounts") return accountsResponse(req);
    if (req.method === "getSignaturesForAddress") {
      const config = req.params[1] as Record<string, unknown>;
      if (!("minContextSlot" in config))
        return reply(pageResponse(req.id, s.bootstrapPage ?? [A, OLDER]));
      if (s.noAnchor === true) return reply(pageResponse(req.id, [OLDER]));
      const page = [
        ...arrivals
          .filter((a) => !a.late && btOf(a) <= h.cutoff!)
          .map((a) => ({
            signature: signatureOf(a.n),
            slot: slotOf(a),
            blockTime: btOf(a),
            err: a.kind === "failed" ? TX_ERROR : null,
          })),
        ...(s.extraHistory ?? []),
        A,
        OLDER,
      ].sort((x, y) => y.slot - x.slot);
      return reply(pageResponse(req.id, page));
    }
    if (req.method === "getSlot") return reply(scalarResponse(req.id, S_C));
    if (req.method === "getBlockTime") {
      h.cutoff = Math.floor(state.now / 1000) - 2;
      return reply(scalarResponse(req.id, h.cutoff));
    }
    if (req.method === "getTransaction") {
      const sig = req.params[0] as string;
      const a = bySig.get(sig)!;
      if (a.txDelayMs !== undefined) {
        await new Promise<void>((resolve) => h.timers.setTimeout(resolve, a.txDelayMs!));
      }
      return reply(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: a.kind === "not-found" ? null : txResult(sig, slotOf(a), btOf(a), a.kind),
        }),
      );
    }
    throw new Error("UNSCRIPTED_REQUEST");
  }) as unknown as typeof fetch;
  const ctor = class extends FakeClient {
    constructor(address: string, options: CpmmWsClientOptions) {
      super(address, options);
      instances.push(this);
      h.clientAt = state.now;
    }
  } as unknown as CpmmWsClientConstructor;
  const deps = (over: Partial<CpmmActiveWindowCliDeps> = {}): CpmmActiveWindowCliDeps => ({
    env: ENV,
    loadEnvironment: () => {
      used.loadEnvironment++;
    },
    fetchFn,
    loadWebSocketConstructor: async () => {
      used.ws++;
      return ctor;
    },
    clock: s.clock?.(h as Harness) ?? (() => state.now),
    timers: h.timers,
    signals: h.signals,
    projectRoot: h.root,
    log: (line) => {
      lines.push(line);
      allLines.push(line);
    },
    ...over,
  });
  return Object.assign(h, { deps, arrivals, slotOf });
}

/** Drives the client side and the clock until `pending` settles. */
async function drive<T>(h: Harness, s: Scenario, pending: Promise<T>): Promise<T> {
  let settled = false;
  void pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  type Ev = { at: number; fn: () => void };
  let timeline: Ev[] | null = null;
  let t = h.state.now;
  let idle = 0;
  while (!settled && t < T0 + 2_000_000) {
    // Before the composition schedules anything (lazy imports take real time), wait in real time
    // instead of advancing the virtual clock past every deadline.
    if (h.pendingTimers() === 0 && h.instances.length === 0 && idle < 2_000) {
      idle++;
      await new Promise((r) => setTimeout(r, 5));
      continue;
    }
    t += STEP;
    await h.to(t);
    if (h.instances.length > 0 && timeline === null) {
      const c = h.client;
      c.open();
      await h.to(h.state.now + STEP);
      c.message(ackFrame());
      h.ackAt = h.state.now;
      await flush();
      timeline = (s.manualArrivals ? [] : h.arrivals).map((a) => ({
        at: h.ackAt! + a.at,
        fn: () => c.message(arrivalFrame(h, a)),
      }));
      for (const e of s.events ?? []) timeline.push({ at: h.ackAt + e.at, fn: () => e.fn(h) });
      timeline.push({ at: h.clientAt! + OBSERVATION_MS, fn: () => c.message(unsubAck()) });
      timeline.sort((x, y) => x.at - y.at);
      t = h.state.now;
    }
    while (timeline !== null && timeline.length > 0 && timeline[0]!.at <= h.state.now) {
      timeline.shift()!.fn();
      await flush();
    }
  }
  return pending;
}

const allLines: string[] = [];
const ARGS = (runId = "aw-1") => [
  "--pool",
  TARGET.poolAddress,
  "--mint",
  TARGET.candidateMint,
  "--run-id",
  runId,
];
async function live(
  s: Scenario = {},
  over: Partial<CpmmActiveWindowCliDeps> = {},
  profile?: "v2" | "v3" | "v4",
) {
  const h = harness(s);
  const flags = profile === undefined ? [] : ["--profile", profile];
  const r = await drive(
    h,
    s,
    runCpmmActiveWindowCli([...ARGS(s.runId), ...flags, "--live"], h.deps(over)),
  );
  return { h, r };
}
const ACTIVE: Scenario = {
  arrivals: [
    { n: 1, at: 30_000 },
    { n: 2, at: E_REL + 25_000, late: true },
  ],
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>;
const reportOf = (r: CpmmActiveWindowCliResult) => r.report as Doc;
/** The verify arguments for a live run's sealed bundles, relative to its project root. */
const verifyArgs = (h: Harness, r: CpmmActiveWindowCliResult) => {
  const args = ["--verify", `data/research/cpmm-active-window-results/aw-1`];
  for (const s of reportOf(r).sources as Doc[]) {
    if (s.status === "PRESENT") args.push(`--${String(s.role).toLowerCase()}-dir`, s.relativeDir);
  }
  const security = reportOf(r).security as Doc | undefined;
  if (security?.status === "PRESENT") args.push("--security-dir", security.relativeDir);
  void h;
  return args;
};
/** Verify-mode dependencies that fail loudly if anything but the configuration is touched. */
const verifyDeps = (h: Harness, over: Partial<CpmmActiveWindowCliDeps> = {}) => {
  const lines: string[] = [];
  const used = { loadEnvironment: 0, fetch: 0, ws: 0 };
  const deps: CpmmActiveWindowCliDeps = {
    env: ENV,
    loadEnvironment: () => {
      used.loadEnvironment++;
    },
    fetchFn: (() => {
      used.fetch++;
      throw new Error("fetch touched");
    }) as unknown as typeof fetch,
    loadWebSocketConstructor: () => {
      used.ws++;
      throw new Error("ws touched");
    },
    signals: new FakeSignals({ install: "SIGINT" }),
    projectRoot: h.root,
    log: (line) => {
      lines.push(line);
      allLines.push(line);
    },
    ...over,
  };
  return { deps, lines, used };
};
const sha = (b: string) => createHash("sha256").update(b).digest("hex");

function burst(count: number, at: number, txDelayMs?: number): Arrival[] {
  return Array.from({ length: count }, (_, i) => ({
    n: i + 1,
    at,
    ...(txDelayMs === undefined ? {} : { txDelayMs }),
  }));
}

function arrivalFrame(h: Harness, a: Arrival) {
  const error =
    (a.notifiedFailure ?? a.kind === "failed")
      ? a.differentNotificationError
        ? { InstructionError: [0, { Custom: 2 }] }
        : TX_ERROR
      : null;
  return notif(signatureOf(a.n), h.slotOf(a), error);
}
function deliver(h: Harness, arrivals: Arrival[] = h.arrivals): void {
  for (const a of arrivals) h.client.message(arrivalFrame(h, a));
}

function sealedSource(h: Harness, r: CpmmActiveWindowCliResult, role: string): string {
  const source = (reportOf(r).sources as Doc[]).find((entry) => entry.role === role);
  if (source?.status !== "PRESENT") throw new Error(`missing sealed ${role}`);
  return path.join(h.root, source.relativeDir as string);
}
const readDoc = (dir: string, name: string): Doc =>
  JSON.parse(readFileSync(path.join(dir, name), "utf8")) as Doc;
const ownerOf = (h: Harness, r: CpmmActiveWindowCliResult): CpmmConnectionRunReport =>
  readDoc(sealedSource(h, r, "OBSERVATION"), CPMM_EVIDENCE_FILES.ownerReport).report
    .value as CpmmConnectionRunReport;
const decisionOf = (h: Harness, r: CpmmActiveWindowCliResult): Doc =>
  readDoc(path.join(h.root, verifyArgs(h, r)[1]!), CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState)
    .state as Doc;

/** Rehash a copy so verification tests semantics rather than a failed file hash. */
function alteredResultArgs(
  h: Harness,
  r: CpmmActiveWindowCliResult,
  label: string,
  edits: Record<string, (doc: Doc) => void>,
): string[] {
  const args = verifyArgs(h, r);
  const dir = path.join(h.root, args[1]!);
  const copy = `${dir}-${label}`;
  cpSync(dir, copy, { recursive: true });
  const manifestFile = CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest;
  const manifest = readDoc(copy, manifestFile);
  for (const [file, edit] of Object.entries(edits)) {
    if (file === manifestFile) {
      edit(manifest);
      continue;
    }
    const doc = readDoc(copy, file);
    edit(doc);
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    writeFileSync(path.join(copy, file), text);
    const entry = (manifest.files as Doc[]).find((f) => f.path === file)!;
    Object.assign(entry, { sha256: sha(text), bytes: Buffer.byteLength(text) });
  }
  writeFileSync(path.join(copy, manifestFile), `${JSON.stringify(manifest, null, 2)}\n`);
  args[1] = path.relative(h.root, copy);
  return args;
}

describe("Harness: threadpool work holds the virtual clock", () => {
  it("a WebCrypto digest is tracked as soon as it starts and has settled when flush() returns", async () => {
    // If Node renames the async resource type, the digest goes untracked and this fails, instead
    // of the clock silently running ahead of it again.
    const before = new Set(outstandingRealWork);
    let settled = false;
    const digest = globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(32)).then((bytes) => {
      settled = true;
      return bytes;
    });
    expect([...outstandingRealWork].filter((id) => !before.has(id))).toHaveLength(1);
    await flush();
    expect(settled).toBe(true);
    expect(outstandingRealWork.size).toBe(0);
    expect((await digest).byteLength).toBe(32);
  });
});

describe("AW03 scoped semantics (real CLI, synthetic transports)", () => {
  const lateFailure: Arrival = { n: 4, at: E_REL + 25_000, late: true, kind: "failed" };
  const inWindow = [1, 2, 3].map((n) => ({ n, at: 20_000 + n * 5_000 }));
  const files = CPMM_ACTIVE_WINDOW_RESULT_FILES;
  const verified = (h: Harness, r: CpmmActiveWindowCliResult) =>
    readDoc(path.join(h.root, verifyArgs(h, r)[1]!), files.verified);

  it("AW03-FA01 / AW03-FB02: late failed and unsupported facts retain null times and do not block W", async () => {
    const open = vi.spyOn(CpmmResolutionAccountingLedger.prototype, "openEpoch");
    const { h, r, accounting } = await live(
      {
        arrivals: [
          ...inWindow,
          lateFailure,
          {
            n: 5,
            at: E_REL + 32_000,
            late: true,
            kind: "unsupported",
          },
        ],
      },
      {},
      "v2",
    )
      .then((result) => ({
        ...result,
        accounting: open.mock.contexts[0] as CpmmResolutionAccountingLedger,
      }))
      .finally(() => {
        open.mockRestore();
      });
    expect(r.exitCode).toBe(X.OK);
    const observation = sealedSource(h, r, "OBSERVATION");
    const manifest = readDoc(observation, CPMM_EVIDENCE_FILES.manifest);
    expect(manifest.windowSemantics).toBe(CPMM_WINDOW_SCOPED_FAILURES);
    const ledger = readDoc(observation, CPMM_EVIDENCE_FILES.ledger);
    expect(ledger.records.value.filter((row: Doc) => row.verifiedSlot > S_C)).toEqual([
      expect.objectContaining({
        signature: signatureOf(4),
        verifiedBlockTimeSec: null,
        notifiedBlockTimeSec: null,
        factKind: "RECORDED_FAILED_TRANSACTION",
      }),
      expect.objectContaining({
        signature: signatureOf(5),
        verifiedBlockTimeSec: null,
        notifiedBlockTimeSec: null,
        factKind: "UNRESOLVED",
        factCode: "UNSUPPORTED_INSTRUCTION",
      }),
    ]);
    expect(ownerOf(h, r)).toMatchObject({
      connectionRunClean: true,
      collector: {
        blockingFrames: 1,
        notificationsWithTransactionError: 1,
        collectionClean: false,
        operationalCollectionClean: true,
      },
    });
    expect(verified(h, r).reconciliation).toMatchObject({
      status: "RECONCILED_ACTIVE_WINDOW_POLICY_PENDING",
      blocking: [],
      postCutoffFailedTransactions: [signatureOf(4)],
      comparison: {
        matched: inWindow.map((a) => signatureOf(a.n)).sort(),
        afterCutoff: [signatureOf(4), signatureOf(5)].sort(),
        late: [],
        epochPositionUnknown: [],
      },
    });
    const section = verified(h, r);
    const window = {
      epoch: 1,
      windowStartMs: section.reconciliation.window.startMs as number,
      windowEndMs: section.reconciliation.window.endMs as number,
      receiptFrontierMs: section.decisionTimeMs as number,
      cutoff: {
        slot: S_C,
        blockTimeMs: section.reconciliation.window.cutoffBlockTimeMs as number,
        provenance: "ON_CHAIN_BLOCK_TIME" as const,
      },
    };
    const observationOptions = {
      acquisitionDir: sealedSource(h, r, "ACQUISITION"),
      historyDirs: {
        bootstrap: sealedSource(h, r, "BOOTSTRAP"),
        enumeration: sealedSource(h, r, "ENUMERATION"),
      },
    };
    const proof = verifyCpmmObservationEvidence(observation, {
      ...observationOptions,
      analysisSecrets: [SECRET],
    });
    expect(accounting.summarize(window, proof)).toMatchObject({
      status: "SUMMARY",
      summary: { afterCutoff: 2, positionUnknown: 0, lateInWindow: 0 },
    });
    for (const withoutProof of [
      { ...proof },
      verifyCpmmObservationEvidence(observation, observationOptions),
    ]) {
      expect(accounting.summarize(window, withoutProof)).toMatchObject({
        status: "SUMMARY",
        summary: { afterCutoff: 0, positionUnknown: 2, lateInWindow: 2 },
      });
    }
    expect(reportOf(r).flags).toEqual(CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS);
    expect(reportOf(r).verifiedAfterCapture.postCutoffFailedTransactions).toEqual([signatureOf(4)]);
  });

  it.each([
    "in-window",
    "history-only",
    "contradicted",
    "different-error",
    "notified-only",
    "duplicate",
    "cutoff-equal",
    "cutoff-less",
  ] as const)(
    "AW03-FA02 / AW03-FB02: %s failure stays blocking on a verified clean run",
    async (kind) => {
      const failures: Arrival[] =
        kind === "history-only"
          ? []
          : [
              {
                ...lateFailure,
                ...(kind === "in-window" ? { at: 45_000, late: false } : {}),
                ...(kind === "contradicted" ? { notifiedFailure: false } : {}),
                ...(kind === "different-error" ? { differentNotificationError: true } : {}),
                ...(kind === "notified-only"
                  ? { kind: "not-found" as const, notifiedFailure: true }
                  : {}),
                ...(kind === "cutoff-equal" ? { slot: S_C } : {}),
                ...(kind === "cutoff-less" ? { slot: S_C - 1 } : {}),
              },
            ];
      const { h, r } = await live(
        {
          arrivals: [...inWindow, ...failures],
          ...(kind === "duplicate"
            ? {
                events: [
                  {
                    at: lateFailure.at + 3000,
                    fn: (h: Harness) => h.client.message(arrivalFrame(h, lateFailure)),
                  },
                ],
              }
            : {}),
          ...(kind !== "history-only"
            ? {}
            : {
                extraHistory: [
                  {
                    signature: signatureOf(4),
                    slot: SLOT + 4,
                    blockTime: Math.floor(T0 / 1000) + 44,
                    err: TX_ERROR,
                  },
                ],
              }),
        },
        {},
        "v2",
      );
      expect(r.exitCode).toBe(X.OK);
      expect(reportOf(r)).toMatchObject({
        outcome: "DECIDED_REFUSED",
        runtime: { run: { status: "SUCCEEDED" } },
        resultBundle: { sealed: true, verification: "VERIFIED" },
      });
      expect(verified(h, r).reconciliation).toMatchObject({
        status: "BLOCKED",
        blocking: expect.arrayContaining(["POLICY_PENDING_FAILED_TRANSACTION"]),
        postCutoffFailedTransactions: [],
      });
      const args = verifyArgs(h, r);
      const replay = await runCpmmActiveWindowCli(
        [...args, "--analysis-credentials"],
        verifyDeps(h).deps,
      );
      expect(replay.exitCode).toBe(X.OK);
      expect(reportOf(replay).verifier.status).toBe("VERIFIED");
    },
  );

  it("AW03-FB03: a malformed frame still fails the run beside a bound late error", async () => {
    const { h, r } = await live(
      {
        arrivals: [...inWindow, lateFailure],
        events: [{ at: E_REL + 32_000, fn: (h) => h.client.message(Buffer.from("{")) }],
      },
      {},
      "v2",
    );
    expect(r.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
    expect(ownerOf(h, r)).toMatchObject({
      connectionRunClean: false,
      collector: {
        blockingFrames: 2,
        notificationsWithTransactionError: 1,
        collectionClean: false,
        operationalCollectionClean: false,
      },
    });
    expect(reportOf(r)).toMatchObject({
      runtime: { run: { status: "FAILED", firstFailure: { code: "COLLECTION_DIRTY:NOT_JSON" } } },
      resultBundle: { sealed: true, verification: "VERIFIED" },
    });
    expect(verified(h, r).reconciliation).toMatchObject({
      blocking: expect.arrayContaining(["COLLECTION_NOT_CLEAN"]),
      postCutoffFailedTransactions: [signatureOf(4)],
    });
  });

  it("AW03-FA02: rehashed contradictions cannot attest slots or clean health", async () => {
    const { h, r } = await live({ arrivals: [...inWindow, lateFailure] }, {}, "v2");
    expect(r.exitCode).toBe(X.OK);
    const origin = sealedSource(h, r, "OBSERVATION");
    const f = CPMM_EVIDENCE_FILES;
    const options = {
      acquisitionDir: sealedSource(h, r, "ACQUISITION"),
      historyDirs: {
        bootstrap: sealedSource(h, r, "BOOTSTRAP"),
        enumeration: sealedSource(h, r, "ENUMERATION"),
      },
      analysisSecrets: [SECRET],
    };
    const exchange = (readDoc(origin, f.exchangeIndex).exchanges as Doc[]).at(-1)!.path as string;
    const proof = (dir: string) => verifyCpmmObservationEvidence(dir, options);
    expect(cpmmCorroboratedSlots(proof(origin)).map((p) => p.signature)).toContain(signatureOf(4));
    for (const kind of ["slot", "signature", "id", "settlement", "operational", "owner"] as const) {
      const copy = `${origin}-${kind}`;
      cpSync(origin, copy, { recursive: true });
      const write = (file: string, doc: Doc) => {
        const text = `${JSON.stringify(doc, null, 2)}\n`;
        writeFileSync(path.join(copy, file), text);
        return { path: file, bytes: Buffer.byteLength(text), sha256: sha(text) };
      };
      let changed;
      if (kind === "settlement") {
        const ledger = readDoc(copy, f.ledger);
        const settlement = (ledger.calls as Doc[]).find(
          (c) => c.kind === "ACCOUNT_SETTLEMENT" && c.signature === signatureOf(4),
        )!;
        settlement.recordSequence--;
        changed = write(f.ledger, ledger);
      } else if (kind === "operational") {
        const collector = readDoc(copy, f.collector);
        collector.epochReport.value.operationalCollectionClean = false;
        changed = write(f.collector, collector);
      } else if (kind === "owner") {
        const owner = readDoc(copy, f.ownerReport);
        owner.report.value.connectionRunClean = false;
        changed = write(f.ownerReport, owner);
      } else {
        const doc = readDoc(copy, exchange);
        const payload = doc.body as Doc;
        const base64 = payload.storedEncoding === "base64";
        const text = base64
          ? Buffer.from(payload.stored as string, "base64").toString("utf8")
          : (payload.stored as string);
        const response = JSON.parse(text) as Doc;
        expect(response.result.transaction.signatures[0]).toBe(signatureOf(4));
        if (kind === "id") response.id += 1;
        if (kind === "slot") response.result.slot += 1;
        if (kind === "signature") response.result.transaction.signatures[0] = signatureOf(5);
        const updated = JSON.stringify(response);
        expect(Buffer.byteLength(updated)).toBe(Buffer.byteLength(text));
        payload.stored = base64 ? Buffer.from(updated).toString("base64") : updated;
        payload.originalSha256 = payload.storedSha256 = sha(updated);
        changed = write(exchange, doc);
      }
      const report = readDoc(copy, f.report);
      report.files = (report.files as Doc[]).map((e) => (e.path === changed.path ? changed : e));
      const updatedReport = write(f.report, report);
      const manifest = readDoc(copy, f.manifest);
      manifest.files = (manifest.files as Doc[]).map((e) =>
        e.path === changed.path ? changed : e.path === f.report ? updatedReport : e,
      );
      write(f.manifest, manifest);
      const verification = proof(copy);
      expect(verification.integrity.ok, kind).toBe(true);
      expect(verification.rederivation.implementedComponents, kind).toBe("MISMATCH");
      expect(cpmmCorroboratedSlots(verification), kind).toEqual([]);
    }
  });

  it("AW03-COMPAT01: an intact scoped seal is limited without analysis; a forged selector fails", async () => {
    const { h, r } = await live({ arrivals: [...inWindow, lateFailure] }, {}, "v2");
    const limited = await runCpmmActiveWindowCli(verifyArgs(h, r), verifyDeps(h).deps);
    expect(limited.exitCode).toBe(X.EVIDENCE_LIMITED);
    expect(reportOf(limited).verifier.codes).toEqual(["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"]);
    for (const [label, edit] of [
      [
        "unknown-selector",
        (m: Doc) => {
          m.windowSemantics = "UNKNOWN";
        },
      ],
      [
        "forged-legacy",
        (m: Doc) => {
          m.version = 1;
          delete m.windowSemantics;
        },
      ],
    ] as const) {
      const args = alteredResultArgs(h, r, label, { [files.manifest]: edit });
      for (const flags of [[], ["--analysis-credentials"]]) {
        const result = await runCpmmActiveWindowCli([...args, ...flags], verifyDeps(h).deps);
        expect(result.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
        if (label === "forged-legacy")
          expect(reportOf(result).verifier.codes).toContain("SOURCE_WINDOW_SEMANTICS_MISMATCH");
      }
    }
  });
});

describe("V2 offline rehearsal (real CLI, synthetic transports)", () => {
  it("V2R00: the dry-run advertises the exact rehearsed profile", async () => {
    const h = harness({});
    const r = await runCpmmActiveWindowCli([...ARGS(), "--profile", "v2"], h.deps());
    const line = h.lines.at(-1)!;
    const plan = JSON.parse(line) as Doc;
    expect(r.exitCode).toBe(X.OK);
    expect(r.planDigestSha256).toBe(sha(line));
    expect(plan.profile.limits).toEqual(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2);
    expect(sha(JSON.stringify(plan.profile.limits))).toBe(
      "c4b6f260e8d8121cc08f5aefb3b39b044e5977a9e419a204a079513079c9d103",
    );
    expect(h.used).toEqual({ loadEnvironment: 0, fetch: 0, ws: 0 });
    expect(readdirSync(h.root)).toEqual([]);
  });
  it("V2R01: four active plus eight queued drain FIFO before D and seal verifiable evidence", async () => {
    const arrivals = burst(12, 20_000);
    const { h, r } = await live(
      { arrivals, manualArrivals: true, events: [{ at: 20_000, fn: deliver }] },
      {},
      "v2",
    );
    const owner = ownerOf(h, r);
    const queue = owner.handoff.queue!;
    expect(r.exitCode).toBe(X.OK);
    expect(reportOf(r)).toMatchObject({
      outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
      resultBundle: { sealed: true, verification: "VERIFIED" },
    });
    expect(queue).toMatchObject({
      directStarts: 4,
      enqueued: 8,
      dequeued: 8,
      maxDepthObserved: 8,
      pendingAtSettlement: 0,
      transitionsObserved: 32,
    });
    expect(queue.maxWaitMsObserved).toBe(17_500);
    expect(owner.drain.status).toBe("COMPLETED");
    expect(owner.deadlines!.nominalEndMs - owner.deadlines!.startedAtMs).toBe(300_000);
    expect(owner.deadlines!.sessionDeadlineMs - T0).toBe(365_000);
    expect(
      queue.transitions.filter((t) => t.kind === "DEQUEUED_ACCOUNT_START").map((t) => t.signature),
    ).toEqual(arrivals.slice(4).map((a) => signatureOf(a.n)));
    expect(h.calls.filter((c) => c.method === "getTransaction").map((c) => c.params[0])).toEqual(
      arrivals.map((a) => signatureOf(a.n)),
    );
    expect(h.state.now - T0).toBeLessThanOrEqual(365_000);
    expect(h.instances).toHaveLength(1);
    expect(h.signals.count()).toBe(0);
    expect(decisionOf(h, r)).toMatchObject({
      version: 2,
      readiness: { kind: "READY" },
      ownerQueue: {
        outstandingAtDecision: 0,
        queuedAtDecision: 0,
        lastTransitionSeqAsOfDecision: 32,
      },
    });
    const observation = sealedSource(h, r, "OBSERVATION");
    expect(readDoc(observation, CPMM_EVIDENCE_FILES.manifest).evidenceSchemaVersion).toBe(5);
    expect(
      verifyCpmmObservationEvidence(observation, {
        acquisitionDir: sealedSource(h, r, "ACQUISITION"),
      }),
    ).toMatchObject({
      integrity: { ok: true },
      retention: { status: "COMPLETE" },
      rederivation: {
        components: {
          ownerQueue: {
            status: "STRUCTURALLY_CONSISTENT",
            queueProofAvailable: true,
            ownerReplayed: false,
          },
        },
      },
    });
    const v = verifyDeps(h);
    const args = verifyArgs(h, r);
    const limited = await runCpmmActiveWindowCli(args, v.deps);
    expect(limited.exitCode).toBe(X.EVIDENCE_LIMITED);
    expect(reportOf(limited)).toMatchObject({
      verifier: { status: "ANALYSIS_UNAVAILABLE", codes: ["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"] },
      verifiedAfterCapture: "NOT_AVAILABLE",
    });
    expect(v.used).toEqual({ loadEnvironment: 0, fetch: 0, ws: 0 });
    const replay = await runCpmmActiveWindowCli(
      [...args, "--analysis-credentials"],
      verifyDeps(h).deps,
    );
    expect(replay.exitCode).toBe(X.OK);
    expect(reportOf(replay).verifiedAfterCapture).toMatchObject({
      paperFlowEligibleAsOfDecision: true,
      decisionStateChecks: "CONSISTENT",
    });
    expect(Object.values(reportOf(replay).flags)).toEqual(
      Object.values(CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS),
    );

    const altered = alteredResultArgs(h, r, "contradiction", {
      [CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState]: (doc) => {
        doc.state.ownerQueue.transitionPrefixAsOfDecision[4].queueDepth = 8;
      },
    });
    for (const flags of [[], ["--analysis-credentials"]]) {
      const contradicted = await runCpmmActiveWindowCli([...altered, ...flags], verifyDeps(h).deps);
      expect(contradicted.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
      expect(reportOf(contradicted).verifier.status).toBe("DECISION_STATE_INCONSISTENT");
    }
  });

  it.each([
    ["full", 13, 0, "PROCESSING_OVERFLOW", "QUEUE_FULL"],
    ["exact expiry", 12, 0, "PROCESSING_OVERFLOW", "QUEUE_WAIT_TIMEOUT"],
    ["delayed wake", 12, 250, "PROCESSING_OVERFLOW", "QUEUE_WAIT_TIMEOUT"],
    ["cancelled", 12, 0, "CANCELLED", null],
  ] as const)(
    "V2R02: %s refuses without a decision",
    async (variant, count, delay, cause, code) => {
      const arrivals = burst(count, 20_000, 9_000);
      const events: NonNullable<Scenario["events"]> = [{ at: 20_000, fn: deliver }];
      if (delay > 0)
        events.push({
          at: 39_750,
          fn: (h) => {
            h.state.now = h.ackAt! + 40_000 + delay;
          },
        });
      if (variant === "cancelled") events.push({ at: 21_000, fn: (h) => h.signals.emit("SIGINT") });
      const { h, r } = await live({ arrivals, manualArrivals: true, events }, {}, "v2");
      const owner = ownerOf(h, r);
      const q = owner.handoff.queue!;
      expect(owner.terminal).toMatchObject({ cause, code });
      expect(q.maxDepthObserved).toBe(8);
      expect(q.pendingAtSettlement).toBe(0);
      expect(reportOf(r).runtime.decisionCaptured).toBe(false);
      expect(r.exitCode).toBe(variant === "cancelled" ? X.CANCELLED : X.PARTIAL_OR_RUN_FAILED);
      expect(h.signals.count()).toBe(0);
      if (code === "QUEUE_WAIT_TIMEOUT") {
        const expiry = q.transitions.find((t) => t.reason === "QUEUE_TIMEOUT")!;
        expect(expiry.expiresAtMs! - expiry.queuedAtMs!).toBe(20_000);
        expect(expiry.atMs - expiry.expiresAtMs!).toBe(delay);
        expect(q.maxWaitMsObserved).toBe(20_000 + delay);
        expect(
          q.transitions
            .filter((t) => t.kind === "DEQUEUED_ACCOUNT_START")
            .every((t) => t.waitMs! < 20_000),
        ).toBe(true);
      } else {
        expect(q.dequeued).toBe(0);
        expect(q.unprocessed.queueAborted).toBe(8);
        expect(owner.handoff.unprocessed.dropped).toBe(0);
        expect(owner.handoff.unprocessed.retained).toHaveLength(code === "QUEUE_FULL" ? 9 : 8);
      }
    },
  );

  describe("V2R03: pending at actual D", () => {
    async function runPending(kind: "burst" | "clock") {
      const deferred =
        kind === "burst"
          ? burst(7, E_REL + 3_000).map((a, i) => ({
              ...a,
              n: a.n + 1,
              chainAt: 60_000,
              ...(i === 0 ? { txDelayMs: 8_000 } : {}),
            }))
          : [{ n: 2, at: E_REL + 25_000, late: true }];
      let clockAdmission: number | null = null;
      const { h, r } = await live(
        {
          arrivals: [{ n: 1, at: 30_000 }, ...deferred],
          ...(kind === "clock"
            ? {
                manualArrivals: true,
                events: [{ at: 30_000, fn: (x: Harness) => deliver(x, x.arrivals.slice(0, 1)) }],
                clock: (x: Harness) => () => {
                  if (clockAdmission === null && (new Error().stack ?? "").includes("capture")) {
                    clockAdmission = x.state.now;
                    deliver(x, deferred);
                  }
                  return x.state.now;
                },
              }
            : {}),
        },
        {},
        "v2",
      );
      return { h, r, clockAdmission };
    }

    let pendingBurst: Awaited<ReturnType<typeof runPending>>;
    beforeAll(async () => {
      pendingBurst = await runPending("burst");
    });
    const files = CPMM_ACTIVE_WINDOW_RESULT_FILES;
    it.each(["burst", "clock"] as const)("%s seals a consistent refusal", async (kind) => {
      const { h, r, clockAdmission } = kind === "burst" ? pendingBurst : await runPending("clock");
      const state = decisionOf(h, r);
      const d = state.decisionTimeMs as number;
      expect(state.readiness.kind).toBe("FRESHNESS_DEADLINE");
      expect(state.ownerQueue.outstandingAtDecision).toBeGreaterThan(0);
      expect(
        (state.ledgerRecords as Doc[]).filter((row) => row.disposition === "PENDING"),
      ).toHaveLength(kind === "clock" ? 1 : 4);
      if (kind === "clock") {
        expect(clockAdmission).toBe(d);
        expect(state.ownerQueue.outstandingAtDecision).toBe(1);
      } else {
        expect(d - h.calls.find((c) => c.method === "getBlockTime")!.at).toBe(15_000);
        expect(d - h.ackAt!).toBe(82_500);
        expect(state.ownerQueue).toMatchObject({ outstandingAtDecision: 4, queuedAtDecision: 1 });
      }
      expect(
        ownerOf(h, r).handoff.queue!.transitions.some(
          (t) => t.kind === "ACCOUNT_SETTLED" && t.atMs > d,
        ),
      ).toBe(true);
      const args = verifyArgs(h, r);
      expect(readDoc(path.join(h.root, args[1]!), files.manifest).outcome).toBe("DECIDED_REFUSED");
      expect(ownerOf(h, r).connectionRunClean).toBe(true);
      const refusals = ["OWNER_NOT_QUIESCENT", "COMPLETED_AFTER_DECISION"];
      expect(r.exitCode).toBe(X.OK);
      expect(reportOf(r)).toMatchObject({
        outcome: "DECIDED_REFUSED",
        firstFailure: { phase: "VERIFICATION", code: "COMPLETED_AFTER_DECISION" },
        runtime: { run: { status: "SUCCEEDED" } },
        resultBundle: { sealed: true, verification: "VERIFIED", verificationCodes: [] },
        verifiedAfterCapture: {
          paperOnlyFlowEligible: false,
          counts: null,
          refusals: expect.arrayContaining(refusals),
        },
      });
      const verified = await runCpmmActiveWindowCli(
        [...args, "--analysis-credentials"],
        verifyDeps(h).deps,
      );
      expect(verified.exitCode).toBe(X.OK);
      expect(reportOf(verified).verifier).toMatchObject({
        status: "VERIFIED",
        outcome: "DECIDED_REFUSED",
        codes: [],
      });
      expect(reportOf(verified).verifiedAfterCapture).toMatchObject({
        decisionStateChecks: "CONSISTENT",
        paperFlowEligibleAsOfDecision: false,
        counts: null,
        refusals: expect.arrayContaining(refusals),
      });
      const limited = await runCpmmActiveWindowCli(args, verifyDeps(h).deps);
      expect(limited.exitCode).toBe(X.EVIDENCE_LIMITED);
      expect(reportOf(limited)).toMatchObject({
        verifier: {
          status: "ANALYSIS_UNAVAILABLE",
          outcome: "DECIDED_REFUSED",
          codes: ["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"],
        },
        verifiedAfterCapture: "NOT_AVAILABLE",
      });
    });

    it.each([
      [
        "false READY",
        "QUEUE_READINESS",
        (s: Doc) => {
          s.readiness.kind = "READY";
        },
      ],
      [
        "altered prefix",
        "QUEUE_FRONTIER",
        (s: Doc) => {
          s.ownerQueue.transitionPrefixAsOfDecision[0].slot++;
        },
      ],
      [
        "altered counter",
        "QUEUE_FRONTIER",
        (s: Doc) => {
          s.ownerQueue.outstandingAtDecision--;
        },
      ],
      [
        "altered timestamp",
        "QUEUE_TRANSITION_TIME",
        (s: Doc) => {
          s.ownerQueue.transitionPrefixAsOfDecision[0].atMs = s.decisionTimeMs + 1;
        },
      ],
    ] as const)("rejects %s in either verify mode", async (label, code, edit) => {
      const { h, r } = pendingBurst;
      const altered = alteredResultArgs(h, r, label.replaceAll(" ", "-"), {
        [files.decisionState]: (doc) => edit(doc.state),
      });
      for (const flags of [[], ["--analysis-credentials"]]) {
        const v = await runCpmmActiveWindowCli([...altered, ...flags], verifyDeps(h).deps);
        expect(v.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
        expect(reportOf(v).verifier.status).toBe("DECISION_STATE_INCONSISTENT");
        expect(reportOf(v).verifier.codes).toContain(`DECISION_STATE_INCONSISTENT:${code}`);
      }
    });

    it("rejects internally aligned eligibility claims in either verify mode", async () => {
      const { h, r } = pendingBurst;
      const outcome = "DECIDED_PAPER_FLOW_ELIGIBLE";
      const counts = { buys: 1, sells: 0, flowRatio: 1, unit: "SWAP_EVENTS" };
      const claims = alteredResultArgs(h, r, "eligible", {
        [files.manifest]: (m) => Object.assign(m, { outcome, paperOnlyFlowEligible: true, counts }),
        [files.lifecycle]: (l) => {
          l.outcome = outcome;
        },
        [files.verified]: (v) => Object.assign(v, { paperFlowEligibleAsOfDecision: true, counts }),
      });
      for (const flags of [[], ["--analysis-credentials"]]) {
        const v = await runCpmmActiveWindowCli([...claims, ...flags], verifyDeps(h).deps);
        expect(v.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
        expect(reportOf(v).verifier.status).toBe("CLAIMS_INCONSISTENT");
        expect(reportOf(v).verifier.codes).toContain("OUTCOME_INCONSISTENT");
      }
    });
  });

  it("V2R04: transition retention exhausts with duplicate handoffs, without more RPC or proof of readiness", async () => {
    const first = { n: 1, at: 20_000 };
    const { h, r } = await live(
      {
        arrivals: [first],
        events: Array.from({ length: 65 }, (_, i) => ({
          at: 22_500 + i * 250,
          fn: (x) => deliver(x, [first]),
        })),
      },
      {},
      "v2",
    );
    const owner = ownerOf(h, r);
    expect(owner.handoff.queue).toMatchObject({
      transitionsObserved: 132,
      transitionsRetainedCount: 128,
      transitionsDropped: 4,
      transitionsComplete: false,
      frontierComplete: false,
    });
    expect(owner.uncertainties).toContain("QUEUE_TRANSITION_TRUNCATED");
    expect(h.calls.filter((c) => c.method === "getTransaction")).toHaveLength(1);
    expect(reportOf(r).outcome).not.toBe("DECIDED_PAPER_FLOW_ELIGIBLE");
    const limited = await runCpmmActiveWindowCli(verifyArgs(h, r), verifyDeps(h).deps);
    expect(r.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    expect(limited.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    expect(reportOf(limited).verifier.status).toBe("DECISION_STATE_INCONSISTENT");
    expect(reportOf(limited).verifier.codes).toContain(
      "DECISION_STATE_INCONSISTENT:QUEUE_TRANSITION_TRUNCATED",
    );
    expect(
      verifyCpmmObservationEvidence(sealedSource(h, r, "OBSERVATION")).retention.reasons,
    ).toContain("OWNER_QUEUE_TRANSITIONS_TRUNCATED");
  });

  it("V2R05: an oversized frame refuses, and a stalled close reaches the cleanup limit", async () => {
    const frameCap = 65_536;
    const { h, r } = await live(
      {
        events: [
          {
            at: 20_000,
            fn: (x) => {
              x.client.stallClose = true;
              x.client.message(Buffer.alloc(frameCap + 1, 32));
            },
          },
        ],
      },
      {},
      "v2",
    );
    const owner = ownerOf(h, r);
    expect(h.client.options.maxPayload).toBe(frameCap);
    expect(h.client.options.closeTimeout).toBe(5_000);
    expect(h.client.terminateCalls).toBe(1);
    expect(owner.terminal).toMatchObject({ cause: "TRANSPORT_ERROR", code: "ERROR_EVENT" });
    expect(owner.cleanup.endedAtMs! - owner.cleanup.startedAtMs!).toBe(5_000);
    expect(owner.cleanup).toMatchObject({ status: "FAILED_STILL_OPEN", terminateAttempted: true });
    expect(h.signals.count()).toBe(0);
    expect(h.pendingTimers()).toBe(0);
    expect(r.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
  });

  it("V2R06: admitted queue work keeps draining after normal intake stops", async () => {
    const arrivals = [
      { n: 1, at: 30_000 },
      ...burst(6, 299_000, 1_000).map((a) => ({ ...a, n: a.n + 1, late: true })),
    ];
    const { h, r } = await live(
      {
        arrivals,
        manualArrivals: true,
        events: [
          { at: 30_000, fn: (x) => deliver(x, arrivals.slice(0, 1)) },
          { at: 299_000, fn: (x) => deliver(x, arrivals.slice(1)) },
        ],
      },
      {},
      "v2",
    );
    const owner = ownerOf(h, r);
    expect(owner.terminal.cause).toBe("OBSERVATION_COMPLETED");
    expect(owner.intake.trigger).toBe("UNSUBSCRIBE_RESPONSE");
    expect(owner.drain).toEqual({ status: "COMPLETED", outstandingAtDeadline: 0 });
    expect(owner.handoff.queue).toMatchObject({ enqueued: 2, dequeued: 2, pendingAtSettlement: 0 });
    expect(
      owner.handoff
        .queue!.transitions.filter((t) => t.kind === "DEQUEUED_ACCOUNT_START")
        .every((t) => t.atMs > owner.intake.stoppedAtMs!),
    ).toBe(true);
    expect(owner.handoff.settled.recorded).toBe(7);
    expect(h.calls.filter((c) => c.method === "getTransaction")).toHaveLength(7);
    expect(owner.settledAtMs).toBeLessThanOrEqual(owner.deadlines!.runCeilingMs);
    expect(h.state.now - T0).toBeLessThanOrEqual(365_000);
    expect(owner.settledAtMs - T0).toBe(317_750);
    expect(h.signals.count()).toBe(0);
    expect(h.pendingTimers()).toBe(0);
    expect(r.exitCode).toBe(X.OK);
  });
});

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Step 7 CPMM active-window composition CLI (CL01–CL18)", () => {
  let active: { h: Harness; r: CpmmActiveWindowCliResult };
  beforeAll(async () => {
    active = await live(ACTIVE);
  });

  it("CL01: help and dry run load and write nothing, and print the plan with budget, overhead and shutdown kept apart", async () => {
    const h = harness({});
    const throwing: CpmmActiveWindowCliDeps = {
      loadEnvironment: () => {
        throw new Error("configuration touched");
      },
      fetchFn: (() => {
        throw new Error("fetch touched");
      }) as unknown as typeof fetch,
      loadWebSocketConstructor: () => {
        throw new Error("ws touched");
      },
      signals: new FakeSignals({ install: "SIGINT" }),
      projectRoot: h.root,
      log: (l) => h.lines.push(l),
    };
    const help = await runCpmmActiveWindowCli(["--help"], throwing);
    expect(help.exitCode).toBe(X.OK);
    expect(h.lines[0]).toBe(CPMM_ACTIVE_WINDOW_CLI_USAGE);
    const dry1 = await runCpmmActiveWindowCli(ARGS(), throwing);
    const dry2 = await runCpmmActiveWindowCli(ARGS(), throwing);
    expect(dry1.exitCode).toBe(X.OK);
    expect(dry1.planDigestSha256).toBe(dry2.planDigestSha256);
    const planLine = h.lines
      .filter((l) => l.startsWith('{"kind":"CPMM_ACTIVE_WINDOW_CLI_PLAN"'))
      .at(-1)!;
    expect(sha(planLine)).toBe(dry1.planDigestSha256);
    const plan = JSON.parse(planLine) as Doc;
    expect(plan.mode).toBe("DRY_RUN");
    expect(plan.profile.label).toBe("PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1");
    expect(plan.profile.limits).toEqual(
      JSON.parse(JSON.stringify(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1)),
    );
    expect(sha(JSON.stringify(plan.profile.limits))).toBe(
      "cfbf15f9d5df96de1229c07d219c1f03296055d60369316e7eea3e622638b98f",
    );
    expect(plan.evidenceVersions).toEqual({
      linkedObservationSchema: 4,
      decisionState: 1,
      windowSemantics: CPMM_WINDOW_SCOPED_FAILURES,
    });
    expect(plan.outputs).toEqual({
      acquisition: "data/research/cpmm-acquisitions/aw-1",
      bootstrap: "data/research/cpmm-history/aw-1-bootstrap",
      enumeration: "data/research/cpmm-history/aw-1-enumeration",
      observation: "data/research/cpmm-observations/aw-1",
      result: "data/research/cpmm-active-window-results/aw-1",
      existingOutput: "REFUSED",
    });
    expect(plan.sessionBudget.lifetimeMs).toBe(365_000);
    expect(plan.sessionBudget.lifetimeComposition.marginMs).toBe(5_000);
    expect(plan.sessionBudget.attempts).toMatchObject({
      ceiling: 30,
      acquisition: 2,
      bootstrap: 1,
      enumerationMax: 5,
      transactionsMax: 22,
    });
    expect(plan.localOverhead.hardWallClockBound).toBe(false);
    expect(plan.shutdownFallback.graceMs).toBe(5_000);
    expect(Object.keys(plan)).toEqual(
      expect.arrayContaining(["sessionBudget", "localOverhead", "shutdownFallback"]),
    );
    expect(plan.eligibility).toEqual({
      basis: "VERIFIED_AFTER_CAPTURE_AS_OF_D",
      answerAtDecisionTime: "NOT_AVAILABLE",
      exitCode: "NEVER_ENCODES_ELIGIBILITY",
    });
    for (const v of Object.values(plan.flags as Doc)) expect(v).toBe(false);
    expect(readdirSync(h.root)).toEqual([]);
    expect(h.lines.join("\n")).not.toMatch(/https:\/\/|wss:\/\//);
  });

  it("Stage C: V2 help and dry run are inert and identify the exact profile and evidence versions", async () => {
    const h = harness({});
    const forbidden = () => {
      throw new Error("unexpected dependency");
    };
    const deps = h.deps({
      loadEnvironment: forbidden,
      loadWebSocketConstructor: forbidden,
      fetchFn: forbidden,
    });
    for (const args of [["--help"], ARGS()]) {
      const result = await runCpmmActiveWindowCli([...args, "--profile", "v2"], deps);
      const line = h.lines.at(-1)!;
      expect(result.exitCode).toBe(X.OK);
      expect(result.planDigestSha256).toBe(sha(line));
      const plan = JSON.parse(line) as Doc;
      expect(plan).toMatchObject({
        evidenceVersions: {
          linkedObservationSchema: 5,
          decisionState: 2,
          windowSemantics: CPMM_WINDOW_SCOPED_FAILURES,
        },
        profile: {
          label: "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2",
          limits: {
            ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1,
            owner: {
              ...PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1.owner,
              maxRetainedUnprocessed: 16,
            },
            pendingQueue: {
              maxQueuedResolutions: 8,
              maxQueueWaitMs: 20_000,
              maxRetainedTransitions: 128,
            },
          },
        },
        flags: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
      });
    }
    expect(readdirSync(h.root)).toEqual([]);
    await expect(runCpmmActiveWindowCli([...ARGS(), "--profile", "v5"], deps)).rejects.toThrow(
      "--profile must be v1, v2, v3 or v4",
    );
    await expect(
      runCpmmActiveWindowCli(["--verify", "unused", "--profile", "v2"], deps),
    ).rejects.toThrow("--profile cannot be combined with --verify");
  });

  it("Stage C: injected V2 CLI bundles verify with the existing exit-code contract", async () => {
    const { h, r } = await live(ACTIVE, {}, "v2");
    expect(r.exitCode).toBe(X.OK);
    expect(h.lines.join("\n")).toContain("linked observation schema 5, decision state 2");
    const args = verifyArgs(h, r);
    expect((await runCpmmActiveWindowCli(args, verifyDeps(h).deps)).exitCode).toBe(
      X.EVIDENCE_LIMITED,
    );
    const verification = await runCpmmActiveWindowCli(
      [...args, "--analysis-credentials"],
      verifyDeps(h, { env: { SOLANA_RPC_URL: RPC_URL } }).deps,
    );
    expect(verification.exitCode).toBe(X.OK);
  });

  it("CL02: static: configuration only in the live and credentialed-verify loaders; fetch and ws only in live; no composition logic", () => {
    const src = readFileSync(CLI_PATH, "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
    const imports = [...code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    expect(imports).toEqual([
      "node:crypto",
      "node:fs",
      "node:path",
      "node:util",
      "../candidate-scanner/CpmmWindowPlacement.js",
      "../candidate-scanner/CpmmPoolWebSocketTransport.js",
      "../candidate-scanner/PaperRequestSession.js",
      "../paper/CanonicalPaths.js",
      "./cpmm-history-evidence.js",
      "./cpmm-pool-observation-evidence.js",
      "./cpmm-pool-observation-run.js",
      "./cpmm-pool-observation.js",
      "./cpmm-active-window-composition.js",
      "./cpmm-active-window-result-evidence.js",
      "./cpmm-security-evidence.js",
    ]);
    const body = (start: string, end: string) => code.slice(code.indexOf(start), code.indexOf(end));
    const only = (pattern: RegExp, fnStart: string, fnEnd: string) => {
      const all = [...code.matchAll(new RegExp(pattern, "g"))].length;
      const inside = [...body(fnStart, fnEnd).matchAll(new RegExp(pattern, "g"))].length;
      expect(all, String(pattern)).toBeGreaterThan(0);
      expect(inside, String(pattern)).toBe(all);
    };
    only(
      /process\.env/,
      "async function readConfiguration(",
      "async function loadAnalysisCredential(",
    );
    only(
      /paper-trading-daemon/,
      "async function loadConfiguredEnvironment(",
      "async function loadInstalledWebSocket(",
    );
    only(
      /import\("ws"\)/,
      "async function loadInstalledWebSocket(",
      "async function readConfiguration(",
    );
    only(
      /resolveSolanaEndpoints/,
      "async function runLive(",
      "export async function runCpmmActiveWindowCli(",
    );
    only(
      /globalThis\.fetch/,
      "async function runLive(",
      "export async function runCpmmActiveWindowCli(",
    );
    only(
      /runCpmmActiveWindowComposition\(/,
      "async function runLive(",
      "export async function runCpmmActiveWindowCli(",
    );
    const verify = body("async function runVerify(", "async function runLive(");
    for (const banned of [
      /fetch/,
      /WebSocket/,
      /resolveSolanaEndpoints/,
      /runCpmmActiveWindowComposition/,
      /readFileSync|readdirSync/,
    ]) {
      expect(verify, String(banned)).not.toMatch(banned);
    }
    for (const banned of [
      /sealCpmm|evaluateCpmm|loadCpmmWindow|readCpmmObservationTransactionEvents/,
      /computeCpmmActiveWindowVerification|checkCpmmActiveWindowRoleTable|checkCpmmActiveWindowDocuments/,
      /readFileSync|readdirSync|writeFileSync|mkdirSync/,
      /process\.exit\(/,
      /node:(net|http|https|tls|dns|child_process|os|worker_threads)/,
      /\brequire\(/,
      /\bsecrets:\s*\[[^\]]/,
    ]) {
      expect(code, String(banned)).not.toMatch(banned);
    }
  });

  it("CL03: malformed arguments are refused with fixed text that never echoes a value", async () => {
    const h = harness({});
    const deps: CpmmActiveWindowCliDeps = { projectRoot: h.root, log: (l) => h.lines.push(l) };
    const INVALID = "[CLI_INVALID_ARG] unknown, malformed or positional argument";
    const cases: [string[], string][] = [
      [[SECRET], INVALID],
      [[`--${SECRET}`], INVALID],
      [
        ["--profile", "extended", ...ARGS()],
        "[CLI_INVALID_ARG] --profile must be v1, v2, v3 or v4",
      ],
      [["--help", "--live"], "[CLI_INVALID_ARG] --help cannot be combined with other options"],
      [["--help", "--help"], "[CLI_INVALID_ARG] --help may be given only once"],
      [
        [`--pool=${TARGET.poolAddress}`, "--mint", CANDIDATE, "--run-id", "r"],
        "[CLI_INVALID_ARG] use '--flag value', not '--flag=value'",
      ],
      [
        ["--verify", "x", "--live"],
        "[CLI_INVALID_ARG] --verify cannot be combined with --live, --pool, --mint or --run-id",
      ],
      [
        ["--analysis-credentials"],
        "[CLI_INVALID_ARG] source directories and --analysis-credentials need --verify <result-dir>",
      ],
      [
        ["--acquisition-dir", "a"],
        "[CLI_INVALID_ARG] source directories and --analysis-credentials need --verify <result-dir>",
      ],
      [
        ["--pool", SECRET, "--mint", CANDIDATE, "--run-id", "r"],
        "[CLI_INVALID_ARG] --pool must be a base58 account address",
      ],
      [
        ["--pool", CANDIDATE, "--mint", CANDIDATE, "--run-id", "r"],
        "[CLI_INVALID_ARG] --pool and --mint must differ",
      ],
      [
        [...ARGS("x".repeat(53))],
        "[CLI_INVALID_ARG] --run-id must be letters, digits, '_' or '-' (up to 52, not starting with '_' or '-')",
      ],
      [["--verify", ""], "[CLI_INVALID_ARG] --verify needs a value"],
    ];
    for (const [args, message] of cases) {
      const err = await runCpmmActiveWindowCli(args, deps).then(
        () => null,
        (e: unknown) => e,
      );
      expect(printableCpmmActiveWindowError(err), args.join(" ")).toBe(message);
      expect(String(printableCpmmActiveWindowError(err))).not.toContain(SECRET);
    }
    expect(h.lines).toEqual([]);
  });

  it("CL04: an existing output is refused before configuration, in the dry run and live", async () => {
    const h = harness({});
    mkdirSync(path.join(h.root, "data", "research", "cpmm-history", "aw-1-enumeration"), {
      recursive: true,
    });
    for (const extra of [[], ["--live"]]) {
      const err = await runCpmmActiveWindowCli([...ARGS(), ...extra], h.deps()).then(
        () => null,
        (e: unknown) => e,
      );
      expect(printableCpmmActiveWindowError(err)).toBe(
        "[OUTPUT_EXISTS] enumeration data/research/cpmm-history/aw-1-enumeration already exists; refusing to overwrite",
      );
    }
    expect(h.used).toEqual({ loadEnvironment: 0, fetch: 0, ws: 0 });
  });

  it("CL05: verify of a valid eligible result: exit 0, verifier fields only, sections and the decision-time line", async () => {
    const { h, r } = active;
    expect(r.exitCode).toBe(X.OK);
    const v = verifyDeps(h);
    const out = await runCpmmActiveWindowCli(
      [...verifyArgs(h, r), "--analysis-credentials"],
      v.deps,
    );
    expect(out.exitCode).toBe(X.OK);
    const rep = reportOf(out);
    expect(rep.verifier).toMatchObject({
      status: "VERIFIED",
      codes: [],
      outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
    });
    expect(rep.runtime).toEqual({
      runtimeLifecycle: "NOT_EXPOSED_BY_VERIFIER",
      roleAbsenceReasons: "NOT_EXPOSED_BY_VERIFIER",
      runExecutionStatus: "NOT_EXPOSED_BY_VERIFIER",
    });
    expect(rep.verifiedAfterCapture.counts).toEqual({
      buys: 1,
      sells: 0,
      flowRatio: 1,
      unit: "SWAP_EVENTS",
    });
    expect(rep.verifiedAfterCapture.paperFlowEligibleAsOfDecision).toBe(true);
    expect(rep.answerAtDecisionTime).toBe("NOT_AVAILABLE");
    expect(v.lines).toContain(`[VERIFY] ${CPMM_ACTIVE_WINDOW_DECISION_TIME_LINE}`);
    expect(v.used).toEqual({ loadEnvironment: 1, fetch: 0, ws: 0 });
    // Q: a version 1 result has no security or qualification section, and no Q line.
    expect("security" in rep).toBe(false);
    expect("qualification" in rep).toBe(false);
    expect(v.lines.some((l) => l.startsWith("[VERIFY] Qualification"))).toBe(false);
  });

  it("CL06/CL14: a policy-refused result exits 0 like an eligible one; the report, not the code, tells them apart", async () => {
    const quiet = await live({ runId: "aw-1" });
    expect(quiet.r.exitCode).toBe(X.OK);
    const qr = reportOf(quiet.r);
    expect(qr.outcome).toBe("DECIDED_REFUSED");
    expect(qr.verifiedAfterCapture.paperOnlyFlowEligible).toBe(false);
    expect(qr.verifiedAfterCapture.counts).toBeNull();
    expect(qr.verifiedAfterCapture.refusals).toContain("QUIET_WINDOW_POLICY_PENDING");
    expect(reportOf(active.r).verifiedAfterCapture.paperOnlyFlowEligible).toBe(true);
    const v = verifyDeps(quiet.h);
    const out = await runCpmmActiveWindowCli(
      [...verifyArgs(quiet.h, quiet.r), "--analysis-credentials"],
      v.deps,
    );
    expect(out.exitCode).toBe(X.OK);
    expect(reportOf(out).verifiedAfterCapture.counts).toBeNull();
    expect(reportOf(out).verifiedAfterCapture.refusals).toContain("QUIET_WINDOW_POLICY_PENDING");
  });

  it("CL07/CL10: a pre-decision outcome exits 3 live and in verify; a seal failure exits 5", async () => {
    const partial = await live({ bootstrapPage: [] });
    expect(reportOf(partial.r).outcome).toBe("BOOTSTRAP_NOT_ANCHORED");
    expect(partial.r.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
    const v = verifyDeps(partial.h);
    const out = await runCpmmActiveWindowCli(
      [...verifyArgs(partial.h, partial.r), "--analysis-credentials"],
      v.deps,
    );
    expect(reportOf(out).verifier).toMatchObject({
      status: "VERIFIED",
      outcome: "BOOTSTRAP_NOT_ANCHORED",
    });
    expect(out.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
    // A pre-decision outcome whose run itself succeeded still exits 3.
    const unusable = await live({ arrivals: [{ n: 1, at: 30_000 }], noAnchor: true });
    expect(reportOf(unusable.r).outcome).toBe("ENUMERATION_NOT_USABLE");
    expect(reportOf(unusable.r).runtime.run.status).toBe("SUCCEEDED");
    expect(unusable.r.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
    // A regular file where the history root should be: the history seals fail, nothing else.
    const root = freshRoot();
    mkdirSync(path.join(root, "data", "research"), { recursive: true });
    writeFileSync(path.join(root, "data", "research", "cpmm-history"), "not a directory");
    const sealFailed = await live({ ...ACTIVE, root });
    expect(reportOf(sealFailed.r).outcome).toBe("EVIDENCE_NOT_SEALED");
    expect(sealFailed.r.exitCode).toBe(X.SEAL_FAILED);
  });

  it("CL08: default verify loads nothing and is limited (2); missing or swapped sources are visible without credentials (4)", async () => {
    const { h, r } = active;
    const v = verifyDeps(h);
    const args = verifyArgs(h, r);
    const limited = await runCpmmActiveWindowCli(args, v.deps);
    expect(limited.exitCode).toBe(X.EVIDENCE_LIMITED);
    expect(reportOf(limited).verifier.codes).toEqual(["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"]);
    expect(reportOf(limited).verifiedAfterCapture).toBe("NOT_AVAILABLE");
    const missing = args.map((a) =>
      a.startsWith("data/research/cpmm-acquisitions/") ? "data/research/no-such" : a,
    );
    const m = await runCpmmActiveWindowCli(missing, v.deps);
    expect(m.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    expect(reportOf(m).verifier.codes).toContain("SOURCE_MISSING:ACQUISITION");
    const without = args.filter(
      (a, i) => !(a === "--bootstrap-dir" || args[i - 1] === "--bootstrap-dir"),
    );
    const w = await runCpmmActiveWindowCli(without, v.deps);
    expect(w.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    expect(reportOf(w).verifier.codes).toContain("SOURCE_MISSING:BOOTSTRAP");
    expect(v.used).toEqual({ loadEnvironment: 0, fetch: 0, ws: 0 });
  });

  it("CL09: tampered result bundles exit 4 with the verifier's codes", async () => {
    const { h, r } = active;
    const dir = path.join(h.root, "data", "research", "cpmm-active-window-results", "aw-1");
    const copy = `${dir}-tampered`;
    cpSync(dir, copy, { recursive: true });
    const m = JSON.parse(
      readFileSync(path.join(copy, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest), "utf8"),
    ) as Doc;
    m.counts = { buys: 999, sells: 888, flowRatio: 123, unit: "SWAP_EVENTS" };
    writeFileSync(
      path.join(copy, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest),
      `${JSON.stringify(m, null, 2)}\n`,
    );
    const args = verifyArgs(h, r);
    args[1] = path.relative(h.root, copy);
    const v = verifyDeps(h);
    const out = await runCpmmActiveWindowCli([...args, "--analysis-credentials"], v.deps);
    expect(out.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    expect(reportOf(out).verifier.status).toBe("CLAIMS_INCONSISTENT");
    expect(reportOf(out).verifier.codes).toContain("CLAIM_MISMATCH:COUNTS");
    expect(reportOf(out).verifiedAfterCapture.paperFlowEligibleAsOfDecision).toBe("NOT_VERIFIED");
    expect(reportOf(out).verifiedAfterCapture.counts).toBeNull();
    expect(v.lines.join("\n")).not.toContain("Paper-only flow eligible: yes");
    expect(v.lines).toContain("[VERIFY] Paper-only flow eligible: NOT_VERIFIED; counts: none");
    rmSync(copy, { recursive: true, force: true });
  });

  it("CL09b: malformed result manifest outcomes never echo untrusted strings, objects or arrays", async () => {
    for (const badOutcome of [RPC_URL, { url: RPC_URL }, [RPC_URL, STREAM_URL]] as const) {
      const root = freshRoot();
      const relDir = "data/research/cpmm-active-window-results/malformed-outcome";
      const absDir = path.join(root, ...relDir.split("/"));
      mkdirSync(absDir, { recursive: true });
      writeFileSync(
        path.join(absDir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest),
        `${JSON.stringify(
          {
            kind: "CPMM_ACTIVE_WINDOW_RESULT",
            version: 1,
            files: [],
            outcome: badOutcome,
          },
          null,
          2,
        )}\n`,
      );
      const v = verifyDeps(harness({ root }), { projectRoot: root });
      const out = await runCpmmActiveWindowCli(["--verify", relDir], v.deps);
      expect(out.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
      const rep = reportOf(out);
      expect(rep.verifier.status).toBe("INTEGRITY_FAILED");
      expect(rep.verifier.outcome).toBe("UNKNOWN");
      expect(rep.verifiedAfterCapture).toBe("NOT_AVAILABLE");
      expect(v.lines).toContain("[VERIFY] Verifier status: INTEGRITY_FAILED; outcome: UNKNOWN");
      const joined = v.lines.join("\n");
      expect(joined).not.toContain(SECRET);
      expect(joined).not.toContain(HOST);
      expect(joined).not.toContain("[object Object]");
      expect(v.used).toEqual({ loadEnvironment: 0, fetch: 0, ws: 0 });
      rmSync(root, { recursive: true, force: true });
    }
    // Throwing toString / object / array / unknown string inputs to report builders are never stringified or retained.
    const trap = {
      url: RPC_URL,
      toString() {
        throw new Error(`stringified ${SECRET}`);
      },
    };
    for (const adversarial of [RPC_URL, trap, [RPC_URL], 42, null] as unknown[]) {
      const vr = cpmmActiveWindowVerifyReport({
        status: "INTEGRITY_FAILED",
        codes: ["MANIFEST_FILES_INVALID"],
        manifestSha256: "a".repeat(64),
        outcome: adversarial,
        recomputed: null,
      });
      expect(vr.verifier.outcome).toBe("UNKNOWN");
      const jsonVr = JSON.stringify(vr);
      expect(jsonVr).not.toContain(SECRET);
      expect(jsonVr).not.toContain(HOST);
    }
    const lr = cpmmActiveWindowLiveReport(
      {
        ...active.r.report,
        outcome: trap as unknown as "DECIDED_REFUSED",
        firstFailure: null,
        run: null,
        sources: [],
        linkedHistoryRoles: [],
        decision: { captured: false, decisionTimeMs: null, state: null },
        verifiedAfterCapture: {
          roles: [],
          linkage: {
            observationManifestSha256: null,
            observationSchemaVersion: null,
            linkedHistoryRoles: [],
            links: [],
            ok: false,
            codes: [],
          },
          decisionTimeMs: null,
          notEvaluated: null,
          reconciliation: null,
          paperFlow: null,
          decisionStateChecks: null,
          refusals: [],
          paperFlowEligibleAsOfDecision: true,
          counts: { buys: 1, sells: 0, flowRatio: 1, unit: "SWAP_EVENTS" },
        },
        refusals: [],
        resultBundle: {
          seal: { ok: false, code: "WRITE_FAILED", outDir: null, manifestSha256: null },
          verification: null,
        },
        paperOnlyFlowEligible: true,
        counts: { buys: 1, sells: 0, flowRatio: 1, unit: "SWAP_EVENTS" },
        nonCertifications: CPMM_ACTIVE_WINDOW_NON_CERTIFICATIONS,
      } as unknown as Parameters<typeof cpmmActiveWindowLiveReport>[0],
      false,
      [],
    );
    expect(lr.outcome).toBe("UNKNOWN");
    expect(lr.verifiedAfterCapture).not.toBe("NOT_AVAILABLE");
    if (lr.verifiedAfterCapture !== "NOT_AVAILABLE") {
      expect(lr.verifiedAfterCapture.paperOnlyFlowEligible).toBe("NOT_VERIFIED");
      expect(lr.verifiedAfterCapture.counts).toBeNull();
    }
    expect(JSON.stringify(lr)).not.toContain(SECRET);
    // Tampered verified-after-capture recomputation mismatch also hides positive eligibility despite recomputed true.
    const { h, r } = active;
    const dir = path.join(h.root, "data", "research", "cpmm-active-window-results", "aw-1");
    const copy = `${dir}-recompute-tampered`;
    cpSync(dir, copy, { recursive: true });
    const vPath = path.join(copy, CPMM_ACTIVE_WINDOW_RESULT_FILES.verified);
    const vDoc = JSON.parse(readFileSync(vPath, "utf8")) as Doc;
    vDoc.linkage.observationSchemaVersion = 99;
    const vText = `${JSON.stringify(vDoc, null, 2)}\n`;
    writeFileSync(vPath, vText);
    const mCopyPath = path.join(copy, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest);
    const mCopy = JSON.parse(readFileSync(mCopyPath, "utf8")) as Doc;
    const fEntry = (mCopy.files as Doc[]).find(
      (e) => e.path === CPMM_ACTIVE_WINDOW_RESULT_FILES.verified,
    )!;
    fEntry.sha256 = sha(vText);
    fEntry.bytes = Buffer.byteLength(vText);
    writeFileSync(mCopyPath, `${JSON.stringify(mCopy, null, 2)}\n`);
    const vArgs = verifyArgs(h, r);
    vArgs[1] = path.relative(h.root, copy);
    const vDepsTampered = verifyDeps(h);
    const mismatched = await runCpmmActiveWindowCli(
      [...vArgs, "--analysis-credentials"],
      vDepsTampered.deps,
    );
    expect(mismatched.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    expect(reportOf(mismatched).verifier.status).toBe("RECOMPUTATION_MISMATCH");
    expect(reportOf(mismatched).verifiedAfterCapture.paperFlowEligibleAsOfDecision).toBe(
      "NOT_VERIFIED",
    );
    expect(reportOf(mismatched).verifiedAfterCapture.counts).toBeNull();
    expect(vDepsTampered.lines.join("\n")).not.toContain("Paper-only flow eligible: yes");
    rmSync(copy, { recursive: true, force: true });
    // Control: a known outcome in an otherwise malformed manifest stays in the closed vocabulary.
    const controlRoot = freshRoot();
    const relDir = "data/research/cpmm-active-window-results/valid-outcome-control";
    const absDir = path.join(controlRoot, ...relDir.split("/"));
    mkdirSync(absDir, { recursive: true });
    writeFileSync(
      path.join(absDir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest),
      `${JSON.stringify(
        {
          kind: "CPMM_ACTIVE_WINDOW_RESULT",
          version: 1,
          files: [],
          outcome: "DECIDED_REFUSED",
        },
        null,
        2,
      )}\n`,
    );
    const vc = verifyDeps(harness({ root: controlRoot }), { projectRoot: controlRoot });
    const out = await runCpmmActiveWindowCli(["--verify", relDir], vc.deps);
    expect(out.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    expect(reportOf(out).verifier.outcome).toBe("DECIDED_REFUSED");
    expect(vc.lines).toContain(
      "[VERIFY] Verifier status: INTEGRITY_FAILED; outcome: DECIDED_REFUSED",
    );
    expect(reportOf(out).verifiedAfterCapture).toBe("NOT_AVAILABLE");
  });

  it("CL10/CL15: live: eligible 0; a socket failure after D is an operational failure (3) beside the clean policy refusal (0)", async () => {
    expect(active.r.exitCode).toBe(X.OK);
    expect(reportOf(active.r).runtime.run.status).toBe("SUCCEEDED");
    const dropped = await live({
      arrivals: [{ n: 1, at: 30_000 }],
      events: [{ at: E_REL + 20_000, fn: (x) => x.client.drop() }],
    });
    const rep = reportOf(dropped.r);
    expect(rep.runtime.decisionCaptured).toBe(true);
    expect(rep.outcome).toBe("DECIDED_REFUSED");
    expect(rep.verifiedAfterCapture.refusals).toContain("RUN_NOT_SUCCEEDED");
    expect(rep.runtime.run.status).toBe("FAILED");
    expect(rep.resultBundle.verification).toBe("VERIFIED");
    expect(dropped.r.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
    expect(rep.runtime.attemptsByPurpose).toBe("NOT_EXPOSED_BY_COMPOSITION_RESULT");
  });

  it("CL11: cancellation before and after D exits 6; listeners are removed; a removal failure replaces only 0 or 2", async () => {
    const before = new FakeSignals();
    const b = await live({
      ...ACTIVE,
      signals: before,
      events: [{ at: 40_000, fn: () => before.emit("SIGINT") }],
    });
    expect(reportOf(b.r).outcome).toBe("CANCELLED_BEFORE_DECISION");
    expect(b.r.exitCode).toBe(X.CANCELLED);
    expect(before.count()).toBe(0);
    const after = new FakeSignals();
    const a = await live({
      ...ACTIVE,
      signals: after,
      events: [{ at: E_REL + 15_000, fn: () => after.emit("SIGTERM") }],
    });
    expect(reportOf(a.r).runtime.decisionCaptured).toBe(true);
    expect(a.r.exitCode).toBe(X.CANCELLED);
    expect(a.h.lines).toContain(
      "[LIVE] SIGTERM received: cancelling; the composition still seals what it has",
    );
    // A removal failure turns a clean 0 into 7, and leaves an operational failure's 3 in place.
    const failing = new FakeSignals({ remove: "SIGTERM" });
    const clean = await live({ ...ACTIVE, signals: failing });
    expect(clean.r.exitCode).toBe(X.CLEANUP_FAILED);
    expect(reportOf(clean.r).entryPoint.signalCleanupFailures).toEqual([
      "SIGNAL_REMOVE_FAILED:SIGTERM",
    ]);
    const failing2 = new FakeSignals({ remove: "SIGINT" });
    const failed = await live({
      arrivals: [{ n: 1, at: 30_000 }],
      signals: failing2,
      events: [{ at: E_REL + 20_000, fn: (x) => x.client.drop() }],
    });
    expect(failed.r.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
    expect(reportOf(failed.r).entryPoint.signalCleanupFailures).toEqual([
      "SIGNAL_REMOVE_FAILED:SIGINT",
    ]);
    expect(failed.h.lines).toContain(
      "[LIVE] Entry-point cleanup failures: SIGNAL_REMOVE_FAILED:SIGINT",
    );
    for (const [code, expected] of [
      [0, 7],
      [2, 7],
      [3, 3],
      [4, 4],
      [5, 5],
      [6, 6],
    ] as const) {
      expect(cpmmActiveWindowCliExitCode(code, ["SIGNAL_REMOVE_FAILED:SIGINT"])).toBe(expected);
      expect(cpmmActiveWindowCliExitCode(code, [])).toBe(code);
    }
    // A failed install refuses before the composition and still removes what attached.
    const install = new FakeSignals({ install: "SIGTERM" });
    const h = harness({ signals: install });
    const err = await runCpmmActiveWindowCli([...ARGS(), "--live"], h.deps()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(printableCpmmActiveWindowError(err)).toBe(
      CPMM_OBSERVATION_DEPENDENCY_ERRORS.signalInstall,
    );
    expect(install.count()).toBe(0);
    expect(h.used.fetch).toBe(0);
    expect(readdirSync(h.root)).toEqual([]);
  });

  it("CL12: every component version matches its source's last-change commit; the observation profile constants are unchanged", () => {
    const repoRoot = path.resolve(BACKEND_DIR, "..");
    for (const [versions, sources] of [
      [CPMM_OBSERVATION_COMPONENT_VERSIONS, CPMM_OBSERVATION_COMPONENT_SOURCES],
      [CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_VERSIONS, CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_SOURCES],
      [
        CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_VERSIONS,
        CPMM_ACTIVE_WINDOW_COMPOSITION_COMPONENT_SOURCES,
      ],
      [
        CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS,
        CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_SOURCES,
      ],
    ] as const) {
      expect(Object.keys(sources).sort()).toEqual(Object.keys(versions).sort());
      for (const [key, srcPath] of Object.entries(sources)) {
        const v = versions[key];
        expect(v, `${key}:${srcPath}`).toMatch(/^[0-9a-f]{7,40}$/);
        expect(existsSync(path.join(repoRoot, ...srcPath.split("/"))), srcPath).toBe(true);
        const expectedCommit = execFileSync("git", ["log", "-1", "--format=%H", "--", srcPath], {
          cwd: repoRoot,
          encoding: "utf8",
        }).trim();
        const resolved = execFileSync("git", ["rev-parse", "--verify", `${v}^{commit}`], {
          cwd: repoRoot,
          encoding: "utf8",
        }).trim();
        expect(expectedCommit, srcPath).toMatch(/^[0-9a-f]{40}$/);
        expect(resolved, `${key}:${srcPath}`).toBe(expectedCommit);
      }
    }
    // Stage 4b's componentVersions keys, in its order (Stage 4c §12).
    expect(Object.keys(CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS)).toEqual([
      "lpEvidence",
      "securityContext",
      "acceptedSecurityContext",
      "mintParser",
      "poolStateAdapter",
      "requestSession",
      "sanitizer",
      "securityEvidence",
    ]);
    expect(Object.keys(CPMM_ACTIVE_WINDOW_HISTORY_COMPONENT_VERSIONS)).toEqual([
      "historyCollector",
      "requestSession",
      "acquisitionEvidence",
      "sanitizer",
      "historyEvidence",
    ]);
    expect(CPMM_OBSERVATION_COMPONENT_VERSIONS).toEqual({
      owner: "d11a57a",
      wrapper: "87b50b3",
      collector: "d11a57a",
      ledger: "7ab75c3",
      adapter: "0d3e6de",
      decoder: "0d3e6de",
      session: "d327301",
      recorder: "5de691f",
      sanitizer: "378c893",
    });
    expect(CPMM_OBSERVATION_PROFILE_LIMITS.owner.observationMs).toBe(60_000);
    expect(CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS.session.lifetimeMs).toBe(350_000);
  });

  it("CL16: credentialed verify reads only SOLANA_RPC_URL, never fetch or ws, and refuses an unusable URL with fixed text", async () => {
    const { h, r } = active;
    const only = verifyDeps(h, { env: { SOLANA_RPC_URL: RPC_URL } });
    const out = await runCpmmActiveWindowCli(
      [...verifyArgs(h, r), "--analysis-credentials"],
      only.deps,
    );
    expect(out.exitCode).toBe(X.OK);
    expect(only.used).toEqual({ loadEnvironment: 1, fetch: 0, ws: 0 });
    for (const [env, message] of [
      [{}, CPMM_ACTIVE_WINDOW_ANALYSIS_ERRORS.missing],
      [
        { SOLANA_RPC_URL: `http://${HOST}/?k=${SECRET}` },
        CPMM_ACTIVE_WINDOW_ANALYSIS_ERRORS.invalid,
      ],
      [{ SOLANA_RPC_URL: `${RPC_URL}#${SECRET}` }, CPMM_ACTIVE_WINDOW_ANALYSIS_ERRORS.invalid],
      [{ SOLANA_RPC_URL: "not a url" }, CPMM_ACTIVE_WINDOW_ANALYSIS_ERRORS.invalid],
    ] as const) {
      const v = verifyDeps(h, { env });
      const err = await runCpmmActiveWindowCli(
        [...verifyArgs(h, r), "--analysis-credentials"],
        v.deps,
      ).then(
        () => null,
        (e: unknown) => e,
      );
      expect(printableCpmmActiveWindowError(err)).toBe(message);
      expect(v.used.fetch + v.used.ws).toBe(0);
      expect(v.lines).toEqual([]);
    }
  });

  it("CL17: dependency failures and unexpected errors print only fixed text", async () => {
    const h = harness({});
    const configuration = await runCpmmActiveWindowCli(
      [...ARGS(), "--live"],
      h.deps({
        loadEnvironment: () => {
          throw new Error(`loader failed ${SECRET}`);
        },
      }),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(printableCpmmActiveWindowError(configuration)).toBe(
      CPMM_OBSERVATION_DEPENDENCY_ERRORS.configurationLoad,
    );
    const ws = await runCpmmActiveWindowCli(
      [...ARGS(), "--live"],
      h.deps({
        loadWebSocketConstructor: () => Promise.reject(new Error(`ws ${SECRET}`)),
      }),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(printableCpmmActiveWindowError(ws)).toBe(
      CPMM_OBSERVATION_DEPENDENCY_ERRORS.webSocketClientLoad,
    );
    const derived = await runCpmmActiveWindowCli(
      [...ARGS(), "--live"],
      h.deps({ env: { SOLANA_RPC_URL: RPC_URL } }),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(printableCpmmActiveWindowError(derived)).toMatch(/^\[(MISSING|INVALID)_CONFIGURATION\]/);
    expect(printableCpmmActiveWindowError(new Error(`[CLI_INVALID_ARG] ${SECRET}`))).toBe(
      "[UNEXPECTED_ERROR]",
    );
    expect(printableCpmmActiveWindowError({ message: SECRET })).toBe("[UNEXPECTED_ERROR]");
    expect(h.used.fetch).toBe(0);
    expect(readdirSync(h.root)).toEqual([]);
  });

  it("CL13: no credential, URL or host appears in any line, report or written file", () => {
    const text = allLines.join("\n");
    expect(allLines.length).toBeGreaterThan(50);
    for (const banned of [SECRET, HOST, "https://", "wss://"])
      expect(text.includes(banned), banned).toBe(false);
    const scan = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) scan(p);
        else expect(readFileSync(p, "utf8").includes(SECRET), p).toBe(false);
      }
    };
    scan(TMP);
  });

  it("CL18: the actual entry point: help exits 0, a bad argument exits 1 with fixed text, a dry run writes nothing", async () => {
    const tsxCli = path.join(BACKEND_DIR, "node_modules", "tsx", "dist", "cli.mjs");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/SOLANA|KEY|SECRET|TOKEN|URL/i.test(k)),
    );
    const run = (args: string[]) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(process.execPath, [tsxCli, CLI_PATH, ...args], {
          cwd: BACKEND_DIR,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
        child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      });
    const [help, bad] = await Promise.all([run(["--help"]), run(["--pool", SECRET, "--bogus"])]);
    expect(help.code).toBe(X.OK);
    expect(help.stdout.startsWith(CPMM_ACTIVE_WINDOW_CLI_USAGE)).toBe(true);
    expect(help.stderr).toBe("");
    expect(bad.code).toBe(X.INVALID);
    expect(bad.stdout).toBe("");
    expect(bad.stderr.trim()).toBe(
      "[CPMM_ACTIVE_WINDOW_ERROR] [CLI_INVALID_ARG] unknown, malformed or positional argument",
    );
    expect(bad.stderr).not.toContain(SECRET);
  }, 45_000);
});

describe("Step 7 CPMM active-window CLI offline rehearsal (RH01–RH05)", () => {
  it("RH01: acquisition failure (3), observation seal failure (5) and RUN_NOT_SUCCEEDED verify (2/0)", async () => {
    // 1. Acquisition HTTP 500 -> 0 retries, 1 attempt, 0 WS connections, ACQUISITION_NOT_REPRODUCED (3).
    const hAcq = harness({});
    const baseAcqFetch = hAcq.deps().fetchFn!;
    let acqAttempts = 0;
    const acqRes = await drive(
      hAcq,
      {},
      runCpmmActiveWindowCli(
        [...ARGS("rh-acq"), "--live"],
        hAcq.deps({
          fetchFn: (async (url, init) => {
            acqAttempts++;
            const req = JSON.parse(String(init?.body)) as RpcRequest;
            if (req.method === "getMultipleAccounts") {
              return new Response("upstream error", { status: 500 });
            }
            return baseAcqFetch(url, init);
          }) as typeof fetch,
        }),
      ),
    );
    expect(acqAttempts).toBe(1);
    expect(hAcq.instances).toHaveLength(0);
    expect(acqRes.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
    expect(reportOf(acqRes).outcome).toBe("ACQUISITION_NOT_REPRODUCED");
    expect(reportOf(acqRes).runtime.run.webSocketConnections).toBe(0);
    expect(reportOf(acqRes).verifiedAfterCapture.paperOnlyFlowEligible).toBe(false);
    expect(reportOf(acqRes).verifiedAfterCapture.counts).toBeNull();

    // 2. Observation root blocked by regular file -> EVIDENCE_NOT_SEALED (5), no positive eligibility.
    const obsRoot = freshRoot();
    mkdirSync(path.join(obsRoot, "data", "research"), { recursive: true });
    writeFileSync(path.join(obsRoot, "data", "research", "cpmm-observations"), "not a directory");
    const obsSeal = await live({
      arrivals: [{ n: 1, at: 30_000 }],
      root: obsRoot,
      runId: "rh-obs-seal",
    });
    expect(obsSeal.r.exitCode).toBe(X.SEAL_FAILED);
    expect(reportOf(obsSeal.r).outcome).toBe("EVIDENCE_NOT_SEALED");
    expect(reportOf(obsSeal.r).verifiedAfterCapture.paperOnlyFlowEligible).toBe("NOT_VERIFIED");

    // 3. Sealed DECIDED_REFUSED with RUN_NOT_SUCCEEDED: verify exits 2 default, 0 credentialed (evidence only).
    const dropped = await live({
      runId: "rh-dropped",
      arrivals: [{ n: 1, at: 30_000 }],
      events: [{ at: E_REL + 20_000, fn: (x) => x.client.drop() }],
    });
    expect(dropped.r.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
    const vArgs = [
      "--verify",
      "data/research/cpmm-active-window-results/rh-dropped",
      ...(reportOf(dropped.r).sources as Doc[])
        .filter((s) => s.status === "PRESENT")
        .flatMap((s) => [`--${String(s.role).toLowerCase()}-dir`, String(s.relativeDir)]),
    ];
    const defV = verifyDeps(dropped.h);
    const defOut = await runCpmmActiveWindowCli(vArgs, defV.deps);
    expect(defOut.exitCode).toBe(X.EVIDENCE_LIMITED);
    const credV = verifyDeps(dropped.h);
    const credOut = await runCpmmActiveWindowCli([...vArgs, "--analysis-credentials"], credV.deps);
    expect(credOut.exitCode).toBe(X.OK);
    expect(reportOf(credOut).verifier).toMatchObject({
      status: "VERIFIED",
      outcome: "DECIDED_REFUSED",
    });
    expect(reportOf(dropped.r).verifiedAfterCapture.refusals).toContain("RUN_NOT_SUCCEEDED");
    expect(reportOf(credOut).runtime.runExecutionStatus).toBe("NOT_EXPOSED_BY_VERIFIER");
    expect(reportOf(credOut).verifiedAfterCapture.refusals.length).toBeGreaterThan(0);
    expect(reportOf(credOut).verifiedAfterCapture.refusals).not.toContain("RUN_NOT_SUCCEEDED");
    expect(reportOf(credOut).verifiedAfterCapture.paperFlowEligibleAsOfDecision).toBe(false);
    expect(reportOf(credOut).verifiedAfterCapture.counts).toBeNull();
  });

  it.each([undefined, "v2"] as const)(
    "RH02 (%s): joint request budget (30), pacing (>=2,500 ms) and 22-signature cap (23rd refused)",
    async (profile) => {
      // (a) 23 staggered in-window arrivals (every 2,600 ms): 22 retrievals succeed, 23rd hits TRACKING_CAPACITY_REACHED;
      // V2 adds history-only rows to require all three enumeration pages and spend exactly 30 attempts.
      const enumPages = profile === "v2" ? 3 : 2;
      const attempts = 27 + enumPages;
      const arrivals23: Arrival[] = Array.from({ length: 23 }, (_, i) => ({
        n: i + 1,
        at: 4_000 + i * 2_600,
      }));
      const hSat = harness({ runId: "rh-budget-23", arrivals: arrivals23 });
      const baseSatFetch = hSat.deps().fetchFn!;
      const fullSorted = () =>
        [
          ...arrivals23.map((a) => ({
            signature: signatureOf(a.n),
            slot: hSat.slotOf(a),
            blockTime: Math.floor((hSat.ackAt! + a.at) / 1000) - 1,
          })),
          ...(profile === "v2"
            ? Array.from({ length: 17 }, (_, i) => ({
                signature: syntheticSignature(100 + i),
                slot: SLOT - i - 1,
                blockTime: Math.floor(hSat.ackAt! / 1000) - 1,
              }))
            : []),
          A,
          OLDER,
        ].sort((x, y) => y.slot - x.slot);
      const satRes = await drive(
        hSat,
        { runId: "rh-budget-23", arrivals: arrivals23 },
        runCpmmActiveWindowCli(
          [...ARGS("rh-budget-23"), ...(profile === "v2" ? ["--profile", profile] : []), "--live"],
          hSat.deps({
            fetchFn: (async (url, init) => {
              const req = JSON.parse(String(init?.body)) as RpcRequest;
              if (
                req.method === "getSignaturesForAddress" &&
                "minContextSlot" in (req.params[1] as Record<string, unknown>)
              ) {
                const cfg = req.params[1] as Record<string, unknown>;
                const all = fullSorted();
                const start =
                  typeof cfg.before === "string"
                    ? all.findIndex((x) => x.signature === cfg.before) + 1
                    : 0;
                hSat.used.fetch++;
                hSat.calls.push({ ...req, at: hSat.state.now });
                return new Response(pageResponse(req.id, all.slice(start, start + 20)), {
                  status: 200,
                });
              }
              return baseSatFetch(url, init);
            }) as typeof fetch,
          }),
        ),
      );
      expect(satRes.exitCode).toBe(X.OK);
      const satRep = reportOf(satRes);
      expect(satRep.outcome).toBe("DECIDED_REFUSED");
      expect(satRep.verifiedAfterCapture.paperOnlyFlowEligible).toBe(false);
      expect(satRep.verifiedAfterCapture.counts).toBeNull();
      expect(satRep.runtime.run.status).toBe("SUCCEEDED");
      expect(satRep.runtime.run.httpAttempts).toBe(attempts);
      expect(satRep.runtime.run.httpAttempts).toBeLessThanOrEqual(30);
      expect(satRep.runtime.run.webSocketConnections).toBe(1);
      const acqCalls = hSat.calls.filter((c) => c.method === "getMultipleAccounts");
      const sigCalls = hSat.calls.filter((c) => c.method === "getSignaturesForAddress");
      const bootCalls = sigCalls.filter(
        (c) => !("minContextSlot" in (c.params[1] as Record<string, unknown>)),
      );
      const enumPageCalls = sigCalls.filter(
        (c) => "minContextSlot" in (c.params[1] as Record<string, unknown>),
      );
      const txCalls = hSat.calls.filter((c) => c.method === "getTransaction");
      expect(txCalls.map((c) => c.params[0])).toEqual(
        arrivals23.slice(0, 22).map((a) => signatureOf(a.n)),
      );
      const slotCalls = hSat.calls.filter((c) => c.method === "getSlot");
      const blockTimeCalls = hSat.calls.filter((c) => c.method === "getBlockTime");
      expect(acqCalls).toHaveLength(2);
      expect(bootCalls).toHaveLength(1);
      expect(txCalls).toHaveLength(22);
      expect(slotCalls).toHaveLength(1);
      expect(blockTimeCalls).toHaveLength(1);
      expect(enumPageCalls).toHaveLength(enumPages);
      expect(hSat.calls).toHaveLength(attempts);
      const rpcCalls = hSat.calls;
      for (let i = 1; i < rpcCalls.length; i++) {
        expect(rpcCalls[i]!.at - rpcCalls[i - 1]!.at).toBeGreaterThanOrEqual(2_500);
      }
      expect(Math.min(...rpcCalls.slice(1).map((c, i) => c.at - rpcCalls[i]!.at))).toBe(2_500);
      if (profile === "v2") return; // V2's overflow boundary is tested with a full FIFO in V2R02.

      // (b) 5 simultaneous arrivals while getTransaction is stalled -> owner stops at maxOutstandingResolutions = 4.
      const arrivals5: Arrival[] = Array.from({ length: 5 }, (_, i) => ({
        n: i + 1,
        at: 30_000,
      }));
      const hOut = harness({ runId: "rh-outstanding", arrivals: arrivals5 });
      const baseOutFetch = hOut.deps().fetchFn!;
      const outRes = await drive(
        hOut,
        { runId: "rh-outstanding", arrivals: arrivals5 },
        runCpmmActiveWindowCli(
          [...ARGS("rh-outstanding"), "--live"],
          hOut.deps({
            fetchFn: (async (url, init) => {
              const req = JSON.parse(String(init?.body)) as RpcRequest;
              if (req.method === "getTransaction") {
                await new Promise<void>((resolve) => {
                  hOut.timers.setTimeout(resolve, 6_000);
                });
              }
              return baseOutFetch(url, init);
            }) as typeof fetch,
          }),
        ),
      );
      expect(outRes.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
      expect(reportOf(outRes).runtime.run.status).toBe("FAILED");
      expect(reportOf(outRes).runtime.run.ownerTerminalCause).toBe("PROCESSING_OVERFLOW");
      expect(reportOf(outRes).runtime.run.webSocketConnections).toBe(1);
    },
  );

  it("RH03: timing boundaries — 65,000 ms warm-up, 15,000 ms freshness deadline D, 300,000 ms observation inside 365,000 ms lifetime", async () => {
    const arrivalsStall: Arrival[] = [
      { n: 1, at: 30_000 },
      { n: 2, at: E_REL + 3_000 },
      { n: 3, at: E_REL + 3_100 },
    ];
    const hTime = harness({ runId: "rh-freshness", arrivals: arrivalsStall });
    const baseTimeFetch = hTime.deps().fetchFn!;
    const res = await drive(
      hTime,
      { runId: "rh-freshness", arrivals: arrivalsStall },
      runCpmmActiveWindowCli(
        [...ARGS("rh-freshness"), "--live"],
        hTime.deps({
          fetchFn: (async (url, init) => {
            const req = JSON.parse(String(init?.body)) as RpcRequest;
            if (req.method === "getTransaction" && req.params[0] === signatureOf(3)) {
              await new Promise<void>((resolve) => {
                hTime.timers.setTimeout(resolve, 9_000);
              });
              hTime.used.fetch++;
              hTime.calls.push({ ...req, at: hTime.state.now });
              return new Response(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: req.id,
                  result: txResult(
                    signatureOf(3),
                    SLOT + 3,
                    Math.floor((hTime.ackAt! + 60_500) / 1000) - 1,
                  ),
                }),
                { status: 200 },
              );
            }
            if (
              req.method === "getSignaturesForAddress" &&
              "minContextSlot" in (req.params[1] as Record<string, unknown>)
            ) {
              hTime.used.fetch++;
              hTime.calls.push({ ...req, at: hTime.state.now });
              const bt = (ms: number) => Math.floor((hTime.ackAt! + ms) / 1000) - 1;
              return new Response(
                pageResponse(req.id, [
                  { signature: signatureOf(3), slot: SLOT + 3, blockTime: bt(60_500) },
                  { signature: signatureOf(2), slot: SLOT + 2, blockTime: bt(60_000) },
                  { signature: signatureOf(1), slot: SLOT + 1, blockTime: bt(30_000) },
                  A,
                  OLDER,
                ]),
                { status: 200 },
              );
            }
            return baseTimeFetch(url, init);
          }) as typeof fetch,
        }),
      ),
    );
    const rep = reportOf(res);
    expect(res.exitCode).toBe(X.OK);
    expect(rep.outcome).toBe("DECIDED_REFUSED");
    expect(rep.runtime.decisionCaptured).toBe(true);
    expect(rep.runtime.readiness.kind).toBe("FRESHNESS_DEADLINE");
    expect(rep.runtime.decisionTimeMs - hTime.ackAt!).toBeGreaterThanOrEqual(65_000 + 15_000);
    expect(rep.verifiedAfterCapture.refusals.length).toBeGreaterThan(0);
    expect(rep.verifiedAfterCapture.paperOnlyFlowEligible).toBe(false);
    expect(rep.verifiedAfterCapture.counts).toBeNull();
    expect(hTime.state.now - T0).toBeLessThanOrEqual(365_000);
    expect(rep.runtime.run.webSocketConnections).toBe(1);
  });

  it.each([undefined, "v2"] as const)(
    "RH04 (%s): HTTP 429 causes zero retries, late activity stops cleanly, and unread 429 body is never disclosed",
    async (profile) => {
      const arrivalsLate: Arrival[] = [
        { n: 1, at: 30_000 },
        { n: 2, at: E_REL + 25_000, late: true },
      ];
      const h429 = harness({ runId: "rh-429", arrivals: arrivalsLate });
      const base429Fetch = h429.deps().fetchFn!;
      let txAttempts = 0;
      const res = await drive(
        h429,
        { runId: "rh-429", arrivals: arrivalsLate },
        runCpmmActiveWindowCli(
          [...ARGS("rh-429"), ...(profile === "v2" ? ["--profile", profile] : []), "--live"],
          h429.deps({
            fetchFn: (async (url, init) => {
              const req = JSON.parse(String(init?.body)) as RpcRequest;
              if (req.method === "getTransaction") {
                txAttempts++;
                return new Response(`rate limited ${RPC_URL}`, { status: 429 });
              }
              return base429Fetch(url, init);
            }) as typeof fetch,
          }),
        ),
      );
      expect(txAttempts).toBe(1);
      const rep = reportOf(res);
      expect(res.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
      expect(rep.runtime.run.status).toBe("FAILED");
      expect(rep.runtime.run.sessionStopReason).toBe("HTTP_429_RECEIVED");
      expect(rep.runtime.run.webSocketConnections).toBe(1);
      const text = h429.lines.join("\n");
      for (const banned of [SECRET, HOST, "https://", "wss://"]) {
        expect(text.includes(banned), banned).toBe(false);
      }
    },
  );

  it("RH05: real child-process tsx dry-run and verify execute cleanly with exact digests and no writes", async () => {
    const tsxCli = path.join(BACKEND_DIR, "node_modules", "tsx", "dist", "cli.mjs");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/SOLANA|KEY|SECRET|TOKEN|URL/i.test(k)),
    );
    const run = (args: string[], cwd = BACKEND_DIR) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(process.execPath, [tsxCli, CLI_PATH, ...args], {
          cwd,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
        child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      });

    // Dry run from repo backend cwd writes nothing and prints the exact plan digest.
    const dryRunId = "rh-dry-nonexistent-check";
    const repoRoot = path.resolve(BACKEND_DIR, "..");
    const dry = await run([
      "--pool",
      TARGET.poolAddress,
      "--mint",
      CANDIDATE,
      "--run-id",
      dryRunId,
    ]);
    expect(dry.code).toBe(X.OK);
    expect(dry.stderr).toBe("");
    expect(
      existsSync(path.join(repoRoot, "data", "research", "cpmm-active-window-results", dryRunId)),
    ).toBe(false);
    const dryLines = dry.stdout.trim().split(/\r?\n/);
    const planLine = dryLines.find((l) => l.startsWith('{"kind":"CPMM_ACTIVE_WINDOW_CLI_PLAN"'))!;
    const expectedPlan = buildCpmmActiveWindowPlan({
      mode: "DRY_RUN",
      runId: dryRunId,
      target: TARGET,
      outputs: {
        acquisition: `data/research/cpmm-acquisitions/${dryRunId}`,
        bootstrap: `data/research/cpmm-history/${dryRunId}-bootstrap`,
        enumeration: `data/research/cpmm-history/${dryRunId}-enumeration`,
        observation: `data/research/cpmm-observations/${dryRunId}`,
        result: `data/research/cpmm-active-window-results/${dryRunId}`,
      },
    });
    expect(planLine).toBe(JSON.stringify(expectedPlan));
    expect(dry.stdout).toContain(`[DRY_RUN] Plan digest (sha256): ${sha(planLine)}`);

    // Child-process verify on a sealed bundle runs read-only and exits 2 without credentials.
    const sealed = await live({ runId: "rh-child-verify", arrivals: [{ n: 1, at: 30_000 }] });
    const absArgs = [
      "--verify",
      path.join(sealed.h.root, "data", "research", "cpmm-active-window-results", "rh-child-verify"),
      ...(reportOf(sealed.r).sources as Doc[])
        .filter((s) => s.status === "PRESENT")
        .flatMap((s) => [
          `--${String(s.role).toLowerCase()}-dir`,
          path.join(sealed.h.root, ...String(s.relativeDir).split("/")),
        ]),
    ];
    const verified = await run(absArgs);
    expect(verified.code).toBe(X.EVIDENCE_LIMITED);
    expect(verified.stderr).toBe("");
    const verifyReport = JSON.parse(verified.stdout.trim().split(/\r?\n/).at(-1)!) as Doc;
    expect(verifyReport.verifier.codes).toEqual(["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"]);
    expect(verifyReport.verifiedAfterCapture).toBe("NOT_AVAILABLE");
  }, 45_000);
});

// ---------------------------------------------------------------------------------------------
// Stage 4c: the V3 profile in the CLI (P01, C02, V04 and a V3 offline rehearsal)
// ---------------------------------------------------------------------------------------------

/** [SYNTHETIC] the mint account answered; the LP batch answered with a JSON-RPC error. */
const securityRpc = (req: RpcRequest): Response | undefined => {
  const keys = req.params[0];
  if (req.method === "getMultipleAccounts" && Array.isArray(keys) && keys.length === 4) {
    return Response.json({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: "x" } });
  }
  if (req.method === "getAccountInfo") {
    return Response.json({ ...syntheticMintAccountResponse({ slot: S_C + 20 }), id: req.id });
  }
  return undefined;
};

describe("Stage 4c CLI: --profile v3 and --security-dir (real CLI, synthetic transports)", () => {
  const plan = async (profile?: "v1" | "v2" | "v3") => {
    const h = harness({});
    const r = await runCpmmActiveWindowCli(
      [...ARGS(), ...(profile === undefined ? [] : ["--profile", profile])],
      h.deps(),
    );
    expect(r.exitCode).toBe(X.OK);
    expect(h.used).toEqual({ loadEnvironment: 0, fetch: 0, ws: 0 });
    expect(readdirSync(h.root)).toEqual([]);
    return JSON.parse(h.lines.at(-1)!) as Doc;
  };

  it("P01/C02: the v3 dry run lists the V3 limits, two security attempts, the security output and map; v1 and v2 plans gain no key", async () => {
    const p3 = await plan("v3");
    expect(p3.profile.label).toBe(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL);
    expect(p3.profile.limits).toEqual(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3);
    expect(p3.evidenceVersions).toMatchObject({ linkedObservationSchema: 5, decisionState: 2 });
    expect(p3.sessionBudget.attempts).toMatchObject({
      ceiling: 32,
      security: 2,
      transactionsMax: 22,
    });
    expect(p3.outputs.security).toBe("data/research/cpmm-security/aw-1-security");
    expect(p3.componentVersions.security).toEqual(CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS);
    expect(p3.componentVersions.securitySources).toEqual(
      CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_SOURCES,
    );
    for (const p of [await plan(), await plan("v1"), await plan("v2")]) {
      expect(p.componentVersions).not.toHaveProperty("security");
      expect(p.componentVersions).not.toHaveProperty("securitySources");
      expect(p.outputs).not.toHaveProperty("security");
      expect(p.sessionBudget.attempts).not.toHaveProperty("security");
      expect(JSON.stringify(p.profile.changes)).not.toContain("security");
    }
    // The V2 plan's keys are exactly the V3 plan's minus the security additions.
    const p2 = await plan("v2");
    expect(Object.keys(p2).sort()).toEqual(Object.keys(p3).sort());
    expect(Object.keys(p3.componentVersions).sort()).toEqual(
      [...Object.keys(p2.componentVersions), "security", "securitySources"].sort(),
    );
    const help = harness({});
    expect(
      (await runCpmmActiveWindowCli(["--help", "--profile", "v3"], help.deps())).exitCode,
    ).toBe(X.OK);
    await expect(
      runCpmmActiveWindowCli(["--verify", "x", "--profile", "v3"], harness({}).deps()),
    ).rejects.toThrow("--profile cannot be combined with --verify");
    await expect(
      runCpmmActiveWindowCli([...ARGS(), "--profile", "v5"], harness({}).deps()),
    ).rejects.toThrow("--profile must be v1, v2, v3 or v4");
    const existing = harness({});
    mkdirSync(path.join(existing.root, "data", "research", "cpmm-security", "aw-1-security"), {
      recursive: true,
    });
    await expect(
      runCpmmActiveWindowCli([...ARGS(), "--profile", "v3"], existing.deps()),
    ).rejects.toThrow("[OUTPUT_EXISTS] security");
  });

  it("V3R01/V04: a v3 live run seals a security bundle; verify with --security-dir exits 0 and reports it apart; without it the role is a missing source (4)", async () => {
    const { h, r } = await live({ ...ACTIVE, rpc: securityRpc }, {}, "v3");
    expect(r.exitCode).toBe(X.OK);
    const rep = reportOf(r);
    expect(rep).toMatchObject({
      outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
      resultBundle: { sealed: true, verification: "VERIFIED" },
      security: {
        role: "SECURITY",
        status: "PRESENT",
        relativeDir: "data/research/cpmm-security/aw-1-security",
        profileLabel: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL,
      },
    });
    expect(h.calls.filter((c) => c.method === "getAccountInfo")).toHaveLength(1);
    const v = verifyDeps(h);
    const verified = await runCpmmActiveWindowCli(verifyArgs(h, r), v.deps);
    expect(verified.exitCode).toBe(X.EVIDENCE_LIMITED);
    const withAnalysis = verifyDeps(h);
    const full = await runCpmmActiveWindowCli(
      [...verifyArgs(h, r), "--analysis-credentials"],
      withAnalysis.deps,
    );
    expect(full.exitCode).toBe(X.OK);
    expect(reportOf(full)).toMatchObject({
      verifier: { status: "VERIFIED", codes: [] },
      security: { status: "VERIFIED", findings: [], ledgerAgreement: "AGREES" },
    });
    expect(withAnalysis.used).toEqual({ loadEnvironment: 1, fetch: 0, ws: 0 });
    expect(withAnalysis.lines.some((l) => l.startsWith("[VERIFY] Security role: VERIFIED"))).toBe(
      true,
    );
    const args = verifyArgs(h, r);
    const i = args.indexOf("--security-dir");
    const without = [...args.slice(0, i), ...args.slice(i + 2), "--analysis-credentials"];
    const missing = await runCpmmActiveWindowCli(without, verifyDeps(h).deps);
    expect(missing.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    expect(reportOf(missing).verifier).toMatchObject({
      status: "SOURCE_FAILED",
      codes: expect.arrayContaining(["SOURCE_MISSING:SECURITY"]),
    });
    expect(reportOf(missing).security).toMatchObject({ status: "SOURCE_MISSING" });
  });

  it("QCL01: the v3 verify report carries the Q section beside the flow; exit codes are unchanged", async () => {
    const { h, r } = await live({ ...ACTIVE, rpc: securityRpc }, {}, "v3");
    expect(r.exitCode).toBe(X.OK);
    const withAnalysis = verifyDeps(h);
    const full = await runCpmmActiveWindowCli(
      [...verifyArgs(h, r), "--analysis-credentials"],
      withAnalysis.deps,
    );
    expect(full.exitCode).toBe(X.OK);
    const rep = reportOf(full);
    // This harness answers the LP batch with a JSON-RPC error: unusable evidence, not a failure.
    expect(rep.qualification).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: ["EVIDENCE_UNUSABLE:LP_BATCH:JSON_RPC_ERROR"],
    });
    expect(Object.values(rep.flags as Doc).every((x) => x === false)).toBe(true);
    expect(rep.verifiedAfterCapture.paperFlowEligibleAsOfDecision).toBe(true);
    expect(withAnalysis.lines.filter((l) => l.startsWith("[VERIFY] Qualification"))).toEqual([
      "[VERIFY] Qualification: NOT_QUALIFIED; class: EVIDENCE_MISSING; reasons: EVIDENCE_UNUSABLE:LP_BATCH:JSON_RPC_ERROR (computed on verification; never sealed)",
    ]);
    // Without analysis credentials: still limited (2); Q is not evaluable.
    const limited = verifyDeps(h);
    const lim = await runCpmmActiveWindowCli(verifyArgs(h, r), limited.deps);
    expect(lim.exitCode).toBe(X.EVIDENCE_LIMITED);
    expect(reportOf(lim).qualification).toEqual({
      status: "NOT_EVALUABLE",
      primaryClass: "VERIFICATION",
      reasons: ["ANALYSIS_UNAVAILABLE"],
    });
    // Without the security directory: still not verified (4); Q is not evaluable.
    const args = verifyArgs(h, r);
    const i = args.indexOf("--security-dir");
    const without = [...args.slice(0, i), ...args.slice(i + 2), "--analysis-credentials"];
    const missing = await runCpmmActiveWindowCli(without, verifyDeps(h).deps);
    expect(missing.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    expect(reportOf(missing).qualification).toEqual({
      status: "NOT_EVALUABLE",
      primaryClass: "VERIFICATION",
      reasons: ["RESULT_NOT_VERIFIED:SOURCE_FAILED", "SOURCE_MISSING:SECURITY"],
    });
    // A missing result file: still exit 4 with the same verifier fields and no security
    // section; Q reports the integrity failure.
    const dir = path.join(h.root, "data", "research", "cpmm-active-window-results", "aw-1");
    const copy = `${dir}-missing-lifecycle`;
    cpSync(dir, copy, { recursive: true });
    rmSync(path.join(copy, CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle));
    const damagedArgs = verifyArgs(h, r);
    damagedArgs[1] = path.relative(h.root, copy);
    const damaged = verifyDeps(h);
    const bad = await runCpmmActiveWindowCli(
      [...damagedArgs, "--analysis-credentials"],
      damaged.deps,
    );
    expect(bad.exitCode).toBe(X.EVIDENCE_NOT_VERIFIED);
    const badRep = reportOf(bad);
    expect(badRep.verifier).toMatchObject({
      status: "INTEGRITY_FAILED",
      codes: [`FILE_UNREADABLE:${CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle}`],
    });
    expect("security" in badRep).toBe(false);
    expect(badRep.qualification).toEqual({
      status: "NOT_EVALUABLE",
      primaryClass: "VERIFICATION",
      reasons: [
        `FILE_UNREADABLE:${CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle}`,
        "RESULT_NOT_VERIFIED:INTEGRITY_FAILED",
      ],
    });
    expect(damaged.lines.some((l) => l.startsWith("[VERIFY] Security role"))).toBe(false);
    expect(damaged.lines.some((l) => l.startsWith("[VERIFY] Qualification: NOT_EVALUABLE"))).toBe(
      true,
    );
    rmSync(copy, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------------------------
// T3: the V4 profile in the CLI (T3-CLI)
// ---------------------------------------------------------------------------------------------

/** Built at runtime: a synthetic Solana Tracker key, never a real one. */
const CLI_TRACKER_KEY = ["cli", "tracker", "key", "5555555555"].join("-");
const ENV4 = Object.freeze({ ...ENV, SOLANA_TRACKER_API_KEY: CLI_TRACKER_KEY });
let CLI_LP_MINT = "";
/** [SYNTHETIC] the LP batch the V3/V4 evaluation accepts: pool (derived LP mint), vaults, LP mint. */
const qualifiedSecurityRpc = (req: RpcRequest): Response | undefined => {
  const keys = req.params[0];
  if (req.method === "getMultipleAccounts" && Array.isArray(keys) && keys.length === 4) {
    const pool = createAuthoritativeRaydiumCpmmBuffer({
      authBump: CANONICAL_CPMM_AUTH_BUMP,
      token0MintBase58: CANDIDATE,
      token1MintBase58: WSOL_MINT,
      mint0Decimals: 6,
      mint1Decimals: 9,
      status: 0,
      creatorFeeOn: 0,
      enableCreatorFee: false,
      lpMintBase58: CLI_LP_MINT,
      lpMintDecimals: 9,
      lpSupply: 1_000_100n,
    });
    const lpMint = Buffer.alloc(82);
    lpMint.set([1, 0, 0, 0], 0);
    lpMint.set(new PublicKey(RAYDIUM_CPMM_AUTHORITY).toBytes(), 4);
    lpMint.writeBigUInt64LE(50_000n, 36);
    lpMint[44] = 9;
    lpMint[45] = 1;
    const account = (data: Buffer, owner: string) => ({
      data: [data.toString("base64"), "base64"],
      executable: false,
      lamports: 2_039_280,
      owner,
      space: data.length,
    });
    return Response.json({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        context: { slot: S_C + 10 },
        value: [
          account(pool, RAYDIUM_CPMM_PROGRAM_ID),
          account(ACCOUNTS[1]!.data, SPL_TOKEN_PROGRAM_ID),
          account(ACCOUNTS[2]!.data, SPL_TOKEN_PROGRAM_ID),
          account(lpMint, SPL_TOKEN_PROGRAM_ID),
        ],
      },
    });
  }
  return securityRpc(req);
};
/** [SYNTHETIC] both providers answer; the report carries no label sharing a credential prefix. */
const providers =
  (o: { rug?: () => Response } = {}) =>
  (url: string): Response | undefined => {
    if (url === `${CPMM_RUGCHECK_ORIGIN}/v1/tokens/${CANDIDATE}/report`) {
      return (
        o.rug?.() ??
        Response.json(
          syntheticRugCheckReport({
            mint: CANDIDATE,
            risks: [{ name: "informational risk", level: "info" }],
            topHolders: [
              { address: "HOLDER_A", pct: 4 },
              { address: "HOLDER_B", pct: 3 },
              { address: "HOLDER_C", pct: 2 },
            ],
          }),
        )
      );
    }
    if (url === `${CPMM_SOLANA_TRACKER_ORIGIN}/tokens/${CANDIDATE}/bundlers`) {
      return Response.json(syntheticSolanaTrackerBundlersPayload());
    }
    return undefined;
  };

describe("T3 CLI: --profile v4 (real CLI, synthetic transports, injected fetch)", () => {
  beforeAll(async () => {
    const [pda] = await PublicKey.findProgramAddress(
      [Buffer.from(CPMM_LP_MINT_SEED_PINNED), new PublicKey(FIXTURE_CPMM_POOL_ADDRESS).toBytes()],
      new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
    );
    CLI_LP_MINT = pda.toBase58();
  });
  const plan = async (profile: "v3" | "v4") => {
    const h = harness({});
    const r = await runCpmmActiveWindowCli([...ARGS(), "--profile", profile], h.deps());
    expect(r.exitCode).toBe(X.OK);
    expect(h.used).toEqual({ loadEnvironment: 0, fetch: 0, ws: 0 });
    expect(readdirSync(h.root)).toEqual([]);
    return { p: JSON.parse(h.lines.at(-1)!) as Doc, lines: h.lines };
  };
  const noKeyAnywhere = (h: Harness, extra: readonly string[]) => {
    for (const line of [...h.lines, ...extra]) expect(line.includes(CLI_TRACKER_KEY)).toBe(false);
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
        d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)],
      );
    for (const file of walk(h.root)) {
      expect(readFileSync(file, "utf8").includes(CLI_TRACKER_KEY), file).toBe(false);
    }
  };

  it("T3-CLI plan: the v4 dry run shows the four lanes and 34 attempts; the v3 plan is unchanged", async () => {
    const { p: p4, lines } = await plan("v4");
    expect(lines.some((l) => l.includes(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL))).toBe(
      true,
    );
    expect(p4.profile.label).toBe(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL);
    expect(p4.profile.limits).toEqual(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4);
    expect(p4.sessionBudget.attempts).toMatchObject({
      ceiling: 34,
      security: 2,
      transactionsMax: 22,
      otherLaneAttempts: 2,
      lanes: {
        SOLANA_RPC: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4.session.lanes.SOLANA_RPC,
        RUGCHECK: { maxAttempts: 1, pacingMs: 5_000, maxResponseBytes: 4_194_304 },
        SOLANA_TRACKER: { maxAttempts: 1, pacingMs: 5_000, maxResponseBytes: 1_048_576 },
        DEXSCREENER: { maxAttempts: 0 },
      },
    });
    // CL13 holds for v4 too: the plan names the reviewed origins, never prints a URL or host.
    expect(p4.endpoints.rugCheck).toContain("CPMM_RUGCHECK_ORIGIN");
    expect(p4.endpoints.solanaTracker).toContain("CPMM_SOLANA_TRACKER_ORIGIN");
    expect(p4.endpoints.solanaTracker).toContain("SOLANA_TRACKER_API_KEY");
    for (const origin of [CPMM_RUGCHECK_ORIGIN, CPMM_SOLANA_TRACKER_ORIGIN, "https://"])
      expect(JSON.stringify(p4)).not.toContain(origin);
    expect(JSON.stringify(p4.profile.changes)).toContain("32 -> 34");
    expect(p4.outputs.security).toBe("data/research/cpmm-security/aw-1-security");
    expect(p4.componentVersions.security).toEqual(CPMM_ACTIVE_WINDOW_SECURITY_COMPONENT_VERSIONS);
    expect(p4.evidenceVersions).toMatchObject({ linkedObservationSchema: 5, decisionState: 2 });
    const { p: p3 } = await plan("v3");
    expect(p3.sessionBudget.attempts.otherLaneAttempts).toBe(0);
    expect(p3.sessionBudget.attempts).not.toHaveProperty("lanes");
    expect(p3.endpoints).not.toHaveProperty("rugCheck");
    expect(JSON.stringify(p3.profile.changes)).not.toContain("RUGCHECK");
    expect(CPMM_ACTIVE_WINDOW_CLI_USAGE).toContain("--profile v1|v2|v3|v4");
  });

  it("T3-CLI live: v4 needs SOLANA_TRACKER_API_KEY from the configuration; nothing is reached without it", async () => {
    const h = harness({ ...ACTIVE, rpc: qualifiedSecurityRpc, provider: providers() });
    await expect(
      runCpmmActiveWindowCli([...ARGS(), "--profile", "v4", "--live"], h.deps()),
    ).rejects.toThrow("[MISSING_CONFIGURATION] SOLANA_TRACKER_API_KEY is required");
    expect(h.used).toEqual({ loadEnvironment: 1, fetch: 0, ws: 0 });
    // A configured key of the wrong form is refused by the composition's setup (SETUP_REFUSED).
    const bad = await live(
      { ...ACTIVE, rpc: qualifiedSecurityRpc, provider: providers() },
      { env: { ...ENV, SOLANA_TRACKER_API_KEY: "has space" } },
      "v4",
    );
    expect(reportOf(bad.r)).toMatchObject({
      outcome: "SETUP_REFUSED",
      firstFailure: { code: "PROVIDER_CREDENTIAL_INVALID" },
    });
    expect(bad.h.calls).toHaveLength(0);
    expect(bad.h.providerCalls).toHaveLength(0);
    for (const line of bad.h.lines) expect(line.includes("has space")).toBe(false);
  });

  it("T3-CLI verify: a QUALIFIED v4 result prints the Gate 11 line; exit codes as V3; the key is nowhere", async () => {
    const { h, r } = await live(
      { ...ACTIVE, rpc: qualifiedSecurityRpc, provider: providers() },
      { env: ENV4 },
      "v4",
    );
    expect(r.exitCode).toBe(X.OK);
    expect(reportOf(r)).toMatchObject({
      outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
      security: {
        status: "PRESENT",
        profileLabel: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL,
      },
    });
    expect(h.providerCalls.find((c) => c.url.includes("/bundlers"))!.headers).toEqual({
      Accept: "application/json",
      "x-api-key": CLI_TRACKER_KEY,
    });
    const withAnalysis = verifyDeps(h);
    const full = await runCpmmActiveWindowCli(
      [...verifyArgs(h, r), "--analysis-credentials"],
      withAnalysis.deps,
    );
    expect(full.exitCode).toBe(X.OK);
    const rep = reportOf(full);
    expect(rep.qualification).toMatchObject({
      status: "QUALIFIED",
      primaryClass: null,
      reasons: [],
      gate11Inputs: {
        source: "RECOMPUTED_FROM_SEALED_EVIDENCE_AT_D",
        candidateMint: CANDIDATE,
        hasDangerRisk: false,
        top10HolderPct: 0.09,
        holdersCount: 450,
        bundlerPct: 0.02,
        thresholdsApplied: false,
        strategyGateAdmitted: false,
      },
    });
    expect(Object.values(rep.flags as Doc).every((x) => x === false)).toBe(true);
    const gate = withAnalysis.lines.filter((l) => l.startsWith("[VERIFY] Gate 11 inputs:"));
    expect(gate).toHaveLength(1);
    expect(gate[0]).toContain("holdersCount 450");
    expect(gate[0]).toContain("no threshold applied; not admitted");
    expect(withAnalysis.used).toEqual({ loadEnvironment: 1, fetch: 0, ws: 0 });
    // Without analysis credentials: limited (2), NOT_EVALUABLE, no Gate 11 line.
    const limited = verifyDeps(h);
    const lim = await runCpmmActiveWindowCli(verifyArgs(h, r), limited.deps);
    expect(lim.exitCode).toBe(X.EVIDENCE_LIMITED);
    expect(reportOf(lim).qualification).toMatchObject({
      status: "NOT_EVALUABLE",
      gate11Inputs: null,
    });
    expect(limited.lines.some((l) => l.startsWith("[VERIFY] Gate 11 inputs:"))).toBe(false);
    noKeyAnywhere(h, [...withAnalysis.lines, ...limited.lines]);
  });

  it("T3-CLI not qualified and no decision: no Gate 11 line; stop diagnostics from recorded fields only", async () => {
    // The LP batch answered with a JSON-RPC error: NOT_QUALIFIED, gate11Inputs null.
    const nq = await live(
      { ...ACTIVE, rpc: securityRpc, provider: providers() },
      { env: ENV4 },
      "v4",
    );
    expect(nq.r.exitCode).toBe(X.OK);
    const v = verifyDeps(nq.h);
    const verified = await runCpmmActiveWindowCli(
      [...verifyArgs(nq.h, nq.r), "--analysis-credentials"],
      v.deps,
    );
    expect(verified.exitCode).toBe(X.OK);
    expect(reportOf(verified).qualification).toMatchObject({
      status: "NOT_QUALIFIED",
      reasons: ["EVIDENCE_UNUSABLE:LP_BATCH:JSON_RPC_ERROR"],
      gate11Inputs: null,
    });
    expect(v.lines.some((l) => l.startsWith("[VERIFY] Gate 11 inputs:"))).toBe(false);
    // A RugCheck 429 before capture: no decision; exit as any pre-decision outcome.
    const stopped = await live(
      {
        ...ACTIVE,
        rpc: qualifiedSecurityRpc,
        provider: providers({ rug: () => new Response("slow down", { status: 429 }) }),
      },
      { env: ENV4 },
      "v4",
    );
    expect(stopped.r.exitCode).toBe(X.PARTIAL_OR_RUN_FAILED);
    const rep = reportOf(stopped.r);
    expect(rep.runtime.decisionCaptured).toBe(false);
    expect(rep.runtime.run).toMatchObject({
      status: "FAILED",
      firstFailure: { stage: "OBSERVATION", code: "SESSION_STOPPED" },
      sessionStopReason: "HTTP_429_RECEIVED",
    });
    expect(rep.security).toMatchObject({ status: "ABSENT", reason: "DECISION_NOT_CAPTURED" });
    expect(rep.verifiedAfterCapture).toMatchObject({ decisionTimeMs: null });
    expect(stopped.h.lines.some((l) => l.includes("session stop: HTTP_429_RECEIVED"))).toBe(true);
    // No Stage 4a code, metric or Q provider reason is produced or inferred.
    for (const line of stopped.h.lines) {
      expect(
        /COMPLETED_AFTER_DECISION|REQUIRED_FIELD_MISSING|MISSING_REQUIRED_EVIDENCE|rugScore|bundlerPct/.test(
          line,
        ),
      ).toBe(false);
    }
    noKeyAnywhere(stopped.h, []);
  });
});

// ---------------------------------------------------------------------------------------------
// T3 rehearsal (offline): ordinary HTTPS links in otherwise identical valid provider bodies
// ---------------------------------------------------------------------------------------------

describe("T3 revision 4 A01-A05, A10: HTTPS links in provider bodies (real CLI and verifiers, offline)", () => {
  beforeAll(async () => {
    const [pda] = await PublicKey.findProgramAddress(
      [Buffer.from(CPMM_LP_MINT_SEED_PINNED), new PublicKey(FIXTURE_CPMM_POOL_ADDRESS).toBytes()],
      new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
    );
    CLI_LP_MINT = pda.toBase58();
  });
  /** [SYNTHETIC] ordinary public links of the kinds the providers carry (metadata, images). */
  const RUG_LINK =
    "https://ipfs.io/ipfs/bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
  const TRACKER_LINK = "https://image.solanatracker.io/proxy?url=token-image.png";
  /** The CLI fixture's own valid bodies, plus one extra field each; nothing else differs. */
  const rugBody = (extra: Record<string, unknown>) =>
    syntheticRugCheckReport({
      mint: CANDIDATE,
      risks: [{ name: "informational risk", level: "info" }],
      topHolders: [
        { address: "HOLDER_A", pct: 4 },
        { address: "HOLDER_B", pct: 3 },
        { address: "HOLDER_C", pct: 2 },
      ],
      ...extra,
    });
  const variants = {
    NO_LINKS: { rug: {}, tracker: {} },
    RUGCHECK_LINK: { rug: { tokenMeta: { uri: RUG_LINK } }, tracker: {} },
    TRACKER_LINK: { rug: {}, tracker: { image: TRACKER_LINK } },
    BOTH_LINKS: { rug: { tokenMeta: { uri: RUG_LINK } }, tracker: { image: TRACKER_LINK } },
    // Control: the Tracker key echoed in each body, no link anywhere.
    KEY_ECHO: { rug: { note: CLI_TRACKER_KEY }, tracker: { note: CLI_TRACKER_KEY } },
    // A06 (Q level): the configured RPC origin echoed (no key) is still withheld, and blocks.
    RPC_ORIGIN_ECHO: { rug: { note: `https://${HOST}` }, tracker: {} },
  } as const;
  const rehearse = async (v: (typeof variants)[keyof typeof variants]) => {
    const { h, r } = await live(
      {
        ...ACTIVE,
        rpc: qualifiedSecurityRpc,
        provider: (url: string) =>
          url === `${CPMM_RUGCHECK_ORIGIN}/v1/tokens/${CANDIDATE}/report`
            ? Response.json(rugBody(v.rug))
            : url === `${CPMM_SOLANA_TRACKER_ORIGIN}/tokens/${CANDIDATE}/bundlers`
              ? Response.json(syntheticSolanaTrackerBundlersPayload(v.tracker))
              : undefined,
      },
      { env: ENV4 },
      "v4",
    );
    const security = reportOf(r).security as Doc;
    const secDir = path.join(h.root, security.relativeDir as string);
    const sv = await verifyCpmmSecurityEvidence(secDir);
    const handling = (c: "RUGCHECK" | "BUNDLER") => {
      const x = (sv.retention.components as Doc)[c];
      return `${x.response}/${x.handling}`;
    };
    const plan = JSON.parse(readFileSync(path.join(secDir, "security-plan.json"), "utf8")) as Doc;
    const manifest = JSON.parse(
      readFileSync(path.join(secDir, "security-manifest.json"), "utf8"),
    ) as Doc;
    const vd = verifyDeps(h);
    const verified = await runCpmmActiveWindowCli(
      [...verifyArgs(h, r), "--analysis-credentials"],
      vd.deps,
    );
    const rep = reportOf(verified);
    const q = rep.qualification as Doc;
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const d of readdirSync(dir, { withFileTypes: true }))
        if (d.isDirectory()) walk(path.join(dir, d.name));
        else files.push(path.join(dir, d.name));
    };
    walk(h.root);
    const holding = (needle: string) =>
      files
        .filter((f) => readFileSync(f, "latin1").includes(needle))
        .map((f) => path.relative(secDir, f).split(path.sep).join("/"));
    return {
      got: {
        runExit: r.exitCode,
        outcome: reportOf(r).outcome,
        evidenceSchemaVersion: manifest.evidenceSchemaVersion,
        detectionPolicy: (plan.responseDetectionPolicy as Doc | undefined)?.id,
        rugCheck: handling("RUGCHECK"),
        bundler: handling("BUNDLER"),
        securityIntegrity: sv.integrity.status,
        verifyExit: verified.exitCode,
        verifierStatus: rep.verifier.status,
        securityRole: rep.security?.status,
        securityDetection: rep.security?.responseDetectionPolicy,
        detectionLine: vd.lines.some((l) =>
          l.startsWith(
            "[VERIFY] Provider response detection: CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1",
          ),
        ),
        qStatus: q.status,
        qReasons: q.reasons,
        gate11Line: vd.lines.some((l) => l.startsWith("[VERIFY] Gate 11 inputs:")),
        keyFound: [...h.lines, ...vd.lines, ...files.map((f) => readFileSync(f, "latin1"))].some(
          (t) => t.toLowerCase().includes(CLI_TRACKER_KEY.toLowerCase()),
        ),
        // A10: link text is held only by its provider's exchange file; never printed.
        rugLinkFiles: holding(RUG_LINK),
        trackerLinkFiles: holding(TRACKER_LINK),
        linkPrinted: [...h.lines, ...vd.lines].some(
          (l) => l.includes(RUG_LINK) || l.includes(TRACKER_LINK),
        ),
        flagsFalse: Object.values(rep.flags as Doc).every((x) => x === false),
      },
      gate11Inputs: q.gate11Inputs as Doc | null,
    };
  };

  // At 2e22e8f (schema 2) any https link withheld its body (WITHHELD_SANITIZER, row 10): the run's
  // RPC URL was detected by its first 8 characters, "https://". Revision 4 (schema 3) detects a
  // configured URL by its endpoint prefix, so ordinary links are retained and Q qualifies on the
  // same Gate 11 inputs as the link-free control; the echoed key (A05) still blocks.
  const RETAINED = "ORIGINAL/RETAINED";
  const RUG_FILE = ["exchanges/rugcheck.json"];
  const TRACKER_FILE = ["exchanges/bundler.json"];
  const BOTH_WITHHELD = [
    "MISSING_REQUIRED_EVIDENCE:BUNDLER:BODY_WITHHELD",
    "MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD",
  ];
  const none: string[] = [];
  const expected = {
    NO_LINKS: {
      rugCheck: RETAINED,
      bundler: RETAINED,
      rugLinks: none,
      trackerLinks: none,
      qReasons: none,
    },
    RUGCHECK_LINK: {
      rugCheck: RETAINED,
      bundler: RETAINED,
      rugLinks: RUG_FILE,
      trackerLinks: none,
      qReasons: none,
    },
    TRACKER_LINK: {
      rugCheck: RETAINED,
      bundler: RETAINED,
      rugLinks: none,
      trackerLinks: TRACKER_FILE,
      qReasons: none,
    },
    BOTH_LINKS: {
      rugCheck: RETAINED,
      bundler: RETAINED,
      rugLinks: RUG_FILE,
      trackerLinks: TRACKER_FILE,
      qReasons: none,
    },
    // A05: the reasons keep their spelling; a redacted provider body is row 10.
    KEY_ECHO: {
      rugCheck: "REDACTED/REDACTED",
      bundler: "REDACTED/REDACTED",
      rugLinks: none,
      trackerLinks: none,
      qReasons: BOTH_WITHHELD,
    },
    RPC_ORIGIN_ECHO: {
      rugCheck: "WITHHELD/WITHHELD_SANITIZER",
      bundler: RETAINED,
      rugLinks: none,
      trackerLinks: none,
      qReasons: ["MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD"],
    },
  } as const;
  const ids = {
    NO_LINKS: "A01",
    RUGCHECK_LINK: "A02",
    TRACKER_LINK: "A03",
    BOTH_LINKS: "A04",
    KEY_ECHO: "A05",
    RPC_ORIGIN_ECHO: "A06",
  };
  // A01's Gate 11 inputs, which A02-A04 must equal.
  let controlGate11: Doc | null = null;

  for (const name of Object.keys(variants) as (keyof typeof variants)[]) {
    it(`${ids[name]} ${name}`, async () => {
      const { got, gate11Inputs } = await rehearse(variants[name]);
      const want = expected[name];
      const qualified = want.qReasons.length === 0;
      expect(got).toEqual({
        runExit: X.OK,
        outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
        evidenceSchemaVersion: 3,
        detectionPolicy: "CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1",
        rugCheck: want.rugCheck,
        bundler: want.bundler,
        securityIntegrity: "VERIFIED",
        verifyExit: X.OK,
        verifierStatus: "VERIFIED",
        securityRole: "VERIFIED",
        securityDetection: "CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1",
        detectionLine: true,
        qStatus: qualified ? "QUALIFIED" : "NOT_QUALIFIED",
        qReasons: want.qReasons,
        gate11Line: qualified,
        keyFound: false,
        rugLinkFiles: want.rugLinks,
        trackerLinkFiles: want.trackerLinks,
        linkPrinted: false,
        flagsFalse: true,
      });
      if (name === "NO_LINKS") {
        expect(gate11Inputs).not.toBeNull();
        controlGate11 = gate11Inputs;
      } else if (qualified) {
        expect(controlGate11).not.toBeNull();
        expect(gate11Inputs).toEqual(controlGate11);
      } else {
        expect(gate11Inputs).toBeNull();
      }
    }, 300_000);
  }
});

describe("V5 CLI: live mode stays disabled (offline foundation)", () => {
  it("--profile v5 is refused before anything is loaded, with or without --live, and for --help", async () => {
    for (const args of [
      [...ARGS(), "--profile", "v5", "--live"],
      [...ARGS(), "--profile", "v5"],
      ["--help", "--profile", "v5"],
    ]) {
      const h = harness({});
      await expect(runCpmmActiveWindowCli(args, h.deps())).rejects.toThrow(
        "--profile must be v1, v2, v3 or v4",
      );
      expect(h.used).toEqual({ loadEnvironment: 0, fetch: 0, ws: 0 });
      expect(h.instances).toHaveLength(0);
      expect(readdirSync(h.root)).toEqual([]);
    }
  });
});
