/**
 * Step 7 Stage 4a: Raydium CPMM LP evidence (pure, offline, unwired; for review).
 *
 * Contract: `docs/research-planning/cpmm-lp-security-evidence-step7-contract.md` (revision 2 plus
 * the implementation clarifications recorded there). Evaluates one caller-supplied
 * `getMultipleAccounts` (base64) response holding the pool, both vaults and the LP mint at one
 * provider context slot, at an explicit decision time `D`, under `PAPER_SIMULATION` only.
 *
 * Method `CPMM_HOLDER_BURN_ONLY_V1` (pinned upstream `raydium-cp-swap` b3187ae):
 *   issued = poolLpSupply - 100 (the never-minted `lock_lp_amount` baseline)
 *   burned = issued - lpMintSupply (cumulative holder burns)
 *   QUALIFIED iff issued > 0 and 100 * burned >= 90 * issued, exact integers.
 * LP transferred to a lock program or burn-style address is outstanding supply, never counted.
 *
 * Boundaries:
 * - Pure: no requests, sockets, timers, file access or environment reads. The only asynchronous
 *   step is the installed `@solana/web3.js` `PublicKey.findProgramAddress` derivation; it does no I/O.
 * - Every caller value is read once and copied into owned values before the first `await`; only
 *   those copies are used afterward. Caller objects are never frozen or mutated.
 * - Strict guards run before the accepted mint parser, whose base64 path is lenient. The accepted
 *   pool-state adapter and mint parser are reused unchanged.
 * - Every failure refuses; nothing is defaulted. Fields that were not established are `null`.
 * - A result never admits a candidate (`strategyGateAdmitted: false`). Deployed-program
 *   correspondence to the pinned source is unverified and stated in every result.
 */

import { PublicKey } from "@solana/web3.js";
import type { TokenMintAddress } from "@nexustrade/shared";
import {
  RAYDIUM_CPMM_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  WSOL_MINT,
  adaptRaydiumCpmmPoolState,
} from "./RaydiumCpmmPoolStateAdapter.js";
import {
  RAYDIUM_CPMM_AUTHORITY,
  parseRaydiumCpmmAccount,
} from "../research/pilot/RaydiumCpmmParser.js";
import { isCanonicalSolanaBase58 } from "../research/pilot/RaydiumAmmParser.js";
import { parseSolanaRpcMintAccountResponse } from "../providers/solana-rpc/SolanaRpcMintAccountParser.js";

export const CPMM_LP_METHOD = "CPMM_HOLDER_BURN_ONLY_V1" as const;
export const CPMM_LP_POLICY_ID = "CPMM_LP_EVIDENCE_POLICY_V1" as const;
export const CPMM_LP_UPSTREAM_COMMIT = "b3187ae53a1b95a201f855a59024a12ca8f5b51a" as const;

/** Fixed policy: 90/100 holder-burn threshold, 15,000 ms age at `D`, no clock skew. */
export const CPMM_LP_EVIDENCE_POLICY = Object.freeze({
  id: CPMM_LP_POLICY_ID,
  executionContext: "PAPER_SIMULATION" as const,
  thresholdNumerator: 90n,
  thresholdDenominator: 100n,
  initialUnmintedLp: 100n,
  maxEvidenceAgeMs: 15_000,
  clockSkewToleranceMs: 0,
  expectedLpMintDecimals: 9,
});

/** `POOL_LP_MINT_SEED` at `states/pool.rs:8` (b3187ae). */
const POOL_LP_MINT_SEED = "pool_lp_mint";
const ACCOUNT_LENGTHS = Object.freeze([637, 165, 165, 82] as const);
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const PROVIDER_ASSUMPTIONS: readonly string[] = Object.freeze([
  "One getMultipleAccounts response supplies all four accounts at one provider context slot: provider-relative slot consistency, not an atomic read and not cluster-tip freshness.",
  "Dispatch and completion times are recorded by the caller; nothing here observes the wire.",
]);
const UNRESOLVED_UNCERTAINTIES: readonly string[] = Object.freeze([
  "Correspondence of the deployed CPMM program bytecode to upstream source b3187ae is unverified.",
  "LP held by lock programs or burn-style addresses is outstanding supply and is not counted (L2).",
  "Canonical SPL Token restriction only; no Token-2022 extension audit (T1).",
]);

