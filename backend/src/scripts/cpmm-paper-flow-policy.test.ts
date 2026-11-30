/**
 * Step 7 CPMM paper-only active-window flow policy (contract
 * docs/research-planning/cpmm-paper-flow-policy-step7-contract.md, tests F01-F15).
 *
 * Passing and genuine refusal cases use genuine composed synthetic bundles: the accepted owner,
 * collector, ledger, adapter, decoder, recorder, session and witnessed-history collector run over a
 * fake socket, scripted fetches and a virtual clock; the accepted sealers, verifiers, the slice 3
 * loader and the observation helper produce and check the evidence. Offline guard only.
 *
 * Provenance: the composed-run harness is ported from the accepted
 * `cpmm-window-reconciliation.test.ts` (slice 3, accepted through 1fac369), itself ported from the
 * stage B harness; this copy adds nested call trees (routed swaps), several swaps per transaction,
 * sells, swaps on another pool, failed transactions and repeated notifications. Those files are
 * unchanged.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { encodeBase58 } from "../providers/solana-rpc/SolanaRpcMintAccountParser.js";
import {
  FIXTURE_CPMM_POOL_ADDRESS,
  FIXTURE_CPMM_TOKEN_0_VAULT,
  FIXTURE_CPMM_TOKEN_1_VAULT,
  createAuthoritativeCpmmSplVaultBuffer,
  createAuthoritativeRaydiumCpmmBuffer,
} from "../research/pilot/fixtures/AuthoritativeCpmmFixtures.js";
import { CpmmPoolAccountAcquisition } from "../candidate-scanner/CpmmPoolAccountAcquisition.js";
import {
  CpmmPoolConnectionOwner,
  type CpmmConnectionOwnerLimits,
  type CpmmConnectionRunReport,
  type CpmmOwnerTransport,
} from "../candidate-scanner/CpmmPoolConnectionOwner.js";
import {
  CpmmPoolNotificationCollector,
  type CpmmCollectorLimits,
} from "../candidate-scanner/CpmmPoolNotificationCollector.js";
import {
  createCpmmPoolObservationRecorder,
  createExchangeObserverFanOut,
  type CpmmObservationRecorderLimits,
  type CpmmObservationSnapshot,
  type CpmmPoolObservationRecorder,
} from "../candidate-scanner/CpmmPoolObservationRecorder.js";
import {
  CpmmPoolWebSocketTransport,
  type CpmmPoolWebSocketTransportLimits,
  type CpmmWsClientConstructor,
  type CpmmWsClientEvent,
  type CpmmWsClientLike,
  type CpmmWsClientOptions,
} from "../candidate-scanner/CpmmPoolWebSocketTransport.js";
import { CpmmResolutionAccountingLedger } from "../candidate-scanner/CpmmResolutionAccountingLedger.js";
import {
  PaperRequestSession,
  type PaperRequestExchangeEvidence,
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
import {
  RaydiumCpmmTransactionSourceAdapter,
  createCpmmExchangeEvidenceRecorder,
} from "../candidate-scanner/RaydiumCpmmTransactionSourceAdapter.js";
import { RollingTradeFlowTracker } from "../candidate-scanner/RollingTradeFlowTracker.js";
import { sealCpmmPoolAcquisitionEvidence } from "./cpmm-pool-acquisition-evidence.js";
import {
  CPMM_EVIDENCE_FILES,
  isCpmmObservationTransactionEventsResult,
  readCpmmObservationTransactionEvents,
  sealCpmmObservationEvidence,
  verifyCpmmObservationEvidence,
  type SealCpmmObservationInput,
} from "./cpmm-pool-observation-evidence.js";
import { sealCpmmHistoryEvidence } from "./cpmm-history-evidence.js";
import {
  CpmmWitnessedHistoryCollector,
  cpmmAnchorFromLedgerRecord,
  type CpmmAnchorClaim,
  type CpmmHistoryOperationResult,
} from "../candidate-scanner/CpmmWitnessedHistory.js";
import {
  pageResponse,
  scalarResponse,
  syntheticSignature,
} from "../candidate-scanner/fixtures/SyntheticCpmmHistoryFixture.js";
import {
  CPMM_PAPER_FLOW_NON_CERTIFICATIONS,
  CPMM_PAPER_FLOW_UNCERTAINTIES,
  collectCpmmPaperFlowEvents,
  cpmmPaperFlowRatio,
  evaluateCpmmPaperActiveWindowFlow,
  type CpmmPaperFlowEntry,
  type CpmmPaperFlowResult,
} from "./cpmm-paper-flow-policy.js";
import {
  CPMM_RECONCILIATION_MAX_DECISION_AGE_MS,
  loadCpmmWindowReconciliationEvidence,
  type CpmmWindowReconciliationEvidence,
  type CpmmWindowReconciliationLoadHooks,
} from "./cpmm-window-reconciliation.js";

// ---------------------------------------------------------------------------------------------
// Ported composed-run harness (see the provenance note above)
// ---------------------------------------------------------------------------------------------

const SECRET = "k3yS3cr3tEvdAbCd1234";
const HOST = "rpc.example.test";
const ENDPOINT = `wss://${HOST}/ws?api-key=${SECRET}`;
const RPC_URL = `https://${HOST}/?api-key=${SECRET}`;
const CREDENTIALS = { urls: [RPC_URL, ENDPOINT], additional: [SECRET] };
const FRAME_BYTES = 4_096;
const WS_LIMITS: CpmmPoolWebSocketTransportLimits = {
  maxFrameBytes: FRAME_BYTES,
  maxFragments: 8,
  maxBufferedChunks: 64,
  handshakeTimeoutMs: 4_999,
  closeTimeoutMs: 3_000,
};
const RLIMITS: CpmmObservationRecorderLimits = {
  maxIncomingRecords: 64,
  maxIncomingPayloadBytes: 65_536,
  maxOutgoingRecords: 64,
  maxOutgoingPayloadBytes: 65_536,
  maxControlRecords: 64,
  maxControlPayloadBytes: 8_192,
  maxLifecycleRecords: 128,
  maxExchangeRecords: 16,
  maxExchangeBodyBytes: 1_000_000,
  maxLedgerCallRecords: 64,
  maxInstrumentationFailures: 16,
  maxPayloadBytesPerRecord: 200_000,
  maxFinishCopyNodes: 200_000,
};
const OWNER_LIMITS: CpmmConnectionOwnerLimits = {
  observationMs: 90_000,
  ackTimeoutMs: 5_000,
  unsubscribeAckTimeoutMs: 2_000,
  pingIntervalMs: 30_000,
  pongTimeoutMs: 2_000,
  maxPings: 4,
  maxPongReplies: 4,
  maxControlFrames: 16,
  maxControlPayloadBytes: 125,
  maxOutstandingResolutions: 4,
  maxRetainedUnprocessed: 4,
  drainMs: 15_000,
  cleanupTimeoutMs: 3_000,
};
const COLLECTOR_LIMITS: CpmmCollectorLimits = {
  maxFrameBytes: FRAME_BYTES,
  maxEpochFrames: 64,
  maxEpochBytes: 65_536,
  maxRetainedFrameRecords: 256,
  maxRetainedNotifications: 64,
  maxEpochs: 4,
};
const LEDGER_LIMITS = { maxSignatureRecords: 16, maxDuplicateDetailsPerRecord: 4, maxEpochs: 4 };
const ADAPTER_LIMITS = { maxTrackedSignatures: 32, maxResponseBytes: 100_000 };
const LANES = {
  SOLANA_RPC: { maxAttempts: 40, pacingMs: 2_500, maxResponseBytes: 200_000 },
  RUGCHECK: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
  SOLANA_TRACKER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
  DEXSCREENER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
};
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

const flush = async (rounds = 6) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
};

const TMP = mkdtempSync(path.join(tmpdir(), "cpmm-reconciliation-test-"));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});
let dirCounter = 0;
const freshRoot = () => {
  const d = path.join(TMP, `root-${++dirCounter}`);
  mkdirSync(d);
  return d;
};

// --- fake ws-like client ------------------------------------------------------------------------

type Cb = (err?: unknown) => void;
interface Script {
  autoPong?: boolean;
  /** none: close() never closes (the socket stays open until terminated). */
  closeMode?: "sync" | "none";
}
class FakeClient implements CpmmWsClientLike {
  public readonly listeners = new Map<string, ((...a: unknown[]) => void)[]>();
  #rs = 0;
  #binaryType = "nodebuffer";
  constructor(
    public readonly address: string,
    public readonly options: CpmmWsClientOptions,
    public readonly s: Script,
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
  removeListener(): this {
    return this;
  }
  removeAllListeners(): this {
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
    if (this.s.autoPong) {
      const echo = Buffer.from(data);
      queueMicrotask(() => this.emit("pong", echo));
    }
  }
  pong(_data: Uint8Array, _mask: boolean, cb: Cb): void {
    queueMicrotask(() => cb());
  }
  close(): void {
    if (this.s.closeMode === "none") return;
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
  message(data: unknown, isBinary = false): void {
    this.emit("message", data, isBinary);
  }
}
function fakeCtor(s: Script = {}) {
  const instances: FakeClient[] = [];
  const ctor = class extends FakeClient {
    constructor(address: string, options: CpmmWsClientOptions) {
      super(address, options, s);
      instances.push(this);
    }
  };
  return { ctor: ctor as unknown as CpmmWsClientConstructor, instances };
}

// --- pool, transactions and frames ---------------------------------------------------------------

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

function poolFixture() {
  const vault = (mint: string, raw: bigint) =>
    createAuthoritativeCpmmSplVaultBuffer({
      mintBase58: mint,
      ownerBase58: RAYDIUM_CPMM_AUTHORITY,
      rawAmount: raw,
      state: 1,
    });
  const poolAccount = {
    address: FIXTURE_CPMM_POOL_ADDRESS,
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
    ownerProgramId: RAYDIUM_CPMM_PROGRAM_ID,
    slot: 300_000_000,
  };
  const vault0Account = {
    address: FIXTURE_CPMM_TOKEN_0_VAULT,
    data: vault(CANDIDATE, 10_000_000_000n),
    ownerProgramId: SPL_TOKEN_PROGRAM_ID,
    slot: 300_000_000,
  };
  const vault1Account = {
    address: FIXTURE_CPMM_TOKEN_1_VAULT,
    data: vault(WSOL_MINT, 50_000_000_000n),
    ownerProgramId: SPL_TOKEN_PROGRAM_ID,
    slot: 300_000_000,
  };
  const target = { poolAddress: FIXTURE_CPMM_POOL_ADDRESS, candidateMint: CANDIDATE };
  const r = adaptRaydiumCpmmPoolState({ target, poolAccount, vault0Account, vault1Account });
  if (!r.ok) throw new Error(`fixture refused: ${r.refusalCode}`);
  return { target, poolAccount, vault0Account, vault1Account, adapted: r };
}
const FIXTURE = poolFixture();
const POOL = FIXTURE.adapted;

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

const SLOT = 312_000_000;
const BLOCK_TIME = 1_794_829_420;
const OBS_START = 1_794_829_400_000;
const RECEIVED_AT = 1_794_829_421_500;

function txResult(sig: string, top: Ix[] = [swapBuy()], err: unknown = null): unknown {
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
  // Inner instructions in execution order, each with its own stack height (nested CPIs).
  const flatten = (children: Ix[], height: number): ReturnType<typeof compile>[] =>
    children.flatMap((c) => [compile(c, height), ...flatten(c.children ?? [], height + 1)]);
  const logs: string[] = [];
  const log = (ix: Ix, depth: number) => {
    logs.push(`Program ${ix.program} invoke [${depth}]`);
    for (const d of ix.logData ?? []) logs.push(`Program data: ${d}`);
    for (const c of ix.children ?? []) log(c, depth + 1);
    logs.push(`Program ${ix.program} consumed 1000 of 200000 compute units`);
    logs.push(
      err === null
        ? `Program ${ix.program} success`
        : `Program ${ix.program} failed: custom program error: 0x1`,
    );
  };
  top.forEach((t) => log(t, 1));
  return {
    slot: SLOT,
    blockTime: BLOCK_TIME,
    version: "legacy",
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
      },
    },
    meta: {
      err,
      fee: 5000,
      innerInstructions: top
        .map((t, index) => ({ index, instructions: flatten(t.children ?? [], 2) }))
        .filter((g) => g.instructions.length > 0),
      loadedAddresses: { writable: [], readonly: [] },
      logMessages: logs,
    },
  };
}

