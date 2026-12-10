/**
 * Step 7: offline end-to-end tests of the CPMM active-window composition (contract
 * docs/research-planning/cpmm-active-window-composition-step7-contract.md, matrix C01–C30).
 *
 * Every composed run uses the real accepted run core, session, acquisition, adapter, tracker,
 * ledger, collector, owner, wrapper, recorder, fan-out, witnessed-history collector, sealers,
 * verifiers, slice 3 loader and evaluator, observation helper and paper-flow policy, over a virtual
 * clock, injected timers, a scripted in-memory fetch and a fake `ws`-like client, under the
 * proposed composition profile. Output goes to fresh temporary directories, removed afterwards.
 * Offline guard only: no socket, provider request, credential file, real clock or `data/`.
 *
 * Provenance: the fake client, pool, swap and frame fixtures and the virtual-clock harness are
 * ported from the accepted `cpmm-pool-observation-run.test.ts` (roadmap step 3) and the v1
 * transaction shape from `cpmm-window-reconciliation.test.ts` (slice 3); those files are unchanged.
 */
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
import { createHook } from "node:async_hooks";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  TOKEN_2022_PROGRAM_ID as TOKEN_2022,
  encodeBase58,
} from "../providers/solana-rpc/SolanaRpcMintAccountParser.js";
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
import {
  PaperRequestSession,
  type PaperRequestSessionTimers,
} from "../candidate-scanner/PaperRequestSession.js";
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
import { CpmmWitnessedHistoryCollector } from "../candidate-scanner/CpmmWitnessedHistory.js";
import {
  pageResponse,
  scalarResponse,
  syntheticSignature,
  type SyntheticHistoryRecord,
} from "../candidate-scanner/fixtures/SyntheticCpmmHistoryFixture.js";
import { sealCpmmHistoryEvidence } from "./cpmm-history-evidence.js";
import {
  CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS,
  CPMM_OBSERVATION_PROFILE_LIMITS,
} from "./cpmm-pool-observation.js";
import {
  CPMM_EVIDENCE_FILES,
  verifyCpmmObservationEvidence,
} from "./cpmm-pool-observation-evidence.js";
import {
  CPMM_RUN_COMPOSITION_LIMITS,
  runCpmmPoolObservation,
  type CpmmObservationRunComposition,
  type CpmmObservationRunOptions,
} from "./cpmm-pool-observation-run.js";
import { loadCpmmWindowReconciliationEvidence } from "./cpmm-window-reconciliation.js";
import { CPMM_WINDOW_SCOPED_FAILURES } from "../candidate-scanner/CpmmWindowPlacement.js";
import { CPMM_MIN_SECRET_CHARS } from "../candidate-scanner/RaydiumCpmmTransactionSourceAdapter.js";
import {
  syntheticMintAccountResponse,
  syntheticRugCheckReport,
  syntheticSolanaTrackerBundlersPayload,
} from "../candidate-scanner/fixtures/SyntheticPaperSecurityEvidenceFixture.js";
import { CPMM_T3_REQUIREMENT_POLICY_V1 } from "../candidate-scanner/CpmmPaperSecurityContext.js";
import {
  CPMM_LP_MINT_SEED_PINNED,
  CPMM_SECURITY_EVIDENCE_FILES,
  CPMM_SECURITY_PURPOSES,
  verifyCpmmSecurityEvidenceForBinding,
} from "./cpmm-security-evidence.js";
import {
  CPMM_ACTIVE_WINDOW_CONSTANTS,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2_LABEL,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5,
  PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL,
  cpmmActiveWindowRunLimits,
  CPMM_RUGCHECK_ORIGIN,
  CPMM_SOLANA_TRACKER_ORIGIN,
  CPMM_PROVIDER_CREDENTIAL_MAX_CHARS,
  checkCpmmActiveWindowProfile,
  isCpmmActiveWindowDecisionState,
  runCpmmActiveWindowComposition,
  type CpmmActiveWindowCompositionOptions,
  type CpmmActiveWindowCompositionResult,
} from "./cpmm-active-window-composition.js";
import {
  CPMM_ACTIVE_WINDOW_RESULT_FILES,
  checkCpmmActiveWindowDecisionState,
  checkCpmmActiveWindowRoleTable,
  computeCpmmActiveWindowVerification,
  sealCpmmActiveWindowResult,
  verifyCpmmActiveWindowResult,
  verifyCpmmActiveWindowResultWithSecurity,
  type CpmmActiveWindowSourceRole,
  classifyCpmmCombinedQualification,
  type CpmmCombinedQualification,
  cpmmActiveWindowProfileSha256,
} from "./cpmm-active-window-result-evidence.js";
import { CPMM_HISTORY_RETRIEVAL_PURPOSE } from "../candidate-scanner/CpmmHistoryRetrievalScheduler.js";

// ---------------------------------------------------------------------------------------------
// Fixtures (ported from the accepted run test)
// ---------------------------------------------------------------------------------------------

/** Built at runtime: a synthetic credential value, never a real one. */
const SECRET = ["synthetic", "window", "credential", "0123456789"].join("-");
const HOST = "rpc.example.test";
const RPC_URL = `https://${HOST}/?api-key=${SECRET}`;
const STREAM_URL = `wss://${HOST}/ws?api-key=${SECRET}`;
const ANALYSIS = [RPC_URL, SECRET];
const VERSIONS = {
  owner: "446eec4",
  wrapper: "87b50b3",
  collector: "1111111",
  ledger: "2222222",
  adapter: "2fd2f16",
  decoder: "3333333",
  session: "4444444",
  recorder: "5de691f",
  sanitizer: "573738f",
};
const HISTORY_VERSIONS = {
  historyCollector: "1111111",
  requestSession: "4444444",
  acquisitionEvidence: "6666666",
  sanitizer: "573738f",
  historyEvidence: "7777777",
};
const PROFILE = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1;
const SUB_REQ = 1;
const UNSUB_REQ = 2;
const SUB = 4242;
const OBSERVATION_MS = PROFILE.owner.observationMs;

/**
 * Libuv threadpool work the code under test awaits (the WebCrypto digests behind
 * `PublicKey.findProgramAddress`, and async fs if any appears) completes in real time, not within
 * a fixed number of event-loop turns. The virtual clock must not move while any is outstanding.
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

const TMP = mkdtempSync(path.join(tmpdir(), "cpmm-active-window-test-"));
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
    this.#rs = 3;
    this.emit("close", 1000, Buffer.from("bye"));
  }
  terminate(): void {
    this.#rs = 2;
  }
  open(): void {
    this.#rs = 1;
    this.emit("open");
  }
  message(data: unknown): void {
    this.emit("message", data, false);
  }
  /** An abnormal remote close (code 1006). */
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
const OTHER_PROGRAM = key(60);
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
const noTarget = (): Ix => ({ program: OTHER_PROGRAM, accounts: [PAYER], data: Buffer.from([1]) });
const FAILED_ERR = { InstructionError: [0, { Custom: 1 }] };

