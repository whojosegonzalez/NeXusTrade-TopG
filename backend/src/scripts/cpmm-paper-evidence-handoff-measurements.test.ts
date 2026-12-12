/**
 * Step 8 CPMM paper evidence handoff, slice G: the §3.9 measurements, synthetic only (HD2–HD7, HC4,
 * HC6, HC7). The eight rows that need sealed evidence at measurement level, or V5, stay explicit
 * `todo`s with their expected values, and so do the credentialed expectations.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCpmmPaperEvidenceHandoffReport } from "./cpmm-paper-evidence-handoff-core.js";
import {
  CPMM_MEASUREMENT_COUNTS_WINDOW_MS,
  CPMM_MEASUREMENT_DISPOSAL_WINDOW_MS,
  cpmmCountsMeasure,
  cpmmDisposalMeasure,
  cpmmPriceChangeMeasure,
  type CpmmMeasurementInput,
  type CpmmMeasurementRetrieval,
  type CpmmMeasurementTradeEvent,
} from "./cpmm-paper-evidence-handoff-measurements.js";
import { asInput, sq } from "./cpmm-paper-evidence-handoff.test-support.js";

const DESIGN = readFileSync(
  fileURLToPath(
    new URL(
      "../../../docs/research-planning/cpmm-step8-evidence-handoff-design.md",
      import.meta.url,
    ),
  ),
  "utf8",
);
const SOURCE = readFileSync(
  fileURLToPath(new URL("./cpmm-paper-evidence-handoff-measurements.ts", import.meta.url)),
  "utf8",
);
const CORE_SOURCE = readFileSync(
  fileURLToPath(new URL("./cpmm-paper-evidence-handoff-core.ts", import.meta.url)),
  "utf8",
);

const P = "PoolP11111111111111111111111111111111111111";
const OTHER_POOL = "PoolQ11111111111111111111111111111111111111";
const M = "MintM11111111111111111111111111111111111111";
const CUT_SEC = 1_796_546_132;
const CUT = CUT_SEC * 1000;
const GAP = 10_667;
const D = CUT + GAP;
const DEPTH = 431_031_922_548n;

type Draft = Omit<CpmmMeasurementInput, "listing" | "retrievals"> & {
  listing: {
    records: CpmmMeasurementInput["listing"]["records"][number][];
    oldestListedBlockTimeMs: number;
    endOfHistory: boolean;
  };
  retrievals: CpmmMeasurementRetrieval[];
};

/** A listed, complete window with nothing in it: the counts window's start is listed. */
function base(): Draft {
  return {
    pool: P,
    mint: M,
    cutoffBlockTimeMs: CUT,
    decisionTimeMs: D,
    onChainCutoffAgeMs: GAP,
    listing: { records: [], oldestListedBlockTimeMs: CUT - 400_000, endOfHistory: false },
    historyReserved: 8,
    retrievals: [],
    effectiveDepthLamports: DEPTH,
  };
}
const sell = (lamports: bigint, poolId = P): CpmmMeasurementTradeEvent => ({
  poolId,
  tokenMint: M,
  side: "SELL",
  solAmount: lamports,
});
const buy = (lamports: bigint, poolId = P): CpmmMeasurementTradeEvent => ({
  poolId,
  tokenMint: M,
  side: "BUY",
  solAmount: lamports,
});

interface TxOptions {
  readonly pre?: boolean;
  readonly err?: unknown;
  readonly listed?: boolean;
  readonly retrieved?: boolean;
  readonly completedAtMs?: number;
  readonly decode?: CpmmMeasurementRetrieval["decode"];
  readonly owners?: readonly string[];
}
/** A transaction `offsetSec` from the cutoff: listed and retrieved by default, complete by `D`. */
function tx(
  d: Draft,
  signature: string,
  offsetSec: number,
  events: readonly CpmmMeasurementTradeEvent[],
  o: TxOptions = {},
): Draft {
  const blockTimeSec = CUT_SEC + offsetSec;
  if (o.listed !== false) {
    d.listing.records.push({
      signature,
      blockTimeSec,
      err: o.err ?? null,
      preSubscription: o.pre ?? false,
    });
  }
  if (o.retrieved !== false) {
    d.retrievals.push({
      signature,
      blockTimeSec,
      completedAtMs: o.completedAtMs ?? D - 1_000,
      decode: o.decode ?? { status: "DECODED", events, owners: o.owners ?? [] },
    });
  }
  return d;
}

