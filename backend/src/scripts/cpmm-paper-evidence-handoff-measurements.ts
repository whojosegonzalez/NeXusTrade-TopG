/**
 * Step 8 CPMM paper evidence handoff: the §3.9 measurements as pure functions (slice G).
 *
 * Report-only and synthetic-only in the first pass: nothing here reads sealed evidence, and nothing
 * it returns becomes a strategy input. The disposal measure is in lamports, while the gate reads
 * USD (D11), so `MISSING_MAX_SINGLE_DISPOSAL` stays the default (D10) whatever it measures. The
 * on-chain counts are the proposed source of `buys5m` and `sells5m` pending D21, and are never
 * replaced by a provider's counts (MB1) or by zero (H4). Momentum and the one-hour change are not
 * derived (§3.9.5, D4, D9).
 *
 * The joined listing counts each signature once: an identical record repeated at the page join is
 * one record, and two different records for one signature make the listing inconsistent
 * (`LISTING_CONFLICT`). A decoded transaction with no swap at the target pool and mint is
 * `POLICY_PENDING_NO_TARGET`; a transaction with target swaps is measured on those swaps only.
 *
 * Retrievals count each signature once too, whatever their input order: identical copies are one
 * retrieval. Copies that disagree in any field are never chosen between (the V5 contract decides
 * between a history and a tracker copy, HC5): a window they fall in, listed or by a copy's block time,
 * is unavailable (`RETRIEVAL_CONFLICT`), and such a signature is never counted or listed in the gap.
 *
 * Exact amounts are `bigint` lamports, returned as decimal strings. The history set is modelled as the
 * listed successful pre-subscription signatures, newest first, up to `H`; the V5 contract's
 * 240-second floor and its tracker accounting (HC5) are deferred to V5.
 */

/** A decoded swap event, as the accepted CPMM decoder's `TradeEvent` gives it. */
export interface CpmmMeasurementTradeEvent {
  readonly poolId: string;
  readonly tokenMint: string;
  readonly side: "BUY" | "SELL";
  readonly solAmount: bigint;
}

/** A listed signature from the joined listing (§3.9.4): the enumeration pages and bootstrap page. */
export interface CpmmMeasurementListedSignature {
  readonly signature: string;
  readonly blockTimeSec: number;
  /** A non-null error marks a failed transaction (the pending failed-transaction policy). */
  readonly err: unknown;
  /** Listed before the subscription: never notified, so only a history retrieval can reach it. */
  readonly preSubscription: boolean;
}

/** One retrieved transaction. */
export interface CpmmMeasurementRetrieval {
  readonly signature: string;
  readonly blockTimeSec: number;
  readonly completedAtMs: number;
  readonly decode:
    | {
        readonly status: "DECODED";
        readonly events: readonly CpmmMeasurementTradeEvent[];
        /** The wallets whose `M` balance fell in the transaction (diagnostic labels only). */
        readonly owners?: readonly string[];
      }
    | { readonly status: "UNRESOLVED" }
    | { readonly status: "NO_MATCHING_SWAPS" };
}

export interface CpmmMeasurementLabels {
  readonly poolCreator?: string;
  readonly providerCreator?: string;
  readonly providerInsiders?: readonly string[];
  readonly providerBundlers?: readonly string[];
}

export interface CpmmMeasurementInput {
  /** The measurement scope; accepted 2026-12-09, so it no longer stops anything by default. */
  readonly scopeAccepted?: boolean;
  readonly pool: string;
  readonly mint: string;
  readonly cutoffBlockTimeMs: number;
  readonly decisionTimeMs: number;
  /** The verified `timing.onChainCutoffAgeMs`. */
  readonly onChainCutoffAgeMs: number;
  readonly listing: {
    readonly records: readonly CpmmMeasurementListedSignature[];
    /** The oldest listed record's block time, in ms. */
    readonly oldestListedBlockTimeMs: number;
    /** The bootstrap page was short (fewer than `20` records): the end of history. */
    readonly endOfHistory: boolean;
  };
  /** `H`: the history retrievals reserved, at most `8` (§3.9.4). */
  readonly historyReserved: number;
  readonly retrievals: readonly CpmmMeasurementRetrieval[];
  /** The LP batch's effective WSOL depth, in lamports; `null` without an LP batch. */
  readonly effectiveDepthLamports: bigint | null;
  readonly labels?: CpmmMeasurementLabels;
}