/** A v1 transaction result (slice 3's shape), with its own slot, block time and status. */
function txResult(
  sig: string,
  slot: number,
  blockTime: number,
  top: Ix[] = [swapBuy()],
  err: unknown = null,
): unknown {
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
      err,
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
const notif = (sig: string, slot: number, err: unknown = null) =>
  enc({
    jsonrpc: "2.0",
    method: "logsNotification",
    params: {
      subscription: SUB,
      result: {
        context: { slot },
        value: { signature: sig, err, logs: ["Program log: swap"] },
      },
    },
  });
function accountsResponse(req: RpcRequest, poolOwner?: string): Response {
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
          owner:
            poolOwner !== undefined && address === FIXTURE_CPMM_POOL_ADDRESS ? poolOwner : a.owner,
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
// Scenarios and the virtual-clock driver
// ---------------------------------------------------------------------------------------------

const T0 = 1_794_829_400_000;
const SLOT = 312_000_000;
const S_C = SLOT + 100;
const STEP = 250;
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
/** The enumeration start relative to the acknowledgement (warm-up 60 s + 5 s margin). */
const E_REL = 65_000;

interface Arrival {
  n: number;
  /** Notification receipt, ms after the acknowledgement. */
  at: number;
  /** On-chain time, ms after the acknowledgement (defaults to `at`). */
  chainAt?: number;
  /** Included in the enumeration page when before the cutoff (default true). */
  inHistory?: boolean;
  kind?: "BUY" | "NO_TARGET" | "FAILED";
  /** Delay of its getTransaction response (virtual ms). */
  txDelayMs?: number;
  /** After the cutoff: a slot above S_c. */
  late?: boolean;
}
interface RpcRequest {
  readonly id: number;
  readonly method: string;
  readonly params: unknown[];
}
interface Scenario {
  arrivals?: Arrival[];
  /** Extra history-only records (in the page, never notified), ms after the acknowledgement. */
  historyOnly?: { n: number; chainAt: number }[];
  /** Drop notified signatures from the page. */
  omitFromPage?: number[];
  bootstrapPage?: SyntheticHistoryRecord[] | "ERROR";
  /** Replaces the enumeration page records entirely. */
  enumerationPage?: (h: Harness) => SyntheticHistoryRecord[];
  pageDelayMs?: number;
  slotStatus?: number;
  /** getBlockTime result (seconds) from the harness. */
  blockTime?: (h: Harness) => number;
  /** Absolute-time events before the client exists (ms after T0). */
  preEvents?: { at: number; fn: (h: Harness) => void }[];
  /** Events after the acknowledgement (ms after the acknowledgement). */
  events?: { at: number; fn: (h: Harness) => void }[];
  noAck?: boolean;
  acquisition?: (n: number, req: RpcRequest) => Response | undefined;
  clock?: (h: Harness) => () => number;
  over?: Partial<Record<keyof CpmmActiveWindowCompositionOptions, unknown>>;
  /** Stage 4c: answers a request before the scripted methods (undefined falls through). */
  rpc?: (req: RpcRequest, h: Harness) => Promise<Response> | Response | undefined;
  /** T3: answers a GET provider request (RugCheck or Solana Tracker); undefined is refused. */
  provider?: (url: string, h: Harness) => Promise<Response> | Response | undefined;
  runId?: string;
  root?: string;
}

type Harness = ReturnType<typeof harness>;
function harness(s: Scenario) {
  const state = { now: T0 };
  let nextTimer = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  const calls: (RpcRequest & { at: number })[] = [];
  /** T3: every GET (provider) request with its headers, and every RPC request's headers. */
  const providerCalls: { url: string; headers: Record<string, string>; at: number }[] = [];
  const rpcHeaders: Record<string, string>[] = [];
  const instances: FakeClient[] = [];
  const controller = new AbortController();
  let acquisitionCalls = 0;
  const h = {
    state,
    queue,
    calls,
    providerCalls,
    rpcHeaders,
    instances,
    root: s.root ?? freshRoot(),
    controller,
    clientAt: null as number | null,
    ackAt: null as number | null,
    cutoffBlockTime: null as number | null,
    get client(): FakeClient {
      return instances[0]!;
    },
    timers: undefined as unknown as PaperRequestSessionTimers,
    to: async (_t: number) => {
      void _t;
    },
    method: (m: string) => calls.filter((c) => c.method === m).length,
    delay: (ms: number) =>
      new Promise<void>((resolve) => {
        h.timers.setTimeout(() => resolve(), ms);
      }),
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
  const chainMs = (a: Arrival) => h.ackAt! + (a.chainAt ?? a.at);
  const slotOf = (a: Arrival) => (a.late ? S_C + 50 + a.n : SLOT + a.n);
  const btOf = (a: Arrival) => Math.floor(chainMs(a) / 1000) - 1;
  const bySig = new Map(arrivals.map((a) => [signatureOf(a.n), a]));
  const fetchFn = (async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "GET") {
      const url = String(_url);
      providerCalls.push({
        url,
        headers: { ...(init.headers as Record<string, string> | undefined) },
        at: state.now,
      });
      const answer = s.provider?.(url, h as Harness);
      if (answer !== undefined) return answer;
      throw new Error("UNSCRIPTED_PROVIDER_REQUEST");
    }
    rpcHeaders.push({ ...(init?.headers as Record<string, string> | undefined) });
    const req = JSON.parse(String(init?.body)) as RpcRequest;
    calls.push({ ...req, at: state.now });
    const reply = (text: string) => new Response(text, { status: 200 });
    const custom = s.rpc?.(req, h as Harness);
    if (custom !== undefined) return custom;
    if (req.method === "getMultipleAccounts") {
      const n = ++acquisitionCalls;
      return s.acquisition?.(n, req) ?? accountsResponse(req);
    }
    if (req.method === "getSignaturesForAddress") {
      const config = req.params[1] as Record<string, unknown>;
      if (!("minContextSlot" in config)) {
        if (s.bootstrapPage === "ERROR") {
          return reply(
            JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: "x" } }),
          );
        }
        return reply(pageResponse(req.id, s.bootstrapPage ?? [A, OLDER]));
      }
      if (s.pageDelayMs !== undefined) await h.delay(s.pageDelayMs);
      const page =
        s.enumerationPage?.(h as Harness) ??
        [
          ...arrivals
            .filter(
              (a) =>
                a.inHistory !== false &&
                !a.late &&
                !(s.omitFromPage ?? []).includes(a.n) &&
                btOf(a) <= h.cutoffBlockTime!,
            )
            .map((a) => ({
              signature: signatureOf(a.n),
              slot: slotOf(a),
              blockTime: btOf(a),
              ...(a.kind === "FAILED" ? { err: FAILED_ERR } : {}),
            })),
          ...(s.historyOnly ?? []).map((x) => ({
            signature: syntheticSignature(x.n),
            slot: SLOT + x.n,
            blockTime: Math.floor((h.ackAt! + x.chainAt) / 1000) - 1,
          })),
          A,
          OLDER,
        ].sort((x, y) => y.slot - x.slot);
      return reply(pageResponse(req.id, page));
    }
    if (req.method === "getSlot") {
      if (s.slotStatus !== undefined) return new Response("busy", { status: s.slotStatus });
      return reply(scalarResponse(req.id, S_C));
    }
    if (req.method === "getBlockTime") {
      const t = s.blockTime?.(h as Harness) ?? Math.floor(state.now / 1000) - 2;
      h.cutoffBlockTime = t;
      return reply(scalarResponse(req.id, t));
    }
    if (req.method === "getTransaction") {
      const sig = req.params[0] as string;
      const a = bySig.get(sig);
      if (a === undefined) throw new Error("UNSCRIPTED_TRANSACTION");
      if (a.txDelayMs !== undefined) await h.delay(a.txDelayMs);
      const top = a.kind === "NO_TARGET" ? [noTarget()] : [swapBuy()];
      const err = a.kind === "FAILED" ? FAILED_ERR : null;
      return reply(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: txResult(sig, slotOf(a), btOf(a), top, err),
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
  const options = () =>
    ({
      projectRoot: h.root,
      runId: s.runId ?? "aw-1",
      target: { ...TARGET },
      endpoints: { rpcUrl: RPC_URL, streamUrl: STREAM_URL },
      secrets: [SECRET],
      fetchFn,
      webSocketClientConstructor: ctor,
      clock: s.clock?.(h as Harness) ?? (() => state.now),
      timers: h.timers,
      signal: controller.signal,
      componentVersions: { ...VERSIONS },
      epoch: 1,
      subscribeRequestId: SUB_REQ,
      unsubscribeRequestId: UNSUB_REQ,
      limits: PROFILE,
      historyComponentVersions: { ...HISTORY_VERSIONS },
      ...s.over,
    }) as unknown as CpmmActiveWindowCompositionOptions;
  return Object.assign(h, { options, fetchFn, ctor, arrivals, slotOf, btOf });
}

/** Drives the client side and the clock until `pending` settles. */
async function drive<T>(h: Harness, s: Scenario, pending: Promise<T>): Promise<T> {
  let settled = false;
  void pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  const pre = [...(s.preEvents ?? [])].sort((a, b) => a.at - b.at);
  type Ev = { at: number; fn: () => void };
  let timeline: Ev[] | null = null;
  let t = h.state.now;
  const limit = T0 + 2_000_000;
  while (!settled && t < limit) {
    t += STEP;
    await h.to(t);
    while (pre.length > 0 && T0 + pre[0]!.at <= h.state.now) pre.shift()!.fn(h);
    if (h.instances.length > 0 && timeline === null) {
      const c = h.client;
      c.open();
      await h.to(h.state.now + STEP);
      timeline = [];
      if (!s.noAck) {
        c.message(ackFrame());
        h.ackAt = h.state.now;
        await flush();
        for (const a of h.arrivals) {
          timeline.push({
            at: h.ackAt + a.at,
            fn: () =>
              c.message(
                notif(signatureOf(a.n), h.slotOf(a), a.kind === "FAILED" ? FAILED_ERR : null),
              ),
          });
        }
        for (const e of s.events ?? []) timeline.push({ at: h.ackAt + e.at, fn: () => e.fn(h) });
      }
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

const results: CpmmActiveWindowCompositionResult[] = [];
const runs: { h: Harness; r: CpmmActiveWindowCompositionResult }[] = [];
async function compose(s: Scenario = {}) {
  const h = harness(s);
  const r = await drive(h, s, runCpmmActiveWindowComposition(h.options()));
  results.push(r);
  runs.push({ h, r });
  return { h, r };
}

const ACTIVE: Scenario = {
  arrivals: [
    { n: 1, at: 30_000 },
    // After the decision and the cutoff: dispatches, completes and is received after D.
    { n: 2, at: E_REL + 25_000, late: true },
  ],
};

const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const resultDir = (r: CpmmActiveWindowCompositionResult) => {
  const seal = r.resultBundle!.seal;
  if (!seal.ok) throw new Error("result not sealed");
  return seal.outDir;
};
const abs = (h: Harness, role: CpmmActiveWindowSourceRole) =>
  role.status === "PRESENT" ? path.join(h.root, ...role.relativeDir.split("/")) : undefined;
const sourcesOf = (h: Harness, r: CpmmActiveWindowCompositionResult) => {
  const out: Record<string, string> = {};
  for (const role of r.sources) {
    const d = abs(h, role);
    if (d !== undefined) out[role.role.toLowerCase()] = d;
  }
  return out;
};
const verifyResult = (
  h: Harness,
  r: CpmmActiveWindowCompositionResult,
  dir = resultDir(r),
  sources = sourcesOf(h, r),
) => verifyCpmmActiveWindowResult(dir, { sources, analysisSecrets: ANALYSIS });
const copies: string[] = [];
const copyDir = (dir: string) => {
  const d = `${dir}-copy-${copies.length + 1}`;
  cpSync(dir, d, { recursive: true });
  copies.push(d);
  return d;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>;
const readJson = (dir: string, f: string) =>
  JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Doc;
/** Rewrites one result file and reseals the result manifest's digests (a consistent forgery). */
function tamper(dir: string, file: string, edit: (d: Doc) => void): string {
  const copy = copyDir(dir);
  const d = readJson(copy, file);
  edit(d);
  const text = `${JSON.stringify(d, null, 2)}\n`;
  writeFileSync(path.join(copy, file), text);
  if (file !== CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest) {
    const m = readJson(copy, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest);
    for (const e of m.files as Doc[]) {
      if (e.path === file) {
        e.sha256 = sha(text);
        e.bytes = Buffer.byteLength(text);
      }
    }
    writeFileSync(
      path.join(copy, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest),
      `${JSON.stringify(m, null, 2)}\n`,
    );
  }
  return copy;
}
const editState = (dir: string, edit: (s: Doc) => void) =>
  tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState, (d) => edit(d.state as Doc));
const callsAfter = (h: Harness, t: number) => h.calls.filter((c) => c.at > t);
const historyCalls = (h: Harness) =>
  h.calls.filter((c) => c.method !== "getMultipleAccounts" && c.method !== "getTransaction");
const roleOf = (r: CpmmActiveWindowCompositionResult, role: string) =>
  r.sources.find((x) => x.role === role)!;
const checkOf = (r: CpmmActiveWindowCompositionResult, role: string) =>
  r.verifiedAfterCapture!.roles.find((x) => x.role === role)!;

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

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

describe("Step 7 CPMM active-window composition (contract C01–C30)", () => {
  let active: { h: Harness; r: CpmmActiveWindowCompositionResult };
  beforeAll(async () => {
    active = await compose(ACTIVE);
  });
  afterAll(() => {
    for (const d of copies.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("AW03-FB01 / AW03-COMPAT01: legacy late errors remain operational and replay the entire v1 section", async () => {
    const { h, r } = await compose({
      arrivals: [ACTIVE.arrivals![0]!, { ...ACTIVE.arrivals![1]!, kind: "FAILED" }],
    });
    expect(r).toMatchObject({
      outcome: "DECIDED_REFUSED",
      run: {
        status: "FAILED",
        firstFailure: { code: "CONNECTION_RUN_NOT_CLEAN" },
        observation: {
          report: {
            connectionRunClean: false,
            collector: {
              collectionClean: false,
              blockingFrames: 1,
              notificationsWithTransactionError: 1,
            },
          },
        },
      },
    });
    expect(r.run?.observation.report?.collector).not.toHaveProperty("operationalCollectionClean");
    const f = CPMM_ACTIVE_WINDOW_RESULT_FILES;
    const manifest = readJson(resultDir(r), f.manifest);
    expect(manifest.version).toBe(1);
    expect(manifest).not.toHaveProperty("windowSemantics");
    const sealed = readJson(resultDir(r), f.verified);
    expect(sealed.reconciliation).toMatchObject({
      status: "BLOCKED",
      blocking: ["COLLECTION_NOT_CLEAN", "LATE_RECORD", "POSITION_UNKNOWN"],
    });
    expect(sealed.reconciliation).not.toHaveProperty("postCutoffFailedTransactions");
    const replay = verifyResult(h, r);
    expect(replay).toMatchObject({ status: "VERIFIED", codes: [] });
    expect(JSON.stringify(replay.recomputed)).toBe(JSON.stringify(sealed));
    const { cpmmActiveWindowLiveExitCode } = await import("./cpmm-active-window.js");
    expect(cpmmActiveWindowLiveExitCode(r, false)).toBe(3);
    const forged = tamper(resultDir(r), f.manifest, (m) => {
      m.version = 2;
      m.windowSemantics = "WINDOW_SCOPED_FAILURES_V1";
    });
    expect(verifyResult(h, r, forged)).toMatchObject({
      status: "SOURCE_FAILED",
      codes: expect.arrayContaining(["SOURCE_WINDOW_SEMANTICS_MISMATCH"]),
    });
  });

  it("C01: a genuine active window is decided, sealed, linked and paper-only flow eligible", () => {
    const { h, r } = active;
    expect(r.firstFailure).toBeNull();
    expect(r.outcome).toBe("DECIDED_PAPER_FLOW_ELIGIBLE");
    expect(r.paperOnlyFlowEligible).toBe(true);
    expect(r.counts).toEqual({ buys: 1, sells: 0, flowRatio: 1, unit: "SWAP_EVENTS" });
    expect(r.refusals).toEqual([]);
    expect(r.run!.status).toBe("SUCCEEDED");
    expect(r.sources.map((s) => [s.role, s.status])).toEqual([
      ["ACQUISITION", "PRESENT"],
      ["BOOTSTRAP", "PRESENT"],
      ["ENUMERATION", "PRESENT"],
      ["OBSERVATION", "PRESENT"],
    ]);
    expect(r.linkedHistoryRoles).toEqual(["BOOTSTRAP", "ENUMERATION"]);
    const v = r.verifiedAfterCapture!;
    expect(v.linkage.observation).toEqual([
      { role: "BOOTSTRAP", status: "NO_OVERLAP" },
      { role: "ENUMERATION", status: "LINKED" },
    ]);
    for (const c of v.roles) {
      expect([c.role, c.integrity, c.replay]).toEqual([c.role, "VERIFIED", "REPRODUCED"]);
    }
    expect(v.decisionStateChecks!.status).toBe("CONSISTENT");
    // Attempts: 2 acquisition, 1 bootstrap, 3 enumeration (anchor on the first page), 2 tx.
    expect(h.method("getMultipleAccounts")).toBe(2);
    expect(h.method("getSignaturesForAddress")).toBe(2);
    expect(h.method("getSlot")).toBe(1);
    expect(h.method("getBlockTime")).toBe(1);
    expect(h.method("getTransaction")).toBe(2);
    const verification = r.resultBundle!.verification!;
    expect(verification.status).toBe("VERIFIED");
    expect(verification.codes).toEqual([]);
    // Each source binding equals that bundle's own manifest digest.
    const m = readJson(resultDir(r), CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest);
    expect(m.sources).toEqual(r.sources);
    expect(r.run!.acquisitionEvidence.seal).toMatchObject({
      manifestSha256: (roleOf(r, "ACQUISITION") as Doc).manifestSha256,
    });
    expect(r.run!.observationEvidence.seal).toMatchObject({
      manifestSha256: (roleOf(r, "OBSERVATION") as Doc).manifestSha256,
    });
    // No credential anywhere in the written evidence or the result.
    const scan = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) scan(p);
        else expect(readFileSync(p, "utf8").includes(SECRET), p).toBe(false);
      }
    };
    scan(h.root);
    expect(JSON.stringify(r).includes(SECRET)).toBe(false);
  });

  it("C02: D is read once, after the enumeration decided, before the freshness deadline, with the epoch open; both evaluators receive exactly D", () => {
    const { r } = active;
    const D = r.decision.decisionTimeMs!;
    const state = (r.decision as Doc).state as Doc;
    expect(r.decision.captured).toBe(true);
    expect(state.decisionTimeMs).toBe(D);
    expect(state.enumeration.decidedAtMs).toBeLessThanOrEqual(D);
    expect(D - state.enumeration.cutoff.retrievedAtMs).toBeLessThanOrEqual(15_000);
    expect(state.collectorEpoch).toMatchObject({ state: "OPEN", subscription: "ACKNOWLEDGED" });
    expect(state.readiness).toEqual({ kind: "READY", polls: 1 });
    const v = r.verifiedAfterCapture! as Doc;
    expect(v.reconciliation.timing.decisionTimeMs).toBe(D);
    expect(v.paperFlow.paperFlow.decisionTimeMs).toBe(D);
    expect(v.decisionTimeMs).toBe(D);
  });

  it("C02b: the composition never opens, stops or listens on the session beyond what a run without it does", async () => {
    const proto = PaperRequestSession.prototype;
    const spies = [vi.spyOn(proto, "open"), vi.spyOn(proto, "stop"), vi.spyOn(proto, "onStop")];
    try {
      await compose({ arrivals: [{ n: 1, at: 30_000 }] });
      const withComposition = spies.map((s) => s.mock.calls.length);
      for (const s of spies) s.mockClear();
      const h = harness({});
      const { historyComponentVersions: _v, ...runOptions } = h.options() as Doc;
      void _v;
      await drive(h, {}, runCpmmPoolObservation(runOptions as CpmmObservationRunOptions));
      expect(withComposition).toEqual(spies.map((s) => s.mock.calls.length));
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  it("C03: readiness waits for a pending in-window getTransaction, then decides and is eligible", async () => {
    // Received during the enumeration; its retrieval queues behind the page.
    const { r } = await compose({
      arrivals: [
        { n: 1, at: 30_000 },
        { n: 2, at: E_REL + 4_000, chainAt: 60_000 },
      ],
    });
    expect(r.outcome).toBe("DECIDED_PAPER_FLOW_ELIGIBLE");
    expect(r.counts).toEqual({ buys: 2, sells: 0, flowRatio: 2, unit: "SWAP_EVENTS" });
    const state = (r.decision as Doc).state as Doc;
    expect(state.readiness.kind).toBe("READY");
    expect(state.readiness.polls).toBeGreaterThan(1);
    const tx = (state.sessionEntries as Doc[]).filter((e) => e.purpose === "CPMM_GET_TRANSACTION");
    expect(
      tx.every((e) => e.completedAtMs !== null && e.completedAtMs <= state.decisionTimeMs),
    ).toBe(true);
  });

  it("C04/C28: at the freshness deadline with an in-flight in-window retrieval, D is exactly the deadline and refuses as completed after the decision", async () => {
    const { h, r } = await compose({
      // Both received during the enumeration; their retrievals queue behind the page, and the
      // second is still in flight at the freshness deadline.
      arrivals: [
        { n: 1, at: 30_000 },
        { n: 2, at: E_REL + 3_000, chainAt: 60_000 },
        { n: 3, at: E_REL + 3_100, chainAt: 60_500, txDelayMs: 9_000 },
      ],
    });
    const state = (r.decision as Doc).state as Doc;
    expect(state.readiness.kind).toBe("FRESHNESS_DEADLINE");
    expect(state.decisionTimeMs).toBe(state.enumeration.cutoff.retrievedAtMs + 15_000);
    // The in-flight entry is captured incomplete and still passes the prefix checks (C28).
    const inflight = (state.sessionEntries as Doc[]).filter((e) => e.completedAtMs === null);
    expect(inflight).toHaveLength(1);
    expect(r.verifiedAfterCapture!.decisionStateChecks!.status).toBe("CONSISTENT");
    expect(r.outcome).toBe("DECIDED_REFUSED");
    expect((r.verifiedAfterCapture! as Doc).reconciliation.blocking).toContain(
      "FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION",
    );
    expect(r.counts).toBeNull();
    expect(h.method("getTransaction")).toBe(3);
    expect(h.method("getSignaturesForAddress")).toBe(2);
  });

  it("C05: pages queued behind retrievals past the deadline: decided at the enumeration's completion, STALE_DATA, one enumeration", async () => {
    const { h, r } = await compose({
      arrivals: [
        { n: 1, at: 30_000 },
        { n: 3, at: E_REL + 2_000, chainAt: 61_000 },
        { n: 4, at: E_REL + 2_000, chainAt: 61_500 },
        { n: 5, at: E_REL + 2_000, chainAt: 62_000 },
      ],
      pageDelayMs: 6_000,
    });
    const state = (r.decision as Doc).state as Doc;
    expect(state.decisionTimeMs).toBe(state.enumeration.decidedAtMs);
    expect(state.decisionTimeMs - state.enumeration.cutoff.retrievedAtMs).toBeGreaterThan(15_000);
    expect(r.outcome).toBe("DECIDED_REFUSED");
    expect((r.verifiedAfterCapture! as Doc).reconciliation.blocking).toContain("STALE_DATA");
    expect(h.method("getSlot")).toBe(1);
    expect(h.method("getBlockTime")).toBe(1);
  });

  it("C06: a cutoff block time too early for the acknowledgement refuses as WARM_UP, with no re-enumeration", async () => {
    const { h, r } = await compose({
      arrivals: [{ n: 1, at: 30_000 }],
      blockTime: (x) => Math.floor((x.ackAt! + 40_000) / 1000),
    });
    expect(r.outcome).toBe("DECIDED_REFUSED");
    expect((r.verifiedAfterCapture! as Doc).reconciliation.blocking).toContain("WARM_UP");
    expect(h.method("getSlot")).toBe(1);
  });

  it("C07: HISTORY_ONLY and NOTIFIED_NOT_IN_HISTORY refuse, with no retrieval for the history-only signature", async () => {
    const { h, r } = await compose({
      arrivals: [{ n: 1, at: 30_000 }],
      historyOnly: [{ n: 80, chainAt: 31_000 }],
      omitFromPage: [1],
    });
    expect(r.outcome).toBe("DECIDED_REFUSED");
    const rec = (r.verifiedAfterCapture! as Doc).reconciliation;
    expect(rec.blocking).toEqual(
      expect.arrayContaining(["HISTORY_ONLY", "NOTIFIED_NOT_IN_HISTORY"]),
    );
    expect(
      h.calls.filter(
        (c) => c.method === "getTransaction" && c.params[0] === syntheticSignature(80),
      ),
    ).toEqual([]);
  });

  it("C08: a genuine quiet window, no-target transaction and failed transaction each refuse with their pending policy", async () => {
    const quiet = await compose({});
    expect(quiet.r.outcome).toBe("DECIDED_REFUSED");
    expect((quiet.r.verifiedAfterCapture! as Doc).paperFlow.refusals).toContain(
      "QUIET_WINDOW_POLICY_PENDING",
    );
    const noTarget = await compose({ arrivals: [{ n: 1, at: 30_000, kind: "NO_TARGET" }] });
    expect(noTarget.r.outcome).toBe("DECIDED_REFUSED");
    expect((noTarget.r.verifiedAfterCapture! as Doc).paperFlow.refusals).toContain(
      "POLICY_PENDING_NO_TARGET_SWAP",
    );
    const failed = await compose({ arrivals: [{ n: 1, at: 30_000, kind: "FAILED" }] });
    expect(failed.r.outcome).toBe("DECIDED_REFUSED");
    expect((failed.r.verifiedAfterCapture! as Doc).paperFlow.refusals).toContain(
      "POLICY_PENDING_FAILED_TRANSACTION",
    );
  });

  it("C09: an empty or failed bootstrap stops before the observation; acquisition and bootstrap are present and verify alone", async () => {
    for (const bootstrapPage of [[], "ERROR"] as ([] | "ERROR")[]) {
      const { h, r } = await compose({ bootstrapPage });
      expect(r.outcome).toBe("BOOTSTRAP_NOT_ANCHORED");
      expect(h.instances).toHaveLength(0);
      expect(h.calls.length).toBe(3);
      expect(r.sources.map((s) => [s.role, s.status === "PRESENT" ? "PRESENT" : s.reason])).toEqual(
        [
          ["ACQUISITION", "PRESENT"],
          ["BOOTSTRAP", "PRESENT"],
          ["ENUMERATION", "NOT_REACHED"],
          ["OBSERVATION", "NOT_REACHED"],
        ],
      );
      const b = checkOf(r, "BOOTSTRAP");
      expect([b.integrity, b.replay, b.recorded.class]).toEqual([
        "VERIFIED",
        "REPRODUCED",
        "REPLAYABLE",
      ]);
      expect(r.verifiedAfterCapture!.refusals).toContain("NOT_EVALUATED:SOURCE_ABSENT");
      const sources = sourcesOf(h, r);
      expect(Object.keys(sources).sort()).toEqual(["acquisition", "bootstrap"]);
      expect(verifyResult(h, r).status).toBe("VERIFIED");
      // An observation directory supplied for an absent role is never read.
      const wrong = verifyResult(h, r, resultDir(r), {
        ...sources,
        observation: path.join(h.root, "does-not-exist"),
      });
      expect(wrong.codes).toContain("SOURCE_ROLE_UNEXPECTED:OBSERVATION");
    }
  });

  it("C10: an enumeration without the anchor is ENUMERATION_NOT_USABLE with every role present; a 429 stops the shared session; no retry", async () => {
    const notFound = await compose({
      arrivals: [{ n: 1, at: 30_000 }],
      enumerationPage: () => [OLDER],
    });
    expect(notFound.r.outcome).toBe("ENUMERATION_NOT_USABLE");
    expect(notFound.r.sources.every((s) => s.status === "PRESENT")).toBe(true);
    const en = checkOf(notFound.r, "ENUMERATION");
    expect([en.integrity, en.replay, en.recorded.class]).toEqual([
      "VERIFIED",
      "REPRODUCED",
      "REPLAYABLE",
    ]);
    expect(notFound.r.decision.captured).toBe(false);
    expect(notFound.h.method("getSignaturesForAddress")).toBe(2);
    // A 429 stops the shared session (the accepted session's rule), so the observation ends too.
    const busy = await compose({ arrivals: [{ n: 1, at: 30_000 }], slotStatus: 429 });
    expect(busy.r.outcome).toBe("OBSERVATION_ENDED_BEFORE_DECISION");
    expect(roleOf(busy.r, "ENUMERATION").status).toBe("PRESENT");
    expect(busy.r.run!.session.stopReason).not.toBeNull();
    expect(busy.h.method("getSlot")).toBe(1);
    expect(busy.h.method("getBlockTime")).toBe(0);
    expect(busy.r.resultBundle!.verification!.status).toBe("VERIFIED");
  });

  it("C11: cancellation in each phase gives its outcome and no dispatch after it", async () => {
    const at = async (when: "acquisition" | "warm-up" | "enumeration" | "after-d") => {
      const s: Scenario = { arrivals: [{ n: 1, at: 30_000 }] };
      if (when === "acquisition") s.preEvents = [{ at: 1_000, fn: (x) => x.controller.abort() }];
      else {
        const rel =
          when === "warm-up" ? 40_000 : when === "enumeration" ? E_REL + 3_000 : E_REL + 15_000;
        s.events = [{ at: rel, fn: (x) => x.controller.abort() }];
      }
      const out = await compose(s);
      const abortedAt =
        when === "acquisition" ? T0 + 1_000 : out.h.ackAt! + (s.events![0]!.at as number);
      return { ...out, abortedAt };
    };
    const acq = await at("acquisition");
    expect(acq.r.outcome).toBe("CANCELLED_BEFORE_DECISION");
    expect(callsAfter(acq.h, acq.abortedAt)).toEqual([]);
    expect(roleOf(acq.r, "ACQUISITION").status).toBe("PRESENT");
    const warm = await at("warm-up");
    expect(warm.r.outcome).toBe("CANCELLED_BEFORE_DECISION");
    expect(historyCalls(warm.h).filter((c) => c.at > warm.abortedAt)).toEqual([]);
    expect(roleOf(warm.r, "ENUMERATION")).toMatchObject({
      status: "ABSENT",
      reason: "NOT_REACHED",
    });
    const en = await at("enumeration");
    expect(en.r.outcome).toBe("CANCELLED_BEFORE_DECISION");
    expect(callsAfter(en.h, en.abortedAt)).toEqual([]);
    expect(roleOf(en.r, "ENUMERATION").status).toBe("PRESENT");
    const after = await at("after-d");
    expect(after.r.decision.captured).toBe(true);
    expect(after.r.outcome).toBe("DECIDED_REFUSED");
    expect(after.r.refusals).toContain("RUN_NOT_SUCCEEDED");
    for (const x of [acq, warm, en, after]) {
      expect(x.r.resultBundle!.verification!.status).toBe("VERIFIED");
      expect(
        checkCpmmActiveWindowRoleTable(x.r.outcome, x.r.sources, x.r.linkedHistoryRoles),
      ).toEqual([]);
    }
    // Setup: an already-aborted signal constructs and writes nothing.
    const h = harness({});
    h.controller.abort();
    const setup = await drive(h, {}, runCpmmActiveWindowComposition(h.options()));
    expect(setup.outcome).toBe("SETUP_REFUSED");
    expect(h.calls).toEqual([]);
    expect(readdirSync(h.root)).toEqual([]);
  });

  it("C12: an owner failure before D ends the observation without a decision; after D the decision is refused", async () => {
    const noAck = await compose({ noAck: true });
    expect(noAck.r.outcome).toBe("OBSERVATION_ENDED_BEFORE_DECISION");
    expect(roleOf(noAck.r, "ENUMERATION")).toMatchObject({
      status: "ABSENT",
      reason: "NOT_REACHED",
    });
    const dropped = await compose({
      arrivals: [{ n: 1, at: 30_000 }],
      events: [{ at: 40_000, fn: (x) => x.client.drop() }],
    });
    expect(dropped.r.outcome).toBe("OBSERVATION_ENDED_BEFORE_DECISION");
    const late = await compose({
      arrivals: [{ n: 1, at: 30_000 }],
      events: [{ at: E_REL + 20_000, fn: (x) => x.client.drop() }],
    });
    expect(late.r.decision.captured).toBe(true);
    expect(late.r.outcome).toBe("DECIDED_REFUSED");
    expect(late.r.refusals).toContain("RUN_NOT_SUCCEEDED");
    for (const x of [noAck, dropped, late]) {
      expect(x.r.resultBundle!.verification!.status).toBe("VERIFIED");
    }
  });

  it("C12b: a socket dropped during the readiness wait ends the hook before any capture; no decision", async () => {
    // Two swaps received during the enumeration keep readiness waiting; the drop settles the
    // owner, whose settlement aborts the hook signal before the freshness deadline.
    const { r } = await compose({
      arrivals: [
        { n: 1, at: 30_000 },
        { n: 2, at: E_REL + 3_000, chainAt: 60_000 },
        { n: 3, at: E_REL + 3_100, chainAt: 60_500, txDelayMs: 9_000 },
      ],
      events: [{ at: E_REL + 5_500, fn: (x) => x.client.drop() }],
    });
    expect(r.decision.captured).toBe(false);
    const lifecycle = readJson(resultDir(r), CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle);
    expect(lifecycle.phases.captureRefusal).toBeNull();
    expect(lifecycle.phases.duringEnd).toBe("SIGNAL_ABORTED");
    expect(r.outcome).toBe("OBSERVATION_ENDED_BEFORE_DECISION");
    expect(r.resultBundle!.verification!.status).toBe("VERIFIED");
  });

  it("C13: the joint budget holds; existing profiles are refused unchanged before anything is constructed", async () => {
    // The proposed profile is the extended one with exactly two changes.
    const ext = JSON.parse(JSON.stringify(CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS)) as Doc;
    ext.session.lifetimeMs = 365_000;
    ext.adapter.maxTrackedSignatures = 22;
    expect(JSON.parse(JSON.stringify(PROFILE))).toEqual(ext);
    expect(CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS.session.lifetimeMs).toBe(350_000);
    expect(CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS.adapter.maxTrackedSignatures).toBe(256);
    expect(checkCpmmActiveWindowProfile(PROFILE)).toEqual([]);
    expect(checkCpmmActiveWindowProfile(CPMM_OBSERVATION_PROFILE_LIMITS)).toEqual(
      expect.arrayContaining(["PROFILE_INSUFFICIENT:OBSERVATION"]),
    );
    expect(checkCpmmActiveWindowProfile(CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS)).toEqual([
      "PROFILE_INSUFFICIENT:LIFETIME",
      "PROFILE_INSUFFICIENT:ALLOCATION",
    ]);
    for (const limits of [
      CPMM_OBSERVATION_PROFILE_LIMITS,
      CPMM_EXTENDED_OBSERVATION_PROFILE_LIMITS,
    ]) {
      const h = harness({ over: { limits } });
      const r = await drive(h, {}, runCpmmActiveWindowComposition(h.options()));
      expect(r.outcome).toBe("SETUP_REFUSED");
      expect(h.calls).toEqual([]);
      expect(h.instances).toEqual([]);
      expect(readdirSync(h.root)).toEqual([]);
    }
    // 23 distinct signatures before the enumeration: the 23rd is refused for capacity, and the
    // enumeration still has its attempts (2 + 1 + 22 + 3 = 28 of 30).
    const arrivals: Arrival[] = Array.from({ length: 23 }, (_, i) => ({
      n: i + 1,
      at: 6_000 + i * 2_600,
      inHistory: false,
    }));
    const { h, r } = await compose({ arrivals });
    expect(h.method("getTransaction")).toBe(22);
    expect(h.method("getSlot")).toBe(1);
    expect(h.method("getBlockTime")).toBe(1);
    expect(r.run!.session.httpAttempts).toBeLessThanOrEqual(30);
    expect(r.outcome).toBe("DECIDED_REFUSED");
    expect(r.paperOnlyFlowEligible).toBe(false);
  });

  it("C14: a clock fault at the decision read leaves no decision", async () => {
    let faulted = false;
    const { r } = await compose({
      arrivals: [{ n: 1, at: 30_000 }],
      clock: (x) => () => {
        if (!faulted && (new Error().stack ?? "").includes("capture")) {
          faulted = true;
          throw new Error("synthetic clock fault");
        }
        return x.state.now;
      },
    });
    expect(faulted).toBe(true);
    expect(r.decision.captured).toBe(false);
    expect(r.outcome).toBe("DECISION_NOT_CAPTURED");
    expect(r.firstFailure).toEqual({ phase: "DECISION", code: "CLOCK_FAILURE" });
  });

  it("Stage C: a genuine burst drains before D; exact queue prefix is reverified", async () => {
    const { h, r } = await compose({
      over: { limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 },
      arrivals: Array.from({ length: 8 }, (_, i) => ({ n: i + 1, at: 20_000 })),
    });
    expect(r.outcome, JSON.stringify(r.refusals)).toBe("DECIDED_PAPER_FLOW_ELIGIBLE");
    expect(r.decision.state).toMatchObject({
      version: 2,
      readiness: { kind: "READY" },
      ownerQueue: { queuedAtDecision: 0, outstandingAtDecision: 0 },
    });
    const state = r.decision.state;
    if (state?.version !== 2) throw new Error("missing queue decision");
    expect(state.ownerQueue.enqueuedAsOfDecision).toBeGreaterThan(0);
    expect(state.ownerQueue.enqueuedAsOfDecision).toBe(state.ownerQueue.dequeuedAsOfDecision);
    expect(h.method("getTransaction")).toBe(8);
    expect(r.run!.session.httpAttempts).toBeLessThanOrEqual(30);
    expect(verifyResult(h, r).status).toBe("VERIFIED");
    for (const edit of [
      (s: Doc) => {
        s.ownerQueue.transitionPrefixAsOfDecision[0].queueDepth = 99;
      },
      (s: Doc) => {
        s.ownerQueue.enqueuedAsOfDecision++;
      },
      (s: Doc) => {
        s.ownerQueue.transitionsTruncatedAtDecision = true;
      },
      (s: Doc) => {
        s.version = 1;
        delete s.ownerQueue;
      },
    ]) {
      const forged = editState(resultDir(r), edit);
      expect(verifyResult(h, r, forged).status).toBe("DECISION_STATE_INCONSISTENT");
      expect(verifyCpmmActiveWindowResult(forged, { sources: sourcesOf(h, r) }).status).toBe(
        "DECISION_STATE_INCONSISTENT",
      );
    }
  });

  it("Stage C: queued and active work at D cannot borrow post-D completions", async () => {
    const { h, r } = await compose({
      over: { limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 },
      arrivals: [
        { n: 1, at: 30_000 },
        ...Array.from({ length: 7 }, (_, i) => ({
          n: i + 2,
          at: E_REL + 3_000,
          chainAt: 60_000,
          ...(i === 0 ? { txDelayMs: 8_000 } : {}),
        })),
      ],
    });
    expect(r.decision.state).toMatchObject({
      version: 2,
      readiness: { kind: "FRESHNESS_DEADLINE" },
    });
    const state = r.decision.state;
    if (state?.version !== 2) throw new Error("missing queue decision");
    expect(state.ownerQueue.outstandingAtDecision).toBeGreaterThan(0);
    expect(state.ownerQueue.queuedAtDecision).toBeGreaterThan(0);
    expect(r).toMatchObject({
      outcome: "DECIDED_REFUSED",
      paperOnlyFlowEligible: false,
      counts: null,
      verifiedAfterCapture: {
        decisionStateChecks: {
          status: "CONSISTENT",
          failures: [],
          eligibilityBlockers: ["COMPLETED_AFTER_DECISION", "OWNER_NOT_QUIESCENT"],
        },
      },
    });
    expect(verifyResult(h, r).status).toBe("VERIFIED");
  });

  it("Stage C: work admitted synchronously by the decision clock is captured at D", async () => {
    let fired = false;
    const { r } = await compose({
      over: { limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 },
      arrivals: [
        { n: 1, at: 30_000 },
        { n: 2, at: E_REL + 25_000, late: true },
      ],
      clock: (h) => () => {
        if (!fired && (new Error().stack ?? "").includes("capture")) {
          fired = true;
          h.client.message(notif(signatureOf(2), SLOT + 2));
        }
        return h.state.now;
      },
    });
    expect(fired).toBe(true);
    expect(r.decision.state).toMatchObject({
      version: 2,
      readiness: { kind: "FRESHNESS_DEADLINE" },
      ownerQueue: { outstandingAtDecision: 1 },
    });
    expect(r.paperOnlyFlowEligible).toBe(false);
    expect(r.verifiedAfterCapture!.decisionStateChecks).toMatchObject({
      status: "CONSISTENT",
      failures: [],
      eligibilityBlockers: expect.arrayContaining(["OWNER_NOT_QUIESCENT"]),
    });
  });

  it("Stage C: overflow, expiry and cancellation cannot yield a decision", async () => {
    for (const [count, delay, cancel, cause, code] of [
      [13, 0, false, "PROCESSING_OVERFLOW", "QUEUE_FULL"],
      [8, 9_000, false, "PROCESSING_OVERFLOW", "QUEUE_WAIT_TIMEOUT"],
      [8, 9_000, true, "CANCELLED", null],
    ] as const) {
      const { r } = await compose({
        over: { limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 },
        arrivals: Array.from({ length: count }, (_, i) => ({
          n: i + 1,
          at: 20_000,
          txDelayMs: delay,
        })),
        ...(cancel ? { events: [{ at: 21_000, fn: (h: Harness) => h.controller.abort() }] } : {}),
      });
      expect(r.run!.observation.report!.terminal).toMatchObject({
        cause,
        ...(code ? { code } : {}),
      });
      expect(r.decision.captured).toBe(false);
      expect(r.paperOnlyFlowEligible).toBe(false);
    }
  });

  it("C15: only the genuine snapshot is accepted by the result sealer", () => {
    const genuine = (active.r.decision as Doc).state as object;
    expect(isCpmmActiveWindowDecisionState(genuine)).toBe(true);
    const copiesOf = [
      { ...genuine },
      JSON.parse(JSON.stringify(genuine)) as object,
      structuredClone(genuine),
      Object.freeze(JSON.parse(JSON.stringify(genuine)) as object),
      Object.assign(Object.create(Object.getPrototypeOf(genuine) as object) as object, genuine),
    ];
    for (const c of copiesOf) {
      expect(isCpmmActiveWindowDecisionState(c)).toBe(false);
      const seal = sealCpmmActiveWindowResult({
        projectRoot: freshRoot(),
        runId: "forged",
        outcome: "DECIDED_REFUSED",
        firstFailure: null,
        roles: active.r.sources,
        linkedHistoryRoles: active.r.linkedHistoryRoles,
        lifecycle: {},
        decisionState: c,
        verified: active.r.verifiedAfterCapture!,
        paperOnlyFlowEligible: false,
        counts: null,
        componentVersions: {},
        credentials: { urls: [RPC_URL, STREAM_URL], additional: [SECRET] },
      });
      expect(seal).toEqual({
        ok: false,
        code: "DECISION_STATE_PROVENANCE_UNVERIFIED",
        outDir: null,
      });
    }
  });

  it("C16: boundary-crossing changes to D or the snapshot are detected; a move inside the consistent interval is not", () => {
    const { h, r } = active;
    const dir = resultDir(r);
    const state = (r.decision as Doc).state as Doc;
    const D = state.decisionTimeMs as number;
    const L = state.sessionLedgerLength as number;
    const loaded = loadCpmmWindowReconciliationEvidence({
      observationDir: sourcesOf(h, r).observation!,
      acquisitionDir: sourcesOf(h, r).acquisition!,
      historyDirs: {
        bootstrap: sourcesOf(h, r).bootstrap!,
        enumeration: sourcesOf(h, r).enumeration!,
      },
      analysisSecrets: ANALYSIS,
    });
    const sealedWindow = loaded.observation.sessionWindow as Doc[];
    const next = sealedWindow.find((e) => e.seq === L + 1)!;
    const lastCaptured = sealedWindow.find((e) => e.seq === L)!;
    const receiptLate =
      r.verifiedAfterCapture!.decisionStateChecks!.consistentDecisionInterval.upperMs!;
    const failuresFor = (copy: string) =>
      verifyResult(h, r, copy).recomputed!.decisionStateChecks!.failures;
    const moved = (t: number) => failuresFor(editState(dir, (s) => (s.decisionTimeMs = t)));
    expect(moved(next.dispatchedAtMs + 1)).toContain("DECISION_STATE_INCONSISTENT:SESSION_BRACKET");
    expect(moved(next.completedAtMs + 1)).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_COMPLETION",
    );
    expect(moved(receiptLate + 1)).toContain("DECISION_STATE_INCONSISTENT:LEDGER_FRONTIER");
    expect(moved(lastCaptured.dispatchedAtMs - 1)).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_BRACKET",
    );
    expect(moved(state.enumeration.decidedAtMs - 1)).toContain(
      "DECISION_STATE_INCONSISTENT:ENUMERATION",
    );
    const receipt1 = (state.ledgerRecords as Doc[])[0]!.hostReceivedAtMs as number;
    expect(moved(receipt1 - 1)).toContain("DECISION_STATE_INCONSISTENT:LEDGER_FRONTIER");
    const closedAt = (loaded.observation.epochReport as Doc).closedAtMs as number;
    expect(closedAt).toBeGreaterThan(D);
    expect(moved(closedAt + 1)).toContain("DECISION_STATE_INCONSISTENT:COLLECTOR_EPOCH");
    const prefix = (edit: (s: Doc) => void) => failuresFor(editState(dir, edit));
    expect(prefix((s) => (s.sessionLedgerLength = L + 1))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    expect(prefix((s) => (s.sessionLedgerLength = L - 1))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    expect(prefix((s) => (s.sessionEntries as Doc[]).pop())).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    expect(
      prefix((s) => (s.sessionEntries as Doc[]).push({ ...(s.sessionEntries as Doc[]).at(-1) })),
    ).toContain("DECISION_STATE_INCONSISTENT:SESSION_PREFIX");
    expect(prefix((s) => ((s.sessionEntries as Doc[]).at(-1)!.httpStatus = 500))).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_COMPLETION",
    );
    expect(prefix((s) => (s.ledgerRecords as Doc[]).splice(0, 1))).toEqual(
      expect.arrayContaining([
        "DECISION_STATE_INCONSISTENT:LEDGER_FRONTIER",
        "INGESTION_NOT_OBSERVED_AT_DECISION",
      ]),
    );
    // Each forgery above is reported as a decision-state inconsistency.
    const forged = verifyResult(
      h,
      r,
      editState(dir, (s) => (s.decisionTimeMs = next.dispatchedAtMs + 1)),
    );
    expect(forged.status).toBe("DECISION_STATE_INCONSISTENT");
    // Documented limitation: D moved inside the consistent interval (by far more than 1 ms)
    // passes every check, and with the verified section rewritten too, the bundle verifies.
    const interval = r.verifiedAfterCapture!.decisionStateChecks!.consistentDecisionInterval;
    expect(interval.lowerMs).toBe(D);
    expect(interval.upperMs! - D).toBeGreaterThan(1_000);
    const inside = editState(dir, (s) => (s.decisionTimeMs = D + 1_000));
    const rv = verifyResult(h, r, inside);
    expect(rv.recomputed!.decisionStateChecks!.status).toBe("CONSISTENT");
    expect(rv.recomputed!.decisionStateChecks!.consistentDecisionInterval).toEqual(interval);
    // Not rewritten, the other recorded copies of D and the sealed verified section disagree.
    expect(rv.status).toBe("CLAIMS_INCONSISTENT");
    expect(rv.codes).toEqual(
      expect.arrayContaining(["CLAIM_MISMATCH:DECISION_TIME", "RECOMPUTATION_MISMATCH"]),
    );
    // A consistent forgery rewrites every copy (state, lifecycle and verified section); then the
    // bundle verifies. This is the documented limitation (§2.3).
    const withVerified = tamper(inside, CPMM_ACTIVE_WINDOW_RESULT_FILES.verified, (d) => {
      for (const k of Object.keys(d)) delete d[k];
      Object.assign(d, JSON.parse(JSON.stringify(rv.recomputed)));
    });
    expect(verifyResult(h, r, withVerified).codes).toEqual(["CLAIM_MISMATCH:DECISION_TIME"]);
    const rewritten = tamper(withVerified, CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle, (l) => {
      l.phases.decisionTimeMs = D + 1_000;
    });
    expect(verifyResult(h, r, rewritten).status).toBe("VERIFIED");
  });

  it("C17: runtime files carry no eligibility, the verified file no runtime field, and re-verification is byte-identical", () => {
    const { h, r } = active;
    const dir = resultDir(r);
    const lifecycle = readFileSync(
      path.join(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle),
      "utf8",
    );
    const state = readFileSync(
      path.join(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState),
      "utf8",
    );
    for (const text of [lifecycle, state]) {
      expect(text).not.toMatch(
        /paperOnlyFlowEligible|paperFlowEligibleAsOfDecision|"counts"|"buys"/,
      );
      expect(text).toContain('"provenance": "RUNTIME_OBSERVATION"');
    }
    const verified = readFileSync(path.join(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.verified), "utf8");
    expect(verified).not.toMatch(
      /attemptsByPurpose|"phases"|"httpAttempts"|verifiedAt|evaluatedAt/,
    );
    const a = verifyResult(h, r);
    const b = verifyResult(h, r);
    expect(JSON.stringify(a.recomputed)).toBe(JSON.stringify(b.recomputed));
    expect(`${JSON.stringify(a.recomputed, null, 2)}\n`).toBe(verified);
  });

  it("C18: with no composition, or composition: undefined, the run's bundles are byte-identical", async () => {
    const files = async (over: Doc) => {
      const h = harness({});
      const { historyComponentVersions: _v, ...runOptions } = h.options() as Doc;
      void _v;
      const r = await drive(
        h,
        { arrivals: [] },
        runCpmmPoolObservation({ ...(runOptions as CpmmObservationRunOptions), ...over }),
      );
      expect(r.status).toBe("SUCCEEDED");
      const out: Record<string, string> = {};
      const walk = (dir: string, rel: string): void => {
        for (const name of readdirSync(dir).sort()) {
          const p = path.join(dir, name);
          if (statSync(p).isDirectory()) walk(p, `${rel}${name}/`);
          else out[`${rel}${name}`] = sha(readFileSync(p));
        }
      };
      walk(h.root, "");
      return { out, r };
    };
    const absent = await files({});
    const undef = await files({ composition: undefined });
    expect(Object.keys(absent.out).length).toBeGreaterThan(10);
    expect(undef.out).toEqual(absent.out);
    expect(Object.keys(absent.out).some((f) => f.includes("cpmm-history"))).toBe(false);
    // Anything other than the three functions is refused before construction.
    const h = harness({});
    const { historyComponentVersions: _v, ...runOptions } = h.options() as Doc;
    void _v;
    const bad = await runCpmmPoolObservation({
      ...(runOptions as CpmmObservationRunOptions),
      composition: {
        beforeObservation: async () => "OBSERVE",
      } as unknown as CpmmObservationRunComposition,
    });
    expect(bad.firstFailure).toEqual({ stage: "SETUP", code: "OPTIONS_INVALID:COMPOSITION" });
    expect(h.calls).toEqual([]);
  });

  it("C19: static: the new modules read no environment, real clock, network or socket", () => {
    for (const file of [
      "./cpmm-active-window-composition.ts",
      "./cpmm-active-window-result-evidence.ts",
    ]) {
      const src = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
      for (const banned of [
        /\bprocess\b/,
        /\bDate\b/,
        /\bperformance\b/,
        /(?<![.\w])(setTimeout|setInterval|setImmediate)\s*\(/,
        /(?<![.\w])fetch\s*\(/,
        /\bconsole\b/,
        /\brequire\(/,
        /\bimport\(/,
        /node:(net|http|https|tls|dns|child_process|os|worker_threads)/,
        /from\s+"ws"/,
        /\bnew\s+WebSocket\b/,
        /RaydiumAmmV4|ExactPoolWindowReconciliationEvaluator/,
        /\bargv\b/,
      ]) {
        expect(code, `${file} ${String(banned)}`).not.toMatch(banned);
      }
    }
  });

  it("C20: every non-certification is literal false; only paperOnlyFlowEligible may be true; no entry, order, position or wallet", () => {
    expect(results.length).toBeGreaterThan(5);
    for (const r of results) {
      for (const v of Object.values(r.nonCertifications)) expect(v).toBe(false);
      const text = JSON.stringify(r, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v));
      expect(text).not.toMatch(
        /"(order|orders|positions|wallet|fills|trade|trades|simulatedEntry)"\s*:/i,
      );
      if (r.paperOnlyFlowEligible) expect(r.outcome).toBe("DECIDED_PAPER_FLOW_ELIGIBLE");
    }
  });

  // --- the run's bounded hooks (contract §8.3) ---------------------------------------------

  const hookRun = async (composition: CpmmObservationRunComposition, s: Scenario = {}) => {
    const h = harness(s);
    const { historyComponentVersions: _v, ...runOptions } = h.options() as Doc;
    void _v;
    const r = await drive(
      h,
      s,
      runCpmmPoolObservation({ ...(runOptions as CpmmObservationRunOptions), composition }),
    );
    return { h, r };
  };
  const inert = {
    duringObservation: async () => undefined,
    beforeObservationSeal: () => null,
  };

  it("C21: a stalled beforeObservation times out at its bound; a late settlement changes nothing and allows nothing", async () => {
    let release: (v: "OBSERVE") => void = () => undefined;
    let register: ((f: () => void) => void) | null = null;
    let startedAt = 0;
    const { h, r } = await hookRun({
      ...inert,
      beforeObservation: (ctx) => {
        register = ctx.registerExchangeObserver as never;
        startedAt = ctx.session.now();
        return new Promise((resolve) => (release = resolve));
      },
    });
    expect(r.firstFailure).toEqual({
      stage: "STAGE_BOUNDARY",
      code: "COMPOSITION_HOOK_TIMEOUT:BEFORE_OBSERVATION",
    });
    expect(h.instances).toHaveLength(0);
    expect(r.observation.started).toBe(false);
    expect(h.state.now - startedAt).toBeGreaterThanOrEqual(
      CPMM_RUN_COMPOSITION_LIMITS.beforeObservationMs,
    );
    const before = JSON.stringify(r);
    const calls = h.calls.length;
    release("OBSERVE");
    await h.to(h.state.now + 60_000);
    expect(JSON.stringify(r)).toBe(before);
    expect(h.calls.length).toBe(calls);
    expect(() => register!(() => undefined)).toThrow("COMPOSITION_REGISTRATION_REFUSED");
  });

  it("C22: rejecting, throwing, invalid, double-registering and cancelled beforeObservation hooks", async () => {
    const failed = { stage: "STAGE_BOUNDARY", code: "COMPOSITION_HOOK_FAILED:BEFORE_OBSERVATION" };
    const cases: CpmmObservationRunComposition["beforeObservation"][] = [
      () => Promise.reject(new Error("x")),
      () => {
        throw new Error("sync");
      },
      async () => "MAYBE" as never,
      async (ctx) => {
        ctx.registerExchangeObserver(() => undefined);
        ctx.registerExchangeObserver(() => undefined);
        return "OBSERVE";
      },
    ];
    for (const beforeObservation of cases) {
      const { r, h } = await hookRun({ ...inert, beforeObservation });
      expect(r.firstFailure).toEqual(failed);
      expect(h.instances).toHaveLength(0);
    }
    const stop = await hookRun({ ...inert, beforeObservation: async () => "STOP" });
    expect(stop.r.firstFailure).toEqual({ stage: "STAGE_BOUNDARY", code: "COMPOSITION_STOPPED" });
    const cancelled = await hookRun(
      { ...inert, beforeObservation: () => new Promise(() => undefined) },
      { preEvents: [{ at: 8_000, fn: (x) => x.controller.abort() }] },
    );
    expect(cancelled.r.firstFailure).toEqual({ stage: "STAGE_BOUNDARY", code: "CANCELLED" });
  });

  it("C23: a stalled duringObservation is bounded after the owner settles; late work adds no request", async () => {
    let collector: CpmmWitnessedHistoryCollector | null = null;
    let session: PaperRequestSession | null = null;
    const { h, r } = await hookRun({
      beforeObservation: async (ctx) => {
        session = ctx.session;
        collector = new CpmmWitnessedHistoryCollector({
          session: ctx.session,
          rpcUrl: RPC_URL,
          binding: { ...TARGET },
          pool: ctx.acquisition.adapted,
          acquisitionContextSlot: ctx.acquisition.poolAccountSlot,
          timers: ctx.timers,
        });
        ctx.registerExchangeObserver(collector.onExchangeComplete);
        return "OBSERVE";
      },
      duringObservation: () => new Promise(() => undefined),
      beforeObservationSeal: () => null,
    });
    expect(r.firstFailure).toEqual({
      stage: "OBSERVATION",
      code: "COMPOSITION_HOOK_TIMEOUT:DURING_OBSERVATION",
    });
    expect(r.observationEvidence.seal).toMatchObject({ ok: true });
    const length = session!.getLedgerLength();
    const late = await collector!.bootstrap();
    expect(late.requests.filter((q) => q.dispatchedSeq !== null)).toEqual([]);
    expect(session!.getLedgerLength()).toBe(length);
    expect(h.method("getSignaturesForAddress")).toBe(0);
    // The settle wait is bounded by the remaining lifetime when that is shorter.
    const short = await hookRun(
      {
        ...inert,
        beforeObservation: async () => "OBSERVE",
        duringObservation: () => new Promise(() => undefined),
      },
      {
        over: {
          limits: {
            ...PROFILE,
            session: {
              ...PROFILE.session,
              lifetimeMs: PROFILE.acquisition.durationMs + 330_000 + 1_000,
            },
          },
        },
      },
    );
    expect(short.r.firstFailure).toEqual({
      stage: "OBSERVATION",
      code: "COMPOSITION_HOOK_TIMEOUT:DURING_OBSERVATION",
    });
    // The wait ended no later than the session's own deadline: the bound was the remaining lifetime.
    const deadline = T0 + PROFILE.acquisition.durationMs + 330_000 + 1_000;
    expect(short.r.session.stopReason).not.toBeNull();
    expect(short.h.calls.every((c) => c.at <= deadline)).toBe(true);
  });

  it("C24: rejecting duringObservation, a throwing seal hook and a refused returned directory", async () => {
    const rejecting = await hookRun({
      ...inert,
      beforeObservation: async () => "OBSERVE",
      duringObservation: () => Promise.reject(new Error("x")),
    });
    expect(rejecting.r.firstFailure).toEqual({
      stage: "OBSERVATION",
      code: "COMPOSITION_HOOK_FAILED:DURING_OBSERVATION",
    });
    const throwing = await hookRun({
      ...inert,
      beforeObservation: async () => "OBSERVE",
      beforeObservationSeal: () => {
        throw new Error("seal hook");
      },
    });
    expect(throwing.r.firstFailure).toEqual({
      stage: "OBSERVATION_EVIDENCE",
      code: "COMPOSITION_HOOK_FAILED:BEFORE_OBSERVATION_SEAL",
    });
    expect(throwing.r.observationEvidence.seal).toMatchObject({ ok: true });
    expect(throwing.r.observationEvidence.verification!.historyLinkage).toBeUndefined();
    const refused = await hookRun({
      ...inert,
      beforeObservation: async () => "OBSERVE",
      beforeObservationSeal: () => ({ bootstrap: path.join(TMP, "no-such-history") }),
    });
    expect(refused.r.firstFailure?.code).toMatch(/^SEAL_FAILED:/);
    expect(refused.r.observationEvidence.seal).toMatchObject({ ok: false });
  });

  it("C25: the owner terminating during the enumeration cancels it; nothing is dispatched afterwards", async () => {
    const { h, r } = await compose({
      arrivals: [{ n: 1, at: 30_000 }],
      events: [{ at: E_REL + 3_000, fn: (x) => x.client.drop() }],
    });
    expect(r.outcome).toBe("OBSERVATION_ENDED_BEFORE_DECISION");
    expect(r.decision.captured).toBe(false);
    expect(roleOf(r, "ENUMERATION").status).toBe("PRESENT");
    expect(r.linkedHistoryRoles).toEqual(["BOOTSTRAP", "ENUMERATION"]);
    expect(h.method("getSignaturesForAddress")).toBe(1);
    expect(callsAfter(h, h.ackAt! + E_REL + 3_000)).toEqual([]);
    expect(r.resultBundle!.verification!.status).toBe("VERIFIED");
  });

  it("C26: missing, altered or swapped sources, an inconsistent role table and a contradicted absence", async () => {
    const { h, r } = active;
    const dir = resultDir(r);
    const sources = sourcesOf(h, r);
    const missing = verifyResult(h, r, dir, { ...sources, enumeration: undefined as never });
    expect(missing.codes).toContain("SOURCE_MISSING:ENUMERATION");
    expect(missing.status).toBe("SOURCE_FAILED");
    const gone = verifyResult(h, r, dir, { ...sources, bootstrap: path.join(h.root, "gone") });
    expect(gone.codes).toContain("SOURCE_MISSING:BOOTSTRAP");
    const quiet = results.find(
      (x) => x !== r && x.outcome === "DECIDED_REFUSED" && x.counts === null,
    )!;
    const other = path.join(
      path.dirname(path.dirname(path.dirname(path.dirname(resultDir(quiet))))),
      ...(roleOf(quiet, "OBSERVATION") as Doc).relativeDir.split("/"),
    );
    const swapped = verifyResult(h, r, dir, { ...sources, observation: other });
    expect(swapped.codes).toContain("SOURCE_BINDING_MISMATCH:OBSERVATION");
    const absent = tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, (m) => {
      m.sources[2] = { role: "ENUMERATION", status: "ABSENT", reason: "NOT_REACHED" };
      m.linkedHistoryRoles = [];
      m.outcome = "OBSERVATION_ENDED_BEFORE_DECISION";
      m.paperOnlyFlowEligible = false;
    });
    const { enumeration: _e, ...withoutEnumeration } = sources;
    void _e;
    const contradicted = verifyResult(h, r, absent, withoutEnumeration);
    expect(contradicted.codes).toContain("ROLE_ABSENCE_CONTRADICTED:ENUMERATION");
    const required = tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, (m) => {
      m.sources[2] = { role: "ENUMERATION", status: "ABSENT", reason: "NOT_REACHED" };
    });
    expect(verifyResult(h, r, required, withoutEnumeration).codes).toContain(
      "ROLE_TABLE_INCONSISTENT",
    );
  });

  it("C27: integrity, replay and recorded lifecycle are classified apart", async () => {
    // A deterministic acquisition refusal (wrong pool owner) is re-derived and reproduced.
    const refused = await compose({
      acquisition: (n, req) => (n === 2 ? accountsResponse(req, OTHER_PROGRAM) : undefined),
    });
    expect(refused.r.outcome).toBe("ACQUISITION_NOT_REPRODUCED");
    const acq = checkOf(refused.r, "ACQUISITION");
    expect([acq.integrity, acq.replay, acq.recorded.class]).toEqual([
      "VERIFIED",
      "REPRODUCED",
      "REPLAYABLE",
    ]);
    // A cancellation during acquisition is recorded only, unavailable to replay, and still verifies.
    const cancelled = await compose({
      preEvents: [{ at: 1_000, fn: (x) => x.controller.abort() }],
    });
    const c = checkOf(cancelled.r, "ACQUISITION");
    expect([c.integrity, c.replay, c.recorded.class]).toEqual([
      "VERIFIED",
      "UNAVAILABLE",
      "RECORDED_ONLY",
    ]);
    expect(cancelled.r.resultBundle!.verification!.status).toBe("VERIFIED");
    // An observation without analysis credentials is unavailable, never eligible.
    const { h, r } = active;
    const noCreds = computeCpmmActiveWindowVerification({
      roles: r.sources,
      linkedHistoryRoles: r.linkedHistoryRoles,
      dirs: Object.fromEntries(r.sources.map((s) => [s.role, abs(h, s)!])),
      decisionState: (r.decision as Doc).state,
      analysisSecrets: [],
    });
    const obs = noCreds.section.roles.find((x) => x.role === "OBSERVATION")!;
    // Without credentials the evaluation is not attempted at all.
    expect(noCreds.section.notEvaluated).toBe("ANALYSIS_CREDENTIALS_NOT_SUPPLIED");
    expect(noCreds.section.reconciliation).toBeNull();
    expect(obs.replay).toBe("UNAVAILABLE");
    expect(noCreds.section.paperFlowEligibleAsOfDecision).toBe(false);
    expect(verifyCpmmActiveWindowResult(resultDir(r), { sources: sourcesOf(h, r) }).status).toBe(
      "ANALYSIS_UNAVAILABLE",
    );
  });

  it("C28: a reordered or truncated sealed session window is refused by the prefix check", () => {
    const { h, r } = active;
    const s = sourcesOf(h, r);
    const loaded = JSON.parse(
      JSON.stringify(
        loadCpmmWindowReconciliationEvidence({
          observationDir: s.observation!,
          acquisitionDir: s.acquisition!,
          historyDirs: { bootstrap: s.bootstrap!, enumeration: s.enumeration! },
          analysisSecrets: ANALYSIS,
        }),
      ),
    ) as Doc;
    const state = (r.decision as Doc).state;
    const matched = (r.verifiedAfterCapture! as Doc).reconciliation.comparison.matched as string[];
    expect(checkCpmmActiveWindowDecisionState(state, loaded, matched).status).toBe("CONSISTENT");
    const reordered = JSON.parse(JSON.stringify(loaded)) as Doc;
    (reordered.observation.sessionWindow as Doc[]).reverse();
    expect(checkCpmmActiveWindowDecisionState(state, reordered, matched).failures).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
    const truncated = JSON.parse(JSON.stringify(loaded)) as Doc;
    (truncated.observation.sessionWindow as Doc[]).splice(1);
    expect(checkCpmmActiveWindowDecisionState(state, truncated, matched).failures).toContain(
      "DECISION_STATE_INCONSISTENT:SESSION_PREFIX",
    );
  });

  it("C29: a started bootstrap with zero requests is sealed and present; a usage refusal is not started", async () => {
    // Cancelled during the lane's pacing wait before the bootstrap page.
    const { h, r } = await compose({ preEvents: [{ at: 3_500, fn: (x) => x.controller.abort() }] });
    expect(r.outcome).toBe("CANCELLED_BEFORE_DECISION");
    expect(h.method("getSignaturesForAddress")).toBe(0);
    expect(roleOf(r, "BOOTSTRAP").status).toBe("PRESENT");
    const b = checkOf(r, "BOOTSTRAP");
    expect(b.integrity).toBe("VERIFIED");
    expect(b.recorded.class).toBe("RECORDED_ONLY");
    // Nothing replayable was recorded: unavailable, never a contradiction.
    expect(b.replay).toBe("UNAVAILABLE");
    expect(r.resultBundle!.verification!.status).toBe("VERIFIED");
    // A usage refusal (the second bootstrap call) has no inputs or ledger and cannot be sealed.
    const session = new PaperRequestSession({
      executionContext: "PAPER_SIMULATION",
      fetchFn: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
      limits: {
        lifetimeMs: 60_000,
        maxHttpAttempts: 30,
        requestTimeoutMs: 1_000,
        lanes: { ...PROFILE.session.lanes },
      },
      clock: () => T0,
      timers: h.timers,
      onExchangeComplete: () => undefined,
    });
    const collector = new CpmmWitnessedHistoryCollector({
      session,
      rpcUrl: RPC_URL,
      binding: { ...TARGET },
      pool: POOL,
      acquisitionContextSlot: ACCOUNT_SLOT,
      timers: h.timers,
    });
    void collector.bootstrap();
    const usage = await collector.bootstrap();
    expect(usage.outcome).toBe("OPERATION_IN_PROGRESS");
    expect([usage.inputs, usage.ledger]).toEqual([null, null]);
    const seal = sealCpmmHistoryEvidence({
      projectRoot: freshRoot(),
      bundleId: "usage",
      operation: "BOOTSTRAP",
      result: usage,
      acquisitionDir: sourcesOf(active.h, active.r).acquisition!,
      sessionLimits: {
        lifetimeMs: 60_000,
        maxHttpAttempts: 2,
        requestTimeoutMs: 1_000,
        solanaRpc: { ...PROFILE.session.lanes.SOLANA_RPC },
      },
      componentVersions: { ...HISTORY_VERSIONS },
      stopReasonAfterDecision: null,
      credentials: { urls: [RPC_URL], additional: [SECRET] },
    });
    expect(seal).toMatchObject({ ok: false, code: "USAGE_REFUSAL" });
    session.stop("TEST_DONE");
  });

  it("C30: a throwing seal hook after a decision leaves a truthful, verified, unlinked refusal that cannot be upgraded", async () => {
    const { h, r } = await compose({
      ...ACTIVE,
      over: {
        testSeams: {
          beforeObservationSeal: () => {
            throw new Error("seal hook");
          },
        },
      },
    });
    expect(r.decision.captured).toBe(true);
    expect(r.sources.every((s) => s.status === "PRESENT")).toBe(true);
    expect(r.linkedHistoryRoles).toEqual([]);
    expect(r.run!.observationEvidence.verification!.historyLinkage).toBeUndefined();
    expect(r.outcome).toBe("DECIDED_REFUSED");
    expect(r.refusals).toContain("NOT_EVALUATED:OBSERVATION_NOT_LINKED");
    expect(r.paperOnlyFlowEligible).toBe(false);
    expect(r.counts).toBeNull();
    expect(verifyResult(h, r).status).toBe("VERIFIED");
    const upgraded = tamper(resultDir(r), CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, (m) => {
      m.outcome = "DECIDED_PAPER_FLOW_ELIGIBLE";
      m.paperOnlyFlowEligible = true;
    });
    expect(verifyResult(h, r, upgraded).codes).toContain("ROLE_TABLE_INCONSISTENT");
    expect(existsSync(resultDir(r))).toBe(true);
    expect(CPMM_ACTIVE_WINDOW_CONSTANTS.decisionPollMs).toBe(100);
  });

  // --- review of 2414c8f: claims bound to evidence; sources checked without credentials --------

  it("C31: result claims are bound to the verified evidence (counts, non-certifications, decision-time copies)", () => {
    const { h, r } = active;
    const dir = resultDir(r);
    const check = (copy: string) => verifyResult(h, r, copy);
    // Controls: genuine eligible, refused and partial results verify.
    expect(check(dir).status).toBe("VERIFIED");
    const refused = runs.find((x) => x.r.outcome === "DECIDED_REFUSED" && x.r.counts === null)!;
    expect(verifyResult(refused.h, refused.r).status).toBe("VERIFIED");
    const partial = runs.find((x) => x.r.outcome === "BOOTSTRAP_NOT_ANCHORED")!;
    expect(verifyResult(partial.h, partial.r).status).toBe("VERIFIED");
    // Eligible counts must equal the recomputation exactly.
    const counts = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, (m) => {
        m.counts = { buys: 999, sells: 888, flowRatio: 123, unit: "SWAP_EVENTS" };
      }),
    );
    expect(counts.status).not.toBe("VERIFIED");
    expect(counts.codes).toContain("CLAIM_MISMATCH:COUNTS");
    expect(counts.recomputed!.counts).toEqual({
      buys: 1,
      sells: 0,
      flowRatio: 1,
      unit: "SWAP_EVENTS",
    });
    // Both copies forged consistently still fail against the recomputation.
    const forged = { buys: 2, sells: 0, flowRatio: 2, unit: "SWAP_EVENTS" };
    const both = check(
      tamper(
        tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, (m) => (m.counts = forged)),
        CPMM_ACTIVE_WINDOW_RESULT_FILES.verified,
        (v) => (v.counts = forged),
      ),
    );
    expect(both.status).not.toBe("VERIFIED");
    expect(both.codes).toContain("CLAIM_MISMATCH:COUNTS");
    // Refused counts must be null.
    const refusedCounts = verifyResult(
      refused.h,
      refused.r,
      tamper(resultDir(refused.r), CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, (m) => {
        m.counts = { buys: 1, sells: 0, flowRatio: 1, unit: "SWAP_EVENTS" };
      }),
    );
    expect(refusedCounts.status).not.toBe("VERIFIED");
    expect(refusedCounts.codes).toContain("CLAIM_MISMATCH:COUNTS");
    // Non-certifications keep their exact literal false values.
    const certified = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, (m) => {
        for (const k of Object.keys(m.nonCertifications as Doc)) m.nonCertifications[k] = true;
      }),
    );
    expect(certified.status).toBe("INTEGRITY_FAILED");
    expect(certified.codes).toContain("SCHEMA_INVALID:MANIFEST:nonCertifications");
    const dropped = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, (m) => {
        delete m.nonCertifications.admissionEligible;
      }),
    );
    expect(dropped.codes).toContain("SCHEMA_INVALID:MANIFEST:nonCertifications");
    // Every recorded copy of the decision time must agree.
    const lifecycleTime = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle, (l) => {
        l.phases.decisionTimeMs += 999_999_999;
      }),
    );
    expect(lifecycleTime.status).not.toBe("VERIFIED");
    expect(lifecycleTime.codes).toContain("CLAIM_MISMATCH:DECISION_TIME");
    const verifiedTime = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.verified, (v) => {
        v.decisionTimeMs += 1;
      }),
    );
    expect(verifiedTime.codes).toContain("CLAIM_MISMATCH:DECISION_TIME");
    // Cross-document copies of the outcome, the role table and the links must agree.
    const outcome = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle, (l) => {
        l.outcome = "DECIDED_REFUSED";
      }),
    );
    expect(outcome.codes).toContain("CLAIM_MISMATCH:OUTCOME");
    const sources = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle, (l) => {
        l.linkedHistoryRoles = ["ENUMERATION"];
      }),
    );
    expect(sources.codes).toContain("CLAIM_MISMATCH:LINKED_HISTORY_ROLES");
    // Schemas: unknown keys and wrong kinds are refused.
    const extra = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest, (m) => {
        m.qualificationEligible = true;
      }),
    );
    expect(extra.codes).toContain("SCHEMA_INVALID:MANIFEST:keys");
    const kind = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.decisionState, (d) => {
        d.provenance = "VERIFIED_AFTER_CAPTURE";
      }),
    );
    expect(kind.codes).toContain("SCHEMA_INVALID:DECISION_STATE:provenance");
    const eligibleFlag = check(
      tamper(dir, CPMM_ACTIVE_WINDOW_RESULT_FILES.verified, (v) => {
        v.counts = null;
      }),
    );
    expect(eligibleFlag.codes).toContain("CLAIM_MISMATCH:COUNTS");
  });

  it("C32: available sources are checked without analysis credentials; only the analysis is limited", () => {
    const { h, r } = active;
    const dir = resultDir(r);
    const sources = sourcesOf(h, r);
    const noCreds = (s: Record<string, string>) =>
      verifyCpmmActiveWindowResult(dir, { sources: s });
    // Control: genuine sources, no credentials: limited, nothing else.
    const control = noCreds(sources);
    expect(control.status).toBe("ANALYSIS_UNAVAILABLE");
    expect(control.codes).toEqual(["ANALYSIS_CREDENTIALS_NOT_SUPPLIED"]);
    // A nonexistent absolute directory for a present role.
    const missing = noCreds({ ...sources, acquisition: path.join(TMP, "no-such-acquisition") });
    expect(missing.status).toBe("SOURCE_FAILED");
    expect(missing.codes).toContain("SOURCE_MISSING:ACQUISITION");
    // A swapped source (another run's observation).
    const quiet = runs.find((x) => x.r !== r && x.r.sources.every((s) => s.status === "PRESENT"))!;
    const swapped = noCreds({ ...sources, observation: sourcesOf(quiet.h, quiet.r).observation! });
    expect(swapped.status).toBe("SOURCE_FAILED");
    expect(swapped.codes).toContain("SOURCE_BINDING_MISMATCH:OBSERVATION");
    // An altered source file under an unchanged manifest.
    const altered = copyDir(sources.enumeration!);
    const op = path.join(altered, "operation.json");
    const before = readFileSync(op, "utf8");
    writeFileSync(op, `${before} `);
    expect(readFileSync(op, "utf8")).not.toBe(before);
    const alteredResult = noCreds({ ...sources, enumeration: altered });
    expect(alteredResult.status).toBe("SOURCE_FAILED");
    expect(alteredResult.codes).toContain("SOURCE_INTEGRITY_FAILED:ENUMERATION");
    // A dependency broken by a swapped bootstrap shows in the dependent role. (Another full run's
    // bootstrap is byte-identical here, same page and clock, so C09's empty page is used.)
    const empty = runs.find((x) => x.r.outcome === "BOOTSTRAP_NOT_ANCHORED")!;
    const otherBootstrap = sourcesOf(empty.h, empty.r).bootstrap!;
    expect(readFileSync(path.join(otherBootstrap, "history-manifest.json"), "utf8")).not.toBe(
      readFileSync(path.join(sources.bootstrap!, "history-manifest.json"), "utf8"),
    );
    const dep = noCreds({ ...sources, bootstrap: otherBootstrap });
    expect(dep.status).toBe("SOURCE_FAILED");
    expect(dep.codes).toEqual(
      expect.arrayContaining([
        "SOURCE_BINDING_MISMATCH:BOOTSTRAP",
        "ROLE_INTEGRITY_FAILED:ENUMERATION",
      ]),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Stage 4c: V3 security retrieval (contract
// docs/research-planning/cpmm-security-retrieval-budget-step7-stage4c-contract.md, §13)
// ---------------------------------------------------------------------------------------------

const SECURITY_VERSIONS = {
  lpEvidence: "1111111",
  securityContext: "2222222",
  acceptedSecurityContext: "3333333",
  mintParser: "4444444",
  poolStateAdapter: "5555555",
  requestSession: "6666666",
  sanitizer: "7777777",
  securityEvidence: "8888888",
};
const V3_OVER = {
  limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3,
  windowSemantics: CPMM_WINDOW_SCOPED_FAILURES,
  securityRetrieval: { componentVersions: { ...SECURITY_VERSIONS } },
};
interface SecurityScript {
  /** Virtual-ms delay before the response (null: never answered; the session's timeout ends it). */
  lpDelayMs?: number | null;
  mintDelayMs?: number | null;
  mintResponse?: (req: RpcRequest) => Response;
  /** The LP batch's context slot (`null`: no `context.slot`); default S_C + 10. */
  lpSlot?: number | null;
  /** The LP mint decimals the pool records; default 9 (the LP mint account's). */
  lpPoolDecimals?: number;
}
let LP_MINT = "";
function lpMintAccountBytes(supply: bigint): Buffer {
  const bytes = Buffer.alloc(82);
  bytes.set([1, 0, 0, 0], 0);
  bytes.set(new PublicKey(RAYDIUM_CPMM_AUTHORITY).toBytes(), 4);
  bytes.writeBigUInt64LE(supply, 36);
  bytes[44] = 9;
  bytes[45] = 1;
  return bytes;
}
/** [SYNTHETIC] the LP batch: the pool (with the derived LP mint), both vaults and the LP mint. */
function securityLpResponse(
  req: RpcRequest,
  slot: number | null = S_C + 10,
  lpPoolDecimals = 9,
): Response {
  const pool = createAuthoritativeRaydiumCpmmBuffer({
    authBump: CANONICAL_CPMM_AUTH_BUMP,
    token0MintBase58: CANDIDATE,
    token1MintBase58: WSOL_MINT,
    mint0Decimals: 6,
    mint1Decimals: 9,
    status: 0,
    creatorFeeOn: 0,
    enableCreatorFee: false,
    lpMintBase58: LP_MINT,
    lpMintDecimals: lpPoolDecimals,
    lpSupply: 1_000_100n,
  });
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
      context: slot === null ? {} : { slot },
      value: [
        account(pool, RAYDIUM_CPMM_PROGRAM_ID),
        account(ACCOUNTS[1]!.data, SPL_TOKEN_PROGRAM_ID),
        account(ACCOUNTS[2]!.data, SPL_TOKEN_PROGRAM_ID),
        account(lpMintAccountBytes(50_000n), SPL_TOKEN_PROGRAM_ID),
      ],
    },
  });
}
const securityRpc =
  (o: SecurityScript = {}) =>
  (req: RpcRequest, h: Harness): Promise<Response> | Response | undefined => {
    const answer = async (delay: number | null | undefined, make: () => Response) => {
      if (delay === null) return new Promise<Response>(() => undefined);
      if (delay !== undefined && delay > 0) await h.delay(delay);
      return make();
    };
    const keys = req.params[0];
    if (req.method === "getMultipleAccounts" && Array.isArray(keys) && keys.length === 4) {
      return answer(o.lpDelayMs, () =>
        securityLpResponse(req, o.lpSlot === undefined ? S_C + 10 : o.lpSlot, o.lpPoolDecimals),
      );
    }
    if (req.method === "getAccountInfo") {
      return answer(
        o.mintDelayMs,
        o.mintResponse === undefined
          ? () => Response.json({ ...syntheticMintAccountResponse({ slot: S_C + 20 }), id: req.id })
          : () => o.mintResponse!(req),
      );
    }
    return undefined;
  };
const v3 = (extra: Scenario = {}, script: SecurityScript = {}): Scenario => ({
  ...ACTIVE,
  rpc: securityRpc(script),
  ...extra,
  over: { ...V3_OVER, ...extra.over },
});
const lifecycleOf = (r: CpmmActiveWindowCompositionResult) =>
  readJson(resultDir(r), CPMM_ACTIVE_WINDOW_RESULT_FILES.lifecycle);
const securityDirOf = (h: Harness, r: CpmmActiveWindowCompositionResult) =>
  r.security?.status === "PRESENT"
    ? path.join(h.root, ...r.security.relativeDir.split("/"))
    : undefined;
const verifyV3 = (h: Harness, r: CpmmActiveWindowCompositionResult, dir = resultDir(r)) => {
  const securityDir = securityDirOf(h, r);
  return verifyCpmmActiveWindowResultWithSecurity(dir, {
    sources: sourcesOf(h, r),
    analysisSecrets: ANALYSIS,
    ...(securityDir === undefined ? {} : { securityDir }),
  });
};

describe("Stage 4c: V3 security retrieval in the composition (S, W, F, E, V)", () => {
  beforeAll(async () => {
    const [pda] = await PublicKey.findProgramAddress(
      [Buffer.from(CPMM_LP_MINT_SEED_PINNED), new PublicKey(FIXTURE_CPMM_POOL_ADDRESS).toBytes()],
      new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
    );
    LP_MINT = pda.toBase58();
  });

  /** The Stage 4b bundle's verified ledger and scoped result. */
  const bundleOf = async (h: Harness, r: CpmmActiveWindowCompositionResult) => {
    const dir = securityDirOf(h, r);
    if (dir === undefined) throw new Error("no security bundle");
    return verifyCpmmSecurityEvidenceForBinding(dir);
  };
  const owned = (ledger: { entries: readonly object[] } | null, c: string) =>
    (ledger?.entries as readonly Doc[] | undefined)?.find(
      (e) => e.ownership === "OWNED" && e.purpose === (CPMM_SECURITY_PURPOSES as Doc)[c],
    ) as Doc | undefined;
  const R_OF = (r: CpmmActiveWindowCompositionResult) =>
    r.decision.state!.enumeration.cutoff as unknown as { retrievedAtMs: number; slot: number };

  let genuine: { h: Harness; r: CpmmActiveWindowCompositionResult };
  beforeAll(async () => {
    genuine = await compose(v3());
  });

  it("P01: V3 passes the check with two more reserved attempts; V1 and V2 checks are unchanged", () => {
    const V3 = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3;
    expect(checkCpmmActiveWindowProfile(V3, true)).toEqual([]);
    expect(V3.session.maxHttpAttempts).toBe(32);
    expect(V3.session.lanes.SOLANA_RPC.maxAttempts).toBe(32);
    const short = {
      ...V3,
      session: {
        ...V3.session,
        maxHttpAttempts: 31,
        lanes: {
          ...V3.session.lanes,
          SOLANA_RPC: { ...V3.session.lanes.SOLANA_RPC, maxAttempts: 31 },
        },
      },
    };
    expect(checkCpmmActiveWindowProfile(short, true)).toEqual(["PROFILE_INSUFFICIENT:ALLOCATION"]);
    expect(
      checkCpmmActiveWindowProfile(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2, true),
    ).toEqual(["PROFILE_INSUFFICIENT:ALLOCATION"]);
    expect(checkCpmmActiveWindowProfile(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2)).toEqual([]);
    expect(checkCpmmActiveWindowProfile(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1)).toEqual([]);
  });

  it("V3 setup: explicit selection only, its own limits and window semantics, fixed versions, no existing output", async () => {
    const refused = async (over: Record<string, unknown>, root?: string) => {
      const { h, r } = await compose({ ...ACTIVE, over, ...(root === undefined ? {} : { root }) });
      expect(r.outcome).toBe("SETUP_REFUSED");
      expect(h.calls).toHaveLength(0);
      return r.firstFailure?.code;
    };
    expect(await refused({ limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3 })).toBe(
      "PROFILE_V3_REQUIRES_SECURITY_RETRIEVAL",
    );
    expect(
      await refused({ ...V3_OVER, limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 }),
    ).toBe("SECURITY_REQUIRES_PROFILE_V3");
    expect(await refused({ ...V3_OVER, windowSemantics: undefined })).toBe(
      "SECURITY_REQUIRES_WINDOW_SEMANTICS",
    );
    for (const componentVersions of [
      { ...SECURITY_VERSIONS, securityEvidence: "HEAD" },
      { ...SECURITY_VERSIONS, extra: "1234567" },
      Object.fromEntries(Object.entries(SECURITY_VERSIONS).filter(([k]) => k !== "sanitizer")),
    ]) {
      expect(await refused({ ...V3_OVER, securityRetrieval: { componentVersions } })).toBe(
        "SECURITY_COMPONENT_VERSIONS_INVALID",
      );
    }
    const root = freshRoot();
    mkdirSync(path.join(root, "data", "research", "cpmm-security", "aw-1-security"), {
      recursive: true,
    });
    expect(await refused(V3_OVER, root)).toBe("OUTPUT_EXISTS:SECURITY");
  });

  it("S01/S02/W01: both calls after the enumeration returns, LP first, at or after R, before the first readiness poll; snapshot after both settle", async () => {
    const { h, r } = genuine;
    expect(r.outcome, JSON.stringify(r.refusals)).toBe("DECIDED_PAPER_FLOW_ELIGIBLE");
    expect(r.security).toMatchObject({
      role: "SECURITY",
      status: "PRESENT",
      bundleId: "aw-1-security",
      relativeDir: "data/research/cpmm-security/aw-1-security",
      profileLabel: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL,
    });
    const order = h.calls.map((c) => c.method);
    const lpAt = h.calls.findIndex(
      (c) =>
        c.method === "getMultipleAccounts" &&
        c.params[0] instanceof Array &&
        (c.params[0] as unknown[]).length === 4,
    );
    const mintAt = order.indexOf("getAccountInfo");
    const lastPage = order.lastIndexOf("getSignaturesForAddress");
    expect(lpAt).toBeGreaterThan(lastPage);
    expect(mintAt).toBe(lpAt + 1);
    const R = R_OF(r).retrievedAtMs;
    const { ledger, verification } = await bundleOf(h, r);
    expect(verification.integrity.status).toBe("VERIFIED");
    const lp = owned(ledger, "LP_BATCH")!;
    const mint = owned(ledger, "MINT_ACCOUNT")!;
    expect(lp.dispatchedAtMs).toBeGreaterThanOrEqual(R);
    expect(mint.dispatchedAtMs).toBeGreaterThanOrEqual(lp.dispatchedAtMs);
    expect(lp.seq).toBeLessThan(mint.seq);
    expect(r.decision.state!.enumeration.decidedAtMs as number).toBeLessThanOrEqual(
      lp.dispatchedAtMs,
    );
    // Explicit, caller-assigned ids: the ledger and the body carry the same id.
    expect(h.calls[lpAt]!.id).toBe(lp.jsonRpcId);
    expect(h.calls[mintAt]!.id).toBe(mint.jsonRpcId);
    expect(new Set(h.calls.map((c) => c.id)).size).toBe(h.calls.length);
    expect(h.calls[lpAt]!.params).toEqual([
      [FIXTURE_CPMM_POOL_ADDRESS, POOL.baseVaultAddress, POOL.quoteVaultAddress, LP_MINT],
      { commitment: "confirmed", encoding: "base64", minContextSlot: R_OF(r).slot },
    ]);
    expect(h.calls[mintAt]!.params).toEqual([
      CANDIDATE,
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]);
    // Readiness waited for both tracked requests: D is at or after the mint completion.
    const D = r.decision.decisionTimeMs!;
    expect(r.decision.state!.readiness.kind).toBe("READY");
    expect(D).toBeGreaterThanOrEqual(mint.completedAtMs);
    const lc = lifecycleOf(r);
    expect(lc.profile.label).toBe(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL);
    expect(lc.security).toMatchObject({
      role: r.security,
      floor: R_OF(r).slot,
      lpRequest: "DERIVED",
      settleWait: { boundMs: 2_000, waited: false, boundReached: false },
      observerFailures: [],
      evaluation: {
        attempted: true,
        status: "EVALUATED",
        preconditions: { lpRequestIdentity: "MATCHES", mintRequestIdentity: "MATCHES" },
      },
      requests: {
        LP_BATCH: { called: true, settled: true, dispatched: true, seq: lp.seq, refusal: null },
        MINT_ACCOUNT: {
          called: true,
          settled: true,
          dispatched: true,
          seq: mint.seq,
          refusal: null,
        },
      },
    });
    // Stage 4a at the recorded D: both components fresh and complete.
    expect(verification.scoped.lp?.code ?? null).not.toBe("COMPLETED_AFTER_DECISION");
    expect(verification.scoped.mintAuthority).toMatchObject({ passed: true });
    expect(verification.scoped.lpAndAuthoritiesSatisfied).toBe(true);
    expect(verification.scoped.securityRequirementsComplete).toBe(false);
    expect(verification.sealedClaims).toBeTruthy();
    // V1 and V2 runs make no security request and carry no security field.
    const v2 = await compose({
      ...ACTIVE,
      over: { limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 },
    });
    for (const run of [v2]) {
      expect(run.h.method("getAccountInfo")).toBe(0);
      expect(run.h.calls.filter((c) => c.method === "getMultipleAccounts")).toHaveLength(2);
      expect(run.r).not.toHaveProperty("security");
      expect(lifecycleOf(run.r)).not.toHaveProperty("security");
      expect(readJson(resultDir(run.r), CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest).version).toBe(1);
    }
    // F02: V3's readiness waits for the tracked requests, so its D is later than V2's, never past F.
    expect(D).toBeGreaterThan(v2.r.decision.decisionTimeMs!);
    expect(D).toBeLessThanOrEqual(R + CPMM_ACTIVE_WINDOW_CONSTANTS.maxDecisionAgeMs);
    expect(v2.r.verifiedAfterCapture!.counts).toEqual(r.verifiedAfterCapture!.counts);
  });

  it("L01/L02: each ledger projection comes from its verifier's own verified read, is additive, and is null when integrity fails", async () => {
    const { h, r } = genuine;
    const src = sourcesOf(h, r);
    const base = {
      acquisitionDir: src.acquisition!,
      historyDirs: { bootstrap: src.bootstrap!, enumeration: src.enumeration! },
      analysisSecrets: ANALYSIS,
    };
    const plain = verifyCpmmObservationEvidence(src.observation!, base);
    const exposed = verifyCpmmObservationEvidence(src.observation!, {
      ...base,
      exposeSessionLedger: true,
    });
    expect(plain).not.toHaveProperty("sessionLedger");
    const { sessionLedger, ...rest } = exposed;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(plain));
    const sealedWindow = readJson(src.observation!, CPMM_EVIDENCE_FILES.sessionLedger);
    expect(sessionLedger).toEqual({
      start: sealedWindow.start,
      endLength: sealedWindow.endLength.value,
      entries: sealedWindow.window.value,
    });
    expect(sessionLedger!.entries.map((e) => e.seq)).toEqual(
      Array.from(
        { length: sessionLedger!.endLength - sessionLedger!.start },
        (_, i) => sessionLedger!.start + 1 + i,
      ),
    );
    const bundle = await bundleOf(h, r);
    expect(bundle.ledger!.endLength).toBe(sessionLedger!.endLength);
    expect(bundle.ledger!.entries.map((e) => e.seq)).toEqual(
      Array.from({ length: bundle.ledger!.endLength }, (_, i) => i + 1),
    );
    expect(bundle.sessionLanes).toEqual(
      Object.fromEntries(
        Object.entries(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3.session.lanes).map(
          ([k, v]) => [k, { pacingMs: v.pacingMs, maxResponseBytes: v.maxResponseBytes }],
        ),
      ),
    );
    // A sealed window changed after sealing fails integrity: no projection.
    const copy = copyDir(src.observation!);
    const file = path.join(copy, CPMM_EVIDENCE_FILES.sessionLedger);
    writeFileSync(file, readFileSync(file, "utf8").replace('"seq": 1', '"seq": 1 '));
    const broken = verifyCpmmObservationEvidence(copy, { ...base, exposeSessionLedger: true });
    expect(broken.integrity.ok).toBe(false);
    expect(broken.sessionLedger).toBeNull();
  });

  it("V01: the sync verifier returns SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION; the async one VERIFIED; a missing security directory is a missing source", async () => {
    const { h, r } = genuine;
    const manifest = readJson(resultDir(r), CPMM_ACTIVE_WINDOW_RESULT_FILES.manifest);
    expect(manifest.version).toBe(3);
    expect(manifest.security).toEqual(r.security);
    expect(r.resultBundle!.verification).toMatchObject({ status: "VERIFIED", codes: [] });
    const sync = verifyResult(h, r);
    expect(sync.status).toBe("SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION");
    const full = await verifyV3(h, r);
    expect(full).toMatchObject({ status: "VERIFIED", codes: [] });
    expect(full.security).toMatchObject({ status: "VERIFIED", findings: [] });
    expect(full.security?.ledgerAgreement).toMatchObject({ status: "AGREES", findings: [] });
    const missing = await verifyCpmmActiveWindowResultWithSecurity(resultDir(r), {
      sources: sourcesOf(h, r),
      analysisSecrets: ANALYSIS,
    });
    expect(missing.status).toBe("SOURCE_FAILED");
    expect(missing.codes).toContain("SOURCE_MISSING:SECURITY");
    // Another role failing keeps its own status, synchronously and asynchronously.
    const noObservation = Object.fromEntries(
      Object.entries(sourcesOf(h, r)).filter(([k]) => k !== "observation"),
    );
    const other = verifyResult(h, r, resultDir(r), noObservation);
    expect(other.status).not.toBe("SECURITY_ROLE_REQUIRES_ASYNC_VERIFICATION");
    expect(other.status).not.toBe("VERIFIED");
    const otherAsync = await verifyCpmmActiveWindowResultWithSecurity(resultDir(r), {
      sources: noObservation,
      analysisSecrets: ANALYSIS,
      securityDir: securityDirOf(h, r)!,
    });
    expect(otherAsync.status).not.toBe("VERIFIED");
  });

  it("V02/V04: a changed profile limit, label or digest, or a role digest that differs from the bundle, fails the security role only", async () => {
    const { h, r } = genuine;
    const f = CPMM_ACTIVE_WINDOW_RESULT_FILES;
    const securityDir = securityDirOf(h, r)!;
    const check = async (dir: string) =>
      verifyCpmmActiveWindowResultWithSecurity(dir, {
        sources: sourcesOf(h, r),
        analysisSecrets: ANALYSIS,
        securityDir,
      });
    for (const [edit, finding] of [
      [(l: Doc) => (l.profile.limits.session.maxHttpAttempts = 33), "PROFILE_LIMITS"],
      [(l: Doc) => (l.profile.limits.session.lanes.SOLANA_RPC.maxAttempts = 33), "PROFILE_LIMITS"],
      [(l: Doc) => (l.profile.limits.session.lanes.SOLANA_RPC.pacingMs = 2_000), "PROFILE_LIMITS"],
      [(l: Doc) => (l.profile.limits.session.requestTimeoutMs = 9_000), "PROFILE_LIMITS"],
      [
        (l: Doc) => (l.profile.label = "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2"),
        "PROFILE_LABEL",
      ],
    ] as const) {
      const forged = tamper(resultDir(r), f.lifecycle, edit as (d: Doc) => void);
      const out = await check(forged);
      expect(out.status, finding).toBe("SOURCE_FAILED");
      expect(out.codes).toContain(`SECURITY_ROLE:${finding}`);
    }
    // The role's digests, changed consistently in the manifest and the lifecycle.
    for (const [field, finding] of [
      ["profileSha256", "PROFILE_DIGEST"],
      ["sessionLanesSha256", "SESSION_LANES_DIGEST"],
      ["manifestSha256", "SOURCE_BINDING_MISMATCH"],
    ] as const) {
      const once = tamper(resultDir(r), f.manifest, (m) => (m.security[field] = "0".repeat(64)));
      const twice = tamper(once, f.lifecycle, (l) => (l.security.role[field] = "0".repeat(64)));
      const out = await check(twice);
      expect(out.status, field).toBe("SOURCE_FAILED");
      expect(out.codes).toContain(`SECURITY_ROLE:${finding}`);
    }
  });

  it("V05: an ABSENT security role still binds the V3 profile; a wrong label or wrong limits each fail, and the genuine absent-role result verifies as a flow result", async () => {
    const { h, r } = await compose(
      v3({
        over: {
          ...V3_OVER,
          testSeams: { holdSecurityRequest: (c: string) => c === "MINT_ACCOUNT" },
        },
      }),
    );
    expect(r.security?.status).toBe("ABSENT");
    const lc = lifecycleOf(r);
    expect(lc.profile.label).toBe(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3_LABEL);
    expect(lc.profile.limits).toEqual(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3);
    // The control: valid V3 metadata, the role absent, the flow result verified.
    const control = await verifyV3(h, r);
    expect(control).toMatchObject({ status: "VERIFIED", codes: [], outcome: r.outcome });
    expect(control.security).toMatchObject({
      status: "ABSENT",
      findings: ["SECURITY_CALL_UNRESOLVED:MINT_ACCOUNT"],
    });
    const f = CPMM_ACTIVE_WINDOW_RESULT_FILES;
    for (const [edit, finding] of [
      [
        (l: Doc) => (l.profile.label = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2_LABEL),
        "PROFILE_LABEL",
      ],
      [
        (l: Doc) => (l.profile.label = "PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V9"),
        "PROFILE_LABEL",
      ],
      [(l: Doc) => (l.profile.limits.session.maxHttpAttempts = 33), "PROFILE_LIMITS"],
      [(l: Doc) => (l.profile.limits.session.lanes.RUGCHECK.maxAttempts = 1), "PROFILE_LIMITS"],
      [
        (l: Doc) =>
          (l.profile.limits = structuredClone(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2)),
        "PROFILE_LIMITS",
      ],
    ] as const) {
      const forged = tamper(resultDir(r), f.lifecycle, edit as (d: Doc) => void);
      const out = await verifyCpmmActiveWindowResultWithSecurity(forged, {
        sources: sourcesOf(h, r),
        analysisSecrets: ANALYSIS,
      });
      expect(out.status, finding).toBe("SOURCE_FAILED");
      expect(out.codes).toEqual([`SECURITY_ROLE:${finding}`]);
      expect(out.security).toMatchObject({ status: "FAILED", findings: [finding] });
      // The flow result itself is unchanged.
      expect(out.outcome).toBe(control.outcome);
      expect(out.recomputed).toEqual(control.recomputed);
    }
  });

  it("V03: every SECURITY entry is an LP batch or mint account on SOLANA_RPC, at most one of each; disabled lanes and attempt ceilings hold over the bundle's ledger", async () => {
    const { h, r } = genuine;
    const S = CPMM_SECURITY_EVIDENCE_FILES;
    const f = CPMM_ACTIVE_WINDOW_RESULT_FILES;
    /** A copy of the genuine Stage 4b bundle with an edited ledger, consistently resealed. */
    const reseal = (edit: (entries: Doc[]) => void) => {
      // The bundle id is the directory name, so the copy keeps it under a fresh parent.
      const src = securityDirOf(h, r)!;
      const dir = path.join(freshRoot(), path.basename(src));
      cpSync(src, dir, { recursive: true });
      const write = (rel: string, doc: unknown) =>
        writeFileSync(path.join(dir, ...rel.split("/")), `${JSON.stringify(doc, null, 2)}\n`);
      const ledger = readJson(dir, S.ledger);
      edit(ledger.entries as Doc[]);
      ledger.endLength = (ledger.entries as Doc[]).length;
      const tally = (key: string) => {
        const out: Record<string, number> = {};
        for (const e of ledger.entries as Doc[]) out[e[key]] = (out[e[key]] ?? 0) + 1;
        return out;
      };
      ledger.counts = {
        byLane: tally("lane"),
        byOwner: tally("owner"),
        byPurpose: tally("purpose"),
      };
      write(S.ledger, ledger);
      const entry = (rel: string) => {
        const data = readFileSync(path.join(dir, ...rel.split("/")));
        return { path: rel, bytes: data.length, sha256: sha(data) };
      };
      for (const rel of [S.report, S.manifest]) {
        const doc = readJson(dir, rel);
        doc.files = (doc.files as { path: string }[]).map((x) => entry(x.path));
        write(rel, doc);
      }
      return dir;
    };
    /** Appends `n` unrelated entries after the last one, paced and completed in order. */
    const append =
      (n: number, fields: { lane: string; owner: string; purpose: string }) => (entries: Doc[]) => {
        let at = Math.max(...entries.map((e) => Math.max(e.dispatchedAtMs, e.completedAtMs ?? 0)));
        for (let i = 0; i < n; i++) {
          at += 2_500;
          entries.push({
            ownership: "UNRELATED",
            seq: entries.length + 1,
            ...fields,
            dispatchedAtMs: at,
            completedAtMs: at + 100,
          });
        }
      };
    /** The result rebound to the resealed bundle, verified through the result verifier. */
    const check = async (securityDir: string) => {
      const bound = await verifyCpmmSecurityEvidenceForBinding(securityDir);
      expect(
        bound.verification.integrity.status,
        JSON.stringify(bound.verification.integrity),
      ).toBe("VERIFIED");
      expect(bound.ledger).not.toBeNull();
      const digest = bound.manifestSha256!;
      const once = tamper(resultDir(r), f.manifest, (m) => (m.security.manifestSha256 = digest));
      const twice = tamper(once, f.lifecycle, (l) => (l.security.role.manifestSha256 = digest));
      const out = await verifyCpmmActiveWindowResultWithSecurity(twice, {
        sources: sourcesOf(h, r),
        analysisSecrets: ANALYSIS,
        securityDir,
      });
      return { out, entries: bound.ledger!.entries };
    };
    const security = (findings: readonly string[]) =>
      findings.filter((x) => /^(SECURITY_ENTR|DISABLED_LANE|CEILING)/.test(x));

    // The passing control: the same bundle resealed without an edit and rebound.
    const control = await check(reseal(() => undefined));
    expect(control.out).toMatchObject({ status: "VERIFIED", codes: [] });
    expect(control.out.security).toMatchObject({ status: "VERIFIED", findings: [] });
    const rpcUsed = control.entries.filter((e) => e.lane === "SOLANA_RPC").length;
    const next = control.entries.length + 1;

    // An unexpected purpose: an accepted Stage 4b purpose that V3 never dispatches.
    const purpose = await check(
      reseal(
        append(1, {
          lane: "SOLANA_RPC",
          owner: "SECURITY",
          purpose: CPMM_SECURITY_PURPOSES.RUGCHECK,
        }),
      ),
    );
    expect(purpose.out.status).toBe("SOURCE_FAILED");
    expect(security(purpose.out.security!.findings)).toEqual([
      "SECURITY_ENTRIES",
      `SECURITY_ENTRY_PURPOSE:${next}`,
    ]);
    expect(purpose.out.codes).toContain(`SECURITY_ROLE:SECURITY_ENTRY_PURPOSE:${next}`);

    // A security purpose on another lane, which V3 also disables.
    const lane = await check(
      reseal(
        append(1, {
          lane: "DEXSCREENER",
          owner: "SECURITY",
          purpose: CPMM_SECURITY_PURPOSES.LP_BATCH,
        }),
      ),
    );
    expect(lane.out.status).toBe("SOURCE_FAILED");
    expect(security(lane.out.security!.findings)).toEqual([
      "CEILING:DEXSCREENER",
      "DISABLED_LANE:DEXSCREENER",
      "SECURITY_ENTRIES",
      `SECURITY_ENTRY_LANE:${next}`,
    ]);

    // A disabled lane used by another owner.
    const disabled = await check(
      reseal(append(1, { lane: "RUGCHECK", owner: "FLOW", purpose: "FLOW_PROBE" })),
    );
    expect(disabled.out.status).toBe("SOURCE_FAILED");
    expect(security(disabled.out.security!.findings)).toEqual([
      "CEILING:RUGCHECK",
      "DISABLED_LANE:RUGCHECK",
    ]);
    expect(disabled.out.codes).toContain("SECURITY_ROLE:DISABLED_LANE:RUGCHECK");

    // The SOLANA_RPC and total ceilings (32) exceeded by one.
    const ceiling =
      PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3.session.lanes.SOLANA_RPC.maxAttempts;
    expect(ceiling).toBe(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3.session.maxHttpAttempts);
    expect(control.entries.length).toBe(rpcUsed);
    const over = await check(
      reseal(
        append(ceiling + 1 - rpcUsed, { lane: "SOLANA_RPC", owner: "FLOW", purpose: "FLOW_PROBE" }),
      ),
    );
    expect(over.entries.filter((e) => e.lane === "SOLANA_RPC")).toHaveLength(ceiling + 1);
    expect(over.out.status).toBe("SOURCE_FAILED");
    expect(security(over.out.security!.findings)).toEqual(["CEILING:SOLANA_RPC", "CEILING:TOTAL"]);
    // In every case the flow result itself is unchanged.
    for (const c of [purpose, lane, disabled, over]) {
      expect(c.out.outcome).toBe(control.out.outcome);
      expect(c.out.recomputed).toEqual(control.out.recomputed);
    }
  });

  it("S04/S05/E02: a mint account in flight at F gives FRESHNESS_DEADLINE at exactly F and COMPLETED_AFTER_DECISION; the flow is not stale", async () => {
    const { h, r } = await compose(v3({}, { mintDelayMs: 9_000 }));
    const R = R_OF(r).retrievedAtMs;
    const F = R + CPMM_ACTIVE_WINDOW_CONSTANTS.maxDecisionAgeMs;
    expect(r.decision.decisionTimeMs).toBe(F);
    expect(r.decision.state!.readiness.kind).toBe("FRESHNESS_DEADLINE");
    expect((r.verifiedAfterCapture as Doc).reconciliation.blocking ?? []).not.toContain(
      "STALE_DATA",
    );
    const { ledger, verification } = await bundleOf(h, r);
    const mint = owned(ledger, "MINT_ACCOUNT")!;
    expect(mint.dispatchedAtMs).toBeLessThan(F);
    expect(mint.completedAtMs).toBeGreaterThan(F);
    expect(verification.scoped.mintAuthority).toMatchObject({ code: "COMPLETED_AFTER_DECISION" });
    expect(owned(ledger, "LP_BATCH")!.completedAtMs).toBeLessThanOrEqual(F);
    expect((await verifyV3(h, r)).status).toBe(r.resultBundle!.verification!.status);
  });

  it("S07: a call still queued at D is refused CALLER_CANCELLED with no ledger entry, recorded DECLINED; nothing dispatches after D", async () => {
    // The page returns late and the LP batch is never answered, so the mint account waits on the
    // SOLANA_RPC chain past F; the LP batch times out after D.
    const { h, r } = await compose(v3({ pageDelayMs: 9_000 }, { lpDelayMs: null }));
    const R = R_OF(r).retrievedAtMs;
    const D = r.decision.decisionTimeMs!;
    expect(D).toBe(R + CPMM_ACTIVE_WINDOW_CONSTANTS.maxDecisionAgeMs);
    expect(r.decision.state!.readiness.kind).toBe("FRESHNESS_DEADLINE");
    expect(h.method("getAccountInfo")).toBe(0);
    const { ledger, verification } = await bundleOf(h, r);
    expect(owned(ledger, "MINT_ACCOUNT")).toBeUndefined();
    const lp = owned(ledger, "LP_BATCH")!;
    expect(lp.dispatchedAtMs).toBeLessThanOrEqual(D);
    expect(lp.completedAtMs).toBeGreaterThan(D);
    expect(lp.error).toBe("REQUEST_TIMED_OUT");
    expect(
      ledger!.entries.every((e) => (e.dispatchedAtMs as number) <= D || e.owner !== "SECURITY"),
    ).toBe(true);
    expect(lifecycleOf(r).security.requests.MINT_ACCOUNT).toMatchObject({
      called: true,
      settled: true,
      dispatched: false,
      seq: null,
      refusal: "CALLER_CANCELLED",
      slot: { slot: "DECLINED", refusal: "SECURITY_NOT_DISPATCHED_BY_D:CALLER_CANCELLED" },
    });
    expect(verification.retention.components?.MINT_ACCOUNT).toMatchObject({
      presence: "ABSENT",
      reason: "DECLINED",
    });
    expect(verification.scoped.lpAndAuthoritiesSatisfied).toBe(false);
    expect(r.security?.status).toBe("PRESENT");
    expect((await verifyV3(h, r)).security?.status).toBe("VERIFIED");
  });

  it("S08: a request in flight at D settles by its timeout; the observer evidence is present", async () => {
    const { h, r } = await compose(v3({}, { mintDelayMs: null }));
    const D = r.decision.decisionTimeMs!;
    const { ledger } = await bundleOf(h, r);
    const mint = owned(ledger, "MINT_ACCOUNT")!;
    expect(mint.dispatchedAtMs).toBeLessThanOrEqual(D);
    expect(mint.completedAtMs).toBe(mint.dispatchedAtMs + 10_000);
    expect(mint.error).toBe("REQUEST_TIMED_OUT");
    expect(r.security?.status).toBe("PRESENT");
    expect((await verifyV3(h, r)).security?.status).toBe("VERIFIED");
  });

  it("S06/S09: a poll that wakes after F: D > F makes the flow stale while a mint account dispatched in (F, D] is fresh by itself", async () => {
    // The LP batch is never answered and times out exactly at F; the mint account then dispatches
    // at F and completes at F + 300; the readiness poll due at F wakes 400 ms late.
    let F_ABS = Number.NaN;
    const s = v3({}, { lpDelayMs: null, mintDelayMs: 300 });
    const h0 = harness(s);
    const timers: PaperRequestSessionTimers = {
      setTimeout: (fn, ms) =>
        h0.timers.setTimeout(fn, ms <= 100 && h0.state.now + ms === F_ABS ? ms + 400 : ms),
      clearTimeout: (handle) => h0.timers.clearTimeout(handle),
    };
    const options = { ...h0.options(), timers } as CpmmActiveWindowCompositionOptions;
    const pending = runCpmmActiveWindowComposition(options);
    // F is R + 15,000; R is the cutoff's getBlockTime dispatch, scripted at a fixed virtual time.
    F_ABS = T0 + 72_750 + CPMM_ACTIVE_WINDOW_CONSTANTS.maxDecisionAgeMs;
    const r = await drive(h0, s, pending);
    runs.push({ h: h0, r });
    expect(R_OF(r).retrievedAtMs + 15_000).toBe(F_ABS);
    expect(r.decision.decisionTimeMs).toBe(F_ABS + 400);
    expect((r.verifiedAfterCapture as Doc).reconciliation.blocking).toContain("STALE_DATA");
    const { ledger, verification } = await bundleOf(h0, r);
    const lp = owned(ledger, "LP_BATCH")!;
    const mint = owned(ledger, "MINT_ACCOUNT")!;
    expect(lp.error).toBe("REQUEST_TIMED_OUT");
    expect(mint.dispatchedAtMs).toBe(F_ABS);
    expect(mint.completedAtMs).toBe(F_ABS + 300);
    expect(verification.scoped.mintAuthority).toMatchObject({ passed: true });
    expect(verification.scoped.lpAndAuthoritiesSatisfied).toBe(false);
    expect(r.paperOnlyFlowEligible).toBe(false);
  });

  it("W02: a tracked request that never settles gives SECURITY_CALL_UNRESOLVED, no snapshot, no seal, the flow unchanged", async () => {
    const { h, r } = await compose(
      v3({
        over: {
          ...V3_OVER,
          testSeams: { holdSecurityRequest: (c: string) => c === "MINT_ACCOUNT" },
        },
      }),
    );
    expect(r.security).toEqual({
      role: "SECURITY",
      status: "ABSENT",
      reason: "SECURITY_CALL_UNRESOLVED:MINT_ACCOUNT",
    });
    expect(existsSync(path.join(h.root, "data", "research", "cpmm-security"))).toBe(false);
    const lc = lifecycleOf(r);
    expect(lc.security.settleWait).toMatchObject({
      waited: true,
      boundReached: true,
      boundMs: 2_000,
    });
    expect(lc.security.evaluation).toEqual({ attempted: false });
    expect(r.decision.state!.readiness.kind).toBe("FRESHNESS_DEADLINE");
    expect(r.resultBundle!.verification!.status).toBe("VERIFIED");
    expect((await verifyV3(h, r)).security?.status).toBe("ABSENT");
  });

  it("E03: missing or mismatching observer evidence gives no evaluation and no seal", async () => {
    const { h, r } = await compose(
      v3({
        over: {
          ...V3_OVER,
          testSeams: { dropSecurityCapture: (c: string) => c === "MINT_ACCOUNT" },
        },
      }),
    );
    expect(r.security).toEqual({
      role: "SECURITY",
      status: "ABSENT",
      reason: "OBSERVER_EVIDENCE_MISSING:MINT_ACCOUNT",
    });
    expect(existsSync(path.join(h.root, "data", "research", "cpmm-security"))).toBe(false);
    const lc = lifecycleOf(r);
    expect(lc.security.evaluation).toEqual({ attempted: false });
    expect(lc.security.observerFailures).toEqual(["CAPTURE_DROPPED:MINT_ACCOUNT"]);
    expect(r.outcome).toBe(genuine.r.outcome);
  });

  it("E04: a seal refusal is recorded in the role and changes no other result", async () => {
    const root = freshRoot();
    const { h, r } = await compose(
      v3({
        root,
        events: [
          {
            at: E_REL + 1_000,
            fn: () =>
              mkdirSync(path.join(root, "data", "research", "cpmm-security", "aw-1-security"), {
                recursive: true,
              }),
          },
        ],
      }),
    );
    expect(r.security?.status).toBe("ABSENT");
    expect((r.security as { reason: string }).reason).toMatch(/^SEAL_REFUSED:/);
    expect(r.outcome).toBe(genuine.r.outcome);
    expect(r.resultBundle!.verification!.status).toBe("VERIFIED");
    void h;
  });
});