describe("Step 8 handoff, slice G: the disposal measure (§3.9.3)", () => {
  it("windows are §3.9's: [cutoff − 180 s, cutoff) and [cutoff − 300 s, cutoff), half-open", () => {
    expect(CPMM_MEASUREMENT_DISPOSAL_WINDOW_MS).toBe(180_000);
    expect(CPMM_MEASUREMENT_COUNTS_WINDOW_MS).toBe(300_000);
    expect(cpmmDisposalMeasure(base()).window).toEqual({ startMs: CUT - 180_000, endMs: CUT });
    expect(cpmmCountsMeasure(base()).window).toEqual({ startMs: CUT - 300_000, endMs: CUT });
  });

  it("HD2: sells at cutoff − 180 s and − 1 s count; − 181 s and the cutoff itself do not", () => {
    const d = base();
    tx(d, "at-180", -180, [sell(400n)]);
    tx(d, "at-181", -181, [sell(900n)]);
    tx(d, "at-1", -1, [sell(300n)]);
    tx(d, "at-cutoff", 0, [sell(1_000n)]); // listed and retrieved: still outside [start, cutoff)
    const m = cpmmDisposalMeasure(d);
    expect(m.coverage).toEqual({ status: "MEASURED", reason: null, reasons: [] });
    expect(m.counted.map((c) => c.signature)).toEqual(["at-180", "at-1"]);
    expect(m.maxSingleTransactionSellLamports).toBe("400");
    expect(m.maxSingleTransactionSignature).toBe("at-180");
    expect(m.gapSignatures).toEqual(["at-cutoff"]);
    // The counts window holds − 181 s too; the cutoff never.
    expect(cpmmCountsMeasure(d)).toMatchObject({ sells5mOnChain: 3, volume5mSol: "1600" });
  });

  it("HD3: two sells at P in one transaction are summed; a buy is not netted; another pool is ignored", () => {
    const d = tx(base(), "mixed", -30, [
      sell(200n),
      sell(300n),
      buy(10_000n),
      sell(5_000n, OTHER_POOL),
    ]);
    tx(d, "small", -20, [sell(450n)]);
    const m = cpmmDisposalMeasure(d);
    expect(m.maxSingleTransactionSellLamports).toBe("500");
    expect(m.maxSingleTransactionSignature).toBe("mixed");
    expect(m.counted).toEqual([
      { signature: "mixed", sellLamports: "500", owners: [], roles: [] },
      { signature: "small", sellLamports: "450", owners: [], roles: [] },
    ]);
    expect(cpmmCountsMeasure(d)).toEqual({
      window: { startMs: CUT - 300_000, endMs: CUT },
      coverage: { status: "MEASURED", reason: null, reasons: [] },
      buys5mOnChain: 1,
      sells5mOnChain: 3,
      volume5mSol: "10950",
      unit: "SWAP_EVENTS",
    });
  });

  it("share of depth: an exact ratio to effectiveDepthSol and its floor in basis points; none without depth", () => {
    const d = tx(base(), "s", -3, [sell(563_119_545n)]);
    expect(cpmmDisposalMeasure(d).maxSingleTransactionSellShareOfDepth).toEqual({
      numeratorLamports: "563119545",
      denominatorLamports: "431031922548",
      bps: 13,
    });
    expect(
      cpmmDisposalMeasure({
        ...tx(base(), "b", -3, [sell(9_999n)]),
        effectiveDepthLamports: 100_000_000n,
      }).maxSingleTransactionSellShareOfDepth!.bps,
    ).toBe(0);
    expect(
      cpmmDisposalMeasure({ ...tx(base(), "b", -3, [sell(1n)]), effectiveDepthLamports: 10_000n })
        .maxSingleTransactionSellShareOfDepth!.bps,
    ).toBe(1);
    expect(cpmmDisposalMeasure({ ...d, effectiveDepthLamports: null })).toMatchObject({
      maxSingleTransactionSellLamports: "563119545",
      maxSingleTransactionSellShareOfDepth: null,
    });
  });

  it("an exact amount above 2^53 stays exact (bigint lamports)", () => {
    const big = 2n ** 60n + 1n;
    const m = cpmmDisposalMeasure(tx(base(), "big", -5, [sell(big), sell(1n)]));
    expect(m.maxSingleTransactionSellLamports).toBe((big + 1n).toString());
  });

  it("HD4: a complete window with no sells at P is MEASURED_ZERO, and the handoff still refuses (D10)", () => {
    const d = tx(base(), "buy-only", -10, [buy(7_000n), sell(9_000n, OTHER_POOL)]);
    const m = cpmmDisposalMeasure(d);
    expect(m.coverage).toEqual({ status: "MEASURED_ZERO", reason: null, reasons: [] });
    expect(m.maxSingleTransactionSellLamports).toBe("0");
    expect(m.maxSingleTransactionSignature).toBeNull();
    expect(m.gateInput).toBe("MISSING_MAX_SINGLE_DISPOSAL");
    // The measure is never handed over: the core does not import it, and SQ without the USD
    // disposal still refuses with gate 10 NOT_EVALUABLE.
    expect(CORE_SOURCE).not.toMatch(/handoff-measurements/);
    const draft = sq();
    delete draft.market!.values.maxSingleDisposalUsd;
    const r = buildCpmmPaperEvidenceHandoffReport(asInput(draft));
    expect(r.outcome.handoff).toBe("REFUSED");
    expect(r.outcome.refusal!.all).toContain("MISSING_MAX_SINGLE_DISPOSAL");
    expect(r.diagnostics.gates.find((g) => g.gate === "DEV_DISPOSAL_GATE")).toEqual({
      gate: "DEV_DISPOSAL_GATE",
      status: "NOT_EVALUABLE",
      reason: "INPUT_MISSING:maxSingleDisposalUsd",
    });
  });

  it("HD5: labels (pool creator, provider creator, insider, bundler) never change the measure", () => {
    const window = () => {
      const d = tx(base(), "big-seller", -40, [sell(2_000n)], { owners: ["W1", "W2"] });
      return tx(d, "small-seller", -20, [sell(100n)], { owners: ["W3"] });
    };
    const plain = cpmmDisposalMeasure(window());
    const labelled = cpmmDisposalMeasure({
      ...window(),
      labels: {
        poolCreator: "W1",
        providerCreator: "W2",
        providerInsiders: ["W2"],
        providerBundlers: ["W3"],
      },
    });
    expect(labelled.counted.map((c) => c.roles)).toEqual([
      ["POOL_CREATOR", "PROVIDER_CREATOR", "PROVIDER_INSIDER"],
      ["PROVIDER_BUNDLER"],
    ]);
    const strip = (m: typeof plain) => ({
      ...m,
      counted: m.counted.map((c) => ({
        signature: c.signature,
        sellLamports: c.sellLamports,
        owners: c.owners,
      })),
    });
    expect(strip(labelled)).toEqual(strip(plain));
    expect(plain.counted.every((c) => c.roles.length === 0)).toBe(true);
  });

  describe("HD6: coverage failures, singly and together", () => {
    const SINGLE: Array<[string, (d: Draft) => Draft, string]> = [
      [
        "a listed failed transaction",
        (d) =>
          tx(d, "failed", -50, [], { err: { InstructionError: [0, "Custom"] }, retrieved: false }),
        "POLICY_PENDING_FAILED_TRANSACTION",
      ],
      [
        "9 in-window history signatures (H = 8)",
        (d) => {
          for (let k = 1; k <= 9; k += 1) tx(d, `hist-${k}`, -100 - k, [buy(1n)], { pre: true });
          return d;
        },
        "DISPOSAL_RETRIEVAL_CAP",
      ],
      [
        "an unretrieved listed signature",
        (d) => tx(d, "unretrieved", -60, [], { retrieved: false }),
        "DISPOSAL_RETRIEVAL_INCOMPLETE",
      ],
      [
        "a completion at D + 1",
        (d) => tx(d, "late", -70, [sell(50n)], { completedAtMs: D + 1 }),
        "DISPOSAL_RETRIEVAL_AFTER_D",
      ],
      [
        "an unresolved decode",
        (d) => tx(d, "unresolved", -80, [], { decode: { status: "UNRESOLVED" } }),
        "DISPOSAL_DECODE_UNRESOLVED",
      ],
      [
        "NO_MATCHING_SWAPS",
        (d) => tx(d, "no-target", -90, [], { decode: { status: "NO_MATCHING_SWAPS" } }),
        "POLICY_PENDING_NO_TARGET",
      ],
    ];

    it("each alone gives its own reason, never a measure and never MEASURED_ZERO", () => {
      for (const [label, add, reason] of SINGLE) {
        for (const withSell of [false, true]) {
          const d = add(base());
          if (withSell) tx(d, "counted-sell", -5, [sell(777n)]);
          const m = cpmmDisposalMeasure(d);
          expect(m.coverage, `${label} ${withSell}`).toEqual({
            status: "UNAVAILABLE",
            reason,
            reasons: [reason],
          });
          expect(m.maxSingleTransactionSellLamports, label).toBeNull();
          expect(m.maxSingleTransactionSignature, label).toBeNull();
          expect(m.maxSingleTransactionSellShareOfDepth, label).toBeNull();
          expect(m.counted, label).toEqual([]);
        }
      }
    });

    it("together, the first in the fixed order is the reason, and all are listed in order", () => {
      const d = base();
      for (const [, add] of [...SINGLE].reverse()) add(d);
      const m = cpmmDisposalMeasure(d);
      expect(m.coverage).toEqual({
        status: "UNAVAILABLE",
        reason: "POLICY_PENDING_FAILED_TRANSACTION",
        reasons: SINGLE.map(([, , reason]) => reason),
      });
    });

    it("scope and listing precede them: DISPOSAL_SCOPE_UNDECIDED, then DISPOSAL_WINDOW_NOT_LISTED", () => {
      const d = base();
      for (const [, add] of SINGLE) add(d);
      d.listing.oldestListedBlockTimeMs = CUT - 180_000; // not older than the window start
      expect(cpmmDisposalMeasure(d).coverage.reasons).toEqual([
        "DISPOSAL_WINDOW_NOT_LISTED",
        ...SINGLE.map(([, , reason]) => reason),
      ]);
      expect(cpmmDisposalMeasure({ ...d, scopeAccepted: false }).coverage.reason).toBe(
        "DISPOSAL_SCOPE_UNDECIDED",
      );
      // A short bootstrap page (the end of history) lists the window whatever its oldest record.
      const listed = tx(base(), "s", -5, [sell(5n)]);
      listed.listing.oldestListedBlockTimeMs = CUT - 10_000;
      expect(cpmmDisposalMeasure(listed).coverage.reason).toBe("DISPOSAL_WINDOW_NOT_LISTED");
      listed.listing.endOfHistory = true;
      expect(cpmmDisposalMeasure(listed).coverage.status).toBe("MEASURED");
      listed.listing.endOfHistory = false;
      listed.listing.oldestListedBlockTimeMs = CUT - 180_001;
      expect(cpmmDisposalMeasure(listed).coverage.status).toBe("MEASURED");
    });

    it("H is capped at 8 and a failed or out-of-window record takes no history slot", () => {
      const d = base();
      for (let k = 1; k <= 8; k += 1) tx(d, `hist-${k}`, -100 - k, [buy(1n)], { pre: true });
      tx(d, "failed-pre", -50, [], { pre: true, err: { x: 1 }, retrieved: false });
      tx(d, "older", -400, [buy(1n)], { pre: true });
      // The failed record is POLICY_PENDING only; no cap among the eight.
      expect(cpmmDisposalMeasure(d).coverage.reasons).toEqual([
        "POLICY_PENDING_FAILED_TRANSACTION",
      ]);
      const nine = base();
      for (let k = 1; k <= 9; k += 1) tx(nine, `h${k}`, -100 - k, [buy(1n)], { pre: true });
      expect(cpmmDisposalMeasure({ ...nine, historyReserved: 20 }).coverage.reason).toBe(
        "DISPOSAL_RETRIEVAL_CAP",
      );
      expect(cpmmDisposalMeasure({ ...nine, historyReserved: 9 }).coverage.reason).toBe(
        "DISPOSAL_RETRIEVAL_CAP",
      );
    });
  });

  it("HD7: a tracker sell after the cutoff, complete by D, is listed in the gap and never counted", () => {
    const d = tx(base(), "in-window", -10, [sell(100n)]);
    tx(d, "gap-sell", 2, [sell(1_000_000n)], { listed: false, completedAtMs: D - 500 });
    tx(d, "known-after-D", 3, [sell(2_000_000n)], { listed: false, completedAtMs: D + 1 });
    const m = cpmmDisposalMeasure(d);
    expect(m.maxSingleTransactionSellLamports).toBe("100");
    expect(m.maxSingleTransactionSignature).toBe("in-window");
    expect(m.gapSignatures).toEqual(["gap-sell"]);
    expect(m.cutoffToDecisionGapMs).toEqual({ ms: GAP, label: "NOT_COVERED", basis: "MIXED" });
    expect(cpmmCountsMeasure(d)).toMatchObject({ sells5mOnChain: 1, volume5mSol: "100" });
  });

  it("ties: the lexicographically first signature names an equal maximum", () => {
    const d = tx(base(), "zz", -10, [sell(50n)]);
    tx(d, "aa", -20, [sell(50n)]);
    expect(cpmmDisposalMeasure(d).maxSingleTransactionSignature).toBe("aa");
  });
});