export interface CpmmLpRawEvidence {
  /** pool, vault0, vault1, lpMint: the addresses that were requested, in this order. */
  readonly requestedAddresses: readonly [string, string, string, string];
  readonly expectedRequestId: number | string;
  /** Request initiation, recorded by the caller. */
  readonly dispatchedAtMs: number;
  /** Response completion, recorded by the caller. */
  readonly completedAtMs: number;
  readonly httpStatus: number;
  readonly bodyComplete: boolean;
  /** Parsed JSON-RPC `getMultipleAccounts` body, encoding "base64". */
  readonly response: unknown;
}

export interface CpmmLpTarget {
  readonly poolAddress: string;
  readonly candidateMint: string;
}

export interface CpmmLpEvaluationParams {
  readonly executionContext: "PAPER_SIMULATION";
  readonly target: CpmmLpTarget;
  /** The active-window decision time `D`. */
  readonly decisionTimeMs: number;
  readonly minimumContextSlot: number;
  readonly evidence: CpmmLpRawEvidence | null | undefined;
}

export type CpmmLpEvidenceStatus = "QUALIFIED" | "BELOW_THRESHOLD" | "REFUSED";

export interface CpmmLpBinding {
  /** Null when the supplied value was not a valid input. */
  readonly poolAddress: string | null;
  readonly candidateMint: string | null;
  /** Null unless the pool state was read. */
  readonly lpMint: string | null;
  readonly decisionTimeMs: number | null;
  readonly minimumContextSlot: number | null;
  readonly method: typeof CPMM_LP_METHOD;
  readonly policy: typeof CPMM_LP_POLICY_ID;
  readonly upstreamCommit: typeof CPMM_LP_UPSTREAM_COMMIT;
}

export interface CpmmLpFacts {
  readonly poolLpSupply: string;
  readonly lpMintSupply: string;
  readonly initialUnmintedLp: "100";
  /** Null when `poolLpSupply` is below the baseline. */
  readonly issued: string | null;
  /** Null when no burn share exists (below baseline or inconsistent supply). */
  readonly burned: string | null;
  readonly lpMintDecimals: number;
  readonly lpMintAuthority: string;
  readonly lpMintFreezeAuthority: null;
}

export interface CpmmLpProvenance {
  readonly contextSlot: number;
  readonly requestId: number | string;
  readonly dispatchedAtMs: number;
  readonly completedAtMs: number;
  readonly retrievalAgeMs: number;
  readonly httpStatus: number;
}

export interface CpmmLpEvidenceResult {
  readonly status: CpmmLpEvidenceStatus;
  /** Refusal code; null for QUALIFIED and BELOW_THRESHOLD. */
  readonly code: string | null;
  readonly binding: CpmmLpBinding;
  /** Present once both supplies, the LP mint and its authorities were established. */
  readonly facts: CpmmLpFacts | null;
  /** Present once timing, transport and the context slot were established. */
  readonly provenance: CpmmLpProvenance | null;
  readonly providerAssumptions: readonly string[];
  readonly unresolvedUncertainties: readonly string[];
  readonly evidenceBoundary: { readonly strategyGateAdmitted: false };
}

const genuineResults = new WeakSet<object>();

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const isNonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

interface ResultParts {
  readonly code: string | null;
  readonly status: CpmmLpEvidenceStatus;
  readonly binding: CpmmLpBinding;
  readonly facts: CpmmLpFacts | null;
  readonly provenance: CpmmLpProvenance | null;
}

function seal(parts: ResultParts): CpmmLpEvidenceResult {
  const result: CpmmLpEvidenceResult = Object.freeze({
    status: parts.status,
    code: parts.code,
    binding: Object.freeze({ ...parts.binding }),
    facts: parts.facts === null ? null : Object.freeze({ ...parts.facts }),
    provenance: parts.provenance === null ? null : Object.freeze({ ...parts.provenance }),
    providerAssumptions: PROVIDER_ASSUMPTIONS,
    unresolvedUncertainties: UNRESOLVED_UNCERTAINTIES,
    evidenceBoundary: Object.freeze({ strategyGateAdmitted: false as const }),
  });
  genuineResults.add(result);
  return result;
}