describe("Q: combined paper qualification on verification (Q01-Q16)", () => {
  beforeAll(async () => {
    const [pda] = await PublicKey.findProgramAddress(
      [Buffer.from(CPMM_LP_MINT_SEED_PINNED), new PublicKey(FIXTURE_CPMM_POOL_ADDRESS).toBytes()],
      new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
    );
    LP_MINT = pda.toBase58();
  });
  const S = CPMM_SECURITY_EVIDENCE_FILES;
  const f = CPMM_ACTIVE_WINDOW_RESULT_FILES;
  const q = (v: { qualification: CpmmCombinedQualification | null }) => v.qualification!;
  const brief = (v: { qualification: CpmmCombinedQualification | null }) => ({
    status: v.qualification?.status,
    primaryClass: v.qualification?.primaryClass,
    reasons: v.qualification?.reasons,
  });

  /** A copy of the genuine bundle with edited files, rehashed into its report and manifest. */
  const resealFiles = (
    h: Harness,
    r: CpmmActiveWindowCompositionResult,
    edit: (
      dir: string,
      read: (rel: string) => Doc,
      write: (rel: string, d: unknown) => void,
    ) => void,
  ) => {
    const src = securityDirOf(h, r)!;
    const dir = path.join(freshRoot(), path.basename(src));
    cpSync(src, dir, { recursive: true });
    const write = (rel: string, doc: unknown) =>
      writeFileSync(
        path.join(dir, ...rel.split("/")),
        `${JSON.stringify(doc, null, 2)}
`,
      );
    edit(dir, (rel) => readJson(dir, rel), write);
    const entry = (rel: string) => {
      const data = readFileSync(path.join(dir, ...rel.split("/")));
      return { path: rel, bytes: data.length, sha256: sha(data) };
    };
    for (const rel of [S.report, S.manifest]) {
      const doc = readJson(dir, rel);
      doc.files = (doc.files as { path: string }[]).map((x) => entry(x.path));
      write(rel, doc);
    }
    return dir;
  };
  /** The result rebound to a resealed bundle (both role digests), verified through Q. */
  const rebound = async (h: Harness, r: CpmmActiveWindowCompositionResult, securityDir: string) => {
    const bound = await verifyCpmmSecurityEvidenceForBinding(securityDir);
    const digest = bound.manifestSha256!;
    const once = tamper(resultDir(r), f.manifest, (m) => (m.security.manifestSha256 = digest));
    const twice = tamper(once, f.lifecycle, (l) => (l.security.role.manifestSha256 = digest));
    const out = await verifyCpmmActiveWindowResultWithSecurity(twice, {
      sources: sourcesOf(h, r),
      analysisSecrets: ANALYSIS,
      securityDir,
    });
    return { bound, out };
  };
  /** Reseals a plan edit, then rewrites the runtime claim to the verifier's own recomputation. */
  const resealPlan = async (
    h: Harness,
    r: CpmmActiveWindowCompositionResult,
    editPlan: (plan: Doc) => void,
    withClaims = true,
  ) => {
    const first = resealFiles(h, r, (_d, read, write) => {
      const plan = read(S.plan);
      editPlan(plan);
      write(S.plan, plan);
    });
    if (!withClaims) return first;
    const recomputed = (await verifyCpmmSecurityEvidenceForBinding(first)).verification
      .recomputation.recomputed;
    return resealFiles(h, r, (_d, read, write) => {
      const plan = read(S.plan);
      editPlan(plan);
      write(S.plan, plan);
      const claims = read(S.runtimeClaims);
      claims.claim = recomputed;
      write(S.runtimeClaims, claims);
    });
  };

  const mint =
    (
      extra: Record<string, unknown>,
      opts: Parameters<typeof syntheticMintAccountResponse>[0] = {},
    ) =>
    (req: RpcRequest) =>
      Response.json({
        ...syntheticMintAccountResponse({ slot: S_C + 20, ...opts }),
        ...extra,
        id: req.id,
      });
  const runQ = async (s: Scenario) => {
    const x = await compose(s);
    return { ...x, v: await verifyV3(x.h, x.r) };
  };
  const UNDECIDED = ["REQUIREMENT_UNDECIDED:BUNDLER", "REQUIREMENT_UNDECIDED:RUGCHECK"];
  const R_OF = (r: CpmmActiveWindowCompositionResult) =>
    r.decision.state!.enumeration.cutoff as unknown as { retrievedAtMs: number; slot: number };
  const ALL_FALSE = (x: CpmmCombinedQualification) =>
    Object.values(x.flags).every((flag) => flag === false);

  let genuine: { h: Harness; r: CpmmActiveWindowCompositionResult };
  beforeAll(async () => {
    genuine = await compose(v3());
  });

  it("Q01: a genuine V3 run is REQUIREMENTS_UNDECIDED (T3 open); the projection binds the same pass; nothing else changes", async () => {
    const { h, r } = genuine;
    const v = await verifyV3(h, r);
    expect(v).toMatchObject({
      status: "VERIFIED",
      codes: [],
      outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
    });
    expect(v.security).toMatchObject({ status: "VERIFIED", findings: [] });
    const x = q(v);
    expect(brief(v)).toEqual({
      status: "REQUIREMENTS_UNDECIDED",
      primaryClass: "T3_OPEN",
      reasons: UNDECIDED,
    });
    expect(x.kind).toBe("CPMM_COMBINED_PAPER_QUALIFICATION");
    expect(x.version).toBe(1);
    expect(ALL_FALSE(x)).toBe(true);
    expect(x.provenance).toEqual({
      eligibilityBasis: "VERIFIED_AFTER_CAPTURE",
      answerAtDecisionTime: "NOT_AVAILABLE",
      decisionTimeProvenanceEstablishedAfterSealing: false,
    });
    // The projection is the same pass's values: the result's target, D and cutoff, and the plan.
    const p = x.projection!;
    const D = r.decision.decisionTimeMs!;
    const cutoff = R_OF(r);
    expect(p.result).toMatchObject({
      manifestVersion: 3,
      status: "VERIFIED",
      manifestSha256: v.manifestSha256,
      paperOnlyFlowEligible: true,
      paperFlowEligibleAsOfDecision: true,
      target: { poolAddress: FIXTURE_CPMM_POOL_ADDRESS, candidateMint: CANDIDATE },
      decisionTimeMs: D,
      enumeration: { cutoff: { slot: cutoff.slot, retrievedAtMs: cutoff.retrievedAtMs } },
    });
    const bound = await verifyCpmmSecurityEvidenceForBinding(securityDirOf(h, r)!);
    expect(p.security).toMatchObject({
      role: "PRESENT",
      check: "VERIFIED",
      recordedManifestSha256: bound.manifestSha256,
      readManifestSha256: bound.manifestSha256,
      integrity: "VERIFIED",
      plan: bound.plan,
      contextAvailable: true,
      ownedTimingUndetermined: false,
    });
    expect(p.security!.plan).toEqual({
      target: { poolAddress: FIXTURE_CPMM_POOL_ADDRESS, candidateMint: CANDIDATE },
      decisionTimeMs: D,
      minimumContextSlot: cutoff.slot,
    });
    expect(p.security!.scoped!.contextSlots).toEqual({ lp: S_C + 10, mint: S_C + 20 });
    expect(p.security!.components!.LP_BATCH.request!.requestedIdentity).toBe(
      FIXTURE_CPMM_POOL_ADDRESS,
    );
    expect(p.security!.components!.MINT_ACCOUNT.request!.requestedIdentity).toBe(CANDIDATE);
    // The composition's own after-seal verification carries the same report; no file holds it.
    expect((r.resultBundle!.verification as typeof v).qualification).toEqual(x);
    expect(r.paperOnlyFlowEligible).toBe(true);
  }, 300_000);

  it("Q02: V1 and V2 results carry no qualification; the async verifier adds only `qualification: null`", async () => {
    const versions: unknown[] = [];
    for (const over of [{}, { limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 }]) {
      const { h, r } = await compose({ ...ACTIVE, over });
      versions.push(readJson(resultDir(r), f.manifest).version);
      const sync = verifyResult(h, r);
      expect("qualification" in sync).toBe(false);
      const full = await verifyCpmmActiveWindowResultWithSecurity(resultDir(r), {
        sources: sourcesOf(h, r),
        analysisSecrets: ANALYSIS,
      });
      expect(full).toEqual({ ...sync, security: null, qualification: null });
    }
    expect(versions.every((x) => x === 1 || x === 2)).toBe(true);
  }, 300_000);

  it("Q03: verified without analysis credentials is NOT_EVALUABLE ANALYSIS_UNAVAILABLE", async () => {
    const { h, r } = genuine;
    const v = await verifyCpmmActiveWindowResultWithSecurity(resultDir(r), {
      sources: sourcesOf(h, r),
      securityDir: securityDirOf(h, r)!,
    });
    expect(v.status).toBe("ANALYSIS_UNAVAILABLE");
    expect(brief(v)).toEqual({
      status: "NOT_EVALUABLE",
      primaryClass: "VERIFICATION",
      reasons: ["ANALYSIS_UNAVAILABLE"],
    });
  }, 300_000);

  it("Q04: every Stage 4c role failure and a missing security directory are NOT_EVALUABLE, never a judgement", async () => {
    const { h, r } = genuine;
    const securityDir = securityDirOf(h, r)!;
    const outs = [
      await verifyCpmmActiveWindowResultWithSecurity(resultDir(r), {
        sources: sourcesOf(h, r),
        analysisSecrets: ANALYSIS,
      }),
    ];
    for (const edit of [
      (l: Doc) => (l.profile.limits.session.maxHttpAttempts = 33),
      (l: Doc) => (l.profile.label = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2_LABEL),
    ]) {
      outs.push(
        await verifyCpmmActiveWindowResultWithSecurity(tamper(resultDir(r), f.lifecycle, edit), {
          sources: sourcesOf(h, r),
          analysisSecrets: ANALYSIS,
          securityDir,
        }),
      );
    }
    const once = tamper(
      resultDir(r),
      f.manifest,
      (m) => (m.security.manifestSha256 = "0".repeat(64)),
    );
    const twice = tamper(
      once,
      f.lifecycle,
      (l) => (l.security.role.manifestSha256 = "0".repeat(64)),
    );
    outs.push(
      await verifyCpmmActiveWindowResultWithSecurity(twice, {
        sources: sourcesOf(h, r),
        analysisSecrets: ANALYSIS,
        securityDir,
      }),
    );
    // A ledger with a disabled lane used (Stage 4c V03), resealed and rebound.
    const lane = resealFiles(h, r, (_d, read, write) => {
      const ledger = read(S.ledger);
      const entries = ledger.entries as Doc[];
      const at = Math.max(...entries.map((e) => Math.max(e.dispatchedAtMs, e.completedAtMs ?? 0)));
      entries.push({
        ownership: "UNRELATED",
        seq: entries.length + 1,
        lane: "RUGCHECK",
        owner: "FLOW",
        purpose: "FLOW_PROBE",
        dispatchedAtMs: at + 2_500,
        completedAtMs: at + 2_600,
      });
      ledger.endLength = entries.length;
      const tally = (key: string) => {
        const out: Record<string, number> = {};
        for (const e of entries) out[e[key]] = (out[e[key]] ?? 0) + 1;
        return out;
      };
      ledger.counts = {
        byLane: tally("lane"),
        byOwner: tally("owner"),
        byPurpose: tally("purpose"),
      };
      write(S.ledger, ledger);
    });
    outs.push((await rebound(h, r, lane)).out);
    for (const out of outs) {
      expect(out.status).not.toBe("VERIFIED");
      expect(q(out).status, JSON.stringify(out.codes)).toBe("NOT_EVALUABLE");
      expect(q(out).primaryClass).toBe("VERIFICATION");
      expect(q(out).reasons).toEqual([`RESULT_NOT_VERIFIED:${out.status}`, ...out.codes].sort());
      expect(ALL_FALSE(q(out))).toBe(true);
    }
    expect(outs[0]!.codes).toEqual(["SOURCE_MISSING:SECURITY"]);
    expect(outs.at(-1)!.codes).toContain("SECURITY_ROLE:DISABLED_LANE:RUGCHECK");
  }, 300_000);

  it("Q05: a resealed plan naming another pool or mint is CONTRADICTED; without the claims it stops upstream (row 3)", async () => {
    const { h, r } = genuine;
    const pool = await rebound(
      h,
      r,
      await resealPlan(h, r, (p) => (p.target.poolAddress = CANDIDATE)),
    );
    expect(pool.bound.verification.integrity.status).toBe("VERIFIED");
    expect(pool.bound.verification.recomputation.status).toBe("REPRODUCED");
    expect(pool.out).toMatchObject({ status: "VERIFIED", codes: [] });
    expect(brief(pool.out)).toEqual({
      status: "CONTRADICTED",
      primaryClass: "CROSS_BUNDLE",
      reasons: ["TARGET_MISMATCH:POOL"],
    });
    const mintX = await rebound(
      h,
      r,
      await resealPlan(h, r, (p) => (p.target.candidateMint = WSOL_MINT)),
    );
    expect(mintX.out).toMatchObject({ status: "VERIFIED", codes: [] });
    expect(brief(mintX.out)).toEqual({
      status: "CONTRADICTED",
      primaryClass: "CROSS_BUNDLE",
      reasons: ["TARGET_MISMATCH:MINT"],
    });
    const stale = await rebound(
      h,
      r,
      await resealPlan(h, r, (p) => (p.target.poolAddress = CANDIDATE), false),
    );
    expect(stale.out.codes).toEqual(["SECURITY_ROLE:STAGE4B_RECOMPUTATION_MISMATCH"]);
    expect(brief(stale.out)).toMatchObject({
      status: "NOT_EVALUABLE",
      primaryClass: "VERIFICATION",
    });
  }, 300_000);

  it("Q06: a resealed plan D one millisecond earlier or later is CONTRADICTED DECISION_TIME_MISMATCH", async () => {
    const { h, r } = genuine;
    for (const delta of [-1, 1]) {
      const { bound, out } = await rebound(
        h,
        r,
        await resealPlan(h, r, (p) => (p.decisionTimeMs += delta)),
      );
      expect(bound.plan!.decisionTimeMs).toBe(r.decision.decisionTimeMs! + delta);
      expect(out).toMatchObject({ status: "VERIFIED", codes: [] });
      expect(brief(out)).toEqual({
        status: "CONTRADICTED",
        primaryClass: "CROSS_BUNDLE",
        reasons: ["DECISION_TIME_MISMATCH"],
      });
    }
  }, 300_000);

  it("Q07: the cutoff slot: floor mismatch, slots below the cutoff, and missing slots", async () => {
    const { h, r } = genuine;
    // (a) The plan floor one slot lower, with the LP request body and claims resealed to match.
    const lower = (read: (rel: string) => Doc, write: (rel: string, d: unknown) => void) => {
      const plan = read(S.plan);
      plan.minimumContextSlot -= 1;
      write(S.plan, plan);
      const x = read(S.exchanges.LP_BATCH);
      const body = x.request.body;
      const parsed = JSON.parse(body.stored);
      parsed.params[1].minContextSlot = plan.minimumContextSlot;
      const text = JSON.stringify(parsed);
      Object.assign(body, {
        stored: text,
        storedBytes: Buffer.byteLength(text),
        storedSha256: sha(text),
        originalBytes: Buffer.byteLength(text),
        originalSha256: sha(text),
      });
      write(S.exchanges.LP_BATCH, x);
    };
    const first = resealFiles(h, r, (_d, read, write) => lower(read, write));
    const claim = (await verifyCpmmSecurityEvidenceForBinding(first)).verification.recomputation
      .recomputed;
    const floor = await rebound(
      h,
      r,
      resealFiles(h, r, (_d, read, write) => {
        lower(read, write);
        const claims = read(S.runtimeClaims);
        claims.claim = claim;
        write(S.runtimeClaims, claims);
      }),
    );
    expect(floor.out).toMatchObject({ status: "VERIFIED", codes: [] });
    expect(brief(floor.out)).toEqual({
      status: "CONTRADICTED",
      primaryClass: "CROSS_BUNDLE",
      reasons: ["SLOT_FLOOR_MISMATCH"],
    });
    // The plan floor alone: Stage 4b regenerates the LP body from the plan floor (row 3).
    const planOnly = await rebound(
      h,
      r,
      await resealPlan(h, r, (p) => (p.minimumContextSlot -= 1), false),
    );
    expect(q(planOnly.out).status).toBe("NOT_EVALUABLE");
    // (b)-(e) Scripted responses through real runs.
    const cases: [SecurityScript, string[], Doc][] = [
      [
        { mintResponse: mint({}, { slot: S_C - 5 }) },
        ["EVIDENCE_BEFORE_CUTOFF:MINT_ACCOUNT"],
        { lp: S_C + 10, mint: S_C - 5 },
      ],
      [{ lpSlot: S_C - 5 }, ["EVIDENCE_BEFORE_CUTOFF:LP_BATCH"], { lp: S_C - 5, mint: S_C + 20 }],
      [
        {
          mintResponse: (req: RpcRequest) => {
            const body = syntheticMintAccountResponse({ slot: S_C + 20 }) as Doc;
            delete body.result.context.slot;
            return Response.json({ ...body, id: req.id });
          },
        },
        ["MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:CONTEXT_SLOT"],
        { lp: S_C + 10, mint: null },
      ],
      [
        { lpSlot: null },
        ["MISSING_REQUIRED_EVIDENCE:LP_BATCH:CONTEXT_SLOT"],
        { lp: null, mint: S_C + 20 },
      ],
    ];
    for (const [script, reasons, slots] of cases) {
      const { v } = await runQ(v3({}, script));
      expect(v).toMatchObject({ status: "VERIFIED", codes: [] });
      expect(brief(v), JSON.stringify(script)).toEqual({
        status: "NOT_QUALIFIED",
        primaryClass: "EVIDENCE_MISSING",
        reasons,
      });
      expect(q(v).projection!.security!.scoped!.contextSlots).toEqual(slots);
    }
  }, 300_000);

  it("Q07(d): a mint response without context.slot is CONTEXT_SLOT_INVALID in Stage 4a, never inferred from null provenance", async () => {
    const { v } = await runQ(
      v3(
        {},
        {
          mintResponse: (req: RpcRequest) => {
            const body = syntheticMintAccountResponse({ slot: S_C + 20 }) as Doc;
            delete body.result.context.slot;
            return Response.json({ ...body, id: req.id });
          },
        },
      ),
    );
    const parts = q(v).projection!.security!.scoped!.parts;
    for (const part of ["MINT_AUTHORITY", "FREEZE_AUTHORITY", "TOKEN_PROGRAM"] as const) {
      expect(parts[part]).toMatchObject({ status: "UNAVAILABLE", code: "CONTEXT_SLOT_INVALID" });
    }
    // A null mint slot with available parts (no code) is not by itself a missing-slot reason.
    expect(q(v).reasons).toEqual(["MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:CONTEXT_SLOT"]);
  }, 300_000);

  it("Q08: an owned dispatch moved before the enumeration or after D stops upstream (row 3)", async () => {
    const { h, r } = genuine;
    for (const delta of [-60_000, 60_000]) {
      const dir = resealFiles(h, r, (_d, read, write) => {
        const ledger = read(S.ledger);
        const e = (ledger.entries as Doc[]).find(
          (x) => x.owner === "SECURITY" && x.purpose === CPMM_SECURITY_PURPOSES.MINT_ACCOUNT,
        )!;
        e.dispatchedAtMs += delta;
        write(S.ledger, ledger);
        const x = read(S.exchanges.MINT_ACCOUNT);
        x.entry.dispatchedAtMs += delta;
        write(S.exchanges.MINT_ACCOUNT, x);
      });
      const { bound, out } = await rebound(h, r, dir);
      expect(bound.verification.integrity.status).toBe("VERIFIED");
      expect(out.status).toBe("SOURCE_FAILED");
      const seq = (bound.ledger!.entries as readonly Doc[]).find(
        (e) => e.ownership === "OWNED" && e.component === "MINT_ACCOUNT",
      )!.seq;
      expect(out.codes).toContain(`SECURITY_ROLE:LEDGER_DISPATCH_MISMATCH:${seq}:dispatchedAtMs`);
      expect(out.codes).toContain("SECURITY_ROLE:STAGE4B_TRANSPORT_CONTRADICTED");
      expect(brief(out)).toMatchObject({ status: "NOT_EVALUABLE", primaryClass: "VERIFICATION" });
    }
  }, 300_000);

  it("Q09: a refused flow is FLOW_NOT_ELIGIBLE (quiet window; STALE_DATA with D > F and fresh security)", async () => {
    const quiet = await runQ(v3({ arrivals: [] }));
    expect(brief(quiet.v)).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "FLOW_NOT_ELIGIBLE",
      reasons: ["FLOW_NOT_ELIGIBLE", "PAPER_FLOW_REFUSED", "QUIET_WINDOW_POLICY_PENDING"],
    });
    // S06/S09: the LP batch times out at F; the mint account dispatched at F is fresh; D = F + 400.
    let F_ABS = Number.NaN;
    const s = v3({}, { lpDelayMs: null, mintDelayMs: 300 });
    const h0 = harness(s);
    const timers: PaperRequestSessionTimers = {
      setTimeout: (fn, ms) =>
        h0.timers.setTimeout(fn, ms <= 100 && h0.state.now + ms === F_ABS ? ms + 400 : ms),
      clearTimeout: (handle) => h0.timers.clearTimeout(handle),
    };
    const pending = runCpmmActiveWindowComposition({
      ...h0.options(),
      timers,
    } as CpmmActiveWindowCompositionOptions);
    F_ABS = T0 + 72_750 + CPMM_ACTIVE_WINDOW_CONSTANTS.maxDecisionAgeMs;
    const r = await drive(h0, s, pending);
    runs.push({ h: h0, r });
    expect((r.verifiedAfterCapture as Doc).reconciliation.blocking).toContain("STALE_DATA");
    const v = await verifyV3(h0, r);
    expect(q(v).status).toBe("NOT_QUALIFIED");
    expect(q(v).primaryClass).toBe("FLOW_NOT_ELIGIBLE");
    expect(q(v).reasons).toContain("FLOW_NOT_ELIGIBLE");
    expect(q(v).reasons).toContain("MISSING_REQUIRED_EVIDENCE:LP_BATCH:ERROR:REQUEST_TIMED_OUT");
    expect(q(v).reasons.some((x) => x.startsWith("REQUIREMENT_FAILED"))).toBe(false);
    expect(q(v).projection!.security!.scoped!.parts.MINT_AUTHORITY).toMatchObject({ ok: true });
  }, 300_000);

  it("Q10: a verified absent role (unresolved call, missing observer evidence, seal refusal) is missing evidence", async () => {
    const seam = (k: string) =>
      v3({ over: { ...V3_OVER, testSeams: { [k]: (c: string) => c === "MINT_ACCOUNT" } } });
    const root = freshRoot();
    const sealRefused = v3({
      root,
      events: [
        {
          at: E_REL + 1_000,
          fn: () =>
            mkdirSync(path.join(root, "data", "research", "cpmm-security", "aw-1-security"), {
              recursive: true,
            }),
        },
      ],
    });
    for (const s of [seam("holdSecurityRequest"), seam("dropSecurityCapture"), sealRefused]) {
      const { r, v } = await runQ(s);
      expect(r.security?.status).toBe("ABSENT");
      expect(v).toMatchObject({ status: "VERIFIED", codes: [] });
      expect(v.security?.status).toBe("ABSENT");
      expect(brief(v)).toEqual({
        status: "NOT_QUALIFIED",
        primaryClass: "EVIDENCE_MISSING",
        reasons: [
          `MISSING_REQUIRED_EVIDENCE:SECURITY_ROLE:${(r.security as { reason: string }).reason}`,
        ],
      });
    }
  }, 300_000);

  it("Q11: declined, late, timed-out and oversized exchanges are missing evidence, never a requirement failure", async () => {
    const declined = await runQ(v3({ pageDelayMs: 9_000 }, { lpDelayMs: null }));
    expect(q(declined.v).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:LP_BATCH:BODY_NOT_READ",
      "MISSING_REQUIRED_EVIDENCE:LP_BATCH:COMPLETED_AFTER_DECISION",
      "MISSING_REQUIRED_EVIDENCE:LP_BATCH:ERROR:REQUEST_TIMED_OUT",
      "MISSING_REQUIRED_EVIDENCE:LP_BATCH:NOT_COMPLETE_BY_D",
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:DECLINED",
    ]);
    const late = await runQ(v3({}, { mintDelayMs: 9_000 }));
    expect(q(late.v).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:COMPLETED_AFTER_DECISION",
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:NOT_COMPLETE_BY_D",
    ]);
    const timeout = await runQ(v3({}, { mintDelayMs: null }));
    expect(q(timeout.v).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:BODY_NOT_READ",
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:COMPLETED_AFTER_DECISION",
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:ERROR:REQUEST_TIMED_OUT",
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:NOT_COMPLETE_BY_D",
    ]);
    const oversized = await runQ(v3({}, { mintResponse: mint({ pad: "x".repeat(3_000_000) }) }));
    expect(q(oversized.v).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:BODY_NOT_READ",
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:ERROR:RESPONSE_TOO_LARGE",
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:RESPONSE_INCOMPLETE",
    ]);
    for (const { v } of [declined, late, timeout, oversized]) {
      expect(v).toMatchObject({ status: "VERIFIED", codes: [] });
      expect(brief(v)).toMatchObject({ status: "NOT_QUALIFIED", primaryClass: "EVIDENCE_MISSING" });
    }
  }, 300_000);

  it("Q12: a body the sanitizer withholds is BODY_WITHHELD, classified without the binding context", async () => {
    const { v } = await runQ(v3({}, { mintResponse: mint({ echo: SECRET }) }));
    expect(v).toMatchObject({ status: "VERIFIED", codes: [] });
    const p = q(v).projection!.security!;
    expect(p.contextAvailable).toBe(false);
    expect(p.scoped!.status).toBe("NOT_ESTABLISHED");
    expect(p.components!.MINT_ACCOUNT).toMatchObject({ basis: "PARTIAL", response: "REDACTED" });
    expect(brief(v)).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: ["MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:BODY_WITHHELD"],
    });
    expect(JSON.stringify(v).includes(SECRET)).toBe(false);
  }, 300_000);

  it("Q13: established negatives are REQUIREMENT_FAILED; OMITTED is missing and MALFORMED unusable (§6.4)", async () => {
    const token2022 = (req: RpcRequest) => {
      const body = syntheticMintAccountResponse({ slot: S_C + 20, owner: TOKEN_2022 }) as Doc;
      body.result.value.data.program = "spl-token-2022";
      return Response.json({ ...body, id: req.id });
    };
    const cases: [SecurityScript, string, string][] = [
      [
        { mintResponse: mint({}, { info: { mintAuthority: LP_MINT } }) },
        "REQUIREMENT_FAILED",
        "REQUIREMENT_FAILED:MINT_AUTHORITY:MINT_AUTHORITY_ACTIVE",
      ],
      [
        { mintResponse: mint({}, { info: { freezeAuthority: LP_MINT } }) },
        "REQUIREMENT_FAILED",
        "REQUIREMENT_FAILED:FREEZE_AUTHORITY:FREEZE_AUTHORITY_ACTIVE",
      ],
      [
        { mintResponse: token2022 },
        "REQUIREMENT_FAILED",
        "REQUIREMENT_FAILED:TOKEN_PROGRAM:UNSUPPORTED_TOKEN_PROGRAM",
      ],
      [{ lpPoolDecimals: 6 }, "REQUIREMENT_FAILED", "REQUIREMENT_FAILED:LP:LP_DECIMALS_MISMATCH"],
      [
        { mintResponse: mint({}, { omit: ["freezeAuthority"] }) },
        "EVIDENCE_MISSING",
        "MISSING_REQUIRED_EVIDENCE:FREEZE_AUTHORITY:FREEZE_AUTHORITY_OMITTED",
      ],
      [
        { mintResponse: mint({}, { info: { freezeAuthority: 7 } }) },
        "EVIDENCE_MISSING",
        "EVIDENCE_UNUSABLE:FREEZE_AUTHORITY:FREEZE_AUTHORITY_MALFORMED",
      ],
    ];
    for (const [script, cls, reason] of cases) {
      const { v } = await runQ(v3({}, script));
      expect(v, reason).toMatchObject({ status: "VERIFIED", codes: [] });
      expect(brief(v), reason).toEqual({
        status: "NOT_QUALIFIED",
        primaryClass: cls,
        reasons: [reason],
      });
    }
    // An LP failure beside an incomplete mint component is still reported.
    const { v } = await runQ(v3({}, { lpPoolDecimals: 6, mintDelayMs: 9_000 }));
    expect(brief(v)).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: [
        "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:COMPLETED_AFTER_DECISION",
        "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:NOT_COMPLETE_BY_D",
        "REQUIREMENT_FAILED:LP:LP_DECIMALS_MISMATCH",
      ],
    });
    // The context is null when the scoped result is not established (a withheld mint body).
    const withheld = await runQ(
      v3({}, { lpPoolDecimals: 6, mintResponse: mint({ echo: SECRET }) }),
    );
    expect(q(withheld.v).projection!.security!.contextAvailable).toBe(false);
    expect(q(withheld.v).reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:BODY_WITHHELD",
      "REQUIREMENT_FAILED:LP:LP_DECIMALS_MISMATCH",
    ]);
  }, 300_000);

  it("Q14: precedence: a D mismatch on a refused flow reports only row 5; a refused flow with a declined mint reports rows 6 and 8", async () => {
    const quiet = await compose(v3({ arrivals: [] }));
    const { out } = await rebound(
      quiet.h,
      quiet.r,
      await resealPlan(quiet.h, quiet.r, (p) => (p.decisionTimeMs += 1)),
    );
    expect(brief(out)).toEqual({
      status: "CONTRADICTED",
      primaryClass: "CROSS_BUNDLE",
      reasons: ["DECISION_TIME_MISMATCH"],
    });
    const { v } = await runQ(v3({ arrivals: [], pageDelayMs: 9_000 }, { lpDelayMs: null }));
    expect(brief(v)).toEqual({
      status: "NOT_QUALIFIED",
      primaryClass: "FLOW_NOT_ELIGIBLE",
      reasons: [
        "FLOW_NOT_ELIGIBLE",
        "MISSING_REQUIRED_EVIDENCE:LP_BATCH:BODY_NOT_READ",
        "MISSING_REQUIRED_EVIDENCE:LP_BATCH:COMPLETED_AFTER_DECISION",
        "MISSING_REQUIRED_EVIDENCE:LP_BATCH:ERROR:REQUEST_TIMED_OUT",
        "MISSING_REQUIRED_EVIDENCE:LP_BATCH:NOT_COMPLETE_BY_D",
        "MISSING_REQUIRED_EVIDENCE:MINT_ACCOUNT:DECLINED",
        "PAPER_FLOW_REFUSED",
        "QUIET_WINDOW_POLICY_PENDING",
      ],
    });
  }, 300_000);

  it("Q15: Q is read-only, deterministic, deeply frozen and additive", async () => {
    const { h, r } = genuine;
    const treeOf = (dir: string): Record<string, string> => {
      const out: Record<string, string> = {};
      const walk = (d: string) => {
        for (const name of readdirSync(d)) {
          const p = path.join(d, name);
          if (statSync(p).isDirectory()) walk(p);
          else out[path.relative(dir, p)] = sha(readFileSync(p));
        }
      };
      walk(dir);
      return out;
    };
    const before = treeOf(h.root);
    const a = await verifyV3(h, r);
    const b = await verifyV3(h, r);
    expect(treeOf(h.root)).toEqual(before);
    expect(a).toEqual(b);
    const deepFrozen = (v: unknown): boolean =>
      v === null ||
      typeof v !== "object" ||
      (Object.isFrozen(v) && Object.values(v as object).every(deepFrozen));
    expect(deepFrozen(a.qualification)).toBe(true);
    // Additive: every other field equals the composition's after-seal verification.
    const sealed = r.resultBundle!.verification as typeof a;
    expect(Object.keys(a).sort()).toEqual([
      "codes",
      "manifestSha256",
      "outcome",
      "qualification",
      "recomputed",
      "security",
      "status",
    ]);
    for (const k of [
      "status",
      "codes",
      "manifestSha256",
      "outcome",
      "recomputed",
      "security",
    ] as const) {
      expect(a[k]).toEqual(sealed[k]);
    }
    // The classifier is pure over the projection.
    expect(classifyCpmmCombinedQualification(q(a).projection!)).toEqual(q(a));
  }, 300_000);

  it("Q18: a recognized V3 manifest with a missing or corrupt result file is NOT_EVALUABLE; no bundle is read", async () => {
    const { h, r } = genuine;
    const missingBundle = path.join(freshRoot(), "no-such-security-bundle");
    // The control: a verified result with that directory fails the role, so a read would show.
    const control = await verifyCpmmActiveWindowResultWithSecurity(resultDir(r), {
      sources: sourcesOf(h, r),
      analysisSecrets: ANALYSIS,
      securityDir: missingBundle,
    });
    expect(control.status).toBe("SOURCE_FAILED");
    expect(control.security?.status).toBe("FAILED");
    const cases: [string, (dir: string) => void, string][] = [
      [
        "missing lifecycle",
        (dir) => rmSync(path.join(dir, f.lifecycle)),
        `FILE_UNREADABLE:${f.lifecycle}`,
      ],
      [
        "corrupt decision state",
        (dir) => {
          const p = path.join(dir, f.decisionState);
          const bytes = readFileSync(p);
          bytes[10] = bytes[10]! ^ 1;
          writeFileSync(p, bytes);
        },
        `FILE_DIGEST_MISMATCH:${f.decisionState}`,
      ],
    ];
    for (const [name, damage, code] of cases) {
      const dir = copyDir(resultDir(r));
      damage(dir);
      const sync = verifyResult(h, r, dir);
      expect(sync.status, name).toBe("INTEGRITY_FAILED");
      expect(sync.codes).toEqual([code]);
      for (const securityDir of [securityDirOf(h, r)!, missingBundle]) {
        const v = await verifyCpmmActiveWindowResultWithSecurity(dir, {
          sources: sourcesOf(h, r),
          analysisSecrets: ANALYSIS,
          securityDir,
        });
        // The existing status, codes and security result are unchanged.
        expect(v).toMatchObject({ ...sync, security: null });
        expect(brief(v), name).toEqual({
          status: "NOT_EVALUABLE",
          primaryClass: "VERIFICATION",
          reasons: ["RESULT_NOT_VERIFIED:INTEGRITY_FAILED", code].sort(),
        });
        expect(q(v).projection).toMatchObject({
          result: { manifestVersion: 3, status: "INTEGRITY_FAILED", codes: [code] },
          security: null,
        });
        expect(Object.values(q(v).flags).every((x) => x === false)).toBe(true);
      }
    }
  }, 300_000);

  it("Q18b: V1 and V2 results with a missing result file keep qualification null", async () => {
    for (const over of [{}, { limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 }]) {
      const { h, r } = await compose({ ...ACTIVE, over });
      const dir = copyDir(resultDir(r));
      rmSync(path.join(dir, f.lifecycle));
      const sync = verifyResult(h, r, dir);
      expect(sync.status).toBe("INTEGRITY_FAILED");
      const v = await verifyCpmmActiveWindowResultWithSecurity(dir, {
        sources: sourcesOf(h, r),
        analysisSecrets: ANALYSIS,
      });
      expect(v).toEqual({ ...sync, security: null, qualification: null });
    }
  }, 300_000);

  it("Q16: a pending unrelated predecessor resealed into the ledger stops upstream (row 3)", async () => {
    const { h, r } = genuine;
    const dir = resealFiles(h, r, (_d, read, write) => {
      const ledger = read(S.ledger);
      const entries = ledger.entries as Doc[];
      const lp = entries.find(
        (x) => x.owner === "SECURITY" && x.purpose === CPMM_SECURITY_PURPOSES.LP_BATCH,
      )!;
      const prior = entries.filter((x) => x.seq < lp.seq && x.lane === "SOLANA_RPC").at(-1)!;
      prior.completedAtMs = null;
      write(S.ledger, ledger);
    });
    const { out } = await rebound(h, r, dir);
    expect(out.status).not.toBe("VERIFIED");
    expect(brief(out)).toMatchObject({ status: "NOT_EVALUABLE", primaryClass: "VERIFICATION" });
  }, 300_000);
});