export const CPMM_MEASUREMENT_DISPOSAL_WINDOW_MS = 180_000;
export const CPMM_MEASUREMENT_COUNTS_WINDOW_MS = 300_000;
export const CPMM_MEASUREMENT_MAX_HISTORY_RESERVED = 8;

/** The fixed reason order of §3.9.3 and §3.9.4 (the scope reasons no longer stop anything). */
const REASONS = [
  "SCOPE_UNDECIDED",
  "LISTING_CONFLICT",
  "RETRIEVAL_CONFLICT",
  "WINDOW_NOT_LISTED",
  "POLICY_PENDING_FAILED_TRANSACTION",
  "RETRIEVAL_CAP",
  "RETRIEVAL_INCOMPLETE",
  "RETRIEVAL_AFTER_D",
  "DECODE_UNRESOLVED",
  "POLICY_PENDING_NO_TARGET",
] as const;
type Reason = (typeof REASONS)[number];
const named = (prefix: "DISPOSAL" | "COUNTS", r: Reason): string =>
  r.startsWith("POLICY_PENDING") ? r : `${prefix}_${r}`;

export interface CpmmMeasurementCoverage {
  readonly status: "MEASURED" | "MEASURED_ZERO" | "UNAVAILABLE";
  /** The first reason in the fixed order; `null` when measured. */
  readonly reason: string | null;
  /** Every reason that holds, in the fixed order. */
  readonly reasons: readonly string[];
}

const ms = (sec: number) => sec * 1000;

const atTarget = (i: CpmmMeasurementInput, e: CpmmMeasurementTradeEvent) =>
  e.poolId === i.pool && e.tokenMint === i.mint;

/** A value as text, with object keys sorted and bigints kept exact, to compare two copies. */
const stableText = (value: unknown): string =>
  JSON.stringify(value, (_k, x: unknown) =>
    typeof x === "bigint"
      ? `${x.toString()}n`
      : x !== null && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(
            Object.entries(x as Record<string, unknown>).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          )
        : x,
  );

/** A record's listed facts, to compare two records of one signature. */
const listedKey = (r: CpmmMeasurementListedSignature): string =>
  stableText([r.blockTimeSec, r.preSubscription, r.err]);

/** Every field of a retrieval the measures read, events and owners in their given order. */
const retrievalKey = (r: CpmmMeasurementRetrieval): string =>
  stableText([
    r.blockTimeSec,
    r.completedAtMs,
    r.decode.status,
    r.decode.status === "DECODED"
      ? [
          r.decode.events.map((e) => [e.poolId, e.tokenMint, e.side, e.solAmount]),
          r.decode.owners ?? [],
        ]
      : null,
  ]);

/**
 * Each retrieved signature once, independent of input order. Identical copies are one retrieval;
 * copies that disagree are set apart with every copy, and none of them is chosen.
 */
function retrievalCopies(retrievals: readonly CpmmMeasurementRetrieval[]) {
  const bySignature = new Map<string, CpmmMeasurementRetrieval[]>();
  for (const r of retrievals) {
    const copies = bySignature.get(r.signature);
    if (copies === undefined) bySignature.set(r.signature, [r]);
    else copies.push(r);
  }
  const unique = new Map<string, CpmmMeasurementRetrieval>();
  const conflicting = new Map<string, readonly CpmmMeasurementRetrieval[]>();
  for (const [signature, copies] of bySignature) {
    if (new Set(copies.map(retrievalKey)).size === 1) unique.set(signature, copies[0]!);
    else conflicting.set(signature, copies);
  }
  return { unique, conflicting };
}

/**
 * §3.9.4: the joined listing, each signature once, in first-listed order. The anchor appears on
 * both pages; an identical repeat is one record. A signature with two different records is left
 * out and named: the listing is inconsistent, and both windows refuse.
 */