const SUB = 4242;
const SUB_REQ = 7;
const UNSUB_REQ = 8;
const enc = (v: unknown) => Buffer.from(JSON.stringify(v));
const ackFrame = () => enc({ jsonrpc: "2.0", id: SUB_REQ, result: SUB });
const unsubAck = () => enc({ jsonrpc: "2.0", id: UNSUB_REQ, result: true });
const notif = (n: number, logs: string[] = ["Program log: swap"]) =>
  enc({
    jsonrpc: "2.0",
    method: "logsNotification",
    params: {
      subscription: SUB,
      result: {
        context: { slot: SLOT },
        value: { signature: signatureOf(n), err: null, logs },
      },
    },
  });
type Responder = (req: { id: number }) => Promise<Response>;
function env(
  limits: Partial<CpmmObservationRecorderLimits> = {},
  collectorLimits: Partial<CpmmCollectorLimits> = {},
  transport: {
    closeMode?: "sync" | "none" | undefined;
    wrapTransport?: ((t: CpmmOwnerTransport) => CpmmOwnerTransport) | undefined;
    /** A further fan-out observer, after the recorder (e.g. moving the clock at completion). */
    onExchange?: ((clock: { now: number }) => void) | undefined;
    /** The owner's cancellation signal. */
    signal?: AbortSignal | undefined;
    ownerLimits?: Partial<CpmmConnectionOwnerLimits> | undefined;
    /** The adapter's request policy (default 0, the historical cap). */
    maxSupportedTransactionVersion?: 0 | 1 | undefined;
    /** Stage B: a history collector's observer and its scripted responses (others stay scripted). */
    history?:
      | {
          observe: (ev: unknown) => void;
          respond: (body: string) => Response | null;
        }
      | undefined;
    /** Stage B: the ledger window starts, and the recorder observes, only from `markStart()`. */
    deferStart?: boolean | undefined;
  } = {},
  ledgerLimits: typeof LEDGER_LIMITS = LEDGER_LIMITS,
) {
  const state = { now: OBS_START };
  let nextTimer = 0;
  const queue = new Map<number, { at: number; fn: () => void }>();
  const timers: PaperRequestSessionTimers = {
    setTimeout: (fn, ms) => {
      const id = ++nextTimer;
      queue.set(id, { at: state.now + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout: (h) => {
      queue.delete(h as number);
    },
  };
  const script: Responder[] = [];
  const fetchFn = (async (_url: unknown, init: RequestInit) => {
    const historyResponse = transport.history?.respond(String(init.body)) ?? null;
    if (historyResponse !== null) return historyResponse;
    const r = script.shift();
    if (!r) throw new Error("UNSCRIPTED_REQUEST");
    return r({ id: JSON.parse(String(init.body)).id });
  }) as unknown as typeof fetch;
  const evidence = createCpmmExchangeEvidenceRecorder({ maxPendingEvidence: 8 });
  const recorderLimits = { ...RLIMITS, ...limits };
  const recording = { open: transport.deferStart !== true };
  const recorder = createCpmmPoolObservationRecorder({ limits: recorderLimits });
  const fanOut = createExchangeObserverFanOut({
    observers: [
      { label: "adapter-evidence", observe: (ev) => evidence.observe(ev) },
      {
        label: "observation-recorder",
        observe: (ev) => {
          if (recording.open) recorder.observeExchange(ev);
        },
      },
      ...(transport.history
        ? [{ label: "history-collector", observe: transport.history.observe }]
        : []),
      ...(transport.onExchange
        ? [{ label: "test-clock", observe: () => transport.onExchange!(state) }]
        : []),
    ],
    maxRetainedFailures: 8,
  });
  const session = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    fetchFn,
    limits: { lifetimeMs: 600_000, maxHttpAttempts: 40, requestTimeoutMs: 10_000, lanes: LANES },
    clock: () => state.now,
    timers,
    onExchangeComplete: fanOut.observe,
  });
  evidence.bind(session);
  session.open();
  let sessionLedgerStart = session.getLedgerLength();
  const markStart = () => {
    sessionLedgerStart = session.getLedgerLength();
    recording.open = true;
  };
  const adapter = new RaydiumCpmmTransactionSourceAdapter({
    pool: POOL,
    session,
    evidence,
    rpcUrl: RPC_URL,
    secrets: [RPC_URL, SECRET],
    ...ADAPTER_LIMITS,
    maxSupportedTransactionVersion: transport.maxSupportedTransactionVersion ?? 0,
  });
  const ledger = new CpmmResolutionAccountingLedger({
    binding: adapter.getBinding(),
    adapter,
    tracker: new RollingTradeFlowTracker({
      poolId: POOL.poolAddress,
      tokenMint: POOL.candidateMint,
      trackingStartedMs: OBS_START,
      clock: () => state.now,
    }),
    limits: ledgerLimits,
  });
  const collector = new CpmmPoolNotificationCollector({
    binding: adapter.getBinding(),
    limits: { ...COLLECTOR_LIMITS, ...collectorLimits },
    commitment: "confirmed",
  });
  const f = fakeCtor({ autoPong: true, closeMode: transport.closeMode ?? "sync" });
  const wrappers: CpmmPoolWebSocketTransport[] = [];
  const owner = new CpmmPoolConnectionOwner({
    session,
    collector,
    ledger: recorder.recordLedger(ledger),
    binding: adapter.getBinding(),
    transportFactory: (): CpmmOwnerTransport => {
      const w = new CpmmPoolWebSocketTransport({
        endpoint: ENDPOINT,
        clientConstructor: f.ctor,
        limits: WS_LIMITS,
      });
      wrappers.push(w);
      return recorder.recordTransport(transport.wrapTransport ? transport.wrapTransport(w) : w);
    },
    timers,
    ...(transport.signal ? { signal: transport.signal } : {}),
    epoch: 1,
    subscribeRequestId: SUB_REQ,
    unsubscribeRequestId: UNSUB_REQ,
    limits: { ...OWNER_LIMITS, ...transport.ownerLimits },
  });
  const to = async (t: number) => {
    for (;;) {
      await flush(4);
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
    await flush(4);
  };
  const finish = (report: CpmmConnectionRunReport): CpmmObservationSnapshot =>
    recorder.finish({
      report,
      owner,
      wrapper: wrappers[0] ?? null,
      collector,
      ledger,
      session,
      sessionLedgerStart,
      epoch: 1,
      fanOut,
    });
  return {
    owner,
    recorder,
    recorderLimits,
    script,
    to,
    finish,
    binding: adapter.getBinding(),
    session,
    timers,
    ledger,
    markStart,
    clock: state,
    get c(): FakeClient {
      return f.instances[0]!;
    },
  };
}

function plan(
  recorderLimits: CpmmObservationRecorderLimits = RLIMITS,
  collectorLimits: CpmmCollectorLimits = COLLECTOR_LIMITS,
) {
  return {
    kinds: {
      owner: "CPMM_POOL_CONNECTION_OWNER",
      wrapper: "CPMM_POOL_WEBSOCKET_TRANSPORT",
      recorder: "CPMM_POOL_OBSERVATION_RECORDER",
    },
    limits: {
      owner: { ...OWNER_LIMITS },
      wrapper: { ...WS_LIMITS },
      collector: { ...collectorLimits },
      ledger: { ...LEDGER_LIMITS },
      adapter: { ...ADAPTER_LIMITS },
      sessionLanes: JSON.parse(JSON.stringify(LANES)) as unknown,
      recorder: { ...recorderLimits },
    },
    binding: { poolAddress: POOL.poolAddress, candidateMint: POOL.candidateMint },
    epoch: 1,
    subscribeRequestId: SUB_REQ,
    unsubscribeRequestId: UNSUB_REQ,
    endpointLabels: { rpc: "SOLANA_RPC_HTTP", stream: "SOLANA_RPC_WEBSOCKET" },
  };
}

function poolContext() {
  return {
    target: { ...FIXTURE.target },
    poolAccount: { ...FIXTURE.poolAccount },
    vault0Account: { ...FIXTURE.vault0Account },
    vault1Account: { ...FIXTURE.vault1Account },
    adaptedPool: FIXTURE.adapted,
    acquisition: "SUPPLIED_UNVERIFIED" as const,
  };
}

function sealInput(
  snapshot: CpmmObservationSnapshot,
  recorder: CpmmPoolObservationRecorder | null,
  over: Partial<SealCpmmObservationInput> = {},
  recorderLimits: CpmmObservationRecorderLimits = RLIMITS,
  collectorLimits: CpmmCollectorLimits = COLLECTOR_LIMITS,
): SealCpmmObservationInput {
  return {
    projectRoot: freshRoot(),
    runId: "run-1",
    snapshot,
    plan: plan(recorderLimits, collectorLimits),
    componentVersions: { ...VERSIONS },
    poolContext: poolContext(),
    credentials: { urls: [...CREDENTIALS.urls], additional: [...CREDENTIALS.additional] },
    lateActivity: recorder === null ? null : { ...recorder.lateActivity() },
    ...over,
  };
}

/** The analysis credentials the harness's adapter was given (supplied explicitly, never read). */
const ANALYSIS = { analysisSecrets: [RPC_URL, SECRET] } as const;

/** A sealed copy to tamper with. */
function copyOf(dir: string): string {
  const d = path.join(TMP, `copy-${++dirCounter}`);
  cpSync(dir, d, { recursive: true });
  return d;
}

// --- the recorder over the real wrapper alone ------------------------------------------------------

/** The acquisition and the observation independently consume the same authoritative fixture. */
async function sealAcquisition(
  mode: "success" | "failed" | "redacted" = "success",
  runId = "acquisition",
) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(OBS_START - 10_000);
  const acquirer = new CpmmPoolAccountAcquisition();
  const limits = {
    pacingMs: 2500,
    timeoutMs: 1000,
    maxResponseBytes: 4096,
    deadlineMs: Date.now() + 8000,
  };
  const { target, poolAccount, vault0Account, vault1Account } = FIXTURE;
  const accounts = [poolAccount, vault0Account, vault1Account];
  const session = new PaperRequestSession({
    executionContext: "PAPER_SIMULATION",
    clock: () => Date.now(),
    timers: { setTimeout, clearTimeout },
    limits: {
      lifetimeMs: 10_000,
      maxHttpAttempts: 2,
      requestTimeoutMs: limits.timeoutMs,
      lanes: {
        ...LANES,
        SOLANA_RPC: {
          pacingMs: limits.pacingMs,
          maxResponseBytes: limits.maxResponseBytes,
          maxAttempts: 2,
        },
      },
    },
    fetchFn: async (_url, init) => {
      if (mode === "failed") return new Response(null, { status: 500 });
      const { id, params } = JSON.parse(String(init?.body)) as { id: number; params: [string[]] };
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: {
          context: {
            slot: poolAccount.slot,
            apiVersion: mode === "redacted" && params[0].length === 3 ? SECRET : "2.0.0",
          },
          value: params[0].map((address) => {
            const a = accounts.find((entry) => entry.address === address)!;
            return {
              data: [a.data.toString("base64"), "base64"],
              owner: a.ownerProgramId,
              lamports: 1,
              executable: false,
              rentEpoch: 0,
              space: a.data.length,
            };
          }),
        },
      });
    },
    onExchangeComplete: (e) => acquirer.onExchangeComplete(e),
  });
  try {
    session.open();
    const pending = acquirer.acquire({
      session,
      target,
      url: RPC_URL,
      deadlineMs: limits.deadlineMs,
      timeoutMs: limits.timeoutMs,
      maxResponseBytes: limits.maxResponseBytes,
      timers: { setTimeout, clearTimeout },
    });
    await vi.advanceTimersByTimeAsync(3000);
    const result = await pending;
    expect(result.outcome, result.code).toBe(mode === "failed" ? "ACQUISITION_FAILED" : "ACQUIRED");
    const sealed = sealCpmmPoolAcquisitionEvidence({
      projectRoot: freshRoot(),
      runId,
      target,
      limits,
      ledger: session.getLedgerSince(0),
      result,
      credentials: CREDENTIALS,
    });
    if (!sealed.ok) throw new Error(`acquisition fixture seal failed: ${sealed.code}`);
    return sealed;
  } finally {
    session.stop("TEST_DONE");
    vi.useRealTimers();
  }
}