// ---------------------------------------------------------------------------------------------
// T3: V4 provider requirements in the composition (contract
// docs/research-planning/cpmm-t3-provider-requirements-step7-contract.md revision 3, §14)
// ---------------------------------------------------------------------------------------------

/** Built at runtime: a synthetic Solana Tracker key, never a real one. */
const TRACKER_KEY = ["synthetic", "tracker", "key", "9876543210"].join("-");
const V4_OVER = {
  limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4,
  windowSemantics: CPMM_WINDOW_SCOPED_FAILURES,
  securityRetrieval: { componentVersions: { ...SECURITY_VERSIONS } },
  providerCredentials: { solanaTrackerApiKey: TRACKER_KEY },
};
const RUG_URL = `${CPMM_RUGCHECK_ORIGIN}/v1/tokens/${CANDIDATE}/report`;
/**
 * [SYNTHETIC] The accepted RugCheck fixture for the candidate, without the fixture's "SYNTHETIC"
 * labels: those share their first 8 characters, case-folded, with the synthetic credentials, so
 * the sanitizer (correctly) withholds a body that carries them (see T3-C01).
 */
const rugReport = (overrides: Record<string, unknown> = {}) =>
  syntheticRugCheckReport({
    mint: CANDIDATE,
    risks: [{ name: "informational risk", level: "info" }],
    topHolders: [
      { address: "HOLDER_A", pct: 4 },
      { address: "HOLDER_B", pct: 3 },
      { address: "HOLDER_C", pct: 2 },
    ],
    ...overrides,
  });