function joinedListing(records: readonly CpmmMeasurementListedSignature[]) {
  const first = new Map<string, CpmmMeasurementListedSignature>();
  const conflicting = new Set<string>();
  for (const r of records) {
    const seen = first.get(r.signature);
    if (seen === undefined) first.set(r.signature, r);
    else if (listedKey(seen) !== listedKey(r)) conflicting.add(r.signature);
  }
  return {
    records: [...first.values()].filter((r) => !conflicting.has(r.signature)),
    conflicting,
  };
}

/** §3.9.4's coverage conditions for one window `[cutoff − widthMs, cutoff)`, in their order. */
function coverageOf(i: CpmmMeasurementInput, widthMs: number) {
  const start = i.cutoffBlockTimeMs - widthMs;
  const inThisWindow = (sec: number) => ms(sec) >= start && ms(sec) < i.cutoffBlockTimeMs;
  const listing = joinedListing(i.listing.records);
  const inWindow = listing.records.filter((r) => inThisWindow(r.blockTimeSec));
  const listedHere = new Set(inWindow.map((r) => r.signature));
  const successful = inWindow.filter((r) => r.err === null);
  const reserved = Math.max(
    0,
    Math.min(CPMM_MEASUREMENT_MAX_HISTORY_RESERVED, Math.floor(i.historyReserved)),
  );
  // History retrieves newest first, up to `H`: a listed history signature beyond it is capped.
  const history = listing.records
    .filter((r) => r.err === null && r.preSubscription)
    .map((r, k) => ({ r, k }))
    .sort((a, b) => b.r.blockTimeSec - a.r.blockTimeSec || a.k - b.k)
    .map(({ r }) => r.signature);
  const capped = new Set(history.slice(reserved));
  const copies = retrievalCopies(i.retrievals);
  const used: CpmmMeasurementRetrieval[] = [];
  const holds = new Set<Reason>();
  if (i.scopeAccepted === false) holds.add("SCOPE_UNDECIDED");
  if (listing.conflicting.size > 0) holds.add("LISTING_CONFLICT");
  // A conflict falls in this window when its signature is listed here or any copy's block time is.
  for (const [signature, versions] of copies.conflicting) {
    if (listedHere.has(signature) || versions.some((c) => inThisWindow(c.blockTimeSec))) {
      holds.add("RETRIEVAL_CONFLICT");
    }
  }
  if (!(i.listing.endOfHistory || i.listing.oldestListedBlockTimeMs < start)) {
    holds.add("WINDOW_NOT_LISTED");
  }
  if (inWindow.some((r) => r.err !== null)) holds.add("POLICY_PENDING_FAILED_TRANSACTION");
  for (const r of successful) {
    const got = copies.unique.get(r.signature);
    if (capped.has(r.signature)) holds.add("RETRIEVAL_CAP");
    else if (copies.conflicting.has(r.signature))
      continue; // RETRIEVAL_CONFLICT holds
    else if (got === undefined) holds.add("RETRIEVAL_INCOMPLETE");
    else if (got.completedAtMs > i.decisionTimeMs) holds.add("RETRIEVAL_AFTER_D");
    else if (got.decode.status === "UNRESOLVED") holds.add("DECODE_UNRESOLVED");
    else if (
      got.decode.status === "NO_MATCHING_SWAPS" ||
      !got.decode.events.some((e) => atTarget(i, e))
    ) {
      holds.add("POLICY_PENDING_NO_TARGET");
    } else used.push(got);
  }
  const reasons = REASONS.filter((r) => holds.has(r));
  return { reasons, used, copies };
}

const eventsOf = (r: CpmmMeasurementRetrieval) =>
  r.decode.status === "DECODED" ? r.decode.events : [];