// ---------------------------------------------------------------------------------------------
// Slice 3 composed scenarios
// ---------------------------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>;

const V1_REQUEST = { maxSupportedTransactionVersion: 1 } as const;
const v1TxResult = (sig: string, top?: Ix[], err: unknown = null): unknown => {
  const t = txResult(sig, top, err) as Record<string, unknown> & {
    transaction: { message: Record<string, unknown> };
  };
  t.version = 1;
  t.transaction.message.transactionConfig = {
    priorityFee: 5_000,
    computeUnitLimit: 200_000,
    loadedAccountsDataSizeLimit: null,
    heapSize: null,
  };
  return t;
};
const v1Ok =
  (n: number, top?: Ix[], err: unknown = null): Responder =>
  async ({ id }) =>
    new Response(
      JSON.stringify({ jsonrpc: "2.0", id, result: v1TxResult(signatureOf(n), top, err) }),
      { status: 200 },
    );
const HISTORY_VERSIONS = {
  historyCollector: "1111111",
  requestSession: "4444444",
  acquisitionEvidence: "6666666",
  sanitizer: "573738f",
  historyEvidence: "7777777",
};
const HISTORY_SESSION_LIMITS = {
  lifetimeMs: 600_000,
  maxHttpAttempts: 40,
  requestTimeoutMs: 10_000,
  solanaRpc: { ...LANES.SOLANA_RPC },
};