describe("Step 8 handoff, slice G: the five-minute counts (§3.9.4)", () => {
  it("statuses use the COUNTS_ prefix in the same order; the policy reasons keep their names", () => {
    const d = base();
    tx(d, "failed", -250, [], { err: { e: 1 }, retrieved: false });
    for (let k = 1; k <= 9; k += 1) tx(d, `hist-${k}`, -200 - k, [buy(1n)], { pre: true });
    tx(d, "unretrieved", -260, [], { retrieved: false });
    tx(d, "late", -270, [sell(1n)], { completedAtMs: D + 1 });
    tx(d, "unresolved", -280, [], { decode: { status: "UNRESOLVED" } });
    tx(d, "no-target", -290, [], { decode: { status: "NO_MATCHING_SWAPS" } });
    d.listing.oldestListedBlockTimeMs = CUT - 300_000;
    expect(cpmmCountsMeasure({ ...d, scopeAccepted: false }).coverage.reasons).toEqual([
      "COUNTS_SCOPE_UNDECIDED",
      "COUNTS_WINDOW_NOT_LISTED",
      "POLICY_PENDING_FAILED_TRANSACTION",
      "COUNTS_RETRIEVAL_CAP",
      "COUNTS_RETRIEVAL_INCOMPLETE",
      "COUNTS_RETRIEVAL_AFTER_D",
      "COUNTS_DECODE_UNRESOLVED",
      "POLICY_PENDING_NO_TARGET",
    ]);
    // All of these sit outside the disposal window: it is measured on its own.
    expect(cpmmDisposalMeasure(d).coverage.status).toBe("MEASURED_ZERO");
  });

  it("HC4: 9 pre-subscription signatures, the oldest outside the disposal window: counts capped, disposal measured", () => {
    const d = base();
    for (let k = 1; k <= 8; k += 1) tx(d, `hist-${k}`, -100 - k, [sell(BigInt(k))], { pre: true });
    tx(d, "hist-oldest", -250, [sell(9n)], { pre: true, retrieved: false });
    const counts = cpmmCountsMeasure(d);
    expect(counts.coverage).toEqual({
      status: "UNAVAILABLE",
      reason: "COUNTS_RETRIEVAL_CAP",
      reasons: ["COUNTS_RETRIEVAL_CAP"],
    });
    expect(counts).toMatchObject({ buys5mOnChain: null, sells5mOnChain: null, volume5mSol: null });
    const disposal = cpmmDisposalMeasure(d);
    expect(disposal.coverage.status).toBe("MEASURED");
    expect(disposal.maxSingleTransactionSellLamports).toBe("8");
  });

  it("HC6: unavailable counts stay null whatever a provider body says (MB1, H4): no fallback, no zero", () => {
    const d = tx(base(), "unretrieved", -60, [], { retrieved: false });
    const withProvider = {
      ...d,
      providerBody: { txns: { m5: { buys: 30, sells: 15 } }, volume: { m5: 5_000 } },
    } as CpmmMeasurementInput;
    for (const input of [d, withProvider]) {
      expect(cpmmCountsMeasure(input)).toMatchObject({
        coverage: { status: "UNAVAILABLE", reason: "COUNTS_RETRIEVAL_INCOMPLETE" },
        buys5mOnChain: null,
        sells5mOnChain: null,
        volume5mSol: null,
      });
    }
    // The module reads no provider counts at all.
    const code = SOURCE.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).not.toMatch(/txns|providerBody|dexscreener|\.m5\b/i);
  });

  it("an empty listed window is MEASURED with zero counts (the counts have no MEASURED_ZERO)", () => {
    expect(cpmmCountsMeasure(base())).toMatchObject({
      coverage: { status: "MEASURED" },
      buys5mOnChain: 0,
      sells5mOnChain: 0,
      volume5mSol: "0",
    });
  });
});