export type CpmmEvaluationInputCode =
  | "EXECUTION_CONTEXT_PROHIBITED"
  | "INVALID_TARGET"
  | "INVALID_DECISION_TIME"
  | "INVALID_MINIMUM_SLOT";

export type CpmmEvaluationInputCheck =
  | {
      readonly ok: true;
      readonly poolAddress: string;
      readonly candidateMint: string;
      readonly decisionTimeMs: number;
      readonly minimumContextSlot: number;
    }
  | {
      readonly ok: false;
      readonly code: CpmmEvaluationInputCode;
      /** Each value is null unless it was validated before the failing check. */
      readonly poolAddress: string | null;
      readonly candidateMint: string | null;
      readonly decisionTimeMs: number | null;
      readonly minimumContextSlot: number | null;
    };

/**
 * §4.2 step 1, shared with the CPMM security context so both apply identical rules: PAPER context;
 * canonical base58 pool and mint, mint not WSOL; `D` and the slot floor positive safe integers.
 */
export function checkCpmmEvaluationInputs(
  executionContext: unknown,
  poolAddress: unknown,
  candidateMint: unknown,
  decisionTimeMs: unknown,
  minimumContextSlot: unknown,
): CpmmEvaluationInputCheck {
  const none = {
    poolAddress: null,
    candidateMint: null,
    decisionTimeMs: null,
    minimumContextSlot: null,
  };
  if (executionContext !== CPMM_LP_EVIDENCE_POLICY.executionContext) {
    return { ok: false, code: "EXECUTION_CONTEXT_PROHIBITED", ...none };
  }
  if (
    typeof poolAddress !== "string" ||
    typeof candidateMint !== "string" ||
    !isCanonicalSolanaBase58(poolAddress) ||
    !isCanonicalSolanaBase58(candidateMint) ||
    candidateMint === WSOL_MINT
  ) {
    return { ok: false, code: "INVALID_TARGET", ...none };
  }
  if (!isPositiveSafeInteger(decisionTimeMs)) {
    return { ok: false, code: "INVALID_DECISION_TIME", ...none, poolAddress, candidateMint };
  }
  if (!isPositiveSafeInteger(minimumContextSlot)) {
    return {
      ok: false,
      code: "INVALID_MINIMUM_SLOT",
      ...none,
      poolAddress,
      candidateMint,
      decisionTimeMs,
    };
  }
  return { ok: true, poolAddress, candidateMint, decisionTimeMs, minimumContextSlot };
}

/** Owned copy of one account after the per-account envelope guards. */
interface OwnedAccount {
  readonly address: string;
  readonly owner: string;
  readonly lamports: number;
  readonly base64: string;
  readonly bytes: Buffer;
  readonly space: number | undefined;
}

type Step<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string };
const fail = (code: string): { readonly ok: false; readonly code: string } => ({ ok: false, code });

/** Per-account envelope (§4.2 step 5). Reads each caller field once; returns owned values. */
function snapshotAccount(entry: unknown, position: number, address: string): Step<OwnedAccount> {
  if (!isPlainObject(entry)) return fail(`ACCOUNT_STRUCTURE_INVALID:${position}`);
  const executable: unknown = entry.executable;
  const owner: unknown = entry.owner;
  const lamports: unknown = entry.lamports;
  const data: unknown = entry.data;
  const hasSpace = "space" in entry;
  const space: unknown = hasSpace ? entry.space : undefined;
  if (executable === true) return fail(`ACCOUNT_EXECUTABLE:${position}`);
  if (executable !== false) return fail(`ACCOUNT_STRUCTURE_INVALID:${position}`);
  if (typeof owner !== "string" || !isNonNegativeSafeInteger(lamports)) {
    return fail(`ACCOUNT_STRUCTURE_INVALID:${position}`);
  }
  if (!Array.isArray(data) || data.length !== 2) {
    return fail(`ACCOUNT_DATA_ENCODING_INVALID:${position}`);
  }
  const encoded: unknown = data[0];
  const encoding: unknown = data[1];
  if (typeof encoded !== "string" || encoding !== "base64") {
    return fail(`ACCOUNT_DATA_ENCODING_INVALID:${position}`);
  }
  if (encoded.length % 4 !== 0 || !CANONICAL_BASE64.test(encoded)) {
    return fail(`ACCOUNT_DATA_NONCANONICAL:${position}`);
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) return fail(`ACCOUNT_DATA_NONCANONICAL:${position}`);
  if (bytes.length !== ACCOUNT_LENGTHS[position]) return fail(`ACCOUNT_LENGTH_INVALID:${position}`);
  if (hasSpace && space !== bytes.length) return fail(`ACCOUNT_SPACE_MISMATCH:${position}`);
  return {
    ok: true,
    value: {
      address,
      owner,
      lamports,
      base64: encoded,
      bytes,
      space: hasSpace ? bytes.length : undefined,
    },
  };
}