// The window is the 60 s ending at the cutoff block time: [OBS_START + 10 s, OBS_START + 70 s).
const S_C = SLOT + 100;
const T_C = BLOCK_TIME + 50;
const W_END = T_C * 1000;
const W_START = W_END - 60_000;
const ENUMERATE_AT = OBS_START + 71_000;
const DECISION = OBS_START + 80_000;
const A = { signature: syntheticSignature(77), slot: SLOT - 50, blockTime: BLOCK_TIME - 60 };
const OLDER = { signature: syntheticSignature(78), slot: SLOT - 80, blockTime: BLOCK_TIME - 90 };
const rec = (n: number) => ({ signature: signatureOf(n), slot: SLOT, blockTime: BLOCK_TIME });
const BOOTSTRAP_PAGE = [A, OLDER];

interface Scenario {
  label: string;
  page: readonly { signature: string; slot: number; blockTime: number | null; err?: unknown }[];
  /**
   * Notifications by host receipt time. The first notification of a signature is resolved with
   * its transaction (`top`, default one BUY swap; `err` for a failed transaction); a repeated one
   * is a duplicate and requests nothing.
   */
  arrivals: readonly { at: number; n: number; top?: Ix[]; err?: unknown }[];
  anchor?: "BOOTSTRAP" | "LEDGER";
}

async function composedRun(s: Scenario) {
  const box: { c: CpmmWitnessedHistoryCollector | null } = { c: null };
  const respond = (body: string): Response | null => {
    const req = JSON.parse(body) as { id: number; method: string; params: unknown[] };
    const reply = (text: string) => new Response(text, { status: 200 });
    if (req.method === "getSlot") return reply(scalarResponse(req.id, S_C));
    if (req.method === "getBlockTime") return reply(scalarResponse(req.id, T_C));
    if (req.method !== "getSignaturesForAddress") return null;
    const config = req.params[1] as Record<string, unknown>;
    return reply(pageResponse(req.id, "minContextSlot" in config ? s.page : BOOTSTRAP_PAGE));
  };
  const e = env(
    {},
    {},
    {
      maxSupportedTransactionVersion: 1,
      deferStart: true,
      history: {
        observe: (ev) => box.c?.onExchangeComplete(ev as PaperRequestExchangeEvidence),
        respond,
      },
    },
  );
  const collector = new CpmmWitnessedHistoryCollector({
    session: e.session,
    rpcUrl: RPC_URL,
    binding: e.binding,
    pool: POOL,
    acquisitionContextSlot: FIXTURE.poolAccount.slot,
    timers: e.timers,
  });
  box.c = collector;
  const settle = async <T>(p: Promise<T>): Promise<T> => {
    let done = false;
    void p.then(() => (done = true));
    for (let i = 0; i < 80 && !done; i++) await e.to(e.clock.now + 500);
    return p;
  };
  // The bootstrap precedes the observation window (its exchange is outside the session window).
  const bootstrap = s.anchor === "LEDGER" ? null : await settle(collector.bootstrap());
  e.markStart();
  // The owner's nominal end is its own start plus observationMs.
  const runEnd = e.clock.now + OWNER_LIMITS.observationMs;
  const p = e.owner.run();
  e.c.open();
  await e.to(Math.max(e.clock.now, OBS_START) + 10);
  e.c.message(ackFrame());
  await flush();
  const resolved = new Set<number>();
  const deliver = async (a: Scenario["arrivals"][number]) => {
    await e.to(a.at);
    if (!resolved.has(a.n)) e.script.push(v1Ok(a.n, a.top, a.err ?? null));
    resolved.add(a.n);
    e.c.message(notif(a.n));
    await flush();
  };
  for (const a of s.arrivals.filter((x) => x.at < ENUMERATE_AT)) await deliver(a);
  await e.to(ENUMERATE_AT);
  const anchor: CpmmAnchorClaim =
    s.anchor === "LEDGER"
      ? cpmmAnchorFromLedgerRecord(e.ledger.records()[0]!)!
      : bootstrap!.bootstrap!.anchor!;
  const enumeration = await settle(collector.enumerate({ anchor }));
  for (const a of s.arrivals.filter((x) => x.at >= ENUMERATE_AT)) await deliver(a);
  await e.to(runEnd);
  e.c.message(unsubAck());
  await flush();
  await e.to(runEnd + 10);
  const report = await p;
  const snapshot = e.finish(report);
  return { e, snapshot, report, bootstrap, enumeration };
}
type Run = Awaited<ReturnType<typeof composedRun>>;

const sealHistory = (
  result: CpmmHistoryOperationResult,
  acquisitionDir: string,
  bundleId: string,
  bootstrap?: { dir: string; result: CpmmHistoryOperationResult },
) => {
  const r = sealCpmmHistoryEvidence({
    projectRoot: freshRoot(),
    bundleId,
    operation: result.operation,
    result,
    acquisitionDir,
    sessionLimits: HISTORY_SESSION_LIMITS,
    componentVersions: HISTORY_VERSIONS,
    stopReasonAfterDecision: null,
    credentials: { urls: [...CREDENTIALS.urls], additional: [...CREDENTIALS.additional] },
    ...(bootstrap === undefined ? {} : { bootstrap }),
  });
  if (!r.ok) throw new Error(`history seal failed: ${r.code}`);
  return { dir: r.outDir, manifestSha256: r.manifestSha256 };
};

interface Bundles {
  run: Run;
  acquisitionDir: string;
  historyDirs: { bootstrap?: string; enumeration: string };
  observation: string;
}
async function bundlesFor(s: Scenario, schema: 3 | 4 = 4): Promise<Bundles> {
  const acquisition = await sealAcquisition("success", `acquisition-${s.label}`);
  const run = await composedRun(s);
  const b =
    run.bootstrap === null
      ? null
      : sealHistory(run.bootstrap, acquisition.outDir, `bootstrap-${s.label}`);
  const enumeration = sealHistory(
    run.enumeration,
    acquisition.outDir,
    `enumeration-${s.label}`,
    b !== null && run.enumeration.inputs?.anchor?.source === "BOOTSTRAP_PAGE"
      ? { dir: b.dir, result: run.bootstrap! }
      : undefined,
  );
  const historyDirs = { ...(b === null ? {} : { bootstrap: b.dir }), enumeration: enumeration.dir };
  const sealed = sealCpmmObservationEvidence(
    sealInput(run.snapshot, run.e.recorder, {
      plan: { ...plan(), transactionRequest: V1_REQUEST } as SealCpmmObservationInput["plan"],
      acquisitionDir: acquisition.outDir,
      ...(schema === 4 ? { historyDirs } : {}),
    }),
  );
  if (!sealed.ok) throw new Error(`observation seal failed: ${sealed.status} ${sealed.code}`);
  return { run, acquisitionDir: acquisition.outDir, historyDirs, observation: sealed.outDir };
}
const cache = new Map<string, Promise<Bundles>>();
const once = (s: Scenario, schema: 3 | 4 = 4) => {
  const k = `${s.label}-${schema}`;
  if (!cache.has(k)) cache.set(k, bundlesFor(s, schema));
  return cache.get(k)!;
};

