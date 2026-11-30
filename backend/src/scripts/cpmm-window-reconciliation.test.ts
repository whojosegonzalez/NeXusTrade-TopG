/**
 * Step 7 slice 3: bounded CPMM window reconciliation (contract
 * docs/research-planning/cpmm-window-reconciliation-step7-slice3-contract.md, tests W01–W20).
 *
 * Passing cases use genuine composed synthetic bundles: the accepted owner, collector, ledger,
 * adapter, recorder, session and witnessed-history collector run over a fake socket, scripted
 * fetches and a virtual clock, and the accepted sealers and verifiers produce and check the
 * bundles. Pure-rule cases mutate a copy of a genuine loaded result, so they also carry
 * INPUT_PROVENANCE_UNVERIFIED. Offline guard only: no network, no credential file, no `data/`.
 *
 * Provenance: the composed-run harness below (fake client, pool and transaction fixtures, `env`,
 * `plan`, `sealInput`, `reseal`, `copyOf`, `sealAcquisition`) is ported from the accepted
 * `cpmm-pool-observation-evidence.test.ts` (stage B, accepted through 2b1ee90) with a longer
 * observation (90 s) so a 60-second window ending at the cutoff fits inside it, and a tracker clock
 * that follows the virtual clock (so swaps notified later are not future-dated); that file is
 * unchanged (contract D6).
 */