/** The guard's own reading of the 82-byte SPL mint (literal offsets, strict option tags). */
interface MintReading {
  readonly mintAuthority: string | null;
  readonly supply: bigint;
  readonly decimals: number;
  readonly freezeAuthority: string | null;
}

function readCOptionTag(bytes: Buffer, offset: number): "NONE" | "SOME" | "INVALID" {
  const tag = bytes.subarray(offset, offset + 4);
  if (tag[1] !== 0 || tag[2] !== 0 || tag[3] !== 0) return "INVALID";
  if (tag[0] === 0) return "NONE";
  if (tag[0] === 1) return "SOME";
  return "INVALID";
}

function readMint(account: OwnedAccount): Step<MintReading> {
  if (account.owner !== SPL_TOKEN_PROGRAM_ID) return fail("LP_MINT_PROGRAM_UNSUPPORTED");
  const bytes = account.bytes;
  const mintTag = readCOptionTag(bytes, 0);
  if (mintTag === "INVALID") return fail("LP_MINT_COPTION_TAG_INVALID:MINT_AUTHORITY");
  const freezeTag = readCOptionTag(bytes, 46);
  if (freezeTag === "INVALID") return fail("LP_MINT_COPTION_TAG_INVALID:FREEZE_AUTHORITY");
  const initialized = bytes[45];
  if (initialized === 0) return fail("LP_MINT_UNINITIALIZED");
  if (initialized !== 1) return fail("LP_MINT_INITIALIZED_FLAG_INVALID");
  // A None option's 32-byte body is ignored, as SPL Token's `unpack_coption_key` does.
  return {
    ok: true,
    value: {
      mintAuthority:
        mintTag === "SOME"
          ? new PublicKey(Uint8Array.from(bytes.subarray(4, 36))).toBase58()
          : null,
      supply: bytes.readBigUInt64LE(36),
      decimals: bytes[44] as number,
      freezeAuthority:
        freezeTag === "SOME"
          ? new PublicKey(Uint8Array.from(bytes.subarray(50, 82))).toBase58()
          : null,
    },
  };
}

/** Accepted parser on a single-account envelope rebuilt from owned values (§4.2 step 9). */
function crossCheckWithAcceptedParser(
  account: OwnedAccount,
  contextSlot: number,
  requestId: number | string,
  dispatchedAtMs: number,
  reading: MintReading,
): string | null {
  const envelope = {
    jsonrpc: "2.0",
    id: requestId,
    result: {
      context: { slot: contextSlot },
      value: {
        owner: account.owner,
        executable: false,
        lamports: account.lamports,
        data: [account.base64, "base64"],
        ...(account.space !== undefined ? { space: account.space } : {}),
      },
    },
  };
  const parsed = parseSolanaRpcMintAccountResponse(
    envelope,
    account.address as TokenMintAddress,
    new Date(dispatchedAtMs),
    "BASE64_LAYOUT",
  );
  if (!parsed.ok) return `LP_MINT_PARSE_FAILED:${parsed.category}`;
  const data = parsed.data;
  const agrees =
    data.parser === "BASE64_LAYOUT" &&
    data.tokenProgram === account.owner &&
    data.supply === reading.supply.toString() &&
    data.decimals === reading.decimals &&
    data.isInitialized === true &&
    (data.mintAuthority ?? null) === reading.mintAuthority &&
    (data.freezeAuthority ?? null) === reading.freezeAuthority;
  return agrees ? null : "LP_MINT_PARSER_DISAGREEMENT";
}

