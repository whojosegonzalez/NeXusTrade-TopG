/**
 * CPMM pool observation evidence: synthetic offline tests for sealing and integrity verification
 * (assessment §8.38.17 item 17 D–F).
 *
 * Every snapshot is a genuine recorder snapshot: either the real accepted owner, wrapper,
 * collector, ledger, adapter and session over a virtual clock, injected timers, a scripted
 * in-memory fetch and a fake `ws`-like client, or the recorder over the real wrapper alone. Every
 * write goes to a fresh temporary directory, removed afterwards. No socket, request or clock.
 */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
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
  type CpmmOwnerPendingQueueOptions,
  type CpmmOwnerTransport,
} from "../candidate-scanner/CpmmPoolConnectionOwner.js";
import {
  CpmmPoolNotificationCollector,
  type CpmmCollectorLimits,
} from "../candidate-scanner/CpmmPoolNotificationCollector.js";
import {
  createCpmmPoolObservationRecorder,
  createExchangeObserverFanOut,
  type CpmmObservationFinishInput,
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
  CPMM_GET_TRANSACTION_CONFIG,
  CPMM_TX_PURPOSE,
  RaydiumCpmmTransactionSourceAdapter,
  cpmmGetTransactionRequestBody,
  createCpmmExchangeEvidenceRecorder,
} from "../candidate-scanner/RaydiumCpmmTransactionSourceAdapter.js";
import { RollingTradeFlowTracker } from "../candidate-scanner/RollingTradeFlowTracker.js";
import { sealCpmmPoolAcquisitionEvidence } from "./cpmm-pool-acquisition-evidence.js";
import {
  CPMM_EVIDENCE_FALSE_FLAGS,
  CPMM_EVIDENCE_FILES,
  CPMM_EVIDENCE_ROOT_SEGMENTS,
  CPMM_EVIDENCE_SCHEMA_POLICIES,
  CPMM_EVIDENCE_VERIFIER_LIMITS,
  CPMM_HISTORY_LINKED_SCHEMA_POLICY,
  CPMM_HISTORY_LINKS_FILE,
  CPMM_QUEUE_CAPABLE_EVIDENCE_SCHEMA_VERSION,
  CPMM_QUEUE_CAPABLE_SCHEMA_POLICY,
  CPMM_V1_CAPABLE_EVIDENCE_SCHEMA_VERSION,
  sealCpmmObservationEvidence,
  verifyCpmmObservationEvidence,
  type CpmmEvidenceVerificationOptions,
  type CpmmLedgerStructuralCheck,
  type CpmmOwnerQueueStructuralCheck,
  type CpmmOwnerWrapperStructuralCheck,
  type SealCpmmObservationInput,
} from "./cpmm-pool-observation-evidence.js";
import {
  readCpmmHistoryEvidenceForLinkage,
  sealCpmmHistoryEvidence,
  verifyCpmmHistoryEvidence,
} from "./cpmm-history-evidence.js";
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

// ---------------------------------------------------------------------------------------------
// Fixtures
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
  observationMs: 30_000,
  ackTimeoutMs: 5_000,
  unsubscribeAckTimeoutMs: 2_000,
  pingIntervalMs: 10_000,
  pongTimeoutMs: 2_000,
  maxPings: 3,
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

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const flush = async (rounds = 6) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
};

const TMP = mkdtempSync(path.join(tmpdir(), "cpmm-evidence-test-"));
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
const TRACKER_NOW = 1_794_829_422_000;
const NOMINAL_END = OBS_START + 30_000;

function txResult(sig: string, top: Ix[] = [swapBuy()]): unknown {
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
      err: null,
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
const okTx =
  (n: number): Responder =>
  async ({ id }) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id, result: txResult(signatureOf(n)) }), {
      status: 200,
    });

// --- integration harness --------------------------------------------------------------------------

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
    pendingQueue?: CpmmOwnerPendingQueueOptions | undefined;
    adapterLimits?: Partial<typeof ADAPTER_LIMITS> | undefined;
    wrapLedger?:
      | ((ledger: CpmmResolutionAccountingLedger) => CpmmResolutionAccountingLedger)
      | undefined;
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
    ...(transport.adapterLimits ?? {}),
    maxSupportedTransactionVersion: transport.maxSupportedTransactionVersion ?? 0,
  });
  const ledger = new CpmmResolutionAccountingLedger({
    binding: adapter.getBinding(),
    adapter,
    tracker: new RollingTradeFlowTracker({
      poolId: POOL.poolAddress,
      tokenMint: POOL.candidateMint,
      trackingStartedMs: OBS_START,
      clock: () => TRACKER_NOW,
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
  const ownerLedger = transport.wrapLedger ? transport.wrapLedger(ledger) : ledger;
  const owner = new CpmmPoolConnectionOwner({
    session,
    collector,
    ledger: recorder.recordLedger(ownerLedger),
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
    ...(transport.pendingQueue ? { pendingQueue: transport.pendingQueue } : {}),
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

/** A clean run: one resolved notification, a duplicate, a ping, a normal end. */
async function genuineRun(
  o: {
    limits?: Partial<CpmmObservationRecorderLimits>;
    collectorLimits?: Partial<CpmmCollectorLimits>;
    responder?: Responder;
    /** Logs of both notifications (for credential-bearing frames). */
    logs?: string[];
    pingPayload?: Buffer;
    closeMode?: "sync" | "none";
    /** Delivered right after the unsubscribe acknowledgement (after intake, before cleanup). */
    afterIntake?: Buffer;
    wrapTransport?: (t: CpmmOwnerTransport) => CpmmOwnerTransport;
    /** The unsubscribe acknowledgement never arrives (intake ends at its deadline). */
    noUnsubscribeAck?: boolean;
    /** The second notification carries this signature (default: the first one's, a duplicate). */
    secondSignature?: number;
    onExchange?: (clock: { now: number }) => void;
    ledgerLimits?: typeof LEDGER_LIMITS;
    /** How many times the second notification is delivered (default 1). */
    secondDeliveries?: number;
    /** Runs once the second notification and the ping have been handled. */
    afterSecond?: () => void;
    /** Runs after the owner settled and before finish() (later wrapper activity). */
    afterSettlement?: (client: FakeClient) => void;
    signal?: AbortSignal;
    /** The subscribe and unsubscribe responses delivered (default: valid acknowledgements). */
    subscribeResponse?: Buffer;
    unsubscribeResponse?: Buffer;
    ownerLimits?: Partial<CpmmConnectionOwnerLimits>;
    subscribeBeforeOpen?: boolean;
    /** The adapter's request policy (default 0, the historical cap). */
    maxSupportedTransactionVersion?: 0 | 1;
  } = {},
) {
  const ledgerLimits = o.ledgerLimits ?? LEDGER_LIMITS;
  const e = env(
    o.limits,
    o.collectorLimits,
    {
      closeMode: o.closeMode,
      wrapTransport: o.wrapTransport,
      onExchange: o.onExchange,
      signal: o.signal,
      ownerLimits: o.ownerLimits,
      maxSupportedTransactionVersion: o.maxSupportedTransactionVersion,
    },
    ledgerLimits,
  );
  const p = e.owner.run();
  if (o.subscribeBeforeOpen) {
    // The peer answers the subscribe request id before the socket opens (nothing sent yet).
    await flush();
    e.c.message(o.subscribeResponse ?? ackFrame());
    await flush();
  }
  e.c.open();
  await e.to(OBS_START + 10);
  if (!o.subscribeBeforeOpen) e.c.message(o.subscribeResponse ?? ackFrame());
  await flush();
  await e.to(RECEIVED_AT);
  e.script.push(o.responder ?? okTx(1));
  e.c.message(notif(1, o.logs));
  await flush();
  await e.to(RECEIVED_AT + 3_000);
  if (o.secondSignature !== undefined) e.script.push(okTx(o.secondSignature));
  for (let i = 0; i < (o.secondDeliveries ?? 1); i++) {
    e.c.message(notif(o.secondSignature ?? 1, o.logs));
  }
  e.c.emit("ping", o.pingPayload ?? Buffer.from([9, 9]));
  await flush();
  o.afterSecond?.();
  await e.to(NOMINAL_END);
  if (!o.noUnsubscribeAck) e.c.message(o.unsubscribeResponse ?? unsubAck());
  await flush();
  if (o.afterIntake) e.c.message(o.afterIntake);
  await e.to(
    NOMINAL_END +
      (o.closeMode === "none" ? OWNER_LIMITS.cleanupTimeoutMs : 0) +
      (o.noUnsubscribeAck ? OWNER_LIMITS.unsubscribeAckTimeoutMs : 0) +
      10,
  );
  const report = await p;
  if (o.afterSettlement) {
    o.afterSettlement(e.c);
    await flush();
  }
  return {
    snapshot: e.finish(report),
    recorder: e.recorder,
    e,
    report,
    recorderLimits: e.recorderLimits,
    collectorLimits: { ...COLLECTOR_LIMITS, ...o.collectorLimits },
    ledgerLimits,
    ownerLimits: { ...OWNER_LIMITS, ...o.ownerLimits },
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

const NOT_ATTEMPTED = { status: "NOT_ATTEMPTED", implementedComponents: null, components: null };

/** The analysis credentials the harness's adapter was given (supplied explicitly, never read). */
const ANALYSIS = { analysisSecrets: [RPC_URL, SECRET] } as const;
/** Verification without credentials: binding checked, the analysis unavailable with its reason. */
const UNCREDENTIALED = {
  status: "MISSING_EVIDENCE",
  findings: ["MISSING_EVIDENCE:ANALYSIS_CREDENTIALS_NOT_SUPPLIED"],
  analysis: "UNAVAILABLE",
  unavailableReason: "ANALYSIS_CREDENTIALS_NOT_SUPPLIED",
};
/** Without credentials, over response material that is itself missing or redacted. */
const uncredentialed = (...material: string[]) => ({
  ...UNCREDENTIALED,
  findings: [...material, "MISSING_EVIDENCE:ANALYSIS_CREDENTIALS_NOT_SUPPLIED"],
});
/** Credentialed verification of the clean run: one bound swap, decoded and matched. */
const MATCHED_SWAP = {
  status: "REPRODUCED",
  findings: [],
  analysis: "AVAILABLE",
  unavailableReason: null,
  comparedExchanges: 1,
  runtimeOutcomesNotCompared: 0,
  exchanges: [
    {
      decoded: { kind: "RESOLVED_SWAPS", replay: "DECODER_REPLAYABLE", bodyState: "STORED" },
      notAnalysed: null,
      recorded: { factKind: "RESOLVED_SWAPS" },
      comparison: "MATCHED",
    },
  ],
};

/** A clean run's recorded ledger: structurally consistent, every exact cross-check covered. */
const CONSISTENT_LEDGER = {
  status: "STRUCTURALLY_CONSISTENT",
  scope: "RECORDED_LEDGER_STRUCTURE_ONLY",
  ledgerReplayed: false,
  ingestionReplayed: false,
  findings: [],
  coverage: { epochTotals: true, callTotals: true, duplicateDetails: true, eventMetadata: true },
};
/**
 * A clean ingested swap's ledger without a matched analysis (no credentials): consistent as far as
 * checked, but its event-derived verified metadata is uncorroborated, explicitly.
 */
const UNCORROBORATED_LEDGER = {
  ...CONSISTENT_LEDGER,
  status: "MISSING_EVIDENCE",
  findings: ["MISSING_EVIDENCE:LEDGER_EVENT_METADATA_UNCORROBORATED"],
  coverage: { ...CONSISTENT_LEDGER.coverage, eventMetadata: false },
};

/**
 * Pool context and collector reproduced; the transaction analysis and the ledger's structure as
 * expected; owner/wrapper cross-checks explicitly not implemented; runtime accounting not
 * reproduced. A structurally consistent ledger never lowers the implemented components' result.
 */
function expectReproduced(
  v: ReturnType<typeof verifyCpmmObservationEvidence>,
  transactionAnalysis: { status: string } & Record<string, unknown> = UNCREDENTIALED,
  ledger: { status: string } & Record<string, unknown> = CONSISTENT_LEDGER,
  ownerWrapperCrossChecks: { status: string } & Record<string, unknown> = CONSISTENT_OWNER_WRAPPER,
): void {
  const rank = ["REPRODUCED", "LIMITED_BY_REDACTION", "MISSING_EVIDENCE", "MISMATCH"];
  const of = (s: string) => rank.indexOf(s === "STRUCTURALLY_CONSISTENT" ? "REPRODUCED" : s);
  expectLedgerScope(v.rederivation.components!.ledger);
  expectOwnerWrapperScope(v.rederivation.components!.ownerWrapperCrossChecks);
  expect(v.rederivation).toMatchObject({
    status: "PARTIAL",
    implementedComponents:
      rank[
        Math.max(
          of(transactionAnalysis.status),
          of(ledger.status),
          of(ownerWrapperCrossChecks.status),
        )
      ],
    components: {
      poolContext: { status: "REPRODUCED", findings: [] },
      collector: {
        status: "REPRODUCED",
        findings: [],
        structurallyCheckedFrames: 0,
        epochReportCompared: true,
        countersCompared: true,
      },
      transactionAnalysis,
      ledger,
      ownerWrapperCrossChecks,
      runtimeAccounting: { status: "RUNTIME_ACCOUNTING_NOT_REPRODUCED" },
    },
  });
  expect(v.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
  expect(v.acquisitionProvenance).toBe("OPEN_G3");
  expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
}

/** A clean run's owner and wrapper evidence: structurally consistent, every comparison covered. */
const CONSISTENT_OWNER_WRAPPER = {
  status: "STRUCTURALLY_CONSISTENT",
  scope: "RECORDED_OWNER_WRAPPER_STRUCTURE_ONLY",
  ownerReplayed: false,
  wrapperReplayed: false,
  findings: [],
  coverage: {
    wrapper: true,
    ownerIncoming: true,
    ownerOutgoing: true,
    cleanup: true,
    timing: true,
  },
};

/** The owner/wrapper component's fixed scope: structural checks only, never a replay. */
function expectOwnerWrapperScope(c: CpmmOwnerWrapperStructuralCheck): void {
  expect(c).toMatchObject({
    scope: "RECORDED_OWNER_WRAPPER_STRUCTURE_ONLY",
    ownerReplayed: false,
    wrapperReplayed: false,
  });
  expect(c.status).not.toBe("REPRODUCED");
}

/** The ledger component's fixed scope: structural checks only, never a replay. */
function expectLedgerScope(ledger: CpmmLedgerStructuralCheck): void {
  expect(ledger).toMatchObject({
    scope: "RECORDED_LEDGER_STRUCTURE_ONLY",
    ledgerReplayed: false,
    ingestionReplayed: false,
  });
  expect(ledger.status).not.toBe("REPRODUCED");
}

const outDirOf = (root: string, runId = "run-1") =>
  path.join(root, ...CPMM_EVIDENCE_ROOT_SEGMENTS, runId);

function listAll(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...listAll(abs).map((x) => `${name}/${x}`));
    else out.push(name);
  }
  return out.sort();
}

function expectNoCredential(dir: string): void {
  for (const f of listAll(dir)) {
    const text = readFileSync(path.join(dir, ...f.split("/")), "utf8");
    expect(text.includes(SECRET), f).toBe(false);
    expect(text.includes("https://"), f).toBe(false);
    expect(text.includes("wss://"), f).toBe(false);
  }
}

const readJson = (dir: string, rel: string) =>
  JSON.parse(readFileSync(path.join(dir, ...rel.split("/")), "utf8")) as Record<string, unknown>;

/** Rewrites one file and re-digests the report and the manifest consistently. */
function reseal(dir: string, rel: string, mutate: (doc: Record<string, unknown>) => void): void {
  const write = (r: string, doc: unknown) =>
    writeFileSync(path.join(dir, ...r.split("/")), `${JSON.stringify(doc, null, 2)}\n`);
  const digestOf = (r: string) => {
    const b = readFileSync(path.join(dir, ...r.split("/")));
    return { path: r, bytes: b.length, sha256: sha(b) };
  };
  const doc = readJson(dir, rel);
  mutate(doc);
  write(rel, doc);
  if (rel !== CPMM_EVIDENCE_FILES.report && rel !== CPMM_EVIDENCE_FILES.manifest) {
    const report = readJson(dir, CPMM_EVIDENCE_FILES.report);
    report.files = (report.files as { path: string }[]).map((f) =>
      f.path === rel ? digestOf(rel) : f,
    );
    write(CPMM_EVIDENCE_FILES.report, report);
  }
  if (rel !== CPMM_EVIDENCE_FILES.manifest) {
    const manifest = readJson(dir, CPMM_EVIDENCE_FILES.manifest);
    manifest.files = (manifest.files as { path: string }[]).map((f) =>
      f.path === rel || f.path === CPMM_EVIDENCE_FILES.report ? digestOf(f.path) : f,
    );
    write(CPMM_EVIDENCE_FILES.manifest, manifest);
  }
}

/** A sealed copy to tamper with. */
function copyOf(dir: string): string {
  const d = path.join(TMP, `copy-${++dirCounter}`);
  cpSync(dir, d, { recursive: true });
  return d;
}

// --- the recorder over the real wrapper alone ------------------------------------------------------

function wrapperOnly(limits: Partial<CpmmObservationRecorderLimits> = {}) {
  const f = fakeCtor({});
  const w = new CpmmPoolWebSocketTransport({
    endpoint: ENDPOINT,
    clientConstructor: f.ctor,
    limits: WS_LIMITS,
  });
  const recorderLimits = { ...RLIMITS, ...limits };
  const r = createCpmmPoolObservationRecorder({ limits: recorderLimits });
  const t = r.recordTransport(w);
  t.start();
  f.instances[0]!.open();
  return { r, t, c: f.instances[0]!, recorderLimits };
}
const NO_COMPONENTS: CpmmObservationFinishInput = {
  report: null,
  owner: null,
  wrapper: null,
  collector: null,
  ledger: null,
  session: null,
  sessionLedgerStart: 0,
  epoch: 1,
  fanOut: null,
};

// The genuine clean run, sealed once and shared by the tampering tests.
const shared = (async () => {
  const run = await genuineRun();
  const input = sealInput(run.snapshot, run.recorder);
  const result = sealCpmmObservationEvidence(input);
  if (!result.ok) throw new Error(`fixture seal failed: ${result.code}`);
  return { run, input, result, dir: result.outDir };
})();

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

describe("item S step 3: acquisition-bound observation evidence", () => {
  let fixture: Awaited<ReturnType<typeof createBound>>;
  async function createBound() {
    const { input } = await shared;
    const acquisition = await sealAcquisition();
    const boundInput = { ...input, projectRoot: freshRoot(), acquisitionDir: acquisition.outDir };
    const sealed = sealCpmmObservationEvidence(boundInput);
    if (!sealed.ok) throw new Error(`bound observation fixture seal failed: ${sealed.code}`);
    return { acquisition, boundInput, dir: sealed.outDir };
  }
  async function bound() {
    return (fixture ??= await createBound());
  }

  it("reproduces the binding from genuine bundles with an explicit, relocatable dependency", async () => {
    const { acquisition, dir } = await bound();
    const digest = sha(readFileSync(path.join(acquisition.outDir, "evidence-manifest.json")));
    expect(digest).toBe(acquisition.manifestSha256);
    expect(readJson(dir, CPMM_EVIDENCE_FILES.manifest)).toMatchObject({ evidenceSchemaVersion: 2 });
    expect(readJson(dir, CPMM_EVIDENCE_FILES.poolContext)).toMatchObject({
      version: 2,
      acquisition: "ACQUIRED_BOUND",
      acquisitionManifestSha256: digest,
    });
    for (const file of listAll(dir)) {
      const content = readFileSync(path.join(dir, file), "utf8");
      expect(content.includes(JSON.stringify(acquisition.outDir).slice(1, -1))).toBe(false);
    }
    const moved = path.join(freshRoot(), path.basename(acquisition.outDir));
    cpSync(acquisition.outDir, moved, { recursive: true });
    const v = verifyCpmmObservationEvidence(dir, { ...ANALYSIS, acquisitionDir: moved });
    expect(v).toMatchObject({
      integrity: { ok: true, problems: [] },
      retention: { status: "COMPLETE" },
      poolContextProvenance: "ACQUIRED_BOUND",
      acquisitionProvenance: "ACQUIRED_BOUND",
      acquisitionBinding: {
        status: "REPRODUCED",
        findings: [],
        expectedManifestSha256: digest,
        manifestSha256: digest,
        dependency: { integrity: "VERIFIED", computed: "ACQUIRED_REPRODUCED" },
      },
      rederivation: { components: { poolContext: { status: "REPRODUCED" } } },
    });
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    const supplied = verifyCpmmObservationEvidence((await shared).dir, { acquisitionDir: moved });
    expect(supplied.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
    expect(supplied.acquisitionBinding).toBeUndefined();
    unlinkSync(path.join(moved, "accounts.json"));
    expect(verifyCpmmObservationEvidence(dir, { acquisitionDir: moved })).toMatchObject({
      integrity: { ok: true },
      poolContextProvenance: null,
      acquisitionBinding: {
        status: "MISSING_EVIDENCE",
        expectedManifestSha256: digest,
        manifestSha256: digest,
        findings: ["MISSING_EVIDENCE:ACQUISITION:BUNDLE"],
      },
    });
  });

  it("rejects a different exact manifest digest, even if that dependency reproduces the same context", async () => {
    const { dir } = await bound();
    const { outDir: rewritten } = await sealAcquisition("success", "other-acquisition");
    expect(verifyCpmmObservationEvidence(dir, { acquisitionDir: rewritten })).toMatchObject({
      integrity: { ok: true },
      poolContextProvenance: null,
      acquisitionBinding: {
        status: "MISMATCH",
        findings: ["MISMATCH:ACQUISITION_MANIFEST_DIGEST"],
        dependency: { integrity: "VERIFIED", computed: "ACQUIRED_REPRODUCED" },
      },
    });
    unlinkSync(path.join(rewritten, "accounts.json"));
    expect(verifyCpmmObservationEvidence(dir, { acquisitionDir: rewritten })).toMatchObject({
      integrity: { ok: true },
      poolContextProvenance: null,
      acquisitionBinding: {
        status: "MISMATCH",
        findings: ["MISMATCH:ACQUISITION_MANIFEST_DIGEST", "MISSING_EVIDENCE:ACQUISITION:BUNDLE"],
        dependency: { integrity: "FAILED", integrityCode: "FILE_MISSING" },
      },
    });
  });

  it("keeps forged sealed claims and missing dependencies separate from computed provenance", async () => {
    const { boundInput, dir } = await bound();
    for (const [options, finding] of [
      [undefined, "MISSING_EVIDENCE:ACQUISITION_DIRECTORY_NOT_SUPPLIED"],
      [{ acquisitionDir: path.join(freshRoot(), "absent") }, "MISSING_EVIDENCE:ACQUISITION:BUNDLE"],
    ] as const) {
      expect(verifyCpmmObservationEvidence(dir, options)).toMatchObject({
        integrity: { ok: true },
        sealedClaims: { poolContextProvenance: "ACQUIRED_BOUND" },
        poolContextProvenance: null,
        acquisitionProvenance: "OPEN_G3",
        acquisitionBinding: { status: "MISSING_EVIDENCE", findings: [finding] },
      });
    }
    const projectRoot = freshRoot();
    expect(
      sealCpmmObservationEvidence({
        ...boundInput,
        projectRoot,
        poolContext: { ...boundInput.poolContext, acquisition: "ACQUIRED_BOUND" as never },
      }),
    ).toMatchObject({ ok: false, code: "POOL_CONTEXT_ACQUISITION_UNSUPPORTED" });
    expect(existsSync(outDirOf(projectRoot))).toBe(false);
    const supplied = copyOf((await shared).dir);
    reseal(supplied, CPMM_EVIDENCE_FILES.report, (report) => {
      report.poolContextProvenance = report.acquisitionProvenance = "ACQUIRED_BOUND";
    });
    expect(
      verifyCpmmObservationEvidence(supplied, { acquisitionDir: boundInput.acquisitionDir }),
    ).toMatchObject({
      integrity: {
        ok: false,
        problems: expect.arrayContaining(["REPORT_POOL_PROVENANCE_INVALID"]),
      },
      poolContextProvenance: null,
      acquisitionProvenance: "OPEN_G3",
    });
  });

  it("refuses failed, limited and corrupt dependencies independently of observation integrity", async () => {
    const { boundInput, dir, acquisition } = await bound();
    for (const [mode, status, computed, finding] of [
      ["failed", "MISMATCH", "ACQUISITION_FAILED", "MISMATCH:ACQUISITION_FAILED"],
      [
        "redacted",
        "LIMITED_BY_REDACTION",
        "ACQUIRED_LIMITED",
        "LIMITED_BY_REDACTION:ACQUISITION:SNAPSHOT_RESPONSE",
      ],
    ] as const) {
      const other = await sealAcquisition(mode);
      const projectRoot = freshRoot();
      expect(
        sealCpmmObservationEvidence({ ...boundInput, projectRoot, acquisitionDir: other.outDir }),
      ).toMatchObject({ ok: false, code: `ACQUISITION_BINDING:${finding}` });
      expect(existsSync(outDirOf(projectRoot))).toBe(false);
      const forged = copyOf(dir);
      reseal(forged, CPMM_EVIDENCE_FILES.poolContext, (ctx) => {
        ctx.acquisitionManifestSha256 = other.manifestSha256;
      });
      expect(verifyCpmmObservationEvidence(forged, { acquisitionDir: other.outDir })).toMatchObject(
        {
          integrity: { ok: true },
          poolContextProvenance: null,
          acquisitionBinding: {
            status,
            findings: expect.arrayContaining([finding]),
            dependency: { integrity: "VERIFIED", computed },
          },
        },
      );
    }
    const corrupt = path.join(freshRoot(), "acquisition");
    cpSync(acquisition.outDir, corrupt, { recursive: true });
    const accountsPath = path.join(corrupt, "accounts.json");
    const bytes = readFileSync(accountsPath);
    bytes[1] = 0x20;
    writeFileSync(accountsPath, bytes);
    expect(verifyCpmmObservationEvidence(dir, { acquisitionDir: corrupt })).toMatchObject({
      integrity: { ok: true },
      poolContextProvenance: null,
      acquisitionBinding: {
        status: "MISMATCH",
        findings: ["MISMATCH:ACQUISITION_INTEGRITY:FILE_HASH_MISMATCH"],
        dependency: { integrity: "FAILED", integrityCode: "FILE_HASH_MISMATCH" },
      },
    });
  });

  it("rejects independently changed target, position, address, owner, slot, bytes and adapted pool", async () => {
    const { acquisition, dir } = await bound();
    const rec = (o: unknown) => o as Record<string, unknown>;
    const cases: [string, (ctx: Record<string, unknown>) => void][] = [
      [
        "ACQUISITION_TARGET",
        (c) => {
          rec(c.target).candidateMint = key(91);
        },
      ],
      [
        "ACQUISITION_ACCOUNT_POSITION_ADDRESS:VAULT0",
        (c) => {
          const a = rec(c.accounts);
          [a.vault0, a.vault1] = [a.vault1, a.vault0];
        },
      ],
      [
        "ACQUISITION_ACCOUNT_POSITION_ADDRESS:POOL",
        (c) => {
          rec(get(c, "accounts", "pool")).address = key(91);
        },
      ],
      [
        "ACQUISITION_ACCOUNT_OWNER:VAULT1",
        (c) => {
          rec(get(c, "accounts", "vault1")).ownerProgramId = key(91);
        },
      ],
      [
        "ACQUISITION_ACCOUNT_SLOT:VAULT0",
        (c) => {
          rec(get(c, "accounts", "vault0")).slot = FIXTURE.poolAccount.slot + 1;
        },
      ],
      [
        "ACQUISITION_ACCOUNT_BYTES:POOL",
        (c) => {
          const bytes = Buffer.from(FIXTURE.poolAccount.data);
          bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
          Object.assign(rec(get(c, "accounts", "pool", "data")), {
            stored: bytes.toString("base64"),
            originalSha256: sha(bytes),
            storedSha256: sha(bytes),
          });
        },
      ],
      [
        "ACQUISITION_ADAPTED_POOL",
        (c) => {
          rec(c.adaptedPool).baseVaultRaw = { $bigint: "42" };
        },
      ],
    ];
    for (const [finding, mutate] of cases) {
      const copy = copyOf(dir);
      reseal(copy, CPMM_EVIDENCE_FILES.poolContext, mutate);
      expect(
        verifyCpmmObservationEvidence(copy, { acquisitionDir: acquisition.outDir }),
        finding,
      ).toMatchObject({
        integrity: { ok: true },
        poolContextProvenance: null,
        acquisitionBinding: {
          status: "MISMATCH",
          findings: expect.arrayContaining([`MISMATCH:${finding}`]),
        },
      });
    }
  });

  it("does not bind withheld observation bytes and still reports a known owner contradiction", async () => {
    const { dir, acquisition } = await bound();
    const copy = copyOf(dir);
    reseal(copy, CPMM_EVIDENCE_FILES.poolContext, (c) => {
      const a = get(c, "accounts", "pool") as Record<string, unknown>;
      Object.assign(a.data as object, {
        withheldReason: "CREDENTIAL_SCAN_INCONCLUSIVE",
        stored: null,
        storedEncoding: null,
        storedBytes: null,
        storedSha256: null,
      });
    });
    const options = { acquisitionDir: acquisition.outDir };
    expect(verifyCpmmObservationEvidence(copy, options)).toMatchObject({
      integrity: { ok: true },
      poolContextProvenance: null,
      acquisitionBinding: {
        status: "MISSING_EVIDENCE",
        findings: ["MISSING_EVIDENCE:OBSERVATION_ACCOUNT_DATA_UNAVAILABLE:POOL"],
      },
    });
    reseal(copy, CPMM_EVIDENCE_FILES.poolContext, (c) => {
      (get(c, "accounts", "pool") as Record<string, unknown>).ownerProgramId = key(91);
    });
    expect(verifyCpmmObservationEvidence(copy, options)).toMatchObject({
      integrity: { ok: true },
      poolContextProvenance: null,
      acquisitionBinding: {
        status: "MISMATCH",
        findings: [
          "MISSING_EVIDENCE:OBSERVATION_ACCOUNT_DATA_UNAVAILABLE:POOL",
          "MISMATCH:ACQUISITION_ACCOUNT_OWNER:POOL",
        ],
      },
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("CPMM observation evidence: sealing", () => {
  it("E1: a genuine clean run seals exclusively, manifest last, and verifies with complete retention", async () => {
    const run = await genuineRun();
    const order: string[] = [];
    const flags: string[] = [];
    const input = sealInput(run.snapshot, run.recorder, {
      writeEvidenceFile: (abs, content, options) => {
        order.push(abs);
        flags.push(options.flag);
        writeFileSync(abs, content, options);
      },
    });
    const planBefore = JSON.stringify(input.plan);
    const result = sealCpmmObservationEvidence(input);
    expect(result).toMatchObject({ ok: true, status: "SEALED", rederivation: "NOT_IMPLEMENTED" });
    if (!result.ok) return;
    expect(result.outDir).toBe(outDirOf(input.projectRoot));
    expect(path.basename(order[order.length - 1]!)).toBe(CPMM_EVIDENCE_FILES.manifest);
    expect(new Set(flags)).toEqual(new Set(["wx"]));
    expect(order.length).toBe(result.files.length + 1);
    // Exactly the listed files, plus the manifest.
    expect(listAll(result.outDir)).toEqual(
      [...result.files.map((f) => f.path), CPMM_EVIDENCE_FILES.manifest].sort(),
    );
    expect(sha(readFileSync(path.join(result.outDir, CPMM_EVIDENCE_FILES.manifest)))).toBe(
      result.manifestSha256,
    );
    const v = verifyCpmmObservationEvidence(result.outDir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.retention).toEqual({ status: "COMPLETE", reasons: [] });
    expectReproduced(v, UNCREDENTIALED, UNCORROBORATED_LEDGER);
    expectReproduced(verifyCpmmObservationEvidence(result.outDir, ANALYSIS), MATCHED_SWAP);
    expect(v.sealedClaims).toMatchObject({ rederivation: { status: "NOT_IMPLEMENTED" } });
    expect(v.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
    expect(v.acquisitionProvenance).toBe("OPEN_G3");
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    expect(v.manifestSha256).toBe(result.manifestSha256);
    // Content: one exchange, bound to the session window; original and stored digests kept.
    const index = readJson(result.outDir, CPMM_EVIDENCE_FILES.exchangeIndex);
    const [x] = index.exchanges as { seq: number; path: string }[];
    expect((index.exchanges as unknown[]).length).toBe(1);
    const exchange = readJson(result.outDir, x!.path);
    expect(exchange).toMatchObject({
      endpoint: "SESSION_RPC_ENDPOINT_NOT_RETAINED",
      bodyState: "COMPLETE",
    });
    expect(exchange.body).toMatchObject({ storedEncoding: "utf8", payloadRedacted: false });
    const body = exchange.body as { stored: string; storedSha256: string; originalSha256: string };
    expect(sha(Buffer.from(body.stored))).toBe(body.storedSha256);
    expect(body.storedSha256).toBe(body.originalSha256);
    const report = readJson(result.outDir, CPMM_EVIDENCE_FILES.report);
    expect(report).toMatchObject({
      ...CPMM_EVIDENCE_FALSE_FLAGS,
      rederivation: { status: "NOT_IMPLEMENTED" },
      poolContextProvenance: "SUPPLIED_UNVERIFIED",
      credentialsRecorded: false,
      endpointUrlsRecorded: false,
      runOutcome: { connectionRunClean: true, cleanupStatus: "SETTLED" },
    });
    const pool = readJson(result.outDir, CPMM_EVIDENCE_FILES.poolContext);
    expect(pool).toMatchObject({
      acquisition: "SUPPLIED_UNVERIFIED",
      adaptedPool: { baseVaultRaw: { $bigint: "10000000000" } },
    });
    expect(get(pool, "accounts", "pool", "data")).toMatchObject({
      originalSha256: sha(FIXTURE.poolAccount.data),
      storedEncoding: "base64",
    });
    expectNoCredential(result.outDir);
    // Caller objects untouched and never frozen.
    expect(JSON.stringify(input.plan)).toBe(planBefore);
    expect(Object.isFrozen(input.plan)).toBe(false);
    expect(Object.isFrozen(input.poolContext)).toBe(false);
    expect(Object.isFrozen(input.credentials.urls)).toBe(false);
  });

  it("E2: retention pressure seals with integrity, and retention is derived as incomplete with reasons", async () => {
    const limits = { maxIncomingRecords: 2, maxOutgoingPayloadBytes: 10 };
    const run = await genuineRun({ limits });
    expect(run.snapshot.retention.recorderRetentionComplete).toBe(false);
    const recorderLimits = { ...RLIMITS, ...limits };
    const result = sealCpmmObservationEvidence(
      sealInput(run.snapshot, run.recorder, {}, recorderLimits),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const v = verifyCpmmObservationEvidence(result.outDir);
    expect(v.integrity.ok).toBe(true);
    expect(v.retention.status).toBe("INCOMPLETE");
    expect(v.retention.reasons).toEqual(
      expect.arrayContaining([
        "PAYLOAD_OMITTED:transport-records.json",
        "RECORDS_DROPPED:incoming",
      ]),
    );
    const records = readJson(result.outDir, CPMM_EVIDENCE_FILES.transportRecords).records as {
      payload?: { payloadOmitted: string | null; originalSha256: string | null };
    }[];
    const omitted = records.filter((r) => r.payload?.payloadOmitted === "BYTE_ALLOWANCE");
    expect(omitted.length).toBeGreaterThan(0);
    expect(omitted.every((r) => /^[0-9a-f]{64}$/.test(r.payload!.originalSha256!))).toBe(true);
  });

  it("E3: credentials in structured, binary and control payloads are redacted on bytes; scans withhold; files hold no credential", async () => {
    const m = wrapperOnly();
    m.c.message(Buffer.from(JSON.stringify({ [SECRET]: `value ${SECRET} end`, ok: 1 })));
    m.c.message(
      Buffer.concat([Buffer.from([0xff, 0xfe, 0x00]), Buffer.from(SECRET), Buffer.from([0x80])]),
    );
    m.c.emit("ping", Buffer.from(`p:${SECRET}`));
    m.c.message(Buffer.from(`see ${RPC_URL.slice(0, 12)}`)); // a URL prefix: detected, withheld
    m.c.message(Buffer.from("x%252525252541y")); // decoding never settles: inconclusive, withheld
    m.c.message(Buffer.from('{"clean":true}'));
    await flush();
    const snapshot = m.r.finish(NO_COMPONENTS);
    const result = sealCpmmObservationEvidence(sealInput(snapshot, m.r, {}, m.recorderLimits));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payloads).toMatchObject({ redacted: 3, withheld: 2 });
    const records = readJson(result.outDir, CPMM_EVIDENCE_FILES.transportRecords).records as {
      kind: string;
      event?: string;
      payload?: Record<string, unknown>;
    }[];
    const payloads = records.filter((r) => r.kind === "EVENT" && r.payload).map((r) => r.payload!);
    const [structured, binary, ping, url, nested, clean] = payloads;
    expect(structured).toMatchObject({
      storedEncoding: "utf8",
      payloadRedacted: true,
      withheldReason: null,
    });
    expect(structured!.stored).toBe(
      JSON.stringify({ "[REDACTED]": "value [REDACTED] end", ok: 1 }),
    );
    expect(structured!.originalSha256).not.toBe(structured!.storedSha256);
    expect(binary).toMatchObject({ storedEncoding: "base64", payloadRedacted: true });
    const binaryBytes = Buffer.from(binary!.stored as string, "base64");
    expect(binaryBytes.includes(Buffer.from(SECRET))).toBe(false);
    expect(sha(binaryBytes)).toBe(binary!.storedSha256);
    expect(ping).toMatchObject({ payloadRedacted: true, stored: "p:[REDACTED]" });
    expect(url).toMatchObject({ withheldReason: "CREDENTIAL_MATERIAL_DETECTED", stored: null });
    expect(nested).toMatchObject({ withheldReason: "CREDENTIAL_SCAN_INCONCLUSIVE", stored: null });
    expect(clean).toMatchObject({ payloadRedacted: false, stored: '{"clean":true}' });
    expectNoCredential(result.outDir);
    const v = verifyCpmmObservationEvidence(result.outDir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.retention.status).toBe("INCOMPLETE");
    expect(v.retention.reasons).toEqual(
      expect.arrayContaining([
        "PAYLOAD_WITHHELD:transport-records.json",
        "COMPONENT_UNAVAILABLE:report",
        "LEDGER_NOT_RECORDED",
      ]),
    );
  });

  it("E3b: a credential in a structured response body is redacted, and the exchange still binds to the session ledger", async () => {
    const run = await genuineRun({
      responder: async ({ id }) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id, result: null, [SECRET]: SECRET }), {
          status: 200,
        }),
    });
    const result = sealCpmmObservationEvidence(sealInput(run.snapshot, run.recorder));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [x] = readJson(result.outDir, CPMM_EVIDENCE_FILES.exchangeIndex).exchanges as {
      path: string;
    }[];
    const body = readJson(result.outDir, x!.path).body as Record<string, unknown>;
    expect(body).toMatchObject({ payloadRedacted: true, jsonInspection: "INSPECTED" });
    expect(String(body.stored)).toContain('"[REDACTED]":"[REDACTED]"');
    expect(body.originalSha256).not.toBe(body.storedSha256);
    expectNoCredential(result.outDir);
    expect(verifyCpmmObservationEvidence(result.outDir).integrity.ok).toBe(true);
  });

  it("E4: a residual credential anywhere in a rendered file refuses the seal before any directory exists", async () => {
    const { run } = await shared;
    const escaped = SECRET.replace("S", "\\u0053");
    for (const leak of [SECRET, escaped, encodeURIComponent(`${SECRET}/`).replace("S", "%53")]) {
      const context = poolContext();
      const input = sealInput(run.snapshot, run.recorder, {
        poolContext: { ...context, adaptedPool: { ...FIXTURE.adapted, lpMint: leak } },
      });
      const r = sealCpmmObservationEvidence(input);
      expect(r).toMatchObject({
        ok: false,
        status: "SEAL_REFUSED",
        code: "RESIDUAL_CREDENTIAL:pool-context.json",
        outDir: null,
        filesWritten: [],
      });
      expect(existsSync(path.join(input.projectRoot, "data"))).toBe(false);
      expect(JSON.stringify(r).includes(SECRET)).toBe(false);
    }
  });

  it("E5: inputs are validated without running getters or proxies, and never frozen", async () => {
    const { run } = await shared;
    let getterRuns = 0;
    const withGetter = plan();
    Object.defineProperty(withGetter, "epoch", {
      get: () => {
        getterRuns++;
        return 1;
      },
      enumerable: true,
    });
    const nestedGetter = Object.defineProperty({ candidateMint: CANDIDATE }, "poolAddress", {
      get: () => {
        getterRuns++;
        return POOL.poolAddress;
      },
      enumerable: true,
    });
    const cases: [Partial<SealCpmmObservationInput>, string][] = [
      [{ plan: withGetter as never }, "PLAN_ACCESSOR"],
      [{ plan: { ...plan(), binding: nestedGetter } }, "INPUT_ACCESSOR"],
      [{ plan: new Proxy(plan(), {}) as never }, "PLAN_NOT_PLAIN_OBJECT"],
      [{ snapshot: { ...run.snapshot, kind: "OTHER" } as never }, "SNAPSHOT_KIND_INVALID"],
      [{ snapshot: new Proxy(run.snapshot, {}) }, "INPUT_PROXY"],
      [{ plan: plan({ ...RLIMITS, maxIncomingRecords: 1 }) }, "RECORDER_LIMITS_MISMATCH"],
      [{ componentVersions: { ...VERSIONS, owner: "main" } }, "COMPONENT_VERSIONS_INVALID"],
      [
        { poolContext: { ...poolContext(), acquisition: "ACQUIRED" as never } },
        "POOL_CONTEXT_ACQUISITION_UNSUPPORTED",
      ],
      [{ plan: { ...plan(), endpointLabels: { rpc: RPC_URL } } }, "PLAN_ENDPOINT_LABELS_INVALID"],
      [{ runId: "../escape" }, "RUN_ID_INVALID"],
      [{ projectRoot: "relative/root" }, "PROJECT_ROOT_INVALID"],
      [{ credentials: { urls: [], additional: [] } }, "CREDENTIALS_INVALID"],
      [{ credentials: { urls: [RPC_URL], additional: ["abc"] } }, "CREDENTIALS_INVALID"],
      [
        {
          poolContext: {
            ...poolContext(),
            poolAccount: { ...FIXTURE.poolAccount, data: [1] as never },
          },
        },
        "POOL_ACCOUNT_DATA_INVALID",
      ],
      [{ lateActivity: { completions: -1 } }, "LATE_ACTIVITY_INVALID"],
    ];
    for (const [over, code] of cases) {
      const input = sealInput(run.snapshot, run.recorder, over);
      const r = sealCpmmObservationEvidence(input);
      expect(r, code).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID", code });
      expect(existsSync(path.join(input.projectRoot, "data")), code).toBe(false);
    }
    expect(getterRuns).toBe(0);
    // A payload in the snapshot that contradicts its own digest is refused.
    const tampered = JSON.parse(JSON.stringify(run.snapshot)) as CpmmObservationSnapshot;
    (tampered.incoming[0]!.payload as { sha256: string }).sha256 = "0".repeat(64);
    expect(sealCpmmObservationEvidence(sealInput(tampered, run.recorder))).toMatchObject({
      status: "SEAL_INPUT_INVALID",
      code: "SNAPSHOT_PAYLOAD_INCONSISTENT",
    });
    expect(Object.isFrozen(tampered)).toBe(false);
  });

  it("E6: an existing directory is refused and left untouched", async () => {
    const { input, dir } = await shared;
    const before = listAll(dir).map((f) => [f, sha(readFileSync(path.join(dir, ...f.split("/"))))]);
    const again = sealCpmmObservationEvidence({ ...input });
    expect(again).toMatchObject({
      ok: false,
      status: "OUTPUT_DIRECTORY_UNAVAILABLE",
      code: "OUTPUT_DIRECTORY_EXISTS",
      filesWritten: [],
    });
    expect(
      listAll(dir).map((f) => [f, sha(readFileSync(path.join(dir, ...f.split("/"))))]),
    ).toEqual(before);
    expect(verifyCpmmObservationEvidence(dir).integrity.ok).toBe(true);
  });

  it("E7: a partial write failure reports what was created, leaves no manifest, and is never retried", async () => {
    const { run } = await shared;
    let calls = 0;
    const input = sealInput(run.snapshot, run.recorder, {
      writeEvidenceFile: (abs, content, options) => {
        calls++;
        if (calls === 4) {
          const e = new Error(`disk failure at ${abs} ${SECRET}`) as Error & { code: string };
          e.code = "EIO";
          throw e;
        }
        writeFileSync(abs, content, options);
      },
    });
    const r = sealCpmmObservationEvidence(input);
    expect(r).toMatchObject({
      ok: false,
      status: "ARTIFACT_WRITE_FAILED",
      code: "ARTIFACT_WRITE_FAILED:EIO",
      failedFile: CPMM_EVIDENCE_FILES.transportDiagnostics,
      filesWritten: [
        CPMM_EVIDENCE_FILES.plan,
        CPMM_EVIDENCE_FILES.poolContext,
        CPMM_EVIDENCE_FILES.ownerReport,
      ],
      directoriesCreated: [],
    });
    expect(calls).toBe(4);
    expect(JSON.stringify(r).includes(SECRET)).toBe(false);
    const outDir = outDirOf(input.projectRoot);
    expect(existsSync(path.join(outDir, CPMM_EVIDENCE_FILES.manifest))).toBe(false);
    expect(verifyCpmmObservationEvidence(outDir).integrity.problems).toEqual(["MANIFEST_MISSING"]);
    // A failure after the exchanges directory exists reports it too.
    let n = 0;
    const late = sealInput(run.snapshot, run.recorder, {
      writeEvidenceFile: (abs, content, options) => {
        if (++n === 10) throw Object.assign(new Error("x"), { code: "ENOSPC" });
        writeFileSync(abs, content, options);
      },
    });
    expect(sealCpmmObservationEvidence(late)).toMatchObject({
      status: "ARTIFACT_WRITE_FAILED",
      code: "ARTIFACT_WRITE_FAILED:ENOSPC",
      directoriesCreated: ["exchanges"],
    });
  });
});

describe("CPMM observation evidence: verification", () => {
  const problemsOf = (dir: string) => verifyCpmmObservationEvidence(dir).integrity.problems;

  it("V1: byte, size, missing, unlisted and directory tampering fail integrity and stop processing", async () => {
    const { dir } = await shared;
    const a = copyOf(dir);
    const file = path.join(a, CPMM_EVIDENCE_FILES.collector);
    const bytes = readFileSync(file);
    bytes[10] = bytes[10] === 0x20 ? 0x21 : 0x20;
    writeFileSync(file, bytes);
    const va = verifyCpmmObservationEvidence(a);
    expect(va.integrity.problems).toEqual(["HASH_MISMATCH:collector.json"]);
    expect(va.retention).toEqual({ status: "NOT_EVALUATED", reasons: [] });
    expect(va.rederivation).toEqual(NOT_ATTEMPTED);
    expect(va.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);

    const b = copyOf(dir);
    appendFileSync(path.join(b, CPMM_EVIDENCE_FILES.ledger), " ");
    expect(problemsOf(b)).toEqual(["SIZE_MISMATCH:ledger.json"]);

    const c = copyOf(dir);
    unlinkSync(path.join(c, CPMM_EVIDENCE_FILES.recording));
    expect(problemsOf(c)).toEqual(["MISSING_FILE:recording.json"]);

    const d = copyOf(dir);
    writeFileSync(path.join(d, "extra.json"), "{}");
    mkdirSync(path.join(d, "other"));
    mkdirSync(path.join(d, "exchanges", "nested"));
    writeFileSync(path.join(d, "exchanges", "nested", "x.json"), "{}");
    expect(problemsOf(d)).toEqual(
      expect.arrayContaining([
        "UNLISTED_FILE:extra.json",
        "UNLISTED_DIRECTORY:other",
        "UNLISTED_DIRECTORY:exchanges/nested",
      ]),
    );
  });

  it("V2: links are rejected: a junction inside, a hard-linked file, and a junction as the directory itself", async () => {
    const { dir } = await shared;
    const outside = path.join(TMP, `outside-${++dirCounter}`);
    mkdirSync(outside);
    const a = copyOf(dir);
    symlinkSync(outside, path.join(a, "linked"), "junction");
    expect(problemsOf(a)).toEqual(["LINK_REJECTED:linked"]);

    const b = copyOf(dir);
    linkSync(path.join(b, CPMM_EVIDENCE_FILES.ledger), path.join(outside, "ledger-link.json"));
    expect(problemsOf(b)).toEqual(["LINK_REJECTED:ledger.json"]);

    const c = path.join(TMP, `junction-${++dirCounter}`);
    symlinkSync(copyOf(dir), c, "junction");
    expect(problemsOf(c)).toEqual(["OUTPUT_DIRECTORY_INVALID"]);
    expect(problemsOf("relative/dir")).toEqual(["OUTPUT_DIRECTORY_INVALID"]);
    expect(problemsOf(path.join(TMP, "absent"))).toEqual(["OUTPUT_DIRECTORY_MISSING"]);
  });

  it("V3b: manifest-entry confinement codes are identical on every platform", async () => {
    // Manifest paths are portable data, so the verifier must classify them the same way on
    // Windows and POSIX hosts; CI runs this on both.
    const { dir } = await shared;
    const notConfined = [
      "C:/abs.json", // Windows drive, forward slash
      "C:\\abs.json", // Windows drive, backslash
      "d:/x/y.json",
      "\\\\server\\share\\x.json", // UNC
      "//server/share/x.json", // UNC, forward slashes
      "\\abs.json", // Windows root-relative
      "/abs.json", // POSIX absolute
      "/etc/passwd",
      "../outside.json", // traversal
      "exchanges/../../x.json",
      "a\\..\\..\\x.json",
    ];
    // Ordinary relative names (a drive-relative name included) stay merely unknown.
    const unknown = ["unknown.json", "exchanges/notes.txt", "sub/dir/file.json", "C:abs.json"];
    const push = (p: string) => (m: Record<string, unknown>) =>
      (m.files as unknown[]).push({ path: p, bytes: 1, sha256: "0".repeat(64) });
    for (const p of notConfined) {
      const d = copyOf(dir);
      reseal(d, CPMM_EVIDENCE_FILES.manifest, push(p));
      const problems = problemsOf(d);
      expect(problems, p).toContain("MANIFEST_PATH_NOT_CONFINED");
      expect(
        problems.filter((x) => x.startsWith("MANIFEST_PATH_UNKNOWN:")),
        p,
      ).toEqual([]);
    }
    for (const p of unknown) {
      const d = copyOf(dir);
      reseal(d, CPMM_EVIDENCE_FILES.manifest, push(p));
      const problems = problemsOf(d);
      expect(
        problems.filter((x) => x.startsWith("MANIFEST_PATH_UNKNOWN:")),
        p,
      ).toHaveLength(1);
      expect(problems, p).not.toContain("MANIFEST_PATH_NOT_CONFINED");
    }
  });

  it("V3: manifest schema, versions, confinement, uniqueness, order, required files and bounds", async () => {
    const { dir } = await shared;
    const cases: [(m: Record<string, unknown>) => void, string[]][] = [
      [(m) => (m.kind = "OTHER"), ["MANIFEST_KIND_INVALID"]],
      [(m) => (m.version = 2), ["MANIFEST_VERSION_UNSUPPORTED"]],
      [(m) => (m.evidenceSchemaVersion = 9), ["EVIDENCE_SCHEMA_VERSION_UNSUPPORTED"]],
      [
        (m) => ((m.componentVersions as Record<string, string>).owner = "HEAD"),
        ["MANIFEST_COMPONENT_VERSIONS_INVALID"],
      ],
      [(m) => (m.extra = 1), ["MANIFEST_SCHEMA_INVALID"]],
      [
        (m) =>
          (m.files as { path: string }[]).push({
            path: "../outside.json",
            bytes: 1,
            sha256: "0".repeat(64),
          } as never),
        ["MANIFEST_PATH_NOT_CONFINED"],
      ],
      [
        (m) =>
          (m.files as unknown[]).push({ path: "C:/abs.json", bytes: 1, sha256: "0".repeat(64) }),
        ["MANIFEST_PATH_NOT_CONFINED"],
      ],
      [
        (m) =>
          (m.files as unknown[]).push({
            path: CPMM_EVIDENCE_FILES.manifest,
            bytes: 1,
            sha256: "0".repeat(64),
          }),
        ["MANIFEST_PATH_UNKNOWN:cpmm-observation-manifest.json"],
      ],
      [
        (m) => {
          const f = m.files as unknown[];
          f.push({ ...(f[0] as object) });
        },
        [`MANIFEST_PATH_DUPLICATE:${CPMM_EVIDENCE_FILES.collector}`],
      ],
      [(m) => (m.files as unknown[]).reverse(), ["MANIFEST_NOT_SORTED"]],
      [
        (m) =>
          (m.files = (m.files as { path: string }[]).filter(
            (f) => f.path !== CPMM_EVIDENCE_FILES.ledger,
          )),
        ["REQUIRED_FILE_NOT_LISTED:ledger.json"],
      ],
      [
        (m) =>
          ((m.files as { bytes: number }[])[0]!.bytes =
            CPMM_EVIDENCE_VERIFIER_LIMITS.maxFileBytes + 1),
        [`MANIFEST_FILE_TOO_LARGE:${CPMM_EVIDENCE_FILES.collector}`],
      ],
      [(m) => ((m.files as { sha256: string }[])[0]!.sha256 = "ABC"), ["MANIFEST_ENTRY_MALFORMED"]],
    ];
    for (const [mutate, expected] of cases) {
      const d = copyOf(dir);
      reseal(d, CPMM_EVIDENCE_FILES.manifest, mutate);
      const problems = problemsOf(d);
      for (const p of expected) expect(problems, p).toContain(p);
    }
    // Too many entries is refused before any entry is read.
    const many = copyOf(dir);
    reseal(many, CPMM_EVIDENCE_FILES.manifest, (m) => {
      m.files = Array.from({ length: CPMM_EVIDENCE_VERIFIER_LIMITS.maxEntries + 1 }, () => ({}));
    });
    expect(problemsOf(many)).toEqual(["MANIFEST_FILES_INVALID"]);
    // An oversized manifest is refused before it is read.
    const big = copyOf(dir);
    writeFileSync(
      path.join(big, CPMM_EVIDENCE_FILES.manifest),
      Buffer.alloc(CPMM_EVIDENCE_VERIFIER_LIMITS.maxManifestBytes + 1, 0x20),
    );
    expect(problemsOf(big)).toEqual(["MANIFEST_TOO_LARGE"]);
    // Invalid UTF-8 in the manifest, or in a listed file.
    const bad = copyOf(dir);
    writeFileSync(path.join(bad, CPMM_EVIDENCE_FILES.manifest), Buffer.from([0x7b, 0xff, 0x7d]));
    expect(problemsOf(bad)).toEqual(["MANIFEST_SCHEMA_INVALID"]);
    const badFile = copyOf(dir);
    writeFileSync(
      path.join(badFile, CPMM_EVIDENCE_FILES.recording),
      Buffer.from([0x7b, 0xff, 0x7d]),
    );
    reseal(badFile, CPMM_EVIDENCE_FILES.manifest, (m) => {
      m.files = (m.files as { path: string }[]).map((f) =>
        f.path === CPMM_EVIDENCE_FILES.recording
          ? { path: f.path, bytes: 3, sha256: sha(Buffer.from([0x7b, 0xff, 0x7d])) }
          : f,
      );
    });
    expect(problemsOf(badFile)).toEqual(["FILE_NOT_JSON:recording.json"]);
  });

  it("V4: consistent rewrites are still caught: report references, claims, payload encodings and digests, ordinal order", async () => {
    const { dir } = await shared;
    const exchangeFile = (
      readJson(dir, CPMM_EVIDENCE_FILES.exchangeIndex).exchanges as { path: string }[]
    )[0]!.path;
    const firstPayloadRecord = (doc: Record<string, unknown>) =>
      (doc.records as { payload?: Record<string, unknown> }[]).find(
        (r) => r.payload && r.payload.stored !== null,
      )!.payload!;
    const cases: [string, (d: Record<string, unknown>) => void, string][] = [
      [
        CPMM_EVIDENCE_FILES.report,
        (r) => (r.admissionEligible = true),
        "REPORT_FLAG_INVALID:admissionEligible",
      ],
      [
        CPMM_EVIDENCE_FILES.report,
        (r) => (r.rederivation = { status: "REPRODUCED" }),
        "REPORT_REDERIVATION_CLAIM_INVALID",
      ],
      [
        CPMM_EVIDENCE_FILES.report,
        (r) => ((r.files as { sha256: string }[])[0]!.sha256 = "0".repeat(64)),
        "REPORT_REFERENCES_MISMATCH",
      ],
      [
        CPMM_EVIDENCE_FILES.poolContext,
        (p) => (p.acquisition = "ACQUIRED"),
        "POOL_CONTEXT_PROVENANCE_INVALID",
      ],
      [CPMM_EVIDENCE_FILES.ledger, (l) => (l.kind = "OTHER"), "FILE_KIND_INVALID:ledger.json"],
      [
        CPMM_EVIDENCE_FILES.transportRecords,
        (t) => (firstPayloadRecord(t).stored = `${String(firstPayloadRecord(t).stored)} `),
        "PAYLOAD_SIZE_MISMATCH",
      ],
      [
        CPMM_EVIDENCE_FILES.transportRecords,
        (t) => {
          const p = firstPayloadRecord(t);
          const s = String(p.stored);
          p.stored = `${s.slice(0, -1)}${s.endsWith("}") ? "]" : "}"}`;
        },
        "PAYLOAD_DIGEST_MISMATCH",
      ],
      [
        CPMM_EVIDENCE_FILES.transportRecords,
        (t) => {
          const p = firstPayloadRecord(t);
          p.storedEncoding = "base64";
          p.stored = Buffer.from(String(p.stored)).toString("base64");
        },
        "PAYLOAD_ENCODING_INVALID",
      ],
      [
        CPMM_EVIDENCE_FILES.transportRecords,
        (t) => (firstPayloadRecord(t).payloadRedacted = true),
        "PAYLOAD_REDACTION_INCONSISTENT",
      ],
      [
        CPMM_EVIDENCE_FILES.transportRecords,
        (t) => (firstPayloadRecord(t).withheldReason = "CREDENTIAL_SCAN_INCONCLUSIVE"),
        "PAYLOAD_STATE_INCONSISTENT",
      ],
      [
        CPMM_EVIDENCE_FILES.transportRecords,
        (t) => {
          const p = firstPayloadRecord(t);
          p.stored = "\ud800";
        },
        "PAYLOAD_ENCODING_INVALID",
      ],
      [
        CPMM_EVIDENCE_FILES.transportRecords,
        (t) => (t.records as unknown[]).reverse(),
        "TRANSPORT_RECORDS_NOT_IN_ORDINAL_ORDER",
      ],
      [
        CPMM_EVIDENCE_FILES.poolContext,
        (p) => {
          const data = get(p, "accounts", "vault0", "data") as Record<string, unknown>;
          data.stored = `${String(data.stored).slice(0, -4)}AAA`; // not canonical base64
        },
        "PAYLOAD_ENCODING_INVALID",
      ],
      [
        CPMM_EVIDENCE_FILES.poolContext,
        (p) => {
          // "/x==" decodes to 0xFF exactly like the canonical "/w==": only re-encoding detects it.
          const data = get(p, "accounts", "vault0", "data") as Record<string, unknown>;
          Object.assign(data, {
            stored: "/x==",
            storedBytes: 1,
            storedSha256: sha(Buffer.from([0xff])),
            originalBytes: 1,
            originalSha256: sha(Buffer.from([0xff])),
          });
        },
        "PAYLOAD_ENCODING_INVALID",
      ],
    ];
    for (const [file, mutate, expected] of cases) {
      const d = copyOf(dir);
      reseal(d, file, mutate);
      const problems = problemsOf(d);
      expect(
        problems.some((p) => p.startsWith(expected)),
        `${expected} in ${problems.join(",")}`,
      ).toBe(true);
    }
    // The exchange index and the session-ledger window must agree.
    const ledgerCases: [string, (d: Record<string, unknown>) => void, string][] = [
      [
        exchangeFile,
        (x) => ((x.entry as Record<string, unknown>).jsonRpcId = 999),
        "EXCHANGE_SESSION_LEDGER_MISMATCH",
      ],
      [
        CPMM_EVIDENCE_FILES.sessionLedger,
        (s) => ((s.window as { value: unknown[] }).value = []),
        "EXCHANGE_NOT_IN_SESSION_LEDGER",
      ],
      [
        CPMM_EVIDENCE_FILES.sessionLedger,
        (s) => (s.window = { status: "READ_FAILED", code: "THREW" }),
        "EXCHANGE_NOT_IN_SESSION_LEDGER",
      ],
      [CPMM_EVIDENCE_FILES.exchangeIndex, (i) => (i.exchanges = []), "EXCHANGE_FILE_NOT_INDEXED"],
      [
        exchangeFile,
        (x) => (x.endpoint = RPC_URL.replace(SECRET, "x")),
        "EXCHANGE_ENDPOINT_INVALID",
      ],
    ];
    for (const [file, mutate, expected] of ledgerCases) {
      const d = copyOf(dir);
      reseal(d, file, mutate);
      const problems = problemsOf(d);
      expect(
        problems.some((p) => p.startsWith(expected)),
        `${expected} in ${problems.join(",")}`,
      ).toBe(true);
    }
  });

  it("V5: retention is derived from the evidence, never from recorded completeness flags", async () => {
    const run = await genuineRun({ limits: { maxIncomingPayloadBytes: 8 } });
    const recorderLimits = { ...RLIMITS, maxIncomingPayloadBytes: 8 };
    const r = sealCpmmObservationEvidence(
      sealInput(run.snapshot, run.recorder, {}, recorderLimits),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The report's informational copy of the recorder's flags is never consulted.
    const d = copyOf(r.outDir);
    reseal(d, CPMM_EVIDENCE_FILES.report, (rep) => {
      rep.recordedByRecorder = { recorderRetentionComplete: true, instrumentationComplete: true };
    });
    const v = verifyCpmmObservationEvidence(d);
    expect(v.integrity.ok).toBe(true);
    expect(v.retention.status).toBe("INCOMPLETE");
    expect(v.retention.reasons).toContain("PAYLOAD_OMITTED:transport-records.json");
    // The recorder's own flag, rewritten against its own counts, is a contradiction.
    const f = copyOf(r.outDir);
    reseal(f, CPMM_EVIDENCE_FILES.recording, (rec) => {
      (rec.retention as Record<string, unknown>).recorderRetentionComplete = true;
    });
    expect(verifyCpmmObservationEvidence(f)).toMatchObject({
      integrity: { ok: false, problems: ["RECORDING_RETENTION_CONTRADICTORY"] },
      retention: { status: "NOT_EVALUATED" },
    });
    // Removing a CPMM request's exchange (index, file and manifest) is missing evidence.
    const { dir } = await shared;
    const e = copyOf(dir);
    const exchangeFile = (
      readJson(e, CPMM_EVIDENCE_FILES.exchangeIndex).exchanges as { path: string }[]
    )[0]!.path;
    unlinkSync(path.join(e, ...exchangeFile.split("/")));
    reseal(e, CPMM_EVIDENCE_FILES.manifest, (m) => {
      m.files = (m.files as { path: string }[]).filter((f) => f.path !== exchangeFile);
    });
    reseal(e, CPMM_EVIDENCE_FILES.report, (rep) => {
      rep.files = (rep.files as { path: string }[]).filter((f) => f.path !== exchangeFile);
    });
    reseal(e, CPMM_EVIDENCE_FILES.exchangeIndex, (i) => (i.exchanges = []));
    reseal(e, CPMM_EVIDENCE_FILES.recording, (rec) => {
      const x = (rec.retention as Record<string, Record<string, number>>).exchanges!;
      x.observed = 0;
      x.retained = 0;
    });
    const ve = verifyCpmmObservationEvidence(e);
    expect(ve.integrity).toEqual({ ok: true, problems: [] });
    expect(ve.retention.reasons).toEqual(["EXCHANGE_MISSING"]);
  });

  it("V6: source boundary: inert imports, no environment, clock, network, console or CLI", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./cpmm-pool-observation-evidence.ts", import.meta.url)),
      "utf8",
    );
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
    const imports = [...code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    expect(imports).toEqual([
      "node:crypto",
      "node:fs",
      "node:path",
      "node:util",
      "../candidate-scanner/CpmmPoolObservationRecorder.js",
      "../candidate-scanner/CpmmPoolNotificationCollector.js",
      "../candidate-scanner/RaydiumCpmmPoolStateAdapter.js",
      // The accepted ledger's exported invalid codes and types only (no ledger is constructed).
      "../candidate-scanner/CpmmResolutionAccountingLedger.js",
      "../candidate-scanner/ExactPoolHistoryEnumerator.js",
      "../candidate-scanner/CpmmWindowPlacement.js",
      "../candidate-scanner/RaydiumCpmmTransactionSourceAdapter.js",
      // Schema 4 only: the read-only stage A history verifier (offline; no dispatch).
      "./cpmm-history-evidence.js",
      // Offline verifier only; the observation module never calls acquisition or dispatch.
      "./cpmm-pool-acquisition-evidence.js",
      "./evidence-credential-sanitizer.js",
    ]);
    for (const banned of [
      /\bprocess\b/,
      /\bDate\b/,
      /\bperformance\b/,
      /\bsetTimeout\b|\bsetInterval\b|\bsetImmediate\b/,
      /\bconsole\b/,
      /\bfetch\b/,
      /\brequire\(/,
      /\bimport\(/,
      /node:(net|http|https|tls|dns|child_process|os|worker_threads)/,
      /\bWebSocket\b/,
      /import\.meta/,
      /\bargv\b/,
    ]) {
      expect(code, String(banned)).not.toMatch(banned);
    }
    // The module's top level only declares; it touches nothing on import.
    expect(code).not.toMatch(/^(?:mkdirSync|writeFileSync|readFileSync|lstatSync|readdirSync)\(/m);
  });
});

function get(v: unknown, ...keys: string[]): unknown {
  let cur = v;
  for (const k of keys) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

describe("Structural and retention boundaries (review of 84546f3)", () => {
  const sealed = async (o: Parameters<typeof genuineRun>[0] = {}) => {
    const run = await genuineRun(o);
    const r = sealCpmmObservationEvidence(sealInput(run.snapshot, run.recorder));
    if (!r.ok) throw new Error(`seal failed: ${r.code}`);
    return r.outDir;
  };
  const exchangeOf = (dir: string) =>
    (readJson(dir, CPMM_EVIDENCE_FILES.exchangeIndex).exchanges as { path: string }[])[0]!.path;
  const integrityFails = (dir: string, expected: string) => {
    const v = verifyCpmmObservationEvidence(dir);
    expect(v.integrity.ok, expected).toBe(false);
    expect(v.integrity.problems, expected).toContain(expected);
    expect(v.retention, expected).toEqual({ status: "NOT_EVALUATED", reasons: [] });
    expect(v.rederivation, expected).toEqual(NOT_ATTEMPTED);
  };

  it("N1: faithfully recorded partial and unread response bodies pass integrity, and retention says what is missing", async () => {
    const cases: [Responder, string, string][] = [
      [
        async () => new Response("x".repeat(200_001), { status: 200 }),
        "PARTIAL_OVERFLOW",
        "EXCHANGE_BODY_PARTIAL",
      ],
      [
        async () => {
          throw new Error("transport failure");
        },
        "NOT_READ",
        "EXCHANGE_BODY_NOT_READ",
      ],
    ];
    for (const [responder, state, reason] of cases) {
      const dir = await sealed({ responder });
      const ex = readJson(dir, exchangeOf(dir));
      expect(ex.bodyState).toBe(state);
      expect(get(ex, "entry", "bodyComplete")).toBe(false);
      if (state === "NOT_READ") {
        expect(ex.body).toBeNull();
        expect(ex.observedBodyBytes).toBeNull();
      } else {
        expect(ex.body).toMatchObject({ payloadOmitted: null, withheldReason: null });
        expect(ex.observedBodyBytes as number).toBeGreaterThan(
          get(ex, "body", "originalBytes") as number,
        );
      }
      const v = verifyCpmmObservationEvidence(dir);
      expect(v.integrity).toEqual({ ok: true, problems: [] });
      expect(v.retention.status).toBe("INCOMPLETE");
      expect(v.retention.reasons).toContain(reason);
      // The missing response material is reported, whatever the recorded fact (review of 0375e1a).
      expectReproduced(v, uncredentialed(`MISSING_EVIDENCE:RESPONSE_BODY_${state}`));
      expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    }
  });

  it("N2: collector retention comes from its arrays and counts; a completeness flag cannot override drops", async () => {
    const cases: [Partial<CpmmCollectorLimits>, string, string][] = [
      [
        { maxRetainedFrameRecords: 1 },
        "COLLECTOR_FRAME_RECORDS_DROPPED",
        "COLLECTOR_FRAME_COUNT_INCONSISTENT",
      ],
      [
        { maxRetainedNotifications: 1 },
        "COLLECTOR_NOTIFICATION_RECORDS_DROPPED",
        "COLLECTOR_NOTIFICATION_COUNT_INCONSISTENT",
      ],
    ];
    const mrOf = (doc: Record<string, unknown>, section: string) =>
      get(doc, section, "value", "metadataRetention") as Record<string, unknown>;
    for (const [collectorLimits, reason, countProblem] of cases) {
      const dir = await sealed({ collectorLimits });
      const v = verifyCpmmObservationEvidence(dir);
      expect(v.integrity).toEqual({ ok: true, problems: [] });
      expect(v.retention.reasons).toContain(reason);
      // Only the epoch report's flag rewritten (the review's reproduction): a contradiction.
      const a = copyOf(dir);
      reseal(a, CPMM_EVIDENCE_FILES.collector, (c) => (mrOf(c, "epochReport").complete = true));
      integrityFails(a, "COLLECTOR_RETENTION_CONTRADICTORY:epochReport");
      const b = copyOf(dir);
      reseal(b, CPMM_EVIDENCE_FILES.collector, (c) => (mrOf(c, "counters").complete = true));
      integrityFails(b, "COLLECTOR_RETENTION_CONTRADICTORY:counters");
      // The epoch report rewritten consistently still cannot hide the collector's own drops.
      const c = copyOf(dir);
      reseal(c, CPMM_EVIDENCE_FILES.collector, (doc) => {
        Object.assign(mrOf(doc, "epochReport"), {
          frameRecordsDropped: 0,
          notificationRecordsDropped: 0,
          complete: true,
        });
      });
      const vc = verifyCpmmObservationEvidence(c);
      expect(vc.integrity).toEqual({ ok: true, problems: [] });
      expect(vc.retention.reasons).toContain(reason);
      // Both rewritten consistently: the frame and notification totals no longer add up.
      const d = copyOf(dir);
      reseal(d, CPMM_EVIDENCE_FILES.collector, (doc) => {
        for (const s of ["epochReport", "counters"]) {
          Object.assign(mrOf(doc, s), {
            frameRecordsDropped: 0,
            notificationRecordsDropped: 0,
            complete: true,
          });
        }
      });
      integrityFails(d, countProblem);
    }
    // Retained counts must equal the arrays actually sealed; the epoch never exceeds the collector.
    const { dir } = await shared;
    const arrays: [(c: Record<string, unknown>) => void, string][] = [
      [
        (c) => (get(c, "frameRecords", "value") as unknown[]).pop(),
        "COLLECTOR_FRAME_RECORDS_INCONSISTENT",
      ],
      [
        (c) => (get(c, "notifications", "value") as unknown[]).pop(),
        "COLLECTOR_NOTIFICATIONS_INCONSISTENT",
      ],
      [
        (c) => {
          const mr = mrOf(c, "epochReport");
          mr.frameRecordsRetained = (mr.frameRecordsRetained as number) + 1;
        },
        "COLLECTOR_RETENTION_INCONSISTENT",
      ],
    ];
    for (const [mutate, expected] of arrays) {
      const d = copyOf(dir);
      reseal(d, CPMM_EVIDENCE_FILES.collector, mutate);
      integrityFails(d, expected);
    }
  });

  it("N3: missing payloads and malformed required structures fail integrity and stop evaluation", async () => {
    const { dir } = await shared;
    const exchange = exchangeOf(dir);
    const record = (t: Record<string, unknown>, pick: (r: Record<string, unknown>) => boolean) =>
      (t.records as Record<string, unknown>[]).find(pick)!;
    const isMessage = (r: Record<string, unknown>) => r.kind === "EVENT" && r.event === "message";
    const TR = CPMM_EVIDENCE_FILES.transportRecords;
    const COL = CPMM_EVIDENCE_FILES.collector;
    const REC = CPMM_EVIDENCE_FILES.recording;
    const cases: [string, (d: Record<string, unknown>) => void, string][] = [
      [exchange, (x) => (x.body = null), "EXCHANGE_BODY_MISSING"],
      [exchange, (x) => (x.requestBody = null), "EXCHANGE_REQUEST_BODY_INCONSISTENT"],
      [exchange, (x) => (x.method = "PUT"), "EXCHANGE_METHOD_INVALID"],
      [exchange, (x) => (x.bodyState = "UNRECOGNIZED"), "EXCHANGE_BODY_STATE_INVALID"],
      [exchange, (x) => (x.bodyState = "NOT_READ"), "EXCHANGE_BODY_COMPLETENESS_INCONSISTENT"],
      [
        exchange,
        (x) => (x.observedBodyBytes = (x.observedBodyBytes as number) + 1),
        "EXCHANGE_BODY_INCONSISTENT",
      ],
      [exchange, (x) => (x.maxResponseBytes = null), "EXCHANGE_LIMIT_INVALID"],
      [
        exchange,
        (x) => {
          // Unread, yet carrying a body and an observed size.
          x.bodyState = "NOT_READ";
          (x.entry as Record<string, unknown>).bodyComplete = false;
        },
        "EXCHANGE_BODY_INCONSISTENT",
      ],
      [
        exchange,
        (x) => {
          // A partial body whose observed size does not exceed the limit.
          x.bodyState = "PARTIAL_OVERFLOW";
          (x.entry as Record<string, unknown>).bodyComplete = false;
        },
        "EXCHANGE_OVERFLOW_WITHIN_LIMIT",
      ],
      [TR, (t) => (record(t, isMessage).payload = null), "TRANSPORT_RECORD_PAYLOAD_MISSING"],
      [TR, (t) => delete record(t, isMessage).payload, "TRANSPORT_RECORD_PAYLOAD_MISSING"],
      [
        TR,
        (t) =>
          (record(t, (r) => r.kind === "EVENT" && r.event === "open").payload = record(
            t,
            isMessage,
          ).payload),
        "TRANSPORT_RECORD_PAYLOAD_UNEXPECTED",
      ],
      [
        TR,
        (t) => (record(t, (r) => r.kind === "COMPLETION").payload = null),
        "TRANSPORT_RECORD_PAYLOAD_UNEXPECTED",
      ],
      [
        TR,
        (t) => (record(t, isMessage).category = "lifecycle"),
        "TRANSPORT_RECORD_CATEGORY_INVALID",
      ],
      [TR, (t) => (record(t, isMessage).kind = "OTHER"), "TRANSPORT_RECORD_KIND_INVALID"],
      [
        COL,
        (c) => (c.frameRecords = { status: "READ" }),
        "COMPONENT_SECTION_MALFORMED:collectorFrameRecords",
      ],
      [
        COL,
        (c) => ((c.frameRecords as Record<string, unknown>).extra = 1),
        "COMPONENT_SECTION_MALFORMED:collectorFrameRecords",
      ],
      [
        COL,
        (c) => (c.epochReport = { status: "READ_FAILED", code: "free text" }),
        "COMPONENT_SECTION_MALFORMED:collectorEpochReport",
      ],
      [
        COL,
        (c) =>
          ((
            get(c, "counters", "value", "metadataRetention") as Record<string, unknown>
          ).frameRecordsRetained = "4"),
        "COMPONENT_SECTION_MALFORMED:collectorCounters",
      ],
      [
        COL,
        (c) => (c.notifications = { status: "MAYBE" }),
        "COMPONENT_SECTION_MALFORMED:collectorNotifications",
      ],
      [
        CPMM_EVIDENCE_FILES.sessionLedger,
        (s) => ((s.window as { value: unknown[] }).value = [{}]),
        "COMPONENT_SECTION_MALFORMED:sessionLedgerWindow",
      ],
      [CPMM_EVIDENCE_FILES.sessionLedger, (s) => (s.start = "0"), "SESSION_LEDGER_START_MALFORMED"],
      [
        CPMM_EVIDENCE_FILES.ownerReport,
        (o) => ((get(o, "lateEvents", "value") as Record<string, unknown>).close = "0"),
        "COMPONENT_SECTION_MALFORMED:ownerLateEvents",
      ],
      [
        REC,
        (r) => (r.fanOut = { status: "READ" }),
        "COMPONENT_SECTION_MALFORMED:fanOutDiagnostics",
      ],
      [
        REC,
        (r) => delete (r.pending as Record<string, unknown>).accountSettlementsPending,
        "RECORDING_PENDING_MALFORMED",
      ],
      [
        REC,
        (r) =>
          ((get(r, "pending", "completionsAwaitingFirstCall") as Record<string, unknown>).send =
            "0"),
        "RECORDING_PENDING_MALFORMED",
      ],
      [
        REC,
        (r) => ((r.pending as Record<string, unknown>).extra = 0),
        "RECORDING_PENDING_MALFORMED",
      ],
      [
        REC,
        (r) => {
          const s = get(r, "retention", "incoming") as Record<string, number>;
          s.observed = s.observed! + 1;
          s.retained = s.retained! + 1;
        },
        "RECORD_COUNT_INCONSISTENT:incoming",
      ],
      [
        REC,
        (r) => ((get(r, "retention", "outgoing") as Record<string, number>).observed = 99),
        "RECORD_COUNT_INCONSISTENT:outgoing",
      ],
      [
        REC,
        (r) => ((r.instrumentation as Record<string, unknown>).complete = false),
        "RECORDING_INSTRUMENTATION_INCONSISTENT",
      ],
      [REC, (r) => (r.ledgerRecorded = "yes"), "RECORDING_SCOPE_MALFORMED"],
      [
        CPMM_EVIDENCE_FILES.ledger,
        (l) => (l.calls = [{ kind: "OTHER" }]),
        "LEDGER_CALLS_MALFORMED",
      ],
    ];
    for (const [file, mutate, expected] of cases) {
      const d = copyOf(dir);
      reseal(d, file, mutate);
      integrityFails(d, expected);
    }
  });

  it("N4: controls: legitimate nulls, fixed-code read failures and absent components pass integrity", async () => {
    const { dir } = await shared;
    const records = readJson(dir, CPMM_EVIDENCE_FILES.transportRecords).records as Record<
      string,
      unknown
    >[];
    const nulls = records.filter((r) => "payload" in r && r.payload === null);
    expect(nulls.map((r) => `${String(r.kind)}:${String(r.event ?? r.method)}`)).toEqual(
      expect.arrayContaining(["CALL:close", "CALL:start", "EVENT:close", "EVENT:open"]),
    );
    expect(records.some((r) => r.kind === "COMPLETION" && !("payload" in r))).toBe(true);
    expect(verifyCpmmObservationEvidence(dir)).toMatchObject({
      integrity: { ok: true, problems: [] },
      retention: { status: "COMPLETE", reasons: [] },
    });
    const sections: [string, (d: Record<string, unknown>) => void, string][] = [
      [
        CPMM_EVIDENCE_FILES.ownerReport,
        (o) => (o.lateEvents = { status: "READ_FAILED", code: "THREW" }),
        "COMPONENT_UNAVAILABLE:ownerLateEvents",
      ],
      [
        CPMM_EVIDENCE_FILES.ledger,
        (l) => (l.epochs = { status: "NOT_SUPPLIED" }),
        "COMPONENT_UNAVAILABLE:ledgerEpochs",
      ],
      [
        CPMM_EVIDENCE_FILES.collector,
        (c) => ((c.epochReport as Record<string, unknown>).value = null),
        "COLLECTOR_EPOCH_REPORT_MISSING",
      ],
    ];
    for (const [file, mutate, reason] of sections) {
      const d = copyOf(dir);
      reseal(d, file, mutate);
      const v = verifyCpmmObservationEvidence(d);
      expect(v.integrity, reason).toEqual({ ok: true, problems: [] });
      expect(v.retention, reason).toEqual({ status: "INCOMPLETE", reasons: [reason] });
    }
  });

  it("N5: sealing refuses the same contradictions in the snapshot before any directory exists", async () => {
    const { run } = await shared;
    const copy = () => JSON.parse(JSON.stringify(run.snapshot)) as Record<string, unknown>;
    const comp = (s: Record<string, unknown>) =>
      s.components as Record<string, Record<string, unknown>>;
    const firstExchange = (s: Record<string, unknown>) =>
      (s.exchanges as Record<string, unknown>[])[0]!;
    const cases: [(s: Record<string, unknown>) => void, string][] = [
      [
        (s) =>
          ((s.incoming as Record<string, unknown>[]).find((r) => r.event === "message")!.payload =
            null),
        "TRANSPORT_RECORD_PAYLOAD_MISSING",
      ],
      [(s) => (firstExchange(s).body = null), "EXCHANGE_BODY_MISSING"],
      [(s) => (firstExchange(s).requestBody = null), "EXCHANGE_REQUEST_BODY_INCONSISTENT"],
      [
        (s) => (comp(s).collectorFrameRecords = { status: "READ" }),
        "COMPONENT_SECTION_MALFORMED:collectorFrameRecords",
      ],
      [
        (s) =>
          ((
            get(comp(s), "collectorCounters", "value", "metadataRetention") as Record<
              string,
              unknown
            >
          ).complete = false),
        "COLLECTOR_RETENTION_CONTRADICTORY:counters",
      ],
      [
        (s) => delete (s.pending as Record<string, unknown>).transportCallsInProgress,
        "RECORDING_PENDING_MALFORMED",
      ],
      [
        (s) => ((get(s, "retention", "lifecycle") as Record<string, number>).retained = 0),
        "RECORD_COUNT_INCONSISTENT:lifecycle",
      ],
    ];
    for (const [mutate, expected] of cases) {
      const s = copy();
      mutate(s);
      const input = sealInput(s as unknown as CpmmObservationSnapshot, run.recorder);
      expect(sealCpmmObservationEvidence(input), expected).toMatchObject({
        ok: false,
        status: "SEAL_INPUT_INVALID",
        code: `SNAPSHOT_STRUCTURE_INVALID:${expected}`,
      });
      expect(existsSync(path.join(input.projectRoot, "data")), expected).toBe(false);
    }
  });
});

describe("Response-limit relationships (review of 55daf13)", () => {
  /** The effective limit: the stricter of the lane (200,000) and the adapter's request (100,000). */
  const LIMIT = ADAPTER_LIMITS.maxResponseBytes;
  const exchangeFileOf = (dir: string) =>
    (readJson(dir, CPMM_EVIDENCE_FILES.exchangeIndex).exchanges as { path: string }[])[0]!.path;
  /** Rewrites the exchange and keeps the session window's `bodyComplete` in agreement. */
  const rewrite = (dir: string, mutate: (x: Record<string, unknown>) => void) => {
    const file = exchangeFileOf(dir);
    const seq = get(readJson(dir, file), "entry", "seq");
    reseal(dir, file, mutate);
    const bodyComplete = get(readJson(dir, file), "entry", "bodyComplete");
    reseal(dir, CPMM_EVIDENCE_FILES.sessionLedger, (s) => {
      for (const e of get(s, "window", "value") as Record<string, unknown>[]) {
        if (e.seq === seq) e.bodyComplete = bodyComplete;
      }
    });
  };
  const partial = (observed: (o: number) => number, limit: (o: number) => number) => {
    return (x: Record<string, unknown>) => {
      const original = get(x, "body", "originalBytes") as number;
      x.bodyState = "PARTIAL_OVERFLOW";
      (x.entry as Record<string, unknown>).bodyComplete = false;
      x.observedBodyBytes = observed(original);
      x.maxResponseBytes = limit(original);
    };
  };

  it("N6: limits and observed sizes that the bounded reader cannot produce fail integrity", async () => {
    const { dir } = await shared;
    const clean = readJson(dir, exchangeFileOf(dir));
    expect(clean).toMatchObject({ bodyState: "COMPLETE", maxResponseBytes: LIMIT });
    expect(clean.observedBodyBytes).toBe(get(clean, "body", "originalBytes"));
    const cases: [(x: Record<string, unknown>) => void, string][] = [
      // The review's reproduction: the clean 2,373-byte complete response under a limit of 1 or 0.
      [(x) => (x.maxResponseBytes = 1), "EXCHANGE_BODY_EXCEEDS_LIMIT"],
      [(x) => (x.maxResponseBytes = 0), "EXCHANGE_LIMIT_INVALID"],
      [(x) => (x.maxResponseBytes = -1), "EXCHANGE_LIMIT_INVALID"],
      [(x) => (x.maxResponseBytes = 1.5), "EXCHANGE_LIMIT_INVALID"],
      [(x) => (x.maxResponseBytes = String(LIMIT)), "EXCHANGE_LIMIT_INVALID"],
      [
        (x) => (x.maxResponseBytes = (x.observedBodyBytes as number) - 1),
        "EXCHANGE_BODY_EXCEEDS_LIMIT",
      ],
      // The review's second reproduction: an overflow claimed one byte past the original, far
      // below the limit, with the session window in agreement.
      [
        partial(
          (o) => o + 1,
          () => LIMIT,
        ),
        "EXCHANGE_OVERFLOW_WITHIN_LIMIT",
      ],
      [
        partial(
          (o) => o,
          (o) => o,
        ),
        "EXCHANGE_OVERFLOW_WITHIN_LIMIT",
      ],
      // Beyond the limit, but the retained prefix is not the limit's length.
      [
        partial(
          (o) => o + 1,
          (o) => o - 1,
        ),
        "EXCHANGE_PREFIX_LENGTH_INCONSISTENT",
      ],
      [
        partial(
          (o) => o + 10,
          (o) => o + 1,
        ),
        "EXCHANGE_PREFIX_LENGTH_INCONSISTENT",
      ],
    ];
    for (const [mutate, expected] of cases) {
      const d = copyOf(dir);
      rewrite(d, mutate);
      const v = verifyCpmmObservationEvidence(d);
      expect(v.integrity.problems, expected).toContain(expected);
      expect(v.retention, expected).toEqual({ status: "NOT_EVALUATED", reasons: [] });
    }
    // The shape the bounded reader does produce (prefix = limit < observed) is accepted, and
    // retention says the body is partial.
    const ok = copyOf(dir);
    rewrite(
      ok,
      partial(
        (o) => o + 1,
        (o) => o,
      ),
    );
    const v = verifyCpmmObservationEvidence(ok);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.retention.reasons).toEqual(["EXCHANGE_BODY_PARTIAL"]);
  });

  it("N7: sealing refuses the same limit relationships before any directory exists", async () => {
    const { run } = await shared;
    const cases: [(x: Record<string, unknown>) => void, string][] = [
      [(x) => (x.maxResponseBytes = 1), "EXCHANGE_BODY_EXCEEDS_LIMIT"],
      [(x) => (x.maxResponseBytes = 0), "EXCHANGE_LIMIT_INVALID"],
      [
        (x) => {
          x.bodyState = "PARTIAL_OVERFLOW";
          (x.entry as Record<string, unknown>).bodyComplete = false;
          x.observedBodyBytes = (get(x, "body", "byteLength") as number) + 1;
        },
        "EXCHANGE_OVERFLOW_WITHIN_LIMIT",
      ],
      [
        (x) => {
          const original = get(x, "body", "byteLength") as number;
          x.bodyState = "PARTIAL_OVERFLOW";
          (x.entry as Record<string, unknown>).bodyComplete = false;
          x.observedBodyBytes = original + 1;
          x.maxResponseBytes = original - 1;
        },
        "EXCHANGE_PREFIX_LENGTH_INCONSISTENT",
      ],
    ];
    for (const [mutate, expected] of cases) {
      const s = JSON.parse(JSON.stringify(run.snapshot)) as Record<string, unknown>;
      mutate((s.exchanges as Record<string, unknown>[])[0]!);
      const input = sealInput(s as unknown as CpmmObservationSnapshot, run.recorder);
      expect(sealCpmmObservationEvidence(input), expected).toMatchObject({
        ok: false,
        status: "SEAL_INPUT_INVALID",
        code: `SNAPSHOT_STRUCTURE_INVALID:${expected}`,
      });
      expect(existsSync(path.join(input.projectRoot, "data")), expected).toBe(false);
    }
  });

  it("N8: controls: an empty complete body, completion exactly at the limit, overflow by one byte, and a redacted body", async () => {
    const cases: [string, Responder, string, number, number, string[]][] = [
      ["empty", async () => new Response("", { status: 200 }), "COMPLETE", 0, 0, []],
      [
        "at the limit",
        async () => new Response("x".repeat(LIMIT), { status: 200 }),
        "COMPLETE",
        LIMIT,
        LIMIT,
        [],
      ],
      [
        "one byte beyond",
        async () => new Response("x".repeat(LIMIT + 1), { status: 200 }),
        "PARTIAL_OVERFLOW",
        LIMIT + 1,
        LIMIT,
        ["EXCHANGE_BODY_PARTIAL"],
      ],
    ];
    for (const [label, responder, state, observed, original, reasons] of cases) {
      const run = await genuineRun({ responder });
      const r = sealCpmmObservationEvidence(sealInput(run.snapshot, run.recorder));
      expect(r.ok, label).toBe(true);
      if (!r.ok) continue;
      const ex = readJson(r.outDir, exchangeFileOf(r.outDir));
      expect(ex, label).toMatchObject({
        bodyState: state,
        observedBodyBytes: observed,
        maxResponseBytes: LIMIT,
        body: { originalBytes: original },
      });
      const v = verifyCpmmObservationEvidence(r.outDir);
      expect(v.integrity, label).toEqual({ ok: true, problems: [] });
      expect(v.retention, label).toEqual({
        status: reasons.length === 0 ? "COMPLETE" : "INCOMPLETE",
        reasons,
      });
      expectReproduced(
        v,
        state === "COMPLETE"
          ? UNCREDENTIALED
          : uncredentialed(`MISSING_EVIDENCE:RESPONSE_BODY_${state}`),
      );
      expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    }
    // Redaction changes the stored length; the rules compare original byte counts.
    const run = await genuineRun({
      responder: async ({ id }) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id, result: null, note: SECRET }), {
          status: 200,
        }),
    });
    const r = sealCpmmObservationEvidence(sealInput(run.snapshot, run.recorder));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ex = readJson(r.outDir, exchangeFileOf(r.outDir));
    expect(ex.body).toMatchObject({ payloadRedacted: true });
    expect(get(ex, "body", "storedBytes")).not.toBe(get(ex, "body", "originalBytes"));
    expect(ex.observedBodyBytes).toBe(get(ex, "body", "originalBytes"));
    expect(verifyCpmmObservationEvidence(r.outDir).integrity).toEqual({ ok: true, problems: [] });
  });
});

describe("Re-derivation, partial (item G): pool context and collector replay", () => {
  type Run = Awaited<ReturnType<typeof genuineRun>>;
  const sealRun = (run: Run) => {
    const r = sealCpmmObservationEvidence(
      sealInput(run.snapshot, run.recorder, {}, run.recorderLimits, run.collectorLimits),
    );
    if (!r.ok) throw new Error(`seal failed: ${r.code}`);
    return r.outDir;
  };
  const components = (
    dir: string,
    options?: Parameters<typeof verifyCpmmObservationEvidence>[1],
  ) => {
    const v = verifyCpmmObservationEvidence(dir, options);
    expect(v.integrity, "integrity").toEqual({ ok: true, problems: [] });
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    expect(v.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
    expect(v.acquisitionProvenance).toBe("OPEN_G3");
    return { v, ...v.rederivation.components! };
  };
  const TR = CPMM_EVIDENCE_FILES.transportRecords;
  const records = (doc: Record<string, unknown>) => doc.records as Record<string, unknown>[];
  const messages = (doc: Record<string, unknown>) =>
    records(doc).filter((r) => r.kind === "EVENT" && r.event === "message");
  const isUtf8 = (b: Buffer) => {
    try {
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
      return true;
    } catch {
      return false;
    }
  };
  const bytesOf = (p: Record<string, unknown>) =>
    p.storedEncoding === "base64"
      ? Buffer.from(p.stored as string, "base64")
      : Buffer.from(p.stored as string, "utf8");
  /** A consistent payload rewrite (digests and sizes kept true; redaction flags honest). */
  const setBytes = (p: Record<string, unknown>, bytes: Buffer, redacted: boolean) => {
    const utf8 = isUtf8(bytes);
    Object.assign(p, {
      storedEncoding: utf8 ? "utf8" : "base64",
      stored: utf8 ? bytes.toString("utf8") : bytes.toString("base64"),
      storedBytes: bytes.length,
      storedSha256: sha(bytes),
    });
    if (redacted) Object.assign(p, { payloadRedacted: true, redactions: 1 });
    else Object.assign(p, { originalBytes: bytes.length, originalSha256: sha(bytes) });
  };
  const accountData = (doc: Record<string, unknown>, name: string) =>
    get(doc, "accounts", name, "data") as Record<string, unknown>;

  it("G1: a genuine clean run reproduces its pool context and its whole collection; the sealed report's claims stay separate", async () => {
    const { dir } = await shared;
    const { v, poolContext, collector } = components(dir);
    expect(poolContext).toEqual({ status: "REPRODUCED", findings: [] });
    expect(collector).toEqual({
      status: "REPRODUCED",
      findings: [],
      handedOverMessages: 4,
      replayedFrames: 4,
      structurallyCheckedFrames: 0,
      epochReportCompared: true,
      countersCompared: true,
    });
    expect(v.rederivation.status).toBe("PARTIAL");
    // Without analysis credentials the transaction analysis is unavailable, with its reason.
    expect(v.rederivation.implementedComponents).toBe("MISSING_EVIDENCE");
    expect(v.rederivation.components!.transactionAnalysis).toMatchObject(UNCREDENTIALED);
    expect(components(dir, ANALYSIS).v.rederivation.implementedComponents).toBe("REPRODUCED");
    // The sealed report still says what the sealer could say; verification computed the rest.
    expect(v.sealedClaims).toMatchObject({
      rederivation: { status: "NOT_IMPLEMENTED" },
      poolContextProvenance: "SUPPLIED_UNVERIFIED",
      acquisitionProvenance: "OPEN_G3",
      runOutcome: { connectionRunClean: true },
    });
    // The two identical notifications are resolved by order alone: swapping them changes nothing.
    const d = copyOf(dir);
    reseal(d, TR, (t) => {
      const [, first, second] = messages(t);
      [first!.payload, second!.payload] = [second!.payload, first!.payload];
    });
    expect(components(d).collector.status).toBe("REPRODUCED");
  });

  it("G2: altered raw accounts, identities, slots, bindings or adapted pool are mismatches; redaction and withholding are reported as such", async () => {
    const { dir } = await shared;
    const PC = CPMM_EVIDENCE_FILES.poolContext;
    const cases: [string, (d: Record<string, unknown>) => void, string][] = [
      [
        PC,
        (c) => {
          const p = accountData(c, "vault0");
          const b = bytesOf(p);
          b[64] = b[64]! ^ 0x01; // the SPL token amount
          setBytes(p, b, false);
        },
        "MISMATCH:ADAPTED_POOL",
      ],
      [
        PC,
        (c) =>
          ((get(c, "accounts", "pool") as Record<string, unknown>).ownerProgramId =
            SPL_TOKEN_PROGRAM_ID),
        "MISMATCH:ADAPTER_REFUSED",
      ],
      [
        PC,
        (c) => ((get(c, "accounts", "vault1") as Record<string, unknown>).slot = 300_000_001),
        "MISMATCH:ADAPTER_REFUSED" /* SLOT_DISCREPANCY */,
      ],
      [
        PC,
        (c) => ((get(c, "adaptedPool", "baseVaultRaw") as Record<string, unknown>).$bigint = "1"),
        "MISMATCH:ADAPTED_POOL",
      ],
      [
        CPMM_EVIDENCE_FILES.plan,
        (p) => ((get(p, "plan", "binding") as Record<string, unknown>).candidateMint = WSOL_MINT),
        "MISMATCH:TARGET_BINDING",
      ],
      [
        CPMM_EVIDENCE_FILES.collector,
        (c) =>
          ((get(c, "epochReport", "value", "binding") as Record<string, unknown>).candidateMint =
            WSOL_MINT),
        "MISMATCH:COLLECTOR_BINDING",
      ],
      [
        PC,
        (c) => {
          const p = accountData(c, "vault0");
          const b = bytesOf(p);
          b[100] = b[100]! ^ 0xff;
          setBytes(p, b, true);
        },
        "LIMITED_BY_REDACTION:ACCOUNT_DATA_REDACTED:vault0",
      ],
      [
        PC,
        (c) =>
          Object.assign(accountData(c, "pool"), {
            storedEncoding: null,
            stored: null,
            storedBytes: null,
            storedSha256: null,
            withheldReason: "CREDENTIAL_SCAN_INCONCLUSIVE",
            jsonInspection: null,
          }),
        "MISSING_EVIDENCE:ACCOUNT_DATA_UNAVAILABLE:pool",
      ],
    ];
    for (const [file, mutate, finding] of cases) {
      const d = copyOf(dir);
      reseal(d, file, mutate);
      const { poolContext, v } = components(d);
      expect(poolContext.findings, finding).toContain(finding);
      expect(poolContext.status, finding).toBe(finding.split(":")[0]);
      expect(v.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
    }
    // An unrelated redaction never hides a contradiction.
    const d = copyOf(dir);
    reseal(d, PC, (c) => {
      const p = accountData(c, "vault0");
      const b = bytesOf(p);
      b[100] = b[100]! ^ 0xff;
      setBytes(p, b, true);
      (c.target as Record<string, unknown>).candidateMint = WSOL_MINT;
    });
    const { poolContext } = components(d);
    expect(poolContext.status).toBe("MISMATCH");
    expect(poolContext.findings).toEqual(
      expect.arrayContaining([
        "MISMATCH:TARGET_BINDING",
        "LIMITED_BY_REDACTION:ACCOUNT_DATA_REDACTED:vault0",
      ]),
    );
  });

  it("G3: reordered messages, altered receipt times, transitions, reports and counts are mismatches", async () => {
    const { dir } = await shared;
    const COL = CPMM_EVIDENCE_FILES.collector;
    const cases: [string, (d: Record<string, unknown>) => void, string][] = [
      [
        TR,
        (t) => {
          const [ack, note] = messages(t);
          [ack!.payload, note!.payload] = [note!.payload, ack!.payload];
        },
        "MISMATCH:FRAME_ASSOCIATION",
      ],
      [
        COL,
        (c) => {
          const fr = (get(c, "frameRecords", "value") as Record<string, number>[])[1]!;
          fr.receivedAtMs = fr.receivedAtMs! + 1;
        },
        "MISMATCH:NOTIFICATIONS",
      ],
      [
        TR,
        (t) => {
          const send = records(t).find((r) => r.kind === "CALL" && r.method === "send")!;
          const p = send.payload as Record<string, unknown>;
          setBytes(
            p,
            Buffer.from(bytesOf(p).toString("utf8").replace(`"id":${SUB_REQ}`, '"id":99')),
            false,
          );
        },
        "MISMATCH:SUBSCRIBE_FRAME",
      ],
      [
        TR,
        (t) => {
          const send = records(t).filter((r) => r.kind === "CALL" && r.method === "send")[1]!;
          const p = send.payload as Record<string, unknown>;
          setBytes(p, Buffer.from(bytesOf(p).toString("utf8").replace("4242", "4243")), false);
        },
        "MISMATCH:UNSUBSCRIBE_FRAME",
      ],
      [
        COL,
        (c) =>
          ((get(c, "epochReport", "value") as Record<string, unknown>).closeReason =
            "TRANSPORT_CLOSED"),
        "MISMATCH:EPOCH_REPORT",
      ],
      [
        COL,
        (c) => {
          const counters = get(c, "counters", "value") as Record<string, number>;
          counters.bytes = counters.bytes! + 1;
        },
        "MISMATCH:COUNTERS",
      ],
      [
        COL,
        (c) => ((get(c, "frameRecords", "value") as Record<string, unknown>[])[0]!.code = "OTHER"),
        "MISMATCH:FRAME_RECORDS",
      ],
      [
        COL,
        (c) => ((get(c, "frameRecords", "value") as Record<string, unknown>[])[2]!.sequence = 9),
        "MISMATCH:FRAME_ORDER",
      ],
      [
        CPMM_EVIDENCE_FILES.ownerReport,
        (o) =>
          ((get(o, "report", "value", "incoming") as Record<string, number>).messagesBeforeStart =
            1),
        "MISMATCH:BEFORE_START_COUNT",
      ],
      [
        CPMM_EVIDENCE_FILES.ownerReport,
        (o) =>
          ((get(o, "report", "value", "incoming") as Record<string, number>).passedToCollector = 3),
        "MISMATCH:HANDED_OVER_COUNT",
      ],
      [
        CPMM_EVIDENCE_FILES.ownerReport,
        (o) =>
          ((get(o, "report", "value", "intake") as Record<string, number>).framesAfterIntake = 1),
        "MISMATCH:AFTER_INTAKE_COUNT",
      ],
    ];
    for (const [file, mutate, finding] of cases) {
      const d = copyOf(dir);
      reseal(d, file, mutate);
      const { collector } = components(d);
      expect(collector.findings, finding).toContain(finding);
      expect(collector.status, finding).toBe("MISMATCH");
    }
  });

  it("G4: before-start and after-intake messages are excluded by the owner's own split, and the rest reproduces", async () => {
    // A message delivered after the owner registered its listeners but before start().
    const early = Buffer.from('{"jsonrpc":"2.0","method":"early"}');
    const beforeStart = (inner: CpmmOwnerTransport): CpmmOwnerTransport => {
      const listeners: ((d: unknown) => void)[] = [];
      let fired = false;
      const on = (event: string, l: (...a: unknown[]) => void) => {
        const d = (
          inner as unknown as { on: (e: string, l: (...a: unknown[]) => void) => () => void }
        ).on(event, l);
        if (event === "message") listeners.push(l);
        if (event === "open" && listeners.length === 2 && !fired) {
          fired = true;
          for (const m of [...listeners]) m(early);
        }
        return d;
      };
      return {
        get readyState() {
          return inner.readyState;
        },
        start: () => inner.start(),
        send: (d, done) => inner.send(d, done),
        ping: (p, done) => inner.ping(p, done),
        pong: (p, done) => inner.pong(p, done),
        close: (c) => inner.close(c),
        terminate: () => inner.terminate(),
        dispose: () => inner.dispose(),
        on: on as CpmmOwnerTransport["on"],
      };
    };
    // The accepted owner ends such a run (EVENT_BEFORE_START) without starting the transport.
    const ea = env({}, {}, { wrapTransport: beforeStart });
    const pa = ea.owner.run();
    await ea.to(OBS_START + 10);
    const ra = await pa;
    expect(ra.terminal).toMatchObject({ cause: "TRANSPORT_ERROR", code: "EVENT_BEFORE_START" });
    expect(ra.incoming.messagesBeforeStart).toBe(1);
    const sa = sealCpmmObservationEvidence(sealInput(ea.finish(ra), ea.recorder));
    expect(sa.ok).toBe(true);
    if (!sa.ok) return;
    const { collector: ca, v: va } = components(sa.outDir);
    expect(ca).toEqual({
      status: "REPRODUCED",
      findings: [],
      handedOverMessages: 0,
      replayedFrames: 0,
      structurallyCheckedFrames: 0,
      epochReportCompared: true,
      countersCompared: true,
    });
    expect(va.sealedClaims).toMatchObject({
      runOutcome: { terminal: { code: "EVENT_BEFORE_START" } },
    });
    // Claimed as handed over instead, the same message contradicts the owner's own split.
    const da = copyOf(sa.outDir);
    reseal(da, CPMM_EVIDENCE_FILES.ownerReport, (o) => {
      (get(o, "report", "value", "incoming") as Record<string, number>).messagesBeforeStart = 0;
    });
    expect(components(da).collector.findings).toContain("MISMATCH:BEFORE_START_COUNT");
    // A message after the unsubscribe acknowledgement, while the socket is still open: the owner
    // had already disposed its message listener, so it is wrapper-only and never counted.
    const b = await genuineRun({ closeMode: "none", afterIntake: Buffer.from('{"late":true}') });
    expect(b.report.intake.framesAfterIntake).toBe(0);
    const late = b.snapshot.incoming.filter((r) => r.kind === "EVENT" && r.event === "message");
    expect(late.at(-1)).toMatchObject({
      ownerDeliveries: 0,
      delivery: "WRAPPER_ONLY_AFTER_OWNER_DISPOSAL",
    });
    const dirB = sealRun(b);
    expect(components(dirB).collector).toMatchObject({
      status: "REPRODUCED",
      handedOverMessages: 4,
      replayedFrames: 4,
    });
    // The owner-received after-intake split (a message the owner counted but did not hand over),
    // constructed consistently from that run: accepted with the owner's counts, refused without.
    const relabel = (dir: string, withCounts: boolean) => {
      reseal(dir, TR, (t) => {
        const last = messages(t).at(-1)!;
        last.ownerDeliveries = 1;
        last.ownerRegistrationsAtDispatch = 1;
        last.delivery = "OWNER_LISTENERS_REGISTERED";
      });
      if (withCounts) {
        reseal(dir, CPMM_EVIDENCE_FILES.ownerReport, (o) => {
          (get(o, "report", "value", "intake") as Record<string, number>).framesAfterIntake = 1;
          const incoming = get(o, "report", "value", "incoming") as Record<string, number>;
          incoming.messageEvents = incoming.messageEvents! + 1;
        });
      }
    };
    const ok = copyOf(dirB);
    relabel(ok, true);
    expect(components(ok).collector).toMatchObject({ status: "REPRODUCED", handedOverMessages: 4 });
    const bad = copyOf(dirB);
    relabel(bad, false);
    expect(components(bad).collector.findings).toEqual(
      expect.arrayContaining(["MISMATCH:AFTER_INTAKE_COUNT", "MISMATCH:OWNER_MESSAGE_COUNT"]),
    );
  });

  it("G5: an unhashed terminal refusal is checked structurally, never replayed or given a time", async () => {
    const run = await genuineRun({ collectorLimits: { maxEpochFrames: 2 } });
    expect(run.report.terminal).toMatchObject({ cause: "ACQUISITION_LIMIT" });
    const dir = sealRun(run);
    const { collector, poolContext, v } = components(dir);
    expect(poolContext.status).toBe("REPRODUCED");
    expect(collector).toEqual({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:UNHASHED_TERMINAL_REFUSAL_NOT_REPLAYED"],
      handedOverMessages: 3,
      replayedFrames: 2,
      structurallyCheckedFrames: 1,
      epochReportCompared: false,
      countersCompared: false,
    });
    expect(v.rederivation.implementedComponents).toBe("MISSING_EVIDENCE");
    // The abnormal outcome stays as recorded.
    expect(v.sealedClaims).toMatchObject({
      runOutcome: { terminal: { cause: "ACQUISITION_LIMIT" } },
    });
    const COL = CPMM_EVIDENCE_FILES.collector;
    const tampered: [(c: Record<string, unknown>) => void, string][] = [
      [
        (c) =>
          ((get(c, "frameRecords", "value") as Record<string, unknown>[])[2]!.disposition =
            "NOT_JSON"),
        "MISMATCH:UNHASHED_REFUSAL_SHAPE",
      ],
      [
        // An earlier accepted frame stripped of its receipt and digest: not the last one handed over.
        (c) =>
          Object.assign((get(c, "frameRecords", "value") as Record<string, unknown>[])[1]!, {
            receivedAtMs: null,
            sha256: null,
          }),
        "MISMATCH:UNHASHED_REFUSAL_NOT_TERMINAL",
      ],
      [
        // The notification replayed before the refusal is compared with the recorded one.
        (c) => {
          const n = (get(c, "notifications", "value") as Record<string, number>[])[0]!;
          n.slot = n.slot! + 1;
        },
        "MISMATCH:NOTIFICATIONS",
      ],
      [
        (c) => {
          const fr = (get(c, "frameRecords", "value") as Record<string, number>[])[2]!;
          fr.byteLength = fr.byteLength! + 1;
        },
        "MISMATCH:FRAME_ASSOCIATION",
      ],
    ];
    for (const [mutate, finding] of tampered) {
      const d = copyOf(dir);
      reseal(d, COL, mutate);
      const c = components(d).collector;
      expect(c.findings, finding).toContain(finding);
      expect(c.status, finding).toBe("MISMATCH");
    }
  });

  it("G6: missing or redacted frame material stops replay explicitly; an unrelated redaction neither limits nor hides", async () => {
    // A credential in both notifications: the second frame cannot be replayed exactly.
    const red = await genuineRun({ logs: [`Program log: ${SECRET}`] });
    const redDir = sealRun(red);
    const rc = components(redDir).collector;
    expect(rc).toEqual({
      status: "LIMITED_BY_REDACTION",
      findings: ["LIMITED_BY_REDACTION:FRAME_PAYLOAD_REDACTED"],
      handedOverMessages: 4,
      replayedFrames: 1,
      structurallyCheckedFrames: 3,
      epochReportCompared: false,
      countersCompared: false,
    });
    // A contradiction beyond the redacted frame is still a mismatch.
    const d = copyOf(redDir);
    reseal(d, CPMM_EVIDENCE_FILES.collector, (c) => {
      (get(c, "frameRecords", "value") as Record<string, unknown>[])[3]!.sha256 = "0".repeat(64);
    });
    const dc = components(d).collector;
    expect(dc.status).toBe("MISMATCH");
    expect(dc.findings).toEqual(
      expect.arrayContaining([
        "MISMATCH:FRAME_ASSOCIATION",
        "LIMITED_BY_REDACTION:FRAME_PAYLOAD_REDACTED",
      ]),
    );
    // What was replayed before the stop is still compared.
    const prefix = copyOf(redDir);
    reseal(prefix, CPMM_EVIDENCE_FILES.collector, (c) => {
      (get(c, "frameRecords", "value") as Record<string, unknown>[])[0]!.code = "OTHER";
    });
    expect(components(prefix).collector.findings).toContain("MISMATCH:FRAME_RECORDS");
    // A credential in a control payload is redacted but irrelevant to the collector.
    const ping = await genuineRun({ pingPayload: Buffer.from(`p:${SECRET}`) });
    const pingDir = sealRun(ping);
    const pc = components(pingDir).collector;
    expect(pc).toMatchObject({ status: "REPRODUCED", findings: [], replayedFrames: 4 });
    // An omitted payload, dropped frame records and dropped recorder records are missing evidence.
    const missing: [Parameters<typeof genuineRun>[0], string[], number][] = [
      [
        { limits: { maxIncomingPayloadBytes: 8 } },
        ["MISSING_EVIDENCE:FRAME_PAYLOAD_UNAVAILABLE"],
        0,
      ],
      [
        { collectorLimits: { maxRetainedFrameRecords: 1 } },
        // The retained notifications validly reference frames whose records were not retained.
        [
          "MISSING_EVIDENCE:FRAME_RECORDS_DROPPED",
          "MISSING_EVIDENCE:NOTIFICATION_FRAME_NOT_RETAINED",
        ],
        1,
      ],
      [
        { limits: { maxIncomingRecords: 2 } },
        ["MISSING_EVIDENCE:TRANSPORT_RECORDS_DROPPED:incoming"],
        0,
      ],
    ];
    for (const [o, findings, replayed] of missing) {
      const finding = findings[0]!;
      const run = await genuineRun(o);
      const c = components(sealRun(run)).collector;
      expect(c.findings, finding).toEqual(findings);
      expect(c.status, finding).toBe("MISSING_EVIDENCE");
      expect(c.replayedFrames, finding).toBe(replayed);
      expect(c.epochReportCompared, finding).toBe(false);
    }
  });

  it("G7: missing components are missing evidence, never a reproduction", async () => {
    // The recorder over the wrapper alone: no collector, owner or session reads at all.
    const m = wrapperOnly();
    m.c.message(Buffer.from('{"x":1}'));
    const r = sealCpmmObservationEvidence(
      sealInput(m.r.finish(NO_COMPONENTS), m.r, {}, m.recorderLimits),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { collector, poolContext } = components(r.outDir);
    expect(collector).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:COLLECTOR_COMPONENT_UNAVAILABLE"],
      replayedFrames: 0,
    });
    // The accounts re-adapt, but no component binding was read to confirm them against.
    expect(poolContext).toEqual({
      status: "MISSING_EVIDENCE",
      findings: [
        "MISSING_EVIDENCE:COLLECTOR_BINDING_UNAVAILABLE",
        "MISSING_EVIDENCE:OWNER_BINDING_UNAVAILABLE",
      ],
    });
    // Without the owner's counts, replay still runs but cannot be called a reproduction.
    const { dir } = await shared;
    const d = copyOf(dir);
    reseal(
      d,
      CPMM_EVIDENCE_FILES.ownerReport,
      (o) => (o.lateEvents = { status: "READ_FAILED", code: "THREW" }),
    );
    const c = components(d).collector;
    expect(c).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:OWNER_COUNTS_UNAVAILABLE"],
      replayedFrames: 4,
      epochReportCompared: true,
    });
    const e = copyOf(dir);
    reseal(e, CPMM_EVIDENCE_FILES.collector, (o) => (o.counters = { status: "NOT_SUPPLIED" }));
    expect(components(e).collector.findings).toEqual([
      "MISSING_EVIDENCE:COLLECTOR_COMPONENT_UNAVAILABLE",
    ]);
  });

  it("G8: faithful incomplete runs reproduce what they recorded, without upgrading their outcome", async () => {
    // The unsubscribe is built and sent, but no acknowledgement arrives: built after the last frame.
    const unacked = await genuineRun({ noUnsubscribeAck: true });
    expect(unacked.report.intake.trigger).toBe("INTAKE_DEADLINE");
    const ud = sealRun(unacked);
    const uc = components(ud);
    expect(uc.collector).toMatchObject({
      status: "REPRODUCED",
      replayedFrames: 3,
      epochReportCompared: true,
    });
    expect(
      get(readJson(ud, CPMM_EVIDENCE_FILES.collector), "epochReport", "value", "unsubscribe"),
    ).toMatchObject({
      status: "BUILT_UNOBSERVED",
    });
    for (const [responder, notAnalysed] of [
      [async () => new Response("x".repeat(200_001), { status: 200 }), "BODY_PARTIAL_OVERFLOW"],
      [
        async () => {
          throw new Error("transport failure");
        },
        "BODY_NOT_READ",
      ],
    ] as [Responder, string][]) {
      const dir = sealRun(await genuineRun({ responder }));
      const { v, poolContext, collector, transactionAnalysis } = components(dir, ANALYSIS);
      expect(v.retention.status).toBe("INCOMPLETE");
      expect(poolContext.status).toBe("REPRODUCED");
      expect(collector.status).toBe("REPRODUCED");
      // A runtime-only fact over an incomplete body: bound, listed, never compared or upgraded,
      // and the missing response material reported as such (review of 0375e1a).
      expect(transactionAnalysis).toMatchObject({
        status: "MISSING_EVIDENCE",
        findings: [`MISSING_EVIDENCE:RESPONSE_${notAnalysed}`],
        analysis: "AVAILABLE",
        comparedExchanges: 0,
        runtimeOutcomesNotCompared: 1,
        exchanges: [
          {
            decoded: null,
            notAnalysed,
            recorded: { factKind: "TRANSPORT_FAILED" },
            comparison: "RUNTIME_OUTCOME_NOT_COMPARED",
          },
        ],
      });
      expect(v.rederivation.components!.runtimeAccounting).toEqual({
        status: "RUNTIME_ACCOUNTING_NOT_REPRODUCED",
      });
    }
  });
});

describe("Re-derivation corrections (review of b5308e4)", () => {
  const COL = CPMM_EVIDENCE_FILES.collector;
  const integrityFailsWith = (dir: string, problem: string) => {
    let v: ReturnType<typeof verifyCpmmObservationEvidence> | null = null;
    expect(() => (v = verifyCpmmObservationEvidence(dir)), problem).not.toThrow();
    const r = v as unknown as ReturnType<typeof verifyCpmmObservationEvidence>;
    expect(r.integrity.ok, problem).toBe(false);
    expect(r.integrity.problems, problem).toContain(problem);
    expect(r.rederivation, problem).toEqual(NOT_ATTEMPTED);
    expect(r.sealedClaims, problem).toBeNull();
    expect(r.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
  };
  /** Replaces one file's text directly and re-digests the manifest (the report is not touched). */
  const rewriteText = (dir: string, rel: string, text: string) => {
    writeFileSync(path.join(dir, ...rel.split("/")), text);
    reseal(dir, CPMM_EVIDENCE_FILES.manifest, (m) => {
      m.files = (m.files as { path: string }[]).map((f) =>
        f.path === rel ? { path: rel, bytes: Buffer.byteLength(text), sha256: sha(text) } : f,
      );
    });
  };
  const frameRecords = (c: Record<string, unknown>) =>
    get(c, "frameRecords", "value") as Record<string, unknown>[];
  const collectorOf = (dir: string) => {
    const v = verifyCpmmObservationEvidence(dir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    return v.rederivation.components!.collector;
  };

  it("O1: deep or malformed sealed claims are a fixed integrity failure; nothing escapes as an exception", async () => {
    const { dir } = await shared;
    // The review's reproduction: 10,000 nested arrays as report.json's run outcome, as JSON text.
    const deep = copyOf(dir);
    const reportPath = path.join(deep, CPMM_EVIDENCE_FILES.report);
    const original = readFileSync(reportPath, "utf8");
    const nested = "[".repeat(10_000) + "]".repeat(10_000);
    const text = original.replace(
      /"runOutcome": \{[\s\S]*?\n {2}\},\n/,
      `"runOutcome": ${nested},\n`,
    );
    expect(text).not.toBe(original);
    expect(Buffer.byteLength(text)).toBeGreaterThan(20_000);
    rewriteText(deep, CPMM_EVIDENCE_FILES.report, text);
    integrityFailsWith(deep, "FILE_TOO_DEEP:report.json");
    // Depth is bounded for every document, not only the report.
    const deepCollector = copyOf(dir);
    const collectorText = readFileSync(path.join(deepCollector, COL), "utf8").replace(
      '"code": null',
      `"code": ${"[".repeat(200)}${"]".repeat(200)}`,
    );
    rewriteText(deepCollector, COL, collectorText);
    reseal(deepCollector, CPMM_EVIDENCE_FILES.report, (r) => {
      r.files = (r.files as { path: string }[]).map((f) =>
        f.path === COL
          ? { path: COL, bytes: Buffer.byteLength(collectorText), sha256: sha(collectorText) }
          : f,
      );
    });
    integrityFailsWith(deepCollector, "FILE_TOO_DEEP:collector.json");
    // Shallow but malformed claims.
    const claims: [(r: Record<string, unknown>) => void, string][] = [
      [(r) => (r.runOutcome = [[["x"]]]), "REPORT_RUN_OUTCOME_MALFORMED"],
      [
        (r) => ((r.runOutcome as Record<string, unknown>).terminal = { cause: { nested: true } }),
        "REPORT_RUN_OUTCOME_MALFORMED",
      ],
      [
        (r) => ((r.runOutcome as Record<string, unknown>).extra = 1),
        "REPORT_RUN_OUTCOME_MALFORMED",
      ],
      [
        (r) =>
          ((r.runOutcome as Record<string, unknown>).terminal = Object.fromEntries(
            Array.from({ length: 20 }, (_, i) => [`k${i}`, i]),
          )),
        "REPORT_RUN_OUTCOME_MALFORMED",
      ],
      [
        (r) => (r.rederivation = { status: "NOT_IMPLEMENTED", detail: [[1]] }),
        "REPORT_REDERIVATION_CLAIM_INVALID",
      ],
      [(r) => (r.acquisitionProvenance = "ACQUIRED"), "REPORT_ACQUISITION_PROVENANCE_INVALID"],
    ];
    for (const [mutate, problem] of claims) {
      const d = copyOf(dir);
      reseal(d, CPMM_EVIDENCE_FILES.report, mutate);
      integrityFailsWith(d, problem);
    }
    // Control: valid claims are copied, kept separate and immutable.
    const v = verifyCpmmObservationEvidence(dir);
    expect(v.sealedClaims).toMatchObject({ runOutcome: { cleanupStatus: "SETTLED" } });
    expect(Object.isFrozen(v.sealedClaims!.runOutcome)).toBe(true);
    expect(Object.isFrozen(v.rederivation.components!.collector.findings)).toBe(true);
  });

  it("O2: after replay stops, the collector's receipt and refusal rules are still checked on every frame", async () => {
    const red = await genuineRun({ logs: [`Program log: ${SECRET}`] });
    const r = sealCpmmObservationEvidence(sealInput(red.snapshot, red.recorder));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Control: untouched, the redaction is the only limitation.
    expect(collectorOf(r.outDir)).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      findings: ["LIMITED_BY_REDACTION:FRAME_PAYLOAD_REDACTED"],
    });
    const cases: [(frames: Record<string, unknown>[]) => void, string][] = [
      // The review's three reproductions, on frame 3 (beyond the stop at frame 2).
      [(f) => (f[2]!.receivedAtMs = null), "FRAME_RECEIPT_DIGEST_INCONSISTENT"],
      [
        (f) =>
          Object.assign(f[2]!, { receivedAtMs: null, sha256: null, disposition: "OVERSIZE_FRAME" }),
        "UNHASHED_REFUSAL_NOT_TERMINAL",
      ],
      [(f) => (f[2]!.receivedAtMs = -5), "FRAME_RECEIPT_INVALID"],
      // The rest of the accepted collector's rules.
      [
        (f) =>
          Object.assign(f[2]!, { receivedAtMs: null, sha256: null, disposition: "OVERSIZE_FRAME" }),
        "FRAME_LENGTH_INCONSISTENT",
      ],
      [(f) => (f[2]!.receivedAtMs = (f[1]!.receivedAtMs as number) - 1), "FRAME_RECEIPT_INVALID"],
      // Before the epoch's start, on the first frame (no earlier receipt to compare with).
      [(f) => (f[0]!.receivedAtMs = OBS_START - 1), "FRAME_RECEIPT_INVALID"],
      [(f) => (f[2]!.sha256 = "0".repeat(64)), "NOTIFICATION_FRAME_INCONSISTENT"],
      [(f) => (f[2]!.sha256 = null), "FRAME_RECEIPT_DIGEST_INCONSISTENT"],
      [(f) => (f[2]!.disposition = "EPOCH_LIMIT_EXCEEDED"), "FRAME_DISPOSITION_INCONSISTENT"],
      [(f) => (f[2]!.disposition = "INVENTED"), "FRAME_DISPOSITION_UNKNOWN"],
      [(f) => (f[2]!.byteLength = FRAME_BYTES + 1), "FRAME_LENGTH_INCONSISTENT"],
      [(f) => (f[2]!.disposition = "UNEXPECTED_METHOD"), "NOTIFICATION_FRAME_INCONSISTENT"],
      [
        (f) => (f[2]!.receivedAtMs = (f[2]!.receivedAtMs as number) + 1),
        "NOTIFICATION_FRAME_INCONSISTENT",
      ],
    ];
    for (const [mutate, code] of cases) {
      const d = copyOf(r.outDir);
      reseal(d, COL, (c) => mutate(frameRecords(c)));
      const c = collectorOf(d);
      expect(c.status, code).toBe("MISMATCH");
      expect(c.findings, code).toEqual(
        expect.arrayContaining([`MISMATCH:${code}`, "LIMITED_BY_REDACTION:FRAME_PAYLOAD_REDACTED"]),
      );
      // Structural checking never resumes replay through the unavailable bytes.
      expect(c, code).toMatchObject({
        replayedFrames: 1,
        structurallyCheckedFrames: 3,
        epochReportCompared: false,
      });
    }
    // Control: a legitimate unhashed terminal refusal is still only missing evidence.
    const run = await genuineRun({ collectorLimits: { maxEpochFrames: 2 } });
    const t = sealCpmmObservationEvidence(
      sealInput(run.snapshot, run.recorder, {}, run.recorderLimits, run.collectorLimits),
    );
    expect(t.ok).toBe(true);
    if (!t.ok) return;
    expect(collectorOf(t.outDir)).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:UNHASHED_TERMINAL_REFUSAL_NOT_REPLAYED"],
    });
  });

  it("O3: the owner's recorded binding is compared; unavailable binding evidence is reported, never assumed", async () => {
    const { dir } = await shared;
    const OWN = CPMM_EVIDENCE_FILES.ownerReport;
    const cases: [string, (d: Record<string, unknown>) => void, string][] = [
      // The review's reproduction: only the owner's binding changes.
      [
        OWN,
        (o) =>
          ((get(o, "report", "value", "binding") as Record<string, unknown>).candidateMint =
            WSOL_MINT),
        "MISMATCH:OWNER_BINDING",
      ],
      [
        OWN,
        (o) =>
          ((get(o, "report", "value", "binding") as Record<string, unknown>).poolAddress =
            CANDIDATE),
        "MISMATCH:OWNER_BINDING",
      ],
      [
        OWN,
        (o) => delete (get(o, "report", "value") as Record<string, unknown>).binding,
        "MISSING_EVIDENCE:OWNER_BINDING_UNAVAILABLE",
      ],
      [
        OWN,
        (o) => (o.report = { status: "READ_FAILED", code: "THREW" }),
        "MISSING_EVIDENCE:OWNER_BINDING_UNAVAILABLE",
      ],
      [
        COL,
        (c) => ((c.epochReport as Record<string, unknown>).value = null),
        "MISSING_EVIDENCE:COLLECTOR_BINDING_UNAVAILABLE",
      ],
    ];
    for (const [file, mutate, finding] of cases) {
      const d = copyOf(dir);
      reseal(d, file, mutate);
      const v = verifyCpmmObservationEvidence(d);
      expect(v.integrity, finding).toEqual({ ok: true, problems: [] });
      const pc = v.rederivation.components!.poolContext;
      expect(pc.findings, finding).toContain(finding);
      expect(pc.status, finding).toBe(finding.split(":")[0]);
      expect(v.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
    }
    // The owner's binding is pool context: the collection itself still reproduces.
    const d = copyOf(dir);
    reseal(d, OWN, (o) => {
      (get(o, "report", "value", "binding") as Record<string, unknown>).candidateMint = WSOL_MINT;
    });
    const v = verifyCpmmObservationEvidence(d);
    expect(v.rederivation.components!.collector.status).toBe("REPRODUCED");
    expect(v.rederivation.implementedComponents).toBe("MISMATCH");
  });
});

describe("Notification structure (review of 84a5ff9)", () => {
  const COL = CPMM_EVIDENCE_FILES.collector;
  type Run = Awaited<ReturnType<typeof genuineRun>>;
  const sealRun = (run: Run) => {
    const r = sealCpmmObservationEvidence(
      sealInput(run.snapshot, run.recorder, {}, run.recorderLimits, run.collectorLimits),
    );
    if (!r.ok) throw new Error(`seal failed: ${r.code}`);
    return r.outDir;
  };
  const collectorOf = (dir: string) => {
    const v = verifyCpmmObservationEvidence(dir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    expect(v.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
    return v.rederivation.components!.collector;
  };
  const notifications = (c: Record<string, unknown>) =>
    get(c, "notifications", "value") as Record<string, unknown>[];

  it("O4: after replay stops, every retained notification's identity and frame reference is still checked", async () => {
    const red = await genuineRun({ logs: [`Program log: ${SECRET}`] });
    const dir = sealRun(red);
    // Control: honest redaction is the only limitation of the untouched capture.
    expect(collectorOf(dir)).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      findings: ["LIMITED_BY_REDACTION:FRAME_PAYLOAD_REDACTED"],
      replayedFrames: 1,
    });
    const cases: [(c: Record<string, unknown>) => void, string][] = [
      // The review's reproductions, on the second notification (frame 3, beyond the stop).
      [(c) => (notifications(c)[1]!.frameSequence = 0), "NOTIFICATION_FRAME_REFERENCE_INVALID"],
      [(c) => (notifications(c)[1]!.frameSequence = 999), "NOTIFICATION_FRAME_REFERENCE_INVALID"],
      [(c) => (notifications(c)[1]!.frameSequence = 2.5), "NOTIFICATION_FRAME_REFERENCE_INVALID"],
      [(c) => (notifications(c)[1]!.epoch = 2), "NOTIFICATION_EPOCH_INCONSISTENT"],
      [(c) => (notifications(c)[1]!.sequence = 999), "NOTIFICATION_SEQUENCE_INCONSISTENT"],
      [
        (c) => (notifications(c)[1]!.subscriptionId = 999),
        "NOTIFICATION_SUBSCRIPTION_INCONSISTENT",
      ],
      // References must increase: two notifications cannot come from one frame.
      [(c) => (notifications(c)[1]!.frameSequence = 2), "NOTIFICATION_FRAME_REFERENCE_INVALID"],
      // Sequences follow acceptance order, and the k-th accepted frame is the k-th notification.
      [
        (c) => {
          const [a, b] = notifications(c);
          [a!.sequence, b!.sequence] = [b!.sequence, a!.sequence];
        },
        "NOTIFICATION_SEQUENCE_INCONSISTENT",
      ],
      // The referenced frame's epoch.
      [
        (c) => ((get(c, "frameRecords", "value") as Record<string, unknown>[])[2]!.epoch = 2),
        "NOTIFICATION_EPOCH_INCONSISTENT",
      ],
      // The schema and numeric domains of the accepted collector's record.
      [(c) => (notifications(c)[1]!.extra = 1), "NOTIFICATION_MALFORMED"],
      [(c) => delete notifications(c)[1]!.slot, "NOTIFICATION_MALFORMED"],
      [(c) => (notifications(c)[1]!.slot = -1), "NOTIFICATION_MALFORMED"],
      [(c) => (notifications(c)[1]!.signature = "not-a-signature"), "NOTIFICATION_MALFORMED"],
      [(c) => (notifications(c)[1]!.notifiedTransactionError = "MAYBE"), "NOTIFICATION_MALFORMED"],
      [(c) => (notifications(c)[1]!.frameSha256 = "ABC"), "NOTIFICATION_MALFORMED"],
      // More frames accepted as notifications than the collector accepted (the unsubscribe
      // acknowledgement relabelled, beyond the stop and referenced by no notification).
      [
        (c) =>
          ((get(c, "frameRecords", "value") as Record<string, unknown>[])[3]!.disposition =
            "NOTIFICATION_ACCEPTED"),
        "NOTIFICATION_COUNT_INCONSISTENT",
      ],
      // Fewer accepted notifications in the epoch than are retained.
      [
        (c) =>
          ((get(c, "epochReport", "value") as Record<string, unknown>).notificationsAccepted = 1),
        "NOTIFICATION_COUNT_INCONSISTENT",
      ],
    ];
    for (const [mutate, code] of cases) {
      const d = copyOf(dir);
      reseal(d, COL, mutate);
      const c = collectorOf(d);
      expect(c.status, code).toBe("MISMATCH");
      expect(c.findings, code).toEqual(
        expect.arrayContaining([`MISMATCH:${code}`, "LIMITED_BY_REDACTION:FRAME_PAYLOAD_REDACTED"]),
      );
      // Checked structurally only: replay is not resumed and nothing is invented.
      expect(c, code).toMatchObject({
        replayedFrames: 1,
        structurallyCheckedFrames: 3,
        epochReportCompared: false,
        countersCompared: false,
      });
    }
  });

  it("O5: controls: clean and duplicate notifications, dropped notification records, and genuinely unretained frame records", async () => {
    // A clean collection with two notifications of the same signature reproduces (G1's capture).
    const { dir } = await shared;
    const notes = notifications(readJson(dir, COL));
    expect(notes.map((n) => n.signature)).toEqual([signatureOf(1), signatureOf(1)]);
    expect(notes.map((n) => [n.sequence, n.frameSequence])).toEqual([
      [1, 2],
      [2, 3],
    ]);
    expect(collectorOf(dir)).toMatchObject({ status: "REPRODUCED", findings: [] });
    // Notification records dropped by the collector: the retained one still links exactly.
    const fewer = await genuineRun({ collectorLimits: { maxRetainedNotifications: 1 } });
    expect(collectorOf(sealRun(fewer))).toMatchObject({ status: "REPRODUCED", findings: [] });
    // Frame records dropped: valid references to unretained frames are missing, not contradicted.
    const dropped = await genuineRun({ collectorLimits: { maxRetainedFrameRecords: 1 } });
    const dd = sealRun(dropped);
    const c = collectorOf(dd);
    expect(c.status).toBe("MISSING_EVIDENCE");
    expect(c.findings).toEqual([
      "MISSING_EVIDENCE:FRAME_RECORDS_DROPPED",
      "MISSING_EVIDENCE:NOTIFICATION_FRAME_NOT_RETAINED",
    ]);
    // ...while an invalid reference or identity in the same capture is still a contradiction,
    // checked without the frame record.
    const unretained: [(c: Record<string, unknown>) => void, string][] = [
      [(o) => (notifications(o)[1]!.frameSequence = 999), "NOTIFICATION_FRAME_REFERENCE_INVALID"],
      [(o) => (notifications(o)[0]!.sequence = 999), "NOTIFICATION_SEQUENCE_INCONSISTENT"],
      [(o) => (notifications(o)[0]!.epoch = 2), "NOTIFICATION_EPOCH_INCONSISTENT"],
    ];
    for (const [mutate, code] of unretained) {
      const bad = copyOf(dd);
      reseal(bad, COL, mutate);
      const cb = collectorOf(bad);
      expect(cb.status, code).toBe("MISMATCH");
      expect(cb.findings, code).toContain(`MISMATCH:${code}`);
    }
    // One retained notification claiming the second accepted frame (its time and digest copied):
    // its position says sequence 1, but the second accepted frame is the second notification.
    const fewerDir = sealRun(fewer);
    const shifted = copyOf(fewerDir);
    reseal(shifted, COL, (o) => {
      const third = (get(o, "frameRecords", "value") as Record<string, unknown>[])[2]!;
      Object.assign(notifications(o)[0]!, {
        frameSequence: 3,
        receivedAtMs: third.receivedAtMs,
        frameSha256: third.sha256,
      });
    });
    expect(collectorOf(shifted).findings).toContain("MISMATCH:NOTIFICATION_SEQUENCE_INCONSISTENT");
  });
});

describe("Transaction analysis and binding (items C and G, partial)", () => {
  type Run = Awaited<ReturnType<typeof genuineRun>>;
  type Options = Parameters<typeof verifyCpmmObservationEvidence>[1];
  const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
  const LEDGER = CPMM_EVIDENCE_FILES.ledger;
  const SESSION = CPMM_EVIDENCE_FILES.sessionLedger;
  const COL = CPMM_EVIDENCE_FILES.collector;
  const sealRun = (run: Run) => {
    const r = sealCpmmObservationEvidence(
      sealInput(run.snapshot, run.recorder, {}, run.recorderLimits, run.collectorLimits),
    );
    if (!r.ok) throw new Error(`seal failed: ${r.code}`);
    return r.outDir;
  };
  /** Integrity holds; returns the transaction component (and the whole verification). */
  /** Verifies with the run's analysis credentials unless options (even `undefined`) are given. */
  const txOf = (dir: string, ...options: [] | [Options]) => {
    const v = verifyCpmmObservationEvidence(dir, ...(options.length === 0 ? [ANALYSIS] : options));
    expect(v.integrity, "integrity").toEqual({ ok: true, problems: [] });
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    expect(v.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
    expect(v.rederivation.components!.runtimeAccounting).toEqual({
      status: "RUNTIME_ACCOUNTING_NOT_REPRODUCED",
    });
    const ledger = v.rederivation.components!.ledger;
    expectLedgerScope(ledger);
    expectOwnerWrapperScope(v.rederivation.components!.ownerWrapperCrossChecks);
    // Credentials are used, never kept: nothing in the result carries one.
    expect(JSON.stringify(v).includes(SECRET)).toBe(false);
    return { v, tx: v.rederivation.components!.transactionAnalysis, ledger };
  };
  const exchangeFile = (dir: string, i = 0) =>
    (readJson(dir, CPMM_EVIDENCE_FILES.exchangeIndex).exchanges as { path: string }[])[i]!.path;
  const ledgerRecords = (d: Record<string, unknown>) =>
    get(d, "records", "value") as Record<string, unknown>[];
  const ledgerCalls = (d: Record<string, unknown>) => d.calls as Record<string, unknown>[];
  const windowOf = (d: Record<string, unknown>) =>
    get(d, "window", "value") as Record<string, unknown>[];
  /** A consistent text-payload rewrite (digests and sizes true, as a careful forger would). */
  const setText = (p: Record<string, unknown>, text: string) => {
    const b = Buffer.from(text, "utf8");
    Object.assign(p, {
      storedEncoding: "utf8",
      stored: text,
      storedBytes: b.length,
      storedSha256: sha(b),
      originalBytes: b.length,
      originalSha256: sha(b),
    });
  };
  /** Rewrites the recorded fact consistently in the ledger record and its settlement. */
  const setFact = (d: Record<string, unknown>, factKind: string, factCode: string | null) => {
    for (const r of ledgerRecords(d)) Object.assign(r, { factKind, factCode });
    for (const c of ledgerCalls(d)) {
      if (c.kind === "ACCOUNT_SETTLEMENT" && c.status === "RECORDED") {
        Object.assign(c, { factKind, factCode });
      }
    }
  };
  const memoIx = (): Ix => ({ program: MEMO, accounts: [], data: Uint8Array.from([1]) });
  const respond =
    (result: (sig: string) => unknown): Responder =>
    async ({ id }) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id, result: result(signatureOf(1)) }), {
        status: 200,
      });

  it("T1: genuine swap, no-target, failed, not-found and RPC-error outcomes decode and match their recorded facts", async () => {
    const failed = (sig: string) => {
      const t = txResult(sig) as { meta: Record<string, unknown> };
      t.meta.err = { InstructionError: [0, { Custom: 6005 }] };
      return t;
    };
    const cases: [string, Responder, string][] = [
      ["swap", okTx(1), "RESOLVED_SWAPS"],
      ["no target", respond((sig) => txResult(sig, [memoIx()])), "RESOLVED_NO_TARGET_SWAP"],
      ["failed", respond(failed), "RECORDED_FAILED_TRANSACTION"],
      ["not found", respond(() => null), "TRANSACTION_NOT_FOUND"],
      [
        "rpc error",
        async ({ id }) =>
          new Response(
            JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32_004, message: "x" } }),
            { status: 200 },
          ),
        "RPC_ERROR",
      ],
    ];
    for (const [label, responder, kind] of cases) {
      const dir = sealRun(await genuineRun({ responder }));
      const { v, tx } = txOf(dir);
      const record = ledgerRecords(readJson(dir, LEDGER))[0]!;
      expect(record.factKind, label).toBe(kind);
      expect(tx, label).toMatchObject({
        status: "REPRODUCED",
        findings: [],
        analysis: "AVAILABLE",
        comparedExchanges: 1,
        runtimeOutcomesNotCompared: 0,
        exchanges: [
          {
            seq: get(readJson(dir, exchangeFile(dir)), "entry", "seq"),
            signature: signatureOf(1),
            decoded: { kind, code: record.factCode },
            notAnalysed: null,
            recorded: { factKind: kind, factCode: record.factCode },
            comparison: "MATCHED",
          },
        ],
      });
      expect(v.rederivation.implementedComponents, label).toBe("REPRODUCED");
      // The sealed report's claim is unchanged by what verification computed.
      expect(v.sealedClaims).toMatchObject({ rederivation: { status: "NOT_IMPLEMENTED" } });
    }
  });

  it("T2: a changed request configuration, id, signature or slot is a contradiction", async () => {
    const { dir } = await shared;
    const ex = exchangeFile(dir);
    const requestOf = (d: Record<string, unknown>) => d.requestBody as Record<string, unknown>;
    const id = get(readJson(dir, ex), "entry", "jsonRpcId") as number;
    const seq = get(readJson(dir, ex), "entry", "seq");
    const body = (over: Record<string, unknown> = {}, cfg: Record<string, unknown> = {}) =>
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "getTransaction",
        params: [
          signatureOf(1),
          { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0, ...cfg },
        ],
        ...over,
      });
    // The accepted body itself, rewritten byte-identically, still matches (the control).
    const same = copyOf(dir);
    reseal(same, ex, (x) => setText(requestOf(x), body()));
    expect(txOf(same).tx).toMatchObject(MATCHED_SWAP);

    const requestCases: [string, string][] = [
      ["commitment", body({}, { commitment: "finalized" })],
      ["encoding", body({}, { encoding: "jsonParsed" })],
      ["version", body({}, { maxSupportedTransactionVersion: 1 })],
      ["method", body({ method: "getSignatureStatuses" })],
      ["id", body({ id: id + 1 })],
      ["key order", JSON.stringify(JSON.parse(body()), Object.keys(JSON.parse(body())).reverse())],
    ];
    for (const [label, text] of requestCases) {
      const d = copyOf(dir);
      reseal(d, ex, (x) => setText(requestOf(x), text));
      const { tx } = txOf(d);
      expect(tx.status, label).toBe("MISMATCH");
      expect(tx.findings, label).toEqual(["MISMATCH:REQUEST_BODY"]);
      // The intact response still decodes and matches: the contradiction is localized.
      expect(tx.exchanges[0]!.comparison, label).toBe("MATCHED");
    }

    // A GET carries no request body: not the accepted request at all.
    const get_ = copyOf(dir);
    reseal(get_, ex, (x) => Object.assign(x, { method: "GET", requestBody: null }));
    expect(txOf(get_).tx.findings).toEqual(["MISMATCH:REQUEST_METHOD"]);

    // The sealed id, consistently in the exchange and the session ledger: the request no longer
    // matches it, and the response's id contradicts it.
    const idChanged = copyOf(dir);
    reseal(idChanged, ex, (x) => ((x.entry as Record<string, unknown>).jsonRpcId = id + 1));
    reseal(idChanged, SESSION, (s) => {
      windowOf(s).find((w) => w.seq === seq)!.jsonRpcId = id + 1;
    });
    const byId = txOf(idChanged).tx;
    expect(byId.findings).toEqual(
      expect.arrayContaining(["MISMATCH:REQUEST_BODY", "MISMATCH:FACT_MISMATCH"]),
    );
    expect(byId.exchanges[0]).toMatchObject({
      decoded: { kind: "MALFORMED_RESPONSE" },
      recorded: { factKind: "RESOLVED_SWAPS" },
      comparison: "MISMATCH",
    });

    // The signature, consistently in the exchange, its request and the session ledger.
    const sigChanged = copyOf(dir);
    reseal(sigChanged, ex, (x) => {
      (x.entry as Record<string, unknown>).requestedIdentity = signatureOf(2);
      setText(requestOf(x), body({ params: [signatureOf(2), CPMM_GET_TRANSACTION_CONFIG] }));
    });
    reseal(sigChanged, SESSION, (s) => {
      windowOf(s).find((w) => w.seq === seq)!.requestedIdentity = signatureOf(2);
    });
    const bySig = txOf(sigChanged).tx;
    expect(bySig.status).toBe("MISMATCH");
    expect(bySig.findings).toEqual(
      expect.arrayContaining([
        "MISMATCH:REQUEST_MISSING_FOR_FACT",
        "MISMATCH:NOTIFICATION_MISSING",
        "MISMATCH:ACCOUNT_CALL_MISSING",
        "MISMATCH:LEDGER_RECORD_MISSING",
      ]),
    );
    expect(bySig.exchanges[0]).toMatchObject({
      signature: signatureOf(2),
      decoded: null,
      notAnalysed: "BINDING_UNAVAILABLE",
      recorded: null,
      comparison: "NOT_COMPARED_BINDING_CONTRADICTED",
    });

    // Slot metadata: the ledger's notified slot, then the collector's notification slot.
    const ledgerSlot = copyOf(dir);
    reseal(ledgerSlot, LEDGER, (l) => (ledgerRecords(l)[0]!.notifiedSlot = SLOT + 1));
    expect(txOf(ledgerSlot).tx.findings).toEqual(["MISMATCH:LEDGER_RECORD_IDENTITY"]);
    const noteSlot = copyOf(dir);
    reseal(noteSlot, COL, (c) => {
      for (const n of get(c, "notifications", "value") as Record<string, unknown>[]) {
        n.slot = SLOT + 1;
      }
    });
    const bySlot = txOf(noteSlot);
    // The record no longer binds, so its fact is not compared; the analysis still decodes the
    // contradiction between the response's slot and the notification's.
    expect(bySlot.tx.findings).toEqual(["MISMATCH:LEDGER_RECORD_IDENTITY"]);
    expect(bySlot.tx.exchanges[0]).toMatchObject({
      decoded: { kind: "METADATA_CONTRADICTION" },
      comparison: "NOT_COMPARED_BINDING_CONTRADICTED",
    });
    // The collector replay finds its own contradiction independently.
    expect(bySlot.v.rederivation.components!.collector.status).toBe("MISMATCH");
  });

  it("T3: duplicate and missing exchanges, and missing binding records, are reported explicitly", async () => {
    // Two signatures, two exchanges; the second exchange re-labelled with the first signature.
    const two = sealRun(await genuineRun({ secondSignature: 2 }));
    const clean = txOf(two).tx;
    expect(clean).toMatchObject({ status: "REPRODUCED", comparedExchanges: 2 });
    const dup = copyOf(two);
    const second = exchangeFile(dup, 1);
    const seq2 = get(readJson(dup, second), "entry", "seq");
    reseal(
      dup,
      second,
      (x) => ((x.entry as Record<string, unknown>).requestedIdentity = signatureOf(1)),
    );
    reseal(dup, SESSION, (s) => {
      windowOf(s).find((w) => w.seq === seq2)!.requestedIdentity = signatureOf(1);
    });
    const dupTx = txOf(dup).tx;
    expect(dupTx.status).toBe("MISMATCH");
    expect(dupTx.findings).toEqual(
      expect.arrayContaining([
        "MISMATCH:DUPLICATE_EXCHANGE",
        "MISMATCH:REQUEST_MISSING_FOR_FACT",
        "MISMATCH:REQUEST_BODY",
      ]),
    );

    const { dir } = await shared;
    // An exchange the authoritative session ledger shows, missing from the evidence (dropped).
    const dropped = sealRun(await genuineRun({ limits: { maxExchangeRecords: 0 } }));
    const droppedTx = txOf(dropped).tx;
    expect(readJson(dropped, CPMM_EVIDENCE_FILES.exchangeIndex).exchanges).toEqual([]);
    expect(droppedTx).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:EXCHANGE_NOT_SEALED"],
      exchanges: [],
    });

    // A recorded fact that implies a dispatch the session never made.
    const moved = copyOf(dir);
    reseal(moved, LEDGER, (l) => (ledgerRecords(l)[0]!.signature = signatureOf(2)));
    expect(txOf(moved).tx.findings).toEqual(
      expect.arrayContaining([
        "MISMATCH:REQUEST_MISSING_FOR_FACT",
        "MISMATCH:LEDGER_RECORD_MISSING",
      ]),
    );
    // A request whose recorded fact says nothing was dispatched.
    const refused = copyOf(dir);
    reseal(refused, LEDGER, (l) => setFact(l, "REQUEST_REFUSED", "TEST"));
    const refusedTx = txOf(refused).tx;
    expect(refusedTx.findings).toEqual(["MISMATCH:EXCHANGE_WITHOUT_DISPATCH_FACT"]);
    expect(refusedTx.exchanges[0]!.comparison).toBe("RUNTIME_OUTCOME_NOT_COMPARED");

    // Missing binding records: the ledger record, the first account() call, its settlement.
    const noRecord = copyOf(dir);
    reseal(noRecord, LEDGER, (l) => (ledgerRecords(l)[0]!.signature = signatureOf(3)));
    expect(txOf(noRecord).tx.exchanges[0]).toMatchObject({
      recorded: null,
      comparison: "NOT_COMPARED_BINDING_CONTRADICTED",
    });
    const noCall = copyOf(dir);
    reseal(noCall, LEDGER, (l) => {
      for (const c of ledgerCalls(l)) if (c.kind === "ACCOUNT_CALL") c.signature = signatureOf(3);
    });
    expect(txOf(noCall).tx.findings).toEqual([
      "MISMATCH:ACCOUNT_CALL_MISSING",
      "MISSING_EVIDENCE:ACCOUNT_SETTLEMENT_UNAVAILABLE",
    ]);
    const callTime = copyOf(dir);
    reseal(callTime, LEDGER, (l) => {
      ledgerCalls(l).find((c) => c.kind === "ACCOUNT_CALL")!.hostReceivedAtMs = RECEIVED_AT + 1;
    });
    expect(txOf(callTime).tx.findings).toEqual(["MISMATCH:ACCOUNT_CALL_IDENTITY"]);
    const settlement = copyOf(dir);
    reseal(settlement, LEDGER, (l) => {
      ledgerCalls(l).find((c) => c.kind === "ACCOUNT_SETTLEMENT")!.factKind = "RPC_ERROR";
    });
    expect(txOf(settlement).tx.findings).toEqual(["MISMATCH:LEDGER_SETTLEMENT"]);
    // A dispatch recorded before the notification that caused it was received.
    const early = copyOf(dir);
    const ex = exchangeFile(dir);
    const seq = get(readJson(dir, ex), "entry", "seq");
    reseal(
      early,
      ex,
      (x) => ((x.entry as Record<string, unknown>).dispatchedAtMs = RECEIVED_AT - 1),
    );
    reseal(early, SESSION, (s) => {
      windowOf(s).find((w) => w.seq === seq)!.dispatchedAtMs = RECEIVED_AT - 1;
    });
    expect(txOf(early).tx.findings).toEqual(["MISMATCH:DISPATCH_BEFORE_RECEIPT"]);
  });

  it("T4: a genuine LATE_RESPONSE whose stored body decodes stays a runtime outcome, never compared", async () => {
    const late = await genuineRun({
      onExchange: (clock) => (clock.now = OBS_START + 600_000),
    });
    const dir = sealRun(late);
    const record = ledgerRecords(readJson(dir, LEDGER))[0]!;
    expect(record.factKind).toBe("LATE_RESPONSE");
    const { tx, v } = txOf(dir);
    expect(tx).toMatchObject({
      status: "REPRODUCED",
      findings: [],
      analysis: "AVAILABLE",
      comparedExchanges: 0,
      runtimeOutcomesNotCompared: 1,
      exchanges: [
        {
          decoded: { kind: "RESOLVED_SWAPS" },
          recorded: { factKind: "LATE_RESPONSE", factCode: record.factCode },
          comparison: "RUNTIME_OUTCOME_NOT_COMPARED",
        },
      ],
    });
    expect(v.rederivation.implementedComponents).toBe("REPRODUCED");
    // A response-dependent fact that the body contradicts is a mismatch...
    const forged = copyOf(dir);
    reseal(forged, LEDGER, (l) => setFact(l, "TRANSACTION_NOT_FOUND", null));
    expect(txOf(forged).tx).toMatchObject({
      status: "MISMATCH",
      findings: ["MISMATCH:FACT_MISMATCH"],
      exchanges: [{ comparison: "MISMATCH" }],
    });
    // ...and one with a different code too.
    const code = copyOf((await shared).dir);
    reseal(code, LEDGER, (l) => setFact(l, "RESOLVED_SWAPS", "OTHER_CODE"));
    expect(txOf(code).tx.findings).toEqual(["MISMATCH:FACT_MISMATCH"]);
  });

  it("T5: absent or invalid analysis credentials leave analysis unavailable while integrity and the other checks continue", async () => {
    const { dir } = await shared;
    const getter = {
      get analysisSecrets(): string[] {
        throw new Error("getter must not run");
      },
    };
    const proxy = new Proxy({ analysisSecrets: [RPC_URL, SECRET] }, {});
    const cases: [string, unknown, string][] = [
      ["no options", undefined, "ANALYSIS_CREDENTIALS_NOT_SUPPLIED"],
      ["empty options", {}, "ANALYSIS_CREDENTIALS_NOT_SUPPLIED"],
      ["undefined list", { analysisSecrets: undefined }, "ANALYSIS_CREDENTIALS_NOT_SUPPLIED"],
      ["empty list", { analysisSecrets: [] }, "ANALYSIS_CREDENTIALS_INVALID"],
      ["too short", { analysisSecrets: ["abc"] }, "ANALYSIS_CREDENTIALS_INVALID"],
      ["not printable", { analysisSecrets: ["abc def ghi"] }, "ANALYSIS_CREDENTIALS_INVALID"],
      ["not a string", { analysisSecrets: [123_456_789] }, "ANALYSIS_CREDENTIALS_INVALID"],
      ["not a list", { analysisSecrets: SECRET }, "ANALYSIS_CREDENTIALS_INVALID"],
      ["too many", { analysisSecrets: Array(65).fill(SECRET) }, "ANALYSIS_CREDENTIALS_INVALID"],
      ["unknown key", { analysisSecrets: [SECRET], other: 1 }, "ANALYSIS_CREDENTIALS_INVALID"],
      ["getter", getter, "ANALYSIS_CREDENTIALS_INVALID"],
      ["proxy", proxy, "ANALYSIS_CREDENTIALS_INVALID"],
      ["not an object", "secret", "ANALYSIS_CREDENTIALS_INVALID"],
    ];
    for (const [label, options, reason] of cases) {
      const { v, tx } = txOf(dir, options as Options);
      expect(v.retention, label).toEqual({ status: "COMPLETE", reasons: [] });
      expect(v.rederivation.components!.poolContext.status, label).toBe("REPRODUCED");
      expect(v.rederivation.components!.collector.status, label).toBe("REPRODUCED");
      expect(tx, label).toMatchObject({
        status: "MISSING_EVIDENCE",
        findings: [`MISSING_EVIDENCE:${reason}`],
        analysis: "UNAVAILABLE",
        unavailableReason: reason,
        comparedExchanges: 0,
        exchanges: [
          {
            decoded: null,
            notAnalysed: reason,
            recorded: { factKind: "RESOLVED_SWAPS" },
            comparison: "NOT_COMPARED_ANALYSIS_UNAVAILABLE",
          },
        ],
      });
    }
    // Binding checks run without credentials: a changed request is still a contradiction.
    const d = copyOf(dir);
    reseal(d, LEDGER, (l) => (ledgerRecords(l)[0]!.notifiedSlot = SLOT + 1));
    expect(txOf(d, undefined).tx.findings).toEqual([
      "MISMATCH:LEDGER_RECORD_IDENTITY",
      "MISSING_EVIDENCE:ANALYSIS_CREDENTIALS_NOT_SUPPLIED",
    ]);
    // A supplied list is copied, not retained: mutating it afterwards changes nothing.
    const list = [RPC_URL, SECRET];
    const v = verifyCpmmObservationEvidence(dir, { analysisSecrets: list });
    list.length = 0;
    expect(v.rederivation.components!.transactionAnalysis).toMatchObject(MATCHED_SWAP);
  });

  it("T6: partial, missing and redacted material stays explicit and localized", async () => {
    const clean = (await shared).dir;
    // A redacted response body: not comparable, limited by redaction (never reproduced).
    const redacted = sealRun(
      await genuineRun({
        responder: respond((sig) => {
          const t = txResult(sig) as { meta: { logMessages: string[] } };
          t.meta.logMessages.push(`Program log: ${SECRET}`);
          return t;
        }),
      }),
    );
    expect(get(readJson(redacted, exchangeFile(redacted)), "body", "payloadRedacted")).toBe(true);
    expect(txOf(redacted).tx).toMatchObject({
      status: "LIMITED_BY_REDACTION",
      findings: ["LIMITED_BY_REDACTION:RESPONSE_BODY_REDACTED"],
      exchanges: [
        {
          decoded: null,
          notAnalysed: "BODY_REDACTED",
          comparison: "NOT_COMPARED_LIMITED_BY_REDACTION",
        },
      ],
    });
    // Unrelated redaction does not conceal an independently checkable contradiction.
    const redactedForged = copyOf(redacted);
    reseal(redactedForged, LEDGER, (l) => (ledgerRecords(l)[0]!.notifiedSlot = SLOT + 1));
    expect(txOf(redactedForged).tx).toMatchObject({
      status: "MISMATCH",
      findings: ["MISMATCH:LEDGER_RECORD_IDENTITY", "LIMITED_BY_REDACTION:RESPONSE_BODY_REDACTED"],
    });

    // Redacted notification logs with an intact response: the transaction still reproduces.
    const logs = sealRun(await genuineRun({ logs: [`Program log: ${RPC_URL}`] }));
    const logsV = txOf(logs);
    expect(logsV.v.rederivation.components!.collector.status).toBe("LIMITED_BY_REDACTION");
    expect(logsV.tx).toMatchObject(MATCHED_SWAP);

    // An omitted response body (beyond the recorder's body budget): missing, not comparable.
    const omitted = sealRun(await genuineRun({ limits: { maxExchangeBodyBytes: 64 } }));
    expect(get(readJson(omitted, exchangeFile(omitted)), "body", "payloadOmitted")).not.toBeNull();
    expect(txOf(omitted).tx).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:RESPONSE_BODY_UNAVAILABLE"],
      exchanges: [{ decoded: null, comparison: "NOT_COMPARED_MISSING_EVIDENCE" }],
    });

    // A partial body under a response-dependent fact: missing, never decoded from a prefix.
    const partial = sealRun(
      await genuineRun({
        responder: async () => new Response("x".repeat(200_001), { status: 200 }),
      }),
    );
    reseal(partial, LEDGER, (l) => setFact(l, "MALFORMED_RESPONSE", "NOT_JSON"));
    expect(txOf(partial).tx).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:RESPONSE_BODY_PARTIAL_OVERFLOW"],
      exchanges: [{ decoded: null, notAnalysed: "BODY_PARTIAL_OVERFLOW" }],
    });
    // Sections the run could not read: the ledger records, the collector's notifications.
    const unread = (rel: string, mutate: (d: Record<string, unknown>) => void) => {
      const d = copyOf(clean);
      reseal(d, rel, mutate);
      return txOf(d).tx;
    };
    const failedSection = { status: "READ_FAILED", code: "TEST_READ_FAILED" };
    expect(unread(LEDGER, (l) => (l.records = failedSection))).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:LEDGER_RECORDS_UNAVAILABLE"],
      exchanges: [{ recorded: null, comparison: "NOT_COMPARED_MISSING_EVIDENCE" }],
    });
    expect(unread(COL, (c) => (c.notifications = failedSection))).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: [
        "MISSING_EVIDENCE:NOTIFICATIONS_UNAVAILABLE",
        "MISSING_EVIDENCE:RESPONSE_BINDING_UNAVAILABLE",
      ],
      exchanges: [{ decoded: null, notAnalysed: "BINDING_UNAVAILABLE" }],
    });
  });

  it("T8: an unreproduced pool, unknown or pending facts, dropped records and refused inputs stay explicit", async () => {
    const { dir } = await shared;
    const ex = exchangeFile(dir);
    const seq = get(readJson(dir, ex), "entry", "seq");
    // A pool context that does not reproduce is never used for analysis.
    const pool = copyOf(dir);
    reseal(pool, CPMM_EVIDENCE_FILES.poolContext, (c) => {
      const p = get(c, "accounts", "vault0", "data") as Record<string, unknown>;
      const b = Buffer.from(p.stored as string, p.storedEncoding === "base64" ? "base64" : "utf8");
      b[64] = b[64]! ^ 0x01;
      Object.assign(p, {
        storedEncoding: "base64",
        stored: b.toString("base64"),
        storedBytes: b.length,
        storedSha256: sha(b),
        originalBytes: b.length,
        originalSha256: sha(b),
      });
    });
    const byPool = txOf(pool);
    expect(byPool.v.rederivation.components!.poolContext.status).toBe("MISMATCH");
    expect(byPool.tx).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:POOL_CONTEXT_NOT_REPRODUCED"],
      analysis: "UNAVAILABLE",
      unavailableReason: "POOL_CONTEXT_NOT_REPRODUCED",
      exchanges: [{ decoded: null, comparison: "NOT_COMPARED_ANALYSIS_UNAVAILABLE" }],
    });

    // An unknown fact kind is a contradiction; a pending one is missing.
    const unknown = copyOf(dir);
    reseal(unknown, LEDGER, (l) => setFact(l, "NEW_KIND", null));
    expect(txOf(unknown).tx.findings).toContain("MISMATCH:FACT_KIND_UNKNOWN");
    const pending = copyOf(dir);
    reseal(pending, LEDGER, (l) => (ledgerRecords(l)[0]!.factKind = null));
    const pendingTx = txOf(pending).tx;
    expect(pendingTx.findings).toEqual(
      expect.arrayContaining([
        "MISSING_EVIDENCE:LEDGER_FACT_PENDING",
        "MISMATCH:LEDGER_SETTLEMENT",
      ]),
    );
    expect(pendingTx.exchanges[0]).toMatchObject({
      recorded: { factKind: null },
      // The settlement's fact contradicts the pending record, so nothing is compared.
      comparison: "NOT_COMPARED_BINDING_CONTRADICTED",
    });

    // Records the recorder or the collector dropped are missing, never contradictions.
    const noCalls = sealRun(await genuineRun({ limits: { maxLedgerCallRecords: 0 } }));
    expect(txOf(noCalls).tx.findings).toEqual([
      "MISSING_EVIDENCE:ACCOUNT_CALL_NOT_RETAINED",
      "MISSING_EVIDENCE:ACCOUNT_SETTLEMENT_UNAVAILABLE",
    ]);
    const noNotes = sealRun(
      await genuineRun({ secondSignature: 2, collectorLimits: { maxRetainedNotifications: 1 } }),
    );
    expect(txOf(noNotes).tx.findings).toEqual(
      expect.arrayContaining([
        "MISSING_EVIDENCE:NOTIFICATION_NOT_RETAINED",
        "MISSING_EVIDENCE:RESPONSE_BINDING_UNAVAILABLE",
      ]),
    );

    // An identity that is not a signature, consistently in the exchange and the session ledger.
    const badSig = copyOf(dir);
    reseal(
      badSig,
      ex,
      (x) => ((x.entry as Record<string, unknown>).requestedIdentity = "not-a-signature"),
    );
    reseal(badSig, SESSION, (s) => {
      windowOf(s).find((w) => w.seq === seq)!.requestedIdentity = "not-a-signature";
    });
    expect(txOf(badSig).tx.findings).toContain("MISMATCH:EXCHANGE_IDENTITY_INVALID");

    // A body limit the accepted analysis refuses: an input contradiction, not a decoded outcome.
    const limit = copyOf(dir);
    reseal(limit, ex, (x) => (x.maxResponseBytes = 64 * 1024 * 1024 + 1));
    const limitV = verifyCpmmObservationEvidence(limit, ANALYSIS);
    expect(limitV.integrity).toEqual({ ok: true, problems: [] });
    expect(limitV.rederivation.components!.transactionAnalysis).toMatchObject({
      status: "MISMATCH",
      findings: ["MISMATCH:ANALYSIS_INPUT_INVALID"],
      exchanges: [{ decoded: null, notAnalysed: "ANALYSIS_INPUT_INVALID" }],
    });
  });

  it("T9: dispatch facts, window purposes, identities and block times are checked link by link", async () => {
    const { dir } = await shared;
    // A dispatch exception never reached the session: an exchange contradicts it.
    const exception = copyOf(dir);
    reseal(exception, LEDGER, (l) => setFact(l, "TRANSPORT_FAILED", "DISPATCH_EXCEPTION"));
    expect(txOf(exception).tx.findings).toEqual(["MISMATCH:EXCHANGE_WITHOUT_DISPATCH_FACT"]);
    // Any other transport failure implies a dispatch, so its exchange is expected.
    const transport = copyOf(dir);
    reseal(transport, LEDGER, (l) => setFact(l, "TRANSPORT_FAILED", "NETWORK_ERROR"));
    expect(txOf(transport).tx).toMatchObject({
      status: "REPRODUCED",
      findings: [],
      exchanges: [{ comparison: "RUNTIME_OUTCOME_NOT_COMPARED" }],
    });

    // Only a CPMM request in the session window shows that a missing exchange was dispatched.
    const dropped = sealRun(await genuineRun({ limits: { maxExchangeRecords: 0 } }));
    const other = copyOf(dropped);
    reseal(other, SESSION, (s) => {
      const counts = s.countsByLaneOwnerPurpose as Record<string, number>;
      for (const w of windowOf(s)) {
        if (w.purpose !== CPMM_TX_PURPOSE) continue;
        const from = `${String(w.lane)}|${String(w.owner)}|${String(w.purpose)}`;
        w.purpose = "OTHER_PURPOSE";
        const to = `${String(w.lane)}|${String(w.owner)}|OTHER_PURPOSE`;
        counts[from] = counts[from]! - 1;
        if (counts[from] === 0) delete counts[from];
        counts[to] = (counts[to] ?? 0) + 1;
      }
    });
    expect(txOf(other).tx.findings).toEqual(["MISMATCH:REQUEST_MISSING_FOR_FACT"]);

    // Epochs: the notification's, the account() call's and the record's.
    const noteEpoch = copyOf(dir);
    reseal(noteEpoch, COL, (c) => {
      for (const n of get(c, "notifications", "value") as Record<string, unknown>[]) n.epoch = 2;
    });
    expect(txOf(noteEpoch).tx.findings).toContain("MISMATCH:NOTIFICATION_IDENTITY");
    const callEpoch = copyOf(dir);
    reseal(callEpoch, LEDGER, (l) => {
      ledgerCalls(l).find((c) => c.kind === "ACCOUNT_CALL")!.epoch = 2;
    });
    expect(txOf(callEpoch).tx.findings).toEqual(["MISMATCH:ACCOUNT_CALL_IDENTITY"]);
    const recordEpoch = copyOf(dir);
    reseal(recordEpoch, LEDGER, (l) => (ledgerRecords(l)[0]!.epoch = 2));
    expect(txOf(recordEpoch).tx.findings).toEqual(["MISMATCH:LEDGER_RECORD_IDENTITY"]);
    // The record's receipt, and a block time the collector never passes.
    const receipt = copyOf(dir);
    reseal(receipt, LEDGER, (l) => (ledgerRecords(l)[0]!.hostReceivedAtMs = RECEIVED_AT + 1));
    expect(txOf(receipt).tx.findings).toEqual(["MISMATCH:LEDGER_RECORD_IDENTITY"]);
    const blockTime = copyOf(dir);
    reseal(blockTime, LEDGER, (l) => (ledgerRecords(l)[0]!.notifiedBlockTimeSec = BLOCK_TIME));
    expect(txOf(blockTime).tx.findings).toEqual(["MISMATCH:LEDGER_RECORD_IDENTITY"]);

    // The settlement: its status and the record sequence it names.
    for (const [label, mutate] of [
      ["status", (c: Record<string, unknown>) => (c.status = "DUPLICATE")],
      ["sequence", (c: Record<string, unknown>) => (c.recordSequence = 99)],
      ["code", (c: Record<string, unknown>) => (c.factCode = "OTHER_CODE")],
    ] as [string, (c: Record<string, unknown>) => void][]) {
      const d = copyOf(dir);
      reseal(d, LEDGER, (l) =>
        mutate(ledgerCalls(l).find((c) => c.kind === "ACCOUNT_SETTLEMENT")!),
      );
      expect(txOf(d).tx.findings, label).toEqual(["MISMATCH:LEDGER_SETTLEMENT"]);
    }
    // The first account() occurrence is the one that binds, not a later duplicate's.
    const order = copyOf(dir);
    reseal(order, LEDGER, (l) => {
      const calls = ledgerCalls(l).filter((c) => c.kind === "ACCOUNT_CALL");
      expect(calls.length).toBe(2);
      l.calls = [...ledgerCalls(l)].reverse();
    });
    expect(txOf(order).tx.findings).toEqual([]);
    // A ledger that was not recorded at all: absent calls are missing, never contradictions.
    const unrecorded = copyOf(dir);
    reseal(unrecorded, LEDGER, (l) => (l.calls = []));
    reseal(unrecorded, CPMM_EVIDENCE_FILES.recording, (r) => {
      r.ledgerRecorded = false;
      Object.assign(get(r, "retention", "ledgerCalls") as Record<string, unknown>, {
        observed: 0,
        retained: 0,
        dropped: 0,
      });
    });
    expect(txOf(unrecorded).tx.findings).toEqual([
      "MISSING_EVIDENCE:ACCOUNT_CALL_NOT_RETAINED",
      "MISSING_EVIDENCE:ACCOUNT_SETTLEMENT_UNAVAILABLE",
    ]);
  });

  it("T7: an integrity failure prevents analysis, credentials or not", async () => {
    const d = copyOf((await shared).dir);
    const ex = exchangeFile(d);
    writeFileSync(
      path.join(d, ...ex.split("/")),
      `${readFileSync(path.join(d, ...ex.split("/")), "utf8")} `,
    );
    for (const options of [undefined, ANALYSIS]) {
      const v = verifyCpmmObservationEvidence(d, options);
      expect(v.integrity.ok).toBe(false);
      expect(v.rederivation).toEqual(NOT_ATTEMPTED);
      expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    }
  });

  // --- review of 0375e1a ------------------------------------------------------------------------

  it("R1: response material is assessed apart from the comparison category", async () => {
    const late = (clock: { now: number }) => (clock.now = OBS_START + 600_000);
    const secretBody = respond((sig) => {
      const t = txResult(sig) as { meta: { logMessages: string[] } };
      t.meta.logMessages.push(`Program log: ${SECRET}`);
      return t;
    });
    const cases: [string, Parameters<typeof genuineRun>[0], string, string][] = [
      [
        "overflow",
        { responder: async () => new Response("x".repeat(200_001), { status: 200 }) },
        "MISSING_EVIDENCE:RESPONSE_BODY_PARTIAL_OVERFLOW",
        "TRANSPORT_FAILED",
      ],
      [
        "network failure",
        {
          responder: async () => {
            throw new Error("transport failure");
          },
        },
        "MISSING_EVIDENCE:RESPONSE_BODY_NOT_READ",
        "TRANSPORT_FAILED",
      ],
      [
        "late, omitted body",
        { onExchange: late, limits: { maxExchangeBodyBytes: 64 } },
        "MISSING_EVIDENCE:RESPONSE_BODY_UNAVAILABLE",
        "LATE_RESPONSE",
      ],
      [
        "late, redacted body",
        { onExchange: late, responder: secretBody },
        "LIMITED_BY_REDACTION:RESPONSE_BODY_REDACTED",
        "LATE_RESPONSE",
      ],
    ];
    for (const [label, options, finding, kind] of cases) {
      const dir = sealRun(await genuineRun(options));
      const { tx, v } = txOf(dir);
      expect(tx, label).toMatchObject({
        status: finding.split(":")[0],
        findings: [finding],
        analysis: "AVAILABLE",
        comparedExchanges: 0,
        runtimeOutcomesNotCompared: 1,
        exchanges: [
          {
            decoded: null,
            recorded: { factKind: kind },
            comparison: "RUNTIME_OUTCOME_NOT_COMPARED",
          },
        ],
      });
      expect(v.rederivation.implementedComponents, label).toBe(finding.split(":")[0]);
      // Without credentials the material finding stays, beside the unavailability, and the
      // missing material (not the credentials) is why this body was not analysed.
      const uncredentialedTx = txOf(dir, undefined).tx;
      expect(uncredentialedTx.findings, label).toEqual([
        finding,
        "MISSING_EVIDENCE:ANALYSIS_CREDENTIALS_NOT_SUPPLIED",
      ]);
      expect(uncredentialedTx.exchanges[0]!.notAnalysed, label).toBe(
        finding.split(":RESPONSE_")[1],
      );
    }
    // Control: an intact late body decodes, is listed and is not compared.
    const intact = sealRun(await genuineRun({ onExchange: late }));
    expect(txOf(intact).tx).toMatchObject({
      status: "REPRODUCED",
      findings: [],
      comparedExchanges: 0,
      runtimeOutcomesNotCompared: 1,
      exchanges: [
        {
          decoded: { kind: "RESOLVED_SWAPS" },
          recorded: { factKind: "LATE_RESPONSE" },
          comparison: "RUNTIME_OUTCOME_NOT_COMPARED",
        },
      ],
    });
  });

  it("R2: the account call, settlement and ledger record used by the binding are valid and unambiguous", async () => {
    const { dir } = await shared;
    const REC = CPMM_EVIDENCE_FILES.recording;
    const settlementOf = (l: Record<string, unknown>) =>
      ledgerCalls(l).find((c) => c.kind === "ACCOUNT_SETTLEMENT" && c.status === "RECORDED")!;
    const firstCallOf = (l: Record<string, unknown>) =>
      ledgerCalls(l).find((c) => c.kind === "ACCOUNT_CALL")!;
    /** Adds or removes ledger-call records, keeping the recorder's counts consistent. */
    const editCalls = (d: string, mutate: (calls: Record<string, unknown>[]) => void) => {
      let delta = 0;
      reseal(d, LEDGER, (l) => {
        const before = ledgerCalls(l).length;
        mutate(ledgerCalls(l));
        delta = ledgerCalls(l).length - before;
      });
      reseal(d, REC, (r) => {
        const stats = get(r, "retention", "ledgerCalls") as Record<string, number>;
        stats.observed! += delta;
        stats.retained! += delta;
      });
    };
    const contradicted = (d: string, label: string, findings: string[]) => {
      const { tx } = txOf(d);
      expect(tx.status, label).toBe("MISMATCH");
      expect(tx.findings, label).toEqual(findings);
      expect(tx.comparedExchanges, label).toBe(0);
      expect(tx.exchanges[0]!.comparison, label).toBe("NOT_COMPARED_BINDING_CONTRADICTED");
      expect(tx.exchanges[0]!.decoded, label).toMatchObject({ kind: "RESOLVED_SWAPS" });
    };

    // The review's four reproductions.
    const ledgerCases: [string, (l: Record<string, unknown>) => void, string[]][] = [
      [
        "settlement signature",
        (l) => (settlementOf(l).signature = signatureOf(2)),
        ["MISMATCH:LEDGER_SETTLEMENT"],
      ],
      [
        "rejected yet recorded",
        (l) => (settlementOf(l).outcome = "REJECTED"),
        ["MISMATCH:ACCOUNT_SETTLEMENT_MALFORMED"],
      ],
      [
        "second record for the signature",
        (l) =>
          ledgerRecords(l).push({
            ...ledgerRecords(l)[0]!,
            sequence: 2,
            factKind: "TRANSACTION_NOT_FOUND",
            factCode: null,
          }),
        ["MISMATCH:LEDGER_RECORD_AMBIGUOUS"],
      ],
      [
        "sequences deleted",
        (l) => {
          delete ledgerRecords(l)[0]!.sequence;
          delete settlementOf(l).recordSequence;
        },
        ["MISMATCH:LEDGER_RECORD_MALFORMED", "MISMATCH:ACCOUNT_SETTLEMENT_MALFORMED"],
      ],
      // Further domains and relationships of the same three records.
      [
        "record fact not a code",
        (l) => (ledgerRecords(l)[0]!.factKind = 5),
        ["MISMATCH:LEDGER_RECORD_MALFORMED"],
      ],
      [
        "record signature invalid",
        (l) => (ledgerRecords(l)[0]!.signature = "not-a-signature"),
        ["MISMATCH:LEDGER_RECORD_MALFORMED"],
      ],
      [
        "two records, one sequence",
        (l) =>
          ledgerRecords(l).push({
            ...ledgerRecords(l)[0]!,
            signature: signatureOf(2),
          }),
        // The second record's fact also lacks a request of its own.
        ["MISMATCH:LEDGER_RECORD_AMBIGUOUS", "MISMATCH:REQUEST_MISSING_FOR_FACT"],
      ],
      [
        "settlement sequence a string",
        (l) => (settlementOf(l).recordSequence = "1"),
        ["MISMATCH:ACCOUNT_SETTLEMENT_MALFORMED"],
      ],
      [
        "settlement with a duplicate's field",
        (l) => (settlementOf(l).firstSequence = 1),
        ["MISMATCH:ACCOUNT_SETTLEMENT_MALFORMED"],
      ],
      [
        "settlement status missing",
        (l) => (settlementOf(l).status = null),
        ["MISMATCH:ACCOUNT_SETTLEMENT_MALFORMED"],
      ],
      [
        "call receipt not an integer",
        (l) => (firstCallOf(l).hostReceivedAtMs = RECEIVED_AT + 0.5),
        ["MISMATCH:ACCOUNT_CALL_MALFORMED"],
      ],
      [
        "call threw",
        (l) => (firstCallOf(l).outcome = "THREW"),
        ["MISMATCH:ACCOUNT_CALL_MALFORMED"],
      ],
    ];
    for (const [label, mutate, findings] of ledgerCases) {
      const d = copyOf(dir);
      reseal(d, LEDGER, mutate);
      contradicted(d, label, findings);
    }

    // Competing records added consistently: a second call with the same number, a second
    // settlement for the first call; and a settlement removed with nothing pending or dropped.
    const twoCalls = copyOf(dir);
    editCalls(twoCalls, (calls) =>
      calls.push({ ...calls.find((c) => c.kind === "ACCOUNT_CALL")! }),
    );
    contradicted(twoCalls, "same call number", ["MISMATCH:ACCOUNT_CALL_AMBIGUOUS"]);
    const twoSettlements = copyOf(dir);
    editCalls(twoSettlements, (calls) =>
      calls.push({
        ...calls.find((c) => c.kind === "ACCOUNT_SETTLEMENT" && c.status === "RECORDED")!,
      }),
    );
    contradicted(twoSettlements, "two settlements", ["MISMATCH:ACCOUNT_SETTLEMENT_AMBIGUOUS"]);
    const noSettlement = copyOf(dir);
    editCalls(noSettlement, (calls) =>
      calls.splice(
        calls.findIndex((c) => c.kind === "ACCOUNT_SETTLEMENT" && c.status === "RECORDED"),
        1,
      ),
    );
    contradicted(noSettlement, "settlement missing", ["MISMATCH:ACCOUNT_SETTLEMENT_MISSING"]);

    // Controls: the genuine capture's duplicate account() call (a second call, its settlement
    // DUPLICATE) is legitimate, and still matches.
    const calls = ledgerCalls(readJson(dir, LEDGER));
    expect(calls.filter((c) => c.kind === "ACCOUNT_CALL")).toHaveLength(2);
    expect(calls.filter((c) => c.kind === "ACCOUNT_SETTLEMENT").map((c) => c.status)).toEqual([
      "RECORDED",
      "DUPLICATE",
    ]);
    expect(txOf(dir).tx).toMatchObject(MATCHED_SWAP);
    // A call still in progress (so not yet settled), or a settlement still pending, is missing,
    // not contradicted.
    const inProgress = copyOf(dir);
    reseal(inProgress, LEDGER, (l) =>
      Object.assign(firstCallOf(l), { outcome: "IN_PROGRESS", endOrdinal: null }),
    );
    editCalls(inProgress, (c) =>
      c.splice(
        c.findIndex((x) => x.kind === "ACCOUNT_SETTLEMENT" && x.status === "RECORDED"),
        1,
      ),
    );
    reseal(
      inProgress,
      REC,
      (r) => ((r.pending as Record<string, unknown>).accountCallsInProgress = 1),
    );
    const inProgressV = txOf(inProgress);
    expect(inProgressV.tx).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:ACCOUNT_CALL_IN_PROGRESS"],
      exchanges: [{ comparison: "MATCHED" }],
    });
    expect(inProgressV.ledger.findings).toEqual(["MISSING_EVIDENCE:ACCOUNT_CALL_IN_PROGRESS"]);
    const pendingSettlement = copyOf(dir);
    editCalls(pendingSettlement, (c) =>
      c.splice(
        c.findIndex((x) => x.kind === "ACCOUNT_SETTLEMENT" && x.status === "RECORDED"),
        1,
      ),
    );
    reseal(
      pendingSettlement,
      REC,
      (r) => ((r.pending as Record<string, unknown>).accountSettlementsPending = 1),
    );
    const pendingV = txOf(pendingSettlement);
    expect(pendingV.tx).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:ACCOUNT_SETTLEMENT_UNAVAILABLE"],
      exchanges: [{ comparison: "MATCHED" }],
    });
    expect(pendingV.ledger.findings).toEqual(["MISSING_EVIDENCE:LEDGER_SETTLEMENTS_PENDING"]);
  });
});

describe("Ledger structure (item G, partial): recorded ledger cross-checks", () => {
  type Run = Awaited<ReturnType<typeof genuineRun>>;
  type Row = Record<string, unknown>;
  type RecordRow = Row & { duplicateDetails: Row[]; ingestion: Row };
  type EpochRow = Row & { duplicates: Record<string, number>; invalid: Record<string, number> };
  const LEDGER = CPMM_EVIDENCE_FILES.ledger;
  const REC = CPMM_EVIDENCE_FILES.recording;
  const PLAN = CPMM_EVIDENCE_FILES.plan;
  const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
  const ZERO = {
    status: "NOT_CALLED",
    total: 0,
    accepted: 0,
    rejected: 0,
    unattempted: 0,
    indeterminate: 0,
  };

  /** Seals a run with the plan stating the ledger limits it ran with (or `planLimits`). */
  const sealRun = (run: Run, planLimits: typeof LEDGER_LIMITS = run.ledgerLimits) => {
    const p = plan(run.recorderLimits, run.collectorLimits);
    const r = sealCpmmObservationEvidence(
      sealInput(
        run.snapshot,
        run.recorder,
        { plan: { ...p, limits: { ...p.limits, ledger: { ...planLimits } } } },
        run.recorderLimits,
        run.collectorLimits,
      ),
    );
    if (!r.ok) throw new Error(`seal failed: ${r.code}`);
    return r.outDir;
  };
  /** Integrity holds and the fixed scope is kept; returns the ledger component. */
  const ledgerOf = (dir: string, credentialed = true) => {
    const v = credentialed
      ? verifyCpmmObservationEvidence(dir, ANALYSIS)
      : verifyCpmmObservationEvidence(dir);
    expect(v.integrity, "integrity").toEqual({ ok: true, problems: [] });
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    expect(v.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
    expect(v.rederivation.components!.runtimeAccounting).toEqual({
      status: "RUNTIME_ACCOUNTING_NOT_REPRODUCED",
    });
    expectOwnerWrapperScope(v.rederivation.components!.ownerWrapperCrossChecks);
    const ledger = v.rederivation.components!.ledger;
    expectLedgerScope(ledger);
    return { v, ledger };
  };
  const recs = (l: Row) => get(l, "records", "value") as RecordRow[];
  const epochsOf = (l: Row) => get(l, "epochs", "value") as EpochRow[];
  const countersOf = (l: Row) => get(l, "counters", "value") as Row;
  const callsOf = (l: Row) => l.calls as Row[];
  const callOf = (l: Row, call: number) =>
    callsOf(l).find((c) => c.kind === "ACCOUNT_CALL" && c.call === call)!;
  const settlementOf = (l: Row, call: number) =>
    callsOf(l).find((c) => c.kind === "ACCOUNT_SETTLEMENT" && c.call === call)!;
  /** A rewritten copy: digests, report and manifest re-sealed, ledger-call counts kept true. */
  const rewrite = (dir: string, mutate: (l: Row) => void) => {
    const d = copyOf(dir);
    let delta = 0;
    reseal(d, LEDGER, (l) => {
      const before = callsOf(l).length;
      mutate(l);
      delta = callsOf(l).length - before;
    });
    if (delta !== 0) {
      reseal(d, REC, (r) => {
        const stats = get(r, "retention", "ledgerCalls") as Record<string, number>;
        stats.observed! += delta;
        stats.retained! += delta;
      });
    }
    return d;
  };
  /** The terminal disposition, written alike in the record, its settlement and later details. */
  const setDisposition = (l: Row, disposition: string) => {
    const r = recs(l)[0]!;
    r.disposition = disposition;
    settlementOf(l, 1).disposition = disposition;
    for (const d of r.duplicateDetails) {
      if (d.firstDispositionAtReceipt !== "PENDING") d.firstDispositionAtReceipt = disposition;
    }
  };
  const contradicted = (dir: string, label: string, findings: string[], credentialed = true) => {
    const { ledger, v } = ledgerOf(dir, credentialed);
    expect(ledger.findings, label).toEqual(findings);
    expect(ledger.status, label).toBe("MISMATCH");
    expect(v.rederivation.implementedComponents, label).toBe("MISMATCH");
  };
  const consistent = (dir: string, label: string, credentialed = true) => {
    const { ledger } = ledgerOf(dir, credentialed);
    expect(ledger, label).toMatchObject(CONSISTENT_LEDGER);
    return ledger;
  };

  it("L1: matching records, several signatures and a duplicate received while the first occurrence was pending are structurally consistent", async () => {
    const { dir } = await shared;
    const clean = ledgerOf(dir);
    expect(clean.ledger).toEqual({
      ...CONSISTENT_LEDGER,
      checked: {
        records: 1,
        epochs: 1,
        accountCalls: 2,
        settlements: 2,
        duplicateDetails: 1,
        eventTotalsCorroborated: 1,
        verifiedMetadataCorroborated: 1,
      },
    });
    expect(clean.v.rederivation.implementedComponents).toBe("REPRODUCED");
    // Without analysis credentials the structure is the same, but nothing decoded corroborates
    // the swap's total or its event-derived metadata, and that is explicit.
    expect(ledgerOf(dir, false).ledger).toMatchObject({
      ...UNCORROBORATED_LEDGER,
      checked: { eventTotalsCorroborated: 0, verifiedMetadataCorroborated: 0 },
    });

    // Two signatures: two first occurrences, each settled once, each total corroborated.
    const two = sealRun(await genuineRun({ secondSignature: 2 }));
    expect(
      recs(readJson(two, LEDGER)).map((r) => [r.sequence, r.signature, r.disposition]),
    ).toEqual([
      [1, signatureOf(1), "INGESTED"],
      [2, signatureOf(2), "INGESTED"],
    ]);
    expect(ledgerOf(two).ledger).toEqual({
      ...CONSISTENT_LEDGER,
      checked: {
        records: 2,
        epochs: 1,
        accountCalls: 2,
        settlements: 2,
        duplicateDetails: 0,
        eventTotalsCorroborated: 2,
        verifiedMetadataCorroborated: 2,
      },
    });

    // The first response held until the duplicate was accounted: the duplicate saw PENDING and
    // the record is INGESTED now. That history is not compared blindly with the final state.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const pending = sealRun(
      await genuineRun({
        responder: async (req) => {
          await held;
          return okTx(1)(req);
        },
        afterSecond: () => release(),
      }),
    );
    const record = recs(readJson(pending, LEDGER))[0]!;
    expect(record.disposition).toBe("INGESTED");
    expect(record.duplicateDetails).toEqual([
      expect.objectContaining({
        occurrence: 2,
        agreement: "AGREES",
        firstDispositionAtReceipt: "PENDING",
      }),
    ]);
    expect(ledgerOf(pending).ledger).toEqual({
      ...CONSISTENT_LEDGER,
      checked: {
        records: 1,
        epochs: 1,
        accountCalls: 2,
        settlements: 2,
        duplicateDetails: 1,
        eventTotalsCorroborated: 1,
        verifiedMetadataCorroborated: 1,
      },
    });
    // The history is still checked: a receipt-time disposition the record never had contradicts
    // the single PENDING-to-terminal transition. PENDING at receipt is possible only where the
    // recorded order allows it (L9): here the duplicate call precedes the RECORDED settlement.
    contradicted(
      rewrite(pending, (l) => {
        recs(l)[0]!.duplicateDetails[0]!.firstDispositionAtReceipt = "UNRESOLVED";
      }),
      "never had",
      ["MISMATCH:LEDGER_DUPLICATE_TIMING"],
    );
    contradicted(
      rewrite(dir, (l) => {
        recs(l)[0]!.duplicateDetails[0]!.firstDispositionAtReceipt = "PENDING";
      }),
      "pending after the settlement",
      ["MISMATCH:LEDGER_DUPLICATE_CAUSALITY"],
    );
  });

  it("L2: policy-pending and unresolved outcomes keep the accepted classification; another mapping is a contradiction", async () => {
    const respond =
      (result: (sig: string) => unknown): Responder =>
      async ({ id }) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id, result: result(signatureOf(1)) }), {
          status: 200,
        });
    const failed = (sig: string) => {
      const t = txResult(sig) as { meta: Record<string, unknown> };
      t.meta.err = { InstructionError: [0, { Custom: 6005 }] };
      return t;
    };
    const memo = (): Ix => ({ program: MEMO, accounts: [], data: Uint8Array.from([1]) });
    const runs = new Map<string, string>();
    const cases: [string, Parameters<typeof genuineRun>[0], Row][] = [
      [
        "no target",
        { responder: respond((sig) => txResult(sig, [memo()])) },
        {
          disposition: "POLICY_PENDING",
          blockingClass: null,
          policyPending: "NO_TARGET_SWAP_POLICY_UNREVIEWED",
          factKind: "RESOLVED_NO_TARGET_SWAP",
        },
      ],
      [
        "failed",
        { responder: respond(failed) },
        {
          disposition: "POLICY_PENDING",
          blockingClass: null,
          policyPending: "FAILED_TRANSACTION_POLICY_UNREVIEWED",
          factKind: "RECORDED_FAILED_TRANSACTION",
        },
      ],
      [
        "not found",
        { responder: respond(() => null) },
        {
          disposition: "UNRESOLVED",
          blockingClass: "TRANSACTION_UNAVAILABLE",
          policyPending: null,
          factKind: "TRANSACTION_NOT_FOUND",
        },
      ],
      [
        "late",
        { onExchange: (clock) => (clock.now = OBS_START + 600_000) },
        { disposition: "UNRESOLVED", policyPending: null, factKind: "LATE_RESPONSE" },
      ],
      [
        "oversized",
        { responder: async () => new Response("x".repeat(200_001), { status: 200 }) },
        {
          disposition: "UNRESOLVED",
          blockingClass: "TRANSACTION_UNAVAILABLE",
          policyPending: null,
          factKind: "TRANSPORT_FAILED",
        },
      ],
    ];
    for (const [label, options, expected] of cases) {
      const d = sealRun(await genuineRun(options));
      expect(recs(readJson(d, LEDGER))[0], label).toMatchObject({ ...expected, ingestion: ZERO });
      expect(consistent(d, label).checked.eventTotalsCorroborated, label).toBe(0);
      runs.set(label, d);
    }

    // The other policy for the same fact; a failed transaction classed as unavailable; a
    // no-target swap counted as ingested; another fact's blocking class.
    contradicted(
      rewrite(runs.get("no target")!, (l) => {
        recs(l)[0]!.policyPending = "FAILED_TRANSACTION_POLICY_UNREVIEWED";
      }),
      "other policy",
      ["MISMATCH:LEDGER_CLASSIFICATION"],
    );
    contradicted(
      rewrite(runs.get("failed")!, (l) => {
        setDisposition(l, "UNRESOLVED");
        Object.assign(recs(l)[0]!, {
          blockingClass: "TRANSACTION_UNAVAILABLE",
          policyPending: null,
          verifiedSlot: null,
        });
      }),
      "failed as unavailable",
      ["MISMATCH:LEDGER_CLASSIFICATION"],
    );
    contradicted(
      rewrite(runs.get("no target")!, (l) => {
        setDisposition(l, "INGESTED");
        Object.assign(recs(l)[0]!, {
          policyPending: null,
          verifiedBlockTimeSec: BLOCK_TIME,
          ingestion: { ...ZERO, status: "COMPLETE", total: 1, accepted: 1 },
        });
      }),
      "no target ingested",
      ["MISMATCH:LEDGER_CLASSIFICATION", "MISMATCH:LEDGER_INGESTION_ACCOUNTING"],
    );
    contradicted(
      rewrite(runs.get("not found")!, (l) => {
        recs(l)[0]!.blockingClass = "RESPONSE_CONTRADICTED";
      }),
      "other class",
      ["MISMATCH:LEDGER_CLASSIFICATION"],
    );
    // A positioned outcome is verified from its notification, which carried no block time.
    contradicted(
      rewrite(runs.get("failed")!, (l) => {
        recs(l)[0]!.verifiedBlockTimeSec = BLOCK_TIME;
      }),
      "verified time",
      ["MISMATCH:LEDGER_VERIFIED_METADATA"],
    );
  });

  it("L3: ingestion accounting follows the ledger's rules, indeterminate counts included; decoded counts corroborate totals only", async () => {
    const { dir } = await shared;
    const ingestion = (
      disposition: string,
      blockingClass: string | null,
      counts: Row,
      verified = true,
    ) =>
      rewrite(dir, (l) => {
        setDisposition(l, disposition);
        Object.assign(recs(l)[0]!, {
          blockingClass,
          ingestion: { ...ZERO, status: "COMPLETE", total: 1, accepted: 1, ...counts },
          ...(verified ? {} : { verifiedSlot: null, verifiedBlockTimeSec: null }),
        });
      });
    // Incomplete ingestion the ledger can record: each consistent, each total corroborated.
    const incomplete: [string, string, Row, boolean][] = [
      ["rejected", "INGEST_REJECTED", { status: "NONE_ACCEPTED", accepted: 0, rejected: 1 }, true],
      [
        "stopped",
        "INGEST_STOPPED",
        { status: "REFUSED_BEFORE_START", accepted: 0, unattempted: 1 },
        true,
      ],
      [
        "not ingestible",
        "NOT_INGESTIBLE",
        { status: "NOT_CALLED", accepted: 0, unattempted: 1 },
        true,
      ],
      [
        "unrecognized",
        "UNRECOGNIZED_OUTCOME",
        { status: "EXCEPTION", accepted: 0, indeterminate: 1 },
        true,
      ],
      [
        "exception",
        "ACCOUNTING_EXCEPTION",
        { status: "EXCEPTION", accepted: 0, indeterminate: 1 },
        false,
      ],
    ];
    for (const [label, cls, counts, verified] of incomplete) {
      const d = ingestion("INGESTION_INCOMPLETE", cls, counts, verified);
      expect(consistent(d, label).checked.eventTotalsCorroborated, label).toBe(1);
    }

    const cases: [string, string, string | null, Row, boolean, string[]][] = [
      ["sum", "INGESTED", null, { rejected: 1 }, true, ["MISMATCH:LEDGER_INGESTION_ACCOUNTING"]],
      [
        "ingested short",
        "INGESTED",
        null,
        { accepted: 0, unattempted: 1 },
        true,
        ["MISMATCH:LEDGER_INGESTION_ACCOUNTING"],
      ],
      [
        "indeterminate without exception",
        "INGESTION_INCOMPLETE",
        "INGEST_STOPPED",
        { status: "PARTIAL", accepted: 0, indeterminate: 1 },
        true,
        ["MISMATCH:LEDGER_INGESTION_ACCOUNTING"],
      ],
      [
        "exception with counts",
        "INGESTION_INCOMPLETE",
        "ACCOUNTING_EXCEPTION",
        { status: "EXCEPTION" },
        false,
        ["MISMATCH:LEDGER_INGESTION_ACCOUNTING"],
      ],
      [
        "rejected yet complete",
        "INGESTION_INCOMPLETE",
        "INGEST_REJECTED",
        {},
        true,
        ["MISMATCH:LEDGER_INGESTION_ACCOUNTING"],
      ],
      [
        "incomplete unverified",
        "INGESTION_INCOMPLETE",
        "INGEST_REJECTED",
        { status: "NONE_ACCEPTED", accepted: 0, rejected: 1 },
        false,
        ["MISMATCH:LEDGER_VERIFIED_METADATA"],
      ],
      [
        "incomplete class on unresolved",
        "UNRESOLVED",
        "INGEST_REJECTED",
        { status: "NONE_ACCEPTED", accepted: 0, rejected: 1 },
        false,
        ["MISMATCH:LEDGER_CLASSIFICATION", "MISMATCH:LEDGER_INGESTION_ACCOUNTING"],
      ],
      [
        "swap fact classed unavailable",
        "UNRESOLVED",
        "TRANSACTION_UNAVAILABLE",
        { status: "NOT_CALLED", total: 0, accepted: 0 },
        false,
        ["MISMATCH:LEDGER_CLASSIFICATION"],
      ],
    ];
    for (const [label, disposition, cls, counts, verified, findings] of cases) {
      contradicted(ingestion(disposition, cls, counts, verified), label, findings);
    }

    // A recorded total the decoded response contradicts; without a decoded count nothing can
    // contradict it, and the decoded count never proves what the tracker accepted.
    const twoEvents = ingestion("INGESTED", null, { total: 2, accepted: 2 });
    contradicted(twoEvents, "event total", ["MISMATCH:LEDGER_EVENT_TOTAL"]);
    expect(ledgerOf(twoEvents, false).ledger).toMatchObject({
      ...UNCORROBORATED_LEDGER,
      checked: { eventTotalsCorroborated: 0 },
    });
  });

  it("L4: pending settlements and records, dropped and unrecorded calls are missing evidence; a missing settlement with nothing pending is not", async () => {
    const { dir } = await shared;
    // Ledger-call records the recorder genuinely dropped (the last settlement, then all).
    for (const max of [3, 0]) {
      const d = sealRun(await genuineRun({ limits: { maxLedgerCallRecords: max } }));
      expect(get(readJson(d, REC), "retention", "ledgerCalls", "dropped")).toBe(4 - max);
      expect(ledgerOf(d).ledger, String(max)).toMatchObject({
        status: "MISSING_EVIDENCE",
        findings: ["MISSING_EVIDENCE:LEDGER_CALLS_DROPPED"],
        coverage: { epochTotals: true, callTotals: false, duplicateDetails: true },
      });
    }
    // A first occurrence still PENDING at finish, its settlement not yet observed (the duplicate
    // saw it PENDING).
    const pendingRecord = (keepSettlement: boolean) =>
      rewrite(dir, (l) => {
        const r = recs(l)[0]!;
        Object.assign(r, {
          disposition: "PENDING",
          verifiedSlot: null,
          verifiedBlockTimeSec: null,
          factKind: null,
          factCode: null,
          ingestion: { ...ZERO },
        });
        r.duplicateDetails[0]!.firstDispositionAtReceipt = "PENDING";
        if (!keepSettlement) {
          l.calls = callsOf(l).filter((c) => !(c.kind === "ACCOUNT_SETTLEMENT" && c.call === 1));
        }
      });
    const pending = pendingRecord(false);
    reseal(pending, REC, (r) => ((r.pending as Row).accountSettlementsPending = 1));
    expect(ledgerOf(pending).ledger).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: [
        "MISSING_EVIDENCE:LEDGER_RECORD_PENDING",
        "MISSING_EVIDENCE:LEDGER_SETTLEMENTS_PENDING",
      ],
      coverage: { epochTotals: true, callTotals: false },
    });
    // A settlement reporting a terminal state the record never reached.
    contradicted(pendingRecord(true), "settled yet pending", [
      "MISSING_EVIDENCE:LEDGER_RECORD_PENDING",
      "MISMATCH:LEDGER_SETTLEMENT_STATE",
      // The duplicate call was recorded after that settlement, so it cannot have seen PENDING.
      "MISMATCH:LEDGER_DUPLICATE_CAUSALITY",
    ]);
    // A settlement missing while nothing was pending, dropped or in progress.
    contradicted(
      rewrite(dir, (l) => {
        l.calls = callsOf(l).filter((c) => !(c.kind === "ACCOUNT_SETTLEMENT" && c.call === 1));
      }),
      "settlement missing",
      // The transaction binding is contradicted too, so nothing corroborates the swap's metadata.
      [
        "MISSING_EVIDENCE:LEDGER_EVENT_METADATA_UNCORROBORATED",
        "MISMATCH:LEDGER_RECORD_REFERENCE",
        "MISMATCH:LEDGER_CALL_TOTALS",
      ],
    );
    // A ledger whose calls were never recorded: every call check is out of scope.
    const unrecorded = rewrite(dir, (l) => (l.calls = []));
    reseal(unrecorded, REC, (r) => (r.ledgerRecorded = false));
    expect(ledgerOf(unrecorded).ledger).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:LEDGER_CALLS_NOT_RECORDED"],
      coverage: { epochTotals: true, callTotals: false, duplicateDetails: true },
    });
  });

  it("L5: invalid and capacity outcomes are accounted in their status-specific shapes and totals", async () => {
    const { dir } = await shared;
    // Genuine record capacity: the second signature is refused before any request.
    const capRun = await genuineRun({
      secondSignature: 2,
      ledgerLimits: { ...LEDGER_LIMITS, maxSignatureRecords: 1 },
    });
    const cap = sealRun(capRun);
    const capL = readJson(cap, LEDGER);
    expect(settlementOf(capL, 2)).toMatchObject({
      status: "CAPACITY_REFUSED",
      code: "RECORD_CAPACITY",
      occurrence: 2,
    });
    expect(countersOf(capL)).toMatchObject({ recordCapacityRefused: 1 });
    expect(epochsOf(capL)[0]).toMatchObject({ occurrences: 2, capacityRefused: 1 });
    expect(ledgerOf(cap).ledger).toMatchObject({
      ...CONSISTENT_LEDGER,
      checked: { records: 1, accountCalls: 2, settlements: 2 },
    });
    // The plan's stated capacity disagrees; the refused signature is the recorded one; the
    // refusal is counted as a first occurrence instead.
    contradicted(sealRun(capRun, { ...LEDGER_LIMITS, maxSignatureRecords: 2 }), "plan limit", [
      "MISMATCH:LEDGER_CAPACITY",
    ]);
    contradicted(
      sealRun(await genuineRun({ secondSignature: 2 }), {
        ...LEDGER_LIMITS,
        maxSignatureRecords: 1,
      }),
      "records beyond the plan's limit",
      ["MISMATCH:LEDGER_LIMIT_EXCEEDED"],
    );
    contradicted(
      rewrite(cap, (l) => (callOf(l, 2).signature = signatureOf(1))),
      "known signature",
      ["MISMATCH:LEDGER_CAPACITY"],
    );
    contradicted(
      rewrite(cap, (l) =>
        Object.assign(epochsOf(l)[0]!, { capacityRefused: 0, firstOccurrences: 2 }),
      ),
      "counted as first",
      ["MISMATCH:LEDGER_COUNTER_TOTALS", "MISMATCH:LEDGER_EPOCH_TOTALS"],
    );

    // The clean run's duplicate re-expressed consistently as an INVALID occurrence, attributed
    // to the epoch or not.
    const toInvalid = (code: string, attributedTo: string | null, extra?: (l: Row) => void) =>
      rewrite(dir, (l) => {
        Object.assign(recs(l)[0]!, {
          duplicateOccurrences: 0,
          duplicateDetails: [],
          duplicateDetailsDropped: 0,
        });
        const e = epochsOf(l)[0]!;
        e.duplicates.sameEpoch = 0;
        if (attributedTo !== null) e.invalid[attributedTo] = 1;
        else {
          e.occurrences = 1;
          countersOf(l).unattributedOccurrences = 1;
        }
        Object.assign(settlementOf(l, 2), { status: "INVALID", firstSequence: null, code });
        extra?.(l);
      });
    consistent(toInvalid("RECEIPT_TIME_DISAGREEMENT", "RECEIPT_TIME_DISAGREEMENT"), "attributed");
    consistent(toInvalid("ENVELOPE_INVALID", null), "unattributed");
    contradicted(toInvalid("RECEIPT_TIME_DISAGREEMENT", "GATE_INVALID"), "other code", [
      "MISMATCH:LEDGER_CALL_TOTALS",
    ]);
    // A code that always has an epoch, counted as unattributed.
    contradicted(toInvalid("RECEIPT_TIME_DISAGREEMENT", null), "never unattributed", [
      "MISMATCH:LEDGER_CALL_TOTALS",
    ]);
    contradicted(
      toInvalid("GATE_INVALID", "GATE_INVALID", (l) => (settlementOf(l, 2).firstSequence = 1)),
      "duplicate's field",
      ["MISMATCH:ACCOUNT_SETTLEMENT_MALFORMED", "MISMATCH:LEDGER_CALL_TOTALS"],
    );
    // An envelope refusal never has an epoch; an occurrence counted both ways.
    contradicted(toInvalid("ENVELOPE_INVALID", "ENVELOPE_INVALID"), "envelope attributed", [
      "MISMATCH:LEDGER_EPOCH_TOTALS",
    ]);
    contradicted(
      toInvalid("STALE_EPOCH", "STALE_EPOCH", (l) => (countersOf(l).unattributedOccurrences = 1)),
      "counted twice",
      ["MISMATCH:LEDGER_COUNTER_TOTALS", "MISMATCH:LEDGER_CALL_TOTALS"],
    );
    consistent(toInvalid("STALE_EPOCH", null), "stale, unattributed");
    contradicted(toInvalid("OTHER_CODE", "GATE_INVALID"), "unknown code", [
      "MISMATCH:ACCOUNT_SETTLEMENT_MALFORMED",
      "MISMATCH:LEDGER_CALL_TOTALS",
    ]);

    // Epoch capacity: unattributed, after a refused openEpoch() with every epoch in use.
    const epochCapacity = (openEpochRefused: number, planEpochs: number) => {
      const d = rewrite(dir, (l) => {
        Object.assign(recs(l)[0]!, {
          duplicateOccurrences: 0,
          duplicateDetails: [],
          duplicateDetailsDropped: 0,
        });
        Object.assign(epochsOf(l)[0]!, { occurrences: 1, state: "CLOSED" });
        epochsOf(l)[0]!.duplicates.sameEpoch = 0;
        Object.assign(countersOf(l), {
          unattributedOccurrences: 1,
          epochCapacityRefused: 1,
          openEpochRefused,
        });
        Object.assign(settlementOf(l, 2), {
          status: "CAPACITY_REFUSED",
          firstSequence: null,
          code: "EPOCH_CAPACITY",
        });
        callOf(l, 2).epoch = 2;
      });
      reseal(d, PLAN, (p) =>
        Object.assign(get(p, "plan", "limits", "ledger") as Row, { maxEpochs: planEpochs }),
      );
      return d;
    };
    consistent(epochCapacity(1, 1), "epoch capacity");
    contradicted(epochCapacity(0, 1), "no refused opening", [
      "MISMATCH:LEDGER_COUNTER_TOTALS",
      "MISMATCH:LEDGER_CAPACITY",
    ]);
    contradicted(epochCapacity(1, 4), "epochs to spare", ["MISMATCH:LEDGER_CAPACITY"]);
  });

  it("L6: per-epoch and ledger-wide totals agree across epochs; order, state, receipt and counts are checked", async () => {
    const { dir } = await shared;
    // The clean run's duplicate received in a later epoch (a cross-epoch reference).
    const crossEpoch = (extra?: (l: Row) => void) =>
      rewrite(dir, (l) => {
        const e1 = epochsOf(l)[0]!;
        Object.assign(e1, { state: "CLOSED", occurrences: 1 });
        e1.duplicates = { sameEpoch: 0, crossEpoch: 0 };
        epochsOf(l).push({
          ...(JSON.parse(JSON.stringify(e1)) as EpochRow),
          epoch: 2,
          observationStartMs: RECEIVED_AT + 1_000,
          state: "OPEN",
          occurrences: 1,
          firstOccurrences: 0,
          duplicates: { sameEpoch: 0, crossEpoch: 1 },
        });
        recs(l)[0]!.duplicateDetails[0]!.epoch = 2;
        callOf(l, 2).epoch = 2;
        extra?.(l);
      });
    expect(consistent(crossEpoch(), "cross epoch").checked.epochs).toBe(2);
    const cases: [string, (l: Row) => void, string[]][] = [
      [
        "counted as same-epoch",
        (l) => (epochsOf(l)[1]!.duplicates = { sameEpoch: 1, crossEpoch: 0 }),
        ["MISMATCH:LEDGER_EPOCH_TOTALS"],
      ],
      ["two open epochs", (l) => (epochsOf(l)[0]!.state = "OPEN"), ["MISMATCH:LEDGER_EPOCH_STATE"]],
      [
        "received before its epoch",
        (l) => (epochsOf(l)[1]!.observationStartMs = RECEIVED_AT + 5_000),
        ["MISMATCH:LEDGER_DUPLICATE_DETAIL"],
      ],
      [
        "ledger-wide occurrences",
        (l) => (countersOf(l).occurrences = 3),
        ["MISMATCH:LEDGER_COUNTER_TOTALS", "MISMATCH:LEDGER_CALL_TOTALS"],
      ],
      [
        "record in an epoch not yet open",
        (l) => (recs(l)[0]!.epoch = 2),
        [
          "MISMATCH:LEDGER_RECORD_EPOCH",
          // The contradicted binding leaves no matched analysis to corroborate the metadata.
          "MISSING_EVIDENCE:LEDGER_EVENT_METADATA_UNCORROBORATED",
          "MISMATCH:LEDGER_EPOCH_TOTALS",
          "MISMATCH:LEDGER_RECORD_REFERENCE",
        ],
      ],
      [
        "epochs out of order",
        (l) => (l.epochs = { status: "READ", value: [...epochsOf(l)].reverse() }),
        ["MISMATCH:LEDGER_EPOCH_ORDER", "MISMATCH:LEDGER_EPOCH_STATE"],
      ],
      [
        "first occurrence counted in the later epoch",
        (l) => {
          Object.assign(epochsOf(l)[0]!, { firstOccurrences: 0, occurrences: 0 });
          Object.assign(epochsOf(l)[1]!, { firstOccurrences: 1, occurrences: 2 });
        },
        ["MISMATCH:LEDGER_EPOCH_TOTALS"],
      ],
      [
        "cross-epoch duplicate counted in a third epoch",
        (l) => {
          Object.assign(epochsOf(l)[1]!, { state: "CLOSED", occurrences: 0 });
          epochsOf(l)[1]!.duplicates = { sameEpoch: 0, crossEpoch: 0 };
          epochsOf(l).push({
            ...(JSON.parse(JSON.stringify(epochsOf(l)[1]!)) as EpochRow),
            epoch: 3,
            observationStartMs: RECEIVED_AT + 2_000,
            state: "OPEN",
            occurrences: 1,
            duplicates: { sameEpoch: 0, crossEpoch: 1 },
          });
        },
        ["MISMATCH:LEDGER_EPOCH_TOTALS"],
      ],
    ];
    for (const [label, mutate, findings] of cases) {
      contradicted(crossEpoch(mutate), label, findings);
    }
    // More epochs than the plan allows.
    const overLimit = crossEpoch();
    reseal(overLimit, PLAN, (p) =>
      Object.assign(get(p, "plan", "limits", "ledger") as Row, { maxEpochs: 1 }),
    );
    contradicted(overLimit, "epoch limit", ["MISMATCH:LEDGER_LIMIT_EXCEEDED"]);
  });

  it("L7: truncated duplicate details never prove an absence; known contradictions stay visible", async () => {
    const { dir } = await shared;
    // Genuine truncation: two duplicates, one detail retained.
    const run = await genuineRun({
      secondDeliveries: 2,
      ledgerLimits: { ...LEDGER_LIMITS, maxDuplicateDetailsPerRecord: 1 },
    });
    const truncated = sealRun(run);
    const record = recs(readJson(truncated, LEDGER))[0]!;
    expect(record).toMatchObject({
      duplicateOccurrences: 2,
      duplicateDetailsDropped: 1,
      metadataConflict: false,
    });
    expect(record.duplicateDetails.map((d) => d.occurrence)).toEqual([2]);
    const missing = {
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:LEDGER_DUPLICATE_DETAILS_TRUNCATED"],
      coverage: { epochTotals: true, callTotals: true, duplicateDetails: false },
    };
    const tv = ledgerOf(truncated);
    expect(tv.ledger).toMatchObject(missing);
    expect(tv.v.retention.reasons).toContain("LEDGER_DUPLICATE_DETAILS_TRUNCATED");
    // A conflict flag the retained details cannot show is not provable either way.
    expect(
      ledgerOf(rewrite(truncated, (l) => (recs(l)[0]!.metadataConflict = true))).ledger,
    ).toMatchObject(missing);
    // A conflict the retained details do show must be flagged, truncated or not.
    const conflict = (l: Row) =>
      Object.assign(recs(l)[0]!.duplicateDetails[0]!, {
        notifiedSlot: SLOT + 1,
        agreement: "SLOT_CONFLICT",
      });
    contradicted(rewrite(truncated, conflict), "unflagged visible conflict", [
      "MISSING_EVIDENCE:LEDGER_DUPLICATE_DETAILS_TRUNCATED",
      "MISMATCH:LEDGER_METADATA_CONFLICT",
    ]);
    // Dropped details hidden from the count; retention below the plan's stated limit.
    contradicted(
      rewrite(truncated, (l) => (recs(l)[0]!.duplicateDetailsDropped = 0)),
      "hidden drop",
      [
        "MISMATCH:LEDGER_DUPLICATE_RETENTION",
        // Claimed complete, the one retained detail no longer covers the epoch's count.
        "MISMATCH:LEDGER_EPOCH_TOTALS",
        "MISMATCH:LEDGER_DUPLICATE_DETAIL",
      ],
    );
    contradicted(sealRun(run, LEDGER_LIMITS), "retained below limit", [
      "MISMATCH:LEDGER_DUPLICATE_RETENTION",
      "MISSING_EVIDENCE:LEDGER_DUPLICATE_DETAILS_TRUNCATED",
    ]);

    // Complete details decide the flag: a correctly flagged conflict is consistent; a flag with
    // no conflict, or a conflict with no flag, is not.
    consistent(
      rewrite(dir, (l) => {
        conflict(l);
        recs(l)[0]!.metadataConflict = true;
      }),
      "flagged conflict",
    );
    contradicted(
      rewrite(dir, (l) => (recs(l)[0]!.metadataConflict = true)),
      "flag without conflict",
      ["MISMATCH:LEDGER_METADATA_CONFLICT"],
    );
    contradicted(rewrite(dir, conflict), "conflict without flag", [
      "MISMATCH:LEDGER_METADATA_CONFLICT",
    ]);
    // The agreement recorded at receipt is recomputed from the values known then.
    contradicted(
      rewrite(dir, (l) => (recs(l)[0]!.duplicateDetails[0]!.agreement = "SLOT_CONFLICT")),
      "agreement",
      ["MISMATCH:LEDGER_DUPLICATE_AGREEMENT"],
    );
  });

  it("L8: altered counters, references and dispositions are contradictions; unavailable sections and saturation are not", async () => {
    const { dir } = await shared;
    // Semantic rewrites with digests, report and manifest kept consistent.
    const cases: [string, (l: Row) => void, string[]][] = [
      [
        "epoch occurrences",
        (l) => (epochsOf(l)[0]!.occurrences = 5),
        ["MISMATCH:LEDGER_EPOCH_TOTALS", "MISMATCH:LEDGER_COUNTER_TOTALS"],
      ],
      [
        "ledger-wide occurrences",
        (l) => (countersOf(l).occurrences = 7),
        ["MISMATCH:LEDGER_COUNTER_TOTALS", "MISMATCH:LEDGER_CALL_TOTALS"],
      ],
      [
        "first occurrences",
        (l) => (epochsOf(l)[0]!.firstOccurrences = 2),
        ["MISMATCH:LEDGER_EPOCH_TOTALS"],
      ],
      [
        "record capacity",
        (l) => (countersOf(l).recordCapacityRefused = 2),
        ["MISMATCH:LEDGER_COUNTER_TOTALS", "MISMATCH:LEDGER_CALL_TOTALS"],
      ],
      [
        "disposition with its settlement",
        (l) => setDisposition(l, "POLICY_PENDING"),
        [
          "MISMATCH:LEDGER_CLASSIFICATION",
          "MISMATCH:LEDGER_VERIFIED_METADATA",
          "MISMATCH:LEDGER_INGESTION_ACCOUNTING",
        ],
      ],
      [
        "disposition outside the enum",
        (l) => setDisposition(l, "DONE"),
        ["MISMATCH:LEDGER_RECORD_MALFORMED", "MISMATCH:ACCOUNT_SETTLEMENT_MALFORMED"],
      ],
      [
        "settlement disposition alone",
        (l) => (settlementOf(l, 1).disposition = "UNRESOLVED"),
        ["MISMATCH:LEDGER_SETTLEMENT_STATE"],
      ],
      [
        "blocking class on ingested",
        (l) => (recs(l)[0]!.blockingClass = "CANCELLED"),
        ["MISMATCH:LEDGER_CLASSIFICATION"],
      ],
      [
        "policy on ingested",
        (l) => (recs(l)[0]!.policyPending = "NO_TARGET_SWAP_POLICY_UNREVIEWED"),
        ["MISMATCH:LEDGER_CLASSIFICATION"],
      ],
      [
        "duplicate's first sequence",
        (l) => (settlementOf(l, 2).firstSequence = 9),
        ["MISMATCH:LEDGER_RECORD_REFERENCE"],
      ],
      [
        "detail occurrence",
        (l) => (recs(l)[0]!.duplicateDetails[0]!.occurrence = 9),
        ["MISMATCH:LEDGER_DUPLICATE_DETAIL", "MISMATCH:LEDGER_RECORD_REFERENCE"],
      ],
      [
        "detail receipt",
        (l) => (recs(l)[0]!.duplicateDetails[0]!.hostReceivedAtMs = RECEIVED_AT + 1),
        ["MISMATCH:LEDGER_DUPLICATE_DETAIL"],
      ],
      [
        "duplicate count",
        (l) => (recs(l)[0]!.duplicateOccurrences = 3),
        ["MISMATCH:LEDGER_DUPLICATE_RETENTION", "MISMATCH:LEDGER_EPOCH_TOTALS"],
      ],
      [
        "settlement occurrence",
        (l) => (settlementOf(l, 1).occurrence = 4),
        ["MISMATCH:LEDGER_OCCURRENCE_REFERENCE", "MISMATCH:LEDGER_DUPLICATE_DETAIL"],
      ],
      [
        "record sequence",
        (l) => {
          recs(l)[0]!.sequence = 2;
          settlementOf(l, 1).recordSequence = 2;
          settlementOf(l, 2).firstSequence = 2;
        },
        ["MISMATCH:LEDGER_RECORD_SEQUENCE"],
      ],
      [
        "verified slot",
        (l) => (recs(l)[0]!.verifiedSlot = SLOT + 1),
        [
          "MISMATCH:LEDGER_VERIFIED_METADATA",
          "MISMATCH:LEDGER_EVENT_METADATA",
          "MISMATCH:LEDGER_DUPLICATE_AGREEMENT",
          "MISMATCH:LEDGER_METADATA_CONFLICT",
        ],
      ],
      [
        "rejected settlement",
        (l) =>
          Object.assign(settlementOf(l, 2), {
            outcome: "REJECTED",
            status: null,
            occurrence: null,
            firstSequence: null,
          }),
        [
          "MISMATCH:ACCOUNT_SETTLEMENT_REJECTED",
          "MISMATCH:LEDGER_RECORD_REFERENCE",
          "MISMATCH:LEDGER_CALL_TOTALS",
        ],
      ],
    ];
    // Schemas, enums and unique identities of every recorded structure.
    const pushCopy = (l: Row, kind: string, call: number) =>
      callsOf(l).push({
        ...callsOf(l).find((c) => c.kind === kind && c.call === call)!,
      });
    cases.push(
      [
        "a class of either kind on ingested",
        (l) => (recs(l)[0]!.blockingClass = "EPOCH_CLOSED"),
        ["MISMATCH:LEDGER_CLASSIFICATION"],
      ],
      [
        "unknown fact counted incomplete",
        (l) => {
          setDisposition(l, "INGESTION_INCOMPLETE");
          Object.assign(recs(l)[0]!, {
            factKind: "OTHER_KIND",
            blockingClass: "UNRECOGNIZED_OUTCOME",
            ingestion: { ...ZERO },
          });
          settlementOf(l, 1).factKind = "OTHER_KIND";
        },
        ["MISMATCH:LEDGER_CLASSIFICATION"],
      ],
      [
        "counter not an integer",
        (l) => (countersOf(l).openEpochRefused = 0.5),
        ["MISMATCH:LEDGER_COUNTERS_MALFORMED"],
      ],
      [
        "epoch without an invalid code",
        (l) => delete epochsOf(l)[0]!.invalid.STALE_EPOCH,
        ["MISMATCH:LEDGER_EPOCH_MALFORMED"],
      ],
      [
        "record with an extra field",
        (l) => (recs(l)[0]!.note = "x"),
        ["MISMATCH:LEDGER_RECORD_MALFORMED"],
      ],
      [
        "detail agreement outside the enum",
        (l) => (recs(l)[0]!.duplicateDetails[0]!.agreement = "MAYBE"),
        ["MISMATCH:LEDGER_DUPLICATE_DETAIL_MALFORMED"],
      ],
      [
        "call outcome outside the enum",
        (l) => (callOf(l, 2).outcome = "DONE"),
        [
          "MISSING_EVIDENCE:LEDGER_EVENT_METADATA_UNCORROBORATED",
          "MISMATCH:ACCOUNT_CALL_MALFORMED",
          "MISMATCH:ACCOUNT_SETTLEMENT_ORPHANED",
        ],
      ],
      [
        "settlement for a call that threw",
        (l) => (callOf(l, 2).outcome = "THREW"),
        ["MISMATCH:ACCOUNT_SETTLEMENT_ORPHANED"],
      ],
      [
        "two calls, one number",
        (l) => pushCopy(l, "ACCOUNT_CALL", 2),
        ["MISMATCH:ACCOUNT_CALL_AMBIGUOUS", "MISMATCH:LEDGER_CALL_TOTALS"],
      ],
      [
        "two settlements, one call",
        (l) => pushCopy(l, "ACCOUNT_SETTLEMENT", 2),
        ["MISMATCH:ACCOUNT_SETTLEMENT_AMBIGUOUS"],
      ],
      [
        "two records, one signature",
        (l) =>
          recs(l).push({
            ...recs(l)[0]!,
            sequence: 2,
            duplicateOccurrences: 0,
            duplicateDetails: [],
          }),
        [
          "MISMATCH:LEDGER_RECORD_AMBIGUOUS",
          // The ambiguous binding leaves no matched analysis to corroborate either record.
          "MISSING_EVIDENCE:LEDGER_EVENT_METADATA_UNCORROBORATED",
          // A further first occurrence the epoch never counted and no call settled.
          "MISMATCH:LEDGER_EPOCH_TOTALS",
          "MISMATCH:LEDGER_RECORD_REFERENCE",
          "MISMATCH:LEDGER_CALL_TOTALS",
        ],
      ],
    );
    for (const [label, mutate, findings] of cases) {
      contradicted(rewrite(dir, mutate), label, findings);
    }

    // Sections the run could not read: missing, with the exact checks out of scope.
    const failed = { status: "READ_FAILED", code: "TEST_READ_FAILED" };
    for (const name of ["records", "epochs", "counters"]) {
      const { ledger } = ledgerOf(rewrite(dir, (l) => (l[name] = failed)));
      expect(ledger, name).toMatchObject({
        status: "MISSING_EVIDENCE",
        findings: [`MISSING_EVIDENCE:LEDGER_${name.toUpperCase()}_UNAVAILABLE`],
        coverage: {
          epochTotals: false,
          callTotals: false,
          duplicateDetails: name !== "records",
        },
      });
    }
    // Saturated counters are no longer exact: equalities are skipped, other contradictions kept.
    const saturated = (l: Row) =>
      Object.assign(countersOf(l), { saturated: true, occurrences: Number.MAX_SAFE_INTEGER });
    expect(ledgerOf(rewrite(dir, saturated)).ledger).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:LEDGER_COUNTERS_SATURATED"],
      coverage: { epochTotals: false, callTotals: false, duplicateDetails: true },
    });
    contradicted(
      rewrite(dir, (l) => {
        saturated(l);
        recs(l)[0]!.blockingClass = "CANCELLED";
      }),
      "saturated and misclassified",
      ["MISSING_EVIDENCE:LEDGER_COUNTERS_SATURATED", "MISMATCH:LEDGER_CLASSIFICATION"],
    );
    // No usable ledger limits in the plan: the limit checks alone are out of scope.
    const noLimits = copyOf(dir);
    reseal(noLimits, PLAN, (p) => ((get(p, "plan", "limits") as Row).ledger = {}));
    expect(ledgerOf(noLimits).ledger).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:LEDGER_LIMITS_UNAVAILABLE"],
      coverage: { epochTotals: true, callTotals: true, duplicateDetails: true },
    });
  });
  it("L9: a duplicate recorded after its first occurrence's RECORDED settlement saw the final state; the converse is not inferred", async () => {
    const { dir } = await shared;
    // The clean capture's order: the RECORDED settlement, then the duplicate's call.
    const l0 = readJson(dir, LEDGER);
    expect(settlementOf(l0, 1)).toMatchObject({ status: "RECORDED", ordinal: 26 });
    expect(callOf(l0, 2)).toMatchObject({ ordinal: 28 });
    // The review's reproduction: only the retained detail's receipt-time state rewritten.
    contradicted(
      rewrite(dir, (l) => {
        recs(l)[0]!.duplicateDetails[0]!.firstDispositionAtReceipt = "PENDING";
      }),
      "pending after the settlement",
      ["MISMATCH:LEDGER_DUPLICATE_CAUSALITY"],
    );
    // A call of another signature is not this duplicate's: its contradiction is reported, but
    // its order proves nothing about what the detail saw.
    contradicted(
      rewrite(dir, (l) => {
        recs(l)[0]!.duplicateDetails[0]!.firstDispositionAtReceipt = "PENDING";
        callOf(l, 2).signature = signatureOf(2);
      }),
      "another signature's call",
      ["MISMATCH:LEDGER_RECORD_REFERENCE"],
    );
    // Without the settlement's place in the order (still pending at finish), nothing is
    // inferred: only the pending settlement is reported.
    const unordered = rewrite(dir, (l) => {
      recs(l)[0]!.duplicateDetails[0]!.firstDispositionAtReceipt = "PENDING";
      l.calls = callsOf(l).filter((c) => !(c.kind === "ACCOUNT_SETTLEMENT" && c.call === 1));
    });
    reseal(unordered, REC, (r) => ((r.pending as Row).accountSettlementsPending = 1));
    expect(ledgerOf(unordered).ledger).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:LEDGER_SETTLEMENTS_PENDING"],
    });

    // The genuine held response: the duplicate's call precedes the RECORDED settlement, and its
    // detail genuinely says PENDING (consistent). Had it seen the final state instead, that is
    // consistent too: a call before the settlement proves nothing about what it saw.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const pending = sealRun(
      await genuineRun({
        responder: async (req) => {
          await held;
          return okTx(1)(req);
        },
        afterSecond: () => release(),
      }),
    );
    const l1 = readJson(pending, LEDGER);
    expect(callOf(l1, 2).ordinal as number).toBeLessThan(settlementOf(l1, 1).ordinal as number);
    expect(recs(l1)[0]!.duplicateDetails[0]!.firstDispositionAtReceipt).toBe("PENDING");
    consistent(pending, "genuine pending duplicate");
    consistent(
      rewrite(pending, (l) => {
        recs(l)[0]!.duplicateDetails[0]!.firstDispositionAtReceipt = "INGESTED";
      }),
      "final state before the settlement",
    );
  });

  it("L10: verified metadata the ledger derives from a bound swap's events is corroborated by the matched analysis", async () => {
    const { dir } = await shared;
    // The review's reproduction: only the verified block time incremented. The response says
    // BLOCK_TIME; the transaction itself still matches.
    const later = rewrite(dir, (l) => {
      const r = recs(l)[0]!;
      expect(r.verifiedBlockTimeSec).toBe(BLOCK_TIME);
      r.verifiedBlockTimeSec = BLOCK_TIME + 1;
    });
    expect(ledgerOf(later).v.rederivation.components!.transactionAnalysis).toMatchObject(
      MATCHED_SWAP,
    );
    contradicted(later, "block time", ["MISMATCH:LEDGER_EVENT_METADATA"]);
    // Without a matched analysis it cannot be corroborated, and that stays explicit...
    expect(ledgerOf(later, false).ledger).toMatchObject(UNCORROBORATED_LEDGER);
    // ...while a contradiction found independently stays visible beside it.
    contradicted(
      rewrite(dir, (l) => (recs(l)[0]!.verifiedSlot = SLOT + 1)),
      "slot, uncredentialed",
      [
        "MISMATCH:LEDGER_VERIFIED_METADATA",
        "MISSING_EVIDENCE:LEDGER_EVENT_METADATA_UNCORROBORATED",
        "MISMATCH:LEDGER_DUPLICATE_AGREEMENT",
        "MISMATCH:LEDGER_METADATA_CONFLICT",
      ],
      false,
    );
    // Incomplete ingestion of a bound swap carries the events' metadata too.
    const incomplete = (verified: Row) =>
      rewrite(dir, (l) => {
        setDisposition(l, "INGESTION_INCOMPLETE");
        Object.assign(recs(l)[0]!, {
          blockingClass: "INGEST_REJECTED",
          ingestion: { ...ZERO, status: "NONE_ACCEPTED", total: 1, rejected: 1 },
          ...verified,
        });
      });
    expect(consistent(incomplete({}), "rejected").checked).toMatchObject({
      verifiedMetadataCorroborated: 1,
    });
    contradicted(incomplete({ verifiedBlockTimeSec: BLOCK_TIME - 1 }), "rejected, other time", [
      "MISMATCH:LEDGER_EVENT_METADATA",
    ]);
    // An accounting exception keeps no verified metadata: nothing to corroborate or require.
    const exception = rewrite(dir, (l) => {
      setDisposition(l, "INGESTION_INCOMPLETE");
      Object.assign(recs(l)[0]!, {
        blockingClass: "ACCOUNTING_EXCEPTION",
        ingestion: { ...ZERO, status: "EXCEPTION", total: 1, indeterminate: 1 },
        verifiedSlot: null,
        verifiedBlockTimeSec: null,
      });
    });
    expect(consistent(exception, "exception").checked).toMatchObject({
      eventTotalsCorroborated: 1,
      verifiedMetadataCorroborated: 0,
    });
    expect(ledgerOf(exception, false).ledger).toMatchObject(CONSISTENT_LEDGER);

    // Positioned outcomes use the notification's metadata (no block time here), never the
    // response's: a genuine no-target transaction is consistent with a null verified time.
    const memo = (): Ix => ({ program: MEMO, accounts: [], data: Uint8Array.from([1]) });
    const noTarget = sealRun(
      await genuineRun({
        responder: async ({ id }) =>
          new Response(
            JSON.stringify({ jsonrpc: "2.0", id, result: txResult(signatureOf(1), [memo()]) }),
            { status: 200 },
          ),
      }),
    );
    expect(recs(readJson(noTarget, LEDGER))[0]).toMatchObject({
      disposition: "POLICY_PENDING",
      verifiedSlot: SLOT,
      verifiedBlockTimeSec: null,
    });
    expect(consistent(noTarget, "no target").checked.verifiedMetadataCorroborated).toBe(0);
    // A genuinely omitted response body: credentials supplied, nothing to corroborate with.
    const omitted = sealRun(await genuineRun({ limits: { maxExchangeBodyBytes: 64 } }));
    expect(recs(readJson(omitted, LEDGER))[0]!.disposition).toBe("INGESTED");
    expect(ledgerOf(omitted).ledger).toMatchObject(UNCORROBORATED_LEDGER);
  });
});

describe("Owner and wrapper structure (item G, partial): recorded cross-checks by phase", () => {
  type Run = Awaited<ReturnType<typeof genuineRun>>;
  type Row = Record<string, unknown>;
  const OR = CPMM_EVIDENCE_FILES.ownerReport;
  const TD = CPMM_EVIDENCE_FILES.transportDiagnostics;
  const TR = CPMM_EVIDENCE_FILES.transportRecords;
  const REC = CPMM_EVIDENCE_FILES.recording;
  const COL = CPMM_EVIDENCE_FILES.collector;
  const LEDGER = CPMM_EVIDENCE_FILES.ledger;

  /** Seals a run with the plan stating the owner limits it ran with. */
  const sealRun = (run: Run) => {
    const p = plan(run.recorderLimits, run.collectorLimits);
    const r = sealCpmmObservationEvidence(
      sealInput(
        run.snapshot,
        run.recorder,
        { plan: { ...p, limits: { ...p.limits, owner: { ...run.ownerLimits } } } },
        run.recorderLimits,
        run.collectorLimits,
      ),
    );
    if (!r.ok) throw new Error(`seal failed: ${r.code}`);
    return r.outDir;
  };
  /** Integrity holds and every fixed non-claim is kept; returns the owner/wrapper component. */
  const owOf = (dir: string) => {
    const v = verifyCpmmObservationEvidence(dir, ANALYSIS);
    expect(v.integrity, "integrity").toEqual({ ok: true, problems: [] });
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    expect(v.poolContextProvenance).toBe("SUPPLIED_UNVERIFIED");
    expect(v.acquisitionProvenance).toBe("OPEN_G3");
    expect(v.rederivation.components!.runtimeAccounting).toEqual({
      status: "RUNTIME_ACCOUNTING_NOT_REPRODUCED",
    });
    const ow = v.rederivation.components!.ownerWrapperCrossChecks;
    expectOwnerWrapperScope(ow);
    return { v, ow };
  };
  const report = (o: Row) => get(o, "report", "value") as Record<string, Row>;
  const diagnostics = (o: Row) => get(o, "diagnostics", "value") as Record<string, Row>;
  const records = (o: Row) => o.records as Row[];
  const rewrite = (dir: string, rel: string, mutate: (o: Row) => void) => {
    const d = copyOf(dir);
    reseal(d, rel, mutate);
    return d;
  };
  const contradicted = (dir: string, label: string, findings: string[]) => {
    const { ow, v } = owOf(dir);
    expect(ow.findings, label).toEqual(findings);
    expect(ow.status, label).toBe("MISMATCH");
    expect(v.rederivation.implementedComponents, label).toBe("MISMATCH");
  };
  const consistent = (dir: string, label: string) => {
    const { ow } = owOf(dir);
    expect(ow, label).toMatchObject(CONSISTENT_OWNER_WRAPPER);
    return ow;
  };
  /** A run whose socket never closes for the owner; the actual close arrives after settlement. */
  const stuckRun = () =>
    genuineRun({
      closeMode: "none",
      afterSettlement: (c) => c.emit("close", 1006, Buffer.from("")),
    });

  it("W1: the clean capture and a wrapper-only message after intake are structurally consistent, owner and wrapper kept apart", async () => {
    const { dir } = await shared;
    expect(owOf(dir).ow).toEqual({
      ...CONSISTENT_OWNER_WRAPPER,
      checked: {
        transportRecords: 33,
        wrapperObservedEvents: 9,
        ownerReceivedEvents: 9,
        wrapperOnlyEvents: 0,
        outgoingCalls: 5,
        completions: 5,
        afterSettlementRecords: 0,
      },
      settlementBoundaryOrdinal: 47,
    });
    // A message after intake stopped: the wrapper delivered it, the owner had disposed its
    // listener. Both counts stand, labelled apart.
    const after = sealRun(
      await genuineRun({ closeMode: "none", afterIntake: Buffer.from('{"late":true}') }),
    );
    const r = report(readJson(after, OR));
    const w = diagnostics(readJson(after, TD));
    expect(get(w, "messages", "delivered")).toBe(
      (get(r, "incoming", "messageEvents") as number) + 1,
    );
    const last = records(readJson(after, TR))
      .filter((x) => x.event === "message")
      .at(-1);
    expect(last).toMatchObject({
      ownerDeliveries: 0,
      delivery: "WRAPPER_ONLY_AFTER_OWNER_DISPOSAL",
    });
    expect(consistent(after, "after intake").checked.wrapperOnlyEvents).toBe(1);
    // A run without the unsubscribe acknowledgement: sent and completed locally, never
    // acknowledged; a local completion establishes nothing remote.
    const noAck = sealRun(await genuineRun({ noUnsubscribeAck: true }));
    expect(get(report(readJson(noAck, OR)), "outgoing", "unsubscribe")).toMatchObject({
      local: "COMPLETED",
      observed: "NOT_OBSERVED",
    });
    consistent(noAck, "not acknowledged");
    contradicted(
      rewrite(
        noAck,
        OR,
        (o) => ((get(report(o), "outgoing", "unsubscribe") as Row).observed = "ACKNOWLEDGED"),
      ),
      "acknowledged without its frame",
      ["MISMATCH:OWNER_OBSERVATION"],
    );
  });

  it("W2: failed cleanup stays failed: a later wrapper close is labelled after settlement and never upgrades it", async () => {
    const stuck = sealRun(await stuckRun());
    const r = report(readJson(stuck, OR));
    expect(r.cleanup).toMatchObject({
      status: "FAILED_STILL_OPEN",
      terminateAttempted: true,
      closeCode: null,
      closeObservedAtMs: null,
    });
    expect(diagnostics(readJson(stuck, TD)).close).toMatchObject({
      observed: true,
      deliveredCode: 1006,
    });
    const ow = consistent(stuck, "stuck");
    expect(ow.checked.afterSettlementRecords).toBeGreaterThan(0);
    const cleanup = (o: Row) => report(o).cleanup as Row;
    const cases: [string, (o: Row) => void, string[]][] = [
      [
        "upgraded by the later close",
        (o) =>
          Object.assign(cleanup(o), {
            status: "SETTLED",
            closeCode: 1006,
            closeObservedAtMs: report(o).settledAtMs,
          }),
        ["MISMATCH:OWNER_CLEANUP", "MISMATCH:OWNER_CLEANUP_STATUS"],
      ],
      ["the later code claimed", (o) => (cleanup(o).closeCode = 1006), ["MISMATCH:OWNER_CLEANUP"]],
      [
        "settled after terminate without a closed state",
        (o) => (cleanup(o).status = "SETTLED_AFTER_TERMINATE"),
        ["MISMATCH:OWNER_CLEANUP_STATUS"],
      ],
      [
        "terminate not attempted",
        (o) => (cleanup(o).terminateAttempted = false),
        ["MISMATCH:OWNER_CLEANUP"],
      ],
      [
        "the later close as a late owner event",
        (o) => ((get(o, "lateEvents", "value") as Row).close = 1),
        ["MISMATCH:OWNER_LATE_EVENTS"],
      ],
    ];
    for (const [label, mutate, findings] of cases)
      contradicted(rewrite(stuck, OR, mutate), label, findings);
    // A close the owner observed itself (the clean capture) must match the wrapper's.
    const { dir } = await shared;
    contradicted(
      rewrite(dir, TD, (o) => ((diagnostics(o).close as Row).deliveredCode = 1006)),
      "wrapper close code",
      ["MISMATCH:WRAPPER_CLOSE"],
    );
    contradicted(
      rewrite(dir, OR, (o) => ((report(o).cleanup as Row).closeThrew = true)),
      "close threw",
      ["MISMATCH:OWNER_CLEANUP"],
    );
  });

  it("W3: late owner events and completions are counted after the settlement boundary only", async () => {
    const { dir } = await shared;
    // Nothing after the boundary in the clean capture: claimed late events contradict it.
    for (const key of ["message", "ping", "localCompletion"]) {
      contradicted(
        rewrite(dir, OR, (o) => ((get(o, "lateEvents", "value") as Row)[key] = 1)),
        `late ${key}`,
        ["MISMATCH:OWNER_LATE_EVENTS"],
      );
    }
    // A failed disposal leaves the owner's close listener registered: the later close is then
    // a late owner event, consistently recorded and counted.
    const stuck = sealRun(await stuckRun());
    const lateOwner = copyOf(stuck);
    let disposalOrdinal = 0;
    reseal(lateOwner, TR, (o) => {
      const regs = records(o).filter((x) => x.kind === "UNREGISTER" && x.event === "close");
      const last = regs.at(-1)!;
      Object.assign(last, { outcome: "THREW", exceptionCode: "DISPOSE_FAILED" });
      disposalOrdinal = last.ordinal as number;
      const close = records(o).find((x) => x.kind === "EVENT" && x.event === "close")!;
      Object.assign(close, {
        ownerRegistrationsAtDispatch: 1,
        ownerDeliveries: 1,
        delivery: "OWNER_LISTENERS_REGISTERED",
      });
    });
    expect(disposalOrdinal).toBeGreaterThan(0);
    reseal(lateOwner, OR, (o) => {
      (report(o).transport as Row).disposeFailures = 1;
      (get(o, "lateEvents", "value") as Row).close = 1;
    });
    consistent(lateOwner, "late owner close");
    // Without the late count, or with the disposal claimed successful, it contradicts.
    contradicted(
      rewrite(lateOwner, OR, (o) => ((get(o, "lateEvents", "value") as Row).close = 0)),
      "late close uncounted",
      ["MISMATCH:OWNER_LATE_EVENTS"],
    );
    contradicted(
      rewrite(lateOwner, OR, (o) => ((report(o).transport as Row).disposeFailures = 0)),
      "dispose failure uncounted",
      ["MISMATCH:OWNER_TRANSPORT"],
    );
  });

  it("W4: cancellation is preserved as recorded and structurally consistent", async () => {
    const ac = new AbortController();
    const run = await genuineRun({ signal: ac.signal, afterSecond: () => ac.abort() });
    expect(run.report.terminal.cause).toBe("CANCELLED");
    expect(run.report.cancellation.requestedAtMs).not.toBeNull();
    const dir = sealRun(run);
    consistent(dir, "cancelled");
    contradicted(
      rewrite(dir, OR, (o) => {
        (report(o).cancellation as Row).requestedAtMs =
          (report(o).settledAtMs as unknown as number) + 1;
      }),
      "cancelled after settlement",
      ["MISMATCH:OWNER_TIMING"],
    );
  });

  it("W5: retention loss and pending work limit the comparisons; known contradictions stay visible", async () => {
    // Genuinely dropped records: missing evidence, with the affected comparisons out of scope.
    const drops: [
      Partial<CpmmObservationRecorderLimits>,
      string[],
      Partial<Record<string, boolean>>,
    ][] = [
      [
        { maxIncomingRecords: 2 },
        [
          "MISSING_EVIDENCE:TRANSPORT_RECORDS_DROPPED:incoming",
          "MISSING_EVIDENCE:RESPONSE_ORDER_UNVERIFIABLE",
        ],
        { wrapper: false, ownerIncoming: false, ownerOutgoing: true, cleanup: true },
      ],
      [
        { maxControlRecords: 2 },
        [
          "MISSING_EVIDENCE:TRANSPORT_RECORDS_DROPPED:control",
          "MISSING_EVIDENCE:SETTLEMENT_BOUNDARY_UNKNOWN",
        ],
        { wrapper: false, ownerIncoming: false, ownerOutgoing: false, cleanup: false },
      ],
    ];
    for (const [limits, findings, coverage] of drops) {
      const d = sealRun(await genuineRun({ limits }));
      const { ow } = owOf(d);
      expect(ow.status, JSON.stringify(limits)).toBe("MISSING_EVIDENCE");
      expect(ow.findings, JSON.stringify(limits)).toEqual(findings);
      expect(ow.coverage, JSON.stringify(limits)).toMatchObject(coverage);
    }
    // ...while a contradiction that needs nothing dropped is still reported beside them.
    const dropped = sealRun(await genuineRun({ limits: { maxIncomingRecords: 2 } }));
    contradicted(
      rewrite(dropped, TD, (o) => ((diagnostics(o).close as Row).deliveredCode = 1006)),
      "close code with incoming dropped",
      [
        "MISSING_EVIDENCE:TRANSPORT_RECORDS_DROPPED:incoming",
        "MISMATCH:WRAPPER_CLOSE",
        "MISSING_EVIDENCE:RESPONSE_ORDER_UNVERIFIABLE",
      ],
    );
    // Collector frame records genuinely dropped: the unsubscribe response frame is missing, never
    // a contradiction (the collector's own state still agrees).
    const frameLoss = sealRun(
      await genuineRun({ collectorLimits: { maxRetainedFrameRecords: 1 } }),
    );
    expect(owOf(frameLoss).ow).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:RESPONSE_FRAME_UNAVAILABLE"],
    });
    // Pending at finish: an owner delivery not yet credited, a call still running.
    const { dir } = await shared;
    const pending = (
      key: string,
      findings: string[],
      coverage: Partial<Record<string, boolean>>,
    ) => {
      const d = rewrite(dir, REC, (r) => ((r.pending as Row)[key] = 1));
      const { ow } = owOf(d);
      expect(ow.findings, key).toEqual(findings);
      expect(ow.coverage, key).toMatchObject(coverage);
    };
    pending(
      "dispatchesAwaitingOwnerDelivery",
      ["MISSING_EVIDENCE:OWNER_DELIVERIES_PENDING_AT_FINISH"],
      {
        wrapper: false,
        ownerIncoming: false,
        ownerOutgoing: true,
      },
    );
    pending("transportCallsInProgress", ["MISSING_EVIDENCE:TRANSPORT_CALLS_PENDING_AT_FINISH"], {
      wrapper: false,
      ownerIncoming: true,
      ownerOutgoing: false,
    });
    // Unread components: the rest is still checked.
    const failedSection = { status: "READ_FAILED", code: "TEST_READ_FAILED" };
    const noReport = rewrite(dir, OR, (o) => (o.report = failedSection));
    const { ow: nr } = owOf(noReport);
    expect(nr).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:OWNER_REPORT_UNAVAILABLE"],
      coverage: { wrapper: true, ownerIncoming: false, ownerOutgoing: false, cleanup: false },
    });
    const noDiagnostics = rewrite(dir, TD, (o) => (o.diagnostics = failedSection));
    expect(owOf(noDiagnostics).ow).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:WRAPPER_DIAGNOSTICS_UNAVAILABLE"],
      coverage: { wrapper: false, ownerIncoming: true, ownerOutgoing: true, cleanup: true },
    });
  });

  it("W6: outgoing attempts, completions and pong matches equal the decorator's records; sending never acknowledges", async () => {
    const { dir } = await shared;
    const out = (o: Row) => report(o).outgoing as Row;
    const cases: [string, string, (o: Row) => void, string[]][] = [
      [
        "subscribe failed",
        OR,
        (o) => ((out(o).subscribe as Row).local = "FAILED"),
        ["MISMATCH:OWNER_APPLICATION_ATTEMPT"],
      ],
      [
        "unsubscribe unresolved",
        OR,
        (o) => Object.assign(out(o).unsubscribe as Row, { local: "UNRESOLVED", localAtMs: null }),
        ["MISMATCH:OWNER_APPLICATION_ATTEMPT"],
      ],
      [
        "a third frame",
        OR,
        (o) => (out(o).applicationFramesReserved = 3),
        ["MISMATCH:OWNER_APPLICATION_FRAMES"],
      ],
      [
        "ping outcomes",
        OR,
        (o) => Object.assign(out(o).pings as Row, { completed: 1, unresolved: 1 }),
        ["MISMATCH:OWNER_CONTROL_ATTEMPTS"],
      ],
      [
        "pong reply threw",
        OR,
        (o) => Object.assign(out(o).pongReplies as Row, { completed: 0, threw: 1 }),
        ["MISMATCH:OWNER_CONTROL_ATTEMPTS"],
      ],
      [
        "a duplicate completion",
        OR,
        (o) => (out(o).duplicateCompletions = 1),
        ["MISMATCH:OWNER_DUPLICATE_COMPLETIONS"],
      ],
      [
        "more pongs matched",
        OR,
        (o) => (out(o).pongsMatched = 3),
        ["MISMATCH:OWNER_PONG_ACCOUNTING", "MISMATCH:OWNER_PONG_MATCHES"],
      ],
      [
        "subscribe acknowledged though the collector says not",
        COL,
        (o) => ((get(o, "epochReport", "value") as Row).subscription = "PENDING"),
        ["MISMATCH:OWNER_OBSERVATION"],
      ],
      [
        "wrapper completion failed",
        TD,
        (o) => ((diagnostics(o).completions as Row).failed = 1),
        ["MISMATCH:WRAPPER_COMPLETIONS"],
      ],
      [
        "wrapper send threw",
        TD,
        (o) => ((diagnostics(o).callsThrew as Row).send = 1),
        ["MISMATCH:WRAPPER_CALLS_THREW"],
      ],
      [
        "completion inside its call",
        TR,
        (o) => (records(o).find((x) => x.kind === "COMPLETION")!.afterCallEnded = false),
        ["MISMATCH:TRANSPORT_COMPLETION_RECORD"],
      ],
      [
        "pongs answering a later ping",
        TR,
        (o) => {
          // Payloads swapped consistently: the first pong now carries the second ping's bytes.
          const [a, b] = records(o).filter((x) => x.kind === "EVENT" && x.event === "pong");
          [a!.payload, b!.payload] = [b!.payload, a!.payload];
        },
        ["MISMATCH:OWNER_PONG_MATCHES"],
      ],
    ];
    cases.push(
      [
        "subscribe completion time missing",
        OR,
        (o) => ((out(o).subscribe as Row).localAtMs = null),
        ["MISMATCH:OWNER_APPLICATION_ATTEMPT"],
      ],
      [
        "subscribe rejected without its frame",
        OR,
        (o) => ((out(o).subscribe as Row).observed = "REJECTED"),
        ["MISMATCH:OWNER_OBSERVATION"],
      ],
      [
        "unsubscribe acknowledged before its send",
        COL,
        (o) => {
          // The two acknowledgement frames (same length) swapped: the unsubscribe's is now first.
          const frames = get(o, "frameRecords", "value") as Row[];
          const [a, d] = [frames[0]!, frames[3]!];
          [a.disposition, d.disposition] = [d.disposition, a.disposition];
        },
        ["MISMATCH:OWNER_OBSERVATION"],
      ],
      [
        "a sent subscribe claimed unattempted",
        OR,
        (o) =>
          Object.assign(out(o).subscribe as Row, {
            local: "NOT_ATTEMPTED",
            reservedAtMs: null,
            localAtMs: null,
          }),
        ["MISMATCH:OWNER_APPLICATION_FRAMES"],
      ],
      [
        "transport not started",
        OR,
        (o) => ((report(o).transport as Row).started = false),
        ["MISMATCH:OWNER_TRANSPORT"],
      ],
    );
    for (const [label, file, mutate, findings] of cases)
      contradicted(rewrite(dir, file, mutate), label, findings);
    // A failed pong reply, recorded consistently by the decorator, the wrapper and the owner.
    const failedReply = rewrite(dir, TR, (o) => {
      const reply = records(o).find((x) => x.kind === "COMPLETION" && x.method === "pong")!;
      reply.failedArgument = true;
    });
    reseal(failedReply, TD, (o) =>
      Object.assign(diagnostics(o).completions as Row, { completed: 4, failed: 1 }),
    );
    reseal(failedReply, OR, (o) =>
      Object.assign(out(o).pongReplies as Row, { completed: 0, failed: 1 }),
    );
    consistent(failedReply, "failed pong reply");
  });

  it("W7: delivery labels, counts, ordinals and times are checked against the records and the report", async () => {
    const { dir } = await shared;
    const message = (o: Row, i: number) =>
      records(o).filter((x) => x.kind === "EVENT" && x.event === "message")[i]!;
    const deadlines = (o: Row) => report(o).deadlines as Row;
    const cases: [string, string, (o: Row) => void, string[]][] = [
      [
        "wrapper delivered fewer",
        TD,
        (o) => ((diagnostics(o).messages as Row).delivered = 3),
        ["MISMATCH:WRAPPER_DELIVERY_COUNTS", "MISMATCH:OWNER_EXCEEDS_WRAPPER"],
      ],
      [
        "wrapper pongs",
        TD,
        (o) => ((diagnostics(o).control as Row).pongsDelivered = 3),
        ["MISMATCH:WRAPPER_DELIVERY_COUNTS"],
      ],
      [
        "a delivery label",
        TR,
        (o) => (message(o, 1).delivery = "WRAPPER_ONLY_NO_OWNER_LISTENER"),
        ["MISMATCH:TRANSPORT_EVENT_RECORD"],
      ],
      [
        "registrations at dispatch",
        TR,
        (o) => (message(o, 1).ownerRegistrationsAtDispatch = 2),
        ["MISMATCH:TRANSPORT_EVENT_RECORD"],
      ],
      [
        "a message relabelled wrapper-only",
        TR,
        (o) => Object.assign(message(o, 3), { ownerDeliveries: 0 }),
        [
          "MISMATCH:OWNER_MESSAGE_COUNTS",
          // The unsubscribe response's message is then no longer handed over: its order is unknown.
          "MISSING_EVIDENCE:RESPONSE_ORDER_UNVERIFIABLE",
        ],
      ],
      [
        "an event index",
        TR,
        (o) => (message(o, 1).eventIndex = 3),
        ["MISMATCH:TRANSPORT_EVENT_RECORD"],
      ],
      [
        "owner messages not accounted",
        OR,
        (o) => ((report(o).incoming as Row).messageEvents = 5),
        ["MISMATCH:OWNER_INCOMING_ACCOUNTING", "MISMATCH:OWNER_MESSAGE_COUNTS"],
      ],
      [
        "control frames not received",
        OR,
        (o) => Object.assign(report(o).incoming as Row, { pingsReceived: 2, controlFrames: 4 }),
        ["MISMATCH:OWNER_CONTROL_COUNTS"],
      ],
      [
        "deadlines out of order",
        OR,
        (o) => (deadlines(o).nominalEndMs = (deadlines(o).intakeEndMs as number) + 1),
        ["MISMATCH:OWNER_TIMING"],
      ],
      [
        "cleanup ended after settlement",
        OR,
        (o) =>
          ((report(o).cleanup as Row).endedAtMs = (report(o).settledAtMs as unknown as number) + 1),
        ["MISMATCH:OWNER_TIMING"],
      ],
      [
        "a receipt after the intake stop",
        OR,
        (o) => ((report(o).intake as Row).stoppedAtMs = RECEIVED_AT - 1),
        ["MISMATCH:OBSERVATION_TIMING"],
      ],
      [
        "an account call after settlement",
        LEDGER,
        (o) => {
          const call = (o.calls as Row[]).find((c) => c.kind === "ACCOUNT_CALL")!;
          call.ordinal = 48;
        },
        ["MISMATCH:ACCOUNT_CALL_AFTER_SETTLEMENT"],
      ],
      [
        "an account call before its notification",
        LEDGER,
        (o) => {
          const call = (o.calls as Row[]).find((c) => c.kind === "ACCOUNT_CALL")!;
          call.ordinal = 21;
        },
        ["MISMATCH:DISPATCH_ORDER"],
      ],
      [
        "wrapper delivered more",
        TD,
        (o) => ((diagnostics(o).messages as Row).delivered = 5),
        ["MISMATCH:WRAPPER_DELIVERY_COUNTS"],
      ],
      [
        "a ping event index skipped",
        TR,
        (o) => (records(o).find((x) => x.kind === "EVENT" && x.event === "ping")!.eventIndex = 2),
        ["MISMATCH:TRANSPORT_EVENT_RECORD"],
      ],
      [
        "more deliveries than registrations",
        TR,
        (o) =>
          (records(o).find((x) => x.kind === "EVENT" && x.event === "open")!.ownerDeliveries = 2),
        ["MISMATCH:TRANSPORT_EVENT_RECORD"],
      ],
      [
        "control frames after intake claimed",
        OR,
        (o) => ((report(o).intake as Row).controlFramesAfterIntake = 1),
        ["MISMATCH:OWNER_CONTROL_COUNTS"],
      ],
    ];
    for (const [label, file, mutate, findings] of cases)
      contradicted(rewrite(dir, file, mutate), label, findings);
  });

  it("W8: subscribe and unsubscribe observations equal the collector's classified responses, in both directions", async () => {
    const { dir } = await shared;
    const out = (o: Row) => report(o).outgoing as Record<string, Row>;
    const observed = (d: string) =>
      ["subscribe", "unsubscribe"].map((w) =>
        get(report(readJson(d, OR)), "outgoing", w, "observed"),
      );
    const respond = (id: number, body: Record<string, unknown>) =>
      enc({ jsonrpc: "2.0", id, ...body });
    // Controls, each faithfully recorded and consistent: valid acknowledgements; explicit
    // rejections; malformed responses (the collector's MALFORMED_MESSAGE with the response-shape
    // code), which the owner records as MALFORMED and which stay abnormal, never contradictions.
    expect(observed(dir)).toEqual(["ACKNOWLEDGED", "ACKNOWLEDGED"]);
    consistent(dir, "acknowledged");
    const runs: [string, Parameters<typeof genuineRun>[0], unknown[], string][] = [
      [
        "subscribe rejected",
        { subscribeResponse: respond(SUB_REQ, { error: { code: -32_000, message: "no" } }) },
        ["REJECTED", "NOT_OBSERVED"],
        "SUBSCRIBE_REJECTED",
      ],
      [
        "unsubscribe rejected",
        { unsubscribeResponse: respond(UNSUB_REQ, { result: false }) },
        ["ACKNOWLEDGED", "REJECTED"],
        "OBSERVATION_COMPLETED",
      ],
      [
        "subscribe malformed",
        { subscribeResponse: respond(SUB_REQ, { result: "bad" }) },
        ["MALFORMED", "NOT_OBSERVED"],
        "SUBSCRIBE_REJECTED",
      ],
      [
        "unsubscribe malformed",
        { unsubscribeResponse: respond(UNSUB_REQ, { result: "bad" }) },
        ["ACKNOWLEDGED", "MALFORMED"],
        "COLLECTION_DIRTY",
      ],
    ];
    const sealed = new Map<string, string>();
    for (const [label, options, expected, cause] of runs) {
      const d = sealRun(await genuineRun(options));
      expect(observed(d), label).toEqual(expected);
      expect(get(report(readJson(d, OR)), "terminal", "cause"), label).toBe(cause);
      const { ow, v } = owOf(d);
      expect(ow, label).toMatchObject(CONSISTENT_OWNER_WRAPPER);
      expect(v.rederivation.components!.collector.status, label).toBe("REPRODUCED");
      sealed.set(label, d);
    }
    // Contradictions: an observation erased, or recorded as something its frame does not say.
    const cases: [string, string, (o: Row) => void][] = [
      [
        "subscribe acknowledgement erased",
        dir,
        (o) => (out(o).subscribe!.observed = "NOT_OBSERVED"),
      ],
      [
        "unsubscribe acknowledgement erased",
        dir,
        (o) => (out(o).unsubscribe!.observed = "NOT_OBSERVED"),
      ],
      [
        "malformed subscribe erased",
        sealed.get("subscribe malformed")!,
        (o) => (out(o).subscribe!.observed = "NOT_OBSERVED"),
      ],
      [
        "malformed subscribe as rejected",
        sealed.get("subscribe malformed")!,
        (o) => (out(o).subscribe!.observed = "REJECTED"),
      ],
      [
        "malformed unsubscribe as acknowledged",
        sealed.get("unsubscribe malformed")!,
        (o) => (out(o).unsubscribe!.observed = "ACKNOWLEDGED"),
      ],
      [
        "rejected unsubscribe as malformed",
        sealed.get("unsubscribe rejected")!,
        (o) => (out(o).unsubscribe!.observed = "MALFORMED"),
      ],
    ];
    for (const [label, base, mutate] of cases) {
      contradicted(rewrite(base, OR, mutate), label, ["MISMATCH:OWNER_OBSERVATION"]);
    }
    // Each direction on its own, with the collector's state rewritten to agree: a recorded
    // observation its frame contradicts, and one with no frame at all.
    const agreeing = rewrite(dir, OR, (o) => (out(o).subscribe!.observed = "REJECTED"));
    reseal(
      agreeing,
      COL,
      (o) => ((get(o, "epochReport", "value") as Row).subscription = "REJECTED"),
    );
    contradicted(agreeing, "frame says acknowledged", ["MISMATCH:OWNER_OBSERVATION"]);
    const noAck = sealRun(await genuineRun({ noUnsubscribeAck: true }));
    contradicted(
      rewrite(noAck, OR, (o) => (out(o).unsubscribe!.observed = "MALFORMED")),
      "malformed without its frame",
      ["MISMATCH:OWNER_OBSERVATION"],
    );
    // Two classified responses for one request (the collector classifies one), with its state
    // unread and the owner claiming none.
    const twice = rewrite(dir, COL, (o) => {
      (get(o, "frameRecords", "value") as Row[])[1]!.disposition = "SUBSCRIBE_ACKNOWLEDGED";
      o.epochReport = { status: "READ_FAILED", code: "TEST_READ_FAILED" };
    });
    reseal(twice, OR, (o) => (out(o).subscribe!.observed = "NOT_OBSERVED"));
    expect(owOf(twice).ow.findings).toContain("MISMATCH:OWNER_OBSERVATION");
    // The peer answers the subscribe before the socket opens: acknowledged with nothing sent,
    // faithfully recorded and consistent (no send order is required for subscribe).
    const early = sealRun(await genuineRun({ subscribeBeforeOpen: true }));
    expect(get(report(readJson(early, OR)), "outgoing", "subscribe")).toMatchObject({
      local: "NOT_ATTEMPTED",
      observed: "ACKNOWLEDGED",
    });
    consistent(early, "answered before any send");
    // Frame records genuinely dropped: the unretained response frame is missing evidence, while
    // the collector's own state still contradicts an erased observation; with that state unread
    // too, the absence is only missing.
    const frameLoss = sealRun(
      await genuineRun({ collectorLimits: { maxRetainedFrameRecords: 1 } }),
    );
    contradicted(
      rewrite(frameLoss, OR, (o) => (out(o).unsubscribe!.observed = "NOT_OBSERVED")),
      "erased, frame not retained",
      ["MISMATCH:OWNER_OBSERVATION"],
    );
    const unread = rewrite(
      frameLoss,
      COL,
      (o) => (o.epochReport = { status: "READ_FAILED", code: "TEST_READ_FAILED" }),
    );
    expect(owOf(unread).ow).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:RESPONSE_FRAME_UNAVAILABLE"],
    });
  });

  it("W9: every received pong is classified, except at the owner's control-frame limit", async () => {
    const { dir } = await shared;
    const out = (o: Row) => report(o).outgoing as Row;
    expect(report(readJson(dir, OR)).incoming).toMatchObject({ pongsReceived: 2 });
    expect(out(readJson(dir, OR))).toMatchObject({ pongsMatched: 2, pongsUnmatched: 0 });
    // The review's reproduction, and one pong left out.
    contradicted(
      rewrite(dir, OR, (o) => Object.assign(out(o), { pongsMatched: 0, pongsUnmatched: 0 })),
      "pongs unaccounted",
      ["MISMATCH:OWNER_PONG_ACCOUNTING"],
    );
    contradicted(
      rewrite(dir, OR, (o) => (out(o).pongsMatched = 1)),
      "a pong left out",
      ["MISMATCH:OWNER_PONG_ACCOUNTING"],
    );
    // A matching payload counted unmatched (its pong deadline is never recorded): not inferred.
    consistent(
      rewrite(dir, OR, (o) => Object.assign(out(o), { pongsMatched: 1, pongsUnmatched: 1 })),
      "deadline not inferred",
    );
    // A genuine control-frame-limit exit: the second pong is counted, then the owner returns
    // without classifying it.
    const limited = sealRun(await genuineRun({ ownerLimits: { maxControlFrames: 1 } }));
    const r = report(readJson(limited, OR));
    expect(r.terminal).toMatchObject({ cause: "CONTROL_FRAME_LIMIT" });
    expect(r.incoming).toMatchObject({ pongsReceived: 2, controlFrames: 2 });
    expect(r.outgoing).toMatchObject({ pongsMatched: 1, pongsUnmatched: 0 });
    consistent(limited, "control-frame limit");
    contradicted(
      rewrite(limited, OR, (o) => (out(o).pongsMatched = 0)),
      "below the limit's allowance",
      ["MISMATCH:OWNER_PONG_ACCOUNTING"],
    );
    // Without the plan's limit, an unclassified pong cannot be decided: missing, not consistent.
    const noLimit = rewrite(limited, CPMM_EVIDENCE_FILES.plan, (p) => {
      delete (get(p, "plan", "limits", "owner") as Row).maxControlFrames;
    });
    expect(owOf(noLimit).ow).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:OWNER_CONTROL_LIMIT_UNAVAILABLE"],
    });
  });
});

describe("Collector replay: application sends placed by the owner's attempts (review of aaf4e47)", () => {
  type Row = Record<string, unknown>;
  const OR = CPMM_EVIDENCE_FILES.ownerReport;
  const REPLAYED = {
    status: "REPRODUCED",
    findings: [],
    handedOverMessages: 4,
    replayedFrames: 4,
    structurallyCheckedFrames: 0,
    epochReportCompared: true,
    countersCompared: true,
  };
  const seal = (run: Awaited<ReturnType<typeof genuineRun>>) => {
    const r = sealCpmmObservationEvidence(
      sealInput(run.snapshot, run.recorder, {}, run.recorderLimits, run.collectorLimits),
    );
    if (!r.ok) throw new Error(`seal failed: ${r.code}`);
    return r.outDir;
  };
  const collectorOf = (dir: string) => {
    const v = verifyCpmmObservationEvidence(dir, ANALYSIS);
    expect(v.integrity, "integrity").toEqual({ ok: true, problems: [] });
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    return v.rederivation.components!.collector;
  };
  const rewrite = (dir: string, mutate: (o: Row) => void) => {
    const d = copyOf(dir);
    reseal(d, OR, mutate);
    return d;
  };
  const subscribe = (o: Row) => get(o, "report", "value", "outgoing", "subscribe") as Row;
  const unread = (o: Row) => (o.report = { status: "READ_FAILED", code: "TEST_READ_FAILED" });

  it("O6: a subscribe answered before the socket opened replays with the unsubscribe as the only send", async () => {
    // The genuine run: acknowledged with no subscribe sent; the unsubscribe is the only send.
    const run = await genuineRun({ subscribeBeforeOpen: true });
    expect(run.report.outgoing.subscribe).toMatchObject({
      local: "NOT_ATTEMPTED",
      observed: "ACKNOWLEDGED",
    });
    expect(run.report.outgoing.applicationFramesReserved).toBe(1);
    expect(run.snapshot.outgoing.filter((r) => r.kind === "CALL")).toHaveLength(1);
    const early = seal(run);
    // Before the correction: SUBSCRIBE_FRAME (the unsubscribe compared with the subscribe frame),
    // and FRAME_RECORDS and EPOCH_REPORT (the unsubscribe never built, so its response replayed
    // as MISMATCHED_RESPONSE_ID with the unsubscribe NOT_BUILT).
    expect(collectorOf(early)).toEqual(REPLAYED);
    // Without the owner's report, the lone send is attributed by its digest: missing counts only.
    expect(collectorOf(rewrite(early, unread))).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:OWNER_COUNTS_UNAVAILABLE"],
      replayedFrames: 4,
    });
    // A subscribe claimed as sent places that send as the subscribe: its bytes contradict.
    const claimed = rewrite(early, (o) =>
      Object.assign(subscribe(o), {
        local: "COMPLETED",
        reservedAtMs: OBS_START,
        localAtMs: OBS_START,
      }),
    );
    expect(collectorOf(claimed).findings).toContain("MISMATCH:SUBSCRIBE_FRAME");

    // The normal two-send run is unchanged. Its sent subscribe claimed unattempted places the
    // first send as the unsubscribe, before any acknowledgement: the accepted collector refuses to
    // build an unsubscribe there, and the replay then diverges from the recorded frames.
    const { dir } = await shared;
    expect(collectorOf(dir)).toEqual(REPLAYED);
    const unattempted = rewrite(dir, (o) =>
      Object.assign(subscribe(o), { local: "NOT_ATTEMPTED", reservedAtMs: null, localAtMs: null }),
    );
    expect(collectorOf(unattempted).findings).toEqual([
      "MISMATCH:UNSUBSCRIBE_NOT_BUILDABLE",
      "MISMATCH:FRAME_RECORDS",
      "MISMATCH:EPOCH_REPORT",
    ]);
    expect(collectorOf(rewrite(dir, unread))).toMatchObject({
      status: "MISSING_EVIDENCE",
      findings: ["MISSING_EVIDENCE:OWNER_COUNTS_UNAVAILABLE"],
    });
    // A cancelled run still replays as recorded.
    const ac = new AbortController();
    const cancelled = await genuineRun({ signal: ac.signal, afterSecond: () => ac.abort() });
    expect(cancelled.report.terminal.cause).toBe("CANCELLED");
    expect(collectorOf(seal(cancelled))).toMatchObject({ status: "REPRODUCED", findings: [] });
  });

  it("O7: a lone send whose identity evidence is unavailable is not attributed, and replay past it is limited", async () => {
    const TR = CPMM_EVIDENCE_FILES.transportRecords;
    const COL = CPMM_EVIDENCE_FILES.collector;
    const respond = (body: Row) => enc({ jsonrpc: "2.0", id: SUB_REQ, ...body });
    const loneSend = (t: Row) => {
      const sends = (t.records as Row[]).filter((r) => r.kind === "CALL" && r.method === "send");
      expect(sends).toHaveLength(1);
      return sends[0]!.payload as Row;
    };
    const mismatches = (findings: readonly string[]) =>
      findings.filter((x) => x.startsWith("MISMATCH:"));
    let omitted: Row = {};
    const variants: [string, Row][] = [
      ["subscribe rejected", { error: { code: -32_000, message: "no" } }],
      ["subscribe malformed", { result: "bad" }],
    ];
    for (const [label, body] of variants) {
      // Identity evidence available: the lone send is the subscribe by its length and digest,
      // with the owner's report read or unread.
      const hashed = seal(await genuineRun({ subscribeResponse: respond(body) }));
      expect(collectorOf(hashed), label).toMatchObject({ status: "REPRODUCED", findings: [] });
      expect(collectorOf(rewrite(hashed, unread)), label).toMatchObject({
        status: "MISSING_EVIDENCE",
        findings: ["MISSING_EVIDENCE:OWNER_COUNTS_UNAVAILABLE"],
        epochReportCompared: true,
        countersCompared: true,
      });
      // Its bytes altered at the same length (digest kept true), unread report: its digest alone
      // proves it is not the subscribe, and no unsubscribe is buildable after a refused subscribe.
      const altered = copyOf(hashed);
      reseal(altered, TR, (t) => {
        const p = loneSend(t);
        const b = Buffer.from(String(p.stored).replace(`"id":${SUB_REQ}`, '"id":9'));
        expect(b.length).toBe(p.originalBytes);
        Object.assign(p, {
          stored: b.toString("utf8"),
          storedBytes: b.length,
          storedSha256: sha(b),
          originalBytes: b.length,
          originalSha256: sha(b),
        });
      });
      reseal(altered, OR, unread);
      expect(collectorOf(altered).findings, label).toContain("MISMATCH:UNSUBSCRIBE_NOT_BUILDABLE");

      // The review's reproduction: the subscribe is retained without its length or digest.
      const run = await genuineRun({
        subscribeResponse: respond(body),
        limits: { maxPayloadBytesPerRecord: 100 },
      });
      const dir = seal(run);
      expect(loneSend(readJson(dir, TR)), label).toMatchObject({
        payloadOmitted: "OVERSIZE_NOT_HASHED",
        originalSha256: null,
      });
      const read = collectorOf(dir);
      expect(read.findings, label).toContain("MISSING_EVIDENCE:SUBSCRIBE_FRAME_UNVERIFIABLE");
      expect(mismatches(read.findings), label).toEqual([]);
      // Report unread. Before the correction: MISMATCH:UNSUBSCRIBE_NOT_BUILDABLE (the lone send
      // taken as the unsubscribe because its digest was absent).
      const unreadDir = rewrite(dir, unread);
      const u = collectorOf(unreadDir);
      expect(u.findings, label).toEqual(
        expect.arrayContaining([
          "MISSING_EVIDENCE:OWNER_COUNTS_UNAVAILABLE",
          "MISSING_EVIDENCE:SEND_ATTRIBUTION_UNAVAILABLE",
        ]),
      );
      expect(mismatches(u.findings), label).toEqual([]);
      expect(u, label).toMatchObject({
        status: "MISSING_EVIDENCE",
        replayedFrames: 0,
        epochReportCompared: false,
        countersCompared: false,
      });
      expect(u.structurallyCheckedFrames, label).toBe(u.handedOverMessages);
      // Structural checks continue past the unattributed send: a reordered frame record and an
      // inconsistent epoch identity are still contradictions.
      const reordered = copyOf(unreadDir);
      reseal(reordered, COL, (c) => ((get(c, "frameRecords", "value") as Row[])[0]!.sequence = 2));
      expect(collectorOf(reordered).findings, label).toContain("MISMATCH:FRAME_ORDER");
      const otherId = copyOf(unreadDir);
      reseal(
        otherId,
        COL,
        (c) => ((get(c, "epochReport", "value") as Row).subscribeRequestId = SUB_REQ + 90),
      );
      expect(collectorOf(otherId).findings, label).toContain("MISMATCH:EPOCH_IDENTITY");
      // A recorded length alone that differs from the subscribe frame's still proves a different
      // frame, so the send is attributed and contradicted as before.
      const lengthOnly = copyOf(unreadDir);
      reseal(lengthOnly, TR, (t) => (loneSend(t).originalBytes = 150));
      const l = collectorOf(lengthOnly).findings;
      expect(l, label).toContain("MISMATCH:UNSUBSCRIBE_NOT_BUILDABLE");
      expect(l, label).not.toContain("MISSING_EVIDENCE:SEND_ATTRIBUTION_UNAVAILABLE");
      omitted = loneSend(readJson(dir, TR));
    }

    // With no handed-over frame after the unattributed send, the epoch report and counters are
    // still not compared: the unsubscribe answered never arrives, and the lone unsubscribe is
    // retained without its length or digest (a consistent rewrite to the recorder's oversize shape).
    const late = seal(await genuineRun({ subscribeBeforeOpen: true, noUnsubscribeAck: true }));
    expect(collectorOf(rewrite(late, unread))).toMatchObject({
      findings: ["MISSING_EVIDENCE:OWNER_COUNTS_UNAVAILABLE"],
      epochReportCompared: true,
    });
    const lateUnhashed = rewrite(late, unread);
    reseal(lateUnhashed, TR, (t) => Object.assign(loneSend(t), omitted));
    const lu = collectorOf(lateUnhashed);
    expect(lu.findings).toEqual([
      "MISSING_EVIDENCE:OWNER_COUNTS_UNAVAILABLE",
      "MISSING_EVIDENCE:SEND_ATTRIBUTION_UNAVAILABLE",
    ]);
    expect(lu).toMatchObject({ epochReportCompared: false, countersCompared: false });
    expect(lu.replayedFrames).toBe(lu.handedOverMessages);
  });
});

// ---------------------------------------------------------------------------------------------
// Evidence schema 3: acquisition-bound, v1-capable (SIMD-0385) runs
// ---------------------------------------------------------------------------------------------
//
// The v1 transaction result served below is SYNTHETIC: the legacy builder's static-only message
// given `version: 1` and the four-key `transactionConfig` Agave 318c00ca serializes. The -32015
// body is modelled on Agave's `UnsupportedTransactionVersion` error text. Neither is captured
// evidence; the sealed historical captures are not read by these tests.

describe("Evidence schema 3: acquisition-bound, v1-capable request policy", () => {
  type Run = Awaited<ReturnType<typeof genuineRun>>;
  const V1_REQUEST = { maxSupportedTransactionVersion: 1 } as const;
  /** Seal without any plan policy (the historical schema 1/2 writer path). */
  const NO_POLICY = Symbol("NO_POLICY");
  const v1TxResult = (sig: string): unknown => {
    const t = txResult(sig) as Record<string, unknown> & {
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
  const v1Responder: Responder = async ({ id }) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id, result: v1TxResult(signatureOf(1)) }), {
      status: 200,
    });
  const unsupportedVersion: Responder = async ({ id }) =>
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32015,
          message:
            'Transaction version (1) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": 1',
        },
      }),
      { status: 200 },
    );
  const inputFor = (
    run: Run,
    over: Partial<SealCpmmObservationInput> = {},
    transactionRequest: unknown = V1_REQUEST,
  ) =>
    sealInput(
      run.snapshot,
      run.recorder,
      {
        plan: {
          ...plan(run.recorderLimits, run.collectorLimits),
          ...(transactionRequest === NO_POLICY ? {} : { transactionRequest }),
        } as SealCpmmObservationInput["plan"],
        ...over,
      },
      run.recorderLimits,
      run.collectorLimits,
    );
  const sealed = (input: SealCpmmObservationInput) => {
    const r = sealCpmmObservationEvidence(input);
    if (!r.ok) throw new Error(`seal failed: ${r.code}`);
    return r.outDir;
  };
  const exchangePathOf = (dir: string) =>
    (readJson(dir, CPMM_EVIDENCE_FILES.exchangeIndex).exchanges as { path: string }[])[0]!.path;
  const txOf = (v: ReturnType<typeof verifyCpmmObservationEvidence>) =>
    v.rederivation.components!.transactionAnalysis;

  let fixture: Awaited<ReturnType<typeof createV1>> | undefined;
  async function createV1() {
    const run = await genuineRun({ maxSupportedTransactionVersion: 1, responder: v1Responder });
    const acquisition = await sealAcquisition("success", "acquisition-v1");
    const input = inputFor(run, { acquisitionDir: acquisition.outDir });
    return { run, acquisition, input, dir: sealed(input) };
  }
  const v1Bundle = async () => (fixture ??= await createV1());

  it("S3-1: a v1-capable run seals as schema 3 and verifies with its dependency and a matched v1 swap", async () => {
    const { acquisition, dir } = await v1Bundle();
    expect(CPMM_EVIDENCE_SCHEMA_POLICIES).toEqual({
      1: { acquisitionBound: false, maxSupportedTransactionVersion: 0 },
      2: { acquisitionBound: true, maxSupportedTransactionVersion: 0 },
      3: { acquisitionBound: true, maxSupportedTransactionVersion: 1 },
    });
    expect(readJson(dir, CPMM_EVIDENCE_FILES.manifest)).toMatchObject({
      evidenceSchemaVersion: CPMM_V1_CAPABLE_EVIDENCE_SCHEMA_VERSION,
    });
    expect(readJson(dir, CPMM_EVIDENCE_FILES.poolContext)).toMatchObject({
      version: 3,
      acquisition: "ACQUIRED_BOUND",
      acquisitionManifestSha256: acquisition.manifestSha256,
    });
    expect(readJson(dir, CPMM_EVIDENCE_FILES.report)).toMatchObject({
      version: 3,
      transactionRequest: V1_REQUEST,
      poolContextProvenance: "ACQUIRED_BOUND",
    });
    expect(get(readJson(dir, CPMM_EVIDENCE_FILES.plan), "plan", "transactionRequest")).toEqual(
      V1_REQUEST,
    );
    // The sealed request is the adapter's exact v1-capable body.
    const ex = readJson(dir, exchangePathOf(dir));
    const id = get(ex, "entry", "jsonRpcId") as number;
    const expected = cpmmGetTransactionRequestBody(signatureOf(1), id, 1);
    expect(get(ex, "requestBody", "originalSha256")).toBe(sha(expected));
    expect(get(ex, "requestBody", "stored")).toBe(expected);
    expect(expected).toContain('"maxSupportedTransactionVersion":1');
    const record = (
      get(readJson(dir, CPMM_EVIDENCE_FILES.ledger), "records", "value") as unknown[]
    )[0];
    expect(record).toMatchObject({ factKind: "RESOLVED_SWAPS", factCode: null });
    // Credentialed: dependency reproduced, the synthetic v1 swap decoded and matched.
    const v = verifyCpmmObservationEvidence(dir, {
      ...ANALYSIS,
      acquisitionDir: acquisition.outDir,
    });
    expect(v).toMatchObject({
      integrity: { ok: true, problems: [] },
      retention: { status: "COMPLETE" },
      poolContextProvenance: "ACQUIRED_BOUND",
      acquisitionProvenance: "ACQUIRED_BOUND",
      acquisitionBinding: { status: "REPRODUCED", findings: [] },
      rederivation: { implementedComponents: "REPRODUCED" },
    });
    expect(txOf(v)).toMatchObject(MATCHED_SWAP);
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    // Without credentials: the binding still holds and the analysis is explicitly unavailable.
    const plain = verifyCpmmObservationEvidence(dir, { acquisitionDir: acquisition.outDir });
    expect(plain).toMatchObject({
      integrity: { ok: true },
      acquisitionBinding: { status: "REPRODUCED" },
    });
    expect(txOf(plain)).toMatchObject(UNCREDENTIALED);
  });

  it("S3-2: schema 3 always verifies its acquisition dependency; nothing falls through to supplied handling", async () => {
    const { acquisition, dir } = await v1Bundle();
    for (const [options, finding] of [
      [ANALYSIS, "MISSING_EVIDENCE:ACQUISITION_DIRECTORY_NOT_SUPPLIED"],
      [{ acquisitionDir: path.join(freshRoot(), "absent") }, "MISSING_EVIDENCE:ACQUISITION:BUNDLE"],
    ] as const) {
      const v = verifyCpmmObservationEvidence(dir, options);
      expect(v).toMatchObject({
        integrity: { ok: true },
        poolContextProvenance: null,
        acquisitionProvenance: "OPEN_G3",
        acquisitionBinding: { status: "MISSING_EVIDENCE", findings: [finding] },
      });
    }
    // A different (even reproducing) dependency, and a tampered one, are mismatches.
    const other = await sealAcquisition("success", "other-acquisition-v1");
    expect(verifyCpmmObservationEvidence(dir, { acquisitionDir: other.outDir })).toMatchObject({
      integrity: { ok: true },
      poolContextProvenance: null,
      acquisitionBinding: {
        status: "MISMATCH",
        findings: ["MISMATCH:ACQUISITION_MANIFEST_DIGEST"],
      },
    });
    const corrupt = path.join(freshRoot(), path.basename(acquisition.outDir));
    cpSync(acquisition.outDir, corrupt, { recursive: true });
    const accountsPath = path.join(corrupt, "accounts.json");
    const bytes = readFileSync(accountsPath);
    bytes[1] = 0x20;
    writeFileSync(accountsPath, bytes);
    expect(verifyCpmmObservationEvidence(dir, { acquisitionDir: corrupt })).toMatchObject({
      integrity: { ok: true },
      poolContextProvenance: null,
      acquisitionBinding: {
        status: "MISMATCH",
        findings: ["MISMATCH:ACQUISITION_INTEGRITY:FILE_HASH_MISMATCH"],
      },
    });
    // Removing or relabelling the dependency reference is an integrity failure, not schema 1.
    const integrityProblems = (mutate: (d: string) => void): readonly string[] => {
      const copy = copyOf(dir);
      mutate(copy);
      const v = verifyCpmmObservationEvidence(copy, { acquisitionDir: acquisition.outDir });
      expect(v.integrity.ok).toBe(false);
      expect(v.poolContextProvenance).toBeNull();
      expect(v.acquisitionBinding).toBeUndefined();
      return v.integrity.problems;
    };
    expect(
      integrityProblems((d) =>
        reseal(d, CPMM_EVIDENCE_FILES.poolContext, (c) => delete c.acquisitionManifestSha256),
      ),
    ).toContain("POOL_CONTEXT_ACQUISITION_REFERENCE_INVALID");
    expect(
      integrityProblems((d) =>
        reseal(d, CPMM_EVIDENCE_FILES.poolContext, (c) => (c.acquisition = "SUPPLIED_UNVERIFIED")),
      ),
    ).toContain("POOL_CONTEXT_PROVENANCE_INVALID");
    expect(
      integrityProblems((d) =>
        reseal(d, CPMM_EVIDENCE_FILES.report, (r) => {
          r.poolContextProvenance = "SUPPLIED_UNVERIFIED";
          r.acquisitionProvenance = "OPEN_G3";
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        "REPORT_POOL_PROVENANCE_INVALID",
        "REPORT_ACQUISITION_PROVENANCE_INVALID",
      ]),
    );
  });

  it("S3-3: the writer refuses inconsistent request policies before any directory exists", async () => {
    const { run, acquisition } = await v1Bundle();
    const refusedWith = (input: SealCpmmObservationInput, code: string) => {
      const r = sealCpmmObservationEvidence(input);
      expect(r, code).toMatchObject({ ok: false, status: "SEAL_INPUT_INVALID", code });
      expect(existsSync(outDirOf(input.projectRoot))).toBe(false);
    };
    // Schema 3 exists only with an acquisition dependency.
    refusedWith(inputFor(run), "TRANSACTION_REQUEST_POLICY_REQUIRES_ACQUISITION");
    // The plan may state only the v1-capable policy, exactly.
    const withAcq = { acquisitionDir: acquisition.outDir };
    for (const [request, code] of [
      [{ maxSupportedTransactionVersion: 0 }, "PLAN_TRANSACTION_REQUEST_INVALID"],
      [{ maxSupportedTransactionVersion: 2 }, "PLAN_TRANSACTION_REQUEST_INVALID"],
      [{ maxSupportedTransactionVersion: "1" }, "PLAN_TRANSACTION_REQUEST_INVALID"],
      [{ maxSupportedTransactionVersion: 1, extra: 1 }, "PLAN_TRANSACTION_REQUEST_UNEXPECTED_KEY"],
      [{}, "PLAN_TRANSACTION_REQUEST_MISSING_KEY"],
      [null, "PLAN_TRANSACTION_REQUEST_NOT_PLAIN_OBJECT"],
      [[1], "PLAN_TRANSACTION_REQUEST_NOT_PLAIN_OBJECT"],
    ] as const) {
      refusedWith(inputFor(run, withAcq, request), code);
    }
    // A cap-0 run's requests cannot be sealed under the v1-capable schema.
    const cap0 = (await shared).run;
    refusedWith(inputFor(cap0, withAcq), "SNAPSHOT_EXCHANGE_REQUEST_POLICY_MISMATCH");
    // The schema-2 writer is unchanged: a cap-1 run sealed without the policy still seals, and
    // verification enforces schema 2's cap-0 request against it (never inferring the policy).
    const asSchema2 = sealed(inputFor(run, withAcq, NO_POLICY));
    expect(readJson(asSchema2, CPMM_EVIDENCE_FILES.manifest)).toMatchObject({
      evidenceSchemaVersion: 2,
    });
    const v = verifyCpmmObservationEvidence(asSchema2, { ...ANALYSIS, ...withAcq });
    expect(v).toMatchObject({
      integrity: { ok: true },
      acquisitionBinding: { status: "REPRODUCED" },
    });
    expect(txOf(v).findings).toEqual(
      expect.arrayContaining(["MISMATCH:REQUEST_BODY", "MISMATCH:FACT_MISMATCH"]),
    );
    expect(txOf(v).exchanges[0]).toMatchObject({
      decoded: { kind: "UNRESOLVED", code: "UNSUPPORTED_TRANSACTION_VERSION" },
      recorded: { factKind: "RESOLVED_SWAPS" },
      comparison: "MISMATCH",
    });
  });

  it("S3-4: manifest, report, context and plan policies must agree; unknown schemas are refused", async () => {
    const { acquisition, dir } = await v1Bundle();
    const options = { ...ANALYSIS, acquisitionDir: acquisition.outDir };
    const problemsOf = (
      base: string,
      ...edits: [string, (d: Record<string, unknown>) => void][]
    ) => {
      const copy = copyOf(base);
      for (const [file, mutate] of edits) reseal(copy, file, mutate);
      return verifyCpmmObservationEvidence(copy, options);
    };
    const M = CPMM_EVIDENCE_FILES.manifest;
    const R = CPMM_EVIDENCE_FILES.report;
    const C = CPMM_EVIDENCE_FILES.poolContext;
    const P = CPMM_EVIDENCE_FILES.plan;
    // Unknown schemas stop at the manifest.
    for (const schema of [0, 4, "3", null, 3.5, 99]) {
      const v = problemsOf(dir, [M, (m) => (m.evidenceSchemaVersion = schema)]);
      expect(v.integrity).toEqual({ ok: false, problems: ["EVIDENCE_SCHEMA_VERSION_UNSUPPORTED"] });
      expect(v.retention.status).toBe("NOT_EVALUATED");
    }
    // The manifest's schema alone changed: the documents contradict it.
    for (const schema of [1, 2]) {
      const v = problemsOf(dir, [M, (m) => (m.evidenceSchemaVersion = schema)]);
      expect(v.integrity.ok).toBe(false);
      expect(v.integrity.problems).toEqual(
        expect.arrayContaining([`FILE_VERSION_UNSUPPORTED:${C}`, `FILE_VERSION_UNSUPPORTED:${R}`]),
      );
    }
    for (const [file, problem] of [
      [C, `FILE_VERSION_UNSUPPORTED:${C}`],
      [R, `FILE_VERSION_UNSUPPORTED:${R}`],
    ] as const) {
      const v = problemsOf(dir, [file, (d) => (d.version = 2)]);
      expect(v.integrity.problems).toContain(problem);
    }
    // The plan's and the report's policy records.
    const planPolicy = (value: unknown) => (d: Record<string, unknown>) => {
      const p = d.plan as Record<string, unknown>;
      if (value === undefined) delete p.transactionRequest;
      else p.transactionRequest = value;
    };
    const reportPolicy = (value: unknown) => (d: Record<string, unknown>) => {
      if (value === undefined) delete d.transactionRequest;
      else d.transactionRequest = value;
    };
    for (const value of [
      undefined,
      { maxSupportedTransactionVersion: 0 },
      { maxSupportedTransactionVersion: "1" },
      { maxSupportedTransactionVersion: 1, extra: true },
      null,
    ]) {
      expect(problemsOf(dir, [P, planPolicy(value)]).integrity.problems).toEqual([
        "PLAN_TRANSACTION_REQUEST_POLICY_INVALID",
      ]);
      expect(problemsOf(dir, [R, reportPolicy(value)]).integrity.problems).toEqual([
        "REPORT_TRANSACTION_REQUEST_POLICY_INVALID",
      ]);
    }
    // A consistent downgrade to schema 2: integrity holds, but schema 2's cap-0 request policy is
    // enforced against the cap-1 requests (and the cap-0 decoder against the v1 response).
    const downgraded = problemsOf(
      dir,
      [C, (d) => (d.version = 2)],
      [R, (d) => ((d.version = 2), delete d.transactionRequest)],
      [P, planPolicy(undefined)],
      [M, (m) => (m.evidenceSchemaVersion = 2)],
    );
    expect(downgraded.integrity).toEqual({ ok: true, problems: [] });
    expect(downgraded.acquisitionBinding?.status).toBe("REPRODUCED");
    expect(txOf(downgraded).findings).toEqual(
      expect.arrayContaining(["MISMATCH:REQUEST_BODY", "MISMATCH:FACT_MISMATCH"]),
    );
    expect(downgraded.rederivation.implementedComponents).toBe("MISMATCH");
    // A cap-0 schema-2 bundle relabelled consistently as schema 3: its requests contradict it.
    const cap0 = await genuineRun({ responder: unsupportedVersion });
    const schema2 = sealed(inputFor(cap0, { acquisitionDir: acquisition.outDir }, NO_POLICY));
    const upgraded = problemsOf(
      schema2,
      [C, (d) => (d.version = 3)],
      [R, (d) => ((d.version = 3), (d.transactionRequest = { ...V1_REQUEST }))],
      [P, planPolicy({ ...V1_REQUEST })],
      [M, (m) => (m.evidenceSchemaVersion = 3)],
    );
    expect(upgraded.integrity).toEqual({ ok: true, problems: [] });
    expect(txOf(upgraded).findings).toContain("MISMATCH:REQUEST_BODY");
    // Policy records are never accepted on schemas 1 and 2.
    expect(problemsOf(schema2, [P, planPolicy({ ...V1_REQUEST })]).integrity.problems).toEqual([
      "PLAN_TRANSACTION_REQUEST_POLICY_INVALID",
    ]);
    expect(
      problemsOf((await shared).dir, [R, reportPolicy({ ...V1_REQUEST })]).integrity.problems,
    ).toEqual(["REPORT_TRANSACTION_REQUEST_POLICY_INVALID"]);
    // An unbound schema-1 bundle relabelled as schema 3 has no dependency: integrity fails.
    const relabelled = problemsOf(
      (await shared).dir,
      [C, (d) => (d.version = 3)],
      [R, (d) => ((d.version = 3), (d.transactionRequest = { ...V1_REQUEST }))],
      [P, planPolicy({ ...V1_REQUEST })],
      [M, (m) => (m.evidenceSchemaVersion = 3)],
    );
    expect(relabelled.integrity.ok).toBe(false);
    expect(relabelled.integrity.problems).toEqual(
      expect.arrayContaining([
        "POOL_CONTEXT_PROVENANCE_INVALID",
        "POOL_CONTEXT_ACQUISITION_REFERENCE_INVALID",
      ]),
    );
    expect(relabelled.poolContextProvenance).toBeNull();
  });

  it("S3-5: a historical-shaped schema-2 cap-0 bundle with retained -32015 errors verifies unchanged", async () => {
    const { acquisition } = await v1Bundle();
    const run = await genuineRun({ responder: unsupportedVersion });
    const dir = sealed(inputFor(run, { acquisitionDir: acquisition.outDir }, NO_POLICY));
    expect(readJson(dir, CPMM_EVIDENCE_FILES.manifest)).toMatchObject({ evidenceSchemaVersion: 2 });
    expect(get(readJson(dir, CPMM_EVIDENCE_FILES.plan), "plan", "transactionRequest")).toBe(
      undefined,
    );
    expect(readJson(dir, CPMM_EVIDENCE_FILES.report).transactionRequest).toBe(undefined);
    const ex = readJson(dir, exchangePathOf(dir));
    const id = get(ex, "entry", "jsonRpcId") as number;
    expect(get(ex, "requestBody", "stored")).toBe(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "getTransaction",
        params: [signatureOf(1), CPMM_GET_TRANSACTION_CONFIG],
      }),
    );
    const record = (
      get(readJson(dir, CPMM_EVIDENCE_FILES.ledger), "records", "value") as unknown[]
    )[0];
    expect(record).toMatchObject({ factKind: "RPC_ERROR", factCode: "JSON_RPC_ERROR" });
    // Without credentials (as for cpmm-observation-03): binding verified, no request mismatch,
    // and the analysis explicitly unavailable rather than claimed.
    const plain = verifyCpmmObservationEvidence(dir, { acquisitionDir: acquisition.outDir });
    expect(plain).toMatchObject({
      integrity: { ok: true, problems: [] },
      retention: { status: "COMPLETE" },
      poolContextProvenance: "ACQUIRED_BOUND",
      acquisitionBinding: { status: "REPRODUCED" },
    });
    expect(txOf(plain)).toMatchObject(UNCREDENTIALED);
    expect(txOf(plain).exchanges[0]).toMatchObject({
      notAnalysed: "ANALYSIS_CREDENTIALS_NOT_SUPPLIED",
      recorded: { factKind: "RPC_ERROR", factCode: "JSON_RPC_ERROR" },
      comparison: "NOT_COMPARED_ANALYSIS_UNAVAILABLE",
    });
    // With the synthetic run's credentials the retained error re-classifies and matches.
    const full = verifyCpmmObservationEvidence(dir, {
      ...ANALYSIS,
      acquisitionDir: acquisition.outDir,
    });
    expect(txOf(full)).toMatchObject({
      status: "REPRODUCED",
      findings: [],
      exchanges: [
        {
          decoded: { kind: "RPC_ERROR", code: "JSON_RPC_ERROR" },
          recorded: { factKind: "RPC_ERROR", factCode: "JSON_RPC_ERROR" },
          comparison: "MATCHED",
        },
      ],
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Evidence schema 4: history linkage (Step 7 slice 2 stage B)
// ---------------------------------------------------------------------------------------------

describe("Evidence schema 4: history linkage (stage B)", () => {
  // Stage B creates many bundles: copies made in a test are removed after it, and this block's
  // fixtures when it ends, so no single cleanup hook carries the whole temporary tree.
  let firstDir = 0;
  const removeCreated = (kind: "copy" | "any") => {
    for (const name of readdirSync(TMP)) {
      const m = /^(root|copy)-(\d+)$/.exec(name);
      if (m && (kind === "any" || m[1] === kind) && Number(m[2]) > firstDir) {
        rmSync(path.join(TMP, name), { recursive: true, force: true });
      }
    }
  };
  beforeAll(() => {
    firstDir = dirCounter;
  });
  afterEach(() => removeCreated("copy"));
  afterAll(() => removeCreated("any"));
  const V1_REQUEST = { maxSupportedTransactionVersion: 1 } as const;
  const v1TxResult = (sig: string): unknown => {
    const t = txResult(sig) as Record<string, unknown> & {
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
  const v1Responder: Responder = async ({ id }) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id, result: v1TxResult(signatureOf(1)) }), {
      status: 200,
    });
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
  // History around the observed swap: cutoff after it, the bootstrap anchor before it.
  const S_C = SLOT + 100;
  const T_C = BLOCK_TIME + 40;
  const A = { signature: syntheticSignature(77), slot: SLOT - 50, blockTime: BLOCK_TIME - 60 };
  const OLDER = { signature: syntheticSignature(78), slot: SLOT - 80, blockTime: BLOCK_TIME - 90 };
  const NEWER = { signature: syntheticSignature(79), slot: SLOT + 90, blockTime: BLOCK_TIME + 36 };
  const OBSERVED = { signature: signatureOf(1), slot: SLOT, blockTime: BLOCK_TIME };
  const BOOTSTRAP_PAGE = [A, OLDER];
  const PAGE = [NEWER, OBSERVED, A, OLDER];
  const historyRespond = (body: string): Response | null => {
    const req = JSON.parse(body) as { id: number; method: string; params: unknown[] };
    const reply = (text: string) => new Response(text, { status: 200 });
    if (req.method === "getSlot") return reply(scalarResponse(req.id, S_C));
    if (req.method === "getBlockTime") return reply(scalarResponse(req.id, T_C));
    if (req.method !== "getSignaturesForAddress") return null;
    const config = req.params[1] as Record<string, unknown>;
    return reply(pageResponse(req.id, "minContextSlot" in config ? PAGE : BOOTSTRAP_PAGE));
  };

  type Timing = "NONE" | "BEFORE_START" | "IN_WINDOW";
  /**
   * One shared session: optionally a bootstrap (inside or before the observation window), the
   * genuine v1-capable observation run, then an enumeration anchored on the bootstrap or on the
   * observation's own accounting record; the recorder finishes last.
   */
  async function linkedRun(
    bootstrap: Timing,
    anchorOf: (
      b: CpmmHistoryOperationResult | null,
      ledgerClaim: CpmmAnchorClaim,
    ) => CpmmAnchorClaim,
    foreignKeys?: "START" | "END",
    pendingQueue?: CpmmOwnerPendingQueueOptions,
  ) {
    const box: { c: CpmmWitnessedHistoryCollector | null } = { c: null };
    const e = env(
      {},
      {},
      {
        maxSupportedTransactionVersion: 1,
        deferStart: true,
        ...(pendingQueue === undefined ? {} : { pendingQueue }),
        history: {
          observe: (ev) => box.c?.onExchangeComplete(ev as PaperRequestExchangeEvidence),
          respond: historyRespond,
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
    // Another owner's exchanges of 70 distinct purposes: the recorder keeps 64 keys and counts the
    // rest as overflowed keys, while still incrementing the keys it already holds.
    const overflowKeys = () => {
      for (let i = 0; i < 70; i++) {
        e.recorder.observeExchange({
          entry: { lane: "SOLANA_RPC", owner: "FLOW", purpose: `OTHER_OWNER_${i}` },
        } as unknown as PaperRequestExchangeEvidence);
      }
    };
    let b: CpmmHistoryOperationResult | null = null;
    if (bootstrap === "IN_WINDOW") e.markStart();
    if (foreignKeys === "START") overflowKeys();
    if (bootstrap !== "NONE") b = await settle(collector.bootstrap());
    if (bootstrap !== "IN_WINDOW") e.markStart();
    // The genuine observation run (as genuineRun), v1-capable.
    const p = e.owner.run();
    e.c.open();
    await e.to(Math.max(e.clock.now, OBS_START) + 10);
    e.c.message(ackFrame());
    await flush();
    await e.to(RECEIVED_AT);
    e.script.push(v1Responder);
    e.c.message(notif(1));
    await flush();
    await e.to(RECEIVED_AT + 3_000);
    e.c.message(notif(1));
    e.c.emit("ping", Buffer.from([9, 9]));
    await flush();
    await e.to(NOMINAL_END);
    e.c.message(unsubAck());
    await flush();
    await e.to(NOMINAL_END + 10);
    const report = await p;
    const record = e.ledger.records().find((r) => r.signature === signatureOf(1))!;
    const ledgerClaim = cpmmAnchorFromLedgerRecord(record)!;
    expect(ledgerClaim).not.toBeNull();
    const en = await settle(collector.enumerate({ anchor: anchorOf(b, ledgerClaim) }));
    if (foreignKeys === "END") overflowKeys();
    const snapshot = e.finish(report);
    return { e, snapshot, report, bootstrap: b, enumeration: en, ledgerClaim };
  }
  type Linked = Awaited<ReturnType<typeof linkedRun>>;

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
  const observationInput = (run: Linked, over: Partial<SealCpmmObservationInput> = {}) =>
    sealInput(run.snapshot, run.e.recorder, {
      plan: { ...plan(), transactionRequest: V1_REQUEST } as SealCpmmObservationInput["plan"],
      ...over,
    });
  const sealedObservation = (input: SealCpmmObservationInput) => {
    const r = sealCpmmObservationEvidence(input);
    if (!r.ok) throw new Error(`observation seal failed: ${r.status} ${r.code}`);
    return r.outDir;
  };

  interface Bundles {
    run: Linked;
    acquisitionDir: string;
    bootstrap: { dir: string; manifestSha256: string } | null;
    enumeration: { dir: string; manifestSha256: string };
    observation: string;
    schema3: string;
  }
  async function bundlesFor(
    bootstrap: Timing,
    anchorOf: Parameters<typeof linkedRun>[1],
    label: string,
    foreignKeys?: "START" | "END",
    pendingQueue?: CpmmOwnerPendingQueueOptions,
  ): Promise<Bundles> {
    const acquisition = await sealAcquisition("success", `acquisition-${label}`);
    const run = await linkedRun(bootstrap, anchorOf, foreignKeys, pendingQueue);
    const b =
      run.bootstrap === null
        ? null
        : sealHistory(run.bootstrap, acquisition.outDir, `bootstrap-${label}`);
    const enumeration = sealHistory(
      run.enumeration,
      acquisition.outDir,
      `enumeration-${label}`,
      b !== null && run.enumeration.inputs?.anchor?.source === "BOOTSTRAP_PAGE"
        ? { dir: b.dir, result: run.bootstrap! }
        : undefined,
    );
    const historyDirs = {
      ...(b === null ? {} : { bootstrap: b.dir }),
      enumeration: enumeration.dir,
    };
    const basePlan = plan();
    return {
      run,
      acquisitionDir: acquisition.outDir,
      bootstrap: b,
      enumeration,
      observation: sealedObservation(
        observationInput(run, {
          acquisitionDir: acquisition.outDir,
          historyDirs,
          ...(pendingQueue === undefined
            ? {}
            : {
                plan: {
                  ...basePlan,
                  limits: { ...basePlan.limits, pendingQueue },
                  transactionRequest: V1_REQUEST,
                } as SealCpmmObservationInput["plan"],
              }),
        }),
      ),
      // The same run sealed as schema 3, only where a test compares the two.
      schema3:
        label === "both"
          ? sealedObservation(observationInput(run, { acquisitionDir: acquisition.outDir }))
          : "",
    };
  }
  const cache = new Map<string, Promise<Bundles>>();
  const once = (label: string, make: () => Promise<Bundles>) => {
    if (!cache.has(label)) cache.set(label, make());
    return cache.get(label)!;
  };
  const both = () =>
    once("both", () => bundlesFor("IN_WINDOW", (b) => b!.bootstrap!.anchor!, "both"));
  const before = () =>
    once("before", () => bundlesFor("BEFORE_START", (b) => b!.bootstrap!.anchor!, "before"));
  const ledgerAnchored = () => once("ledger", () => bundlesFor("NONE", (_b, c) => c, "ledger"));
  const wrongAnchor = (label: string, edit: (c: Record<string, unknown>) => void) =>
    once(`wrong-anchor-${label}`, () =>
      bundlesFor(
        "NONE",
        (_b, c) => {
          const claim = { ...c } as Record<string, unknown>;
          edit(claim);
          return claim as unknown as CpmmAnchorClaim;
        },
        `wrong-anchor-${label}`,
      ),
    );
  const verifyLinked = (dir: string, x: Bundles, historyDirs: Record<string, unknown>) =>
    verifyCpmmObservationEvidence(dir, {
      acquisitionDir: x.acquisitionDir,
      analysisSecrets: [...ANALYSIS.analysisSecrets],
      historyDirs: historyDirs as { bootstrap?: string; enumeration?: string },
    });
  const roleOf = (v: ReturnType<typeof verifyCpmmObservationEvidence>, role: string) =>
    v.historyLinkage!.roles.find((r) => r.role === role)!;
  const allDirs = (x: Bundles) => ({
    ...(x.bootstrap === null ? {} : { bootstrap: x.bootstrap.dir }),
    enumeration: x.enumeration.dir,
  });

  it("L01: schemas 1-3 are unchanged and never read historyDirs", async () => {
    const x = await both();
    const throwing: Record<string, unknown> = {
      acquisitionDir: x.acquisitionDir,
      analysisSecrets: [...ANALYSIS.analysisSecrets],
    };
    Object.defineProperty(throwing, "historyDirs", {
      enumerable: true,
      get() {
        throw new Error("historyDirs must not be read for schemas 1-3");
      },
    });
    // Schema 3 of the same run: exactly the base manifest keys, no links file, no linkage result.
    const plain = verifyCpmmObservationEvidence(x.schema3, {
      acquisitionDir: x.acquisitionDir,
      analysisSecrets: [...ANALYSIS.analysisSecrets],
    });
    const withDirs = verifyCpmmObservationEvidence(
      x.schema3,
      throwing as CpmmEvidenceVerificationOptions,
    );
    expect(withDirs).toEqual(plain);
    expect(plain.integrity).toEqual({ ok: true, problems: [] });
    expect(plain).not.toHaveProperty("historyLinkage");
    expect(Object.keys(readJson(x.schema3, CPMM_EVIDENCE_FILES.manifest)).sort()).toEqual([
      "componentVersions",
      "evidenceSchemaVersion",
      "files",
      "kind",
      "version",
    ]);
    expect(existsSync(path.join(x.schema3, CPMM_HISTORY_LINKS_FILE))).toBe(false);
    // Schemas 1 and 2 likewise ignore historyDirs.
    const { dir: schema1 } = await shared;
    expect(
      verifyCpmmObservationEvidence(schema1, throwing as CpmmEvidenceVerificationOptions),
    ).toEqual(
      verifyCpmmObservationEvidence(schema1, {
        acquisitionDir: x.acquisitionDir,
        analysisSecrets: [...ANALYSIS.analysisSecrets],
      }),
    );
    // The frozen schema 1-3 policy table is unchanged; schema 4 has its own policy.
    expect(CPMM_EVIDENCE_SCHEMA_POLICIES).toEqual({
      1: { acquisitionBound: false, maxSupportedTransactionVersion: 0 },
      2: { acquisitionBound: true, maxSupportedTransactionVersion: 0 },
      3: { acquisitionBound: true, maxSupportedTransactionVersion: 1 },
    });
    expect(CPMM_HISTORY_LINKED_SCHEMA_POLICY).toEqual({
      acquisitionBound: true,
      maxSupportedTransactionVersion: 1,
    });
    // A links file in a schema 3 bundle is an unknown path; a schema 3 manifest with links (or a
    // schema 4 manifest without them) is unsupported.
    const extra = copyOf(x.schema3);
    cpSync(
      path.join(x.observation, CPMM_HISTORY_LINKS_FILE),
      path.join(extra, CPMM_HISTORY_LINKS_FILE),
    );
    reseal(extra, CPMM_EVIDENCE_FILES.manifest, (m) => {
      const b = readFileSync(path.join(extra, CPMM_HISTORY_LINKS_FILE));
      (m.files as unknown[]).push({
        path: CPMM_HISTORY_LINKS_FILE,
        bytes: b.length,
        sha256: sha(b),
      });
      (m.files as { path: string }[]).sort((a, c) => (a.path < c.path ? -1 : 1));
    });
    expect(verifyCpmmObservationEvidence(extra).integrity.problems).toContain(
      `MANIFEST_PATH_UNKNOWN:${CPMM_HISTORY_LINKS_FILE}`,
    );
    const three = copyOf(x.observation);
    reseal(three, CPMM_EVIDENCE_FILES.manifest, (m) => void (m.evidenceSchemaVersion = 3));
    expect(verifyCpmmObservationEvidence(three).integrity).toEqual({
      ok: false,
      problems: ["EVIDENCE_SCHEMA_VERSION_UNSUPPORTED"],
    });
    const four = copyOf(x.schema3);
    reseal(four, CPMM_EVIDENCE_FILES.manifest, (m) => void (m.evidenceSchemaVersion = 4));
    expect(verifyCpmmObservationEvidence(four).integrity).toEqual({
      ok: false,
      problems: ["EVIDENCE_SCHEMA_VERSION_UNSUPPORTED"],
    });
  });

  it("L02: schema 4 links both roles by digest; linkage stays separate from observation results", async () => {
    const x = await both();
    const manifest = readJson(x.observation, CPMM_EVIDENCE_FILES.manifest);
    const links = [
      { role: "BOOTSTRAP", manifestSha256: x.bootstrap!.manifestSha256 },
      { role: "ENUMERATION", manifestSha256: x.enumeration.manifestSha256 },
    ];
    expect(manifest).toMatchObject({ evidenceSchemaVersion: 4, historyLinks: links });
    expect(readJson(x.observation, CPMM_HISTORY_LINKS_FILE)).toEqual({
      kind: "CPMM_OBSERVATION_HISTORY_LINKS",
      version: 1,
      links,
    });
    for (const f of [CPMM_HISTORY_LINKS_FILE, CPMM_EVIDENCE_FILES.manifest]) {
      const text = readFileSync(path.join(x.observation, f), "utf8");
      expect(text.includes(TMP) || text.includes(TMP.split(path.sep).join("/")), f).toBe(false);
    }
    expect(readJson(x.observation, CPMM_EVIDENCE_FILES.poolContext)).toMatchObject({ version: 4 });
    expect(readJson(x.observation, CPMM_EVIDENCE_FILES.report)).toMatchObject({
      version: 4,
      transactionRequest: V1_REQUEST,
    });

    const v = verifyLinked(x.observation, x, allDirs(x));
    const schema3 = verifyCpmmObservationEvidence(x.schema3, {
      acquisitionDir: x.acquisitionDir,
      analysisSecrets: [...ANALYSIS.analysisSecrets],
    });
    // Observation integrity, retention and rederivation are exactly those of the same run as schema 3.
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.retention).toEqual(schema3.retention);
    expect(v.rederivation).toEqual(schema3.rederivation);
    expect(v.acquisitionBinding).toEqual(schema3.acquisitionBinding);
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    const bootstrapSeq = x.run.bootstrap!.exchanges[0]!.entry.seq;
    const enumerationSeqs = x.run.enumeration.exchanges.map((e) => e.entry.seq);
    expect(v.historyLinkage).toEqual({
      roles: [
        {
          role: "BOOTSTRAP",
          status: "LINKED",
          findings: [],
          linkedManifestSha256: x.bootstrap!.manifestSha256,
          manifestSha256: x.bootstrap!.manifestSha256,
          overlappingSeqs: [bootstrapSeq],
          outsideSeqs: [],
          ledgerAnchor: "NOT_APPLICABLE",
          history: expect.objectContaining({
            operation: "BOOTSTRAP",
            usability: { usable: false, reasons: ["NOT_AN_ENUMERATION"] },
            bootstrapAnchor: expect.objectContaining({ status: "ESTABLISHED" }),
          }),
        },
        {
          role: "ENUMERATION",
          status: "LINKED",
          findings: [],
          linkedManifestSha256: x.enumeration.manifestSha256,
          manifestSha256: x.enumeration.manifestSha256,
          overlappingSeqs: enumerationSeqs,
          outsideSeqs: [],
          ledgerAnchor: "NOT_APPLICABLE",
          history: expect.objectContaining({
            operation: "ENUMERATION",
            usability: { usable: true, reasons: [] },
          }),
        },
      ],
      otherExchangeCounts: [
        { purpose: "CPMM_HISTORY_BOOTSTRAP_PAGE", observed: 1, linked: 1, agrees: true },
        { purpose: "CPMM_HISTORY_CUTOFF_SLOT", observed: 1, linked: 1, agrees: true },
        { purpose: "CPMM_HISTORY_CUTOFF_BLOCK_TIME", observed: 1, linked: 1, agrees: true },
        { purpose: "CPMM_HISTORY_PAGE", observed: 1, linked: 1, agrees: true },
      ],
      sessionIdentityEstablished: false,
    });
    // The enumeration's recorded bootstrap entry is never counted twice.
    expect(readJson(x.enumeration.dir, "session-ledger.json").bootstrapEntry).toMatchObject({
      seq: bootstrapSeq,
    });
  });

  it("L02: missing, altered or wrong history dependencies", async () => {
    const x = await both();
    // Missing directory: only the bootstrap is evaluated and counted.
    const onlyBootstrap = verifyLinked(x.observation, x, { bootstrap: x.bootstrap!.dir });
    expect(roleOf(onlyBootstrap, "BOOTSTRAP").status).toBe("LINKED");
    expect(roleOf(onlyBootstrap, "ENUMERATION")).toMatchObject({
      status: "MISSING_DEPENDENCY",
      findings: ["HISTORY_DIRECTORY_NOT_SUPPLIED"],
      history: null,
    });
    expect(onlyBootstrap.historyLinkage!.otherExchangeCounts.map((c) => c.purpose)).toEqual([
      "CPMM_HISTORY_BOOTSTRAP_PAGE",
    ]);
    expect(verifyLinked(x.observation, x, {}).historyLinkage!.roles.map((r) => r.status)).toEqual([
      "MISSING_DEPENDENCY",
      "MISSING_DEPENDENCY",
    ]);
    // Swapped directories: each digest mismatches; the enumeration keeps its own (now unusable) results.
    const swapped = verifyLinked(x.observation, x, {
      bootstrap: x.enumeration.dir,
      enumeration: x.bootstrap!.dir,
    });
    expect(swapped.historyLinkage!.roles.map((r) => [r.status, r.findings])).toEqual([
      ["DIGEST_MISMATCH", ["HISTORY_MANIFEST_DIGEST"]],
      ["DIGEST_MISMATCH", ["HISTORY_MANIFEST_DIGEST"]],
    ]);
    // A tampered history file under the same manifest: its own verifier fails.
    const broken = copyOf(x.enumeration.dir);
    const planFile = path.join(broken, "history-plan.json");
    const bytes = readFileSync(planFile);
    bytes[bytes.length - 2] = bytes[bytes.length - 2]! ^ 0x01;
    writeFileSync(planFile, bytes);
    const invalid = roleOf(
      verifyLinked(x.observation, x, { bootstrap: x.bootstrap!.dir, enumeration: broken }),
      "ENUMERATION",
    );
    expect(invalid).toMatchObject({
      status: "DEPENDENCY_INVALID",
      findings: ["HISTORY_INTEGRITY"],
    });
    expect(invalid.history!.integrity.ok).toBe(false);
    // The enumeration verified without its bootstrap dependency: linked, but its usability preserved as false.
    const unusable = roleOf(
      verifyLinked(x.observation, x, { enumeration: x.enumeration.dir }),
      "ENUMERATION",
    );
    expect(unusable.status).toBe("LINKED");
    expect(unusable.history!.usability.usable).toBe(false);
    // The links file must equal the manifest's links, one per role in order.
    const linksOnly = copyOf(x.observation);
    reseal(linksOnly, CPMM_HISTORY_LINKS_FILE, (d) => void (d.links as unknown[]).pop());
    expect(verifyLinked(linksOnly, x, allDirs(x)).integrity).toEqual({
      ok: false,
      problems: ["HISTORY_LINKS_MANIFEST_MISMATCH"],
    });
    const duplicateRole = copyOf(x.observation);
    const twice = [
      { role: "ENUMERATION", manifestSha256: x.enumeration.manifestSha256 },
      { role: "ENUMERATION", manifestSha256: x.enumeration.manifestSha256 },
    ];
    reseal(duplicateRole, CPMM_HISTORY_LINKS_FILE, (d) => void (d.links = twice));
    reseal(duplicateRole, CPMM_EVIDENCE_FILES.manifest, (m) => void (m.historyLinks = twice));
    expect(verifyLinked(duplicateRole, x, allDirs(x)).integrity).toEqual({
      ok: false,
      problems: ["HISTORY_LINKS_INVALID"],
    });
    // A wrong role: the links file names the enumeration's digest as the bootstrap.
    const wrongRole = copyOf(x.observation);
    const roleLinks = [{ role: "BOOTSTRAP", manifestSha256: x.enumeration.manifestSha256 }];
    reseal(wrongRole, CPMM_HISTORY_LINKS_FILE, (d) => void (d.links = roleLinks));
    reseal(wrongRole, CPMM_EVIDENCE_FILES.manifest, (m) => void (m.historyLinks = roleLinks));
    const wr = verifyLinked(wrongRole, x, { bootstrap: x.enumeration.dir });
    expect(wr.integrity.ok).toBe(true);
    expect(wr.historyLinkage!.roles).toEqual([
      expect.objectContaining({
        status: "DEPENDENCY_INVALID",
        findings: ["HISTORY_ROLE_MISMATCH"],
      }),
    ]);
    // A history bound to a different acquisition: contradicted (observation results unchanged).
    const otherAcquisition = await sealAcquisition("success", "acquisition-other-history");
    const foreign = sealHistory(x.run.enumeration, otherAcquisition.outDir, "enumeration-foreign", {
      dir: sealHistory(x.run.bootstrap!, otherAcquisition.outDir, "bootstrap-foreign").dir,
      result: x.run.bootstrap!,
    });
    const foreignLinks = [{ role: "ENUMERATION", manifestSha256: foreign.manifestSha256 }];
    const relinked = copyOf(x.observation);
    reseal(relinked, CPMM_HISTORY_LINKS_FILE, (d) => void (d.links = foreignLinks));
    reseal(relinked, CPMM_EVIDENCE_FILES.manifest, (m) => void (m.historyLinks = foreignLinks));
    const fr = roleOf(verifyLinked(relinked, x, { enumeration: foreign.dir }), "ENUMERATION");
    expect(fr.status).toBe("CONTRADICTED");
    expect(fr.findings).toContain("CONTRADICTED:ACQUISITION_DIGEST");
    // A different pool binding in the observation's plan: contradicted for every role.
    const rebound = copyOf(x.observation);
    reseal(rebound, CPMM_EVIDENCE_FILES.plan, (d) => {
      (d.plan as { binding: { candidateMint: string } }).binding.candidateMint = WSOL_MINT;
    });
    const rb = verifyLinked(rebound, x, allDirs(x));
    expect(
      rb.historyLinkage!.roles.map((r) => r.findings.includes("CONTRADICTED:BINDING")),
    ).toEqual([true, true]);
  });

  it("L02: ledger-entry and other-exchange-count contradictions; linkage never changes observation integrity", async () => {
    const x = await both();
    const enumerationSeq = x.run.enumeration.exchanges[0]!.entry.seq;
    const entryEdit = copyOf(x.observation);
    reseal(entryEdit, CPMM_EVIDENCE_FILES.sessionLedger, (d) => {
      const w = (d.window as { value: Record<string, number>[] }).value.find(
        (e) => e.seq === enumerationSeq,
      )!;
      w.dispatchedAtMs = w.dispatchedAtMs! + 1;
    });
    const ev = verifyLinked(entryEdit, x, allDirs(x));
    expect(ev.integrity.ok).toBe(true);
    expect(roleOf(ev, "ENUMERATION")).toMatchObject({
      status: "CONTRADICTED",
      findings: [`CONTRADICTED:LEDGER_ENTRY:${enumerationSeq}`],
    });
    expect(roleOf(ev, "BOOTSTRAP").status).toBe("LINKED");
    const countEdit = copyOf(x.observation);
    reseal(countEdit, CPMM_EVIDENCE_FILES.sessionLedger, (d) => {
      const k = (d.otherExchanges as { byKey: { purpose: string; count: number }[] }).byKey.find(
        (e) => e.purpose === "CPMM_HISTORY_PAGE",
      )!;
      k.count += 1;
    });
    const cv = verifyLinked(countEdit, x, allDirs(x));
    expect(cv.integrity.ok).toBe(true);
    expect(roleOf(cv, "ENUMERATION")).toMatchObject({
      status: "CONTRADICTED",
      findings: ["CONTRADICTED:OTHER_EXCHANGE_COUNT:CPMM_HISTORY_PAGE"],
    });
    expect(cv.historyLinkage!.otherExchangeCounts).toContainEqual({
      purpose: "CPMM_HISTORY_PAGE",
      observed: 2,
      linked: 1,
      agrees: false,
    });
    // An exchange still in flight in one snapshot (never seen completing by the recorder) compares
    // by its dispatch fields only, and is not counted.
    const pageSeq = x.run.enumeration.exchanges.at(-1)!.entry.seq;
    const inFlight = copyOf(x.observation);
    reseal(inFlight, CPMM_EVIDENCE_FILES.sessionLedger, (d) => {
      const w = (d.window as { value: Record<string, unknown>[] }).value.find(
        (e) => e.seq === pageSeq,
      )!;
      Object.assign(w, { completedAtMs: null, httpStatus: null, bodyComplete: false });
      const k = (d.otherExchanges as { byKey: { purpose: string; count: number }[] }).byKey.find(
        (e) => e.purpose === "CPMM_HISTORY_PAGE",
      )!;
      k.count = 0;
    });
    const fv = verifyLinked(inFlight, x, allDirs(x));
    expect(fv.integrity).toEqual({ ok: true, problems: [] });
    expect(roleOf(fv, "ENUMERATION")).toMatchObject({ status: "LINKED", findings: [] });
    expect(fv.historyLinkage!.otherExchangeCounts).toContainEqual({
      purpose: "CPMM_HISTORY_PAGE",
      observed: 0,
      linked: 0,
      agrees: true,
    });
    // Contradicted linkage leaves the observation's own results untouched.
    const plain = verifyLinked(x.observation, x, allDirs(x));
    for (const v of [ev, cv]) {
      expect(v.historyLinkage!.sessionIdentityEstablished).toBe(false);
      expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    }
    expect(cv.rederivation).toEqual(plain.rederivation);
  });

  it("L02: seqs outside the window are reported; zero overlap is NO_OVERLAP, never LINKED", async () => {
    const x = await before();
    const v = verifyLinked(x.observation, x, allDirs(x));
    const bootstrapSeq = x.run.bootstrap!.exchanges[0]!.entry.seq;
    expect(v.integrity.ok).toBe(true);
    expect(roleOf(v, "BOOTSTRAP")).toMatchObject({
      status: "NO_OVERLAP",
      findings: [`OUTSIDE_OBSERVATION_WINDOW:${bootstrapSeq}`],
      overlappingSeqs: [],
      outsideSeqs: [bootstrapSeq],
    });
    expect(roleOf(v, "ENUMERATION").status).toBe("LINKED");
    expect(v.historyLinkage!.otherExchangeCounts[0]).toEqual({
      purpose: "CPMM_HISTORY_BOOTSTRAP_PAGE",
      observed: 0,
      linked: 0,
      agrees: true,
    });
    expect(v.historyLinkage!.sessionIdentityEstablished).toBe(false);
  });

  it("L02: LEDGER_RECORD anchors are checked against the observation's accounting records", async () => {
    const x = await ledgerAnchored();
    const v = verifyLinked(x.observation, x, allDirs(x));
    expect(v.historyLinkage!.roles).toEqual([
      expect.objectContaining({
        role: "ENUMERATION",
        status: "LINKED",
        ledgerAnchor: "CONFIRMED",
        history: expect.objectContaining({ usability: { usable: true, reasons: [] } }),
      }),
    ]);
    for (const [label, edit, usable] of [
      ["sequence", (c: Record<string, unknown>) => void ((c.ledgerSequence as number) += 50), true],
      ["signature", (c: Record<string, unknown>) => void (c.signature = A.signature), false],
      ["slot", (c: Record<string, unknown>) => void ((c.slot as number) -= 1), false],
      ["block-time", (c: Record<string, unknown>) => void ((c.blockTimeSec as number) -= 1), false],
    ] as const) {
      const w = await wrongAnchor(label, edit);
      const wv = verifyLinked(w.observation, w, allDirs(w));
      const role = roleOf(wv, "ENUMERATION");
      expect(role, label).toMatchObject({
        status: "CONTRADICTED",
        ledgerAnchor: "CONTRADICTED",
        findings: ["CONTRADICTED:LEDGER_ANCHOR"],
      });
      // The history bundle's own usability is preserved as its verifier returned it.
      expect(role.history!.usability.usable, label).toBe(usable);
    }
    // Unreadable accounting records: the anchor cannot be checked, never confirmed.
    const unread = copyOf(x.observation);
    reseal(
      unread,
      CPMM_EVIDENCE_FILES.ledger,
      (d) => void (d.records = { status: "NOT_SUPPLIED" }),
    );
    const uv = verifyLinked(unread, x, allDirs(x));
    expect(uv.integrity).toEqual({ ok: true, problems: [] });
    expect(roleOf(uv, "ENUMERATION").ledgerAnchor).toBe("UNAVAILABLE");
  });

  // --- review of 8e6d940: each regression reproduced before its fix ---------------------------

  // Each rewritten copy is removed once verified, so the suite's temporary tree stays small.
  const withSession = (x: Bundles, edit: (d: Record<string, unknown>) => void) => {
    const c = copyOf(x.observation);
    try {
      reseal(c, CPMM_EVIDENCE_FILES.sessionLedger, edit);
      const v = verifyLinked(c, x, allDirs(x));
      expect(v.integrity).toEqual({ ok: true, problems: [] });
      return v;
    } finally {
      rmSync(c, { recursive: true, force: true });
    }
  };
  const windowOf = (d: Record<string, unknown>) =>
    (d.window as { value: Record<string, unknown>[] }).value;
  const byKeyOf = (d: Record<string, unknown>) =>
    (d.otherExchanges as { byKey: { purpose: string; count: number }[]; keysOverflowed: number })
      .byKey;

  it("SB1: the recorded window bounds must agree with the window before any linkage is granted", async () => {
    const x = await both();
    const session = readJson(x.observation, CPMM_EVIDENCE_FILES.sessionLedger);
    expect(session).toMatchObject({ start: 0, endLength: { status: "READ", value: 5 } });
    expect(windowOf(session).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    // The reviewed reproduction: endLength 4 while the window holds seq 5.
    const shorter = withSession(x, (d) => void ((d.endLength as { value: number }).value = 4));
    for (const role of ["BOOTSTRAP", "ENUMERATION"]) {
      expect(roleOf(shorter, role).status, role).toBe("CONTRADICTED");
      expect(roleOf(shorter, role).findings, role).toContain(
        "CONTRADICTED:OBSERVATION_WINDOW:SEQUENCE_UNEXPECTED:5",
      );
      expect(roleOf(shorter, role).overlappingSeqs, role).toEqual([]);
    }
    // A longer end, a missing seq, impossible bounds and unavailable bounds.
    const longer = withSession(x, (d) => void ((d.endLength as { value: number }).value = 6));
    expect(roleOf(longer, "ENUMERATION").findings).toContain(
      "CONTRADICTED:OBSERVATION_WINDOW:SEQUENCE_MISSING:6",
    );
    const missing = withSession(x, (d) => {
      (d.window as { value: unknown[] }).value = windowOf(d).filter((e) => e.seq !== 3);
    });
    expect(roleOf(missing, "BOOTSTRAP").findings).toContain(
      "CONTRADICTED:OBSERVATION_WINDOW:SEQUENCE_MISSING:3",
    );
    const impossible = withSession(x, (d) => void (d.start = 6));
    expect(roleOf(impossible, "BOOTSTRAP")).toMatchObject({
      status: "CONTRADICTED",
      findings: ["CONTRADICTED:OBSERVATION_WINDOW:BOUNDS_IMPOSSIBLE"],
    });
    const unavailable = withSession(
      x,
      (d) => void (d.endLength = { status: "READ_FAILED", code: "THREW" }),
    );
    for (const role of ["BOOTSTRAP", "ENUMERATION"]) {
      expect(roleOf(unavailable, role)).toMatchObject({
        status: "OBSERVATION_WINDOW_UNAVAILABLE",
        findings: ["OBSERVATION_WINDOW_UNAVAILABLE:END_LENGTH"],
        overlappingSeqs: [],
      });
    }
    expect(unavailable.historyLinkage!.otherExchangeCounts).toEqual([]);
    // Linkage findings never reach observation integrity, retention or rederivation.
    const plain = verifyLinked(x.observation, x, allDirs(x));
    expect(shorter.retention).toEqual(plain.retention);
    expect(shorter.rederivation).toEqual(plain.rederivation);
    // Legitimate outside-window and NO_OVERLAP evidence is unchanged.
    const y = await before();
    expect(roleOf(verifyLinked(y.observation, y, allDirs(y)), "BOOTSTRAP").status).toBe(
      "NO_OVERLAP",
    );
  });

  it("SB2: facts established in both snapshots are compared even while one is in flight", async () => {
    const x = await both();
    const pageSeq = x.run.enumeration.exchanges.at(-1)!.entry.seq;
    expect(x.run.enumeration.exchanges.at(-1)!.entry.httpStatus).toBe(200);
    const inFlight = (fields: Record<string, unknown>) =>
      withSession(x, (d) => {
        Object.assign(
          windowOf(d).find((e) => e.seq === pageSeq)!,
          { completedAtMs: null, bodyComplete: false },
          fields,
        );
        byKeyOf(d).find((k) => k.purpose === "CPMM_HISTORY_PAGE")!.count = 0;
      });
    // The reviewed reproduction: HTTP 503 recorded for the dispatch the history saw answer 200.
    const contradicted = inFlight({ httpStatus: 503 });
    expect(roleOf(contradicted, "ENUMERATION")).toMatchObject({
      status: "CONTRADICTED",
      findings: [`CONTRADICTED:LEDGER_ENTRY:${pageSeq}`],
    });
    const errored = inFlight({ httpStatus: null, error: "REQUEST_TIMED_OUT" });
    expect(roleOf(errored, "ENUMERATION").status).toBe("CONTRADICTED");
    // Controls: still unknown, or the same status already known, before a later completion.
    for (const known of [null, 200]) {
      expect(roleOf(inFlight({ httpStatus: known }), "ENUMERATION"), String(known)).toMatchObject({
        status: "LINKED",
        findings: [],
      });
    }
  });

  it("SB2b: an in-flight history entry's established facts are compared with a settled observation entry", async () => {
    const x = await both();
    const pageSeq = x.run.enumeration.exchanges.at(-1)!.entry.seq;
    // A history bundle rewritten consistently (stage A digests updated) so that its page entry is
    // still in flight with a known status, then linked by its new digest.
    const rewriteHistory = (status: number | null) => {
      const dir = copyOf(x.enumeration.dir);
      const file = (rel: string) => path.join(dir, ...rel.split("/"));
      const write = (rel: string, doc: unknown) =>
        writeFileSync(file(rel), `${JSON.stringify(doc, null, 2)}\n`);
      const ledger = readJson(dir, "session-ledger.json");
      const owned = (ledger.owned as Record<string, unknown>[]).find((e) => e.seq === pageSeq)!;
      Object.assign(owned, { completedAtMs: null, httpStatus: status, bodyComplete: false });
      write("session-ledger.json", ledger);
      const entryOf = (rel: string) => {
        const b = readFileSync(file(rel));
        return { path: rel, bytes: b.length, sha256: sha(b) };
      };
      const report = readJson(dir, "report.json");
      report.files = (report.files as { path: string }[]).map((f) => entryOf(f.path));
      write("report.json", report);
      const manifest = readJson(dir, "history-manifest.json");
      manifest.files = (manifest.files as { path: string }[]).map((f) => entryOf(f.path));
      write("history-manifest.json", manifest);
      const digest = sha(readFileSync(file("history-manifest.json")));
      const observation = copyOf(x.observation);
      const links = [
        { role: "BOOTSTRAP", manifestSha256: x.bootstrap!.manifestSha256 },
        { role: "ENUMERATION", manifestSha256: digest },
      ];
      reseal(observation, CPMM_HISTORY_LINKS_FILE, (d) => void (d.links = links));
      reseal(observation, CPMM_EVIDENCE_FILES.manifest, (m) => void (m.historyLinks = links));
      const v = verifyLinked(observation, x, { bootstrap: x.bootstrap!.dir, enumeration: dir });
      expect(v.integrity).toEqual({ ok: true, problems: [] });
      const role = roleOf(v, "ENUMERATION");
      expect(role.history!.integrity.ok).toBe(true);
      rmSync(dir, { recursive: true, force: true });
      rmSync(observation, { recursive: true, force: true });
      return role;
    };
    expect(rewriteHistory(503)).toMatchObject({
      status: "CONTRADICTED",
      findings: [`CONTRADICTED:LEDGER_ENTRY:${pageSeq}`],
    });
    // Control: the same status already known, completing later in the observation's snapshot.
    expect(rewriteHistory(200)).toMatchObject({ status: "LINKED", findings: [] });
  });

  it("SB3: retained counts are still checked when the recorder's keys overflowed", async () => {
    const x = await both();
    // The reviewed reproduction: overflow plus a retained count that disagrees.
    const overflowed = withSession(x, (d) => {
      (d.otherExchanges as { keysOverflowed: number }).keysOverflowed = 1;
      byKeyOf(d).find((k) => k.purpose === "CPMM_HISTORY_PAGE")!.count = 2;
    });
    expect(roleOf(overflowed, "ENUMERATION")).toMatchObject({
      status: "CONTRADICTED",
      findings: ["CONTRADICTED:OTHER_EXCHANGE_COUNT:CPMM_HISTORY_PAGE"],
    });
    expect(overflowed.historyLinkage!.otherExchangeCounts).toContainEqual({
      purpose: "CPMM_HISTORY_PAGE",
      observed: 2,
      linked: 1,
      agrees: false,
    });
    // Overflow with every retained count agreeing: linked, every count compared.
    const agreeing = withSession(x, (d) => {
      (d.otherExchanges as { keysOverflowed: number }).keysOverflowed = 1;
    });
    expect(agreeing.historyLinkage!.roles.map((r) => r.status)).toEqual(["LINKED", "LINKED"]);
    expect(agreeing.historyLinkage!.otherExchangeCounts.every((c) => c.agrees === true)).toBe(true);
    // An absent key under overflow is unavailable (never assumed zero); without overflow it is zero.
    const absent = (overflow: number) =>
      withSession(x, (d) => {
        (d.otherExchanges as { keysOverflowed: number }).keysOverflowed = overflow;
        (d.otherExchanges as { byKey: unknown[] }).byKey = byKeyOf(d).filter(
          (k) => k.purpose !== "CPMM_HISTORY_PAGE",
        );
      });
    const unavailable = absent(1);
    expect(roleOf(unavailable, "ENUMERATION")).toMatchObject({
      status: "LINKED",
      findings: ["OTHER_EXCHANGE_COUNT_UNAVAILABLE:CPMM_HISTORY_PAGE"],
    });
    expect(unavailable.historyLinkage!.otherExchangeCounts).toContainEqual({
      purpose: "CPMM_HISTORY_PAGE",
      observed: null,
      linked: 1,
      agrees: null,
    });
    expect(roleOf(absent(0), "ENUMERATION").findings).toEqual([
      "CONTRADICTED:OTHER_EXCHANGE_COUNT:CPMM_HISTORY_PAGE",
    ]);
    // An unreadable overflow counter: no count is compared, and that is said explicitly.
    const malformed = withSession(x, (d) => {
      (d.otherExchanges as { keysOverflowed: unknown }).keysOverflowed = "many";
    });
    expect(malformed.historyLinkage!.otherExchangeCounts).toEqual([]);
    for (const role of ["BOOTSTRAP", "ENUMERATION"]) {
      expect(roleOf(malformed, role)).toMatchObject({
        status: "LINKED",
        findings: ["OTHER_EXCHANGE_COUNTS_UNAVAILABLE"],
      });
    }
  });

  it("SB3 controls: genuine recorder overflow with and without the history keys retained", async () => {
    // Overflow after the history keys were retained: they keep counting and are compared.
    const late = await once("overflow-end", () =>
      bundlesFor("IN_WINDOW", (b) => b!.bootstrap!.anchor!, "overflow-end", "END"),
    );
    const lateSession = readJson(late.observation, CPMM_EVIDENCE_FILES.sessionLedger);
    expect(get(lateSession, "otherExchanges", "keysOverflowed")).toBeGreaterThan(0);
    const lv = verifyLinked(late.observation, late, allDirs(late));
    expect(lv.historyLinkage!.roles.map((r) => [r.status, r.findings])).toEqual([
      ["LINKED", []],
      ["LINKED", []],
    ]);
    expect(lv.historyLinkage!.otherExchangeCounts.map((c) => c.agrees)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    // Overflow before any history exchange: their keys were never retained, so unavailable.
    const early = await once("overflow-start", () =>
      bundlesFor("IN_WINDOW", (b) => b!.bootstrap!.anchor!, "overflow-start", "START"),
    );
    const ev = verifyLinked(early.observation, early, allDirs(early));
    expect(ev.historyLinkage!.roles.map((r) => r.status)).toEqual(["LINKED", "LINKED"]);
    expect(roleOf(ev, "ENUMERATION").findings).toEqual([
      "OTHER_EXCHANGE_COUNT_UNAVAILABLE:CPMM_HISTORY_CUTOFF_SLOT",
      "OTHER_EXCHANGE_COUNT_UNAVAILABLE:CPMM_HISTORY_CUTOFF_BLOCK_TIME",
      "OTHER_EXCHANGE_COUNT_UNAVAILABLE:CPMM_HISTORY_PAGE",
    ]);
    expect(ev.historyLinkage!.otherExchangeCounts.every((c) => c.observed === null)).toBe(true);
  });

  it("L03: seal-time refusals write nothing", async () => {
    const x = await both();
    const attempt = (over: Partial<SealCpmmObservationInput>) => {
      const root = freshRoot();
      const r = sealCpmmObservationEvidence(
        observationInput(x.run, { projectRoot: root, acquisitionDir: x.acquisitionDir, ...over }),
      );
      expect(readdirSync(root)).toEqual([]);
      return r;
    };
    expect(attempt({ historyDirs: { bootstrap: x.enumeration.dir } })).toMatchObject({
      status: "SEAL_REFUSED",
      code: "HISTORY_LINK:ROLE_MISMATCH:BOOTSTRAP",
    });
    const brokenDir = copyOf(x.enumeration.dir);
    writeFileSync(path.join(brokenDir, "extra.json"), "{}");
    expect(attempt({ historyDirs: { enumeration: brokenDir } })).toMatchObject({
      status: "SEAL_REFUSED",
      code: "HISTORY_LINK:INTEGRITY:ENUMERATION",
    });
    const otherAcquisition = await sealAcquisition("success", "acquisition-l03");
    const foreign = sealHistory(x.run.bootstrap!, otherAcquisition.outDir, "bootstrap-l03");
    expect(attempt({ historyDirs: { bootstrap: foreign.dir } })).toMatchObject({
      status: "SEAL_REFUSED",
      code: "HISTORY_LINK:ACQUISITION_DIGEST:BOOTSTRAP",
    });
    expect(attempt({ historyDirs: {} })).toMatchObject({
      status: "SEAL_INPUT_INVALID",
      code: "HISTORY_LINKS_EMPTY",
    });
    expect(attempt({ historyDirs: { enumeration: "relative/dir" } })).toMatchObject({
      status: "SEAL_INPUT_INVALID",
      code: "HISTORY_DIRECTORY_INVALID",
    });
    expect(
      attempt({
        historyDirs: { enumeration: x.enumeration.dir },
        plan: plan() as SealCpmmObservationInput["plan"],
      }),
    ).toMatchObject({ status: "SEAL_INPUT_INVALID", code: "HISTORY_LINKS_REQUIRE_V1_ACQUISITION" });
    const { acquisitionDir: _a, ...noAcquisition } = observationInput(x.run, {
      historyDirs: { enumeration: x.enumeration.dir },
    });
    void _a;
    const root = freshRoot();
    expect(sealCpmmObservationEvidence({ ...noAcquisition, projectRoot: root })).toMatchObject({
      status: "SEAL_INPUT_INVALID",
      code: "TRANSACTION_REQUEST_POLICY_REQUIRES_ACQUISITION",
    });
    expect(readdirSync(root)).toEqual([]);
  });

  it("L03: the stage A linkage helper returns frozen fields from the same verified inspection", async () => {
    const x = await both();
    const view = readCpmmHistoryEvidenceForLinkage(x.enumeration.dir, {
      acquisitionDir: x.acquisitionDir,
      bootstrapDir: x.bootstrap!.dir,
    });
    expect(view.verification).toEqual(
      verifyCpmmHistoryEvidence(x.enumeration.dir, {
        acquisitionDir: x.acquisitionDir,
        bootstrapDir: x.bootstrap!.dir,
      }),
    );
    expect(view.linkage).toMatchObject({
      operation: "ENUMERATION",
      manifestSha256: x.enumeration.manifestSha256,
      anchorStatus: "VALID",
      owned: JSON.parse(JSON.stringify(x.run.enumeration.ledger!.entries)),
    });
    expect(Object.isFrozen(view.linkage)).toBe(true);
    expect(Object.isFrozen(view.linkage!.owned[0])).toBe(true);
    const broken = copyOf(x.enumeration.dir);
    writeFileSync(path.join(broken, "extra.json"), "{}");
    expect(readCpmmHistoryEvidenceForLinkage(broken).linkage).toBeNull();
  });

  it("L04: schema 5 supports optional historyDirs linkage alongside ownerQueue", async () => {
    const pq: CpmmOwnerPendingQueueOptions = {
      maxQueuedResolutions: 3,
      maxQueueWaitMs: 20_000,
      maxRetainedTransitions: 64,
    };
    const x = await once("schema5-linked", () =>
      bundlesFor("NONE", (_b, c) => c, "schema5-linked", undefined, pq),
    );
    expect(readJson(x.observation, CPMM_EVIDENCE_FILES.manifest)).toMatchObject({
      evidenceSchemaVersion: 5,
    });
    const v = verifyLinked(x.observation, x, allDirs(x));
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.retention).toEqual({ status: "COMPLETE", reasons: [] });
    expect(v.rederivation.components!.ownerQueue).toMatchObject({
      status: "STRUCTURALLY_CONSISTENT",
      queueProofAvailable: true,
      frontierComplete: true,
    });
    expect(roleOf(v, "ENUMERATION").status).toBe("LINKED");
    expect(roleOf(v, "ENUMERATION").ledgerAnchor).toBe("CONFIRMED");
  });
});

describe("Stage B: Schema 5 queue evidence verification (Q1-Q4)", () => {
  interface QueueRunOpts {
    label: string;
    arrivals?: number;
    arrivalSignatures?: readonly number[];
    maxOutstanding?: number;
    adapterMaxTracked?: number;
    pendingQueue?: CpmmOwnerPendingQueueOptions;
    maxRetainedUnprocessed?: number;
    mode?:
      | "drain"
      | "timeout_delay"
      | "throw"
      | "reject"
      | "ownership"
      | "ownership_mixed"
      | "cancel";
    stallFirstUntilMs?: number;
  }

  async function buildQueueBundle(opts: QueueRunOpts) {
    const pq = opts.pendingQueue ?? {
      maxQueuedResolutions: 8,
      maxQueueWaitMs: 20_000,
      maxRetainedTransitions: 128,
    };
    const maxOutstanding = opts.maxOutstanding ?? 1;
    const maxRetainedUnprocessed = opts.maxRetainedUnprocessed ?? pq.maxQueuedResolutions + 1;
    const ownerOverrides: Partial<CpmmConnectionOwnerLimits> = {
      maxOutstandingResolutions: maxOutstanding,
      maxRetainedUnprocessed,
      drainMs: 30_000,
    };
    const acq = await sealAcquisition("success", `acq-${opts.label}`);
    let releaseFirst: (() => void) | null = null;
    let acqReq = 0;
    const abortCtrl = opts.mode === "cancel" ? new AbortController() : undefined;

    const e = env(undefined, undefined, {
      maxSupportedTransactionVersion: 1,
      ownerLimits: ownerOverrides,
      pendingQueue: pq,
      ...(opts.adapterMaxTracked === undefined
        ? {}
        : { adapterLimits: { maxTrackedSignatures: opts.adapterMaxTracked } }),
      ...(abortCtrl === undefined ? {} : { signal: abortCtrl.signal }),
      wrapLedger:
        opts.mode === "throw" || opts.mode === "reject"
          ? (inner) => {
              let calls = 0;
              const origAccount = inner.account.bind(inner);
              (inner as unknown as { account: typeof inner.account }).account = (
                envelope,
                gate,
              ) => {
                calls++;
                if (calls === 2) {
                  if (opts.mode === "throw") throw new Error("SYNTHETIC_SYNC_THROW");
                  return Promise.reject(new Error("SYNTHETIC_PROMISE_REJECT"));
                }
                return origAccount(envelope, gate);
              };
              return inner;
            }
          : undefined,
    });

    const p = e.owner.run();
    e.c.open();
    await e.to(OBS_START + 10);
    e.c.message(ackFrame());
    await flush();

    const sigs =
      opts.arrivalSignatures ?? Array.from({ length: opts.arrivals ?? 3 }, (_, idx) => idx + 1);
    const seenSig = new Set<number>();
    for (let i = 0; i < sigs.length; i++) {
      const sigNum = sigs[i]!;
      const needsScript =
        !seenSig.has(sigNum) &&
        (opts.adapterMaxTracked === undefined || seenSig.size < opts.adapterMaxTracked);
      seenSig.add(sigNum);
      if (needsScript) {
        e.script.push(async ({ id }) => {
          const idx = ++acqReq;
          const mode = opts.mode ?? "drain";
          if (idx === 1 && mode !== "drain") {
            await new Promise<void>((res) => {
              releaseFirst = res;
            });
          } else if (idx === 1 && opts.stallFirstUntilMs !== undefined) {
            await new Promise<void>((res) => e.timers.setTimeout(res, opts.stallFirstUntilMs!));
          } else {
            await new Promise<void>((res) => e.timers.setTimeout(res, 100));
          }
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id, result: txResult(signatureOf(sigNum)) }),
            { status: 200 },
          );
        });
      }
      await e.to(RECEIVED_AT + i * 10);
      e.c.message(notif(sigNum));
      await flush();
    }

    if (opts.mode === "ownership" || opts.mode === "ownership_mixed") {
      e.ledger.openEpoch({ epoch: 2, observationStartMs: e.clock.now });
      if (opts.mode === "ownership_mixed") {
        await e.to(RECEIVED_AT + sigs.length * 10);
        e.c.message(notif(sigs.length + 1));
      } else {
        e.c.emit("ping", Buffer.from([1]));
      }
      await flush();
      (releaseFirst as (() => void) | null)?.();
      await e.to(NOMINAL_END + 40_000);
    } else if (opts.mode === "cancel") {
      abortCtrl!.abort();
      await flush();
      (releaseFirst as (() => void) | null)?.();
      await e.to(NOMINAL_END + 40_000);
    } else if (opts.mode === "timeout_delay") {
      // Simulate delayed timer delivery: jump clock 500ms beyond queued expiry, then wake advancing.
      const delayedAt = RECEIVED_AT + 10 + pq.maxQueueWaitMs + 500;
      e.clock.now = delayedAt;
      await e.to(delayedAt + 1);
      (releaseFirst as (() => void) | null)?.();
      await e.to(NOMINAL_END + 40_000);
    } else if (opts.mode === "throw" || opts.mode === "reject") {
      (releaseFirst as (() => void) | null)?.();
      await e.to(NOMINAL_END);
      e.c.message(unsubAck());
      await flush();
      await e.to(NOMINAL_END + 40_000);
    } else {
      await e.to(NOMINAL_END);
      e.c.message(unsubAck());
      await flush();
      await e.to(NOMINAL_END + 40_000);
    }

    const report = await p;
    const snapshot = e.finish(report);
    const pObj = plan();
    const sealed = sealCpmmObservationEvidence(
      sealInput(snapshot, e.recorder, {
        acquisitionDir: acq.outDir,
        plan: {
          ...pObj,
          limits: {
            ...pObj.limits,
            owner: { ...OWNER_LIMITS, ...ownerOverrides },
            pendingQueue: pq,
          },
          transactionRequest: { maxSupportedTransactionVersion: 1 },
        } as SealCpmmObservationInput["plan"],
      }),
    );
    if (!sealed.ok) throw new Error(`schema 5 seal failed: ${sealed.status} ${sealed.code}`);
    return { dir: sealed.outDir, acqDir: acq.outDir, report };
  }

  const verify5 = (dir: string, acqDir: string) =>
    verifyCpmmObservationEvidence(dir, {
      acquisitionDir: acqDir,
      analysisSecrets: [...ANALYSIS.analysisSecrets],
    });

  it("Q1: schema 5 verifies queued burst runs cleanly; schemas 1-4 omit ownerQueue and reject queue metadata", async () => {
    expect(CPMM_QUEUE_CAPABLE_EVIDENCE_SCHEMA_VERSION).toBe(5);
    expect(CPMM_QUEUE_CAPABLE_SCHEMA_POLICY).toEqual({
      acquisitionBound: true,
      maxSupportedTransactionVersion: 1,
    });
    const b = await buildQueueBundle({ label: "q1-clean", arrivals: 3, stallFirstUntilMs: 250 });
    const manifest = readJson(b.dir, CPMM_EVIDENCE_FILES.manifest);
    expect(manifest.evidenceSchemaVersion).toBe(5);
    const v = verify5(b.dir, b.acqDir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.retention).toEqual({ status: "COMPLETE", reasons: [] });
    expect(v.flags).toEqual(CPMM_EVIDENCE_FALSE_FLAGS);
    expect(v.rederivation.implementedComponents).toBe("REPRODUCED");
    expect(v.rederivation.components!.ownerQueue).toMatchObject({
      status: "STRUCTURALLY_CONSISTENT",
      scope: "RECORDED_OWNER_QUEUE_STRUCTURE_ONLY",
      ownerReplayed: false,
      queueProofAvailable: true,
      frontierComplete: true,
      findings: [],
      checked: {
        dispatches: 3,
        settlements: 3,
        abandoned: 0,
        ledgerCallsCompared: 3,
      },
      coverage: {
        ownerReportAvailable: true,
        transitionsComplete: true,
        unprocessedComplete: true,
        collectorNotificationsComplete: true,
        ledgerCallsComplete: true,
        timing: true,
      },
    });

    // Historical schema 1 bundle omits ownerQueue and rejects schema 5 queue fields on integrity.
    const { dir: s1Dir } = await shared;
    const v1 = verifyCpmmObservationEvidence(s1Dir, ANALYSIS);
    expect("ownerQueue" in v1.rederivation.components!).toBe(false);
    const s1WithQueue = copyOf(s1Dir);
    reseal(s1WithQueue, CPMM_EVIDENCE_FILES.ownerReport, (d) => {
      (
        (d.report as Record<string, unknown>).value as Record<string, unknown> & {
          handoff: Record<string, unknown>;
        }
      ).handoff.queue = { enabled: true };
    });
    expect(verifyCpmmObservationEvidence(s1WithQueue).integrity.problems).toContain(
      "OWNER_QUEUE_UNEXPECTED",
    );
    const s1WithPlanQueue = copyOf(s1Dir);
    reseal(s1WithPlanQueue, CPMM_EVIDENCE_FILES.plan, (d) => {
      ((d.plan as Record<string, unknown>).limits as Record<string, unknown>).pendingQueue = {
        maxQueuedResolutions: 8,
        maxQueueWaitMs: 20_000,
        maxRetainedTransitions: 64,
      };
    });
    expect(verifyCpmmObservationEvidence(s1WithPlanQueue).integrity.problems).toContain(
      "PLAN_PENDING_QUEUE_POLICY_INVALID",
    );
  });

  it("Q2: queue tampering surfaces explicit MISMATCH findings across FIFO, deadlines, identity, totals, and ledger cross-checks", async () => {
    const base = await buildQueueBundle({ label: "q2-base", arrivals: 3, stallFirstUntilMs: 250 });

    const expectQueueMismatch = (
      mutateReport: (q: Record<string, unknown>, reportVal: Record<string, unknown>) => void,
      expectedFinding: string,
    ) => {
      const c = copyOf(base.dir);
      reseal(c, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
        const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
        const handoff = rv.handoff as Record<string, unknown>;
        mutateReport(handoff.queue as Record<string, unknown>, rv);
      });
      const v = verify5(c, base.acqDir);
      expect(v.integrity).toEqual({ ok: true, problems: [] });
      const oq = v.rederivation.components!.ownerQueue as CpmmOwnerQueueStructuralCheck;
      expect(oq.status, expectedFinding).toBe("MISMATCH");
      expect(oq.queueProofAvailable, expectedFinding).toBe(false);
      expect(oq.findings, expectedFinding).toContain(expectedFinding);
      expect(v.rederivation.implementedComponents).toBe("MISMATCH");
    };

    // 1. FIFO overtaking: dequeue 2nd queued item before 1st queued item.
    expectQueueMismatch((q) => {
      const ts = q.transitions as Record<string, unknown>[];
      const deq = ts.filter((t) => t.kind === "DEQUEUED_ACCOUNT_START");
      const [first, second] = [deq[0]!, deq[1]!];
      for (const k of [
        "frameSequence",
        "notificationSequence",
        "signature",
        "slot",
        "receivedAtMs",
      ] as const) {
        const tmp = first[k];
        first[k] = second[k];
        second[k] = tmp;
      }
    }, "MISMATCH:QUEUE_FIFO_ORDER");

    // 2. Altered original receivedAtMs on a queued transition.
    expectQueueMismatch((q) => {
      const ts = q.transitions as Record<string, unknown>[];
      ts[0]!.receivedAtMs = (ts[0]!.receivedAtMs as number) + 1;
    }, "MISMATCH:QUEUE_NOTIFICATION_IDENTITY");

    // 3. Modified expiresAtMs on DEQUEUED_ACCOUNT_START.
    expectQueueMismatch((q) => {
      const ts = q.transitions as Record<string, unknown>[];
      const d = ts.find((t) => t.kind === "DEQUEUED_ACCOUNT_START")!;
      d.expiresAtMs = (d.expiresAtMs as number) + 1;
    }, "MISMATCH:QUEUE_IMMUTABLE_DEADLINE");

    // 4. Dequeued after deadline (atMs >= expiresAtMs).
    expectQueueMismatch((q) => {
      const ts = q.transitions as Record<string, unknown>[];
      const d = ts.find((t) => t.kind === "DEQUEUED_ACCOUNT_START")!;
      const exp = d.expiresAtMs as number;
      d.atMs = exp;
      d.waitMs = exp - (d.queuedAtMs as number);
    }, "MISMATCH:QUEUE_DISPATCH_AFTER_EXPIRY");

    // 5. Altered signature in transition -> caught against collector + ledger.
    expectQueueMismatch((q) => {
      const ts = q.transitions as Record<string, unknown>[];
      ts[0]!.signature = signatureOf(99);
    }, "MISMATCH:QUEUE_NOTIFICATION_IDENTITY");

    // 6. Miscounted queue totals (dequeued incremented without updating conservation).
    expectQueueMismatch((q) => {
      q.dequeued = (q.dequeued as number) + 1;
    }, "MISMATCH:QUEUE_CONSERVATION");

    // 7. Claiming frontierComplete: true when CLOCK_INVALID uncertainty is present.
    expectQueueMismatch((_q, rv) => {
      rv.uncertainties = ["CLOCK_INVALID"];
    }, "MISMATCH:QUEUE_FRONTIER_COMPLETENESS");

    // 8. Ledger call contradiction (mutated ledger.calls outcome).
    const cLedger = copyOf(base.dir);
    reseal(cLedger, CPMM_EVIDENCE_FILES.ledger, (doc) => {
      (doc.calls as Record<string, unknown>[]).find((c) => c.kind === "ACCOUNT_CALL")!.outcome =
        "THREW";
    });
    const vLedger = verify5(cLedger, base.acqDir);
    expect(vLedger.rederivation.components!.ownerQueue!.findings).toContain(
      "MISMATCH:QUEUE_LEDGER_OUTCOME",
    );

    // 9. Premature QUEUE_TIMEOUT abandonment claim (atMs < expiresAtMs).
    const tRun = await buildQueueBundle({
      label: "q2-timeout",
      arrivals: 2,
      maxOutstanding: 1,
      pendingQueue: { maxQueuedResolutions: 4, maxQueueWaitMs: 2_000, maxRetainedTransitions: 64 },
      mode: "timeout_delay",
    });
    const cPremature = copyOf(tRun.dir);
    reseal(cPremature, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      const ts = q.transitions as Record<string, unknown>[];
      const ab = ts.find((t) => t.kind === "ABANDONED" && t.reason === "QUEUE_TIMEOUT")!;
      ab.atMs = (ab.expiresAtMs as number) - 1;
      ab.waitMs = (ab.atMs as number) - (ab.queuedAtMs as number);
    });
    expect(
      verify5(cPremature, tRun.acqDir).rederivation.components!.ownerQueue!.findings,
    ).toContain("MISMATCH:QUEUE_ABANDON_BEFORE_EXPIRY");

    // 10. Tampered plan.limits.pendingQueue fails integrity (PLAN_PENDING_QUEUE_POLICY_INVALID).
    const cPlan = copyOf(base.dir);
    reseal(cPlan, CPMM_EVIDENCE_FILES.plan, (doc) => {
      ((doc.plan as Record<string, unknown>).limits as Record<string, unknown>).owner = {
        ...OWNER_LIMITS,
        maxOutstandingResolutions: 1,
        maxRetainedUnprocessed: 2, // < maxQueuedResolutions (8) + 1
      };
    });
    expect(verify5(cPlan, base.acqDir).integrity.problems).toContain(
      "PLAN_PENDING_QUEUE_POLICY_INVALID",
    );
  });

  it("Q3: ACCOUNT_THREW, ACCOUNT_REJECTED, and delayed QUEUE_TIMEOUT retain failures cleanly under schema 5", async () => {
    for (const mode of ["throw", "reject", "timeout_delay"] as const) {
      const b = await buildQueueBundle({
        label: `q3-${mode}`,
        arrivals: mode === "timeout_delay" ? 2 : 3,
        maxOutstanding: 1,
        pendingQueue: {
          maxQueuedResolutions: 4,
          maxQueueWaitMs: 2_000,
          maxRetainedTransitions: 64,
        },
        mode,
      });
      const v = verify5(b.dir, b.acqDir);
      expect(v.integrity, mode).toEqual({ ok: true, problems: [] });
      expect(v.rederivation.components!.ownerQueue, mode).toMatchObject({
        status: "STRUCTURALLY_CONSISTENT",
        queueProofAvailable: true,
        frontierComplete: true,
        findings: [],
      });
      if (mode === "throw") {
        expect(b.report.handoff.accountThrew).toBe(1);
      } else if (mode === "reject") {
        expect(b.report.handoff.accountRejected).toBe(1);
      } else {
        expect(b.report.handoff.queue!.unprocessed.queueTimeout).toBe(1);
        expect(b.report.handoff.queue!.maxWaitMsObserved).toBeGreaterThanOrEqual(2_000);
      }
    }
  });

  it("Q4: truncated transitions yield INCOMPLETE retention and unavailable queue proof, while surfacing prefix MISMATCHes", async () => {
    const b = await buildQueueBundle({
      label: "q4-truncated",
      arrivals: 3,
      maxOutstanding: 1,
      pendingQueue: { maxQueuedResolutions: 8, maxQueueWaitMs: 20_000, maxRetainedTransitions: 3 },
      stallFirstUntilMs: 250,
    });
    expect(b.report.handoff.queue!.transitionsDropped).toBeGreaterThan(0);
    expect(b.report.handoff.queue!.transitionsComplete).toBe(false);
    expect(b.report.handoff.queue!.frontierComplete).toBe(false);

    const v = verify5(b.dir, b.acqDir);
    expect(v.integrity).toEqual({ ok: true, problems: [] });
    expect(v.retention.status).toBe("INCOMPLETE");
    expect(v.retention.reasons).toContain("OWNER_QUEUE_TRANSITIONS_TRUNCATED");
    expect(v.rederivation.components!.ownerQueue).toMatchObject({
      status: "MISSING_EVIDENCE",
      queueProofAvailable: false,
      frontierComplete: false,
      coverage: {
        ownerReportAvailable: true,
        transitionsComplete: false,
      },
    });
    expect(v.rederivation.components!.ownerQueue!.findings).toContain(
      "MISSING_EVIDENCE:QUEUE_TRANSITIONS_TRUNCATED",
    );

    // Tampering inside the retained prefix MUST still be reported as MISMATCH.
    const c = copyOf(b.dir);
    reseal(c, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      (q.transitions as Record<string, unknown>[])[0]!.signature = signatureOf(99);
    });
    const vm = verify5(c, b.acqDir);
    expect(vm.integrity).toEqual({ ok: true, problems: [] });
    expect(vm.rederivation.components!.ownerQueue!.status).toBe("MISMATCH");
    expect(vm.rederivation.components!.ownerQueue!.findings).toContain(
      "MISMATCH:QUEUE_NOTIFICATION_IDENTITY",
    );
  });

  it("Q5 (REVIEW): genuine ownership loss with queued notifications is MISSING_EVIDENCE, not contradictory", async () => {
    const b = await buildQueueBundle({ label: "review-own", arrivals: 3, mode: "ownership" });
    expect(b.report.terminal.cause).toBe("EPOCH_OWNERSHIP_LOST");
    expect(b.report.handoff.unprocessed.ownershipLost).toBe(2);
    const v = verify5(b.dir, b.acqDir);
    expect(v.integrity.ok).toBe(true);
    expect(v.rederivation.components!.ownerQueue).toMatchObject({
      status: "MISSING_EVIDENCE",
      queueProofAvailable: false,
      frontierComplete: false,
    });
    expect(v.rederivation.components!.ownerQueue!.findings).not.toContain(
      "MISMATCH:QUEUE_ENVELOPE_CONSERVATION",
    );
    expect(v.rederivation.components!.ownerQueue!.findings).not.toContain(
      "MISMATCH:QUEUE_CONSERVATION",
    );
  });

  it("Q6 (REVIEW): transition times cannot precede the notifications they claim to process", async () => {
    const b = await buildQueueBundle({
      label: "review-time",
      arrivals: 3,
      stallFirstUntilMs: 250,
    });
    const c = copyOf(b.dir);
    reseal(c, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      for (const t of q.transitions as Record<string, unknown>[]) {
        t.atMs = (t.atMs as number) - 100_000;
        if (t.queuedAtMs !== null) t.queuedAtMs = (t.queuedAtMs as number) - 100_000;
        if (t.expiresAtMs !== null) t.expiresAtMs = (t.expiresAtMs as number) - 100_000;
      }
    });
    const v = verify5(c, b.acqDir);
    expect(v.integrity.ok).toBe(true);
    expect(v.rederivation.components!.ownerQueue!.status).toBe("MISMATCH");
    expect(v.rederivation.implementedComponents).toBe("MISMATCH");
  });

  it("Q7 (REVIEW): a claimed completion cannot precede its retained HTTP response", async () => {
    const b = await buildQueueBundle({
      label: "review-settle-time",
      arrivals: 1,
      stallFirstUntilMs: 250,
    });
    const baseline = verify5(b.dir, b.acqDir);
    expect(baseline.rederivation.implementedComponents).toBe("REPRODUCED");
    const c = copyOf(b.dir);
    let claimed = 0;
    reseal(c, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      const t = (q.transitions as Record<string, unknown>[]).find(
        (x) => x.kind === "ACCOUNT_SETTLED",
      )!;
      t.atMs = t.receivedAtMs;
      claimed = t.atMs as number;
    });
    const index = readJson(c, CPMM_EVIDENCE_FILES.exchangeIndex) as {
      exchanges: { path: string }[];
    };
    const ex = readJson(c, index.exchanges[0]!.path) as { entry: { completedAtMs: number } };
    expect(ex.entry.completedAtMs).toBeGreaterThan(claimed);
    const v = verify5(c, b.acqDir);
    expect(v.integrity.ok).toBe(true);
    expect(v.rederivation.components!.ownerQueue!.status).toBe("MISMATCH");
    expect(v.rederivation.implementedComponents).toBe("MISMATCH");
  });

  it("Q8: chronology controls preserve duplicates settling before first HTTP completion, cancellations, and no-HTTP outcomes", async () => {
    // 1. Legitimate duplicate settles BEFORE the first occurrence's stalled HTTP exchange completes.
    const dup = await buildQueueBundle({
      label: "q8-dup",
      maxOutstanding: 2,
      arrivalSignatures: [1, 1],
      stallFirstUntilMs: 250,
    });
    const vDup = verify5(dup.dir, dup.acqDir);
    expect(vDup.integrity).toEqual({ ok: true, problems: [] });
    expect(vDup.rederivation.implementedComponents).toBe("REPRODUCED");
    expect(vDup.rederivation.components!.ownerQueue).toMatchObject({
      status: "STRUCTURALLY_CONSISTENT",
      queueProofAvailable: true,
      frontierComplete: true,
      coverage: { timing: true },
    });

    // 2. Caller cancellation during active HTTP aborts cleanly (CANCELLED_IN_FLIGHT + QUEUE_ABORTED).
    const cancel = await buildQueueBundle({ label: "q8-cancel", arrivals: 3, mode: "cancel" });
    expect(cancel.report.terminal.cause).toBe("CANCELLED");
    const vCancel = verify5(cancel.dir, cancel.acqDir);
    expect(vCancel.integrity).toEqual({ ok: true, problems: [] });
    expect(vCancel.rederivation.components!.ownerQueue).toMatchObject({
      status: "STRUCTURALLY_CONSISTENT",
      queueProofAvailable: true,
      frontierComplete: true,
      coverage: { timing: true },
    });

    // 3. Outcomes requiring no HTTP request/response (TRACKING_CAPACITY_REACHED) verify cleanly.
    const noHttp = await buildQueueBundle({
      label: "q8-no-http",
      arrivals: 2,
      adapterMaxTracked: 1,
      stallFirstUntilMs: 250,
    });
    const vNoHttp = verify5(noHttp.dir, noHttp.acqDir);
    expect(vNoHttp.integrity).toEqual({ ok: true, problems: [] });
    expect(vNoHttp.rederivation.implementedComponents).toBe("REPRODUCED");
    expect(vNoHttp.rederivation.components!.ownerQueue).toMatchObject({
      status: "STRUCTURALLY_CONSISTENT",
      queueProofAvailable: true,
      frontierComplete: true,
      checked: { dispatches: 2, settlements: 2, ledgerCallsCompared: 2 },
      coverage: { timing: true },
    });
  });

  it("Q9: missing timing limits queue proof while isolated chronology mutations fail as MISMATCH even in truncated logs", async () => {
    const base = await buildQueueBundle({
      label: "q9-base",
      arrivals: 3,
      stallFirstUntilMs: 250,
    });

    // Missing HTTP completion timestamp limits proof and coverage.timing cleanly.
    const noCompleted = copyOf(base.dir);
    reseal(noCompleted, CPMM_EVIDENCE_FILES.sessionLedger, (doc) => {
      const entries = (doc.window as Record<string, unknown>).value as Record<string, unknown>[];
      entries[0]!.completedAtMs = null;
      entries[0]!.bodyComplete = false;
    });
    reseal(noCompleted, "exchanges/000001.json", (doc) => {
      (doc.entry as Record<string, unknown>).completedAtMs = null;
      (doc.entry as Record<string, unknown>).bodyComplete = false;
      doc.bodyState = "NOT_READ";
      doc.observedBodyBytes = null;
      doc.body = null;
    });
    const vMissingEx = verify5(noCompleted, base.acqDir);
    expect(vMissingEx.integrity).toEqual({ ok: true, problems: [] });
    expect(vMissingEx.rederivation.components!.ownerQueue).toMatchObject({
      status: "MISSING_EVIDENCE",
      queueProofAvailable: false,
      coverage: { timing: false },
    });
    expect(vMissingEx.rederivation.components!.ownerQueue!.findings).toContain(
      "MISSING_EVIDENCE:QUEUE_EXCHANGE_TIMING_UNAVAILABLE",
    );

    // Dropped collector notifications also limit proof and coverage.timing.
    const noNotes = copyOf(base.dir);
    reseal(noNotes, CPMM_EVIDENCE_FILES.collector, (doc) => {
      const notesVal = (doc.notifications as Record<string, unknown>).value as unknown[];
      notesVal.pop();
      for (const sec of ["counters", "epochReport"] as const) {
        const mr = ((doc[sec] as Record<string, unknown>).value as Record<string, unknown>)
          .metadataRetention as Record<string, unknown>;
        mr.notificationRecordsRetained = notesVal.length;
        mr.notificationRecordsDropped = 1;
        mr.complete = false;
      }
    });
    const vNoNotes = verify5(noNotes, base.acqDir);
    expect(vNoNotes.integrity).toEqual({ ok: true, problems: [] });
    expect(vNoNotes.rederivation.components!.ownerQueue).toMatchObject({
      status: "MISSING_EVIDENCE",
      queueProofAvailable: false,
      coverage: { collectorNotificationsComplete: false, timing: false },
    });

    // Isolated chronology mutations on full bundle:
    const expectChronologyMismatch = (
      label: string,
      mutate: (c: string) => void,
      expectedFinding: string,
    ) => {
      const c = copyOf(base.dir);
      mutate(c);
      const v = verify5(c, base.acqDir);
      expect(v.integrity, label).toEqual({ ok: true, problems: [] });
      expect(v.rederivation.components!.ownerQueue!.status, label).toBe("MISMATCH");
      expect(v.rederivation.components!.ownerQueue!.findings, label).toContain(expectedFinding);
    };

    expectChronologyMismatch(
      "atMs < receivedAtMs",
      (c) =>
        reseal(c, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
          const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
          const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
          const t = (q.transitions as Record<string, unknown>[])[0]!;
          t.atMs = (t.receivedAtMs as number) - 1;
        }),
      "MISMATCH:QUEUE_TRANSITION_BEFORE_RECEIPT",
    );

    expectChronologyMismatch(
      "queuedAtMs < receivedAtMs",
      (c) =>
        reseal(c, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
          const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
          const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
          const t = (q.transitions as Record<string, unknown>[]).find(
            (x) => x.kind === "ENQUEUED",
          )!;
          t.atMs = (t.receivedAtMs as number) - 1;
          t.queuedAtMs = t.atMs;
          t.expiresAtMs = (t.queuedAtMs as number) + 20_000;
        }),
      "MISMATCH:QUEUE_ENQUEUE_BEFORE_RECEIPT",
    );

    expectChronologyMismatch(
      "atMs > settledAtMs",
      (c) =>
        reseal(c, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
          const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
          const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
          const ts = q.transitions as Record<string, unknown>[];
          ts[ts.length - 1]!.atMs = (rv.settledAtMs as number) + 1;
        }),
      "MISMATCH:QUEUE_LIFECYCLE_TIMING",
    );

    expectChronologyMismatch(
      "exchange dispatchedAtMs < dispatch transition atMs",
      (c) => {
        reseal(c, CPMM_EVIDENCE_FILES.sessionLedger, (doc) => {
          const entries = (doc.window as Record<string, unknown>).value as Record<
            string,
            unknown
          >[];
          entries[0]!.dispatchedAtMs = (entries[0]!.dispatchedAtMs as number) - 1;
        });
        reseal(c, "exchanges/000001.json", (doc) => {
          (doc.entry as Record<string, unknown>).dispatchedAtMs =
            ((doc.entry as Record<string, unknown>).dispatchedAtMs as number) - 1;
        });
      },
      "MISMATCH:QUEUE_EXCHANGE_BEFORE_DISPATCH",
    );

    // Chronology contradictions MUST STILL fail as MISMATCH inside a truncated transition log.
    const trunc = await buildQueueBundle({
      label: "q9-trunc",
      arrivals: 3,
      maxOutstanding: 1,
      pendingQueue: { maxQueuedResolutions: 8, maxQueueWaitMs: 20_000, maxRetainedTransitions: 4 },
      stallFirstUntilMs: 250,
    });
    expect(trunc.report.handoff.queue!.transitionsDropped).toBeGreaterThan(0);
    expect(trunc.report.handoff.queue!.transitions.some((t) => t.kind === "ACCOUNT_SETTLED")).toBe(
      true,
    );
    const truncTamper = copyOf(trunc.dir);
    reseal(truncTamper, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      const settledT = (q.transitions as Record<string, unknown>[]).find(
        (x) => x.kind === "ACCOUNT_SETTLED",
      )!;
      settledT.atMs = settledT.receivedAtMs;
    });
    const vTrunc = verify5(truncTamper, trunc.acqDir);
    expect(vTrunc.integrity).toEqual({ ok: true, problems: [] });
    expect(vTrunc.rederivation.components!.ownerQueue!.status).toBe("MISMATCH");
    expect(vTrunc.rederivation.components!.ownerQueue!.findings).toContain(
      "MISMATCH:QUEUE_SETTLEMENT_BEFORE_EXCHANGE",
    );
  });

  it("Q10: mixed queued and never-queued ownership loss and truncated ownership-loss conservation", async () => {
    const mixed = await buildQueueBundle({
      label: "q10-mixed",
      arrivals: 3,
      mode: "ownership_mixed",
    });
    expect(mixed.report.terminal.cause).toBe("EPOCH_OWNERSHIP_LOST");
    expect(mixed.report.handoff.unprocessed.ownershipLost).toBe(3); // 2 queued + 1 never-queued
    const vMixed = verify5(mixed.dir, mixed.acqDir);
    expect(vMixed.integrity).toEqual({ ok: true, problems: [] });
    expect(vMixed.rederivation.components!.ownerQueue).toMatchObject({
      status: "MISSING_EVIDENCE",
      queueProofAvailable: false,
      frontierComplete: false,
      findings: ["MISSING_EVIDENCE:QUEUE_FRONTIER_INCOMPLETE"],
    });

    // Tampering queued -> false on a queued OWNERSHIP_LOST abandonment is still caught.
    const flipped = copyOf(mixed.dir);
    reseal(flipped, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      const ab = (q.transitions as Record<string, unknown>[]).find(
        (t) => t.kind === "ABANDONED" && t.queued === true && t.reason === "OWNERSHIP_LOST",
      )!;
      ab.queued = false;
      ab.queuedAtMs = null;
      ab.expiresAtMs = null;
      ab.waitMs = null;
      ab.queueDepth = 1;
    });
    expect(verify5(flipped, mixed.acqDir).rederivation.components!.ownerQueue!.status).toBe(
      "MISMATCH",
    );

    // Truncated transitions on ownership_mixed must preserve valid partition without false mismatch,
    // while still flagging impossible conservation totals.
    const truncOwn = await buildQueueBundle({
      label: "q10-trunc",
      arrivals: 3,
      mode: "ownership_mixed",
      pendingQueue: { maxQueuedResolutions: 8, maxQueueWaitMs: 20_000, maxRetainedTransitions: 3 },
    });
    expect(truncOwn.report.handoff.queue!.transitionsDropped).toBeGreaterThan(0);
    const vTruncOwn = verify5(truncOwn.dir, truncOwn.acqDir);
    expect(vTruncOwn.integrity).toEqual({ ok: true, problems: [] });
    expect(vTruncOwn.rederivation.components!.ownerQueue).toMatchObject({
      status: "MISSING_EVIDENCE",
      queueProofAvailable: false,
      frontierComplete: false,
    });
    expect(vTruncOwn.rederivation.components!.ownerQueue!.findings).not.toContain(
      "MISMATCH:QUEUE_CONSERVATION",
    );
    expect(vTruncOwn.rederivation.components!.ownerQueue!.findings).not.toContain(
      "MISMATCH:QUEUE_ENVELOPE_CONSERVATION",
    );

    const badPartition = copyOf(truncOwn.dir);
    reseal(badPartition, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      q.enqueued = (q.enqueued as number) + 2;
    });
    const vBad = verify5(badPartition, truncOwn.acqDir);
    expect(vBad.rederivation.components!.ownerQueue!.status).toBe("MISMATCH");
    expect(vBad.rederivation.components!.ownerQueue!.findings).toContain(
      "MISMATCH:QUEUE_ENVELOPE_CONSERVATION",
    );
  });

  it("Q11 (REVIEW_PARTIAL): keeps known dispatch chronology checks when completion timing is missing", async () => {
    const b = await buildQueueBundle({
      label: "review-partial",
      arrivals: 3,
      stallFirstUntilMs: 250,
    });
    const c = copyOf(b.dir);
    reseal(c, CPMM_EVIDENCE_FILES.sessionLedger, (doc) => {
      const entries = (doc.window as Record<string, unknown>).value as Record<string, unknown>[];
      entries[0]!.completedAtMs = null;
      entries[0]!.bodyComplete = false;
    });
    reseal(c, "exchanges/000001.json", (doc) => {
      const ent = doc.entry as Record<string, unknown>;
      ent.completedAtMs = null;
      ent.bodyComplete = false;
      doc.bodyState = "NOT_READ";
      doc.observedBodyBytes = null;
      doc.body = null;
    });
    reseal(c, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      const ts = q.transitions as Record<string, unknown>[];
      const t = ts.find((x) => x.kind === "DIRECT_ACCOUNT_START")!;
      t.atMs = (t.atMs as number) + 1;
    });
    const v = verify5(c, b.acqDir);
    expect(v.integrity.ok).toBe(true);
    expect(v.rederivation.components!.ownerQueue!.status).toBe("MISMATCH");
    expect(v.rederivation.components!.ownerQueue!.findings).toContain(
      "MISMATCH:QUEUE_EXCHANGE_BEFORE_DISPATCH",
    );
  });

  it("Q12 (REVIEW_PARTIAL): keeps known completion chronology checks when dispatch timing is missing", async () => {
    const b = await buildQueueBundle({
      label: "review-partial-complete",
      arrivals: 1,
      stallFirstUntilMs: 250,
    });
    const c = copyOf(b.dir);
    reseal(c, CPMM_EVIDENCE_FILES.sessionLedger, (doc) => {
      const entries = (doc.window as Record<string, unknown>).value as Record<string, unknown>[];
      entries[0]!.dispatchedAtMs = null;
    });
    reseal(c, "exchanges/000001.json", (doc) => {
      (doc.entry as Record<string, unknown>).dispatchedAtMs = null;
    });
    reseal(c, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      const ts = q.transitions as Record<string, unknown>[];
      const t = ts.find((x) => x.kind === "ACCOUNT_SETTLED")!;
      t.atMs = t.receivedAtMs;
    });
    const v = verify5(c, b.acqDir);
    expect(v.integrity.ok).toBe(true);
    expect(v.rederivation.components!.ownerQueue!.status).toBe("MISMATCH");
    expect(v.rederivation.components!.ownerQueue!.findings).toContain(
      "MISMATCH:QUEUE_SETTLEMENT_BEFORE_EXCHANGE",
    );
  });

  it("Q13: missing exchange dispatch or completion timestamp without contradiction limits proof cleanly without MISMATCH", async () => {
    const b = await buildQueueBundle({
      label: "q13-controls",
      arrivals: 1,
      stallFirstUntilMs: 250,
    });

    // Control 1: missing completion timestamp with valid dispatch timing.
    const noCompleted = copyOf(b.dir);
    reseal(noCompleted, CPMM_EVIDENCE_FILES.sessionLedger, (doc) => {
      const entries = (doc.window as Record<string, unknown>).value as Record<string, unknown>[];
      entries[0]!.completedAtMs = null;
      entries[0]!.bodyComplete = false;
    });
    reseal(noCompleted, "exchanges/000001.json", (doc) => {
      const ent = doc.entry as Record<string, unknown>;
      ent.completedAtMs = null;
      ent.bodyComplete = false;
      doc.bodyState = "NOT_READ";
      doc.observedBodyBytes = null;
      doc.body = null;
    });
    const vNoCompleted = verify5(noCompleted, b.acqDir);
    expect(vNoCompleted.integrity).toEqual({ ok: true, problems: [] });
    expect(vNoCompleted.rederivation.components!.ownerQueue).toMatchObject({
      status: "MISSING_EVIDENCE",
      queueProofAvailable: false,
      coverage: { timing: false },
      findings: ["MISSING_EVIDENCE:QUEUE_EXCHANGE_TIMING_UNAVAILABLE"],
    });

    // Control 2: missing dispatch timestamp with valid completion timing.
    const noDispatch = copyOf(b.dir);
    reseal(noDispatch, CPMM_EVIDENCE_FILES.sessionLedger, (doc) => {
      const entries = (doc.window as Record<string, unknown>).value as Record<string, unknown>[];
      entries[0]!.dispatchedAtMs = null;
    });
    reseal(noDispatch, "exchanges/000001.json", (doc) => {
      (doc.entry as Record<string, unknown>).dispatchedAtMs = null;
    });
    const vNoDispatch = verify5(noDispatch, b.acqDir);
    expect(vNoDispatch.integrity).toEqual({ ok: true, problems: [] });
    expect(vNoDispatch.rederivation.components!.ownerQueue).toMatchObject({
      status: "MISSING_EVIDENCE",
      queueProofAvailable: false,
      coverage: { timing: false },
      findings: ["MISSING_EVIDENCE:QUEUE_EXCHANGE_TIMING_UNAVAILABLE"],
    });
  });

  it("Q14: partial-timing contradictions remain MISMATCH in truncated logs (even when ACCOUNT_SETTLED is dropped)", async () => {
    // 1. maxRetainedTransitions=2 retains DIRECT_ACCOUNT_START + ENQUEUED while dropping ACCOUNT_SETTLED.
    const dropSettled = await buildQueueBundle({
      label: "q14-drop-settled",
      arrivals: 3,
      maxOutstanding: 1,
      pendingQueue: { maxQueuedResolutions: 8, maxQueueWaitMs: 20_000, maxRetainedTransitions: 2 },
      stallFirstUntilMs: 250,
    });
    expect(dropSettled.report.handoff.queue!.transitionsDropped).toBeGreaterThan(0);
    expect(
      dropSettled.report.handoff.queue!.transitions.some((t) => t.kind === "ACCOUNT_SETTLED"),
    ).toBe(false);

    const cDispatch = copyOf(dropSettled.dir);
    reseal(cDispatch, CPMM_EVIDENCE_FILES.sessionLedger, (doc) => {
      const entries = (doc.window as Record<string, unknown>).value as Record<string, unknown>[];
      entries[0]!.completedAtMs = null;
      entries[0]!.bodyComplete = false;
    });
    reseal(cDispatch, "exchanges/000001.json", (doc) => {
      const ent = doc.entry as Record<string, unknown>;
      ent.completedAtMs = null;
      ent.bodyComplete = false;
      doc.bodyState = "NOT_READ";
      doc.observedBodyBytes = null;
      doc.body = null;
    });
    reseal(cDispatch, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      const t = (q.transitions as Record<string, unknown>[]).find(
        (x) => x.kind === "DIRECT_ACCOUNT_START",
      )!;
      t.atMs = (t.atMs as number) + 1;
    });
    const vDispatch = verify5(cDispatch, dropSettled.acqDir);
    expect(vDispatch.integrity).toEqual({ ok: true, problems: [] });
    expect(vDispatch.rederivation.components!.ownerQueue!.status).toBe("MISMATCH");
    expect(vDispatch.rederivation.components!.ownerQueue!.findings).toContain(
      "MISMATCH:QUEUE_EXCHANGE_BEFORE_DISPATCH",
    );

    // 2. maxRetainedTransitions=4 retains ACCOUNT_SETTLED while still truncated.
    const keepSettled = await buildQueueBundle({
      label: "q14-keep-settled",
      arrivals: 3,
      maxOutstanding: 1,
      pendingQueue: { maxQueuedResolutions: 8, maxQueueWaitMs: 20_000, maxRetainedTransitions: 4 },
      stallFirstUntilMs: 250,
    });
    expect(keepSettled.report.handoff.queue!.transitionsDropped).toBeGreaterThan(0);
    const cComplete = copyOf(keepSettled.dir);
    reseal(cComplete, CPMM_EVIDENCE_FILES.sessionLedger, (doc) => {
      const entries = (doc.window as Record<string, unknown>).value as Record<string, unknown>[];
      entries[0]!.dispatchedAtMs = null;
    });
    reseal(cComplete, "exchanges/000001.json", (doc) => {
      (doc.entry as Record<string, unknown>).dispatchedAtMs = null;
    });
    reseal(cComplete, CPMM_EVIDENCE_FILES.ownerReport, (doc) => {
      const rv = (doc.report as Record<string, unknown>).value as Record<string, unknown>;
      const q = (rv.handoff as Record<string, unknown>).queue as Record<string, unknown>;
      const t = (q.transitions as Record<string, unknown>[]).find(
        (x) => x.kind === "ACCOUNT_SETTLED",
      )!;
      t.atMs = t.receivedAtMs;
    });
    const vComplete = verify5(cComplete, keepSettled.acqDir);
    expect(vComplete.integrity).toEqual({ ok: true, problems: [] });
    expect(vComplete.rederivation.components!.ownerQueue!.status).toBe("MISMATCH");
    expect(vComplete.rederivation.components!.ownerQueue!.findings).toContain(
      "MISMATCH:QUEUE_SETTLEMENT_BEFORE_EXCHANGE",
    );
  });
});