describe("Step 8 handoff, G–H fix-up: the joined listing counts each signature once", () => {
  const listed = (d: Draft, signature: string) =>
    d.listing.records.find((r) => r.signature === signature)!;

  it("an identical duplicate at the page join is counted once: no extra history slot, no double count", () => {
    // The anchor is the bootstrap page's newest record and the enumeration's oldest (§3.9.4).
    const d = base();
    tx(d, "anchor", -180, [sell(700n)], { pre: true });
    for (let k = 1; k <= 7; k += 1) tx(d, `hist-${k}`, -180 - k, [buy(1n)], { pre: true });
    tx(d, "notified", -30, [sell(50n)]);
    d.listing.records.push({ ...listed(d, "anchor") }, { ...listed(d, "notified") });
    const counts = cpmmCountsMeasure(d);
    expect(counts).toMatchObject({
      coverage: { status: "MEASURED", reason: null, reasons: [] },
      buys5mOnChain: 7,
      sells5mOnChain: 2,
      volume5mSol: "757",
    });
    const disposal = cpmmDisposalMeasure(d);
    expect(disposal.coverage.status).toBe("MEASURED");
    expect(disposal.counted.map((c) => c.signature)).toEqual(["anchor", "notified"]);
    expect(disposal.maxSingleTransactionSellLamports).toBe("700");
  });

  it("conflicting records for one signature refuse both windows with LISTING_CONFLICT", () => {
    const variants: Array<[string, Record<string, unknown>]> = [
      ["block time", { blockTimeSec: CUT_SEC - 31 }],
      ["error", { err: { InstructionError: [0, "Custom"] } }],
      ["subscription side", { preSubscription: true }],
    ];
    for (const [label, change] of variants) {
      const d = tx(base(), "s", -30, [sell(50n)]);
      tx(d, "other", -20, [sell(10n)]);
      d.listing.records.push({ ...listed(d, "s"), ...change });
      expect(cpmmDisposalMeasure(d), label).toMatchObject({
        coverage: {
          status: "UNAVAILABLE",
          reason: "DISPOSAL_LISTING_CONFLICT",
          reasons: ["DISPOSAL_LISTING_CONFLICT"],
        },
        maxSingleTransactionSellLamports: null,
        counted: [],
      });
      expect(cpmmCountsMeasure(d), label).toMatchObject({
        coverage: {
          status: "UNAVAILABLE",
          reason: "COUNTS_LISTING_CONFLICT",
          reasons: ["COUNTS_LISTING_CONFLICT"],
        },
        buys5mOnChain: null,
        sells5mOnChain: null,
        volume5mSol: null,
      });
    }
    // A conflict anywhere in the listing refuses: the listing itself is inconsistent.
    const far = tx(base(), "old", -400, [buy(1n)], { pre: true });
    far.listing.records.push({ ...listed(far, "old"), blockTimeSec: CUT_SEC - 401 });
    expect(cpmmCountsMeasure(far).coverage.reason).toBe("COUNTS_LISTING_CONFLICT");
    // Its place in the fixed order: after the scope, before the listing's reach.
    far.listing.oldestListedBlockTimeMs = CUT - 300_000;
    expect(cpmmCountsMeasure({ ...far, scopeAccepted: false }).coverage.reasons).toEqual([
      "COUNTS_SCOPE_UNDECIDED",
      "COUNTS_LISTING_CONFLICT",
      "COUNTS_WINDOW_NOT_LISTED",
    ]);
  });

  it("a decoded transaction with no swap at the target pool and mint is POLICY_PENDING_NO_TARGET", () => {
    const offTarget: Array<[string, CpmmMeasurementTradeEvent[]]> = [
      ["no events", []],
      ["another pool", [sell(900n, OTHER_POOL)]],
      [
        "another mint",
        [{ ...sell(900n), tokenMint: "MintN11111111111111111111111111111111111111" }],
      ],
      ["both sides elsewhere", [buy(5n, OTHER_POOL), sell(6n, OTHER_POOL)]],
    ];
    for (const [label, events] of offTarget) {
      const d = tx(base(), "off-target", -20, events);
      tx(d, "on-target", -10, [sell(100n)]);
      expect(cpmmDisposalMeasure(d), label).toMatchObject({
        coverage: {
          status: "UNAVAILABLE",
          reason: "POLICY_PENDING_NO_TARGET",
          reasons: ["POLICY_PENDING_NO_TARGET"],
        },
        maxSingleTransactionSellLamports: null,
      });
      expect(cpmmCountsMeasure(d), label).toMatchObject({
        coverage: { status: "UNAVAILABLE", reason: "POLICY_PENDING_NO_TARGET" },
        sells5mOnChain: null,
      });
    }
  });

  it("a mixed transaction stays measurable, using only its target swaps", () => {
    const d = tx(base(), "mixed", -20, [
      sell(300n),
      sell(5_000n, OTHER_POOL),
      buy(40n),
      buy(9_000n, OTHER_POOL),
    ]);
    expect(cpmmDisposalMeasure(d)).toMatchObject({
      coverage: { status: "MEASURED" },
      maxSingleTransactionSellLamports: "300",
      maxSingleTransactionSignature: "mixed",
    });
    expect(cpmmCountsMeasure(d)).toMatchObject({
      coverage: { status: "MEASURED" },
      buys5mOnChain: 1,
      sells5mOnChain: 1,
      volume5mSol: "340",
    });
  });
});