/** Owned snapshot of everything used after the first `await`. */
interface OwnedPreDerivation {
  readonly binding: CpmmLpBinding;
  readonly provenance: CpmmLpProvenance;
  readonly poolAddress: string;
  readonly lpMint: string;
  readonly poolLpSupply: bigint;
  readonly poolLpMintDecimals: number;
  readonly mint: MintReading;
}

/**
 * Synchronous part: guards 1-9 over the caller's input, read once. Returns either a sealed refusal
 * or owned values. No caller object is referenced after this returns.
 */
function guardAndSnapshot(
  params: CpmmLpEvaluationParams,
): { readonly refused: CpmmLpEvidenceResult } | { readonly owned: OwnedPreDerivation } {
  const suppliedParams: unknown = params;
  const p = isPlainObject(suppliedParams) ? suppliedParams : {};
  const executionContext: unknown = p.executionContext;
  const target: unknown = p.target;
  const decisionTimeSupplied: unknown = p.decisionTimeMs;
  const minimumSlotSupplied: unknown = p.minimumContextSlot;
  const evidenceSupplied: unknown = p.evidence;
  const targetRecord = isPlainObject(target) ? target : {};
  const poolSupplied: unknown = targetRecord.poolAddress;
  const mintSupplied: unknown = targetRecord.candidateMint;

  // 1. Context and target.
  const inputs = checkCpmmEvaluationInputs(
    executionContext,
    poolSupplied,
    mintSupplied,
    decisionTimeSupplied,
    minimumSlotSupplied,
  );
  let binding: CpmmLpBinding = {
    poolAddress: inputs.poolAddress,
    candidateMint: inputs.candidateMint,
    lpMint: null,
    decisionTimeMs: inputs.decisionTimeMs,
    minimumContextSlot: inputs.minimumContextSlot,
    method: CPMM_LP_METHOD,
    policy: CPMM_LP_POLICY_ID,
    upstreamCommit: CPMM_LP_UPSTREAM_COMMIT,
  };
  let provenance: CpmmLpProvenance | null = null;
  const refuse = (code: string) => ({
    refused: seal({ status: "REFUSED", code, binding, facts: null, provenance }),
  });
  if (!inputs.ok) return refuse(inputs.code);
  const { poolAddress, candidateMint, decisionTimeMs, minimumContextSlot } = inputs;

  if (!isPlainObject(evidenceSupplied)) return refuse("EVIDENCE_MISSING");
  const dispatchedSupplied: unknown = evidenceSupplied.dispatchedAtMs;
  const completedSupplied: unknown = evidenceSupplied.completedAtMs;
  const requestedSupplied: unknown = evidenceSupplied.requestedAddresses;
  const requestIdSupplied: unknown = evidenceSupplied.expectedRequestId;
  const httpStatusSupplied: unknown = evidenceSupplied.httpStatus;
  const bodyCompleteSupplied: unknown = evidenceSupplied.bodyComplete;
  const response: unknown = evidenceSupplied.response;

  // 2. Timing, on the LP batch's own dispatch and completion times.
  if (
    !isPositiveSafeInteger(dispatchedSupplied) ||
    !isPositiveSafeInteger(completedSupplied) ||
    completedSupplied < dispatchedSupplied
  ) {
    return refuse("RETRIEVAL_TIMES_INVALID");
  }
  const dispatchedAtMs = dispatchedSupplied;
  const completedAtMs = completedSupplied;
  const retrievalAgeMs = decisionTimeMs - dispatchedAtMs;
  if (retrievalAgeMs < -CPMM_LP_EVIDENCE_POLICY.clockSkewToleranceMs) {
    return refuse("FUTURE_DATED_EVIDENCE");
  }
  if (completedAtMs > decisionTimeMs) return refuse("COMPLETED_AFTER_DECISION");
  if (retrievalAgeMs > CPMM_LP_EVIDENCE_POLICY.maxEvidenceAgeMs) {
    return refuse("STALE_RETRIEVAL_EVIDENCE");
  }

  // 3. Request metadata and response envelope.
  if (!Number.isSafeInteger(httpStatusSupplied) || typeof bodyCompleteSupplied !== "boolean") {
    return refuse("INVALID_TRANSPORT_METADATA");
  }
  const httpStatus = httpStatusSupplied as number;
  const validRequestId =
    isNonNegativeSafeInteger(requestIdSupplied) ||
    (typeof requestIdSupplied === "string" && requestIdSupplied.length > 0);
  if (!validRequestId || !Array.isArray(requestedSupplied) || requestedSupplied.length !== 4) {
    return refuse("INVALID_REQUEST_METADATA");
  }
  const requestId = requestIdSupplied as number | string;
  const requested: string[] = [];
  for (let i = 0; i < 4; i++) {
    const address: unknown = requestedSupplied[i];
    if (typeof address !== "string" || !isCanonicalSolanaBase58(address)) {
      return refuse("INVALID_REQUEST_METADATA");
    }
    requested.push(address);
  }
  if (httpStatus < 200 || httpStatus > 299) return refuse("REQUEST_NOT_OK");
  if (!bodyCompleteSupplied) return refuse("RESPONSE_INCOMPLETE");
  if (!isPlainObject(response)) return refuse("RESPONSE_NOT_JSON");
  const jsonrpc: unknown = response.jsonrpc;
  const hasId = "id" in response;
  const id: unknown = response.id;
  const result: unknown = response.result;
  const error: unknown = response.error;
  if (jsonrpc !== "2.0") return refuse("JSON_RPC_VERSION_INVALID");
  if (!hasId) return refuse("JSON_RPC_ID_MISSING");
  if (id !== requestId) return refuse("JSON_RPC_ID_MISMATCH");
  if (error !== undefined) {
    return refuse(
      result !== undefined ? "JSON_RPC_CONTRADICTORY_ERROR_AND_RESULT" : "JSON_RPC_ERROR",
    );
  }
  if (!isPlainObject(result)) return refuse("JSON_RPC_RESULT_MISSING");
  const context: unknown = result.context;
  const value: unknown = result.value;
  const slotSupplied: unknown = isPlainObject(context) ? context.slot : undefined;
  if (!isNonNegativeSafeInteger(slotSupplied)) return refuse("CONTEXT_SLOT_INVALID");
  const contextSlot = slotSupplied;
  provenance = {
    contextSlot,
    requestId,
    dispatchedAtMs,
    completedAtMs,
    retrievalAgeMs,
    httpStatus,
  };
  if (!Array.isArray(value) || value.length !== 4) return refuse("ACCOUNT_SET_INVALID");
  const entries: unknown[] = [value[0], value[1], value[2], value[3]];
  for (let i = 0; i < 4; i++) {
    if (entries[i] === null) return refuse(`ACCOUNT_NOT_FOUND:${i}`);
  }

  // 4. Slot floor.
  if (contextSlot < minimumContextSlot) return refuse("CONTEXT_SLOT_BELOW_MINIMUM");

  // 5. Per-account envelope; decoded into owned buffers.
  const accounts: OwnedAccount[] = [];
  for (let i = 0; i < 4; i++) {
    const step = snapshotAccount(entries[i], i, requested[i] as string);
    if (!step.ok) return refuse(step.code);
    accounts.push(step.value);
  }
  const [poolAccount, vault0Account, vault1Account, lpMintAccount] = accounts as [
    OwnedAccount,
    OwnedAccount,
    OwnedAccount,
    OwnedAccount,
  ];

  // 6. Accepted pool-state adapter, each account at the response context slot.
  const toRaw = (account: OwnedAccount) => ({
    address: account.address,
    data: account.bytes,
    ownerProgramId: account.owner,
    slot: contextSlot,
  });
  let adapted: ReturnType<typeof adaptRaydiumCpmmPoolState>;
  try {
    adapted = adaptRaydiumCpmmPoolState({
      target: { poolAddress, candidateMint },
      poolAccount: toRaw(poolAccount),
      vault0Account: toRaw(vault0Account),
      vault1Account: toRaw(vault1Account),
    });
  } catch {
    return refuse("POOL_STATE_REFUSED:ADAPTER_THREW");
  }
  if (!adapted.ok) return refuse(`POOL_STATE_REFUSED:${adapted.refusalCode}`);
  // The adapter does not expose the recorded vault order or `lp_mint_decimals`; the accepted
  // parser it called reads them from the same owned bytes.
  const poolParse = parseRaydiumCpmmAccount(
    poolAccount.bytes,
    poolAccount.address,
    poolAccount.owner,
    contextSlot,
  );
  if (!poolParse.ok) return refuse("POOL_STATE_REFUSED:CORRUPTED_LAYOUT");
  const poolState = poolParse.state;
  if (poolState.lpMint !== adapted.lpMint || poolState.lpSupply !== adapted.lpSupply) {
    return refuse("POOL_STATE_REFUSED:CORRUPTED_LAYOUT");
  }
  const lpMint = adapted.lpMint;
  binding = { ...binding, lpMint };

  // 7. Requested identities against the pool's recorded addresses.
  if (
    poolAccount.address !== poolAddress ||
    vault0Account.address !== poolState.token0Vault ||
    vault1Account.address !== poolState.token1Vault ||
    lpMintAccount.address !== lpMint
  ) {
    return refuse("REQUESTED_ACCOUNT_MISMATCH");
  }

  // 8. LP mint layout guards, before the accepted parser.
  const mint = readMint(lpMintAccount);
  if (!mint.ok) return refuse(mint.code);

  // 9. Accepted parser, which must agree with the guard's reading.
  const disagreement = crossCheckWithAcceptedParser(
    lpMintAccount,
    contextSlot,
    requestId,
    dispatchedAtMs,
    mint.value,
  );
  if (disagreement !== null) return refuse(disagreement);

  return {
    owned: {
      binding,
      provenance,
      poolAddress,
      lpMint,
      poolLpSupply: adapted.lpSupply,
      poolLpMintDecimals: poolState.lpMintDecimals,
      mint: mint.value,
    },
  };
}