import {
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
  sealCpmmObservationEvidence,
  type SealCpmmObservationInput,
} from "./cpmm-pool-observation-evidence.js";
import { sealCpmmHistoryEvidence } from "./cpmm-history-evidence.js";
import {
  CpmmWitnessedHistoryCollector,
  cpmmAnchorFromLedgerRecord,
  toCpmmAccountingCutoff,
  type CpmmAnchorClaim,
  type CpmmHistoryOperationResult,
} from "../candidate-scanner/CpmmWitnessedHistory.js";
import {
  pageResponse,
  scalarResponse,
  syntheticSignature,
} from "../candidate-scanner/fixtures/SyntheticCpmmHistoryFixture.js";
import {
  CPMM_RECONCILIATION_MAX_DECISION_AGE_MS,
  CPMM_RECONCILIATION_NON_CERTIFICATIONS,
  CPMM_RECONCILIATION_PROVIDER_ASSUMPTIONS,
  CPMM_RECONCILIATION_UNCERTAINTIES,
  evaluateCpmmWindowReconciliation,
  loadCpmmWindowReconciliationEvidence,
  type CpmmWindowReconciliationEvidence,
  type CpmmWindowReconciliationLoadHooks,
  type CpmmWindowReconciliationResult,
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
const v1Ok =
  (n: number): Responder =>
  async ({ id }) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id, result: v1TxResult(signatureOf(n)) }), {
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

// The window is the 60 s ending at the cutoff block time: [OBS_START + 10 s, OBS_START + 70 s).
const S_C = SLOT + 100;
const T_C = BLOCK_TIME + 50;
const W_END = T_C * 1000;
const W_START = W_END - 60_000;
const ENUMERATE_AT = OBS_START + 71_000;
const DECISION = OBS_START + 80_000;
const A = { signature: syntheticSignature(77), slot: SLOT - 50, blockTime: BLOCK_TIME - 60 };
const OLDER = { signature: syntheticSignature(78), slot: SLOT - 80, blockTime: BLOCK_TIME - 90 };
const EXTRA = { signature: syntheticSignature(80), slot: SLOT + 10, blockTime: BLOCK_TIME + 5 };
const rec = (n: number) => ({ signature: signatureOf(n), slot: SLOT, blockTime: BLOCK_TIME });
const BOOTSTRAP_PAGE = [A, OLDER];

interface Scenario {
  label: string;
  page: readonly { signature: string; slot: number; blockTime: number | null; err?: unknown }[];
  /** Notifications by host receipt time (each signature resolved once with a v1 swap). */
  arrivals: readonly { at: number; n: number }[];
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
  const deliver = async (a: { at: number; n: number }) => {
    await e.to(a.at);
    e.script.push(v1Ok(a.n));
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
const NOT_IN_HISTORY: Scenario = {
  label: "not-in-history",
  page: [A, OLDER],
  arrivals: [{ at: RECEIVED_AT, n: 1 }],
};
const HISTORY_ONLY: Scenario = {
  label: "history-only",
  page: [EXTRA, rec(1), A, OLDER],
  arrivals: [{ at: RECEIVED_AT, n: 1 }],
};
// The second swap's notification arrives after the history decided; its getTransaction is
// dispatched after the lane's pacing, so it completes later than the receipt.
const LATE_COMPLETION: Scenario = {
  label: "late-completion",
  page: [rec(1), rec(2), A, OLDER],
  arrivals: [
    { at: RECEIVED_AT, n: 1 },
    { at: OBS_START + 77_000, n: 2 },
  ],
};
// A LEDGER_RECORD anchor on the in-window swap itself: the window cannot be covered.
// Review of cc89292: a failed history-only record in the window (history verifies as usable).
const FAILED_HISTORY_ONLY: Scenario = {
  label: "failed-history-only",
  page: [{ ...EXTRA, err: { InstructionError: [0, { Custom: 1 }] } }, rec(1), A, OLDER],
  arrivals: ACTIVE.arrivals,
};
const LEDGER_ANCHORED: Scenario = {
  label: "ledger-anchored",
  page: [rec(1), A, OLDER],
  arrivals: [{ at: RECEIVED_AT, n: 1 }],
  anchor: "LEDGER",
};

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
const evaluate = (loaded: unknown, decisionTimeMs: unknown = DECISION) =>
  evaluateCpmmWindowReconciliation(loaded, { decisionTimeMs });
const clone = (l: CpmmWindowReconciliationEvidence): Doc => JSON.parse(JSON.stringify(l)) as Doc;
/** A pure-rule case: a mutated copy of a genuine loaded result (never branded). */
const mutated = (
  l: CpmmWindowReconciliationEvidence,
  edit: (c: Doc) => void,
  d: unknown = DECISION,
) => {
  const c = clone(l);
  edit(c);
  return evaluate(c, d);
};
const U = "INPUT_PROVENANCE_UNVERIFIED";
const codes = (...c: string[]) => [...new Set([U, ...c])].sort();
const sig1 = signatureOf(1);
const recordOf = (c: Doc, s = sig1): Doc =>
  (c.observation.ledger.records as Doc[]).find((r) => r.signature === s)!;
const historyRecordOf = (c: Doc, s = sig1): Doc =>
  (c.history.evidence.records as Doc[]).find((r) => r.signature === s)!;
const completionOf = (r: CpmmWindowReconciliationResult, s = sig1) =>
  r.timing.transactionCompletions.find((t) => t.signature === s)!.completedAtMs!;
const results: CpmmWindowReconciliationResult[] = [];
const keep = (r: CpmmWindowReconciliationResult) => {
  results.push(r);
  return r;
};

const copies: string[] = [];
const copyDir = (dir: string) => {
  const d = copyOf(dir);
  copies.push(d);
  return d;
};

describe("Step 7 slice 3: bounded CPMM window reconciliation", () => {
  let active: Bundles;
  let loaded: CpmmWindowReconciliationEvidence;
  beforeAll(async () => {
    active = await once(ACTIVE);
    loaded = load(active);
  });
  afterEach(() => {
    for (const d of copies.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("W01: a genuine active window reconciles, pending the active-window policy", () => {
    const before = JSON.stringify(loaded);
    const r = keep(evaluate(loaded));
    expect(r.blocking).toEqual([]);
    expect(r.status).toBe("RECONCILED_ACTIVE_WINDOW_POLICY_PENDING");
    expect(r.window).toEqual({
      startMs: W_START,
      endMs: W_END,
      timeBasis: "ON_CHAIN",
      cutoffSlot: S_C,
      cutoffBlockTimeMs: W_END,
    });
    expect(r.comparison!.historyWindow).toEqual([sig1]);
    expect(r.comparison!.ledgerInWindow).toEqual([sig1]);
    expect(r.comparison!.matched).toEqual([sig1]);
    expect(r.linkage!.roles.map((x) => [x.role, x.status])).toEqual([
      ["BOOTSTRAP", "NO_OVERLAP"],
      ["ENUMERATION", "LINKED"],
    ]);
    expect(r.linkage!.sessionIdentityEstablished).toBe(false);
    expect(r.policy).toEqual({
      noTargetSwap: "UNREVIEWED",
      failedTransaction: "UNREVIEWED",
      quietWindow: "UNREVIEWED",
      activeWindow: "UNREVIEWED",
    });
    expect(r.timing.decisionAgeMs).toBeLessThanOrEqual(CPMM_RECONCILIATION_MAX_DECISION_AGE_MS);
    expect(r.timing.decisionTimeProvenance).toBe("SUPPLIED_ASSERTION");
    expect(completionOf(r)).toBeLessThanOrEqual(DECISION);
    expect(Object.isFrozen(r) && Object.isFrozen(r.comparison) && Object.isFrozen(loaded)).toBe(
      true,
    );
    expect(JSON.stringify(loaded)).toBe(before);
  });

  it("W02: a genuine quiet window is pending its policy, never reconciled", async () => {
    const x = await once(QUIET);
    const r = keep(evaluate(load(x)));
    expect(r.blocking).toEqual([]);
    expect(r.status).toBe("QUIET_WINDOW_POLICY_PENDING");
    expect(r.comparison!.historyWindow).toEqual([]);
    expect(r.comparison!.ledgerInWindow).toEqual([]);
    expect(r.nonCertifications.quietWindowEstablished).toBe(false);
  });

  it("W03: HISTORY_ONLY (genuine) and a history signature whose record is of another epoch", async () => {
    const x = await once(HISTORY_ONLY);
    const r = keep(evaluate(load(x)));
    expect(r.status).toBe("BLOCKED");
    expect(r.blocking).toEqual(["HISTORY_ONLY"]);
    expect(r.comparison!.historyOnly).toEqual([EXTRA.signature]);
    expect(r.comparison!.matched).toEqual([sig1]);
    const cross = keep(mutated(loaded, (c) => void (recordOf(c).epoch = 0)));
    expect(cross.blocking).toEqual(codes("CROSS_EPOCH_EVIDENCE"));
    expect(cross.comparison!.crossEpoch).toEqual([sig1]);
  });

  it("W04: NOTIFIED_NOT_IN_HISTORY (genuine) and a notified signature present at another time", async () => {
    const x = await once(NOT_IN_HISTORY);
    const r = keep(evaluate(load(x)));
    expect(r.blocking).toEqual(["NOTIFIED_NOT_IN_HISTORY"]);
    expect(r.comparison!.notifiedNotInHistory).toEqual([sig1]);
    // The history has the signature, but before the window; the ledger places it inside.
    const other = keep(
      mutated(loaded, (c) => {
        historyRecordOf(c).blockTime = BLOCK_TIME - 55;
        c.history.verification.windows[0].result.signatures = [];
      }),
    );
    expect(other.blocking).toEqual(
      codes("NOTIFIED_NOT_IN_HISTORY", "METADATA_CONFLICT_BLOCK_TIME"),
    );
    expect(other.comparison!.conflicts).toEqual([{ signature: sig1, kind: "BLOCK_TIME" }]);
  });

  it("W05: slot, block time and ledger conflicts, each alone", () => {
    const slot = keep(mutated(loaded, (c) => void (recordOf(c).verifiedSlot = SLOT + 1)));
    expect(slot.blocking).toEqual(codes("METADATA_CONFLICT_SLOT"));
    const time = keep(
      mutated(loaded, (c) => void (recordOf(c).verifiedBlockTimeSec = BLOCK_TIME + 1)),
    );
    expect(time.blocking).toEqual(codes("METADATA_CONFLICT_BLOCK_TIME"));
    const ledger = keep(mutated(loaded, (c) => void (recordOf(c).metadataConflict = true)));
    expect(ledger.blocking).toEqual(codes("METADATA_CONFLICT_LEDGER"));
    for (const r of [slot, time, ledger]) expect(r.comparison!.conflicted).toEqual([sig1]);
  });

  it("W06: unresolved dispositions, both policy-pending kinds and a failed history record", () => {
    for (const d of ["PENDING", "UNRESOLVED", "INGESTION_INCOMPLETE"]) {
      const r = keep(mutated(loaded, (c) => void (recordOf(c).disposition = d)));
      expect(r.blocking, d).toEqual(codes("UNRESOLVED_RECORD"));
      expect(r.comparison!.unresolved).toEqual([sig1]);
    }
    const noTarget = keep(
      mutated(loaded, (c) => {
        recordOf(c).disposition = "POLICY_PENDING";
        recordOf(c).policyPending = "NO_TARGET_SWAP_POLICY_UNREVIEWED";
      }),
    );
    expect(noTarget.blocking).toEqual(codes("POLICY_PENDING_NO_TARGET_SWAP"));
    const failed = keep(
      mutated(loaded, (c) => {
        recordOf(c).disposition = "POLICY_PENDING";
        recordOf(c).policyPending = "FAILED_TRANSACTION_POLICY_UNREVIEWED";
      }),
    );
    expect(failed.blocking).toEqual(codes("POLICY_PENDING_FAILED_TRANSACTION"));
    expect(failed.comparison!.policyPending).toEqual([sig1]);
    const err = keep(
      mutated(loaded, (c) => void (historyRecordOf(c).err = { InstructionError: [0, "Custom"] })),
    );
    expect(err.blocking).toEqual(
      codes("POLICY_PENDING_FAILED_TRANSACTION", "METADATA_CONFLICT_FAILURE_STATUS"),
    );
    // Primary class: policy-pending outranks the conflict; the conflict is still listed.
    expect(err.comparison!.policyPending).toEqual([sig1]);
    expect(err.comparison!.conflicts).toEqual([{ signature: sig1, kind: "FAILURE_STATUS" }]);
  });

  it("W07: unknown positions, lateness and cross-epoch duplicates", () => {
    const extra = (c: Doc, over: Doc) => {
      const r = JSON.parse(JSON.stringify(recordOf(c))) as Doc;
      Object.assign(r, { signature: syntheticSignature(90), sequence: 99 }, over);
      (c.observation.ledger.records as Doc[]).push(r);
    };
    const unknown = keep(
      mutated(loaded, (c) => extra(c, { verifiedSlot: null, verifiedBlockTimeSec: null })),
    );
    expect(unknown.blocking).toEqual(codes("POSITION_UNKNOWN"));
    expect(unknown.comparison!.epochPositionUnknown).toEqual([syntheticSignature(90)]);
    const atFrontier = keep(mutated(loaded, (c) => void (recordOf(c).hostReceivedAtMs = DECISION)));
    expect(atFrontier.blocking).toEqual(codes());
    const late = keep(mutated(loaded, (c) => void (recordOf(c).hostReceivedAtMs = DECISION + 1)));
    expect(late.blocking).toEqual(codes("LATE_RECORD"));
    const lateDuplicate = keep(
      mutated(loaded, (c) => {
        recordOf(c).duplicateOccurrences = 1;
        recordOf(c).duplicateDetails = [{ ...dup(1), hostReceivedAtMs: DECISION + 1 }];
      }),
    );
    expect(lateDuplicate.blocking).toEqual(codes("LATE_RECORD"));
    const dropped = keep(mutated(loaded, (c) => void (recordOf(c).duplicateDetailsDropped = 1)));
    expect(dropped.blocking).toEqual(codes("LATE_RECORD_UNKNOWN"));
    const crossBlocking = keep(
      mutated(loaded, (c) =>
        extra(c, { epoch: 0, disposition: "UNRESOLVED", duplicateDetails: [dup(1)] }),
      ),
    );
    expect(crossBlocking.blocking).toEqual(codes("CROSS_EPOCH_DUPLICATE"));
    const referenced = keep(
      mutated(loaded, (c) => extra(c, { epoch: 0, duplicateDetails: [dup(1)] })),
    );
    expect(referenced.blocking).toEqual(codes());
    expect(referenced.comparison!.referencedIngested).toEqual([syntheticSignature(90)]);
    expect(referenced.comparison!.matched).toEqual([sig1]);
  });
  const dup = (epoch: number) => ({
    occurrence: 2,
    epoch,
    hostReceivedAtMs: DECISION - 1,
    notifiedSlot: SLOT,
    notifiedBlockTimeSec: null,
    agreement: "AGREES",
    firstDispositionAtReceipt: "INGESTED",
  });

  it("W08: every ledger-wide accounting gap blocks", () => {
    for (const code of ["ENVELOPE_INVALID", "STALE_EPOCH", "EPOCH_NOT_OPEN"]) {
      const r = keep(
        mutated(loaded, (c) => void (c.observation.ledger.epochs[0].invalid[code] = 1)),
      );
      expect(r.blocking, code).toEqual(codes(`LEDGER_ACCOUNTING_GAP_${code}`));
    }
    const cap = keep(
      mutated(loaded, (c) => void (c.observation.ledger.epochs[0].capacityRefused = 1)),
    );
    expect(cap.blocking).toEqual(codes("LEDGER_ACCOUNTING_GAP_RECORD_CAPACITY"));
    const counters: [string, unknown, string][] = [
      ["unattributedOccurrences", 1, "UNATTRIBUTED_OCCURRENCES"],
      ["recordCapacityRefused", 1, "LEDGER_RECORD_CAPACITY"],
      ["epochCapacityRefused", 1, "LEDGER_EPOCH_CAPACITY"],
      ["openEpochRefused", 1, "OPEN_EPOCH_REFUSED"],
      ["saturated", true, "COUNTER_SATURATED"],
    ];
    for (const [k, v, code] of counters) {
      const r = keep(mutated(loaded, (c) => void (c.observation.ledger.counters[k] = v)));
      expect(r.blocking, k).toEqual(codes(`LEDGER_ACCOUNTING_GAP_${code}`));
    }
  });

  it("W09: window statuses, genuine (not covered) and each other status", async () => {
    const x = await once(LEDGER_ANCHORED);
    const r = keep(evaluate(load(x)));
    expect(r.blocking).toEqual(["HISTORY_WINDOW_NOT_COVERED"]);
    expect(r.stages.comparison).toEqual({
      status: "NOT_EVALUATED",
      reason: "HISTORY_WINDOW_NOT_AVAILABLE",
    });
    const both = (status: string, edit: (c: Doc) => void) =>
      keep(
        mutated(loaded, (c) => {
          edit(c);
          c.history.verification.windows[0].result = { status };
        }),
      );
    expect(
      both("AMBIGUOUS_TIMESTAMP", (c) => void (c.history.evidence.nullTimeBetween = 1)).blocking,
    ).toEqual(codes("HISTORY_WINDOW_AMBIGUOUS_TIMESTAMP"));
    expect(
      both("TIME_ORDER_CONTRADICTION", (c) => void (c.history.evidence.timeOrder = "CONTRADICTION"))
        .blocking,
    ).toEqual(codes("HISTORY_WINDOW_TIME_ORDER_CONTRADICTION"));
    expect(
      both("EVIDENCE_NOT_USABLE", (c) => void (c.history.evidence.usable = false)).blocking,
    ).toEqual(codes("HISTORY_WINDOW_EVIDENCE_NOT_USABLE"));
    const disagree = keep(
      mutated(
        loaded,
        (c) => void c.history.verification.windows[0].result.signatures.push(EXTRA.signature),
      ),
    );
    expect(disagree.blocking).toEqual(codes("HISTORY_WINDOW_DISAGREEMENT"));
    expect(disagree.stages.comparison.status).toBe("NOT_EVALUATED");
  });

  it("W10: LINKED alone is never enough", () => {
    const role = (c: Doc, r: string): Doc =>
      (c.observation.verification.historyLinkage.roles as Doc[]).find((x) => x.role === r)!;
    expect(
      keep(mutated(loaded, (c) => void (c.history.verification.usability.usable = false))).blocking,
    ).toEqual(codes("HISTORY_NOT_USABLE"));
    expect(
      keep(mutated(loaded, (c) => void (role(c, "ENUMERATION").status = "NO_OVERLAP"))).blocking,
    ).toEqual(codes("LINK_ENUMERATION_NO_OVERLAP"));
    expect(
      keep(mutated(loaded, (c) => void (role(c, "BOOTSTRAP").status = "CONTRADICTED"))).blocking,
    ).toEqual(codes("LINK_BOOTSTRAP_CONTRADICTED"));
    const noBootstrap = keep(
      mutated(loaded, (c) => {
        const roles = c.observation.verification.historyLinkage.roles as Doc[];
        roles.splice(roles.indexOf(role(c, "BOOTSTRAP")), 1);
      }),
    );
    expect(noBootstrap.blocking).toEqual(codes("LINK_BOOTSTRAP_MISSING"));
    const counts = (agrees: unknown) =>
      keep(
        mutated(
          loaded,
          (c) =>
            void (c.observation.verification.historyLinkage.otherExchangeCounts[0].agrees = agrees),
        ),
      );
    expect(counts(false).blocking).toEqual(codes("LINK_COUNT_DISAGREES"));
    expect(counts(null).blocking).toEqual(codes("LINK_COUNT_UNAVAILABLE"));
    const ledgerAnchor = (state: string) =>
      keep(
        mutated(loaded, (c) => {
          c.history.evidence.anchor.claim.source = "LEDGER_RECORD";
          role(c, "ENUMERATION").ledgerAnchor = state;
        }),
      );
    expect(ledgerAnchor("CONFIRMED").blocking).toEqual(codes());
    expect(ledgerAnchor("CONTRADICTED").blocking).toEqual(codes("LINK_LEDGER_ANCHOR_CONTRADICTED"));
    expect(ledgerAnchor("UNAVAILABLE").blocking).toEqual(codes("LINK_LEDGER_ANCHOR_UNAVAILABLE"));
  });

  it("W11: observation gates, and a genuine schema 3 observation", async () => {
    const v = (edit: (v: Doc) => void) =>
      keep(mutated(loaded, (c) => edit(c.observation.verification)));
    expect(v((x) => void (x.integrity.ok = false)).blocking).toEqual(
      codes("OBSERVATION_INTEGRITY_FAILED"),
    );
    expect(v((x) => void (x.retention.status = "INCOMPLETE")).blocking).toEqual(
      codes("OBSERVATION_RETENTION_INCOMPLETE"),
    );
    expect(v((x) => void (x.acquisitionBinding.status = "MISMATCH")).blocking).toEqual(
      codes("OBSERVATION_ACQUISITION_NOT_BOUND"),
    );
    expect(
      v((x) => void (x.rederivation.components.collector.status = "MISMATCH")).blocking,
    ).toEqual(codes("OBSERVATION_COLLECTOR_NOT_REPRODUCED"));
    expect(v((x) => void (x.rederivation.components.ledger.status = "MISMATCH")).blocking).toEqual(
      codes("OBSERVATION_LEDGER_NOT_CONSISTENT"),
    );
    expect(
      v((x) => void (x.rederivation.components.ledger.coverage.eventMetadata = false)).blocking,
    ).toEqual(codes("OBSERVATION_LEDGER_METADATA_NOT_CORROBORATED"));
    const x3 = await once(ACTIVE, 3);
    const r = keep(evaluate(load(x3)));
    expect(r.status).toBe("BLOCKED");
    expect(r.blocking).toEqual(
      expect.arrayContaining(["OBSERVATION_NOT_SCHEMA_4", "HISTORY_EVIDENCE_UNAVAILABLE"]),
    );
  });

  it("W12: freshness, causality and observation timing", () => {
    const base = evaluate(loaded);
    const R = base.timing.cutoffRetrievedAtMs!;
    const HD = base.timing.historyDecidedAtMs!;
    expect(R).toBeLessThan(HD);
    expect(keep(evaluate(loaded, R + 15_000)).status).toBe(
      "RECONCILED_ACTIVE_WINDOW_POLICY_PENDING",
    );
    expect(keep(evaluate(loaded, R + 15_001)).blocking).toEqual(["STALE_DATA"]);
    expect(keep(evaluate(loaded, HD - 1)).blocking).toEqual([
      "FUTURE_DATED_EVIDENCE_HISTORY_DECISION",
    ]);
    expect(keep(evaluate(loaded, R - 1)).blocking).toEqual(
      expect.arrayContaining([
        "FUTURE_DATED_EVIDENCE_CUTOFF_RETRIEVAL",
        "FUTURE_DATED_EVIDENCE_HISTORY_DECISION",
      ]),
    );
    for (const d of [0, -1, 1.5, "1", null, undefined, Number.MAX_SAFE_INTEGER + 1]) {
      const r = keep(evaluateCpmmWindowReconciliation(loaded, { decisionTimeMs: d }));
      expect(r.status, String(d)).toBe("INVALID_INPUT");
      expect(r.invalidInput).toEqual(["DECISION_TIME_INVALID"]);
    }
    const contradicted = keep(
      mutated(
        loaded,
        (c) => void (c.history.evidence.cutoff.retrievedAtMs = W_END - 1),
        W_END + 2_000,
      ),
    );
    expect(contradicted.blocking).toEqual(
      expect.arrayContaining(["TIMING_CONTRADICTED_CUTOFF_AFTER_RETRIEVAL"]),
    );
    expect(
      keep(mutated(loaded, (c) => void (c.history.evidence.cutoff.retrievedAtMs = null))).blocking,
    ).toEqual(codes("TIMING_UNAVAILABLE_CUTOFF_RETRIEVAL"));
    expect(keep(mutated(loaded, (c) => void (c.history.decidedAtMs = null))).blocking).toEqual(
      codes("TIMING_UNAVAILABLE_HISTORY_DECISION"),
    );
    const report = (edit: (er: Doc) => void) =>
      keep(mutated(loaded, (c) => edit(c.observation.epochReport)));
    expect(report((er) => void (er.acknowledgedAtMs = W_START)).blocking).toEqual(codes());
    expect(report((er) => void (er.acknowledgedAtMs = W_START + 1)).blocking).toEqual(
      codes("WARM_UP"),
    );
    expect(report((er) => void (er.closedAtMs = DECISION - 1)).blocking).toEqual(
      codes("OBSERVATION_ENDED_BEFORE_DECISION"),
    );
    expect(report((er) => void (er.closedAtMs = DECISION)).blocking).toEqual(codes());
    expect(
      report((er) => {
        er.state = "CLOSED";
        er.closedAtMs = null;
      }).blocking,
    ).toEqual(codes("OBSERVATION_TIMING_UNAVAILABLE"));
    expect(report((er) => void (er.subscription = "AWAITING_ACK")).blocking).toEqual(
      codes("SUBSCRIPTION_NOT_ACKNOWLEDGED"),
    );
    expect(report((er) => void (er.collectionClean = false)).blocking).toEqual(
      codes("COLLECTION_NOT_CLEAN"),
    );
    expect(
      keep(
        mutated(
          loaded,
          (c) => void (c.observation.ledger.epochs[0].observationStartMs = DECISION + 1),
        ),
      ).blocking,
    ).toEqual(codes("FRONTIER_BEFORE_EPOCH_START"));
    expect(base.timing.onChainCutoffAgeMs).toBe(DECISION - W_END);
  });

  it("W13: pool binding and epoch", () => {
    expect(
      keep(mutated(loaded, (c) => void (c.history.binding.candidateMint = POOL.poolAddress)))
        .blocking,
    ).toEqual(codes("POOL_BINDING_MISMATCH"));
    expect(
      keep(
        mutated(loaded, (c) => {
          const e = JSON.parse(JSON.stringify(c.observation.ledger.epochs[0])) as Doc;
          e.epoch = 2;
          c.observation.ledger.epochs.push(e);
        }),
      ).blocking,
    ).toEqual(codes("LEDGER_EPOCHS_UNEXPECTED"));
    expect(
      keep(mutated(loaded, (c) => void (c.observation.epochReport.epoch = 2))).blocking,
    ).toEqual(codes("EPOCH_MISMATCH"));
  });

  it("W14: the loader refuses changed, mismatched, unreadable and invalid inputs", async () => {
    // A file changed between the verification and the digest-bound read.
    const obs = copyDir(active.observation);
    const changed = load(
      { ...active, observation: obs },
      {},
      {
        afterObservationVerification: () =>
          writeFileSync(path.join(obs, CPMM_EVIDENCE_FILES.ledger), "{}\n"),
      },
    );
    expect(changed.loaderFindings).toEqual(["EVIDENCE_CHANGED_AFTER_VERIFICATION"]);
    const rc = keep(evaluate(changed));
    expect(rc.status).toBe("BLOCKED");
    expect(rc.blocking).toContain("EVIDENCE_CHANGED_AFTER_VERIFICATION");
    expect(rc.comparison).toBeNull();
    // Another scenario's enumeration: not the linked digest.
    const quiet = await once(QUIET);
    const wrong = load({
      ...active,
      historyDirs: { ...active.historyDirs, enumeration: quiet.historyDirs.enumeration },
    });
    expect(wrong.loaderFindings).toEqual(["HISTORY_DIGEST_MISMATCH"]);
    // Nothing is read from a bundle that is not the linked one.
    expect(wrong.history.evidence).toBeNull();
    // The enumeration changed after the loader read it, before stage A verified it.
    const enumCopy = copyDir(active.historyDirs.enumeration);
    const swapped = load(
      { ...active, historyDirs: { ...active.historyDirs, enumeration: enumCopy } },
      {},
      {
        afterHistoryRead: () =>
          writeFileSync(
            path.join(enumCopy, "history-manifest.json"),
            `${readFileSync(path.join(enumCopy, "history-manifest.json"), "utf8")} `,
          ),
      },
    );
    expect(swapped.loaderFindings).toEqual(["HISTORY_DIGEST_MISMATCH"]);
    expect(swapped.history.evidence).not.toBeNull();
    expect(keep(evaluate(wrong)).blocking).toEqual(
      expect.arrayContaining(["HISTORY_DIGEST_MISMATCH", "LINK_ENUMERATION_DIGEST_MISMATCH"]),
    );
    // An oversized or linked operation file in the enumeration bundle is never read.
    const big = copyDir(active.historyDirs.enumeration);
    writeFileSync(path.join(big, "operation.json"), Buffer.alloc(8 * 1024 * 1024 + 1, 32));
    const oversized = load({ ...active, historyDirs: { ...active.historyDirs, enumeration: big } });
    expect(oversized.loaderFindings).toEqual(["HISTORY_EVIDENCE_UNAVAILABLE"]);
    expect(keep(evaluate(oversized)).blocking).toEqual(
      expect.arrayContaining(["HISTORY_EVIDENCE_UNAVAILABLE"]),
    );
    const linked = copyDir(active.historyDirs.enumeration);
    const target = path.join(linked, "operation.json");
    const real = readFileSync(target);
    rmSync(target);
    const elsewhere = path.join(copyDir(active.historyDirs.enumeration), "moved.json");
    writeFileSync(elsewhere, real);
    let symlinked = true;
    try {
      symlinkSync(elsewhere, target, "file");
    } catch {
      symlinked = false; // Unprivileged Windows: the link case cannot be created here.
    }
    // A hard-linked operation file (a second name for the same bytes) is refused too.
    const hard = copyDir(active.historyDirs.enumeration);
    const hardTarget = path.join(hard, "operation.json");
    const hardSource = path.join(copyDir(active.historyDirs.enumeration), "operation.json");
    rmSync(hardTarget);
    linkSync(hardSource, hardTarget);
    const viaHardLink = load({
      ...active,
      historyDirs: { ...active.historyDirs, enumeration: hard },
    });
    expect(viaHardLink.loaderFindings).toEqual(["HISTORY_EVIDENCE_UNAVAILABLE"]);
    if (symlinked) {
      const viaLink = load({
        ...active,
        historyDirs: { ...active.historyDirs, enumeration: linked },
      });
      expect(viaLink.loaderFindings).toEqual(["HISTORY_EVIDENCE_UNAVAILABLE"]);
    }
    // Invalid input: relative paths, a getter, non-string secrets.
    for (const over of [
      { observationDir: "relative" },
      { historyDirs: { enumeration: "relative" } },
      { analysisSecrets: [1] },
    ]) {
      const l = load(active, over);
      expect(l.loaderFindings).toEqual(["INPUT_INVALID"]);
      const r = keep(evaluate(l));
      expect(r.status).toBe("INVALID_INPUT");
      expect(r.invalidInput).toEqual(["OPTIONS_INVALID"]);
    }
    const withGetter = loadCpmmWindowReconciliationEvidence(
      Object.defineProperty(
        { acquisitionDir: active.acquisitionDir, historyDirs: active.historyDirs },
        "observationDir",
        { enumerable: true, get: () => active.observation },
      ) as never,
    );
    expect(withGetter.loaderFindings).toEqual(["INPUT_INVALID"]);
  });

  it("W15: several blockers are all reported, with fixed precedence", () => {
    const stale = evaluate(loaded).timing.cutoffRetrievedAtMs! + 15_001;
    const many = keep(
      mutated(
        loaded,
        (c) => {
          recordOf(c).verifiedSlot = SLOT + 1;
          recordOf(c).hostReceivedAtMs = stale + 1;
          c.observation.verification.retention.status = "INCOMPLETE";
          c.observation.epochReport.acknowledgedAtMs = W_START + 1;
        },
        stale,
      ),
    );
    expect(many.status).toBe("BLOCKED");
    expect(many.blocking).toEqual(
      codes(
        "METADATA_CONFLICT_SLOT",
        "LATE_RECORD",
        "OBSERVATION_RETENTION_INCOMPLETE",
        "WARM_UP",
        "STALE_DATA",
      ),
    );
    // INVALID_INPUT outranks everything; the stages are then not evaluated.
    const invalid = keep(
      mutated(loaded, (c) => void (c.observation.verification.integrity.ok = false), "x"),
    );
    expect(invalid.status).toBe("INVALID_INPUT");
    expect(invalid.stages.observation).toEqual({
      status: "NOT_EVALUATED",
      reason: "INVALID_INPUT",
    });
    // A blocked quiet window is BLOCKED, never quiet.
    expect(keep(mutated(loaded, (c) => void (c.history.evidence.records = []))).status).toBe(
      "BLOCKED",
    );
  });

  it("W16: evaluation is pure: no clock, network, timer or tracker; an unbranded copy never reconciles", async () => {
    const now = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("no clock");
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("no network");
    });
    const timer = vi.spyOn(globalThis, "setTimeout");
    try {
      const r = evaluate(loaded);
      expect(r.status).toBe("RECONCILED_ACTIVE_WINDOW_POLICY_PENDING");
      expect(now).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(timer).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
      fetchSpy.mockRestore();
      timer.mockRestore();
    }
    const copy = keep(evaluate(clone(loaded)));
    expect(copy.status).toBe("BLOCKED");
    expect(copy.blocking).toEqual([U]);
    expect(copy.comparison!.matched).toEqual([sig1]);
    expect(keep(evaluate(null)).status).toBe("INVALID_INPUT");
    expect(
      keep(
        evaluate({
          get loaderFindings() {
            throw new Error("x");
          },
        }),
      ).status,
    ).toBe("INVALID_INPUT");
    const source = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "cpmm-window-reconciliation.ts"),
      "utf8",
    );
    const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    expect(
      imports.filter((i) =>
        /RaydiumAmmV4|ExactPoolWindowReconciliationEvaluator|RollingTradeFlowTracker|PaperRequestSession/.test(
          i!,
        ),
      ),
    ).toEqual([]);
    expect(source).not.toMatch(
      /process\.env|Date\.now|setTimeout|setInterval|fetch\(|evaluateWindow|getRecordedGaps|getLastObservationTimestampMs/,
    );
    const evaluator = source.slice(source.indexOf("// Evaluator (pure)"));
    expect(evaluator).not.toMatch(/readFileSync|lstatSync|readConfined|verifyCpmm/);
  });

  it("W17: the non-certifications are literal false and the assumptions verbatim in every outcome", () => {
    expect(results.length).toBeGreaterThan(40);
    const historyAssumptions = (loaded.history.evidence as Doc).providerAssumptions as string[];
    for (const r of results) {
      expect(r.nonCertifications).toEqual(CPMM_RECONCILIATION_NON_CERTIFICATIONS);
      for (const v of Object.values(r.nonCertifications)) expect(v).toBe(false);
      expect(r.unresolvedUncertainties.slice(-CPMM_RECONCILIATION_UNCERTAINTIES.length)).toEqual(
        CPMM_RECONCILIATION_UNCERTAINTIES,
      );
      expect(r.providerAssumptions.slice(-CPMM_RECONCILIATION_PROVIDER_ASSUMPTIONS.length)).toEqual(
        CPMM_RECONCILIATION_PROVIDER_ASSUMPTIONS,
      );
    }
    expect(evaluate(loaded).providerAssumptions).toEqual([
      ...historyAssumptions,
      ...CPMM_RECONCILIATION_PROVIDER_ASSUMPTIONS,
    ]);
    expect(historyAssumptions.length).toBeGreaterThan(5);
  });

  it("W18: placement parity with the real ledger's summarize for the same window and frontier", () => {
    const r = evaluate(loaded);
    const cutoff = toCpmmAccountingCutoff(active.run.enumeration.evidence!)!;
    const s = active.run.e.ledger.summarize({
      epoch: 1,
      windowStartMs: W_START,
      windowEndMs: W_END,
      cutoff,
      receiptFrontierMs: DECISION,
    });
    expect(s.status).toBe("SUMMARY");
    if (s.status !== "SUMMARY") return;
    const inWindow = Object.values(s.summary.inWindow).reduce((a, b) => a + b, 0);
    expect(r.comparison!.ledgerInWindow.length).toBe(inWindow - s.summary.positionUnknown);
    expect(r.comparison!.epochPositionUnknown.length).toBe(s.summary.positionUnknown);
    expect(r.comparison!.late.length).toBe(s.summary.lateInWindow);
    expect(s.summary.metadataConflicts.records).toBe(0);
    expect(s.summary.accountingComplete).toBe(true);
    // A frontier before the receipt: both see one late signature.
    const early = active.run.e.ledger.summarize({
      epoch: 1,
      windowStartMs: W_START,
      windowEndMs: W_END,
      cutoff,
      receiptFrontierMs: RECEIVED_AT - 1,
    });
    const lateCopy = mutated(loaded, () => undefined, RECEIVED_AT - 1);
    expect(early.status === "SUMMARY" && early.summary.lateInWindow).toBe(1);
    expect(lateCopy.comparison!.late).toEqual([sig1]);
  });

  it("W19: transaction-result availability at the decision (genuine bundles)", async () => {
    const x = await once(LATE_COMPLETION);
    const l = load(x);
    const ok = keep(evaluate(l, OBS_START + 88_000));
    const sig2 = signatureOf(2);
    const completed = completionOf(ok, sig2);
    const received = x.run.e.ledger.records().find((r) => r.signature === sig2)!.hostReceivedAtMs;
    expect(received).toBeLessThan(completed);
    // Received before the decision, completed after it.
    const after = keep(evaluate(l, completed - 1));
    expect(received).toBeLessThanOrEqual(completed - 1);
    expect(after.blocking).toEqual(["FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION"]);
    expect(after.comparison!.completionAfterDecision).toEqual([sig2]);
    expect(after.comparison!.matched).toEqual([sig1]);
    // Completed exactly at the decision: accepted.
    const exact = keep(evaluate(l, completed));
    expect(exact.blocking).toEqual([]);
    expect(exact.status).toBe("RECONCILED_ACTIVE_WINDOW_POLICY_PENDING");
    expect(exact.comparison!.matched).toEqual([sig1, sig2].sort());
    // Unavailable completion: no analysis credentials, so no seq-signature binding.
    const unbound = keep(evaluate(load(active, { analysisSecrets: undefined })));
    expect(unbound.blocking).toEqual(
      expect.arrayContaining([
        "TIMING_UNAVAILABLE_TRANSACTION_COMPLETION",
        "OBSERVATION_LEDGER_METADATA_NOT_CORROBORATED",
      ]),
    );
    expect(unbound.comparison!.completionUnavailable).toEqual([sig1]);
    // Pure: each unbound or invalid entry.
    const entry = (c: Doc): Doc => {
      const seq = completionOfSeq(c);
      return (c.observation.sessionWindow as Doc[]).find((e) => e.seq === seq)!;
    };
    const exchange = (c: Doc): Doc =>
      (
        c.observation.verification.rederivation.components.transactionAnalysis.exchanges as Doc[]
      ).find((e) => e.signature === sig1)!;
    const cases: [string, (c: Doc) => void][] = [
      ["purpose", (c) => void (entry(c).purpose = "OTHER")],
      ["identity", (c) => void (entry(c).requestedIdentity = EXTRA.signature)],
      ["null completion", (c) => void (entry(c).completedAtMs = null)],
      ["before dispatch", (c) => void (entry(c).completedAtMs = entry(c).dispatchedAtMs - 1)],
      ["duplicate entry", (c) => void (c.observation.sessionWindow as Doc[]).push({ ...entry(c) })],
      ["no entry", (c) => void (entry(c).seq = 9_999)],
      ["comparison", (c) => void (exchange(c).comparison = "MISMATCH")],
      [
        "two exchanges",
        (c) =>
          void (
            c.observation.verification.rederivation.components.transactionAnalysis
              .exchanges as Doc[]
          ).push({
            ...exchange(c),
          }),
      ],
      ["no window", (c) => void (c.observation.sessionWindow = null)],
      [
        "analysis unavailable",
        (c) =>
          void (c.observation.verification.rederivation.components.transactionAnalysis.analysis =
            "UNAVAILABLE"),
      ],
    ];
    for (const [name, edit] of cases) {
      const r = keep(mutated(loaded, edit));
      expect(r.blocking, name).toEqual(codes("TIMING_UNAVAILABLE_TRANSACTION_COMPLETION"));
      expect(r.comparison!.matched, name).toEqual([]);
    }
    const future = keep(mutated(loaded, (c) => void (entry(c).completedAtMs = DECISION + 1)));
    expect(future.blocking).toEqual(codes("FUTURE_DATED_EVIDENCE_TRANSACTION_COMPLETION"));
  });
  const completionOfSeq = (c: Doc) =>
    (
      c.observation.verification.rederivation.components.transactionAnalysis.exchanges as Doc[]
    ).find((e) => e.signature === sig1)!.seq as number;

  it("W20: unknown verified values are positions, never conflicts; epoch-wide ledger conflicts", () => {
    for (const k of ["verifiedSlot", "verifiedBlockTimeSec"]) {
      const r = keep(mutated(loaded, (c) => void (recordOf(c)[k] = null)));
      expect(r.blocking, k).toEqual(codes("POSITION_UNKNOWN"));
      expect(r.comparison!.conflicts).toEqual([]);
      expect(r.comparison!.positionUnknown).toEqual([sig1]);
    }
    const extra = (c: Doc, over: Doc) => {
      const r = JSON.parse(JSON.stringify(recordOf(c))) as Doc;
      Object.assign(
        r,
        { signature: syntheticSignature(91), sequence: 98, metadataConflict: true },
        over,
      );
      (c.observation.ledger.records as Doc[]).push(r);
    };
    const out = keep(mutated(loaded, (c) => extra(c, { verifiedBlockTimeSec: BLOCK_TIME - 59 })));
    expect(out.blocking).toEqual(codes("METADATA_CONFLICT_LEDGER"));
    expect(out.comparison!.ledgerInWindow).toEqual([sig1]);
    const afterCutoff = keep(mutated(loaded, (c) => extra(c, { verifiedSlot: S_C + 1 })));
    expect(afterCutoff.blocking).toEqual(codes("METADATA_CONFLICT_LEDGER"));
    expect(afterCutoff.comparison!.afterCutoff).toEqual([syntheticSignature(91)]);
    const otherEpoch = keep(mutated(loaded, (c) => extra(c, { epoch: 0 })));
    expect(otherEpoch.blocking).toEqual(codes());
    const referenced = keep(
      mutated(loaded, (c) =>
        extra(c, { epoch: 0, verifiedSlot: S_C + 1, duplicateDetails: [dup(1)] }),
      ),
    );
    expect(referenced.blocking).toEqual(codes("METADATA_CONFLICT_LEDGER"));
  });

  it("W21 (review of cc89292): failed-transaction policy blockers do not depend on the primary class", async () => {
    // Genuine: a failed history-only record; HISTORY_ONLY stays its single primary class.
    const x = await once(FAILED_HISTORY_ONLY);
    const l = load(x);
    expect(l.history.verification!.usability).toEqual({ usable: true, reasons: [] });
    const r = keep(evaluate(l));
    expect(r.status).toBe("BLOCKED");
    expect(r.blocking).toEqual(["HISTORY_ONLY", "POLICY_PENDING_FAILED_TRANSACTION"]);
    expect(r.comparison!.historyOnly).toEqual([EXTRA.signature]);
    expect(r.comparison!.policyPending).toEqual([]);
    expect(r.comparison!.matched).toEqual([sig1]);
  });

  it("W21b (review of cc89292): a failed history record of another epoch's ledger record", () => {
    const err = { InstructionError: [0, { Custom: 1 }] };
    const cross = keep(
      mutated(loaded, (c) => {
        recordOf(c).epoch = 0;
        historyRecordOf(c).err = err;
      }),
    );
    expect(cross.blocking).toEqual(
      codes(
        "CROSS_EPOCH_EVIDENCE",
        "POLICY_PENDING_FAILED_TRANSACTION",
        "METADATA_CONFLICT_FAILURE_STATUS",
      ),
    );
    expect(cross.comparison!.crossEpoch).toEqual([sig1]);
    expect(cross.comparison!.policyPending).toEqual([]);
    // Classification precedence is unchanged: the same failed record of this epoch, unresolved.
    const unresolved = keep(
      mutated(loaded, (c) => {
        recordOf(c).disposition = "UNRESOLVED";
        historyRecordOf(c).err = err;
      }),
    );
    expect(unresolved.blocking).toEqual(
      codes("UNRESOLVED_RECORD", "POLICY_PENDING_FAILED_TRANSACTION"),
    );
    expect(unresolved.comparison!.unresolved).toEqual([sig1]);
  });

  it("W22 (review of cc89292): malformed loader inputs, revoked proxies included, never throw", async () => {
    const revoked = () => {
      const p = Proxy.revocable([], {});
      p.revoke();
      return p.proxy;
    };
    const revokedObject = () => {
      const p = Proxy.revocable({}, {});
      p.revoke();
      return p.proxy;
    };
    let verified = 0;
    const hooks = { afterObservationVerification: () => void verified++ };
    const inputs: unknown[] = [
      { ...baseInput(active), analysisSecrets: revoked() },
      { ...baseInput(active), historyDirs: revokedObject() },
      revokedObject(),
      revoked(),
      { ...baseInput(active), analysisSecrets: new Proxy([], {}) },
      { ...baseInput(active), analysisSecrets: "not-a-list" },
      null,
      42,
    ];
    for (const input of inputs) {
      let l: CpmmWindowReconciliationEvidence | undefined;
      expect(() => {
        l = loadCpmmWindowReconciliationEvidence(input as never, hooks);
      }).not.toThrow();
      expect(l!.loaderFindings).toEqual(["INPUT_INVALID"]);
      expect(Object.isFrozen(l) && Object.isFrozen(l!.observation)).toBe(true);
      expect(l!.observation.verification).toBeNull();
      expect(JSON.stringify(l)).not.toMatch(/revoked|TypeError|proxy/i);
      const r = keep(evaluate(l));
      expect(r.status).toBe("INVALID_INPUT");
      expect(r.invalidInput).toEqual(["OPTIONS_INVALID"]);
    }
    // A live proxy around an otherwise valid input is refused without touching any trap.
    let trapped = 0;
    const live = new Proxy(baseInput(active), {
      getOwnPropertyDescriptor: (t, k) => {
        trapped++;
        return Reflect.getOwnPropertyDescriptor(t, k);
      },
      get: (t, k) => {
        trapped++;
        return Reflect.get(t, k);
      },
    });
    const viaProxy = loadCpmmWindowReconciliationEvidence(live, hooks);
    expect(viaProxy.loaderFindings).toEqual(["INPUT_INVALID"]);
    expect(trapped).toBe(0);
    // Refused before any verification or file read.
    expect(verified).toBe(0);
    // Control: explicit secrets still pass through, and the genuine run still reconciles.
    const control = loadCpmmWindowReconciliationEvidence(baseInput(active), hooks);
    expect(verified).toBe(1);
    expect(control.loaderFindings).toEqual([]);
    expect(evaluate(control).status).toBe("RECONCILED_ACTIVE_WINDOW_POLICY_PENDING");
  });
  const baseInput = (x: Bundles) => ({
    observationDir: x.observation,
    acquisitionDir: x.acquisitionDir,
    historyDirs: x.historyDirs,
    analysisSecrets: [...ANALYSIS.analysisSecrets],
  });
});