describe("Step 8 handoff, duplicate-retrieval fix-up: retrieval copies never depend on input order", () => {
  /** Another retrieval of `signature`, with `change` applied. */
  const copyOf = (
    d: Draft,
    signature: string,
    change: Partial<CpmmMeasurementRetrieval>,
  ): CpmmMeasurementRetrieval => ({
    ...d.retrievals.find((r) => r.signature === signature)!,
    ...change,
  });
  const reversed = (d: Draft): Draft => ({ ...d, retrievals: [...d.retrievals].reverse() });
  const both = (d: Draft) => ({ disposal: cpmmDisposalMeasure(d), counts: cpmmCountsMeasure(d) });
  const REFUSED = {
    disposal: {
      coverage: {
        status: "UNAVAILABLE",
        reason: "DISPOSAL_RETRIEVAL_CONFLICT",
        reasons: ["DISPOSAL_RETRIEVAL_CONFLICT"],
      },
      maxSingleTransactionSellLamports: null,
      maxSingleTransactionSignature: null,
      maxSingleTransactionSellShareOfDepth: null,
      counted: [],
    },
    counts: {
      coverage: {
        status: "UNAVAILABLE",
        reason: "COUNTS_RETRIEVAL_CONFLICT",
        reasons: ["COUNTS_RETRIEVAL_CONFLICT"],
      },
      buys5mOnChain: null,
      sells5mOnChain: null,
      volume5mSol: null,
    },
  };

  it("conflicting copies of an in-window signature give the same refusal in either order", () => {
    // Before the fix the last copy in input order decided: 300 one way, 700 the other.
    const d = tx(base(), "other", -60, [sell(100n)]);
    tx(d, "doubled", -20, [sell(700n)]);
    d.retrievals.push(
      copyOf(d, "doubled", { decode: { status: "DECODED", events: [sell(300n)], owners: [] } }),
    );
    const forward = both(d);
    expect(both(reversed(d))).toEqual(forward);
    expect(forward).toMatchObject(REFUSED);
    expect(forward.disposal.retrievalConflictSignatures).toEqual(["doubled"]);
    expect(forward.disposal.gapSignatures).toEqual([]);
  });

  it.each<[string, Partial<CpmmMeasurementRetrieval>]>([
    ["decode status", { decode: { status: "UNRESOLVED" } }],
    ["no matching swaps", { decode: { status: "NO_MATCHING_SWAPS" } }],
    ["completion after D", { completedAtMs: D + 1 }],
    // History first, the tracker later: choosing between them is V5's (HC5), so it refuses here.
    ["completion time only, both by D", { completedAtMs: D - 2_000 }],
    ["block time", { blockTimeSec: CUT_SEC - 21 }],
    [
      "owners (labels shown in counted)",
      { decode: { status: "DECODED", events: [sell(700n), buy(5n)], owners: ["W"] } },
    ],
    ["event order", { decode: { status: "DECODED", events: [buy(5n), sell(700n)], owners: [] } }],
  ])("copies that differ in %s refuse both windows, in either order", (_label, change) => {
    const d = tx(base(), "other", -60, [sell(100n)]);
    tx(d, "doubled", -20, [sell(700n), buy(5n)]);
    d.retrievals.push(copyOf(d, "doubled", change));
    const forward = both(d);
    expect(both(reversed(d))).toEqual(forward);
    expect(forward).toMatchObject(REFUSED);
    expect(forward.disposal.retrievalConflictSignatures).toEqual(["doubled"]);
  });

  it("a conflict refuses only the windows it falls in; a gap conflict refuses neither", () => {
    // Listed at cutoff − 240 s: in the counts window, outside the disposal window.
    const d = tx(base(), "other", -60, [sell(100n)]);
    tx(d, "counts-only", -240, [buy(9n)]);
    d.retrievals.push(copyOf(d, "counts-only", { decode: { status: "UNRESOLVED" } }));
    // Retrieved after the cutoff, complete by D, its copies disagreeing: not an unambiguous gap entry.
    tx(d, "gap-conflict", 2, [sell(1_000n)], { listed: false, completedAtMs: D - 500 });
    d.retrievals.push(copyOf(d, "gap-conflict", { completedAtMs: D - 400 }));
    tx(d, "gap-plain", 3, [sell(2_000n)], { listed: false, completedAtMs: D - 300 });
    const forward = both(d);
    expect(both(reversed(d))).toEqual(forward);
    expect(forward.disposal).toMatchObject({
      coverage: { status: "MEASURED", reason: null, reasons: [] },
      maxSingleTransactionSellLamports: "100",
      gapSignatures: ["gap-plain"],
      retrievalConflictSignatures: ["counts-only", "gap-conflict"],
    });
    expect(forward.counts).toMatchObject(REFUSED.counts);
    // Unlisted copies that disagree and fall in a window refuse it too.
    const unlisted = tx(base(), "other", -60, [sell(100n)]);
    tx(unlisted, "unlisted", -100, [sell(5n)], { listed: false });
    unlisted.retrievals.push(copyOf(unlisted, "unlisted", { completedAtMs: D + 1 }));
    expect(both(unlisted)).toMatchObject(REFUSED);
  });

  it("identical copies count once: no double count, no extra history slot", () => {
    const d = base();
    tx(d, "hist", -100, [sell(700n), buy(3n)], { pre: true });
    tx(d, "notified", -30, [sell(50n)]);
    for (const r of [...d.retrievals]) {
      d.retrievals.push(
        r.decode.status === "DECODED"
          ? { ...r, decode: { ...r.decode, events: r.decode.events.map((e) => ({ ...e })) } }
          : { ...r },
      );
    }
    const forward = both(d);
    expect(both(reversed(d))).toEqual(forward);
    expect(forward.counts).toMatchObject({
      coverage: { status: "MEASURED", reason: null, reasons: [] },
      buys5mOnChain: 1,
      sells5mOnChain: 2,
      volume5mSol: "753",
    });
    expect(forward.disposal).toMatchObject({
      coverage: { status: "MEASURED" },
      maxSingleTransactionSellLamports: "700",
      maxSingleTransactionSignature: "hist",
    });
    expect(forward.disposal.counted.map((c) => c.signature)).toEqual(["hist", "notified"]);
  });

  it("an unambiguous gap signature complete by D appears once", () => {
    const d = tx(base(), "in-window", -10, [sell(100n)]);
    tx(d, "gap-sell", 2, [sell(1_000_000n)], { listed: false, completedAtMs: D - 500 });
    tx(d, "gap-late", 3, [sell(1n)], { listed: false, completedAtMs: D + 1 });
    d.retrievals.push(...d.retrievals.map((r) => ({ ...r })));
    const forward = cpmmDisposalMeasure(d);
    expect(cpmmDisposalMeasure(reversed(d))).toEqual(forward);
    expect(forward.gapSignatures).toEqual(["gap-sell"]);
    expect(forward.retrievalConflictSignatures).toEqual([]);
    expect(forward.maxSingleTransactionSellLamports).toBe("100");
  });

  it("RETRIEVAL_CONFLICT sits after LISTING_CONFLICT and before the listing's reach", () => {
    const d = tx(base(), "old", -250, [buy(1n)]);
    d.listing.records.push({ ...d.listing.records[0]!, blockTimeSec: CUT_SEC - 251 });
    tx(d, "doubled", -20, [sell(7n)]);
    d.retrievals.push(copyOf(d, "doubled", { completedAtMs: D + 1 }));
    d.listing.oldestListedBlockTimeMs = CUT - 100_000;
    expect(cpmmCountsMeasure({ ...d, scopeAccepted: false }).coverage.reasons).toEqual([
      "COUNTS_SCOPE_UNDECIDED",
      "COUNTS_LISTING_CONFLICT",
      "COUNTS_RETRIEVAL_CONFLICT",
      "COUNTS_WINDOW_NOT_LISTED",
    ]);
    expect(cpmmDisposalMeasure({ ...d, scopeAccepted: false }).coverage.reasons).toEqual([
      "DISPOSAL_SCOPE_UNDECIDED",
      "DISPOSAL_LISTING_CONFLICT",
      "DISPOSAL_RETRIEVAL_CONFLICT",
      "DISPOSAL_WINDOW_NOT_LISTED",
    ]);
  });
});