const BUNDLER_URL = `${CPMM_SOLANA_TRACKER_ORIGIN}/tokens/${CANDIDATE}/bundlers`;
interface ProviderScript {
  rug?: (h: Harness) => Promise<Response> | Response;
  bundler?: (h: Harness) => Promise<Response> | Response;
}
const providerFetch =
  (o: ProviderScript = {}) =>
  (url: string, h: Harness): Promise<Response> | Response | undefined => {
    if (url === RUG_URL) {
      return o.rug?.(h) ?? Response.json(rugReport());
    }
    if (url === BUNDLER_URL) {
      return o.bundler?.(h) ?? Response.json(syntheticSolanaTrackerBundlersPayload());
    }
    return undefined;
  };
const v4 = (extra: Scenario = {}, script: SecurityScript = {}, providers: ProviderScript = {}) =>
  ({
    ...ACTIVE,
    rpc: securityRpc(script),
    provider: providerFetch(providers),
    ...extra,
    over: { ...V4_OVER, ...extra.over },
  }) as Scenario;
/** F for the default script: R is the cutoff's getBlockTime dispatch at a fixed virtual time. */
const F_DEFAULT = T0 + 72_750 + CPMM_ACTIVE_WINDOW_CONSTANTS.maxDecisionAgeMs;
/**
 * Providers dispatch at the enumeration's decision (R + 2,500 by default), so their 10,000 ms
 * timeout ends before F. A 3,000 ms page delay moves that dispatch to R + 5,500: a provider can
 * then still be in flight at F (its timeout is F + 500).
 */
