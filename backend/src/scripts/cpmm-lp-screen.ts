#!/usr/bin/env node
/**
 * Bounded CPMM LP screen (Step 7, contract revision 4:
 * docs/research-planning/cpmm-lp-screen-step7-contract.md).
 *
 * Scope and safety invariants:
 * - One explicit pool and candidate mint. No pool discovery and no substitution. The LP mint is the
 *   canonical PDA (`pool_lp_mint`, pool) of the CPMM program; the operator never types it.
 * - Retained path (`--acquisition-dir`): exactly one `getMultipleAccounts([pool, VAULT0, VAULT1,
 *   lpMint])` with `minContextSlot` = the acquisition slot. Discovery path: one
 *   `getMultipleAccounts([pool])`, then that batch with the discovery slot as the floor, its inputs
 *   rebuilt only from the discovery response as received.
 * - `SOLANA_RPC` only, through the reviewed `PaperRequestSession`: 10,000 ms per request, 2,500 ms
 *   pacing, 25,000 ms session lifetime from `open()`, 16,384-byte decoded response cap. No retries,
 *   redirects, pagination, WebSockets, transaction reads or follow-ups.
 * - The accepted evaluator decides at one screen instant `S`, taken once after the batch settles.
 *   A definitive PASS or FAIL also needs `S` before the deadline. The 90% threshold is unchanged.
 * - Imports, `--help` and the default dry run are inert: no configuration or credential is loaded,
 *   no transport is opened, nothing is sent, and nothing is written.
 * - `--live` seals sanitized evidence into a new run directory under
 *   `data/research/cpmm-lp-screens/` and verifies it offline; `--verify` is credential-free.
 * - A result is evidence for target selection only. It is not qualification and is never carried
 *   into a capture. Every non-certification below stays literal `false`.
 */

import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PublicKey } from "@solana/web3.js";
import { validateCpmmPoolAccountResponse } from "../candidate-scanner/CpmmPoolAccountAcquisition.js";
import {
  PaperRequestSession,
  type PaperRequestExchangeEvidence,
  type PaperRequestLedgerEntry,
  type PaperRequestSessionLimits,
  type PaperRequestSessionOptions,
  type PaperRequestSessionTimers,
} from "../candidate-scanner/PaperRequestSession.js";
import {
  CPMM_LP_EVIDENCE_POLICY,
  evaluateRaydiumCpmmLpEvidence,
  type CpmmLpEvidenceResult,
  type CpmmLpRawEvidence,
} from "../candidate-scanner/RaydiumCpmmLpEvidence.js";
import {
  RAYDIUM_CPMM_PROGRAM_ID,
  WSOL_MINT,
} from "../candidate-scanner/RaydiumCpmmPoolStateAdapter.js";
import { findWorkspaceRoot } from "../paper/CanonicalPaths.js";
import { parseRaydiumCpmmAccount } from "../research/pilot/RaydiumCpmmParser.js";
import { verifyCpmmPoolAcquisitionForBinding } from "./cpmm-pool-acquisition-evidence.js";
import { isSolanaAddress } from "./cpmm-pool-activity-check.js";
import { CPMM_LP_SCREEN_COMPONENT_VERSIONS } from "./cpmm-lp-screen-components.js";
import { deriveEvidenceSecrets, sanitizeEvidenceBytes } from "./evidence-credential-sanitizer.js";

// ---------------------------------------------------------------------------------------------
// Fixed constants
// ---------------------------------------------------------------------------------------------

export const LP_SCREEN_ROOT_SEGMENTS = ["data", "research", "cpmm-lp-screens"] as const;
export const LP_SCREEN_ACQUISITION_ROOT_SEGMENTS = [
  "data",
  "research",
  "cpmm-acquisitions",
] as const;
export const LP_SCREEN_RUN_ID = /^cpmm-lp-screen-[0-9]{2}$/;
export const LP_SCREEN_VERSION = 1 as const;

export const LP_SCREEN_LIMITS = Object.freeze({
  lifetimeMs: 25_000,
  requestTimeoutMs: 10_000,
  pacingMs: 2_500,
  maxResponseBytes: 16_384,
  retainedPathRequests: 1,
  discoveryPathRequests: 2,
});
export const LP_SCREEN_THRESHOLD_BASIS_POINTS = 9_000;

export const LP_SCREEN_PURPOSES = Object.freeze({
  discovery: "CPMM_LP_SCREEN_DISCOVERY",
  batch: "CPMM_LP_SCREEN_BATCH",
});
export const LP_SCREEN_FILES = Object.freeze({
  plan: "plan.json",
  ledger: "ledger.json",
  screen: "screen.json",
  discovery: "exchanges/discovery.json",
  batch: "exchanges/lp-batch.json",
  manifest: "evidence-manifest.json",
});
export const LP_SCREEN_KINDS = Object.freeze({
  plan: "CPMM_LP_SCREEN_PLAN",
  ledger: "CPMM_LP_SCREEN_LEDGER",
  exchange: "CPMM_LP_SCREEN_EXCHANGE",
  screen: "CPMM_LP_SCREEN",
  manifest: "CPMM_LP_SCREEN_MANIFEST",
});

export const LP_SCREEN_EXIT_CODES = Object.freeze({
  OK: 0,
  INVALID: 1,
  EVIDENCE_LIMITED: 2,
  NO_SCREEN_RESULT: 3,
  CONTRADICTION: 4,
  SEAL_FAILED: 5,
  CANCELLED: 6,
  CLEANUP_FAILED: 7,
});

export const LP_SCREEN_NON_CERTIFICATIONS = Object.freeze({
  lpQualifiedAtDecisionEstablished: false,
  lockedLpCounted: false,
  currentActivityEstablished: false,
  authorityRequirementsEstablished: false,
  providerRequirementsEstablished: false,
  qualificationEligible: false,
  admissionEligible: false,
  strategyAdmissionEligible: false,
  replayableCaptureEstablished: false,
} as const);

export const LP_SCREEN_LIMITATIONS = Object.freeze([
  "One provider context slot, not an atomic or cluster-tip read.",
  "A deposit after S lowers the share.",
  "The evaluator's unresolved uncertainties carry over unchanged: bytecode correspondence to b3187ae, locks not counted, SPL Token only.",
  "The candidate mint account is not read; candidate-mint authorities stay in the V4 capture.",
  "A pass is evidence for target selection only; only a capture's own check at its own D counts.",
]);

export const LP_SCREEN_APPROVAL_STATUS =
  "NOT_APPROVED: each screen run needs its own operator packet and explicit approval" as const;
export const LP_SCREEN_LIVE_FLAG_MEANING =
  "--live only selects the acquiring mode; it is not, and does not record, operator approval" as const;

export const LP_SCREEN_SIGNALS = ["SIGINT", "SIGTERM"] as const;
export type LpScreenSignal = (typeof LP_SCREEN_SIGNALS)[number];
export const LP_SCREEN_SHUTDOWN_GRACE_MS = 5_000;
export const LP_SCREEN_SHUTDOWN_FORCED_NOTICE = "[CPMM_LP_SCREEN_SHUTDOWN_FORCED]" as const;

const POOL_LP_MINT_SEED = "pool_lp_mint";
const MAX_EVIDENCE_FILE_BYTES = 1_048_576;

export type LpScreenPath = "RETAINED" | "DISCOVERY";
export type LpScreenCancelPhase =
  | "BEFORE_DISPATCH"
  | "DURING_DISCOVERY"
  | "BETWEEN_REQUESTS"
  | "DURING_BATCH"
  | "AFTER_BATCH_SETTLED";
export type LpScreenResultValue = "PASS" | "FAIL" | "NOT_EVALUATED";

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const sha256 = (v: string | Uint8Array): string => createHash("sha256").update(v).digest("hex");
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isPositiveSafeInteger = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const isNonNegativeSafeInteger = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const HEX64 = /^[0-9a-f]{64}$/;
const SESSION_CODE = /^[A-Z0-9_]{1,64}$/;
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Sorted-key JSON, for comparing recorded and recomputed sections independent of key order. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (isRecord(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** Strict canonical base64, or null. */
function decodeCanonicalBase64(text: string): Buffer | null {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  const bytes = Buffer.from(text, "base64");
  return bytes.toString("base64") === text ? bytes : null;
}

const plainCopy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// ---------------------------------------------------------------------------------------------
// Requests, LP mint, discovery classification and the batch-input rebuild
// ---------------------------------------------------------------------------------------------

/** The acquisition's `CPMM_POOL_VAULT_DISCOVERY` form: `getMultipleAccounts([pool])`, no floor. */
export function lpScreenDiscoveryRequestBody(id: number, poolAddress: string): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getMultipleAccounts",
    params: [[poolAddress], { commitment: "confirmed", encoding: "base64" }],
  });
}

/** The Stage 4c `LP_BATCH` form: `[pool, vault0, vault1, lpMint]`, confirmed, base64, floor. */
export function lpScreenBatchRequestBody(
  id: number,
  keys: readonly string[],
  minContextSlot: number,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "getMultipleAccounts",
    params: [[...keys], { commitment: "confirmed", encoding: "base64", minContextSlot }],
  });
}

/** The canonical LP mint: PDA(`pool_lp_mint`, pool) of the CPMM program. */
export async function cpmmLpMintAddress(poolAddress: string): Promise<string> {
  const [pda] = await PublicKey.findProgramAddress(
    [Buffer.from(POOL_LP_MINT_SEED), new PublicKey(poolAddress).toBytes()],
    new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
  );
  return pda.toBase58();
}

export interface LpScreenBatchInputs {
  readonly vault0: string;
  readonly vault1: string;
  readonly lpMint: string;
  readonly contextSlot: number;
}
export type LpScreenRebuild =
  | { readonly ok: true; readonly inputs: LpScreenBatchInputs }
  | { readonly ok: false; readonly code: string };

/**
 * §4.2: the batch inputs come only from the discovery response, exactly as received. Used by both
 * `--live` and `--verify`. Returns the inputs or one deterministic refusal code.
 */
export async function reconstructBatchInputs(
  discoveryBytes: Uint8Array,
  sentJsonRpcId: number,
  poolAddress: string,
  candidateMint: string,
): Promise<LpScreenRebuild> {
  const refuse = (code: string): LpScreenRebuild => ({ ok: false, code });
  const check = validateCpmmPoolAccountResponse(discoveryBytes, sentJsonRpcId, [poolAddress]);
  if (!check.ok) return refuse(`RESPONSE_${check.code}`);
  const account = check.accounts[0];
  if (account === undefined) return refuse("RESPONSE_ACCOUNT_MISSING:POOL");
  const parsed = parseRaydiumCpmmAccount(
    account.data,
    poolAddress,
    account.ownerProgramId,
    check.slot,
  );
  if (!parsed.ok) return refuse(`POOL_PARSE_${parsed.category}`);
  const state = parsed.state;
  if (state.lpMint !== (await cpmmLpMintAddress(poolAddress))) return refuse("LP_MINT_NOT_PDA");
  const mints = [state.token0Mint, state.token1Mint];
  if (candidateMint === WSOL_MINT || !mints.includes(candidateMint) || !mints.includes(WSOL_MINT)) {
    return refuse("POOL_MINTS_NOT_CANDIDATE_AND_WSOL");
  }
  if (!isPositiveSafeInteger(check.slot)) return refuse("RESPONSE_CONTEXT_SLOT_INVALID");
  return {
    ok: true,
    inputs: {
      vault0: state.token0Vault,
      vault1: state.token1Vault,
      lpMint: state.lpMint,
      contextSlot: check.slot,
    },
  };
}

interface EntryStatus {
  readonly httpStatus: number | null;
  readonly bodyComplete: boolean;
  readonly error: string | null;
}

/**
 * §4.2 rules 1 to 3, applied to the settled discovery entry before any rebuild. Returns the
 * `NO_BATCH` detail, or null when the rebuild (rule 4) applies.
 */