describe("Step 8 handoff, slice G: momentum and the one-hour change are not derived (§3.9.5)", () => {
  it("HC7: a basis mismatch or one endpoint leaves both MISSING; no basis derives them in the first pass", () => {
    const effective = { basis: "EFFECTIVE", slot: 100 } as const;
    const raw = { basis: "RAW_VAULT", slot: 90 } as const;
    expect(cpmmPriceChangeMeasure({ atD: effective, earlier: raw })).toEqual({
      status: "MISSING",
      reason: "BASIS_MISMATCH",
    });
    expect(cpmmPriceChangeMeasure({ atD: effective, earlier: null })).toEqual({
      status: "MISSING",
      reason: "ENDPOINT_MISSING",
    });
    expect(cpmmPriceChangeMeasure({ atD: null, earlier: effective }).status).toBe("MISSING");
    expect(cpmmPriceChangeMeasure({ atD: raw, earlier: raw })).toEqual({
      status: "MISSING",
      reason: "RAW_VAULT_RATIO_NOT_PROPOSED",
    });
    expect(cpmmPriceChangeMeasure({ atD: effective, earlier: effective })).toEqual({
      status: "MISSING",
      reason: "DECISION_OPEN",
    });
  });
});

/** The eight matrix rows that need sealed bytes at measurement level, the listing path, or V5. */
const DEFERRED = {
  HS1: "AW05 security bundle: approxSpotPriceSol 6.455948020474638e-7, effectiveDepthSol 431,031,922,548, fdvSol 594,438,720,399 lamports (F5: account values are not recomputed in the first pass)",
  HS2: "AW05 RugCheck report: symbol STEADY, indicativeSolUsd 59.18108866041338 (no report is loaded credential-free)",
  HD1: "AW05 kept refusal: DISPOSAL_RETRIEVAL_INCOMPLETE, 3ykVANkp… at exactly cutoff − 180 s never retrieved (listing path)",
  HD8: "AW04: MEASURED 563,119,545 lamports from dd8q56pX… (a Jupiter route), no share of depth (listing path)",
  HC1: "AW05: COUNTS_RETRIEVAL_INCOMPLETE, 3 listed pre-subscription signatures, none retrieved under V4 (listing path)",
  HC2: "AW04: MEASURED, 0 buys, 1 sell, volume5mSol 563,119,545 lamports (listing path)",
  HC3: "AW03: COUNTS_WINDOW_NOT_LISTED, the joined listing reaches only cutoff − 275.6 s (listing path)",
  HC5: "V5 accounting: H 8, the 15th notification refused with TRACKING_CAPACITY_REACHED, 22 retrievals or fewer (V5 contract V5-T11, V5-T14)",
} as const;
/** Documented expectations that need a credential load, never loaded here. */
const CREDENTIALED = {
  HR5: "AW05 with analysis credentials: NOT_QUALIFIED for both reasons",
} as const;