const PENDING_AT_F: Scenario = { pageDelayMs: 3_000 };
/** Answers at `at` with a timer registered at dispatch: it runs before a poll due at `at`. */
const answerAt = async (h: Harness, at: number, make: () => Response) => {
  await h.delay(at - h.state.now);
  return make();
};
/** Answers at `at` with a timer registered at `at - 1`: a poll due at `at` runs first. */
const answerAfterPollAt = async (h: Harness, at: number, make: () => Response) => {
  await h.delay(at - 1 - h.state.now);
  await h.delay(1);
  return make();
};
const status429 = () => new Response("slow down", { status: 429 });
const allFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? allFiles(path.join(dir, d.name)) : [path.join(dir, d.name)],
  );

describe("T3: V4 provider requirements in the composition (§14)", () => {
  beforeAll(async () => {
    const [pda] = await PublicKey.findProgramAddress(
      [Buffer.from(CPMM_LP_MINT_SEED_PINNED), new PublicKey(FIXTURE_CPMM_POOL_ADDRESS).toBytes()],
      new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
    );
    LP_MINT = pda.toBase58();
  });
  const S = CPMM_SECURITY_EVIDENCE_FILES;
  const f = CPMM_ACTIVE_WINDOW_RESULT_FILES;
  const R_OF = (r: CpmmActiveWindowCompositionResult) =>
    r.decision.state!.enumeration.cutoff as unknown as { retrievedAtMs: number; slot: number };
  const owned = (ledger: { entries: readonly object[] } | null, c: string) =>
    (ledger?.entries as readonly Doc[] | undefined)?.find(
      (e) => e.ownership === "OWNED" && e.purpose === (CPMM_SECURITY_PURPOSES as Doc)[c],
    ) as Doc | undefined;
  const bundleOf = async (h: Harness, r: CpmmActiveWindowCompositionResult) => {
    const dir = securityDirOf(h, r);
    if (dir === undefined) throw new Error("no security bundle");
    return verifyCpmmSecurityEvidenceForBinding(dir);
  };
  const runQ = async (s: Scenario) => {
    const x = await compose(s);
    return { ...x, v: await verifyV3(x.h, x.r) };
  };
  const refusedSetup = async (s: Scenario) => {
    const { h, r } = await compose(s);
    expect(r.outcome).toBe("SETUP_REFUSED");
    expect(h.calls).toHaveLength(0);
    expect(h.providerCalls).toHaveLength(0);
    expect(h.instances).toHaveLength(0);
    return r.firstFailure?.code;
  };
  /** A copy of a security bundle with edited files, rehashed into its report and manifest. */
  const resealFiles = (
    h: Harness,
    r: CpmmActiveWindowCompositionResult,
    edit: (read: (rel: string) => Doc, write: (rel: string, d: unknown) => void) => void,
  ) => {
    const src = securityDirOf(h, r)!;
    const dir = path.join(freshRoot(), path.basename(src));
    cpSync(src, dir, { recursive: true });
    const write = (rel: string, doc: unknown) =>
      writeFileSync(path.join(dir, ...rel.split("/")), `${JSON.stringify(doc, null, 2)}\n`);
    edit((rel) => readJson(dir, rel), write);
    for (const rel of [S.report, S.manifest]) {
      const doc = readJson(dir, rel);
      doc.files = (doc.files as { path: string }[]).map((x) => {
        const data = readFileSync(path.join(dir, ...x.path.split("/")));
        return { path: x.path, bytes: data.length, sha256: sha(data) };
      });
      write(rel, doc);
    }
    return dir;
  };
  /** The result rebound to a resealed bundle (both role digests), verified through Q. */
  const rebound = async (h: Harness, r: CpmmActiveWindowCompositionResult, securityDir: string) => {
    const bound = await verifyCpmmSecurityEvidenceForBinding(securityDir);
    const digest = bound.manifestSha256!;
    const once = tamper(resultDir(r), f.manifest, (m) => (m.security.manifestSha256 = digest));
    const twice = tamper(once, f.lifecycle, (l) => (l.security.role.manifestSha256 = digest));
    return verifyCpmmActiveWindowResultWithSecurity(twice, {
      sources: sourcesOf(h, r),
      analysisSecrets: ANALYSIS,
      securityDir,
    });
  };

  let genuine: { h: Harness; r: CpmmActiveWindowCompositionResult };
  beforeAll(async () => {
    genuine = await compose(v4());
  }, 300_000);

  it("T3-P01: V4 is V3 plus the two reviewed provider lanes and 34 attempts; V1 to V3 unchanged", () => {
    const V3 = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V3;
    const V4 = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4;
    expect(V4).toEqual({
      ...V3,
      session: {
        ...V3.session,
        maxHttpAttempts: 34,
        lanes: {
          ...V3.session.lanes,
          RUGCHECK: { maxAttempts: 1, pacingMs: 5_000, maxResponseBytes: 4_194_304 },
          SOLANA_TRACKER: { maxAttempts: 1, pacingMs: 5_000, maxResponseBytes: 1_048_576 },
        },
      },
    });
    expect(V4.session.maxHttpAttempts).toBe(32 + 1 + 1);
    expect(V4.session.lanes.SOLANA_RPC).toEqual(V3.session.lanes.SOLANA_RPC);
    expect(V4.session.lanes.DEXSCREENER.maxAttempts).toBe(0);
    expect(Object.isFrozen(V4.session.lanes.RUGCHECK)).toBe(true);
    // V3 keeps its disabled provider lanes and 32 attempts.
    expect(V3.session.maxHttpAttempts).toBe(32);
    for (const lane of ["RUGCHECK", "SOLANA_TRACKER", "DEXSCREENER"] as const) {
      expect(V3.session.lanes[lane].maxAttempts).toBe(0);
    }
    expect(checkCpmmActiveWindowProfile(V4, true, true)).toEqual([]);
    expect(checkCpmmActiveWindowProfile(V3, true)).toEqual([]);
    expect(checkCpmmActiveWindowProfile(V3, true, true)).toEqual([
      "PROFILE_INSUFFICIENT:ALLOCATION",
      "PROFILE_INSUFFICIENT:PROVIDER_LANES",
    ]);
    expect(checkCpmmActiveWindowProfile(V4, true)).toEqual(["PROFILE_INSUFFICIENT:ALLOCATION"]);
    const lane = (over: Record<string, unknown>) => ({
      ...V4,
      session: {
        ...V4.session,
        lanes: { ...V4.session.lanes, RUGCHECK: { ...V4.session.lanes.RUGCHECK, ...over } },
      },
    });
    expect(checkCpmmActiveWindowProfile(lane({ maxAttempts: 2 }), true, true)).toContain(
      "PROFILE_INSUFFICIENT:PROVIDER_LANES",
    );
    expect(checkCpmmActiveWindowProfile(lane({ maxResponseBytes: 1 }), true, true)).toEqual([
      "PROFILE_INSUFFICIENT:PROVIDER_LANES",
    ]);
    expect(checkCpmmActiveWindowProfile(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2)).toEqual([]);
    expect(checkCpmmActiveWindowProfile(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V1)).toEqual([]);
  });

  it("T3-P02: setup refusals open nothing and dispatch nothing", async () => {
    const { providerCredentials: _pc, ...noKey } = V4_OVER;
    void _pc;
    expect(
      await refusedSetup(
        v4({
          over: {
            ...V3_OVER,
            providerCredentials: { solanaTrackerApiKey: TRACKER_KEY },
          } as never,
        }),
      ),
    ).toBe("PROVIDER_CREDENTIAL_REQUIRES_PROFILE_V4");
    expect(await refusedSetup({ ...ACTIVE, over: noKey })).toBe(
      "PROFILE_V4_REQUIRES_PROVIDER_CREDENTIAL",
    );
    expect(
      await refusedSetup({
        ...ACTIVE,
        over: { limits: V4_OVER.limits, windowSemantics: CPMM_WINDOW_SCOPED_FAILURES },
      }),
    ).toBe("PROFILE_V4_REQUIRES_SECURITY_RETRIEVAL");
    for (const solanaTrackerApiKey of [
      "",
      "has space",
      "tab\tkey",
      "x".repeat(CPMM_PROVIDER_CREDENTIAL_MAX_CHARS + 1),
      "non-ascii-é",
      42,
    ]) {
      expect(
        await refusedSetup(v4({ over: { providerCredentials: { solanaTrackerApiKey } } as never })),
      ).toBe("PROVIDER_CREDENTIAL_INVALID");
    }
    expect(
      await refusedSetup(
        v4({
          over: { providerCredentials: { solanaTrackerApiKey: TRACKER_KEY, extra: 1 } } as never,
        }),
      ),
    ).toBe("PROVIDER_CREDENTIAL_INVALID");
    // The bound itself is accepted.
    const atBound = await compose(
      v4({
        over: {
          providerCredentials: {
            solanaTrackerApiKey: "k".repeat(CPMM_PROVIDER_CREDENTIAL_MAX_CHARS),
          },
        } as never,
      }),
    );
    expect(atBound.r.outcome).not.toBe("SETUP_REFUSED");
    // The shared six-character secret minimum (CPMM_MIN_SECRET_CHARS): five characters are
    // refused at setup with nothing opened; six run the whole composition with the key sent once.
    expect(CPMM_MIN_SECRET_CHARS).toBe(6);
    expect(
      await refusedSetup(
        v4({ over: { providerCredentials: { solanaTrackerApiKey: "Ab3$k" } } as never }),
      ),
    ).toBe("PROVIDER_CREDENTIAL_INVALID");
    const six = await compose(
      v4({ over: { providerCredentials: { solanaTrackerApiKey: "Ab3$k9" } } as never }),
    );
    expect(six.r.outcome).toBe("DECIDED_PAPER_FLOW_ELIGIBLE");
    expect(
      six.h.providerCalls
        .filter((c) => "x-api-key" in c.headers)
        .map((c) => [c.url, c.headers["x-api-key"]]),
    ).toEqual([[BUNDLER_URL, "Ab3$k9"]]);
  }, 300_000);

  it("T3-O01: the origins equal the reviewed constants; an altered URL is refused before the key is read", async () => {
    const tool = readFileSync(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "..",
        "candidate-scanner",
        "SolanaTrackerBundlerCaptureTool.ts",
      ),
      "utf8",
    );
    const reviewed = /export const SOLANA_TRACKER_DATA_API_BASE_URL = "([^"]+)";/.exec(tool);
    expect(reviewed?.[1]).toBe(CPMM_SOLANA_TRACKER_ORIGIN);
    expect(CPMM_RUGCHECK_ORIGIN).toBe("https://api.rugcheck.xyz");
    const alter: Record<string, (u: URL) => URL> = {
      origin: (u) => new URL(u.pathname, "https://elsewhere.example.test"),
      protocol: (u) => new URL(u.href.replace("https:", "http:")),
      path: (u) => new URL(`${u.pathname}/x`, u.origin),
      search: (u) => new URL(`${u.href}?k=v`),
      hash: (u) => new URL(`${u.href}#h`),
      userinfo: (u) => new URL(u.href.replace("https://", "https://user:pw@")),
    };
    for (const component of ["RUGCHECK", "BUNDLER"]) {
      for (const [name, fn] of Object.entries(alter)) {
        const code = await refusedSetup(
          v4({
            over: {
              // An invalid key too: the origin check runs first, so the key is never examined.
              providerCredentials: { solanaTrackerApiKey: "bad key" },
              testSeams: {
                providerRequestUrl: (c: string, u: URL) => (c === component ? fn(u) : u),
              },
            } as never,
          }),
        );
        expect(code, `${component} ${name}`).toBe("PROVIDER_ORIGIN_MISMATCH");
      }
    }
  }, 300_000);

  it("T3-O02/R01: four SECURITY dispatches before the first poll; the key only on the one bundlers request", async () => {
    const { h, r } = genuine;
    expect(r.outcome, JSON.stringify(r.refusals)).toBe("DECIDED_PAPER_FLOW_ELIGIBLE");
    expect(r.security).toMatchObject({
      status: "PRESENT",
      profileLabel: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL,
    });
    // Exactly one request per provider, to the checked URL, with the reviewed headers.
    expect(h.providerCalls.map((c) => c.url).sort()).toEqual([RUG_URL, BUNDLER_URL].sort());
    const rug = h.providerCalls.find((c) => c.url === RUG_URL)!;
    const bundler = h.providerCalls.find((c) => c.url === BUNDLER_URL)!;
    expect(rug.headers).toEqual({ Accept: "application/json" });
    expect(bundler.headers).toEqual({ Accept: "application/json", "x-api-key": TRACKER_KEY });
    expect(
      h.rpcHeaders.every((x) => !Object.keys(x).some((k) => k.toLowerCase() === "x-api-key")),
    ).toBe(true);
    // Dispatch: at or after R, with the LP batch and mint account, before the first readiness poll.
    const { ledger, verification } = await bundleOf(h, r);
    expect(verification.integrity.status).toBe("VERIFIED");
    const R = R_OF(r).retrievedAtMs;
    const entries = ["LP_BATCH", "MINT_ACCOUNT", "RUGCHECK", "BUNDLER"].map(
      (c) => owned(ledger, c)!,
    );
    for (const e of entries) {
      expect(e.owner).toBe("SECURITY");
      expect(e.dispatchedAtMs).toBeGreaterThanOrEqual(R);
    }
    const [lp, , rc, bd] = entries as Doc[];
    expect(rc!.lane).toBe("RUGCHECK");
    expect(bd!.lane).toBe("SOLANA_TRACKER");
    // Dispatched together right after the enumeration decided, not behind the 2,500 ms RPC pacing
    // that delays the LP batch, and before the readiness wait (D waits for all four).
    const decided = r.decision.state!.enumeration.decidedAtMs as number;
    expect(rc!.dispatchedAtMs).toBe(decided);
    expect(bd!.dispatchedAtMs).toBe(decided);
    expect(rug.at).toBe(decided);
    expect(bundler.at).toBe(decided);
    expect(lp!.dispatchedAtMs).toBeGreaterThanOrEqual(rc!.dispatchedAtMs);
    expect(lp!.seq).toBeGreaterThan(bd!.seq);
    expect(r.decision.decisionTimeMs!).toBeGreaterThanOrEqual(
      Math.max(...entries.map((e) => e.completedAtMs as number)),
    );
    // The SOLANA_RPC count equals V3's for the same script.
    const v3run = await compose(v3());
    expect(h.calls.length).toBe(v3run.h.calls.length);
    expect(v3run.h.providerCalls).toHaveLength(0);
    // The key: in no file the run wrote, so in no ledger, bundle or report.
    for (const file of allFiles(h.root)) {
      expect(readFileSync(file).includes(TRACKER_KEY), file).toBe(false);
    }
    const lc = lifecycleOf(r);
    expect(lc.profile.label).toBe(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL);
    expect(Object.keys(lc.security.requests).sort()).toEqual(
      ["BUNDLER", "LP_BATCH", "MINT_ACCOUNT", "RUGCHECK"].sort(),
    );
    expect(readJson(resultDir(r), f.manifest).version).toBe(4);
  }, 300_000);

  it("T3-Q01: a genuine V4 run is QUALIFIED with the recomputed Gate 11 inputs; flags false", async () => {
    const { h, r } = genuine;
    const v = await verifyV3(h, r);
    expect(v).toMatchObject({
      status: "VERIFIED",
      codes: [],
      outcome: "DECIDED_PAPER_FLOW_ELIGIBLE",
    });
    expect(v.security).toMatchObject({ status: "VERIFIED", findings: [] });
    const x = v.qualification!;
    expect(x.status).toBe("QUALIFIED");
    expect(x.reasons).toEqual([]);
    expect(x.gate11Inputs).toEqual({
      source: "RECOMPUTED_FROM_SEALED_EVIDENCE_AT_D",
      decisionTimeMs: r.decision.decisionTimeMs,
      candidateMint: CANDIDATE,
      rugScore: x.projection!.security!.providerValues!.rugScore,
      hasDangerRisk: false,
      top10HolderPct: 0.09,
      holdersCount: 450,
      bundlerPct: 0.02,
      bundlerProvenance: "PROVIDER_REPORTED_UNVERIFIED",
      bundlerMetric: "INITIAL_LAUNCH_ALLOCATION_PROXY",
      requireVerifiedHolders: true,
      thresholdsApplied: false,
      strategyGateAdmitted: false,
    });
    expect(typeof x.gate11Inputs!.rugScore).toBe("number");
    expect(Object.values(x.flags).every((flag) => flag === false)).toBe(true);
    expect(Object.values(r.nonCertifications).every((flag) => flag === false)).toBe(true);
    const bound = await bundleOf(h, r);
    // T3 revision 4: V4 seals schema 3 (the schema 2 content plus the detection policy).
    expect(bound.schema).toMatchObject({
      evidenceSchemaVersion: 3,
      requirementPolicy: CPMM_T3_REQUIREMENT_POLICY_V1,
      responseDetectionPolicyId: "CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1",
    });
    expect(v.security?.responseDetectionPolicyId).toBe(
      "CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1",
    );
    expect(bound.schema!.captureLedger!.map((e) => e.purpose).sort()).toEqual(
      Object.values(CPMM_SECURITY_PURPOSES).slice().sort(),
    );
    expect(bound.verification.scoped).toMatchObject({
      rugCheckRequirement: "REQUIRED",
      bundlerRequirement: "REQUIRED",
      securityRequirementsComplete: true,
      requirementCodes: [],
    });
    // The composition's own after-seal verification carries the same report.
    expect((r.resultBundle!.verification as typeof v).qualification).toEqual(x);
  }, 300_000);

  it("T3-Q02/Q03: a missing required field is EVIDENCE_UNUSABLE; Gate 11-failing values stay QUALIFIED", async () => {
    const missing = await runQ(
      v4(
        {},
        {},
        {
          rug: () => {
            const report = rugReport();
            delete report.totalHolders;
            return Response.json(report);
          },
        },
      ),
    );
    expect(missing.v.qualification).toMatchObject({
      status: "NOT_QUALIFIED",
      primaryClass: "EVIDENCE_MISSING",
      reasons: ["EVIDENCE_UNUSABLE:RUGCHECK:REQUIRED_FIELD_MISSING:holdersCount"],
      gate11Inputs: null,
    });
    const failing = await runQ(
      v4(
        {},
        {},
        {
          rug: () =>
            Response.json(
              rugReport({
                score: 900,
                score_normalised: 90,
                risks: [{ name: "danger risk", level: "danger" }],
                topHolders: [
                  { address: "HOLDER_A", pct: 60 },
                  { address: "HOLDER_B", pct: 30 },
                ],
              }),
            ),
          bundler: () =>
            Response.json(syntheticSolanaTrackerBundlersPayload({ initialPercentage: 95 })),
        },
      ),
    );
    expect(failing.v.qualification!.status).toBe("QUALIFIED");
    expect(failing.v.qualification!.gate11Inputs).toMatchObject({
      hasDangerRisk: true,
      top10HolderPct: 0.9,
      bundlerPct: 0.95,
      thresholdsApplied: false,
      strategyGateAdmitted: false,
    });
  }, 300_000);

  it("T3-R02/R03: an unusable enumeration dispatches no provider call; a second dispatch is refused by its ceiling", async () => {
    const unusable = await compose(v4({ slotStatus: 503 }));
    expect(unusable.r.decision.captured).toBe(false);
    expect(unusable.h.providerCalls).toHaveLength(0);
    const second = await compose(
      v4({ over: { testSeams: { secondProviderDispatch: () => true } } as never }),
    );
    expect(second.h.providerCalls).toHaveLength(2);
    expect(lifecycleOf(second.r).security.observerFailures.slice().sort()).toEqual([
      "SECOND_DISPATCH_REFUSED:RUGCHECK_ATTEMPT_CEILING_REACHED",
      "SECOND_DISPATCH_REFUSED:SOLANA_TRACKER_ATTEMPT_CEILING_REACHED",
    ]);
  }, 300_000);

  it("T3-S01/S06: a RugCheck 429 before capture: no decision, no bundle; diagnostics from recorded fields only", async () => {
    const { h, r } = await compose(v4({}, {}, { rug: () => status429() }));
    expect(r.decision.captured).toBe(false);
    expect(["DECISION_NOT_CAPTURED", "OBSERVATION_ENDED_BEFORE_DECISION"]).toContain(r.outcome);
    expect(r.run!.status).toBe("FAILED");
    expect(r.run!.firstFailure).toMatchObject({ stage: "OBSERVATION", code: "SESSION_STOPPED" });
    expect(r.run!.session.stopReason).toBe("HTTP_429_RECEIVED");
    expect(r.security).toEqual({
      role: "SECURITY",
      status: "ABSENT",
      reason: "DECISION_NOT_CAPTURED",
    });
    expect(existsSync(path.join(h.root, "data", "research", "cpmm-security"))).toBe(false);
    // The sealed observation session ledger retains the provider entry.
    const src = sourcesOf(h, r);
    const obs = readJson(src.observation!, CPMM_EVIDENCE_FILES.sessionLedger);
    const entry = (obs.window.value as Doc[]).find((w) => w.lane === "RUGCHECK")!;
    expect(entry).toMatchObject({
      purpose: "RUGCHECK_REPORT",
      owner: "SECURITY",
      httpStatus: 429,
      error: "HTTP_429_RECEIVED",
    });
    // Q (when present) carries no provider reason.
    const v = await verifyV3(h, r);
    const reasons = v.qualification?.reasons ?? [];
    expect(reasons.some((x) => /RUGCHECK|BUNDLER/.test(x))).toBe(false);
    expect(v.qualification?.gate11Inputs ?? null).toBeNull();
  }, 300_000);

  it("T3-S02/S03: a 429 in the same millisecond as D: stop first gives no decision; capture first keeps it", async () => {
    const stopFirst = await compose(
      v4(PENDING_AT_F, {}, { rug: (h) => answerAt(h, F_DEFAULT, status429) }),
    );
    expect(stopFirst.r.decision.captured).toBe(false);
    expect(stopFirst.r.run!.session.stopReason).toBe("HTTP_429_RECEIVED");
    expect(stopFirst.r.security).toMatchObject({
      status: "ABSENT",
      reason: "DECISION_NOT_CAPTURED",
    });

    const { h, r, v } = await runQ(
      v4(PENDING_AT_F, {}, { rug: (h) => answerAfterPollAt(h, F_DEFAULT, status429) }),
    );
    const D = r.decision.decisionTimeMs!;
    expect(D).toBe(F_DEFAULT);
    expect(r.outcome).toBe("DECIDED_REFUSED");
    expect(r.run!.status).toBe("FAILED");
    expect(r.run!.session.stopReason).toBe("HTTP_429_RECEIVED");
    expect(r.security?.status).toBe("PRESENT");
    const { ledger, schema } = await bundleOf(h, r);
    const rug = owned(ledger, "RUGCHECK")!;
    expect(rug).toMatchObject({ completedAtMs: D, error: "HTTP_429_RECEIVED", httpStatus: 429 });
    const captured = schema!.captureLedger!.find((e) => e.seq === rug.seq)!;
    expect(captured.completedAtMs).toBeNull();
    expect(v.security?.status).toBe("VERIFIED");
    expect(v.qualification).toMatchObject({
      status: "NOT_QUALIFIED",
      primaryClass: "FLOW_NOT_ELIGIBLE",
    });
    expect(v.qualification!.reasons).toEqual(
      expect.arrayContaining([
        "FLOW_NOT_ELIGIBLE",
        "MISSING_REQUIRED_EVIDENCE:RUGCHECK:NOT_COMPLETE_BY_D",
        "MISSING_REQUIRED_EVIDENCE:RUGCHECK:ERROR:HTTP_429_RECEIVED",
      ]),
    );
    expect(v.qualification!.gate11Inputs).toBeNull();
  }, 300_000);

  it("T3-S04/S05: a Solana Tracker 429 after D; redirects before and after capture are never followed", async () => {
    const after = await runQ(
      v4(PENDING_AT_F, {}, { bundler: (h) => answerAt(h, F_DEFAULT + 300, status429) }),
    );
    const D = after.r.decision.decisionTimeMs!;
    expect(after.r.outcome).toBe("DECIDED_REFUSED");
    const bundler = owned((await bundleOf(after.h, after.r)).ledger, "BUNDLER")!;
    expect(bundler.completedAtMs).toBeGreaterThan(D);
    expect(after.v.qualification!.reasons).toEqual(
      expect.arrayContaining([
        "MISSING_REQUIRED_EVIDENCE:BUNDLER:NOT_COMPLETE_BY_D",
        "MISSING_REQUIRED_EVIDENCE:BUNDLER:ERROR:HTTP_429_RECEIVED",
      ]),
    );
    const redirect = () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://elsewhere.example.test/" },
      });
    const opaque = () =>
      Object.defineProperty(new Response(null, { status: 200 }), "type", {
        value: "opaqueredirect",
      });
    const followed = () => Object.defineProperty(Response.json({}), "redirected", { value: true });
    for (const [name, make] of [
      ["302", redirect],
      ["opaque", opaque],
      ["redirected", followed],
    ] as const) {
      const before = await compose(v4({}, {}, { rug: () => make() }));
      expect(before.r.decision.captured, name).toBe(false);
      expect(before.r.run!.session.stopReason, name).toBe("HTTP_REDIRECT_REJECTED");
      expect(before.h.providerCalls.map((c) => c.url).sort()).toEqual(
        [RUG_URL, BUNDLER_URL].sort(),
      );
      const late = await compose(
        v4(PENDING_AT_F, {}, { bundler: (h) => answerAt(h, F_DEFAULT + 300, () => make()) }),
      );
      expect(late.r.decision.captured, name).toBe(true);
      expect(late.r.outcome, name).toBe("DECIDED_REFUSED");
      expect(late.r.run!.session.stopReason, name).toBe("HTTP_REDIRECT_REJECTED");
      // The key went to the one checked URL only.
      expect(
        late.h.providerCalls.filter((c) => "x-api-key" in c.headers).map((c) => c.url),
      ).toEqual([BUNDLER_URL]);
    }
  }, 600_000);

  it("T3-D01/T02: provider completion at D before capture is complete by D; QUALIFIED at D = F", async () => {
    const { h, r, v } = await runQ(
      v4(
        PENDING_AT_F,
        {},
        {
          rug: (h) => answerAt(h, F_DEFAULT, () => Response.json(rugReport())),
        },
      ),
    );
    const D = r.decision.decisionTimeMs!;
    expect(D).toBe(F_DEFAULT);
    const { ledger, schema } = await bundleOf(h, r);
    const rug = owned(ledger, "RUGCHECK")!;
    expect(rug.completedAtMs).toBe(D);
    expect(schema!.captureLedger!.find((e) => e.seq === rug.seq)!.completedAtMs).toBe(D);
    expect(v.qualification!.status).toBe("QUALIFIED");
  }, 300_000);

  it("T3-D02/D03/D04: capture before the same-millisecond completion; the capture ledger is bound", async () => {
    const { h, r, v } = await runQ(
      v4(
        PENDING_AT_F,
        {},
        {
          rug: (h) => answerAfterPollAt(h, F_DEFAULT, () => Response.json(rugReport())),
        },
      ),
    );
    const D = r.decision.decisionTimeMs!;
    expect(D).toBe(F_DEFAULT);
    const { ledger, schema, verification } = await bundleOf(h, r);
    const rug = owned(ledger, "RUGCHECK")!;
    expect(rug.completedAtMs).toBe(D);
    expect(schema!.captureLedger!.find((e) => e.seq === rug.seq)!.completedAtMs).toBeNull();
    expect(verification.recomputation.recomputed).toMatchObject({
      rugCheck: { code: "COMPLETED_AFTER_DECISION" },
    });
    expect(v.security?.status).toBe("VERIFIED");
    expect(v.qualification!.reasons).toContain(
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:NOT_COMPLETE_BY_D",
    );
    expect(v.qualification!.status).toBe("NOT_QUALIFIED");

    // D03: the sealed capture ledger edited to show the entry complete (claims re-derived).
    const editCapture = (read: (rel: string) => Doc, write: (rel: string, d: unknown) => void) => {
      const plan = read(S.plan);
      const e = (plan.captureLedger as Doc[]).find((x) => x.seq === rug.seq)!;
      e.completedAtMs = D;
      e.httpStatus = 200;
      e.bodyComplete = true;
      write(S.plan, plan);
    };
    const edited = resealFiles(h, r, editCapture);
    const recomputed = (await verifyCpmmSecurityEvidenceForBinding(edited)).verification
      .recomputation.recomputed;
    const resealed = resealFiles(h, r, (read, write) => {
      editCapture(read, write);
      const claims = read(S.runtimeClaims);
      claims.claim = recomputed;
      write(S.runtimeClaims, claims);
    });
    const d03 = await rebound(h, r, resealed);
    expect(d03.security?.status).not.toBe("VERIFIED");
    expect(d03.security?.findings).toContain(`CAPTURE_LEDGER_MISMATCH:${rug.seq}`);
    // T3 revision 4: that was a schema 3 bundle. The same tamper of the bundle downgraded to
    // schema 2 (detection policy removed, otherwise unchanged) is refused the same way.
    expect(schema!.evidenceSchemaVersion).toBe(3);
    const downgrade = (read: (rel: string) => Doc, write: (rel: string, d: unknown) => void) => {
      const plan = read(S.plan);
      delete plan.responseDetectionPolicy;
      write(S.plan, plan);
      const m = read(S.manifest);
      m.evidenceSchemaVersion = 2;
      write(S.manifest, m);
    };
    const asSchema2 = await rebound(h, r, resealFiles(h, r, downgrade));
    expect(asSchema2.security?.status).toBe("VERIFIED");
    expect(asSchema2.qualification!.reasons).toEqual(v.qualification!.reasons);
    const recomputed2 = (
      await verifyCpmmSecurityEvidenceForBinding(
        resealFiles(h, r, (read, write) => {
          downgrade(read, write);
          editCapture(read, write);
        }),
      )
    ).verification.recomputation.recomputed;
    const tampered2 = resealFiles(h, r, (read, write) => {
      downgrade(read, write);
      editCapture(read, write);
      const claims = read(S.runtimeClaims);
      claims.claim = recomputed2;
      write(S.runtimeClaims, claims);
    });
    expect((await verifyCpmmSecurityEvidenceForBinding(tampered2)).schema).toMatchObject({
      evidenceSchemaVersion: 2,
      responseDetectionPolicyId: null,
    });
    const d03v2 = await rebound(h, r, tampered2);
    expect(d03v2.security?.status).not.toBe("VERIFIED");
    expect(d03v2.security?.findings).toContain(`CAPTURE_LEDGER_MISMATCH:${rug.seq}`);

    // D04: a final ledger entry complete at capture whose completion time was altered.
    const lp = owned(ledger, "LP_BATCH")!;
    const moved = resealFiles(h, r, (read, write) => {
      const l = read(S.ledger);
      const e = (l.entries as Doc[]).find((x) => x.seq === lp.seq)!;
      e.completedAtMs = (e.completedAtMs as number) - 1;
      write(S.ledger, l);
    });
    const d04 = await rebound(h, r, moved);
    expect(d04.security?.status).not.toBe("VERIFIED");
    expect(
      [...(d04.security?.findings ?? [])].some((x) => /CAPTURE_LEDGER_TRANSITION/.test(x)),
      JSON.stringify(d04.security?.findings),
    ).toBe(true);
  }, 300_000);

  it("T3-L01: a provider timeout and a network error are row 9 errors; the other components are unchanged", async () => {
    const { v } = await runQ(
      v4(
        {},
        {},
        {
          rug: () => new Promise<Response>(() => undefined),
          bundler: () => Promise.reject(new TypeError("synthetic network failure")),
        },
      ),
    );
    const reasons = v.qualification!.reasons;
    expect(reasons).toContain("MISSING_REQUIRED_EVIDENCE:RUGCHECK:ERROR:REQUEST_TIMED_OUT");
    expect(reasons.some((x) => x.startsWith("MISSING_REQUIRED_EVIDENCE:BUNDLER:ERROR:"))).toBe(
      true,
    );
    expect(
      reasons.some((x) => /LP_BATCH|MINT_ACCOUNT|MINT_AUTHORITY|FREEZE|TOKEN_PROGRAM/.test(x)),
    ).toBe(false);
    expect(v.qualification!.gate11Inputs).toBeNull();
  }, 300_000);

  it("T3-T01: an overshoot D = F + 400 with providers complete by D is STALE_DATA, never QUALIFIED", async () => {
    const s = v4({}, { lpDelayMs: null, mintDelayMs: 300 });
    const h0 = harness(s);
    const timers: PaperRequestSessionTimers = {
      setTimeout: (fn, ms) =>
        h0.timers.setTimeout(fn, ms <= 100 && h0.state.now + ms === F_DEFAULT ? ms + 400 : ms),
      clearTimeout: (handle) => h0.timers.clearTimeout(handle),
    };
    const options = { ...h0.options(), timers } as CpmmActiveWindowCompositionOptions;
    const r = await drive(h0, s, runCpmmActiveWindowComposition(options));
    runs.push({ h: h0, r });
    expect(r.decision.decisionTimeMs).toBe(F_DEFAULT + 400);
    expect((r.verifiedAfterCapture as Doc).reconciliation.blocking).toContain("STALE_DATA");
    const v = await verifyV3(h0, r);
    expect(v.qualification!.status).not.toBe("QUALIFIED");
    expect(v.qualification!.primaryClass).toBe("FLOW_NOT_ELIGIBLE");
    // Providers evaluated at the recorded D, usable by themselves.
    const parts = v.qualification!.projection!.security!.scoped!.parts;
    expect(parts.RUGCHECK).toMatchObject({ ok: true });
    expect(parts.BUNDLER).toMatchObject({ ok: true });
  }, 300_000);

  it("T3-B01/B03/B04: size limits, an inconclusive scan and the transaction recorder", async () => {
    const declared = await runQ(
      v4(
        {},
        {},
        {
          rug: () =>
            new Response("{}", {
              status: 200,
              headers: { "content-length": String(5 * 1024 * 1024) },
            }),
        },
      ),
    );
    expect(declared.v.qualification!.reasons).toContain(
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_NOT_READ",
    );
    const streamed = await runQ(
      v4({}, {}, { rug: () => new Response(`"${"a".repeat(4 * 1024 * 1024 + 16)}"`) }),
    );
    const streamedBundle = await bundleOf(streamed.h, streamed.r);
    expect(
      streamed.v.qualification!.reasons,
      JSON.stringify([
        streamedBundle.verification.retention.components?.RUGCHECK,
        owned(streamedBundle.ledger, "RUGCHECK"),
      ]),
    ).toContain("MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD");
    // B03: more than 4,096 44-character base64-alphabet strings in an otherwise valid report.
    const many = Array.from({ length: 4_200 }, (_, i) => `A${String(i).padStart(43, "0")}`);
    const scan = await runQ(v4({}, {}, { rug: () => Response.json(rugReport({ extra: many })) }));
    const scanBundle = await bundleOf(scan.h, scan.r);
    expect(scanBundle.verification.retention.components?.RUGCHECK).toMatchObject({
      response: "WITHHELD",
    });
    expect(scan.v.security?.status).toBe("VERIFIED");
    expect(scan.v.qualification!.reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD",
    ]);
    expect(scanBundle.verification.scoped.lpAndAuthoritiesSatisfied).toBe(true);
    // B04: both provider exchanges are counted keys with no stored body.
    const { h, r } = genuine;
    const obsDir = sourcesOf(h, r).observation!;
    const session = readJson(obsDir, CPMM_EVIDENCE_FILES.sessionLedger);
    const counts = session.countsByLaneOwnerPurpose as Record<string, number>;
    expect(counts["RUGCHECK|SECURITY|RUGCHECK_REPORT"]).toBe(1);
    expect(counts["SOLANA_TRACKER|SECURITY|SOLANA_TRACKER_BUNDLERS"]).toBe(1);
    const byKey = (session.otherExchanges as { byKey: Doc[] }).byKey;
    expect(byKey.filter((k) => k.owner === "SECURITY" && k.lane !== "SOLANA_RPC")).toEqual([
      { lane: "RUGCHECK", owner: "SECURITY", purpose: "RUGCHECK_REPORT", count: 1 },
      { lane: "SOLANA_TRACKER", owner: "SECURITY", purpose: "SOLANA_TRACKER_BUNDLERS", count: 1 },
    ]);
    const index = JSON.stringify(readJson(obsDir, CPMM_EVIDENCE_FILES.exchangeIndex));
    expect(index.includes("RUGCHECK")).toBe(false);
    expect(index.includes("SOLANA_TRACKER")).toBe(false);
  }, 600_000);

  it("T3-V01/V02/V04: claim and ledger tampers and a version pairing mismatch fail the role", async () => {
    const { h, r } = genuine;
    // V01: one metric changed in the sealed claim, resealed.
    const claim = resealFiles(h, r, (read, write) => {
      const c = read(S.runtimeClaims);
      c.claim.bundler.bundlerPct = 0.5;
      write(S.runtimeClaims, c);
    });
    const v01 = await rebound(h, r, claim);
    expect(v01.security?.status).not.toBe("VERIFIED");
    expect(v01.qualification).toMatchObject({ status: "NOT_EVALUABLE", gate11Inputs: null });
    // V02: a provider purpose moved to the wrong lane.
    const lane = resealFiles(h, r, (read, write) => {
      const l = read(S.ledger);
      const e = (l.entries as Doc[]).find((x) => x.purpose === "RUGCHECK_REPORT")!;
      e.lane = "SOLANA_TRACKER";
      write(S.ledger, l);
    });
    expect((await rebound(h, r, lane)).security?.status).not.toBe("VERIFIED");
    // V04: a version 4 result linked to a bundle that declares schema 1.
    const pairing = resealFiles(h, r, (read, write) => {
      const m = read(S.manifest);
      m.evidenceSchemaVersion = 1;
      write(S.manifest, m);
    });
    const v04 = await rebound(h, r, pairing);
    expect(v04.security?.status).not.toBe("VERIFIED");
  }, 300_000);

  it("A15 (T3 revision 4): manifest 4 pairs with schema 2 or 3; manifest 3 with schema 3 and manifest 4 with schema 1 do not", async () => {
    const { h, r } = genuine;
    const base = await verifyV3(h, r);
    expect((await bundleOf(h, r)).schema!.evidenceSchemaVersion).toBe(3);
    expect(base.security?.status).toBe("VERIFIED");
    expect(base.security?.responseDetectionPolicyId).toBe(
      "CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V1",
    );
    expect(base.qualification!.status).toBe("QUALIFIED");
    // Manifest 4 with schema 2: the same bundle without the detection policy (link-free bodies).
    const schema2 = resealFiles(h, r, (read, write) => {
      const plan = read(S.plan);
      delete plan.responseDetectionPolicy;
      write(S.plan, plan);
      const m = read(S.manifest);
      m.evidenceSchemaVersion = 2;
      write(S.manifest, m);
    });
    const v2 = await rebound(h, r, schema2);
    expect(v2.security?.status).toBe("VERIFIED");
    expect(v2.security).not.toHaveProperty("responseDetectionPolicyId");
    expect(v2.qualification!.status).toBe("QUALIFIED");
    expect(v2.qualification!.gate11Inputs).toEqual(base.qualification!.gate11Inputs);
    // Manifest 3 with schema 3, and manifest 4 with schema 1 (each linked to the other's bundle).
    const three = await compose(v3());
    expect((await bundleOf(three.h, three.r)).schema!.evidenceSchemaVersion).toBe(1);
    const m3s3 = await rebound(three.h, three.r, securityDirOf(h, r)!);
    expect(m3s3.security?.findings).toContain("SECURITY_SCHEMA_VERSION_MISMATCH");
    const m4s1 = await rebound(h, r, securityDirOf(three.h, three.r)!);
    expect(m4s1.security?.findings).toContain("SECURITY_SCHEMA_VERSION_MISMATCH");
  }, 600_000);

  it("T3R4-OVERLAP (Q): an RPC URL also supplied as a secret keeps the legacy rule; alone it lets links qualify", async () => {
    const LINK = "https://ipfs.io/ipfs/bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
    const withLink = (extra: Scenario = {}) =>
      runQ(v4(extra, {}, { rug: () => Response.json(rugReport({ tokenMeta: { uri: LINK } })) }));
    // Endpoint role only: the ordinary link is retained and Q qualifies.
    const alone = await withLink();
    expect(
      ((await bundleOf(alone.h, alone.r)).verification.retention.components as Doc).RUGCHECK,
    ).toMatchObject({ response: "ORIGINAL", handling: "RETAINED" });
    expect(alone.v.qualification!.status).toBe("QUALIFIED");
    // The same URL also supplied as an independent secret: the legacy 8-character rule withholds.
    const overlap = await withLink({ over: { secrets: [SECRET, RPC_URL] } });
    const bound = await bundleOf(overlap.h, overlap.r);
    expect(bound.schema!.evidenceSchemaVersion).toBe(3);
    expect((bound.verification.retention.components as Doc).RUGCHECK).toMatchObject({
      response: "WITHHELD",
      handling: "WITHHELD_SANITIZER",
    });
    expect(overlap.v.security?.status).toBe("VERIFIED");
    expect(overlap.v.qualification!.status).toBe("NOT_QUALIFIED");
    expect(overlap.v.qualification!.reasons).toEqual([
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD",
    ]);
  }, 600_000);

  it("T3R4-V: an unrecognized or misplaced detection policy is DETECTION_POLICY_UNRECOGNIZED in the security role", async () => {
    const { h, r } = genuine;
    const tampered = resealFiles(h, r, (read, write) => {
      const plan = read(S.plan);
      (plan.responseDetectionPolicy as Doc).id = "CPMM_T3_PROVIDER_RESPONSE_DETECTION_POLICY_V2";
      write(S.plan, plan);
    });
    const misplaced = resealFiles(h, r, (read, write) => {
      const m = read(S.manifest);
      m.evidenceSchemaVersion = 2;
      write(S.manifest, m);
    });
    for (const [label, dir] of [
      ["unrecognized", tampered],
      ["in a schema 2 bundle", misplaced],
    ] as const) {
      const out = await rebound(h, r, dir);
      expect(out.security?.status, label).toBe("FAILED");
      expect(out.security?.findings, label).toEqual(
        expect.arrayContaining(["DETECTION_POLICY_UNRECOGNIZED", "STAGE4B_INTEGRITY_FAILED"]),
      );
      expect(out.security?.findings, label).not.toContain("SECURITY_POLICY_UNRECOGNIZED");
      expect(out.security, label).not.toHaveProperty("responseDetectionPolicyId");
      expect(out.qualification, label).toMatchObject({
        status: "NOT_EVALUABLE",
        gate11Inputs: null,
      });
    }
  }, 300_000);

  it("T3R4-Q: under schema 3 the unread, redacted and withheld provider reasons keep their spelling", async () => {
    const reasonsOf = async (s: Scenario) => {
      const { h, r, v } = await runQ(s);
      expect((await bundleOf(h, r)).schema!.evidenceSchemaVersion).toBe(3);
      expect(v.security?.status).toBe("VERIFIED");
      expect(v.qualification!.status).toBe("NOT_QUALIFIED");
      return v.qualification!.reasons;
    };
    // Unread: a declared length over the lane limit (row 9).
    expect(
      await reasonsOf(
        v4(
          {},
          {},
          {
            rug: () =>
              new Response("{}", {
                status: 200,
                headers: { "content-length": String(5 * 1024 * 1024) },
              }),
          },
        ),
      ),
    ).toEqual([
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_NOT_READ",
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:ERROR:RESPONSE_TOO_LARGE",
      "MISSING_REQUIRED_EVIDENCE:RUGCHECK:RESPONSE_INCOMPLETE",
    ]);
    // Redacted: the Tracker key echoed in the RugCheck body (row 10).
    expect(
      await reasonsOf(v4({}, {}, { rug: () => Response.json(rugReport({ echo: TRACKER_KEY })) })),
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD"]);
    // Withheld: the configured RPC endpoint echoed in the bundlers body (row 10).
    expect(
      await reasonsOf(
        v4(
          {},
          {},
          {
            bundler: () =>
              Response.json(syntheticSolanaTrackerBundlersPayload({ echo: `https://${HOST}` })),
          },
        ),
      ),
    ).toEqual(["MISSING_REQUIRED_EVIDENCE:BUNDLER:BODY_WITHHELD"]);
  }, 600_000);

  it("T3-C01: a key or origin echoed in a provider body is redacted or withheld; the key is in no file", async () => {
    const { h, r } = await compose(
      v4(
        {},
        {},
        {
          rug: () =>
            Response.json(rugReport({ echo: `${CPMM_SOLANA_TRACKER_ORIGIN}?k=${TRACKER_KEY}` })),
          bundler: () =>
            Response.json(
              syntheticSolanaTrackerBundlersPayload({ echo: TRACKER_KEY.toUpperCase() }),
            ),
        },
      ),
    );
    const bound = await bundleOf(h, r);
    expect(bound.verification.integrity.status).toBe("VERIFIED");
    for (const c of ["RUGCHECK", "BUNDLER"] as const) {
      expect(["REDACTED", "WITHHELD"]).toContain(
        (bound.verification.retention.components as Doc)[c].response,
      );
    }
    for (const file of allFiles(h.root)) {
      const text = readFileSync(file, "utf8").toLowerCase();
      expect(text.includes(TRACKER_KEY.toLowerCase()), file).toBe(false);
    }
    // The fixture's own "SYNTHETIC" labels share the credentials' first 8 characters: withheld.
    const labelled = await compose(
      v4({}, {}, { rug: () => Response.json(syntheticRugCheckReport({ mint: CANDIDATE })) }),
    );
    expect(
      ((await bundleOf(labelled.h, labelled.r)).verification.retention.components as Doc).RUGCHECK,
    ).toMatchObject({ response: "WITHHELD", handling: "WITHHELD_SANITIZER" });
  }, 300_000);

  it("T3-C01 (origin only, revision 4): an echoed reviewed origin is retained; the configured RPC origin is withheld", async () => {
    // At 2e22e8f (schema 2) the configured RPC URL was detected by its first 8 characters
    // ("https://"), so any https URL withheld a provider body. Schema 3 (T3 revision 4) detects a
    // configured URL by its endpoint prefix: the reviewed provider origins are ordinary links.
    const origins = await compose(
      v4(
        {},
        {},
        {
          rug: () => Response.json(rugReport({ echo: CPMM_RUGCHECK_ORIGIN })),
          bundler: () =>
            Response.json(
              syntheticSolanaTrackerBundlersPayload({ echo: CPMM_SOLANA_TRACKER_ORIGIN }),
            ),
        },
      ),
    );
    const bound = await bundleOf(origins.h, origins.r);
    expect(bound.schema).toMatchObject({ evidenceSchemaVersion: 3 });
    expect(bound.verification.integrity.status).toBe("VERIFIED");
    for (const c of ["RUGCHECK", "BUNDLER"] as const) {
      expect((bound.verification.retention.components as Doc)[c]).toMatchObject({
        response: "ORIGINAL",
        handling: "RETAINED",
      });
    }
    const q = (await verifyV3(origins.h, origins.r)).qualification!;
    expect(q.status).toBe("QUALIFIED");
    expect(q.reasons).toEqual([]);
    for (const file of allFiles(origins.h.root)) {
      const text = readFileSync(file, "utf8").toLowerCase();
      expect(text.includes(TRACKER_KEY.toLowerCase()), file).toBe(false);
    }
    const rugRun = async (echo: string) => {
      const { h, r } = await compose(v4({}, {}, { rug: () => Response.json(rugReport({ echo })) }));
      const retention = ((await bundleOf(h, r)).verification.retention.components as Doc).RUGCHECK;
      return { retention, q: (await verifyV3(h, r)).qualification! };
    };
    // The bare host and an unrelated https URL are retained.
    for (const echo of [new URL(CPMM_RUGCHECK_ORIGIN).host, "https://example.test/logo.png"]) {
      expect((await rugRun(echo)).retention, echo).toMatchObject({
        response: "ORIGINAL",
        handling: "RETAINED",
      });
    }
    // The configured RPC endpoint (scheme and authority, no key) is still withheld, and blocks Q.
    const echoed = await rugRun(`https://${HOST}`);
    expect(echoed.retention).toMatchObject({
      response: "WITHHELD",
      handling: "WITHHELD_SANITIZER",
    });
    expect(echoed.q.status).toBe("NOT_QUALIFIED");
    expect(echoed.q.reasons).toContain("MISSING_REQUIRED_EVIDENCE:RUGCHECK:BODY_WITHHELD");
  }, 600_000);

  it("T3-H01: V1 to V3 make no provider request and keep their versions and Q output", async () => {
    for (const over of [{}, { limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 }]) {
      const { h, r } = await compose({ ...ACTIVE, over });
      expect(h.providerCalls).toHaveLength(0);
      expect(readJson(resultDir(r), f.manifest).version).not.toBe(4);
    }
    const three = await compose(v3());
    expect(three.h.providerCalls).toHaveLength(0);
    expect(readJson(resultDir(three.r), f.manifest).version).toBe(3);
    const v = await verifyV3(three.h, three.r);
    expect(v.qualification!.status).toBe("REQUIREMENTS_UNDECIDED");
    expect("gate11Inputs" in v.qualification!).toBe(false);
    expect((await bundleOf(three.h, three.r)).schema).toMatchObject({
      evidenceSchemaVersion: 1,
      requirementPolicy: null,
      captureLedger: null,
    });
  }, 300_000);
});

