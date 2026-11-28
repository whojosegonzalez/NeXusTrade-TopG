/**
 * Portable synthetic fixtures for CpmmWitnessedHistory tests. Every value is generated here
 * (deterministic seeds); nothing is read from data/, the network or an environment file.
 */
import { encodeBase58 } from "../../providers/solana-rpc/SolanaRpcMintAccountParser.js";
import type { PaperRequestLedgerEntry } from "../PaperRequestSession.js";
import type { RaydiumCpmmPoolStateSuccess } from "../RaydiumCpmmPoolStateAdapter.js";
import type { CpmmAdapterBinding } from "../RaydiumCpmmTransactionSourceAdapter.js";
import {
  CPMM_HISTORY_LIMITS,
  CPMM_HISTORY_PURPOSES,
  cpmmBootstrapPageBody,
  cpmmCutoffBlockTimeBody,
  cpmmCutoffSlotBody,
  cpmmHistoryPageBody,
  type CpmmHistoryExchange,
  type CpmmHistoryRequestKind,
} from "../CpmmWitnessedHistory.js";

/** Deterministic canonical bytes from a seed (never all zeros). */
function seededBytes(seed: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = (seed * 2654435761 + 12345) >>> 0;
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = (x >>> 16) & 0xff;
  }
  out[0] = (out[0]! | 1) & 0xff;
  return out;
}

/** A canonical 64-byte base58 transaction signature. */
export const syntheticSignature = (seed: number): string => encodeBase58(seededBytes(seed, 64));
/** A canonical 32-byte base58 account address. */
export const syntheticAddress = (seed: number): string =>
  encodeBase58(seededBytes(seed + 1_000_000, 32));

export const SYNTHETIC_POOL = syntheticAddress(1);
export const SYNTHETIC_MINT = syntheticAddress(2);
export const SYNTHETIC_RPC_URL = "https://rpc.synthetic.invalid/history";
export const SYNTHETIC_BINDING: CpmmAdapterBinding = Object.freeze({
  poolAddress: SYNTHETIC_POOL,
  candidateMint: SYNTHETIC_MINT,
});

/** A minimal acquisition-verified CPMM pool context for the binding (synthetic). */
export function syntheticPoolContext(
  overrides: Record<string, unknown> = {},
): RaydiumCpmmPoolStateSuccess {
  return {
    ok: true,
    poolAddress: SYNTHETIC_POOL,
    candidateMint: SYNTHETIC_MINT,
    verification: {
      ownerVerified: true,
      vaultAuthoritiesVerified: true,
      tokenProgramsVerified: true,
      authBumpVerified: true,
      slotProvenance: { poolSlot: 900, vault0Slot: 900, vault1Slot: 900, consistentSlot: 900 },
    },
    ...overrides,
  } as unknown as RaydiumCpmmPoolStateSuccess;
}

export interface SyntheticHistoryRecord {
  readonly signature: string;
  readonly slot: number;
  readonly blockTime: number | null;
  readonly err?: unknown;
  readonly confirmationStatus?: "confirmed" | "finalized";
}

/** A getSignaturesForAddress record exactly as the reviewed page analyzer expects. */
export const rpcRecord = (r: SyntheticHistoryRecord) => ({
  signature: r.signature,
  slot: r.slot,
  err: r.err ?? null,
  memo: null,
  blockTime: r.blockTime,
  confirmationStatus: r.confirmationStatus ?? "confirmed",
});

export const pageResponse = (id: number, records: readonly SyntheticHistoryRecord[]) =>
  JSON.stringify({ jsonrpc: "2.0", id, result: records.map(rpcRecord) });
export const scalarResponse = (id: number, result: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, result });
export const errorResponse = (id: number, code: number) =>
  JSON.stringify({ jsonrpc: "2.0", id, error: { code, message: "synthetic error" } });

/** A ledger entry as the session would record it (all fields explicit). */
export function syntheticEntry(
  kind: CpmmHistoryRequestKind,
  seq: number,
  jsonRpcId: number,
  overrides: Partial<PaperRequestLedgerEntry> = {},
): PaperRequestLedgerEntry {
  return {
    seq,
    lane: "SOLANA_RPC",
    owner: "FLOW",
    purpose: CPMM_HISTORY_PURPOSES[kind],
    requestedIdentity: SYNTHETIC_POOL,
    jsonRpcId,
    dispatchedAtMs: 1_000 + seq * 3_000,
    completedAtMs: 1_000 + seq * 3_000 + 100,
    httpStatus: 200,
    bodyComplete: true,
    error: null,
    ...overrides,
  };
}