export function classifyDiscoveryEntry(entry: EntryStatus): string | null {
  if (entry.httpStatus === null) return `DISCOVERY_TRANSPORT:${entry.error ?? "NO_RESPONSE"}`;
  if (entry.httpStatus !== 200) return `DISCOVERY_HTTP:${entry.httpStatus}`;
  if (!entry.bodyComplete || entry.error !== null) {
    return `DISCOVERY_BODY_INCOMPLETE:${entry.error ?? "BODY_INCOMPLETE"}`;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Evaluation and the recorded screen section (§5)
// ---------------------------------------------------------------------------------------------

export interface LpScreenBatchPlan {
  readonly requestedAddresses: readonly [string, string, string, string];
  readonly minContextSlot: number;
}

/** The retained bytes as parsed (§5.2): JSON when they parse, otherwise the unparsed value. */
function responseValueOf(body: Uint8Array | null): unknown {
  if (body === null) return null;
  let text: string;
  try {
    text = strictUtf8.decode(body);
  } catch {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

interface LedgerTiming {
  readonly jsonRpcId: number | string | null;
  readonly dispatchedAtMs: number;
  readonly completedAtMs: number | null;
  readonly httpStatus: number | null;
  readonly bodyComplete: boolean;
}

export async function evaluateLpScreenBatch(input: {
  readonly poolAddress: string;
  readonly candidateMint: string;
  readonly screenInstantMs: number;
  readonly batch: LpScreenBatchPlan;
  readonly entry: LedgerTiming;
  readonly body: Uint8Array | null;
}): Promise<CpmmLpEvidenceResult> {
  return evaluateRaydiumCpmmLpEvidence({
    executionContext: "PAPER_SIMULATION",
    target: { poolAddress: input.poolAddress, candidateMint: input.candidateMint },
    decisionTimeMs: input.screenInstantMs,
    minimumContextSlot: input.batch.minContextSlot,
    evidence: {
      requestedAddresses: input.batch.requestedAddresses,
      expectedRequestId: input.entry.jsonRpcId,
      dispatchedAtMs: input.entry.dispatchedAtMs,
      completedAtMs: input.entry.completedAtMs,
      httpStatus: input.entry.httpStatus,
      bodyComplete: input.entry.bodyComplete,
      response: responseValueOf(input.body),
    } as unknown as CpmmLpRawEvidence,
  });
}

export interface LpScreenSection {
  readonly evaluation: {
    readonly status: string;
    readonly code: string | null;
    readonly binding: unknown;
    readonly facts: unknown;
    readonly provenance: unknown;
  } | null;
  readonly screenResult: LpScreenResultValue;
  readonly notEvaluatedReason: string | null;
  readonly burnedShare: { readonly burned: string; readonly issued: string } | null;
  readonly burnedShareBasisPoints: number | null;
  readonly marginBasisPoints: number | null;
}

/** §5.2: the evaluator's result kept unchanged, plus the screen fields. Shared by live and verify. */
export function lpScreenSection(
  evaluation: CpmmLpEvidenceResult | null,
  screenInstantMs: number | null,
  deadlineMs: number,
  outcome: string,
): LpScreenSection {
  if (evaluation === null || screenInstantMs === null) {
    return {
      evaluation: null,
      screenResult: "NOT_EVALUATED",
      notEvaluatedReason: outcome,
      burnedShare: null,
      burnedShareBasisPoints: null,
      marginBasisPoints: null,
    };
  }
  const facts = evaluation.facts;
  const burnedShare =
    facts !== null && facts.burned !== null && facts.issued !== null
      ? { burned: facts.burned, issued: facts.issued }
      : null;
  const issued = burnedShare === null ? 0n : BigInt(burnedShare.issued);
  const basisPoints =
    burnedShare === null || issued <= 0n
      ? null
      : Number((10_000n * BigInt(burnedShare.burned)) / issued);
  let screenResult: LpScreenResultValue = "NOT_EVALUATED";
  let notEvaluatedReason: string | null = null;
  if (screenInstantMs >= deadlineMs) {
    notEvaluatedReason = "SCREEN_INSTANT_AFTER_DEADLINE";
  } else if (evaluation.status === "QUALIFIED") {
    screenResult = "PASS";
  } else if (evaluation.status === "BELOW_THRESHOLD") {
    screenResult = "FAIL";
  } else {
    notEvaluatedReason = `EVALUATOR_REFUSED:${evaluation.code ?? "UNKNOWN"}`;
  }
  return {
    evaluation: plainCopy({
      status: evaluation.status,
      code: evaluation.code,
      binding: evaluation.binding,
      facts: evaluation.facts,
      provenance: evaluation.provenance,
    }),
    screenResult,
    notEvaluatedReason,
    burnedShare,
    burnedShareBasisPoints: basisPoints,
    marginBasisPoints:
      screenResult === "PASS" && basisPoints !== null
        ? basisPoints - LP_SCREEN_THRESHOLD_BASIS_POINTS
        : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Credential handling (reused sanitizer; decoded base64, including account data, is scanned too)
// ---------------------------------------------------------------------------------------------

const BASE64_RUN = /[A-Za-z0-9+/]{8,}={0,2}/g;

function sanitizerFlags(bytes: Uint8Array, secrets: readonly string[]): boolean {
  if (bytes.length === 0) return false;
  try {
    const r = sanitizeEvidenceBytes(bytes, secrets, { partial: false, parseJson: false });
    return r.status === "WITHHELD" || r.redacted;
  } catch {
    return true;
  }
}

/** True when the bytes, or any base64 run in them decoded once, carry a credential. */
export function carriesLpScreenCredential(bytes: Uint8Array, secrets: readonly string[]): boolean {
  if (secrets.length === 0) return false;
  if (sanitizerFlags(bytes, secrets)) return true;
  const text = Buffer.from(bytes).toString("latin1");
  for (const m of text.matchAll(BASE64_RUN)) {
    if (sanitizerFlags(Buffer.from(m[0], "base64"), secrets)) return true;
  }
  return false;
}

type StoredState = "ORIGINAL" | "REDACTED" | "WITHHELD" | "NOT_CAPTURED";

function scrubBody(
  body: Buffer,
  bodyState: string,
  secrets: readonly string[],
): {
  readonly state: StoredState;
  readonly withheldReason: string | null;
  readonly stored: Buffer | null;
} {
  const withheld = (reason: string) => ({
    state: "WITHHELD" as const,
    withheldReason: reason,
    stored: null,
  });
  if (secrets.length === 0 || body.length === 0) {
    return { state: "ORIGINAL", withheldReason: null, stored: Buffer.from(body) };
  }
  let r: ReturnType<typeof sanitizeEvidenceBytes>;
  try {
    r = sanitizeEvidenceBytes(body, secrets, {
      partial: bodyState === "PARTIAL_OVERFLOW",
      parseJson: bodyState === "COMPLETE",
    });
  } catch {
    return withheld("SANITIZER_REFUSED");
  }
  if (r.status === "WITHHELD") return withheld(String(r.reason));
  const stored = Buffer.from(r.stored, r.encoding);
  if (!r.redacted && sha256(stored) !== sha256(body)) return withheld("STORED_BYTES_DIVERGED");
  if (carriesLpScreenCredential(stored, secrets)) return withheld("DECODED_CREDENTIAL");
  return { state: r.redacted ? "REDACTED" : "ORIGINAL", withheldReason: null, stored };
}

// ---------------------------------------------------------------------------------------------
// The bounded requests (§4) and the screen instant (§5.1)
// ---------------------------------------------------------------------------------------------

export interface LpScreenDiscoveryDerivation {
  readonly classification: string | null;
  readonly rebuild: LpScreenRebuild | null;
}

export interface LpScreenRun {
  readonly path: LpScreenPath;
  readonly poolAddress: string;
  readonly candidateMint: string;
  readonly T0: number;
  readonly deadlineMs: number;
  readonly ledger: readonly PaperRequestLedgerEntry[];
  readonly exchanges: ReadonlyMap<number, PaperRequestExchangeEvidence>;
  readonly outcome: string;
  readonly cancelRequestedAtMs: number | null;
  readonly screenInstantMs: number | null;
  readonly discovery: LpScreenDiscoveryDerivation | null;
  readonly batchInputs: LpScreenBatchPlan | null;
  readonly screen: LpScreenSection;
}

export type LpScreenSessionFactory = (options: PaperRequestSessionOptions) => PaperRequestSession;

export interface LpScreenRequestInput {
  readonly path: LpScreenPath;
  readonly poolAddress: string;
  readonly candidateMint: string;
  /** Retained path only: the acquisition's vaults and context slot `A`. */
  readonly retained: {
    readonly vault0: string;
    readonly vault1: string;
    readonly contextSlot: number;
  } | null;
  readonly rpcUrl: string;
  readonly fetchFn: typeof fetch;
  readonly clock: () => number;
  readonly timers: PaperRequestSessionTimers;
  readonly abortSignal?: AbortSignal | undefined;
  readonly createSession?: LpScreenSessionFactory | undefined;
}

const notDispatchedOutcome = (error: string | null, stopReason: string | null): string =>
  error === "LIFETIME_EXPIRED" || stopReason === "LIFETIME_EXPIRED"
    ? "NO_BATCH:DEADLINE_BEFORE_DISPATCH"
    : `NO_BATCH:DISPATCH_REFUSED:${error ?? "UNKNOWN"}`;

/** Opens one session (T0 = its `openedAtMs`), sends at most the path's requests, takes `S` once. */
export async function runLpScreenRequests(o: LpScreenRequestInput): Promise<LpScreenRun> {
  const L = LP_SCREEN_LIMITS;
  const n = o.path === "RETAINED" ? L.retainedPathRequests : L.discoveryPathRequests;
  const limits: PaperRequestSessionLimits = {
    lifetimeMs: L.lifetimeMs,
    maxHttpAttempts: n,
    requestTimeoutMs: L.requestTimeoutMs,
    lanes: {
      SOLANA_RPC: { maxAttempts: n, pacingMs: L.pacingMs, maxResponseBytes: L.maxResponseBytes },
      RUGCHECK: { maxAttempts: 0, pacingMs: 5_000, maxResponseBytes: 1 },
      SOLANA_TRACKER: { maxAttempts: 0, pacingMs: 5_000, maxResponseBytes: 1 },
      DEXSCREENER: { maxAttempts: 0, pacingMs: 1_000, maxResponseBytes: 1 },
    },
  };
  const exchanges = new Map<number, PaperRequestExchangeEvidence>();
  const create =
    o.createSession ?? ((opts: PaperRequestSessionOptions) => new PaperRequestSession(opts));
  const session = create({
    executionContext: "PAPER_SIMULATION",
    fetchFn: o.fetchFn,
    limits,
    clock: o.clock,
    timers: o.timers,
    onExchangeComplete: (e) => {
      exchanges.set(e.entry.seq, e);
      phase =
        e.entry.purpose === LP_SCREEN_PURPOSES.batch ? "AFTER_BATCH_SETTLED" : "BETWEEN_REQUESTS";
    },
  });

  let phase: LpScreenCancelPhase = "BEFORE_DISPATCH";
  let cancel: { readonly atMs: number; readonly phase: LpScreenCancelPhase } | null = null;
  let screenInstantTaken = false;
  const onAbort = () => {
    // A signal after S does not change the outcome.
    if (screenInstantTaken) return;
    if (cancel === null) cancel = { atMs: o.clock(), phase };
    session.stop("CALLER_CANCELLED");
  };

  session.open();
  // §4.4: T0 and the deadline are the session's own recorded values, never a separate reading.
  const status = session.getStatus();
  const T0 = status.openedAtMs;
  const deadlineMs = status.deadlineMs;
  if (!isPositiveSafeInteger(T0) || !isPositiveSafeInteger(deadlineMs)) {
    session.stop("LP_SCREEN_SESSION_INVALID");
    throw new Error("[LP_SCREEN_SESSION_INVALID] the session did not record its open time");
  }
  o.abortSignal?.addEventListener("abort", onAbort, { once: true });
  if (o.abortSignal?.aborted) onAbort();
  const waitSignals = o.abortSignal ? [o.abortSignal] : [];
  const send = (purpose: string, body: string, id: number, dispatchedPhase: LpScreenCancelPhase) =>
    session.dispatch({
      lane: "SOLANA_RPC",
      owner: "SECURITY",
      purpose,
      requestedIdentity: o.poolAddress,
      url: o.rpcUrl,
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      jsonRpcId: id,
      waitSignals,
      onDispatched: () => {
        phase = dispatchedPhase;
      },
      timeoutMs: L.requestTimeoutMs,
      maxResponseBytes: L.maxResponseBytes,
    });

  const lpMint = await cpmmLpMintAddress(o.poolAddress);
  let outcome: string | null = null;
  let discovery: LpScreenDiscoveryDerivation | null = null;
  let batchInputs: LpScreenBatchPlan | null = null;
  let screenInstantMs: number | null = null;
  let evaluation: CpmmLpEvidenceResult | null = null;

  try {
    let inputs: LpScreenBatchPlan | null = null;
    if (o.path === "RETAINED") {
      if (o.retained === null) throw new Error("[LP_SCREEN_RETAINED_INPUTS_MISSING]");
      inputs = {
        requestedAddresses: [o.poolAddress, o.retained.vault0, o.retained.vault1, lpMint],
        minContextSlot: o.retained.contextSlot,
      };
    } else if (cancel === null) {
      const id = session.nextJsonRpcId();
      const ex = await send(
        LP_SCREEN_PURPOSES.discovery,
        lpScreenDiscoveryRequestBody(id, o.poolAddress),
        id,
        "DURING_DISCOVERY",
      );
      if (!ex.dispatched) {
        outcome = notDispatchedOutcome(ex.error ?? null, session.getStopReason());
      } else {
        const entry = session.getLedgerSince(0)[0]!;
        const classification = classifyDiscoveryEntry(entry);
        if (classification !== null) {
          discovery = { classification, rebuild: null };
          outcome = `NO_BATCH:${classification}`;
        } else {
          const body = exchanges.get(entry.seq)?.body ?? Buffer.alloc(0);
          const rebuild = await reconstructBatchInputs(body, id, o.poolAddress, o.candidateMint);
          discovery = { classification: null, rebuild };
          if (!rebuild.ok) outcome = `DISCOVERY_REFUSED:${rebuild.code}`;
          else {
            inputs = {
              requestedAddresses: [
                o.poolAddress,
                rebuild.inputs.vault0,
                rebuild.inputs.vault1,
                rebuild.inputs.lpMint,
              ],
              minContextSlot: rebuild.inputs.contextSlot,
            };
          }
        }
      }
    }

    if (outcome === null && inputs !== null && cancel === null) {
      const id = session.nextJsonRpcId();
      const ex = await send(
        LP_SCREEN_PURPOSES.batch,
        lpScreenBatchRequestBody(id, inputs.requestedAddresses, inputs.minContextSlot),
        id,
        "DURING_BATCH",
      );
      if (!ex.dispatched) {
        outcome = notDispatchedOutcome(ex.error ?? null, session.getStopReason());
      } else {
        // The recorded batch inputs are those of a dispatched batch only (the verifier's step 7).
        batchInputs = inputs;
        // §5.1: the step that takes S first checks for a recorded cancellation.
        if (cancel === null) {
          screenInstantMs = o.clock();
          screenInstantTaken = true;
          const entries = session.getLedgerSince(0);
          const entry = entries[entries.length - 1]!;
          const ev = exchanges.get(entry.seq);
          evaluation = await evaluateLpScreenBatch({
            poolAddress: o.poolAddress,
            candidateMint: o.candidateMint,
            screenInstantMs,
            batch: inputs,
            entry,
            body: ev === undefined || ev.bodyState === "NOT_READ" ? null : ev.body,
          });
          outcome = "EVALUATED";
        }
      }
    }
  } finally {
    o.abortSignal?.removeEventListener("abort", onAbort);
    session.stop("LP_SCREEN_FINISHED");
  }

  const recordedCancel = cancel as {
    readonly atMs: number;
    readonly phase: LpScreenCancelPhase;
  } | null;
  if (!screenInstantTaken && recordedCancel !== null) outcome = `CANCELLED:${recordedCancel.phase}`;
  const finalOutcome = outcome ?? "NO_BATCH:DISPATCH_REFUSED:UNKNOWN";
  return {
    path: o.path,
    poolAddress: o.poolAddress,
    candidateMint: o.candidateMint,
    T0,
    deadlineMs,
    ledger: session.getLedgerSince(0).map((e) => ({ ...e })),
    exchanges,
    outcome: finalOutcome,
    cancelRequestedAtMs: screenInstantTaken ? null : (recordedCancel?.atMs ?? null),
    screenInstantMs,
    discovery,
    batchInputs,
    screen: lpScreenSection(
      finalOutcome === "EVALUATED" ? evaluation : null,
      screenInstantMs,
      deadlineMs,
      finalOutcome,
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// Records and sealing (§6)
// ---------------------------------------------------------------------------------------------

const LEDGER_FIELDS = [
  "seq",
  "lane",
  "owner",
  "purpose",
  "requestedIdentity",
  "jsonRpcId",
  "dispatchedAtMs",
  "completedAtMs",
  "httpStatus",
  "bodyComplete",
  "error",
] as const;

function ledgerRecord(ledger: readonly PaperRequestLedgerEntry[]) {
  return {
    kind: LP_SCREEN_KINDS.ledger,
    version: LP_SCREEN_VERSION,
    entries: ledger.map((e) => Object.fromEntries(LEDGER_FIELDS.map((f) => [f, e[f]]))),
  };
}

function exchangeRecord(
  entry: PaperRequestLedgerEntry,
  evidence: PaperRequestExchangeEvidence | undefined,
  requestBody: string,
  secrets: readonly string[],
) {
  const bodyState = evidence?.bodyState ?? "NOT_READ";
  const body = bodyState === "NOT_READ" ? null : (evidence?.body ?? null);
  let response: Record<string, unknown>;
  if (body === null) {
    response = {
      bodyState: "NOT_READ",
      maxResponseBytes: LP_SCREEN_LIMITS.maxResponseBytes,
      observedBytes: evidence?.observedBodyBytes ?? null,
      retainedBytes: 0,
      retainedSha256: null,
      state: "NOT_CAPTURED",
      withheldReason: null,
      storedBase64: null,
      storedBytes: null,
      storedSha256: null,
    };
  } else {
    const s = scrubBody(body, bodyState, secrets);
    response = {
      bodyState,
      maxResponseBytes: LP_SCREEN_LIMITS.maxResponseBytes,
      observedBytes: evidence?.observedBodyBytes ?? null,
      retainedBytes: body.length,
      retainedSha256: sha256(body),
      state: s.state,
      withheldReason: s.withheldReason,
      storedBase64: s.stored === null ? null : s.stored.toString("base64"),
      storedBytes: s.stored === null ? null : s.stored.length,
      storedSha256: s.stored === null ? null : sha256(s.stored),
    };
  }
  return {
    kind: LP_SCREEN_KINDS.exchange,
    version: LP_SCREEN_VERSION,
    seq: entry.seq,
    purpose: entry.purpose,
    jsonRpcId: entry.jsonRpcId,
    httpStatus: entry.httpStatus,
    bodyComplete: entry.bodyComplete,
    error: entry.error,
    completedAtMs: entry.completedAtMs,
    request: { body: requestBody, sha256: sha256(requestBody) },
    response,
  };
}

function screenRecord(plan: LpScreenPlanFile, run: LpScreenRun, sealStartMs: number) {
  return {
    kind: LP_SCREEN_KINDS.screen,
    version: LP_SCREEN_VERSION,
    runId: plan.runId,
    path: run.path,
    target: { poolAddress: run.poolAddress, candidateMint: run.candidateMint },
    outcome: run.outcome,
    T0: run.T0,
    deadlineMs: run.deadlineMs,
    cancelRequestedAtMs: run.cancelRequestedAtMs,
    S: run.screenInstantMs,
    sealStartMs,
    discovery: run.discovery,
    batchInputs: run.batchInputs,
    screen: run.screen,
    nonCertifications: LP_SCREEN_NON_CERTIFICATIONS,
    limitations: LP_SCREEN_LIMITATIONS,
  };
}

export type LpScreenFileWriter = (
  file: string,
  content: string,
  options: { readonly encoding: "utf8"; readonly flag: "wx" },
) => void;

export type LpScreenSealResult =
  | { readonly ok: true; readonly manifestSha256: string; readonly sealStartMs: number }
  | {
      readonly ok: false;
      readonly status: "SEAL_REFUSED" | "ARTIFACT_WRITE_FAILED";
      readonly reason: string;
    };

/** Writes every file with exclusive create into the already created run directory. */
export function sealLpScreenEvidence(input: {
  readonly outDir: string;
  readonly plan: LpScreenPlanFile;
  readonly run: LpScreenRun;
  readonly secrets: readonly string[];
  readonly clock: () => number;
  readonly writeFile?: LpScreenFileWriter | undefined;
}): LpScreenSealResult {
  const sealStartMs = input.clock();
  const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
  const contents: [string, string][] = [
    [LP_SCREEN_FILES.plan, json(input.plan)],
    [LP_SCREEN_FILES.ledger, json(ledgerRecord(input.run.ledger))],
  ];
  for (const entry of input.run.ledger) {
    const evidence = input.run.exchanges.get(entry.seq);
    const file =
      entry.purpose === LP_SCREEN_PURPOSES.discovery
        ? LP_SCREEN_FILES.discovery
        : LP_SCREEN_FILES.batch;
    contents.push([
      file,
      json(exchangeRecord(entry, evidence, evidence?.requestBody ?? "", input.secrets)),
    ]);
  }
  contents.push([LP_SCREEN_FILES.screen, json(screenRecord(input.plan, input.run, sealStartMs))]);

  for (const [name, text] of contents) {
    if (carriesLpScreenCredential(Buffer.from(text, "utf8"), input.secrets)) {
      return {
        ok: false,
        status: "SEAL_REFUSED",
        reason: `a credential would be persisted in ${name}`,
      };
    }
  }

  const write = input.writeFile ?? ((f, c, opts) => writeFileSync(f, c, opts));
  try {
    if (contents.some(([name]) => name.startsWith("exchanges/"))) {
      mkdirSync(path.join(input.outDir, "exchanges"));
    }
    const files = contents.map(([name, text]) => {
      write(path.join(input.outDir, ...name.split("/")), text, { encoding: "utf8", flag: "wx" });
      return { path: name, sha256: sha256(text), bytes: Buffer.byteLength(text, "utf8") };
    });
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const manifest = json({
      kind: LP_SCREEN_KINDS.manifest,
      version: LP_SCREEN_VERSION,
      files,
    });
    write(path.join(input.outDir, LP_SCREEN_FILES.manifest), manifest, {
      encoding: "utf8",
      flag: "wx",
    });
    return { ok: true, manifestSha256: sha256(manifest), sealStartMs };
  } catch (err) {
    return {
      ok: false,
      status: "ARTIFACT_WRITE_FAILED",
      reason:
        err instanceof Error && typeof (err as NodeJS.ErrnoException).code === "string"
          ? String((err as NodeJS.ErrnoException).code)
          : "WRITE_FAILED",
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Plan (§6.4)
// ---------------------------------------------------------------------------------------------

export interface LpScreenAcquisitionDependency {
  readonly path: string;
  readonly manifestSha256: string;
  readonly contextSlot: number;
  readonly vault0: string;
  readonly vault1: string;
}

export function buildLpScreenPlan(input: {
  readonly mode: "DRY_RUN" | "LIVE";
  readonly runId: string;
  readonly outDir: string;
  readonly poolAddress: string;
  readonly candidateMint: string;
  readonly lpMint: string;
  readonly path: LpScreenPath;
  readonly acquisition: LpScreenAcquisitionDependency | null;
}) {
  const batchKeys =
    input.path === "RETAINED" && input.acquisition !== null
      ? [input.poolAddress, input.acquisition.vault0, input.acquisition.vault1, input.lpMint]
      : [
          input.poolAddress,
          "<token0Vault from discovery>",
          "<token1Vault from discovery>",
          input.lpMint,
        ];
  const batch = {
    purpose: LP_SCREEN_PURPOSES.batch,
    rpcMethod: "getMultipleAccounts",
    keys: batchKeys,
    options: { commitment: "confirmed", encoding: "base64" },
    minContextSlot:
      input.path === "RETAINED" && input.acquisition !== null
        ? input.acquisition.contextSlot
        : "<discovery context slot>",
  };
  return {
    kind: LP_SCREEN_KINDS.plan,
    version: LP_SCREEN_VERSION,
    executionContext: "PAPER_RESEARCH_LP_SCREEN_ONLY",
    evaluatorExecutionContext: "PAPER_SIMULATION",
    mode: input.mode,
    approval: LP_SCREEN_APPROVAL_STATUS,
    liveFlag: LP_SCREEN_LIVE_FLAG_MEANING,
    runId: input.runId,
    outDir: input.outDir,
    target: { poolAddress: input.poolAddress, candidateMint: input.candidateMint },
    lpMint: input.lpMint,
    lpMintDerivation: `PDA("${POOL_LP_MINT_SEED}", pool) of ${RAYDIUM_CPMM_PROGRAM_ID}`,
    path: input.path,
    acquisition: input.acquisition,
    requests:
      input.path === "RETAINED"
        ? [batch]
        : [
            {
              purpose: LP_SCREEN_PURPOSES.discovery,
              rpcMethod: "getMultipleAccounts",
              keys: [input.poolAddress],
              options: { commitment: "confirmed", encoding: "base64" },
              minContextSlot: null,
            },
            batch,
          ],
    endpoint:
      "SOLANA_RPC_URL: required, https, no fragment (configuration; never printed or stored)",
    limits: LP_SCREEN_LIMITS,
    policy: {
      evaluator: "evaluateRaydiumCpmmLpEvidence",
      policyId: CPMM_LP_EVIDENCE_POLICY.id,
      threshold: "100 * burned >= 90 * issued",
      maxEvidenceAgeMs: CPMM_LP_EVIDENCE_POLICY.maxEvidenceAgeMs,
      definitiveResultRequires: "S < T0 + 25,000",
    },
    componentVersions: CPMM_LP_SCREEN_COMPONENT_VERSIONS,
    nonCertifications: LP_SCREEN_NON_CERTIFICATIONS,
    limitations: LP_SCREEN_LIMITATIONS,
  };
}

export type LpScreenPlan = ReturnType<typeof buildLpScreenPlan>;
export type LpScreenPlanFile = LpScreenPlan & { readonly planDigestSha256: string };

export const lpScreenPlanDigest = (plan: unknown): string => sha256(JSON.stringify(plan));

// ---------------------------------------------------------------------------------------------
// Acquisition dependency (§4.1, §7.2)
// ---------------------------------------------------------------------------------------------

type DependencyRead =
  | {
      readonly ok: true;
      readonly manifestSha256: string;
      readonly target: { readonly poolAddress: string; readonly candidateMint: string };
      readonly poolAccount: string;
      readonly vault0: string;
      readonly vault1: string;
      readonly contextSlot: number;
    }
  | { readonly ok: false; readonly code: string };

function readAcquisitionDependency(dir: string): DependencyRead {
  let read: ReturnType<typeof verifyCpmmPoolAcquisitionForBinding>;
  try {
    read = verifyCpmmPoolAcquisitionForBinding(dir);
  } catch {
    return { ok: false, code: "ACQUISITION_NOT_VERIFIED" };
  }
  const v = read.verification;
  if (
    v.integrity !== "VERIFIED" ||
    v.computed !== "ACQUIRED_REPRODUCED" ||
    read.context === null ||
    typeof read.manifestSha256 !== "string"
  ) {
    return { ok: false, code: "ACQUISITION_NOT_VERIFIED" };
  }
  const accounts = read.context.accounts;
  const at = (position: string) => accounts.find((a) => a.position === position);
  const pool = at("POOL");
  const vault0 = at("VAULT0");
  const vault1 = at("VAULT1");
  const slots = new Set(accounts.map((a) => a.slot));
  const [slot] = [...slots];
  if (!pool || !vault0 || !vault1 || slots.size !== 1 || !isPositiveSafeInteger(slot)) {
    return { ok: false, code: "ACQUISITION_NOT_VERIFIED" };
  }
  return {
    ok: true,
    manifestSha256: read.manifestSha256,
    target: {
      poolAddress: read.context.target.poolAddress,
      candidateMint: read.context.target.candidateMint,
    },
    poolAccount: pool.address,
    vault0: vault0.address,
    vault1: vault1.address,
    contextSlot: slot,
  };
}

// ---------------------------------------------------------------------------------------------
// Offline verification (§7)
// ---------------------------------------------------------------------------------------------

export type LpScreenComputedStatus =
  | "REPRODUCED"
  | "MISMATCH"
  | "EVIDENCE_LIMITED"
  | "NOT_RECOMPUTED";

export interface LpScreenVerification {
  readonly exitCode: number;
  /** First failure (exit 1 or 4), or null. */
  readonly failure: string | null;
  readonly computedStatus: LpScreenComputedStatus;
  readonly limitations: readonly string[];
  readonly runId: string | null;
  readonly path: LpScreenPath | null;
  readonly recorded: {
    readonly outcome: string;
    readonly screenResult: LpScreenResultValue;
    readonly notEvaluatedReason: string | null;
    readonly burnedShare: { readonly burned: string; readonly issued: string } | null;
    readonly burnedShareBasisPoints: number | null;
    readonly marginBasisPoints: number | null;
    readonly S: number | null;
  } | null;
  readonly computed: {
    readonly screenResult: LpScreenResultValue;
    readonly section: LpScreenSection;
  } | null;
}

class VerifyStop extends Error {
  constructor(
    readonly code: string,
    readonly exit: 1 | 4,
  ) {
    super(code);
  }
}
const contradiction = (code: string): never => {
  throw new VerifyStop(code, 4);
};

function readRegularFile(full: string, label: string): Buffer {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(full);
  } catch {
    return contradiction(`INTEGRITY:MISSING:${label}`);
  }
  if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1) {
    return contradiction(`INTEGRITY:NOT_REGULAR_FILE:${label}`);
  }
  if (st.size > MAX_EVIDENCE_FILE_BYTES) return contradiction(`INTEGRITY:FILE_TOO_LARGE:${label}`);
  let bytes: Buffer;
  try {
    bytes = readFileSync(full);
  } catch {
    return contradiction(`INTEGRITY:UNREADABLE:${label}`);
  }
  if (bytes.length !== st.size) return contradiction(`INTEGRITY:CHANGED_DURING_READ:${label}`);
  return bytes;
}

function parseJsonFile(bytes: Buffer, label: string): Record<string, unknown> {
  let text: string;
  try {
    text = strictUtf8.decode(bytes);
  } catch {
    return contradiction(`INTEGRITY:NOT_UTF8:${label}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return contradiction(`INTEGRITY:NOT_JSON:${label}`);
  }
  if (!isRecord(value)) return contradiction(`INTEGRITY:NOT_OBJECT:${label}`);
  return value;
}

function listEvidenceFiles(dir: string): string[] {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(dir);
  } catch {
    return contradiction("INTEGRITY:DIRECTORY_MISSING");
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return contradiction("INTEGRITY:NOT_A_DIRECTORY");
  const top = new Set(["plan.json", "ledger.json", "screen.json", "evidence-manifest.json"]);
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "exchanges") {
      const sub = path.join(dir, name);
      const s = lstatSync(sub);
      if (s.isSymbolicLink() || !s.isDirectory())
        return contradiction("INTEGRITY:EXCHANGES_NOT_DIRECTORY");
      for (const inner of readdirSync(sub)) {
        if (inner !== "discovery.json" && inner !== "lp-batch.json") {
          return contradiction(`INTEGRITY:UNEXPECTED_FILE:exchanges/${inner}`);
        }
        files.push(`exchanges/${inner}`);
      }
      continue;
    }
    if (!top.has(name)) return contradiction(`INTEGRITY:UNEXPECTED_FILE:${name}`);
    files.push(name);
  }
  return files.sort();
}

const OUTCOME_GRAMMAR =
  /^(EVALUATED|DISCOVERY_REFUSED:[A-Z0-9_:]{1,120}|NO_BATCH:DEADLINE_BEFORE_DISPATCH|NO_BATCH:DISPATCH_REFUSED:[A-Z0-9_]{1,64}|NO_BATCH:DISCOVERY_TRANSPORT:[A-Z0-9_]{1,64}|NO_BATCH:DISCOVERY_HTTP:[0-9]{3}|NO_BATCH:DISCOVERY_BODY_INCOMPLETE:[A-Z0-9_]{1,64}|CANCELLED:(BEFORE_DISPATCH|DURING_DISCOVERY|BETWEEN_REQUESTS|DURING_BATCH|AFTER_BATCH_SETTLED))$/;

const isNoBatchBeforeDispatch = (o: string) =>
  o === "NO_BATCH:DEADLINE_BEFORE_DISPATCH" || o.startsWith("NO_BATCH:DISPATCH_REFUSED:");

interface ParsedEntry {
  readonly seq: number;
  readonly purpose: string;
  readonly jsonRpcId: number;
  readonly dispatchedAtMs: number;
  readonly completedAtMs: number | null;
  readonly httpStatus: number | null;
  readonly bodyComplete: boolean;
  readonly error: string | null;
}

interface ParsedExchange {
  readonly record: Record<string, unknown>;
  readonly requestBody: string;
  readonly bodyState: string;
  readonly state: StoredState;
  /** Stored bytes when the state is ORIGINAL (equal to the retained original bytes). */
  readonly originalBytes: Buffer | null;
}

/** §7.5: byte accounting for one exchange; returns the parsed exchange. */
function checkByteAccounting(record: Record<string, unknown>, entry: ParsedEntry): ParsedExchange {
  const seq = entry.seq;
  const fail = (check: string): never => contradiction(`BYTE_ACCOUNTING_FAILED:${seq}:${check}`);
  const request = record.request;
  if (
    !isRecord(request) ||
    typeof request.body !== "string" ||
    typeof request.sha256 !== "string"
  ) {
    return contradiction(`EXCHANGE_BINDING_FAILED:${seq}:REQUEST_SHAPE`);
  }
  const r = record.response;
  if (!isRecord(r)) return fail("SHAPE");
  const bodyState = r.bodyState;
  const state = r.state;
  if (r.maxResponseBytes !== LP_SCREEN_LIMITS.maxResponseBytes) return fail("MAX_RESPONSE_BYTES");
  if (bodyState !== "COMPLETE" && bodyState !== "PARTIAL_OVERFLOW" && bodyState !== "NOT_READ") {
    return fail("BODY_STATE");
  }
  if (
    state !== "ORIGINAL" &&
    state !== "REDACTED" &&
    state !== "WITHHELD" &&
    state !== "NOT_CAPTURED"
  ) {
    return fail("STATE");
  }
  if (entry.bodyComplete !== (bodyState === "COMPLETE")) {
    return fail("BODY_COMPLETE");
  }
  const observed = r.observedBytes;
  const retained = r.retainedBytes;
  const retainedSha = r.retainedSha256;
  if (bodyState === "NOT_READ") {
    if (observed !== null && !isNonNegativeSafeInteger(observed)) return fail("OBSERVED_BYTES");
    if (retained !== 0 || retainedSha !== null) return fail("NOT_READ_RETAINED");
    if (state !== "NOT_CAPTURED") return fail("NOT_READ_STATE");
    if (r.storedBase64 !== null || r.storedBytes !== null || r.storedSha256 !== null) {
      return fail("NOT_READ_STORED");
    }
    return { record, requestBody: request.body, bodyState, state, originalBytes: null };
  }
  if (state === "NOT_CAPTURED") return fail("STATE");
  if (!isNonNegativeSafeInteger(observed) || !isNonNegativeSafeInteger(retained)) {
    return fail("BYTE_COUNTS");
  }
  if (typeof retainedSha !== "string" || !HEX64.test(retainedSha)) return fail("RETAINED_SHA256");
  const cap = LP_SCREEN_LIMITS.maxResponseBytes;
  if (bodyState === "COMPLETE") {
    if (observed !== retained || retained > cap) return fail("COMPLETE_LENGTH");
  } else {
    if (observed <= cap) return fail("OVERFLOW_OBSERVED");
    if (retained !== cap) return fail("OVERFLOW_PREFIX_LENGTH");
  }
  let stored: Buffer | null = null;
  if (state === "WITHHELD") {
    if (r.storedBase64 !== null || r.storedBytes !== null || r.storedSha256 !== null) {
      return fail("WITHHELD_STORED");
    }
  } else {
    if (typeof r.storedBase64 !== "string") return fail("STORED_MISSING");
    stored = decodeCanonicalBase64(r.storedBase64);
    if (stored === null) return fail("STORED_ENCODING");
    if (r.storedBytes !== stored.length) return fail("STORED_BYTES");
    if (r.storedSha256 !== sha256(stored)) return fail("STORED_SHA256");
    if (state === "ORIGINAL") {
      if (stored.length !== retained) {
        return fail(
          bodyState === "PARTIAL_OVERFLOW" ? "OVERFLOW_PREFIX_LENGTH" : "ORIGINAL_LENGTH",
        );
      }
      if (sha256(stored) !== retainedSha) return fail("ORIGINAL_SHA256");
    }
  }
  return {
    record,
    requestBody: request.body,
    bodyState,
    state,
    originalBytes: state === "ORIGINAL" ? stored : null,
  };
}

/** §7.4: request binding (contradictions only; the response content is not a binding check). */
function bindExchange(ex: ParsedExchange, entry: ParsedEntry, expectedBody: string | null): void {
  const rec = ex.record;
  const fail = (check: string): never =>
    contradiction(`EXCHANGE_BINDING_FAILED:${entry.seq}:${check}`);
  for (const f of [
    "seq",
    "purpose",
    "jsonRpcId",
    "httpStatus",
    "bodyComplete",
    "error",
    "completedAtMs",
  ] as const) {
    if (rec[f] !== entry[f]) fail(f.toUpperCase());
  }
  if (rec.kind !== LP_SCREEN_KINDS.exchange || rec.version !== LP_SCREEN_VERSION) fail("KIND");
  const request = rec.request as Record<string, unknown>;
  if (request.sha256 !== sha256(ex.requestBody)) fail("REQUEST_SHA256");
  if (expectedBody !== null && ex.requestBody !== expectedBody) fail("REQUEST");
}

function parseLedger(raw: Record<string, unknown>): ParsedEntry[] {
  if (
    raw.kind !== LP_SCREEN_KINDS.ledger ||
    raw.version !== LP_SCREEN_VERSION ||
    !Array.isArray(raw.entries)
  ) {
    return contradiction("LEDGER:SHAPE");
  }
  return raw.entries.map((e: unknown, i: number): ParsedEntry => {
    if (!isRecord(e)) return contradiction(`LEDGER:ENTRY_SHAPE:${i + 1}`);
    const keys = Object.keys(e).sort();
    if (canon(keys) !== canon([...LEDGER_FIELDS].sort()))
      return contradiction(`LEDGER:ENTRY_FIELDS:${i + 1}`);
    return e as unknown as ParsedEntry;
  });
}

/** §6.2 ledger validity and the deadline anchor. */
function checkLedger(
  entries: readonly ParsedEntry[],
  pathKind: LpScreenPath,
  poolAddress: string,
  T0: number,
  deadlineMs: number,
): void {
  const fail = (check: string): never => contradiction(`LEDGER:${check}`);
  if (!isPositiveSafeInteger(T0) || deadlineMs !== T0 + LP_SCREEN_LIMITS.lifetimeMs)
    fail("DEADLINE_ANCHOR");
  const purposes = entries.map((e) => e.purpose);
  const allowed =
    pathKind === "RETAINED"
      ? [[], [LP_SCREEN_PURPOSES.batch]]
      : [
          [],
          [LP_SCREEN_PURPOSES.discovery],
          [LP_SCREEN_PURPOSES.discovery, LP_SCREEN_PURPOSES.batch],
        ];
  if (!allowed.some((a) => canon(a) === canon(purposes))) fail("PURPOSES");
  let lastId = 0;
  for (const [i, e] of entries.entries()) {
    const raw = e as unknown as Record<string, unknown>;
    if (e.seq !== i + 1) fail("SEQ");
    if (raw.lane !== "SOLANA_RPC" || raw.owner !== "SECURITY") fail(`LANE_OR_OWNER:${e.seq}`);
    if (raw.requestedIdentity !== poolAddress) fail(`REQUESTED_IDENTITY:${e.seq}`);
    if (!isPositiveSafeInteger(e.jsonRpcId) || e.jsonRpcId <= lastId) fail(`JSON_RPC_ID:${e.seq}`);
    lastId = e.jsonRpcId;
    if (
      !isPositiveSafeInteger(e.dispatchedAtMs) ||
      e.dispatchedAtMs < T0 ||
      e.dispatchedAtMs >= deadlineMs
    ) {
      fail(`DISPATCH_TIME:${e.seq}`);
    }
    if (typeof e.bodyComplete !== "boolean") fail(`BODY_COMPLETE:${e.seq}`);
    if (e.error !== null && (typeof e.error !== "string" || !SESSION_CODE.test(e.error)))
      fail(`ERROR:${e.seq}`);
    if (e.completedAtMs === null) {
      if (e.bodyComplete || e.error === null) fail(`COMPLETION:${e.seq}`);
    } else if (!isPositiveSafeInteger(e.completedAtMs) || e.completedAtMs < e.dispatchedAtMs) {
      fail(`COMPLETION:${e.seq}`);
    }
    if (
      e.httpStatus !== null &&
      !(Number.isSafeInteger(e.httpStatus) && e.httpStatus >= 100 && e.httpStatus <= 599)
    ) {
      fail(`HTTP_STATUS:${e.seq}`);
    }
  }
  if (
    entries.length === 2 &&
    entries[1]!.dispatchedAtMs < entries[0]!.dispatchedAtMs + LP_SCREEN_LIMITS.pacingMs
  ) {
    fail("PACING");
  }
  // The batch inputs come from the settled discovery response, so discovery must have completed
  // at or before the batch dispatch.
  if (entries.length === 2) {
    const discoveryCompletedAt = entries[0]!.completedAtMs;
    if (discoveryCompletedAt === null || discoveryCompletedAt > entries[1]!.dispatchedAtMs) {
      fail("DISCOVERY_NOT_COMPLETE_BEFORE_BATCH");
    }
  }
}

async function checkPlan(raw: Record<string, unknown>, dir: string): Promise<LpScreenPlanFile> {
  const fail = (check: string): never => contradiction(`PLAN:${check}`);
  if (raw.kind !== LP_SCREEN_KINDS.plan || raw.version !== LP_SCREEN_VERSION) fail("KIND");
  const { planDigestSha256, ...plan } = raw;
  if (typeof planDigestSha256 !== "string" || planDigestSha256 !== lpScreenPlanDigest(plan))
    fail("DIGEST");
  if (raw.mode !== "LIVE") fail("MODE");
  if (typeof raw.runId !== "string" || !LP_SCREEN_RUN_ID.test(raw.runId)) fail("RUN_ID_FORMAT");
  if (path.basename(dir) !== raw.runId) fail("RUN_ID_DIRECTORY");
  if (raw.path !== "RETAINED" && raw.path !== "DISCOVERY") fail("PATH");
  const target = raw.target;
  if (
    !isRecord(target) ||
    typeof target.poolAddress !== "string" ||
    typeof target.candidateMint !== "string" ||
    !isSolanaAddress(target.poolAddress) ||
    !isSolanaAddress(target.candidateMint) ||
    target.candidateMint === WSOL_MINT ||
    target.poolAddress === target.candidateMint
  ) {
    fail("TARGET");
  }
  const t = target as { poolAddress: string; candidateMint: string };
  if (raw.lpMint !== (await cpmmLpMintAddress(t.poolAddress))) fail("LP_MINT");
  if (canon(raw.limits) !== canon(LP_SCREEN_LIMITS)) fail("LIMITS");
  if (canon(raw.nonCertifications) !== canon(LP_SCREEN_NON_CERTIFICATIONS))
    fail("NON_CERTIFICATIONS");
  const acq = raw.acquisition;
  if (raw.path === "RETAINED") {
    if (
      !isRecord(acq) ||
      typeof acq.path !== "string" ||
      typeof acq.manifestSha256 !== "string" ||
      !HEX64.test(acq.manifestSha256) ||
      !isPositiveSafeInteger(acq.contextSlot) ||
      typeof acq.vault0 !== "string" ||
      typeof acq.vault1 !== "string" ||
      !isSolanaAddress(acq.vault0) ||
      !isSolanaAddress(acq.vault1)
    ) {
      fail("ACQUISITION");
    }
  } else if (acq !== null) {
    fail("ACQUISITION");
  }
  // The declared requests must be exactly the canonical request plan for this path and target.
  const canonicalRequests = buildLpScreenPlan({
    mode: "LIVE",
    runId: raw.runId as string,
    outDir: "",
    poolAddress: t.poolAddress,
    candidateMint: t.candidateMint,
    lpMint: raw.lpMint as string,
    path: raw.path as LpScreenPath,
    acquisition: (acq ?? null) as LpScreenAcquisitionDependency | null,
  }).requests;
  if (canon(raw.requests) !== canon(canonicalRequests)) fail("REQUESTS");
  return raw as unknown as LpScreenPlanFile;
}

/**
 * A discovery that §4.2 rules 1 to 3 did not classify, but whose body is redacted or withheld and
 * so cannot be rebuilt. The recorded outcome must still match the ledger (a batch entry only with
 * `EVALUATED` or a batch-phase cancellation; no batch entry only with a pre-dispatch `NO_BATCH`, a
 * `DISCOVERY_REFUSED`, or a discovery-phase cancellation). The recorded derivation must be
 * unclassified, with a refusal code equal to the outcome's, or with inputs when a batch was sent.
 * A recorded successful rebuild must carry well-formed inputs (checkRecordedRebuildInputs).
 *
 * Returns the batch plan those recorded inputs describe, or `null` when no rebuild succeeded. The
 * plan is for consistency checks only (the recorded batch inputs and the exact batch request); it is
 * never evaluated, because evaluation requires inputs rebuilt independently from the original bytes.
 */
function checkUnrebuildableDiscoveryOutcome(
  outcome: string,
  hasBatch: boolean,
  cancelledAround: boolean,
  recordedDiscovery: unknown,
  pool: string,
  expectedLpMint: string,
): LpScreenBatchPlan | null {
  const refusedCode = outcome.startsWith("DISCOVERY_REFUSED:")
    ? outcome.slice("DISCOVERY_REFUSED:".length)
    : null;
  const batchPhase =
    outcome === "EVALUATED" ||
    outcome === "CANCELLED:DURING_BATCH" ||
    outcome === "CANCELLED:AFTER_BATCH_SETTLED";
  const allowed = hasBatch
    ? batchPhase
    : isNoBatchBeforeDispatch(outcome) || refusedCode !== null || cancelledAround;
  if (!allowed) {
    contradiction(hasBatch ? "BATCH_WITHOUT_VALID_DISCOVERY" : "DISCOVERY_OUTCOME_CONTRADICTED");
  }
  const d = recordedDiscovery;
  if (!isRecord(d) || d.classification !== null) contradiction("MISMATCH:DISCOVERY");
  const rebuild = (d as Record<string, unknown>).rebuild;
  if (cancelledAround && rebuild === null) return null;
  if (!isRecord(rebuild) || typeof rebuild.ok !== "boolean") contradiction("MISMATCH:DISCOVERY");
  const r = rebuild as Record<string, unknown>;
  if (refusedCode !== null) {
    if (r.ok !== false || r.code !== refusedCode) contradiction("DISCOVERY_OUTCOME_CONTRADICTED");
  } else if (hasBatch || isNoBatchBeforeDispatch(outcome)) {
    if (r.ok !== true) contradiction("BATCH_WITHOUT_VALID_DISCOVERY");
  }
  if (r.ok !== true) return null;
  checkRecordedRebuildInputs(r.inputs, expectedLpMint);
  const i = r.inputs as Record<string, string | number>;
  return {
    requestedAddresses: [pool, i.vault0 as string, i.vault1 as string, i.lpMint as string],
    minContextSlot: i.contextSlot as number,
  };
}

const REBUILD_INPUT_KEYS = ["contextSlot", "lpMint", "vault0", "vault1"] as const;

/**
 * The body is unavailable, so the verifier cannot rebuild; a recorded successful rebuild must still
 * carry exactly the four inputs, well formed: both vaults canonical base58 addresses, the LP mint
 * equal to the plan's (already checked to be PDA(pool_lp_mint, pool)), and a positive safe-integer
 * context slot. Anything else is `DISCOVERY_REBUILD_INPUTS_INVALID:<FIELD>` (exit 4).
 */
function checkRecordedRebuildInputs(inputs: unknown, expectedLpMint: string): void {
  const fail = (field: string): never => contradiction(`DISCOVERY_REBUILD_INPUTS_INVALID:${field}`);
  if (!isRecord(inputs)) fail("INPUTS");
  const i = inputs as Record<string, unknown>;
  if (canon(Object.keys(i).sort()) !== canon([...REBUILD_INPUT_KEYS])) fail("INPUTS");
  if (typeof i.vault0 !== "string" || !isSolanaAddress(i.vault0)) fail("VAULT0");
  if (typeof i.vault1 !== "string" || !isSolanaAddress(i.vault1)) fail("VAULT1");
  if (i.lpMint !== expectedLpMint) fail("LP_MINT");
  if (!isPositiveSafeInteger(i.contextSlot)) fail("CONTEXT_SLOT");
}

const NOT_RECOMPUTED = "NOT_RECOMPUTED" as const;

/**
 * `--verify`: integrity, plan, ledger, byte accounting, inputs, batch binding, recomputation; the
 * first failure decides. Credential-free; the acquisition is used only when given explicitly.
 */
export async function verifyLpScreenEvidence(
  dir: string,
  options: { readonly acquisitionDir: string | null },
): Promise<LpScreenVerification> {
  const X = LP_SCREEN_EXIT_CODES;
  const limitations: string[] = [];
  let runId: string | null = null;
  let pathKind: LpScreenPath | null = null;
  let recorded: LpScreenVerification["recorded"] = null;
  let computed: LpScreenVerification["computed"] = null;
  let computedStatus: LpScreenComputedStatus = NOT_RECOMPUTED;
  const result = (exitCode: number, failure: string | null): LpScreenVerification => ({
    exitCode,
    failure,
    computedStatus,
    limitations,
    runId,
    path: pathKind,
    recorded,
    computed,
  });

  try {
    // 1. Integrity: the file set, the manifest, sizes and digests.
    const files = listEvidenceFiles(dir);
    const manifest = parseJsonFile(
      readRegularFile(path.join(dir, LP_SCREEN_FILES.manifest), LP_SCREEN_FILES.manifest),
      LP_SCREEN_FILES.manifest,
    );
    if (manifest.kind !== LP_SCREEN_KINDS.manifest || manifest.version !== LP_SCREEN_VERSION) {
      contradiction("INTEGRITY:MANIFEST_KIND");
    }
    if (!Array.isArray(manifest.files)) contradiction("INTEGRITY:MANIFEST_FILES");
    const listed = (manifest.files as unknown[]).map((f) => {
      if (
        !isRecord(f) ||
        typeof f.path !== "string" ||
        typeof f.sha256 !== "string" ||
        !isNonNegativeSafeInteger(f.bytes)
      ) {
        return contradiction("INTEGRITY:MANIFEST_ENTRY");
      }
      return f as { path: string; sha256: string; bytes: number };
    });
    const expectedFiles = files.filter((f) => f !== LP_SCREEN_FILES.manifest);
    if (canon(listed.map((f) => f.path).sort()) !== canon(expectedFiles))
      contradiction("INTEGRITY:FILE_SET");
    const bytesOf = new Map<string, Buffer>();
    for (const f of listed) {
      const bytes = readRegularFile(path.join(dir, ...f.path.split("/")), f.path);
      if (bytes.length !== f.bytes || sha256(bytes) !== f.sha256)
        contradiction(`INTEGRITY:DIGEST:${f.path}`);
      bytesOf.set(f.path, bytes);
    }
    const fileJson = (name: string) => {
      const bytes = bytesOf.get(name);
      if (bytes === undefined) return contradiction(`INTEGRITY:MISSING:${name}`);
      return parseJsonFile(bytes, name);
    };
    const ledgerRaw = fileJson(LP_SCREEN_FILES.ledger);
    const entries = parseLedger(ledgerRaw);
    const expectedExchangeFiles = entries.map((e) =>
      e.purpose === LP_SCREEN_PURPOSES.discovery
        ? LP_SCREEN_FILES.discovery
        : LP_SCREEN_FILES.batch,
    );
    const presentExchangeFiles = expectedFiles.filter((f) => f.startsWith("exchanges/"));
    if (
      new Set(expectedExchangeFiles).size !== expectedExchangeFiles.length ||
      canon([...expectedExchangeFiles].sort()) !== canon(presentExchangeFiles)
    ) {
      contradiction("INTEGRITY:EXCHANGE_FILE_SET");
    }

    // 2. Plan: shape, digest and run-ID format.
    const plan = await checkPlan(fileJson(LP_SCREEN_FILES.plan), dir);
    runId = plan.runId;
    pathKind = plan.path;
    const pool = plan.target.poolAddress;
    const mint = plan.target.candidateMint;
    // The dependency flag is a usage rule (exit 1) and is decided as soon as the path is known.
    if (pathKind === "RETAINED" && options.acquisitionDir === null) {
      throw new VerifyStop("ACQUISITION_DEPENDENCY_REQUIRED", 1);
    }
    if (pathKind === "DISCOVERY" && options.acquisitionDir !== null) {
      throw new VerifyStop("ACQUISITION_DEPENDENCY_NOT_APPLICABLE", 1);
    }

    // 3. Ledger validity and the deadline anchor.
    const screen = fileJson(LP_SCREEN_FILES.screen);
    if (screen.kind !== LP_SCREEN_KINDS.screen || screen.version !== LP_SCREEN_VERSION)
      contradiction("OUTCOME:SCREEN_KIND");
    const T0 = screen.T0 as number;
    const deadlineMs = screen.deadlineMs as number;
    checkLedger(entries, pathKind, pool, T0, deadlineMs);

    // 4. Byte accounting for every exchange.
    const exchanges = new Map<string, ParsedExchange>();
    for (const e of entries) {
      const name =
        e.purpose === LP_SCREEN_PURPOSES.discovery
          ? LP_SCREEN_FILES.discovery
          : LP_SCREEN_FILES.batch;
      exchanges.set(e.purpose, checkByteAccounting(fileJson(name), e));
    }

    const outcome = screen.outcome;
    if (typeof outcome !== "string" || !OUTCOME_GRAMMAR.test(outcome))
      contradiction("OUTCOME:GRAMMAR");
    const recordedOutcome = outcome as string;
    const discoveryEntry = entries.find((e) => e.purpose === LP_SCREEN_PURPOSES.discovery) ?? null;
    const batchEntry = entries.find((e) => e.purpose === LP_SCREEN_PURPOSES.batch) ?? null;
    const isCancelled = recordedOutcome.startsWith("CANCELLED:");
    const cancelIn = (...phases: LpScreenCancelPhase[]) =>
      phases.some((p) => recordedOutcome === `CANCELLED:${p}`);

    // 5. Batch inputs.
    let inputs: LpScreenBatchPlan | null = null;
    // Recorded (not rebuilt) inputs of an unrebuildable discovery: consistency checks only.
    let recordedBatchPlan: LpScreenBatchPlan | null = null;
    let computedDiscovery: LpScreenDiscoveryDerivation | null = null;
    let discoveryComputable = true;
    if (pathKind === "RETAINED") {
      const acq = plan.acquisition!;
      const dep = readAcquisitionDependency(path.resolve(options.acquisitionDir!));
      if (!dep.ok) contradiction(dep.code);
      const d = dep as Extract<DependencyRead, { ok: true }>;
      if (d.manifestSha256 !== acq.manifestSha256) contradiction("ACQUISITION_DIGEST_MISMATCH");
      if (
        d.target.poolAddress !== pool ||
        d.target.candidateMint !== mint ||
        d.poolAccount !== pool ||
        d.contextSlot !== acq.contextSlot ||
        d.vault0 !== acq.vault0 ||
        d.vault1 !== acq.vault1
      ) {
        contradiction("ACQUISITION_BINDING_MISMATCH");
      }
      inputs = {
        requestedAddresses: [pool, d.vault0, d.vault1, await cpmmLpMintAddress(pool)],
        minContextSlot: d.contextSlot,
      };
      const allowed =
        batchEntry === null
          ? isNoBatchBeforeDispatch(recordedOutcome) || cancelIn("BEFORE_DISPATCH")
          : recordedOutcome === "EVALUATED" || cancelIn("DURING_BATCH", "AFTER_BATCH_SETTLED");
      if (!allowed) contradiction("OUTCOME:CONTRADICTED");
    } else if (discoveryEntry === null) {
      if (!(isNoBatchBeforeDispatch(recordedOutcome) || cancelIn("BEFORE_DISPATCH"))) {
        contradiction("DISCOVERY_OUTCOME_CONTRADICTED");
      }
    } else {
      const ex = exchanges.get(LP_SCREEN_PURPOSES.discovery)!;
      bindExchange(
        ex,
        discoveryEntry,
        lpScreenDiscoveryRequestBody(discoveryEntry.jsonRpcId, pool),
      );
      const classification = classifyDiscoveryEntry(discoveryEntry);
      const cancelledAround = cancelIn("DURING_DISCOVERY", "BETWEEN_REQUESTS");
      if (classification !== null) {
        computedDiscovery = { classification, rebuild: null };
        if (batchEntry !== null) contradiction("DISCOVERY_OUTCOME_CONTRADICTED");
        if (!(recordedOutcome === `NO_BATCH:${classification}` || cancelledAround)) {
          contradiction("DISCOVERY_OUTCOME_CONTRADICTED");
        }
      } else if (ex.originalBytes === null) {
        // Rule 4 needs the original bytes: a redacted or withheld body cannot be rebuilt. The
        // outcome must still agree with the ledger and the recorded derivation before the
        // evidence is classified as limited.
        const recordedPlan = checkUnrebuildableDiscoveryOutcome(
          recordedOutcome,
          batchEntry !== null,
          cancelledAround,
          screen.discovery,
          pool,
          plan.lpMint,
        );
        // A sent batch was built from those inputs: the recorded batch inputs must be exactly them,
        // and step 6 binds the batch request to them with the ledger's JSON-RPC id.
        if (batchEntry !== null) {
          if (canon(screen.batchInputs) !== canon(recordedPlan)) {
            contradiction("DISCOVERY_REBUILD_INPUTS_MISMATCH:BATCH_INPUTS");
          }
          recordedBatchPlan = recordedPlan;
        }
        discoveryComputable = false;
        limitations.push(`DISCOVERY_BODY_${ex.state}`);
      } else {
        const rebuild = await reconstructBatchInputs(
          ex.originalBytes,
          discoveryEntry.jsonRpcId,
          pool,
          mint,
        );
        computedDiscovery = { classification: null, rebuild };
        if (!rebuild.ok) {
          if (batchEntry !== null) contradiction("BATCH_WITHOUT_VALID_DISCOVERY");
          if (!(recordedOutcome === `DISCOVERY_REFUSED:${rebuild.code}` || cancelledAround)) {
            contradiction("DISCOVERY_OUTCOME_CONTRADICTED");
          }
        } else {
          inputs = {
            requestedAddresses: [
              pool,
              rebuild.inputs.vault0,
              rebuild.inputs.vault1,
              rebuild.inputs.lpMint,
            ],
            minContextSlot: rebuild.inputs.contextSlot,
          };
          const allowed =
            batchEntry === null
              ? isNoBatchBeforeDispatch(recordedOutcome) || cancelledAround
              : recordedOutcome === "EVALUATED" || cancelIn("DURING_BATCH", "AFTER_BATCH_SETTLED");
          if (!allowed) contradiction("DISCOVERY_OUTCOME_CONTRADICTED");
        }
      }
    }

    // 6. Batch binding against the exact canonical request: from the rebuilt inputs, or, for an
    // unrebuildable discovery, from the validated recorded inputs (binding only, never evaluated).
    if (batchEntry !== null) {
      const ex = exchanges.get(LP_SCREEN_PURPOSES.batch)!;
      const bound = inputs ?? recordedBatchPlan;
      bindExchange(
        ex,
        batchEntry,
        bound === null
          ? null
          : lpScreenBatchRequestBody(
              batchEntry.jsonRpcId,
              bound.requestedAddresses,
              bound.minContextSlot,
            ),
      );
    }

    // 7. Times, outcome and recomputation (derived sections included).
    if (
      pathKind === "DISCOVERY" &&
      discoveryComputable &&
      canon(screen.discovery) !== canon(computedDiscovery)
    ) {
      contradiction("MISMATCH:DISCOVERY");
    }
    if (pathKind === "RETAINED" && screen.discovery !== null) contradiction("MISMATCH:DISCOVERY");
    // The recorded batch inputs are those of a dispatched batch only: with no batch entry they must
    // be explicitly `null`, whether or not the discovery could be rebuilt (or was sent at all).
    if (batchEntry === null) {
      if (screen.batchInputs !== null) contradiction("MISMATCH:BATCH_INPUTS");
    } else if (inputs !== null && canon(screen.batchInputs) !== canon(inputs)) {
      contradiction("MISMATCH:BATCH_INPUTS");
    }
    const S = screen.S;
    const cancelAt = screen.cancelRequestedAtMs;
    const sealStart = screen.sealStartMs;
    if (!isPositiveSafeInteger(sealStart) || sealStart < T0) contradiction("TIMES:SEAL_START");
    const seal = sealStart as number;
    for (const e of entries) {
      if (e.completedAtMs !== null && e.completedAtMs > seal)
        contradiction("TIMES:COMPLETION_AFTER_SEAL");
    }
    if (
      canon(screen.target) !== canon(plan.target) ||
      screen.runId !== plan.runId ||
      screen.path !== plan.path
    ) {
      contradiction("OUTCOME:TARGET");
    }
    if (canon(screen.nonCertifications) !== canon(LP_SCREEN_NON_CERTIFICATIONS)) {
      contradiction("OUTCOME:NON_CERTIFICATIONS");
    }
    if (recordedOutcome === "EVALUATED") {
      if (batchEntry === null || cancelAt !== null || !isPositiveSafeInteger(S))
        contradiction("TIMES:EVALUATED");
      const s = S as number;
      if (!(batchEntry!.dispatchedAtMs <= s && s <= seal)) contradiction("TIMES:SCREEN_INSTANT");
      if (batchEntry!.completedAtMs !== null && batchEntry!.completedAtMs > s) {
        contradiction("TIMES:COMPLETED_AFTER_S");
      }
    } else if (isCancelled) {
      if (S !== null || !isPositiveSafeInteger(cancelAt) || cancelAt < T0 || cancelAt > seal) {
        contradiction("TIMES:CANCELLED");
      }
      const c = cancelAt as number;
      if (
        cancelIn("DURING_BATCH", "AFTER_BATCH_SETTLED") &&
        batchEntry !== null &&
        c < batchEntry.dispatchedAtMs
      ) {
        contradiction("TIMES:CANCEL_PHASE");
      }
      if (
        cancelIn("AFTER_BATCH_SETTLED") &&
        batchEntry !== null &&
        batchEntry.completedAtMs !== null &&
        c < batchEntry.completedAtMs
      ) {
        contradiction("TIMES:CANCEL_PHASE");
      }
      if (
        cancelIn("BETWEEN_REQUESTS") &&
        discoveryEntry !== null &&
        discoveryEntry.completedAtMs !== null &&
        c < discoveryEntry.completedAtMs
      ) {
        contradiction("TIMES:CANCEL_PHASE");
      }
    } else if (S !== null || cancelAt !== null) {
      contradiction("TIMES:NO_SCREEN_INSTANT");
    }

    const recordedSection = screen.screen as LpScreenSection;
    if (!isRecord(recordedSection)) contradiction("OUTCOME:SCREEN_SECTION");
    recorded = {
      outcome: recordedOutcome,
      screenResult: recordedSection.screenResult,
      notEvaluatedReason: recordedSection.notEvaluatedReason,
      burnedShare: recordedSection.burnedShare,
      burnedShareBasisPoints: recordedSection.burnedShareBasisPoints,
      marginBasisPoints: recordedSection.marginBasisPoints,
      S: (S as number | null) ?? null,
    };

    let section: LpScreenSection | null = null;
    if (recordedOutcome === "EVALUATED") {
      const ex = exchanges.get(LP_SCREEN_PURPOSES.batch)!;
      if (inputs === null) {
        limitations.push("BATCH_INPUTS_NOT_REBUILT");
      } else if (ex.state === "REDACTED" || ex.state === "WITHHELD") {
        limitations.push(`BATCH_BODY_${ex.state}`);
      } else {
        const evaluation = await evaluateLpScreenBatch({
          poolAddress: pool,
          candidateMint: mint,
          screenInstantMs: S as number,
          batch: inputs,
          entry: batchEntry!,
          body: ex.originalBytes,
        });
        section = lpScreenSection(evaluation, S as number, deadlineMs, recordedOutcome);
      }
    } else {
      section = lpScreenSection(null, null, deadlineMs, recordedOutcome);
    }
    if (section !== null) {
      computed = { screenResult: section.screenResult, section };
      computedStatus = canon(section) === canon(recordedSection) ? "REPRODUCED" : "MISMATCH";
      if (computedStatus === "MISMATCH") contradiction("MISMATCH:SCREEN");
    } else {
      computedStatus = "EVIDENCE_LIMITED";
    }

    if (isCancelled) return result(X.CANCELLED, null);
    if (limitations.length > 0) return result(X.EVIDENCE_LIMITED, null);
    if (
      recordedOutcome === "EVALUATED" &&
      (recordedSection.screenResult === "PASS" || recordedSection.screenResult === "FAIL")
    ) {
      return result(X.OK, null);
    }
    return result(X.NO_SCREEN_RESULT, null);
  } catch (err) {
    if (err instanceof VerifyStop) {
      if (err.code.startsWith("MISMATCH")) computedStatus = "MISMATCH";
      return result(err.exit, err.code);
    }
    return result(X.CONTRADICTION, "INTEGRITY:UNEXPECTED");
  }
}

// ---------------------------------------------------------------------------------------------
// Gate to screen 2 and offline ranking (§5.3)
// ---------------------------------------------------------------------------------------------

/** Only a fully reproduced PASS (verify exit 0, REPRODUCED, recorded and recomputed PASS). */
export function lpScreenGateAdmits(v: LpScreenVerification): boolean {
  return (
    v.exitCode === LP_SCREEN_EXIT_CODES.OK &&
    v.computedStatus === "REPRODUCED" &&
    v.recorded?.screenResult === "PASS" &&
    v.computed?.screenResult === "PASS"
  );
}

export interface LpScreenRankEntry {
  readonly runId: string | null;
  readonly burned: string;
  readonly issued: string;
  readonly S: number;
  readonly burnedShareBasisPoints: number | null;
}

/** Offline review step: admitted PASS bundles by exact `burned / issued`, highest first; tie by earlier S. */
export function rankLpScreenPasses(
  verifications: readonly LpScreenVerification[],
): LpScreenRankEntry[] {
  const admitted: LpScreenRankEntry[] = [];
  for (const v of verifications) {
    if (!lpScreenGateAdmits(v) || v.recorded?.burnedShare == null || v.recorded.S === null)
      continue;
    admitted.push({
      runId: v.runId,
      burned: v.recorded.burnedShare.burned,
      issued: v.recorded.burnedShare.issued,
      S: v.recorded.S,
      burnedShareBasisPoints: v.recorded.burnedShareBasisPoints,
    });
  }
  return admitted.sort((a, b) => {
    const left = BigInt(b.burned) * BigInt(a.issued);
    const right = BigInt(a.burned) * BigInt(b.issued);
    if (left !== right) return left < right ? -1 : 1;
    return a.S - b.S;
  });
}

// ---------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------

export const LP_SCREEN_USAGE = [
  "Usage: cpmm-lp-screen --help",
  "     | cpmm-lp-screen --pool <address> --mint <address> --out-dir <dir> [--acquisition-dir <dir>] [--live]",
  "     | cpmm-lp-screen --verify <dir> [--acquisition-dir <dir>]",
  "  --help                  Print this usage and the plan with placeholders (nothing loaded, opened, sent or written).",
  "  --pool <address>        Explicit canonical pool address (no discovery or substitution).",
  "  --mint <address>        The candidate mint (not WSOL).",
  "  --acquisition-dir <dir> Retained path: a sealed acquisition directly inside data/research/cpmm-acquisitions/.",
  "                          Without it: the discovery path (one discovery read, then the batch).",
  "  --out-dir <dir>         data/research/cpmm-lp-screens/cpmm-lp-screen-NN (must not exist; default: dry run).",
  "  --live                  Send the path's requests (1 or 2 SOLANA_RPC; separate approval required).",
  "  --verify <dir>          Offline verification; --acquisition-dir is required for a RETAINED bundle and refused otherwise.",
  "Exit codes: 0 definitive PASS/FAIL reproduced, 1 invalid input or dependency flag, 2 evidence limited,",
  "            3 no screen result, 4 evidence contradiction, 5 seal failed, 6 cancelled before S, 7 signal cleanup failed.",
].join("\n");

class LpScreenRefusal extends Error {}
const refusal = (message: string) => new LpScreenRefusal(message);

export const LP_SCREEN_CONFIG_ERRORS = Object.freeze({
  configurationLoad:
    "[CONFIGURATION_LOAD_FAILED] the configuration loader failed; its error text is withheld",
  rpcMissing: "[MISSING_CONFIGURATION] SOLANA_RPC_URL is required for --live",
  rpcHttps: "[INVALID_CONFIGURATION] SOLANA_RPC_URL must use https without a fragment for --live",
  secretsInvalid:
    "[INVALID_CONFIGURATION] endpoint credentials contain unsupported or malformed percent-encoding",
  signalInstall:
    "[SIGNAL_INSTALL_FAILED] a signal listener could not be installed; the run did not start",
});

export interface LpScreenSignalSource {
  on(signal: LpScreenSignal, listener: () => void): unknown;
  removeListener(signal: LpScreenSignal, listener: () => void): unknown;
}

export interface LpScreenCliDeps {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly loadEnvironment?: (() => void | Promise<void>) | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly clock?: (() => number) | undefined;
  readonly timers?: PaperRequestSessionTimers | undefined;
  readonly projectRoot?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly signals?: LpScreenSignalSource | undefined;
  readonly log?: ((line: string) => void) | undefined;
  readonly writeFile?: LpScreenFileWriter | undefined;
  /** Test seam: the session factory (default: the reviewed `PaperRequestSession`). */
  readonly createSession?: LpScreenSessionFactory | undefined;
}

export interface LpScreenRunResult {
  readonly mode: "HELP" | "DRY_RUN" | "LIVE" | "VERIFY";
  readonly exitCode: number;
  readonly error?: string | undefined;
  readonly planDigestSha256?: string | undefined;
  readonly outDir?: string | undefined;
  readonly plan?: LpScreenPlanFile | undefined;
  readonly run?: LpScreenRun | undefined;
  readonly seal?: LpScreenSealResult | undefined;
  readonly verification?: LpScreenVerification | undefined;
  readonly signalCleanupFailures?: readonly string[] | undefined;
}

type ParsedCli =
  | { readonly mode: "HELP" }
  | { readonly mode: "VERIFY"; readonly verifyDir: string; readonly acquisitionDir: string | null }
  | {
      readonly mode: "DRY_RUN" | "LIVE";
      readonly poolAddress: string;
      readonly candidateMint: string;
      readonly outDir: string;
      readonly acquisitionDir: string | null;
    };

function parseLpScreenCli(rawArgs: readonly string[]): ParsedCli {
  let values: Record<string, string | boolean | undefined>;
  let tokens: readonly { kind: string; name?: string }[] = [];
  try {
    ({ values, tokens = [] } = parseArgs({
      args: [...rawArgs],
      options: {
        help: { type: "boolean" },
        live: { type: "boolean" },
        pool: { type: "string" },
        mint: { type: "string" },
        "acquisition-dir": { type: "string" },
        "out-dir": { type: "string" },
        verify: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
      tokens: true,
    }));
  } catch {
    throw refusal("[CLI_INVALID_ARG] unknown, malformed or positional argument");
  }
  const seen = new Set<string>();
  for (const t of tokens) {
    if (t.kind !== "option" || t.name === undefined) continue;
    if (seen.has(t.name)) throw refusal(`[CLI_INVALID_ARG] --${t.name} may be given only once`);
    seen.add(t.name);
  }
  if (values.help === true) {
    if (seen.size > 1)
      throw refusal("[CLI_INVALID_ARG] --help cannot be combined with other options");
    return { mode: "HELP" };
  }
  const acquisitionDir =
    typeof values["acquisition-dir"] === "string" ? values["acquisition-dir"] : null;
  if (acquisitionDir === "")
    throw refusal("[CLI_INVALID_ARG] --acquisition-dir requires a directory");
  if (values.verify !== undefined) {
    const allowed = new Set(["verify", "acquisition-dir"]);
    if ([...seen].some((s) => !allowed.has(s))) {
      throw refusal("[CLI_INVALID_ARG] --verify takes only --acquisition-dir");
    }
    const verifyDir = String(values.verify);
    if (verifyDir === "") throw refusal("[CLI_INVALID_ARG] --verify requires a directory path");
    return { mode: "VERIFY", verifyDir, acquisitionDir };
  }
  const pool = values.pool;
  const mint = values.mint;
  const outDir = values["out-dir"];
  if (typeof pool !== "string" || !isSolanaAddress(pool)) {
    throw refusal("[CLI_INVALID_ARG] --pool must be a canonical base58 32-byte address");
  }
  if (typeof mint !== "string" || !isSolanaAddress(mint) || mint === WSOL_MINT || mint === pool) {
    throw refusal(
      "[CLI_INVALID_ARG] --mint must be a canonical base58 32-byte address, not WSOL or the pool",
    );
  }
  if (typeof outDir !== "string" || outDir === "") {
    throw refusal(
      "[CLI_INVALID_ARG] --out-dir is required (data/research/cpmm-lp-screens/cpmm-lp-screen-NN)",
    );
  }
  return {
    mode: values.live === true ? "LIVE" : "DRY_RUN",
    poolAddress: pool,
    candidateMint: mint,
    outDir,
    acquisitionDir,
  };
}

const toPosix = (p: string) => p.replace(/\\/g, "/");

/** The root and each of its ancestors inside the project must be real directories (no links). */
function requireRealDirectories(
  projectRoot: string,
  segments: readonly string[],
  label: string,
): string {
  let current = projectRoot;
  for (const part of segments) {
    current = path.join(current, part);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(current);
    } catch {
      throw refusal(
        `[${label}_ROOT_MISSING] ${toPosix(path.relative(projectRoot, current))} does not exist`,
      );
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw refusal(
        `[${label}_ROOT_UNSAFE] ${toPosix(path.relative(projectRoot, current))} is not a real directory`,
      );
    }
  }
  return current;
}

const defaultTimers: PaperRequestSessionTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

async function loadConfiguredEnvironment(): Promise<void> {
  (await import("./paper-trading-daemon.js")).loadDaemonEnvironment();
}

export function lpScreenLiveExitCode(
  verification: LpScreenVerification | null,
  seal: LpScreenSealResult,
  signalCleanupFailures: readonly string[],
): number {
  const X = LP_SCREEN_EXIT_CODES;
  let code: number;
  if (!seal.ok) code = X.SEAL_FAILED;
  else if (verification === null) code = X.CONTRADICTION;
  else code = verification.exitCode === X.INVALID ? X.CONTRADICTION : verification.exitCode;
  if (signalCleanupFailures.length === 0) return code;
  return code === X.OK || code === X.EVIDENCE_LIMITED || code === X.NO_SCREEN_RESULT
    ? X.CLEANUP_FAILED
    : code;
}

export async function runCpmmLpScreenCli(
  rawArgs: readonly string[],
  deps: LpScreenCliDeps = {},
): Promise<LpScreenRunResult> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const X = LP_SCREEN_EXIT_CODES;
  let mode: LpScreenRunResult["mode"] = "DRY_RUN";
  try {
    return await runCli(rawArgs, deps, log, (m) => {
      mode = m;
    });
  } catch (err) {
    const message = err instanceof LpScreenRefusal ? err.message : "[UNEXPECTED_ERROR]";
    log(message);
    return { mode, exitCode: X.INVALID, error: message };
  }
}

async function runCli(
  rawArgs: readonly string[],
  deps: LpScreenCliDeps,
  log: (line: string) => void,
  setMode: (m: LpScreenRunResult["mode"]) => void,
): Promise<LpScreenRunResult> {
  const X = LP_SCREEN_EXIT_CODES;
  const parsed = parseLpScreenCli(rawArgs);
  setMode(parsed.mode);

  if (parsed.mode === "HELP") {
    const plan = buildLpScreenPlan({
      mode: "DRY_RUN",
      runId: "cpmm-lp-screen-NN",
      outDir: `${LP_SCREEN_ROOT_SEGMENTS.join("/")}/cpmm-lp-screen-NN`,
      poolAddress: "<pool address>",
      candidateMint: "<candidate mint>",
      lpMint: "<PDA(pool_lp_mint, pool)>",
      path: "DISCOVERY",
      acquisition: null,
    });
    const planJson = JSON.stringify(plan);
    log(LP_SCREEN_USAGE);
    log("[HELP] No configuration loaded, no transport opened, nothing sent, nothing written.");
    log(planJson);
    return { mode: "HELP", exitCode: X.OK, planDigestSha256: sha256(planJson) };
  }

  const projectRoot = path.resolve(deps.projectRoot ?? findWorkspaceRoot());

  if (parsed.mode === "VERIFY") {
    const verifyPath = path.resolve(projectRoot, parsed.verifyDir);
    const v = await verifyLpScreenEvidence(verifyPath, {
      acquisitionDir:
        parsed.acquisitionDir === null ? null : path.resolve(projectRoot, parsed.acquisitionDir),
    });
    log("[VERIFY] Offline and read-only: no configuration or credential loaded, nothing written.");
    log(`[VERIFY] Path: ${v.path ?? "UNKNOWN"}; run ID: ${v.runId ?? "UNKNOWN"}`);
    log(`[VERIFY] First failure: ${v.failure ?? "none"}`);
    log(
      `[VERIFY] Recorded outcome: ${v.recorded?.outcome ?? "UNKNOWN"}; screen result ${v.recorded?.screenResult ?? "UNKNOWN"}${v.recorded?.notEvaluatedReason ? ` (${v.recorded.notEvaluatedReason})` : ""}`,
    );
    log(
      `[VERIFY] Recomputation: ${v.computedStatus}${v.limitations.length > 0 ? `; limited: ${v.limitations.join(", ")}` : ""}`,
    );
    if (v.recorded?.burnedShare) {
      log(
        `[VERIFY] Burned share: ${v.recorded.burnedShare.burned}/${v.recorded.burnedShare.issued} (${v.recorded.burnedShareBasisPoints ?? "?"} bps, display only)`,
      );
    }
    log(
      `[VERIFY] Gate to activity screening: ${lpScreenGateAdmits(v) ? "ADMITTED (fully reproduced PASS)" : "NOT ADMITTED"}`,
    );
    log(
      `[VERIFY] Non-certifications (all false): ${Object.keys(LP_SCREEN_NON_CERTIFICATIONS).join(", ")}`,
    );
    log(`[VERIFY] Exit code ${v.exitCode}.`);
    return { mode: "VERIFY", exitCode: v.exitCode, verification: v };
  }

  // Run ID and the run directory (§6.1): format, location, real root, nothing at the path.
  const outDir = path.resolve(projectRoot, parsed.outDir);
  const root = path.join(projectRoot, ...LP_SCREEN_ROOT_SEGMENTS);
  const runId = path.basename(outDir);
  if (!LP_SCREEN_RUN_ID.test(runId)) {
    throw refusal(
      "[RUN_ID_INVALID] the run directory name must match cpmm-lp-screen-NN (two digits)",
    );
  }
  if (path.dirname(outDir) !== root) {
    throw refusal(
      `[OUT_DIR_INVALID] --out-dir must be directly inside ${LP_SCREEN_ROOT_SEGMENTS.join("/")}/`,
    );
  }
  requireRealDirectories(projectRoot, LP_SCREEN_ROOT_SEGMENTS, "LP_SCREEN");
  const outRel = toPosix(path.relative(projectRoot, outDir));
  let exists = true;
  try {
    lstatSync(outDir);
  } catch {
    exists = false;
  }
  if (exists) throw refusal(`[OUTPUT_EXISTS] ${outRel} already exists; refusing to overwrite`);

  // Retained path: the acquisition dependency, before any configuration is loaded (§4.1).
  let acquisition: LpScreenAcquisitionDependency | null = null;
  if (parsed.acquisitionDir !== null) {
    const acqDir = path.resolve(projectRoot, parsed.acquisitionDir);
    const acqRoot = path.join(projectRoot, ...LP_SCREEN_ACQUISITION_ROOT_SEGMENTS);
    if (path.dirname(acqDir) !== acqRoot) {
      throw refusal(
        `[ACQUISITION_DIR_INVALID] --acquisition-dir must be directly inside ${LP_SCREEN_ACQUISITION_ROOT_SEGMENTS.join("/")}/`,
      );
    }
    requireRealDirectories(projectRoot, LP_SCREEN_ACQUISITION_ROOT_SEGMENTS, "ACQUISITION");
    const dep = readAcquisitionDependency(acqDir);
    if (!dep.ok) throw refusal(`[${dep.code}] the acquisition is not verified and reproduced`);
    if (
      dep.target.poolAddress !== parsed.poolAddress ||
      dep.target.candidateMint !== parsed.candidateMint ||
      dep.poolAccount !== parsed.poolAddress
    ) {
      throw refusal("[ACQUISITION_TARGET_MISMATCH] the acquisition is for another pool or mint");
    }
    acquisition = {
      path: toPosix(path.relative(path.join(projectRoot, "data", "research"), acqDir)),
      manifestSha256: dep.manifestSha256,
      contextSlot: dep.contextSlot,
      vault0: dep.vault0,
      vault1: dep.vault1,
    };
  }
  const pathKind: LpScreenPath = acquisition === null ? "DISCOVERY" : "RETAINED";
  const plan = buildLpScreenPlan({
    mode: parsed.mode,
    runId,
    outDir: outRel,
    poolAddress: parsed.poolAddress,
    candidateMint: parsed.candidateMint,
    lpMint: await cpmmLpMintAddress(parsed.poolAddress),
    path: pathKind,
    acquisition,
  });
  const planDigestSha256 = lpScreenPlanDigest(plan);
  const planFile: LpScreenPlanFile = { ...plan, planDigestSha256 };

  if (parsed.mode === "DRY_RUN") {
    log("[DRY_RUN] No configuration loaded, no transport opened, nothing sent, nothing written.");
    log(`[DRY_RUN] Path: ${pathKind}; requests: ${plan.requests.length}`);
    log(`[DRY_RUN] Approval status: ${LP_SCREEN_APPROVAL_STATUS}`);
    log(`[DRY_RUN] Plan digest (sha256): ${planDigestSha256}`);
    log(JSON.stringify(plan));
    return { mode: "DRY_RUN", exitCode: X.OK, planDigestSha256, outDir: outRel, plan: planFile };
  }

  // --live: configuration only after argument, dependency and output checks.
  const C = LP_SCREEN_CONFIG_ERRORS;
  try {
    await (deps.loadEnvironment ?? loadConfiguredEnvironment)();
  } catch {
    throw refusal(C.configurationLoad);
  }
  const env = deps.env ?? process.env;
  const rpcUrlRaw = env.SOLANA_RPC_URL ?? "";
  if (rpcUrlRaw === "") throw refusal(C.rpcMissing);
  let parsedRpc: URL;
  try {
    parsedRpc = new URL(rpcUrlRaw);
  } catch {
    throw refusal(C.rpcHttps);
  }
  if (parsedRpc.protocol !== "https:" || rpcUrlRaw.includes("#")) throw refusal(C.rpcHttps);
  let secrets: readonly string[];
  try {
    const urls = [
      rpcUrlRaw,
      ...(typeof env.SOLANA_WS_URL === "string" && env.SOLANA_WS_URL !== ""
        ? [env.SOLANA_WS_URL]
        : []),
    ];
    secrets = deriveEvidenceSecrets(urls, []);
  } catch {
    throw refusal(C.secretsInvalid);
  }

  log(`[LIVE] ${LP_SCREEN_LIVE_FLAG_MEANING}`);
  log(`[LIVE] Plan digest (sha256): ${planDigestSha256}`);

  const signals = deps.signals ?? process;
  const controller = new AbortController();
  const externalSignal = deps.signal;
  const onExternalAbort = () => controller.abort();
  let listening = true;
  const listeners = new Map(
    LP_SCREEN_SIGNALS.map((s) => [
      s,
      () => {
        if (!listening || controller.signal.aborted) return;
        log(`[LIVE] ${s} received: cancelling; the partial record is sealed`);
        controller.abort();
      },
    ]),
  );
  const attempted: LpScreenSignal[] = [];
  const signalCleanupFailures: string[] = [];
  let installFailed = false;
  let directoryFailed = false;
  let run: LpScreenRun | null = null;
  const clock = deps.clock ?? (() => Date.now());
  try {
    try {
      for (const s of LP_SCREEN_SIGNALS) {
        attempted.push(s);
        signals.on(s, listeners.get(s)!);
      }
    } catch {
      installFailed = true;
    }
    if (!installFailed) {
      // One exclusive, non-recursive mkdir: an existing directory refuses the run.
      try {
        mkdirSync(outDir);
      } catch {
        directoryFailed = true;
      }
    }
    if (!installFailed && !directoryFailed) {
      if (externalSignal) {
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
      run = await runLpScreenRequests({
        path: pathKind,
        poolAddress: parsed.poolAddress,
        candidateMint: parsed.candidateMint,
        retained: acquisition,
        rpcUrl: rpcUrlRaw,
        fetchFn: deps.fetchFn ?? globalThis.fetch,
        clock,
        timers: deps.timers ?? defaultTimers,
        abortSignal: controller.signal,
        createSession: deps.createSession,
      });
    }
  } finally {
    listening = false;
    externalSignal?.removeEventListener("abort", onExternalAbort);
    for (const s of attempted) {
      try {
        signals.removeListener(s, listeners.get(s)!);
      } catch {
        signalCleanupFailures.push(`SIGNAL_REMOVE_FAILED:${s}`);
      }
    }
  }
  if (installFailed) throw refusal(C.signalInstall);
  if (directoryFailed)
    throw refusal(`[OUTPUT_DIRECTORY_UNAVAILABLE] ${outRel} could not be created exclusively`);
  if (run === null) throw refusal("[UNEXPECTED_ERROR]");

  log(
    `[LIVE] Outcome: ${run.outcome}; screen result ${run.screen.screenResult}${run.screen.notEvaluatedReason ? ` (${run.screen.notEvaluatedReason})` : ""}`,
  );
  const seal = sealLpScreenEvidence({
    outDir,
    plan: planFile,
    run,
    secrets,
    clock,
    writeFile: deps.writeFile,
  });
  if (!seal.ok) {
    log(`[LIVE] Sealing FAILED: ${seal.status} (${seal.reason})`);
    const exitCode = lpScreenLiveExitCode(null, seal, signalCleanupFailures);
    log(`[LIVE] Exit code ${exitCode}.`);
    return {
      mode: "LIVE",
      exitCode,
      planDigestSha256,
      outDir: outRel,
      plan: planFile,
      run,
      seal,
      signalCleanupFailures,
    };
  }
  const verification = await verifyLpScreenEvidence(outDir, {
    acquisitionDir:
      parsed.acquisitionDir === null ? null : path.resolve(projectRoot, parsed.acquisitionDir),
  });
  const exitCode = lpScreenLiveExitCode(verification, seal, signalCleanupFailures);
  log(`[LIVE] Evidence sealed: ${outRel} (manifest sha256 ${seal.manifestSha256})`);
  log(
    `[LIVE] Offline verification: ${verification.failure ?? "no contradiction"}; recomputation ${verification.computedStatus}`,
  );
  if (signalCleanupFailures.length > 0)
    log(`[LIVE] Signal cleanup failures: ${signalCleanupFailures.join(", ")}`);
  log(`[LIVE] Exit code ${exitCode}. No retries, follow-ups or activity request.`);
  return {
    mode: "LIVE",
    exitCode,
    planDigestSha256,
    outDir: outRel,
    plan: planFile,
    run,
    seal,
    verification,
    signalCleanupFailures,
  };
}

// ---------------------------------------------------------------------------------------------
// Process entry
// ---------------------------------------------------------------------------------------------

export function settleCpmmLpScreenProcess(
  exitCode: number,
  graceMs: number = LP_SCREEN_SHUTDOWN_GRACE_MS,
): void {
  process.exitCode = exitCode;
  const backstop = setTimeout(() => {
    console.error(LP_SCREEN_SHUTDOWN_FORCED_NOTICE, `after ${graceMs} ms`);
    process.exit(exitCode);
  }, graceMs);
  backstop.unref();
}

function fileIdentity(file: string): string | null {
  try {
    return realpathSync.native(path.resolve(file));
  } catch {
    return null;
  }
}

export function isCpmmLpScreenMainModule(entryArg: string | undefined, moduleUrl: string): boolean {
  if (entryArg === undefined || entryArg === "") return false;
  const entry = fileIdentity(entryArg);
  return entry !== null && entry === fileIdentity(fileURLToPath(moduleUrl));
}

if (isCpmmLpScreenMainModule(process.argv[1], import.meta.url)) {
  runCpmmLpScreenCli(process.argv.slice(2))
    .then((r) => settleCpmmLpScreenProcess(r.exitCode))
    .catch(() => {
      console.error("[CPMM_LP_SCREEN_ERROR] [UNEXPECTED_ERROR]");
      settleCpmmLpScreenProcess(LP_SCREEN_EXIT_CODES.INVALID);
    });
}