// ---------------------------------------------------------------------------------------------
// S0: V4 byte-identity goldens for the V5 offline foundation (V4-R3). Captured at 9cc5078 before
// any V5 change. One representative run per existing profile (V1 to V4), with the fake transports
// and virtual clock above. The golden records, per run, the SHA-256 of every sealed file (the run's
// temporary root normalized) and of its verification. Set V5_S0_WRITE_GOLDENS=1 to (re)write it.
// ---------------------------------------------------------------------------------------------

const S0_GOLDEN = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "__goldens__",
  "v4-s0-composition.json",
);

describe("S0: V4 byte-identity goldens (V4-R3)", () => {
  beforeAll(async () => {
    const [pda] = await PublicKey.findProgramAddress(
      [Buffer.from(CPMM_LP_MINT_SEED_PINNED), new PublicKey(FIXTURE_CPMM_POOL_ADDRESS).toBytes()],
      new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
    );
    LP_MINT = pda.toBase58();
  });

  const normalize = (text: string, roots: readonly string[]) => {
    let t = text;
    for (const root of roots) {
      for (const form of [root.split("\\").join("\\\\"), root, root.split("\\").join("/")]) {
        t = t.split(form).join("<ROOT>");
      }
    }
    return t;
  };
  const json = (v: unknown) =>
    JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `${x.toString()}n` : x));

  const capture = async (s: Scenario, secured: boolean) => {
    const { h, r } = await compose(s);
    const roots = [h.root, TMP];
    const files: Record<string, string> = {};
    for (const f of allFiles(h.root).sort()) {
      const rel = path.relative(h.root, f).split(path.sep).join("/");
      files[rel] = sha(normalize(readFileSync(f).toString("utf8"), roots));
    }
    const v = secured ? await verifyV3(h, r) : verifyResult(h, r);
    return {
      outcome: r.outcome,
      files,
      verification: {
        status: v.status,
        codes: [...v.codes],
        sha256: sha(normalize(json(v), roots)),
      },
    };
  };

  it("V1 to V4 runs reproduce the 9cc5078 golden byte for byte", async () => {
    const actual = {
      V1: await capture(ACTIVE, false),
      V2: await capture(
        { ...ACTIVE, over: { limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V2 } },
        false,
      ),
      V3: await capture(v3(), true),
      V4: await capture(v4(), true),
    };
    if (process.env.V5_S0_WRITE_GOLDENS === "1") {
      writeFileSync(S0_GOLDEN, `${JSON.stringify(actual, null, 2)}\n`, { flag: "wx" });
    }
    expect(existsSync(S0_GOLDEN)).toBe(true);
    expect(actual).toEqual(JSON.parse(readFileSync(S0_GOLDEN, "utf8")));
  }, 300_000);
});