const ACTIVE: Scenario = {
  label: "active",
  page: [rec(1), A, OLDER],
  arrivals: [{ at: RECEIVED_AT, n: 1 }],
};
const QUIET: Scenario = { label: "quiet", page: [A, OLDER], arrivals: [] };
const load = (x: Bundles, over: Partial<Doc> = {}, hooks?: CpmmWindowReconciliationLoadHooks) =>
  loadCpmmWindowReconciliationEvidence(
    {
      observationDir: x.observation,
      acquisitionDir: x.acquisitionDir,
      historyDirs: x.historyDirs,
      analysisSecrets: [...ANALYSIS.analysisSecrets],
      ...over,
    } as Parameters<typeof loadCpmmWindowReconciliationEvidence>[0],
    hooks,
  );
const copies: string[] = [];
const copyDir = (dir: string) => {
  const d = copyOf(dir);
  copies.push(d);
  return d;
};

// ---------------------------------------------------------------------------------------------
// Paper-flow fixtures: sells, several swaps per transaction, routed swaps, other pools, failures
// ---------------------------------------------------------------------------------------------

const tcData = (amount: bigint, decimals: number) =>
  Buffer.concat([Buffer.from([12]), u64(amount), Buffer.from([decimals])]);

/** A swap_base_input selling the candidate token for WSOL on the target pool. */
function swapSell(inAmount = 2_500_000n, outAmount = 900_000_000n): Ix {
  const event = Buffer.concat([
    Buffer.from(CPMM_SWAP_EVENT_DISCRIMINATOR),
    Buffer.from(new PublicKey(POOL.poolAddress).toBytes()),
    u64(456n),
    u64(123n),
    u64(inAmount),
    u64(outAmount),
    u64(0n),
    u64(0n),
    Buffer.from([1]),
    Buffer.from(new PublicKey(POOL.candidateMint).toBytes()),
    Buffer.from(new PublicKey(WSOL_MINT).toBytes()),
    u64(7n),
    u64(0n),
    Buffer.from([0]),
  ]);
  return {
    program: RAYDIUM_CPMM_PROGRAM_ID,
    accounts: [
      PAYER,
      RAYDIUM_CPMM_AUTHORITY,
      AMM_CONFIG,
      POOL.poolAddress,
      USER_TOKEN,
      USER_WSOL,
      POOL.baseVaultAddress,
      POOL.quoteVaultAddress,
      SPL_TOKEN_PROGRAM_ID,
      SPL_TOKEN_PROGRAM_ID,
      POOL.candidateMint,
      WSOL_MINT,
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
        accounts: [USER_TOKEN, POOL.candidateMint, POOL.baseVaultAddress, PAYER],
        data: tcData(inAmount, POOL.baseDecimals),
      },
      {
        program: SPL_TOKEN_PROGRAM_ID,
        accounts: [POOL.quoteVaultAddress, WSOL_MINT, USER_WSOL, RAYDIUM_CPMM_AUTHORITY],
        data: tcData(outAmount, 9),
      },
    ],
  };
}

/** A CPMM swap on another pool: it never touches the target pool's accounts. */
function otherPoolSwap(): Ix {
  const [pool, vaultA, vaultB, userA, userB, mint, obs] = [50, 51, 52, 53, 54, 55, 56].map(key);
  return {
    program: RAYDIUM_CPMM_PROGRAM_ID,
    accounts: [
      PAYER,
      RAYDIUM_CPMM_AUTHORITY,
      AMM_CONFIG,
      pool!,
      userA!,
      userB!,
      vaultA!,
      vaultB!,
      SPL_TOKEN_PROGRAM_ID,
      SPL_TOKEN_PROGRAM_ID,
      WSOL_MINT,
      mint!,
      obs!,
    ],
    data: Buffer.concat([Buffer.from(CPMM_SWAP_BASE_INPUT_DISCRIMINATOR), u64(5n), u64(4n)]),
    children: [
      {
        program: SPL_TOKEN_PROGRAM_ID,
        accounts: [userA!, WSOL_MINT, vaultA!, PAYER],
        data: tcData(5n, 9),
      },
      {
        program: SPL_TOKEN_PROGRAM_ID,
        accounts: [vaultB!, mint!, userB!, RAYDIUM_CPMM_AUTHORITY],
        data: tcData(4n, 6),
      },
    ],
  };
}

/** Another program that reaches a swap through a cross-program invocation. */
const ROUTER = key(60);
const routed = (inner: Ix): Ix => ({
  program: ROUTER,
  accounts: [PAYER],
  data: Buffer.from([1, 2, 3]),
  children: [inner],
});

const ERR = { InstructionError: [0, { Custom: 1 }] };
const at = (k: number) => RECEIVED_AT + k * 3_000;
const ONE_EACH: Scenario = {
  label: "one-each",
  page: [rec(1), rec(2), A, OLDER],
  arrivals: [
    { at: at(0), n: 1 },
    { at: at(1), n: 2, top: [swapSell()] },
  ],
};
const TWO_ONE: Scenario = {
  label: "two-one",
  page: [rec(1), rec(2), rec(3), A, OLDER],
  arrivals: [
    { at: at(0), n: 1 },
    { at: at(1), n: 2, top: [swapSell()] },
    { at: at(2), n: 3 },
  ],
};
const MULTI: Scenario = {
  label: "multi",
  page: [rec(1), rec(2), A, OLDER],
  arrivals: [
    { at: at(0), n: 1, top: [swapBuy(), swapSell(), otherPoolSwap()] },
    { at: at(1), n: 2, top: [routed(swapBuy(7_000_000n, 3_000_000n))] },
  ],
};
const REPEATED: Scenario = {
  label: "repeated",
  page: [rec(1), A, OLDER],
  arrivals: [
    { at: at(0), n: 1 },
    { at: at(1), n: 1 },
    { at: at(2), n: 1 },
  ],
};
const NO_TARGET: Scenario = {
  label: "no-target",
  page: [rec(1), A, OLDER],
  arrivals: [{ at: at(0), n: 1, top: [otherPoolSwap()] }],
};
const FAILED: Scenario = {
  label: "failed",
  page: [{ ...rec(1), err: ERR }, A, OLDER],
  arrivals: [{ at: at(0), n: 1, err: ERR }],
};

const helperFor = (x: Bundles, over: Partial<Doc> = {}) =>
  readCpmmObservationTransactionEvents(x.observation, {
    acquisitionDir: x.acquisitionDir,
    historyDirs: x.historyDirs,
    analysisSecrets: [...ANALYSIS.analysisSecrets],
    ...over,
  } as Parameters<typeof readCpmmObservationTransactionEvents>[1]);
const policy = { enabled: true, executionContext: "PAPER_SIMULATION" } as const;
const opts = (events: unknown, over: Partial<Doc> = {}) => ({
  decisionTimeMs: DECISION,
  cpmmPaperFlowPolicy: policy,
  transactionEvents: events,
  ...over,
});
const results: CpmmPaperFlowResult[] = [];
const keep = (r: CpmmPaperFlowResult) => {
  results.push(r);
  return r;
};
const flow = (loaded: unknown, events: unknown, over: Partial<Doc> = {}) =>
  keep(evaluateCpmmPaperActiveWindowFlow(loaded, opts(events, over)));
/** A mutated copy of a genuine loaded result: never branded, so it always also refuses. */
const mutate = (l: CpmmWindowReconciliationEvidence, edit: (c: Doc) => void): Doc => {
  const c = JSON.parse(JSON.stringify(l)) as Doc;
  edit(c);
  return c;
};
const sig = (n: number) => signatureOf(n);
const U = "INPUT_PROVENANCE_UNVERIFIED";
const R = "RECONCILIATION_NOT_ACTIVE";
const recordIn = (c: Doc, s = sig(1)): Doc =>
  (c.observation.ledger.records as Doc[]).find((r) => r.signature === s)!;

interface Genuine {
  x: Bundles;
  loaded: CpmmWindowReconciliationEvidence;
  events: ReturnType<typeof readCpmmObservationTransactionEvents>;
}
const genuine = async (s: Scenario): Promise<Genuine> => {
  const x = await once(s);
  return { x, loaded: load(x), events: helperFor(x) };
};