/** An owned exchange with the exact request body and a complete response. */
export function syntheticExchange(
  kind: CpmmHistoryRequestKind,
  seq: number,
  requestBody: string,
  responseBody: string,
  overrides: Partial<PaperRequestLedgerEntry> = {},
): CpmmHistoryExchange {
  const id = (JSON.parse(requestBody) as { id: number }).id;
  const body = Buffer.from(responseBody, "utf8");
  return {
    kind,
    entry: syntheticEntry(kind, seq, id, overrides),
    requestBody,
    bodyState: "COMPLETE",
    body,
    observedBodyBytes: body.length,
    maxResponseBytes:
      kind === "PAGE" || kind === "BOOTSTRAP_PAGE"
        ? CPMM_HISTORY_LIMITS.pageMaxResponseBytes
        : CPMM_HISTORY_LIMITS.cutoffMaxResponseBytes,
  };
}

export const bootstrapExchange = (seq: number, id: number, records: SyntheticHistoryRecord[]) =>
  syntheticExchange(
    "BOOTSTRAP_PAGE",
    seq,
    cpmmBootstrapPageBody(SYNTHETIC_POOL, id),
    pageResponse(id, records),
  );
export const slotExchange = (seq: number, id: number, slot: unknown) =>
  syntheticExchange("CUTOFF_SLOT", seq, cpmmCutoffSlotBody(id), scalarResponse(id, slot));
export const blockTimeExchange = (seq: number, id: number, slot: number, time: unknown) =>
  syntheticExchange(
    "CUTOFF_BLOCK_TIME",
    seq,
    cpmmCutoffBlockTimeBody(slot, id),
    scalarResponse(id, time),
  );
export const pageExchange = (
  seq: number,
  id: number,
  minContextSlot: number,
  records: SyntheticHistoryRecord[],
  before?: string,
) =>
  syntheticExchange(
    "PAGE",
    seq,
    cpmmHistoryPageBody(SYNTHETIC_POOL, id, minContextSlot, before),
    pageResponse(id, records),
  );

/** What a scripted history responder returns for one exact request. */
export interface SyntheticHistoryScript {
  readonly cutoffSlot: number;
  readonly cutoffTime: number | null;
  readonly bootstrap: readonly SyntheticHistoryRecord[];
  /** Enumeration pages in order (page 1 has no `before`). */
  readonly pages: readonly (readonly SyntheticHistoryRecord[])[];
}

/**
 * A strict scripted RPC: each request body must equal the exact body the collector should send
 * for the next expected step, otherwise the responder throws (failing the test). Returns the
 * response text for the body.
 */
export function strictHistoryResponder(script: SyntheticHistoryScript): (body: string) => string {
  let pageIndex = 0;
  return (body: string) => {
    const req = JSON.parse(body) as { id: number; method: string; params: unknown[] };
    const id = req.id;
    if (req.method === "getSlot") {
      if (body !== cpmmCutoffSlotBody(id)) throw new Error(`UNEXPECTED_BODY ${body}`);
      return scalarResponse(id, script.cutoffSlot);
    }
    if (req.method === "getBlockTime") {
      if (body !== cpmmCutoffBlockTimeBody(script.cutoffSlot, id)) {
        throw new Error(`UNEXPECTED_BODY ${body}`);
      }
      return scalarResponse(id, script.cutoffTime);
    }
    if (req.method === "getSignaturesForAddress") {
      if (body === cpmmBootstrapPageBody(SYNTHETIC_POOL, id)) {
        return pageResponse(id, script.bootstrap);
      }
      const before = pageIndex === 0 ? undefined : script.pages[pageIndex - 1]!.at(-1)!.signature;
      if (body !== cpmmHistoryPageBody(SYNTHETIC_POOL, id, script.cutoffSlot, before)) {
        throw new Error(`UNEXPECTED_BODY ${body}`);
      }
      const page = script.pages[pageIndex++];
      if (!page) throw new Error("UNSCRIPTED_PAGE");
      return pageResponse(id, page);
    }
    throw new Error(`UNEXPECTED_METHOD ${req.method}`);
  };
}

/** A legitimate bounded-reader overflow: exactly the cap retained, more observed. */
export function asOverflow(
  x: CpmmHistoryExchange,
  observed = x.maxResponseBytes + 1,
): CpmmHistoryExchange {
  const body = Buffer.alloc(x.maxResponseBytes, 0x20);
  return {
    ...x,
    entry: { ...x.entry, bodyComplete: false, error: "RESPONSE_TOO_LARGE" },
    bodyState: "PARTIAL_OVERFLOW",
    body,
    observedBodyBytes: observed,
  };
}

/** A legitimate unread response (timeout, abort, network error): no body, an error recorded. */
export function asNotRead(
  x: CpmmHistoryExchange,
  error = "REQUEST_TIMED_OUT",
  httpStatus: number | null = null,
): CpmmHistoryExchange {
  return {
    ...x,
    entry: { ...x.entry, bodyComplete: false, error, httpStatus },
    bodyState: "NOT_READ",
    body: null,
    observedBodyBytes: null,
  };
}