// ---------------------------------------------------------------------------------------------
// V5: history retrieval in the composition (contract revision 5.3; offline, synthetic)
// ---------------------------------------------------------------------------------------------

const V5_OVER = { ...V4_OVER, limits: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5 };
interface HistoryScript {
  /** Answers a history getTransaction; undefined gives the default transaction result. */
  reply?: (sig: string, req: RpcRequest, h: Harness) => Promise<Response> | Response | undefined;
}
const historyResult = (req: RpcRequest, sig: string, rec?: SyntheticHistoryRecord) =>
  new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: txResult(sig, rec?.slot ?? SLOT - 50, rec?.blockTime ?? Math.floor(T0 / 1000) - 10),
    }),
    { status: 200 },
  );
/** V5: V4's providers and security, plus answers for the bootstrap page's signatures. */
const v5 = (extra: Scenario = {}, script: SecurityScript = {}, history: HistoryScript = {}) => {
  const page = Array.isArray(extra.bootstrapPage) ? extra.bootstrapPage : [A, OLDER];
  const bySig = new Map(page.map((x) => [x.signature, x]));
  const sec = securityRpc(script);
  return {
    ...ACTIVE,
    provider: providerFetch(),
    ...extra,
    rpc: (req: RpcRequest, h: Harness) => {
      const sig = req.params[0];
      if (req.method === "getTransaction" && typeof sig === "string" && bySig.has(sig)) {
        return history.reply?.(sig, req, h) ?? historyResult(req, sig, bySig.get(sig));
      }
      return extra.rpc?.(req, h) ?? sec(req, h);
    },
    over: { ...V5_OVER, ...extra.over },
  } as Scenario;
};
const retrievalDirOf = (h: Harness, r: CpmmActiveWindowCompositionResult) =>
  r.retrieval?.status === "PRESENT"
    ? path.join(h.root, ...r.retrieval.relativeDir.split("/"))
    : undefined;
const verifyV5 = (
  h: Harness,
  r: CpmmActiveWindowCompositionResult,
  dir = resultDir(r),
  o: { retrievalDir?: string | null; sources?: Record<string, string> } = {},
) => {
  const securityDir = securityDirOf(h, r);
  const retrievalDir =
    o.retrievalDir === undefined ? retrievalDirOf(h, r) : (o.retrievalDir ?? undefined);
  return verifyCpmmActiveWindowResultWithSecurity(dir, {
    sources: o.sources ?? sourcesOf(h, r),
    analysisSecrets: ANALYSIS,
    ...(securityDir === undefined ? {} : { securityDir }),
    ...(retrievalDir === undefined ? {} : { retrievalDir }),
  });
};
const payloadOf = (text: string) => ({
  originalBytes: Buffer.byteLength(text),
  originalSha256: sha(text),
  storedEncoding: "utf8",
  stored: text,
  storedSha256: sha(text),
  payloadRedacted: false,
  redactions: 0,
  withheldReason: null,
});
describe("V5: history retrieval in the composition (contract revision 5.3)", () => {
  beforeAll(async () => {
    const [pda] = await PublicKey.findProgramAddress(
      [Buffer.from(CPMM_LP_MINT_SEED_PINNED), new PublicKey(FIXTURE_CPMM_POOL_ADDRESS).toBytes()],
      new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
    );
    LP_MINT = pda.toBase58();
  });
  const f = CPMM_ACTIVE_WINDOW_RESULT_FILES;
  const V5 = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5;
  const PAGE = new Set([A.signature, OLDER.signature]);
  const historyCallsOf = (h: Harness, sigs: ReadonlySet<string> = PAGE) =>
    h.calls.filter((c) => c.method === "getTransaction" && sigs.has(c.params[0] as string));
  const trackerCallsOf = (h: Harness, sigs: ReadonlySet<string> = PAGE) =>
    h.calls.filter((c) => c.method === "getTransaction" && !sigs.has(c.params[0] as string));
  /**
   * A copy of the RETRIEVAL bundle with edited exchange documents (and optionally the scheduler
   * record), consistently resealed, with the result's manifest and lifecycle rebound to it.
   */
  const forgeRetrieval = (
    h: Harness,
    r: CpmmActiveWindowCompositionResult,
    edit: (docs: Doc[]) => Doc[],
    scheduler?: (d: Doc) => void,
  ) => {
    const src = retrievalDirOf(h, r)!;
    const dir = path.join(freshRoot(), path.basename(src));
    cpSync(src, dir, { recursive: true });
    const write = (rel: string, doc: unknown) => {
      const t = `${JSON.stringify(doc, null, 2)}\n`;
      writeFileSync(path.join(dir, ...rel.split("/")), t);
      return t;
    };
    const mf = readJson(dir, "retrieval-manifest.json");
    const docs = (mf.exchanges as Doc[]).map((x) => readJson(dir, x.path as string));
    for (const x of mf.exchanges as Doc[]) rmSync(path.join(dir, ...(x.path as string).split("/")));
    if (scheduler !== undefined) {
      const s = readJson(dir, "history-scheduler.json");
      scheduler(s);
      write("history-scheduler.json", s);
    }
    const schedText = readFileSync(path.join(dir, "history-scheduler.json"), "utf8");
    const files: Doc[] = [
      {
        path: "history-scheduler.json",
        bytes: Buffer.byteLength(schedText),
        sha256: sha(schedText),
      },
    ];
    const index: Doc[] = [];
    mkdirSync(path.join(dir, "exchanges"), { recursive: true });
    for (const d of edit(docs)) {
      const p = `exchanges/${String(d.seq).padStart(6, "0")}.json`;
      const t = write(p, d);
      files.push({ path: p, bytes: Buffer.byteLength(t), sha256: sha(t) });
      index.push({ seq: d.seq, path: p });
    }
    mf.exchanges = index;
    mf.files = files;
    const digest = sha(write("retrieval-manifest.json", mf));
    const once = tamper(resultDir(r), f.manifest, (m) => {
      m.retrieval.manifestSha256 = digest;
      m.retrieval.schedulerRecordSha256 = sha(schedText);
      m.profile.schedulerRecordSha256 = sha(schedText);
    });
    const twice = tamper(once, f.lifecycle, (l) => {
      l.history.role.manifestSha256 = digest;
      l.history.role.schedulerRecordSha256 = sha(schedText);
    });
    return { resultDir: twice, retrievalDir: dir };
  };

  let present: { h: Harness; r: CpmmActiveWindowCompositionResult };
  let pair: { h: Harness; r: CpmmActiveWindowCompositionResult };
  beforeAll(async () => {
    present = await compose(v5());
    pair = await compose(v4());
  }, 300_000);

  it("V5-P01: V5 is V4 plus the history member; the run core gets V4's exact limits", () => {
    const { history, ...rest } = V5;
    expect(rest).toEqual(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4);
    expect(history).toEqual({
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
    expect(Object.isFrozen(V5.history)).toBe(true);
    expect(cpmmActiveWindowRunLimits(V5)).toEqual(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4);
    expect(cpmmActiveWindowRunLimits(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4)).toBe(
      PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4,
    );
    expect(checkCpmmActiveWindowProfile(V5, true, true, true)).toEqual([]);
    const changed = { ...V5, history: { ...V5.history, maxDispatches: 22 } };
    expect(checkCpmmActiveWindowProfile(changed, true, true, true)).toContain(
      "PROFILE_INSUFFICIENT:HISTORY",
    );
    const margin = { ...V5, history: { ...V5.history, dispatchEndBeforeEnumerationMs: 4_999 } };
    expect(checkCpmmActiveWindowProfile(margin, true, true, true)).toContain(
      "PROFILE_INSUFFICIENT:HISTORY",
    );
    // V4's digest is not V5's: a V4 result can never be read as V5.
    expect(cpmmActiveWindowProfileSha256(V5)).not.toBe(
      cpmmActiveWindowProfileSha256(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4),
    );
  });

  it("V5 setup: V5 requires security retrieval and the provider credential; a changed history constant is not V5", async () => {
    const refused = async (s: Scenario) => {
      const { h, r } = await compose(s);
      expect(r.outcome).toBe("SETUP_REFUSED");
      expect(h.calls).toHaveLength(0);
      expect(h.providerCalls).toHaveLength(0);
      expect(h.instances).toHaveLength(0);
      return r.firstFailure?.code;
    };
    expect(
      await refused({
        ...ACTIVE,
        over: { limits: V5, windowSemantics: CPMM_WINDOW_SCOPED_FAILURES },
      }),
    ).toBe("PROFILE_V5_REQUIRES_SECURITY_RETRIEVAL");
    const { providerCredentials: _pc, ...noKey } = V5_OVER;
    void _pc;
    expect(await refused({ ...ACTIVE, over: noKey })).toBe(
      "PROFILE_V5_REQUIRES_PROVIDER_CREDENTIAL",
    );
    // A history constant changed (digest no longer V5's) is refused before anything opens.
    expect(
      await refused(
        v5({
          over: {
            ...V5_OVER,
            limits: { ...V5, history: { ...V5.history, requestTimeoutMs: 4_000 } },
          } as never,
        }),
      ),
    ).toBeTypeOf("string");
  }, 300_000);

  it("V5-T19/V5-T31 (security PRESENT): version 5 with the binding; the inherited V4 provider and Q checks pass; history AVAILABLE and bound one-for-one", async () => {
    const { h, r } = present;
    expect(r.outcome).toBe("DECIDED_PAPER_FLOW_ELIGIBLE");
    expect(r.outcome).toBe(pair.r.outcome);
    expect(r.security?.status).toBe("PRESENT");
    expect(r.retrieval?.status).toBe("PRESENT");
    const m = readJson(resultDir(r), f.manifest);
    expect(m.version).toBe(5);
    expect(m.profile).toEqual({
      label: PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL,
      profileSha256: cpmmActiveWindowProfileSha256(V5),
      schedulerRecordSha256: (r.retrieval as Doc).schedulerRecordSha256,
    });
    expect(m.retrieval).toEqual(r.retrieval);
    const lc = lifecycleOf(r);
    expect(lc.profile.label).toBe(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL);
    expect(lc.profile.limits).toEqual(V5);
    expect(lc.history).toMatchObject({ H: 2, trackerCapacity: 20 });
    const state = (r.decision as Doc).state as Doc;
    expect(state.version).toBe(3);
    expect(state.history).toMatchObject({ H: 2, dispatched: 2, complete: 2, inFlight: 0 });
    const v = await verifyV5(h, r);
    expect(v).toMatchObject({ status: "VERIFIED", codes: [], outcome: r.outcome });
    // The inherited V4 provider and qualification checks, bound to V5's label and limits.
    expect(v.security).toMatchObject({ status: "VERIFIED", findings: [] });
    const q = v.qualification!;
    const q4 = (await verifyV3(pair.h, pair.r)).qualification!;
    expect(q.status).toBe("QUALIFIED");
    expect(q.reasons).toEqual([]);
    expect(q.projection!.result.manifestVersion).toBe(5);
    expect({ ...q.gate11Inputs!, decisionTimeMs: 0 }).toEqual({
      ...q4.gate11Inputs!,
      decisionTimeMs: 0,
    });
    // History: AVAILABLE, bound, two retrievals, attribution not established.
    const hv = v.history!;
    expect(hv.findings).toEqual([]);
    expect(hv.coverage).toBe("AVAILABLE");
    expect(hv.ledgerBinding).toEqual({ status: "BOUND", historyEntries: 2, bundleEntries: 2 });
    expect(hv.derived).toMatchObject({ H: 2, trackerCapacity: 20, transitions: "COMPLETE" });
    expect(hv.dispositions.map((d) => [d.signature, d.disposition])).toEqual([
      [A.signature, "RETRIEVED"],
      [OLDER.signature, "RETRIEVED"],
    ]);
    expect(Object.values(hv.attribution).every((x) => x === "NOT_ESTABLISHED")).toBe(true);
    // The composition's own after-seal verification carries the same history report.
    expect((r.resultBundle!.verification as typeof v).history).toEqual(hv);
    // History stays out of the one-minute reconciliation: the synchronous verifier (which reads
    // no retrieval bundle) recomputes the same section.
    expect(verifyResult(h, r).recomputed).toEqual(v.recomputed);
    // The 22-retrieval ceiling: history 2, the tracker at most 22 − 2.
    expect(historyCallsOf(h)).toHaveLength(2);
    expect(trackerCallsOf(h).length).toBeLessThanOrEqual(20);
    // History dispatched inside [tAck, E − 20 s).
    const tAck = h.ackAt!;
    for (const c of historyCallsOf(h)) {
      expect(c.at).toBeGreaterThanOrEqual(tAck);
      expect(c.at).toBeLessThan(tAck + E_REL - 20_000);
    }
  }, 300_000);

  it("V5-T31 (security ABSENT, the run stopped before security): the binding is present and verified; the flow result verifies", async () => {
    const { h, r } = await compose(
      v5({
        over: {
          ...V5_OVER,
          testSeams: { holdSecurityRequest: (c: string) => c === "MINT_ACCOUNT" },
        } as never,
      }),
    );
    expect(r.security?.status).toBe("ABSENT");
    const m = readJson(resultDir(r), f.manifest);
    expect(m.version).toBe(5);
    expect(m.profile.label).toBe(PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V5_LABEL);
    expect(m.profile.profileSha256).toBe(cpmmActiveWindowProfileSha256(V5));
    const v = await verifyV5(h, r);
    expect(v).toMatchObject({ status: "VERIFIED", codes: [], outcome: r.outcome });
    expect(v.security).toMatchObject({
      status: "ABSENT",
      findings: ["SECURITY_CALL_UNRESOLVED:MINT_ACCOUNT"],
    });
    expect(v.qualification!.status).not.toBe("QUALIFIED");
    expect(v.history!.findings).toEqual([]);
    expect(v.history!.coverage).toBe("AVAILABLE");
    // A wrong lifecycle label still fails the inherited profile binding with the role absent.
    const forged = tamper(resultDir(r), f.lifecycle, (l) => {
      l.profile.label = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL;
    });
    const out = await verifyV5(h, r, forged);
    expect(out.codes).toEqual(["SECURITY_ROLE:PROFILE_LABEL"]);
    expect(out.history!.findings).toContain("PROFILE_LABEL");
    expect(out.recomputed).toEqual(v.recomputed);
  }, 300_000);

  it("V5-T32: binding mismatches are history findings; a version 4 result carrying history fails", async () => {
    const { h, r } = present;
    const control = await verifyV5(h, r);
    const findingsOf = async (edit: (m: Doc) => void) => {
      const out = await verifyV5(h, r, tamper(resultDir(r), f.manifest, edit));
      // Report-only: the status, codes, recomputed section and Q are unchanged.
      expect(out.status).toBe(control.status);
      expect(out.codes).toEqual(control.codes);
      expect(out.recomputed).toEqual(control.recomputed);
      expect(out.qualification!.status).toBe(control.qualification!.status);
      expect(out.history!.coverage).toBe("REFUSED");
      return out.history!.findings;
    };
    // With security PRESENT, the V4 label also differs from the security role's V5 label.
    expect(
      await findingsOf(
        (m) => (m.profile.label = PROPOSED_ACTIVE_WINDOW_COMPOSITION_PROFILE_V4_LABEL),
      ),
    ).toEqual(["PROFILE_BINDING_MISMATCH", "PROFILE_LABEL"]);
    expect(await findingsOf((m) => (m.profile.profileSha256 = "0".repeat(64)))).toEqual([
      "PROFILE_BINDING_MISMATCH",
    ]);
    expect(await findingsOf((m) => (m.profile.schedulerRecordSha256 = "0".repeat(64)))).toEqual([
      "HISTORY_SCHEDULER_EVIDENCE_MISSING",
    ]);
    // A version 4 result read with a retrieval bundle: the history evidence is out of place.
    const v4 = await verifyV5(pair.h, pair.r, resultDir(pair.r), {
      retrievalDir: retrievalDirOf(h, r)!,
    });
    expect(v4.status).toBe("SOURCE_FAILED");
    expect(v4.codes).toContain("HISTORY_EVIDENCE_IN_V4_BUNDLE");
    expect("history" in v4).toBe(false);
  }, 300_000);

  it("R1–R5 (V5-T54–V5-T57): the RETRIEVAL bundle binds one-for-one to the verified observation ledger", async () => {
    const { h, r } = present;
    const control = await verifyV5(h, r);
    const [first, second] = control.history!.dispositions.map((d) => d.seq as number);
    const check = async (x: { resultDir: string; retrievalDir: string }) => {
      const out = await verifyV5(h, r, x.resultDir, { retrievalDir: x.retrievalDir });
      expect(out.status).toBe(control.status);
      expect(out.codes).toEqual(control.codes);
      expect(out.recomputed).toEqual(control.recomputed);
      expect(out.qualification!.status).toBe(control.qualification!.status);
      return out.history!;
    };
    // A consistent reseal with nothing changed binds.
    expect((await check(forgeRetrieval(h, r, (d) => d))).findings).toEqual([]);
    // R1: an entry of L without its bundle entry.
    const r1 = await check(forgeRetrieval(h, r, (d) => d.filter((x) => x.seq !== second)));
    expect(r1.findings).toEqual([`RETRIEVAL_LEDGER_ENTRY_MISSING:${second}`]);
    expect(r1.coverage).toBe("REFUSED");
    expect(r1.ledgerBinding.status).toBe("FINDINGS");
    // R2: a bundle entry with no entry of L.
    const r2 = await check(
      forgeRetrieval(h, r, (d) => [...d, { ...structuredClone(d[0]!), seq: 9_999 }]),
    );
    expect(r2.findings).toEqual(["RETRIEVAL_LEDGER_ENTRY_EXTRA:9999"]);
    // R3: an altered field, an altered request body, a swapped transaction signature.
    const r3a = await check(
      forgeRetrieval(h, r, (d) => {
        d[0]!.entry.dispatchedAtMs += 1;
        return d;
      }),
    );
    expect(r3a.findings).toEqual([`RETRIEVAL_LEDGER_ENTRY_ALTERED:${first}:dispatchedAtMs`]);
    const r3b = await check(
      forgeRetrieval(h, r, (d) => {
        d[0]!.requestBody = payloadOf('{"jsonrpc":"2.0","id":1,"method":"getTransaction"}');
        return d;
      }),
    );
    expect(r3b.findings).toEqual([`RETRIEVAL_LEDGER_ENTRY_ALTERED:${first}:requestBody`]);
    const r3c = await check(
      forgeRetrieval(h, r, (d) => {
        const body = JSON.parse(d[1]!.body.stored as string) as Doc;
        body.result.transaction.signatures[0] = A.signature;
        d[1]!.body = payloadOf(JSON.stringify(body));
        return d;
      }),
    );
    expect(r3c.findings).toEqual([`RETRIEVAL_LEDGER_ENTRY_ALTERED:${second}:responseIdentity`]);
    expect(r3c.dispositions.map((x) => x.disposition)).toEqual(["RETRIEVED", "EVIDENCE_INVALID"]);
    // R4: the bundle not supplied; a file altered without resealing.
    const missing = await verifyV5(h, r, resultDir(r), { retrievalDir: null });
    expect(missing.history!.findings).toContain("RETRIEVAL_BUNDLE_MISSING");
    // Without the bundle, W's reconciliation, the status, the codes and Q are unchanged.
    expect(missing.status).toBe(control.status);
    expect(missing.codes).toEqual(control.codes);
    expect(missing.recomputed).toEqual(control.recomputed);
    expect(missing.qualification).toEqual(control.qualification);
    expect(missing.history!.coverage).toBe("REFUSED");
    const altered = forgeRetrieval(h, r, (d) => d);
    writeFileSync(path.join(altered.retrievalDir, "history-scheduler.json"), "{}\n");
    const r4 = await check(altered);
    expect(r4.findings).toContain("RETRIEVAL_BUNDLE_DIGEST_MISMATCH");
    // R5 (revision 5.3): an unavailable verified observation ledger is unavailable coverage, with
    // no ledger-binding finding.
    const { observation: _obs, ...withoutObservation } = sourcesOf(h, r);
    void _obs;
    const r5 = await verifyV5(h, r, resultDir(r), { sources: withoutObservation });
    expect(r5.history!.coverage).toBe("UNAVAILABLE");
    expect(r5.history!.unavailable).toContain("RETRIEVAL_LEDGER_UNAVAILABLE");
    expect(r5.history!.findings.filter((x) => x.startsWith("RETRIEVAL_"))).toEqual([]);
    expect(r5.history!.ledgerBinding).toEqual({
      status: "UNAVAILABLE",
      historyEntries: null,
      bundleEntries: null,
    });
  }, 300_000);

  it("R3 (revision 5.3): complete HTTP errors, RPC errors and null results keep their own dispositions", async () => {
    const errors = await compose(
      v5(
        {},
        {},
        {
          reply: (sig, req) =>
            sig === A.signature
              ? new Response("busy", { status: 503 })
              : new Response(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: req.id,
                    error: { code: -32000, message: "x" },
                  }),
                  { status: 200 },
                ),
        },
      ),
    );
    const e = (await verifyV5(errors.h, errors.r)).history!;
    expect(e.findings).toEqual([]);
    expect(e.coverage).toBe("AVAILABLE");
    expect(e.dispositions.map((d) => d.disposition)).toEqual(["HTTP_ERROR", "RPC_ERROR"]);
    const nulls = await compose(
      v5(
        {},
        {},
        {
          reply: (_sig, req) =>
            new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: null }), {
              status: 200,
            }),
        },
      ),
    );
    const n = (await verifyV5(nulls.h, nulls.r)).history!;
    expect(n.findings).toEqual([]);
    expect(n.dispositions.map((d) => d.disposition)).toEqual(["NOT_FOUND", "NOT_FOUND"]);
    // A provider transaction for another signature is not a retrieval of the requested one.
    const wrong = await compose(
      v5(
        {},
        {},
        {
          reply: (sig, req) =>
            sig === OLDER.signature ? historyResult(req, A.signature) : undefined,
        },
      ),
    );
    const w = (await verifyV5(wrong.h, wrong.r)).history!;
    const seq = w.dispositions[1]!.seq as number;
    expect(w.findings).toEqual([`RETRIEVAL_LEDGER_ENTRY_ALTERED:${seq}:responseIdentity`]);
    expect(w.dispositions.map((d) => d.disposition)).toEqual(["RETRIEVED", "EVIDENCE_INVALID"]);
  }, 300_000);

  it("revision 5.3: a verified ledger with zero history entries is AVAILABLE (H 0; the tracker keeps 22)", async () => {
    const failed = { err: FAILED_ERR };
    const { h, r } = await compose(
      v5({
        bootstrapPage: [
          { ...A, ...failed },
          { ...OLDER, ...failed },
        ],
      }),
    );
    expect(historyCallsOf(h)).toHaveLength(0);
    expect(lifecycleOf(r).history).toMatchObject({ H: 0, trackerCapacity: 22 });
    const v = await verifyV5(h, r);
    expect(v.status).toBe("VERIFIED");
    const hv = v.history!;
    expect(hv.findings).toEqual([]);
    expect(hv.coverage).toBe("AVAILABLE");
    expect(hv.ledgerBinding).toEqual({ status: "BOUND", historyEntries: 0, bundleEntries: 0 });
    expect(hv.dispositions).toEqual([]);
    expect(hv.derived.H).toBe(0);
  }, 300_000);

  it("revision 5.3a: a tracker copy is judged from the sealed observation response; a null result leaves history's copy used", async () => {
    // A page signature the tracker also resolves (arrival 1), oldest on the page, so history
    // reaches it after the tracker's copy completed.
    const DUP: SyntheticHistoryRecord = {
      signature: signatureOf(1),
      slot: SLOT - 90,
      blockTime: Math.floor(T0 / 1000) - 45,
    };
    const page = [A, OLDER, DUP];
    const arrivals = [{ n: 1, at: 1_000 }];
    const PAGE3 = new Set(page.map((x) => x.signature));
    /** The tracker's copy (the first request for DUP) answered after 300 ms with `make`. */
    const trackerCopy = (make: (req: RpcRequest) => Response): HistoryScript => {
      let seen = 0;
      return {
        reply: (sig, req, h) =>
          sig === DUP.signature && seen++ === 0 ? h.delay(300).then(() => make(req)) : undefined,
      };
    };
    const rpc = (req: RpcRequest, body: Doc) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, ...body }), { status: 200 });
    const dupCalls = (h: Harness) =>
      h.calls.filter((c) => c.method === "getTransaction" && c.params[0] === DUP.signature);

    // Control: a valid tracker copy covers DUP; the covered skip is VERIFIED from the sealed body.
    const valid = await compose(
      v5(
        { bootstrapPage: page, arrivals },
        {},
        trackerCopy((req) => historyResult(req, DUP.signature, DUP)),
      ),
    );
    expect(dupCalls(valid.h)).toHaveLength(1);
    const vv = (await verifyV5(valid.h, valid.r)).history!;
    expect(vv.findings).toEqual([]);
    expect(vv.coverage).toBe("AVAILABLE");
    expect(vv.classifications).toMatchObject([
      {
        signature: DUP.signature,
        classification: "HISTORY_COVERED",
        phase: "RUN",
        tier: "VERIFIED",
      },
    ]);
    expect(vv.derived).toMatchObject({
      H: 3,
      trackerCapacity: 19,
      trackerDispatches: 1,
      trackerReservations: { evidence: "VERIFIED", count: 1 },
    });

    const NOT_USABLE: [string, (req: RpcRequest) => Response][] = [
      ["a null result", (req) => rpc(req, { result: null })],
      ["an RPC error", (req) => rpc(req, { error: { code: -32_000, message: "x" } })],
      ["another signature", (req) => historyResult(req, syntheticSignature(99), DUP)],
    ];
    for (const [label, make] of NOT_USABLE) {
      const { h, r } = await compose(v5({ bootstrapPage: page, arrivals }, {}, trackerCopy(make)));
      // The tracker's HTTP 200 copy completed; history retrieved DUP again.
      expect(dupCalls(h), label).toHaveLength(2);
      expect(historyCallsOf(h, PAGE3), label).toHaveLength(4);
      const hv = (await verifyV5(h, r)).history!;
      expect(hv.findings, label).toEqual([]);
      expect(hv.coverage, label).toBe("AVAILABLE");
      expect(hv.ledgerBinding, label).toEqual({
        status: "BOUND",
        historyEntries: 3,
        bundleEntries: 3,
      });
      expect(
        hv.dispositions.find((d) => d.signature === DUP.signature),
        label,
      ).toMatchObject({
        disposition: "RETRIEVED",
        annotations: [
          { annotation: "DUPLICATE_OF_TRACKED", trackerCopy: "FAILED", copyUsed: "HISTORY" },
        ],
      });
    }
  }, 300_000);

  it("revision 5.3b: a yield in the millisecond the tracker's zero-latency exchange runs and settles is RECORDED_ONLY", async () => {
    const DUP: SyntheticHistoryRecord = {
      signature: signatureOf(1),
      slot: SLOT - 90,
      blockTime: Math.floor(T0 / 1000) - 45,
    };
    const { h, r } = await compose(
      v5({ bootstrapPage: [A, OLDER, DUP], arrivals: [{ n: 1, at: 1_000 }] }),
    );
    const dup = h.calls.filter(
      (c) => c.method === "getTransaction" && c.params[0] === DUP.signature,
    );
    expect(dup).toHaveLength(1);
    const hv = (await verifyV5(h, r)).history!;
    // The scheduler yielded in the same millisecond as the tracker's exchange, which completed
    // and settled within it: the sealed evidence cannot order them.
    const yielded = hv.attempts.filter((a) => a.kind === "YIELD");
    expect(yielded).toHaveLength(1);
    expect(yielded[0]).toMatchObject({ atMs: dup[0]!.at, tier: "RECORDED_ONLY" });
    expect(hv.findings).toEqual([]);
    expect(hv.coverage).toBe("AVAILABLE");
    expect(hv.classifications).toMatchObject([
      { signature: DUP.signature, classification: "HISTORY_COVERED", tier: "VERIFIED" },
    ]);
  }, 300_000);

  it("the 22-retrieval ceiling: with H 8 the tracker is capped at 14; together never more than 22", async () => {
    const extra = Array.from({ length: 10 }, (_, i) => ({
      signature: syntheticSignature(300 + i),
      slot: SLOT - 55 - i,
      blockTime: Math.floor(T0 / 1000) - 12 - i,
    }));
    const page = [A, ...extra, OLDER];
    const sigs = new Set(page.map((x) => x.signature));
    const arrivals = Array.from({ length: 18 }, (_, i) => ({ n: 1 + i, at: 1_000 + i * 2_600 }));
    const { h, r } = await compose(v5({ bootstrapPage: page, arrivals }));
    expect(lifecycleOf(r).history).toMatchObject({ H: 8, trackerCapacity: 14 });
    const history = historyCallsOf(h, sigs);
    const tracker = trackerCallsOf(h, sigs);
    expect(history.length).toBeLessThanOrEqual(8);
    expect(tracker.length).toBeLessThanOrEqual(14);
    expect(history.length + tracker.length).toBeLessThanOrEqual(22);
    const v = await verifyV5(h, r);
    expect(v.history!.findings.filter((x) => x.startsWith("TRACKER_CAPACITY_EXCEEDED"))).toEqual(
      [],
    );
    expect(v.history!.derived).toMatchObject({ H: 8, trackerCapacity: 14 });
    // Reservations are counted from the sealed resolution ledger, not assumed from dispatches.
    expect(v.history!.unavailable).toEqual([]);
    expect(v.history!.derived).toMatchObject({
      trackerDispatches: tracker.length,
      trackerReservations: {
        evidence: "VERIFIED",
        count: tracker.length,
        lowerBound: tracker.length,
        upperBound: tracker.length,
      },
    });
  }, 300_000);
});