describe("Step 8 handoff, slice G: deferred rows and credentialed expectations stay explicit", () => {
  for (const [id, expectation] of Object.entries(DEFERRED))
    it.todo(`${id} (deferred): ${expectation}`);
  for (const [id, expectation] of Object.entries(CREDENTIALED)) {
    it.todo(`${id} (credentialed, not loaded): ${expectation}`);
  }

  it("the deferred list is exactly eight rows, and the design still states each expected value", () => {
    expect(Object.keys(DEFERRED)).toEqual(["HS1", "HS2", "HD1", "HD8", "HC1", "HC2", "HC3", "HC5"]);
    const row = (id: string) => DESIGN.split("\n").find((l) => l.startsWith(`| **${id}** |`))!;
    expect(row("HS1")).toContain("`6.455948020474638e-7`");
    expect(row("HS1")).toContain("`431,031,922,548` lamports");
    expect(row("HS2")).toContain("`59.18108866041338`");
    expect(row("HD1")).toContain("`DISPOSAL_RETRIEVAL_INCOMPLETE`");
    expect(row("HD8")).toContain("`563,119,545` lamports from `dd8q56pX…`");
    expect(row("HC1")).toContain("`COUNTS_RETRIEVAL_INCOMPLETE`");
    expect(row("HC2")).toContain("`0` buys, `1` sell, `volume5mSol` `563,119,545` lamports");
    expect(row("HC3")).toContain("`cutoff − 275.6 s`");
    expect(row("HC5")).toContain("`TRACKING_CAPACITY_REACHED`");
    expect(row("HR5")).toContain("The credentialed result (`NOT_QUALIFIED` for both reasons)");
  });
});