export interface CpmmDisposalMeasure {
  readonly window: { readonly startMs: number; readonly endMs: number };
  readonly coverage: CpmmMeasurementCoverage;
  /** The largest per-transaction sum of `SELL` events at `P`; `null` unless measured. */
  readonly maxSingleTransactionSellLamports: string | null;
  readonly maxSingleTransactionSignature: string | null;
  /** An exact ratio to the effective depth, and its floor in basis points; `null` without depth. */
  readonly maxSingleTransactionSellShareOfDepth: {
    readonly numeratorLamports: string;
    readonly denominatorLamports: string;
    readonly bps: number;
  } | null;
  /** Each counted transaction with its diagnostic labels; labels never change the measure. */
  readonly counted: ReadonlyArray<{
    readonly signature: string;
    readonly sellLamports: string;
    readonly owners: readonly string[];
    readonly roles: readonly string[];
  }>;
  /**
   * Tracker-retrieved transactions at or after the cutoff, complete by `D`: listed once, never
   * counted. A signature whose copies disagree is not listed here.
   */
  readonly gapSignatures: readonly string[];
  /** Every signature whose retrieved copies disagree, wherever it falls; none is chosen or counted. */
  readonly retrievalConflictSignatures: readonly string[];
  readonly cutoffToDecisionGapMs: {
    readonly ms: number;
    readonly label: "NOT_COVERED";
    readonly basis: "MIXED";
  };
  /** The measure is in lamports; the gate input stays unavailable (D10, D11). */
  readonly gateInput: "MISSING_MAX_SINGLE_DISPOSAL";
}

function rolesOf(owners: readonly string[], labels: CpmmMeasurementLabels | undefined): string[] {
  if (labels === undefined) return [];
  const has = (w: string | undefined) => w !== undefined && owners.includes(w);
  const any = (list: readonly string[] | undefined) => (list ?? []).some((w) => owners.includes(w));
  return [
    ...(has(labels.poolCreator) ? ["POOL_CREATOR"] : []),
    ...(has(labels.providerCreator) ? ["PROVIDER_CREATOR"] : []),
    ...(any(labels.providerInsiders) ? ["PROVIDER_INSIDER"] : []),
    ...(any(labels.providerBundlers) ? ["PROVIDER_BUNDLER"] : []),
  ];
}

/** §3.9.3: the largest single-transaction sell at `P` in `[cutoff − 180 s, cutoff)`. */
export function cpmmDisposalMeasure(i: CpmmMeasurementInput): CpmmDisposalMeasure {
  const { reasons, used, copies } = coverageOf(i, CPMM_MEASUREMENT_DISPOSAL_WINDOW_MS);
  const counted = used
    .map((r) => ({
      r,
      sum: eventsOf(r)
        .filter((e) => e.side === "SELL" && atTarget(i, e))
        .reduce((acc, e) => acc + e.solAmount, 0n),
    }))
    .filter((x) => x.sum > 0n);
  const measured = reasons.length === 0;
  let max: (typeof counted)[number] | undefined;
  for (const x of counted) {
    if (
      max === undefined ||
      x.sum > max.sum ||
      (x.sum === max.sum && x.r.signature < max.r.signature)
    ) {
      max = x;
    }
  }
  const depth = i.effectiveDepthLamports;
  const gap = [...copies.unique.values()]
    .filter((r) => ms(r.blockTimeSec) >= i.cutoffBlockTimeMs && r.completedAtMs <= i.decisionTimeMs)
    .map((r) => r.signature)
    .sort();
  const value = !measured ? null : (max?.sum ?? 0n);
  return {
    window: {
      startMs: i.cutoffBlockTimeMs - CPMM_MEASUREMENT_DISPOSAL_WINDOW_MS,
      endMs: i.cutoffBlockTimeMs,
    },
    coverage: {
      status: !measured ? "UNAVAILABLE" : max === undefined ? "MEASURED_ZERO" : "MEASURED",
      reason: measured ? null : named("DISPOSAL", reasons[0]!),
      reasons: reasons.map((r) => named("DISPOSAL", r)),
    },
    maxSingleTransactionSellLamports: value === null ? null : value.toString(),
    maxSingleTransactionSignature: measured && max !== undefined ? max.r.signature : null,
    maxSingleTransactionSellShareOfDepth:
      value === null || depth === null || depth <= 0n
        ? null
        : {
            numeratorLamports: value.toString(),
            denominatorLamports: depth.toString(),
            bps: Number((10_000n * value) / depth),
          },
    counted: measured
      ? counted.map(({ r, sum }) => {
          const owners = r.decode.status === "DECODED" ? [...(r.decode.owners ?? [])] : [];
          return {
            signature: r.signature,
            sellLamports: sum.toString(),
            owners,
            roles: rolesOf(owners, i.labels),
          };
        })
      : [],
    gapSignatures: gap,
    retrievalConflictSignatures: [...copies.conflicting.keys()].sort(),
    cutoffToDecisionGapMs: { ms: i.onChainCutoffAgeMs, label: "NOT_COVERED", basis: "MIXED" },
    gateInput: "MISSING_MAX_SINGLE_DISPOSAL",
  };
}