describe("Step 7 CPMM paper-only active-window flow policy", () => {
  let active: Genuine;
  beforeAll(async () => {
    active = await genuine(ACTIVE);
  });
  afterEach(() => {
    for (const d of copies.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("F01: a genuine single BUY swap is paper-only flow eligible", () => {
    const before = JSON.stringify(active.loaded);
    const r = flow(active.loaded, active.events);
    expect(r.refusals).toEqual([]);
    expect(r.status).toBe("PAPER_FLOW_ELIGIBLE");
    expect(r.counts).toEqual({ buys: 1, sells: 0, flowRatio: 1, unit: "SWAP_EVENTS" });
    expect(r.events).toEqual([
      {
        eventId: `${sig(1)}:0:0`,
        signature: sig(1),
        side: "BUY",
        slot: SLOT,
        blockTimeSec: BLOCK_TIME,
        outerInstructionIndex: 0,
        swapIndex: 0,
        tokenAmount: "2500000",
        solAmount: "1000000000",
      },
    ]);
    expect(r.perSignature).toEqual([
      {
        signature: sig(1),
        seq: expect.any(Number),
        eventCount: 1,
        ingestionTotal: 1,
        ingestionAccepted: 1,
      },
    ]);
    expect(r.paperFlow).toMatchObject({
      policy: "CPMM_ACTIVE_WINDOW_FLOW_V1",
      executionContext: "PAPER_SIMULATION",
      validatedEpoch: 1,
      windowStartMs: W_START,
      windowEndMs: W_END,
      timeBasis: "ON_CHAIN",
      decisionTimeMs: DECISION,
    });
    expect(r.markers).toEqual({ paperOnlyFlowEligible: true });
    expect(Object.isFrozen(r) && Object.isFrozen(r.events) && Object.isFrozen(active.events)).toBe(
      true,
    );
    expect(JSON.stringify(active.loaded)).toBe(before);
    expect(r.reconciliation!.status).toBe("RECONCILED_ACTIVE_WINDOW_POLICY_PENDING");
    expect(
      flow(active.loaded, active.events, {
        cpmmPaperFlowPolicy: { enabled: true, executionContext: "BACKTEST" },
      }).status,
    ).toBe("PAPER_FLOW_ELIGIBLE");
  });

  it("F02: genuine BUY and SELL transactions give the established counts and ratio", async () => {
    const g1 = await genuine(ONE_EACH);
    const r1 = flow(g1.loaded, g1.events);
    expect(r1.counts).toEqual({ buys: 1, sells: 1, flowRatio: 1, unit: "SWAP_EVENTS" });
    expect(r1.events.find((e) => e.signature === sig(2))).toMatchObject({
      side: "SELL",
      tokenAmount: "2500000",
      solAmount: "900000000",
    });
    const g2 = await genuine(TWO_ONE);
    const r2 = flow(g2.loaded, g2.events);
    expect(r2.counts).toEqual({ buys: 2, sells: 1, flowRatio: 2, unit: "SWAP_EVENTS" });
    expect(cpmmPaperFlowRatio(0, 0)).toBe(1);
    expect(cpmmPaperFlowRatio(3, 0)).toBe(3);
    expect(cpmmPaperFlowRatio(1, 3)).toBe(0.33);
  });

  it("F03: several target swaps per transaction and a routed swap count; another pool's does not", async () => {
    const g = await genuine(MULTI);
    const r = flow(g.loaded, g.events);
    expect(r.refusals).toEqual([]);
    expect(r.counts).toEqual({ buys: 2, sells: 1, flowRatio: 2, unit: "SWAP_EVENTS" });
    expect(r.perSignature.map((p) => [p.signature, p.eventCount, p.ingestionTotal])).toEqual([
      [sig(1), 2, 2],
      [sig(2), 1, 1],
    ]);
    const ids = r.events.map((e) => e.eventId);
    expect(new Set(ids).size).toBe(3);
    // Two top-level target swaps in signature 1 (instructions 0 and 1); the other pool's swap at
    // instruction 2 is not an event. The routed swap is inside instruction 0 of signature 2.
    expect(
      r.events.filter((e) => e.signature === sig(1)).map((e) => [e.outerInstructionIndex, e.side]),
    ).toEqual([
      [0, "BUY"],
      [1, "SELL"],
    ]);
    const routedEvent = r.events.find((e) => e.signature === sig(2))!;
    expect(routedEvent).toMatchObject({
      outerInstructionIndex: 0,
      side: "BUY",
      solAmount: "7000000",
      tokenAmount: "3000000",
    });
    expect(routedEvent.swapIndex).toBeGreaterThan(0);
  });

  it("F04: a repeated notification is one exchange and its events count once", async () => {
    const g = await genuine(REPEATED);
    const r = flow(g.loaded, g.events);
    expect(r.counts).toEqual({ buys: 1, sells: 0, flowRatio: 1, unit: "SWAP_EVENTS" });
    expect(g.events.transactionEvents).toHaveLength(1);
    expect(g.x.run.e.ledger.records()[0]!.duplicateOccurrences).toBe(2);
  });

  it("F05: the explicit CPMM paper opt-in", () => {
    const l = active.loaded;
    const e = active.events;
    expect(flow(l, e, { cpmmPaperFlowPolicy: undefined }).refusals).toEqual([
      "EXECUTION_CONTEXT_NOT_PAPER",
      "POLICY_NOT_OPTED_IN",
    ]);
    expect(flow(l, e, { cpmmPaperFlowPolicy: { ...policy, enabled: "true" } }).refusals).toEqual([
      "POLICY_NOT_OPTED_IN",
    ]);
    for (const ctx of ["PRODUCTION", "LIVE", undefined]) {
      expect(
        flow(l, e, { cpmmPaperFlowPolicy: { enabled: true, executionContext: ctx } }).refusals,
        String(ctx),
      ).toEqual(["EXECUTION_CONTEXT_NOT_PAPER"]);
    }
    // The AMM option names never opt CPMM in.
    expect(
      flow(l, e, {
        cpmmPaperFlowPolicy: undefined,
        paperActiveWindowPolicy: policy,
        allowActiveWindowQualification: true,
      }).status,
    ).toBe("REFUSED");
    // A getter or a proxy is never read.
    const getter = Object.defineProperty({}, "enabled", { enumerable: true, get: () => true });
    expect(
      flow(l, e, {
        cpmmPaperFlowPolicy: {
          ...policy,
          ...{},
          enabled: undefined,
          executionContext: "PAPER_SIMULATION",
        },
      }).refusals,
    ).toEqual(["POLICY_NOT_OPTED_IN"]);
    expect(
      flow(l, e, {
        cpmmPaperFlowPolicy: Object.assign(getter, { executionContext: "PAPER_SIMULATION" }),
      }).refusals,
    ).toEqual(["POLICY_NOT_OPTED_IN"]);
    expect(flow(l, e, { cpmmPaperFlowPolicy: new Proxy(policy, {}) }).refusals).toEqual([
      "EXECUTION_CONTEXT_NOT_PAPER",
      "POLICY_NOT_OPTED_IN",
    ]);
    const proxied = keep(evaluateCpmmPaperActiveWindowFlow(l, new Proxy(opts(e), {})));
    expect(proxied.refusals).toEqual(["INVALID_INPUT"]);
    // The opt-in is read once: mutating the options afterwards changes nothing.
    const o = { ...opts(e), cpmmPaperFlowPolicy: { ...policy } };
    const r = keep(evaluateCpmmPaperActiveWindowFlow(l, o));
    o.cpmmPaperFlowPolicy.enabled = false as never;
    expect(r.status).toBe("PAPER_FLOW_ELIGIBLE");
  });

  it("F06: the reconciliation is recomputed and must be active", () => {
    const l = active.loaded;
    const R0 = l.history.evidence as Doc;
    const stale = (R0.cutoff.retrievedAtMs as number) + 15_001;
    const r = flow(l, active.events, { decisionTimeMs: stale });
    expect(r.refusals).toEqual([R]);
    expect(r.reconciliation!.blocking).toEqual(["STALE_DATA"]);
    expect(r.counts).toBeNull();
    // A supplied reconciliation result is ignored.
    const supplied = flow(l, active.events, {
      decisionTimeMs: stale,
      reconciliation: { status: "RECONCILED_ACTIVE_WINDOW_POLICY_PENDING", blocking: [] },
    });
    expect(supplied.refusals).toEqual([R]);
    expect(flow(l, active.events, { decisionTimeMs: "x" }).refusals).toEqual(["INVALID_INPUT", R]);
  });

  it("F07: quiet windows, no-target and failed transactions stay pending and refuse (genuine)", async () => {
    const quiet = await genuine(QUIET);
    const q = flow(quiet.loaded, quiet.events);
    expect(q.refusals).toEqual(["QUIET_WINDOW_POLICY_PENDING"]);
    expect(q.counts).toBeNull();
    const noTarget = await genuine(NO_TARGET);
    const n = flow(noTarget.loaded, noTarget.events);
    expect(n.refusals).toEqual(expect.arrayContaining(["POLICY_PENDING_NO_TARGET_SWAP", R]));
    expect(n.reconciliation!.blocking).toContain("POLICY_PENDING_NO_TARGET_SWAP");
    const failed = await genuine(FAILED);
    const f = flow(failed.loaded, failed.events);
    expect(f.refusals).toEqual(expect.arrayContaining(["POLICY_PENDING_FAILED_TRANSACTION", R]));
    for (const x of [q, n, f]) expect(x.markers.paperOnlyFlowEligible).toBe(false);
    // A matched, INGESTED record whose recorded fact is not a resolved swap (pure): each pending
    // policy keeps its own code, and any other fact is FACT_NOT_RESOLVED_SWAPS.
    const fact = (kind: string) =>
      flow(
        mutate(active.loaded, (c) => void (recordIn(c).factKind = kind)),
        active.events,
      ).refusals;
    expect(fact("RESOLVED_NO_TARGET_SWAP")).toEqual([U, "POLICY_PENDING_NO_TARGET_SWAP", R].sort());
    expect(fact("RECORDED_FAILED_TRANSACTION")).toEqual(
      [U, "POLICY_PENDING_FAILED_TRANSACTION", R].sort(),
    );
    expect(fact("UNRESOLVED")).toEqual([U, "FACT_NOT_RESOLVED_SWAPS", R].sort());
  });

  it("F08: event identity, timing, amounts, duplicates and orientation", () => {
    const entry = active.events.transactionEvents![0]!;
    const base = entry.events[0]! as unknown as Doc;
    const rec1 = active.x.run.e.ledger.records()[0]!;
    const ctx = {
      poolAddress: POOL.poolAddress,
      candidateMint: POOL.candidateMint,
      window: { startMs: W_START, endMs: W_END },
      D: DECISION,
    };
    const one = (event: Doc, over: Partial<CpmmPaperFlowEntry> = {}) =>
      collectCpmmPaperFlowEvents(
        [
          {
            signature: sig(1),
            events: [event],
            historySlot: SLOT,
            historyBlockTime: BLOCK_TIME,
            verifiedSlot: SLOT,
            verifiedBlockTimeSec: BLOCK_TIME,
            hostReceivedAtMs: rec1.hostReceivedAtMs,
            ...over,
          },
        ],
        ctx,
      );
    expect(one(base)).toEqual({ events: [expect.objectContaining({ side: "BUY" })], refusals: [] });
    const cases: [string, Doc][] = [
      ["signature", { signature: sig(2) }],
      ["outerInstructionIndex", { outerInstructionIndex: -1, eventId: `${sig(1)}:-1:0` }],
      ["swapIndex", { swapIndex: 1.5, eventId: `${sig(1)}:0:1.5` }],
      ["eventId", { eventId: `${sig(1)}:0:1` }],
      ["poolId", { poolId: POOL.candidateMint }],
      ["tokenMint", { tokenMint: WSOL_MINT }],
      ["slot", { slot: SLOT + 1 }],
      ["timestampProvenance", { timestampProvenance: "HOST_OBSERVED" }],
      ["receiptTimestampMs", { receiptTimestampMs: (base.receiptTimestampMs as number) + 1 }],
      ["side", { side: "buy" }],
      ["tokenAmount", { tokenAmount: "2.5" }],
      ["solAmount", { solAmount: null }],
    ];
    for (const [field, over] of cases) {
      expect(one({ ...base, ...over }).refusals, field).toEqual([`EVENT_INVALID:${field}`]);
    }
    expect(
      one({ ...base, blockTimeSec: BLOCK_TIME + 1, eventTimestampMs: (BLOCK_TIME + 1) * 1000 })
        .refusals,
    ).toEqual(["EVENT_INVALID:blockTimeSec"]);
    expect(one({ ...base, eventTimestampMs: BLOCK_TIME * 1000 + 1 }).refusals).toEqual([
      "EVENT_INVALID:eventTimestampMs",
    ]);
    expect(one(base, { hostReceivedAtMs: DECISION + 1 }).refusals).toEqual([
      "EVENT_INVALID:receiptTimestampMs",
    ]);
    expect(one({ ...base, tokenAmount: "01" }).refusals).toEqual(["EVENT_INVALID:tokenAmount"]);
    // A receipt that agrees with the ledger but is after the decision.
    expect(
      one({ ...base, receiptTimestampMs: DECISION + 1 }, { hostReceivedAtMs: DECISION + 1 })
        .refusals,
    ).toEqual(["EVENT_INVALID:receiptTimestampMs"]);
    // Duplicate canonical keys, within one transaction and across the window.
    expect(
      collectCpmmPaperFlowEvents(
        [
          {
            signature: sig(1),
            events: [base, base],
            historySlot: SLOT,
            historyBlockTime: BLOCK_TIME,
            verifiedSlot: SLOT,
            verifiedBlockTimeSec: BLOCK_TIME,
            hostReceivedAtMs: rec1.hostReceivedAtMs,
          },
        ],
        ctx,
      ).refusals,
    ).toEqual(["EVENT_DUPLICATED"]);
    const e1 = {
      signature: sig(1),
      events: [base],
      historySlot: SLOT,
      historyBlockTime: BLOCK_TIME,
      verifiedSlot: SLOT,
      verifiedBlockTimeSec: BLOCK_TIME,
      hostReceivedAtMs: rec1.hostReceivedAtMs,
    };
    expect(collectCpmmPaperFlowEvents([e1, e1], ctx)).toEqual({
      events: [],
      refusals: ["EVENT_DUPLICATED"],
    });
    expect(collectCpmmPaperFlowEvents(new Proxy([], {}) as never, ctx).refusals).toEqual([]);
    // Orientation: the candidate must not be WSOL (a non-WSOL pair is refused at acquisition).
    const wsol = flow(
      mutate(active.loaded, (c) => void (c.observation.binding.candidateMint = WSOL_MINT)),
      active.events,
    );
    expect(wsol.refusals).toEqual(expect.arrayContaining(["ORIENTATION_UNSUPPORTED", U]));
  });

  it("F09: event binding to the reconciled observation and exchanges", async () => {
    const other = await genuine(TWO_ONE);
    expect(flow(active.loaded, other.events).refusals).toEqual(["EVENTS_DIGEST_MISMATCH"]);
    // Events from another exchange seq than the one slice 3 bound for the signature.
    const moved = flow(
      mutate(active.loaded, (c) => {
        const ex = (
          c.observation.verification.rederivation.components.transactionAnalysis.exchanges as Doc[]
        ).find((x) => x.signature === sig(1))!;
        const entry = (c.observation.sessionWindow as Doc[]).find((x) => x.seq === ex.seq)!;
        ex.seq = 9_999;
        entry.seq = 9_999;
      }),
      active.events,
    );
    expect(moved.refusals).toEqual([U, "EVENTS_BINDING_MISMATCH", R].sort());
    // No analysis credentials: the helper has no events; consistent ingestion totals never count.
    const unavailable = helperFor(active.x, { analysisSecrets: undefined });
    expect(unavailable.transactionEvents).toBeNull();
    expect(isCpmmObservationTransactionEventsResult(unavailable)).toBe(true);
    const r = flow(active.loaded, unavailable);
    expect(r.refusals).toEqual(["EVENTS_UNAVAILABLE"]);
    expect(r.counts).toBeNull();
  });

  it("F10: ingestion accounting is a consistency check only", () => {
    const ing = (edit: (i: Doc) => void) =>
      flow(
        mutate(active.loaded, (c) => edit(recordIn(c).ingestion as Doc)),
        active.events,
      ).refusals;
    const expected = [U, "INGESTION_ACCOUNTING_MISMATCH", R].sort();
    expect(ing((i) => void (i.status = "PARTIAL"))).toEqual(expected);
    expect(ing((i) => void (i.accepted = 0))).toEqual(expected);
    for (const k of ["rejected", "unattempted", "indeterminate"]) {
      expect(
        ing((i) => void (i[k] = 1)),
        k,
      ).toEqual(expected);
    }
    expect(
      ing((i) => {
        i.total = 2;
        i.accepted = 2;
      }),
    ).toEqual(expected);
    // Consistent ingestion alone (an unbranded copy otherwise identical) never yields counts.
    const copy = flow(
      mutate(active.loaded, () => undefined),
      active.events,
    );
    expect(copy.refusals).toEqual([U, R].sort());
    expect(copy.counts).toBeNull();
  });

  it("F11: inherited freshness, causality and completion timing refuse", () => {
    const ev = active.loaded.history.evidence as Doc;
    const retrieved = ev.cutoff.retrievedAtMs as number;
    for (const [d, code] of [
      [retrieved + 15_001, "STALE_DATA"],
      [retrieved - 1, "FUTURE_DATED_EVIDENCE_CUTOFF_RETRIEVAL"],
    ] as const) {
      const r = flow(active.loaded, active.events, { decisionTimeMs: d });
      expect(r.refusals).toEqual([R]);
      expect(r.reconciliation!.blocking).toContain(code);
    }
    const completion = mutate(active.loaded, (c) => {
      const ex = (
        c.observation.verification.rederivation.components.transactionAnalysis.exchanges as Doc[]
      ).find((x) => x.signature === sig(1))!;
      (c.observation.sessionWindow as Doc[]).find((x) => x.seq === ex.seq)!.completedAtMs =
        DECISION + 1;
    });
    const r = flow(completion, active.events);
    expect(r.reconciliation!.blocking).toContain("FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION");
    expect(r.counts).toBeNull();
  });

  it("F12: the helper returns the verifier's exact result and only matched replayable events", async () => {
    const quiet = await genuine(QUIET);
    for (const g of [active, quiet]) {
      const options = {
        acquisitionDir: g.x.acquisitionDir,
        historyDirs: g.x.historyDirs,
        analysisSecrets: [...ANALYSIS.analysisSecrets],
      };
      expect(g.events.verification).toEqual(
        verifyCpmmObservationEvidence(g.x.observation, options),
      );
    }
    expect(quiet.events.transactionEvents).toEqual([]);
    expect(active.events.transactionEvents!.map((x) => [x.signature, x.events.length])).toEqual([
      [sig(1), 1],
    ]);
    // Schema 3: the verifier's result, unchanged, and the events of its matched exchange.
    const x3 = await once(ACTIVE, 3);
    const h3 = helperFor(x3, { historyDirs: undefined });
    expect(h3.verification).toEqual(
      verifyCpmmObservationEvidence(x3.observation, {
        acquisitionDir: x3.acquisitionDir,
        analysisSecrets: [...ANALYSIS.analysisSecrets],
      }),
    );
    // Unavailable analysis (no credentials) returns no events, with the verifier's own result.
    const noAnalysis = helperFor(active.x, { analysisSecrets: undefined });
    expect(noAnalysis.verification.rederivation.components!.transactionAnalysis.analysis).toBe(
      "UNAVAILABLE",
    );
    expect(noAnalysis.transactionEvents).toBeNull();
    // An integrity failure returns no events.
    const broken = copyDir(active.x.observation);
    writeFileSync(path.join(broken, CPMM_EVIDENCE_FILES.ledger), "{}\n");
    const hb = helperFor({ ...active.x, observation: broken });
    expect(hb.verification.integrity.ok).toBe(false);
    expect(hb.transactionEvents).toBeNull();
    // Malformed options never throw; the verifier's own refusal is returned.
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    expect(() =>
      readCpmmObservationTransactionEvents(active.x.observation, revoked.proxy as never),
    ).not.toThrow();
  });

  it("F13: evaluation is pure, and no AMM module is imported", () => {
    const now = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("no clock");
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("no network");
    });
    const timer = vi.spyOn(globalThis, "setTimeout");
    try {
      expect(flow(active.loaded, active.events).status).toBe("PAPER_FLOW_ELIGIBLE");
      expect(now).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(timer).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
      fetchSpy.mockRestore();
      timer.mockRestore();
    }
    const source = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "cpmm-paper-flow-policy.ts"),
      "utf8",
    );
    const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]!);
    expect(
      imports.filter((i) =>
        /RaydiumAmmV4|ExactPoolWindowReconciliationEvaluator|PaperReconciledCandidateFlowAdapter|RollingTradeFlowTracker|node:fs/.test(
          i,
        ),
      ),
    ).toEqual([]);
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(
      /process\.env|Date\.now|setTimeout|fetch\(|evaluateWindow|paperActiveWindowPolicy|paperQuietStreamQualified/,
    );
    expect(keep(evaluateCpmmPaperActiveWindowFlow(null, null)).refusals).toEqual(["INVALID_INPUT"]);
  });

  it("F15: helper results carry unforgeable provenance; fabricated copies always refuse", () => {
    const genuineEvents = active.events;
    expect(isCpmmObservationTransactionEventsResult(genuineEvents)).toBe(true);
    const forge = (edit: (events: Doc[]) => void): Doc => {
      const copy = {
        verification: genuineEvents.verification,
        transactionEvents: genuineEvents.transactionEvents!.map((x) => ({
          seq: x.seq,
          signature: x.signature,
          events: x.events.map((e) => ({ ...e })) as Doc[],
        })),
      };
      edit(copy.transactionEvents[0]!.events);
      return Object.freeze(copy);
    };
    const fabricated: [string, Doc][] = [
      ["BUY to SELL", forge((ev) => void (ev[0]!.side = "SELL"))],
      ["event removed", forge((ev) => void ev.splice(0, 1))],
      [
        "event added",
        forge((ev) => void ev.push({ ...ev[0]!, swapIndex: 9, eventId: `${sig(1)}:0:9` })),
      ],
      [
        "instruction index changed",
        forge((ev) => {
          ev[0]!.outerInstructionIndex = 3;
          ev[0]!.eventId = `${sig(1)}:3:0`;
        }),
      ],
      ["unmodified copy", forge(() => undefined)],
      ["spread", { ...genuineEvents }],
      ["JSON round trip", JSON.parse(JSON.stringify(genuineEvents)) as Doc],
      ["structuredClone", structuredClone(genuineEvents) as Doc],
      ["re-frozen", Object.freeze({ ...genuineEvents })],
      [
        "rebuilt field by field",
        Object.freeze({
          verification: genuineEvents.verification,
          transactionEvents: genuineEvents.transactionEvents,
        }),
      ],
      ["prototype", Object.create(genuineEvents) as Doc],
    ];
    for (const [name, forged] of fabricated) {
      expect(isCpmmObservationTransactionEventsResult(forged), name).toBe(false);
      const r = flow(active.loaded, forged);
      expect(r.refusals, name).toEqual(["EVENTS_PROVENANCE_UNVERIFIED"]);
      expect(r.counts, name).toBeNull();
      expect(r.markers.paperOnlyFlowEligible, name).toBe(false);
    }
    // The check never reads its argument and never throws.
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    for (const v of [null, undefined, 1, "x", revoked.proxy, new Proxy(genuineEvents, {})]) {
      expect(() => isCpmmObservationTransactionEventsResult(v)).not.toThrow();
      expect(isCpmmObservationTransactionEventsResult(v)).toBe(false);
    }
    // A genuine result alone does not suffice: the loaded evidence must be genuine too.
    expect(
      flow(
        mutate(active.loaded, () => undefined),
        genuineEvents,
      ).refusals,
    ).toEqual([U, R].sort());
  });

  it("F14: only paperOnlyFlowEligible can be positive; every other marker is literal false", () => {
    expect(results.length).toBeGreaterThan(40);
    for (const r of results) {
      expect(r.nonCertifications).toEqual(CPMM_PAPER_FLOW_NON_CERTIFICATIONS);
      for (const v of Object.values(r.nonCertifications)) expect(v).toBe(false);
      expect(Object.keys(r.markers)).toEqual(["paperOnlyFlowEligible"]);
      expect(r.markers.paperOnlyFlowEligible).toBe(r.status === "PAPER_FLOW_ELIGIBLE");
      expect(r.unresolvedUncertainties.slice(-CPMM_PAPER_FLOW_UNCERTAINTIES.length)).toEqual(
        CPMM_PAPER_FLOW_UNCERTAINTIES,
      );
      if (r.status === "REFUSED") {
        expect(r.counts).toBeNull();
        expect(r.events).toEqual([]);
        expect(r.paperFlow).toBeNull();
      }
    }
    const eligible = results.filter((r) => r.status === "PAPER_FLOW_ELIGIBLE");
    expect(eligible.length).toBeGreaterThan(3);
    expect(eligible[0]!.providerAssumptions.length).toBeGreaterThan(5);
    expect(CPMM_RECONCILIATION_MAX_DECISION_AGE_MS).toBe(15_000);
  });
});