/**
 * Evaluates one raw CPMM LP evidence batch at `D`. Asynchronous only for the installed SDK's
 * `PublicKey.findProgramAddress`; all caller input is read and copied before that `await`.
 */
export async function evaluateRaydiumCpmmLpEvidence(
  params: CpmmLpEvaluationParams,
): Promise<CpmmLpEvidenceResult> {
  const guarded = guardAndSnapshot(params);
  if ("refused" in guarded) return guarded.refused;
  const owned = guarded.owned;
  const refuse = (code: string) =>
    seal({
      status: "REFUSED",
      code,
      binding: owned.binding,
      facts: null,
      provenance: owned.provenance,
    });

  // 10. Expected LP mint (§3.4): canonical PDA, authority, freeze, decimals.
  let canonicalLpMint: string;
  try {
    const [pda] = await PublicKey.findProgramAddress(
      [Buffer.from(POOL_LP_MINT_SEED, "utf8"), new PublicKey(owned.poolAddress).toBytes()],
      new PublicKey(RAYDIUM_CPMM_PROGRAM_ID),
    );
    canonicalLpMint = pda.toBase58();
  } catch {
    return refuse("LP_MINT_DERIVATION_FAILED");
  }
  if (owned.lpMint !== canonicalLpMint) return refuse("LP_MINT_ADDRESS_NOT_CANONICAL");
  if (owned.mint.mintAuthority !== RAYDIUM_CPMM_AUTHORITY) {
    return refuse("LP_MINT_AUTHORITY_UNEXPECTED");
  }
  if (owned.mint.freezeAuthority !== null) return refuse("LP_MINT_FREEZE_AUTHORITY_PRESENT");
  if (owned.mint.decimals !== CPMM_LP_EVIDENCE_POLICY.expectedLpMintDecimals) {
    return refuse("LP_DECIMALS_UNEXPECTED");
  }
  if (owned.mint.decimals !== owned.poolLpMintDecimals) return refuse("LP_DECIMALS_MISMATCH");

  // 11. Supply facts and method `CPMM_HOLDER_BURN_ONLY_V1` (§3.3), exact bigint.
  const poolLpSupply = owned.poolLpSupply;
  const lpMintSupply = owned.mint.supply;
  const baseline = CPMM_LP_EVIDENCE_POLICY.initialUnmintedLp;
  const issued = poolLpSupply >= baseline ? poolLpSupply - baseline : null;
  const burned = issued !== null && lpMintSupply <= issued ? issued - lpMintSupply : null;
  const facts: CpmmLpFacts = {
    poolLpSupply: poolLpSupply.toString(),
    lpMintSupply: lpMintSupply.toString(),
    initialUnmintedLp: "100",
    issued: issued === null ? null : issued.toString(),
    burned: burned === null ? null : burned.toString(),
    lpMintDecimals: owned.mint.decimals,
    lpMintAuthority: RAYDIUM_CPMM_AUTHORITY,
    lpMintFreezeAuthority: null,
  };
  const withFacts = (status: CpmmLpEvidenceStatus, code: string | null) =>
    seal({ status, code, binding: owned.binding, facts, provenance: owned.provenance });
  if (issued === null) return withFacts("REFUSED", "LP_SUPPLY_BELOW_BASELINE");
  if (burned === null) return withFacts("REFUSED", "LP_SUPPLY_INCONSISTENT");
  if (issued === 0n) return withFacts("REFUSED", "LP_NO_ISSUED_SUPPLY");
  const qualified =
    CPMM_LP_EVIDENCE_POLICY.thresholdDenominator * burned >=
    CPMM_LP_EVIDENCE_POLICY.thresholdNumerator * issued;
  return withFacts(qualified ? "QUALIFIED" : "BELOW_THRESHOLD", null);
}