export interface CpmmCountsMeasure {
  readonly window: { readonly startMs: number; readonly endMs: number };
  readonly coverage: CpmmMeasurementCoverage;
  /** `SWAP_EVENTS` at `P`; `null` unless measured. Never a provider count, never zero-filled. */
  readonly buys5mOnChain: number | null;
  readonly sells5mOnChain: number | null;
  /** Lamports: `solAmount` summed over the `BUY` and `SELL` events at `P`. */
  readonly volume5mSol: string | null;
  readonly unit: "SWAP_EVENTS";
}

/** §3.9.4: the on-chain five-minute counts and volume at `P` in `[cutoff − 300 s, cutoff)`. */
export function cpmmCountsMeasure(i: CpmmMeasurementInput): CpmmCountsMeasure {
  const { reasons, used } = coverageOf(i, CPMM_MEASUREMENT_COUNTS_WINDOW_MS);
  const measured = reasons.length === 0;
  const events = used.flatMap(eventsOf).filter((e) => atTarget(i, e));
  return {
    window: {
      startMs: i.cutoffBlockTimeMs - CPMM_MEASUREMENT_COUNTS_WINDOW_MS,
      endMs: i.cutoffBlockTimeMs,
    },
    coverage: {
      status: measured ? "MEASURED" : "UNAVAILABLE",
      reason: measured ? null : named("COUNTS", reasons[0]!),
      reasons: reasons.map((r) => named("COUNTS", r)),
    },
    buys5mOnChain: measured ? events.filter((e) => e.side === "BUY").length : null,
    sells5mOnChain: measured ? events.filter((e) => e.side === "SELL").length : null,
    volume5mSol: measured ? events.reduce((acc, e) => acc + e.solAmount, 0n).toString() : null,
    unit: "SWAP_EVENTS",
  };
}

/** One price endpoint, with the reserve convention it rests on (§3.9.5). */
export interface CpmmPriceEndpoint {
  readonly basis: "EFFECTIVE" | "RAW_VAULT";
  readonly slot: number;
}

/**
 * §3.9.5: momentum and the one-hour change are not derived. Both stay `MISSING` (D4, D9) until both
 * endpoints can be verified on the same basis; a raw-vault ratio is not proposed (accrued fees move
 * the vaults without a trade), and no retrieval is budgeted for either input.
 */
export function cpmmPriceChangeMeasure(endpoints: {
  readonly atD: CpmmPriceEndpoint | null;
  readonly earlier: CpmmPriceEndpoint | null;
}): {
  readonly status: "MISSING";
  readonly reason:
    | "ENDPOINT_MISSING"
    | "BASIS_MISMATCH"
    | "RAW_VAULT_RATIO_NOT_PROPOSED"
    | "DECISION_OPEN";
} {
  const { atD, earlier } = endpoints;
  if (atD === null || earlier === null) return { status: "MISSING", reason: "ENDPOINT_MISSING" };
  if (atD.basis !== earlier.basis) return { status: "MISSING", reason: "BASIS_MISMATCH" };
  if (atD.basis === "RAW_VAULT")
    return { status: "MISSING", reason: "RAW_VAULT_RATIO_NOT_PROPOSED" };
  return { status: "MISSING", reason: "DECISION_OPEN" };
}