/** True only for result objects created by this module (copies and hand-built objects are not). */
export function isGenuineCpmmLpResult(value: unknown): value is CpmmLpEvidenceResult {
  return typeof value === "object" && value !== null && genuineResults.has(value);
}

export interface CpmmLpBindingExpectation {
  readonly target: CpmmLpTarget;
  readonly decisionTimeMs: number;
  readonly minimumContextSlot: number;
}

/**
 * Empty only when `result` is genuine and every binding field equals the expected value,
 * including the fixed method, policy and upstream commit.
 */
export function checkCpmmLpResultBinding(
  result: unknown,
  expected: CpmmLpBindingExpectation,
): readonly string[] {
  if (!isGenuineCpmmLpResult(result)) return Object.freeze(["LP_RESULT_NOT_GENUINE"]);
  const b = result.binding;
  const codes: string[] = [];
  const check = (field: string, actual: unknown, wanted: unknown) => {
    if (actual !== wanted) codes.push(`LP_BINDING_MISMATCH:${field}`);
  };
  check("poolAddress", b.poolAddress, expected?.target?.poolAddress);
  check("candidateMint", b.candidateMint, expected?.target?.candidateMint);
  check("decisionTimeMs", b.decisionTimeMs, expected?.decisionTimeMs);
  check("minimumContextSlot", b.minimumContextSlot, expected?.minimumContextSlot);
  check("method", b.method, CPMM_LP_METHOD);
  check("policy", b.policy, CPMM_LP_POLICY_ID);
  check("upstreamCommit", b.upstreamCommit, CPMM_LP_UPSTREAM_COMMIT);
  return Object.freeze(codes);
}

/**
 * Rechecks an observed LP result at a later final time, with the same rule as the accepted
 * `findPaperSecurityEvidenceExpiredAt`: monotonic, no extension, no skew. Returns `["LP"]` when an
 * observed (QUALIFIED or BELOW_THRESHOLD) result is no longer fresh, or when the final time precedes
 * `D`; refused results contribute nothing. A non-genuine value is always reported as expired.
 */
export function findCpmmLpEvidenceExpiredAt(result: unknown, finalTimeMs: number): readonly "LP"[] {
  if (!isGenuineCpmmLpResult(result)) return Object.freeze(["LP" as const]);
  if (result.status === "REFUSED" || result.provenance === null) return Object.freeze([]);
  const decisionTimeMs = result.binding.decisionTimeMs;
  const ageMs = finalTimeMs - result.provenance.dispatchedAtMs;
  const expired =
    decisionTimeMs === null ||
    !Number.isFinite(finalTimeMs) ||
    finalTimeMs < decisionTimeMs ||
    !Number.isFinite(ageMs) ||
    ageMs < 0 ||
    ageMs > CPMM_LP_EVIDENCE_POLICY.maxEvidenceAgeMs;
  return Object.freeze(expired ? ["LP" as const] : []);
}
