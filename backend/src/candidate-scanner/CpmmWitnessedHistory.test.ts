/**
 * CpmmWitnessedHistory (Step 7 slice 1): synthetic, portable tests. No network, environment file
 * or data/ input is required; the only historical capture use (C26) is an optional, read-only
 * local regression that is skipped when the sealed bundle is absent (always in CI).
 */
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CPMM_HISTORY_LIMITS,
  CPMM_HISTORY_NON_CERTIFICATIONS,
  CPMM_HISTORY_PROVIDER_ASSUMPTIONS,
  CPMM_HISTORY_PURPOSES,
  CpmmWitnessedHistoryCollector,
  analyzeCpmmBootstrap,
  analyzeCpmmEnumeration,
  cpmmAnchorFromLedgerRecord,
  cpmmBootstrapPageBody,
  cpmmCutoffBlockTimeBody,
  cpmmCutoffSlotBody,
  cpmmHistoryExchangeIntegrity,
  cpmmHistoryPageBody,
  cpmmHistoryResponseCap,
  evaluateCpmmHistoryWindow,
  toCpmmAccountingCutoff,
  toSourceCutoffEvidence,
  validateCpmmHistoryBinding,
  type CpmmAnchorClaim,
  type CpmmHistoryExchange,
  type CpmmHistoryOperationResult,
  type CpmmWitnessedHistoryEvidence,
} from "./CpmmWitnessedHistory.js";
import {
  DEFAULT_PROVIDER_INDEX_ASSUMPTIONS,
  DEFAULT_UNRESOLVED_UNCERTAINTIES,
} from "./ExactPoolWindowReconciliationEvaluator.js";
import {
  CpmmResolutionAccountingLedger,
  type CpmmSignatureAccountingRecord,
} from "./CpmmResolutionAccountingLedger.js";
import { RaydiumCpmmTransactionSourceAdapter } from "./RaydiumCpmmTransactionSourceAdapter.js";
import {
  PaperRequestSession,
  type PaperRequestDispatch,
  type PaperRequestExchangeEvidence,
  type PaperRequestLedgerEntry,
  type PaperRequestSessionTimers,
} from "./PaperRequestSession.js";
import { createExchangeObserverFanOut } from "./CpmmPoolObservationRecorder.js";
import {
  SYNTHETIC_BINDING,
  SYNTHETIC_MINT,
  SYNTHETIC_POOL,
  SYNTHETIC_RPC_URL,
  asNotRead,
  asOverflow,
  blockTimeExchange,
  bootstrapExchange,
  errorResponse,
  pageExchange,
  pageResponse,
  scalarResponse,
  slotExchange,
  strictHistoryResponder,
  syntheticExchange,
  syntheticPoolContext,
  syntheticSignature,
  type SyntheticHistoryRecord,
  type SyntheticHistoryScript,
} from "./fixtures/SyntheticCpmmHistoryFixture.js";

// Cutoff slot and time; the anchor 10 minutes before the cutoff.
const S_C = 1_000;
const T_C = 1_800_000_000;
const ANCHOR_SLOT = 900;
const ANCHOR_T = T_C - 600;
const ACQ_SLOT = 800;
const SIG = (n: number) => syntheticSignature(n);
const ANCHOR_SIG = SIG(900);
const ANCHOR: CpmmAnchorClaim = {
  source: "LEDGER_RECORD",
  signature: ANCHOR_SIG,
  slot: ANCHOR_SLOT,
  blockTimeSec: ANCHOR_T,
  ledgerSequence: 7,
};

const rec = (seed: number, slot: number, blockTime: number | null): SyntheticHistoryRecord => ({
  signature: SIG(seed),
  slot,
  blockTime,
});
const anchorRec = (): SyntheticHistoryRecord => ({
  signature: ANCHOR_SIG,
  slot: ANCHOR_SLOT,
  blockTime: ANCHOR_T,
});

/** One page covering every class, newest first, with the anchor inside its slot. */
const MIXED_PAGE: SyntheticHistoryRecord[] = [
  rec(1005, 1005, T_C + 5), // AFTER_CUTOFF
  rec(1000, 1000, T_C), // BETWEEN at the cutoff slot (t = T_c, outside every window)
  rec(950, 950, T_C - 200), // BETWEEN
  rec(920, 920, T_C - 400), // BETWEEN
  rec(9001, ANCHOR_SLOT, ANCHOR_T), // ANCHOR_SLOT, listed before the anchor
  anchorRec(),
  rec(9002, ANCHOR_SLOT, ANCHOR_T), // ANCHOR_SLOT, listed after the anchor
  rec(850, 850, T_C - 700), // OLDER_THAN_ANCHOR
];

const cutoffPair = (slot: unknown = S_C, time: unknown = T_C) => [
  slotExchange(10, 1, slot),
  blockTimeExchange(11, 2, typeof slot === "number" ? slot : S_C, time),
];
const enumerate = (
  exchanges: CpmmHistoryExchange[],
  anchor: CpmmAnchorClaim = ANCHOR,
  acquisitionContextSlot = ACQ_SLOT,
) =>
  analyzeCpmmEnumeration({ binding: SYNTHETIC_BINDING, anchor, acquisitionContextSlot, exchanges });
const finalOf = (exchanges: CpmmHistoryExchange[], anchor?: CpmmAnchorClaim) => {
  const step = enumerate(exchanges, anchor);
  if (step.status !== "FINAL")
    throw new Error(`expected FINAL, got NEXT ${JSON.stringify(step.next)}`);
  return step.evidence;
};
const happy = (page: SyntheticHistoryRecord[] = MIXED_PAGE) =>
  finalOf([...cutoffPair(), pageExchange(12, 3, S_C, page)]);
const fullPage = (fromSlot: number, seedBase: number): SyntheticHistoryRecord[] =>
  Array.from({ length: CPMM_HISTORY_LIMITS.pageLimit }, (_, i) =>
    rec(seedBase + i, fromSlot - i, T_C - 10 - (S_C - (fromSlot - i))),
  );
const withExchange = (
  x: CpmmHistoryExchange,
  over: Partial<CpmmHistoryExchange>,
): CpmmHistoryExchange => ({ ...x, ...over });

describe("CpmmWitnessedHistory analyzer (pure)", () => {
  it("C10/C11: the analyzer drives exact request bodies: cutoff first, minContextSlot, before cursors", () => {
    expect(enumerate([])).toEqual({ status: "NEXT", next: { kind: "CUTOFF_SLOT" } });
    expect(enumerate([slotExchange(10, 1, S_C)])).toEqual({
      status: "NEXT",
      next: { kind: "CUTOFF_BLOCK_TIME", slot: S_C },
    });
    expect(enumerate(cutoffPair())).toEqual({
      status: "NEXT",
      next: { kind: "PAGE", minContextSlot: S_C },
    });
    const page1 = fullPage(999, 100);
    expect(enumerate([...cutoffPair(), pageExchange(12, 3, S_C, page1)])).toEqual({
      status: "NEXT",
      next: { kind: "PAGE", minContextSlot: S_C, before: page1.at(-1)!.signature },
    });
    // The exact bodies (fixed key order).
    expect(cpmmCutoffSlotBody(7)).toBe(
      '{"jsonrpc":"2.0","id":7,"method":"getSlot","params":[{"commitment":"confirmed"}]}',
    );
    expect(cpmmCutoffBlockTimeBody(S_C, 8)).toBe(
      '{"jsonrpc":"2.0","id":8,"method":"getBlockTime","params":[1000]}',
    );
    expect(cpmmHistoryPageBody(SYNTHETIC_POOL, 9, S_C, "SIG")).toBe(
      `{"jsonrpc":"2.0","id":9,"method":"getSignaturesForAddress","params":["${SYNTHETIC_POOL}",{"limit":20,"commitment":"confirmed","minContextSlot":1000,"before":"SIG"}]}`,
    );
    expect(cpmmBootstrapPageBody(SYNTHETIC_POOL, 6)).toBe(
      `{"jsonrpc":"2.0","id":6,"method":"getSignaturesForAddress","params":["${SYNTHETIC_POOL}",{"limit":20,"commitment":"confirmed"}]}`,
    );
  });

  it("C10: anchor witnessed on page 1 or page 2 gives usable evidence with the cutoff bound", () => {
    const e = happy();
    expect(e).toMatchObject({
      outcome: "ANCHOR_WITNESSED",
      cutoffOutcome: "CUTOFF_BOUND",
      detail: null,
      usable: true,
      requestCount: 3,
      pagesQueried: 1,
      exchangeSeqs: [10, 11, 12],
      timeOrder: "CONSISTENT",
      nullTimeBetween: 0,
      anchor: { witnessed: true, page: 1, position: 5, blockTimeSec: ANCHOR_T },
    });
    expect(e.cutoff).toMatchObject({
      slot: S_C,
      blockTimeSec: T_C,
      getSlotSeq: 10,
      getBlockTimeSeq: 11,
    });
    const page1 = fullPage(999, 100);
    const e2 = finalOf([
      ...cutoffPair(),
      pageExchange(12, 3, S_C, page1),
      pageExchange(
        13,
        4,
        S_C,
        [rec(800, 950 - 30, T_C - 300), anchorRec()],
        page1.at(-1)!.signature,
      ),
    ]);
    expect(e2).toMatchObject({
      outcome: "ANCHOR_WITNESSED",
      usable: true,
      pagesQueried: 2,
      requestCount: 4,
    });
    expect(Object.isFrozen(e2)).toBe(true);
    expect(Object.isFrozen(e2.records)).toBe(true);
  });

  it("C11: stop rules: short page, empty page, page cap and exchanges after the witness", () => {
    expect(happy([rec(950, 950, T_C - 200)]).outcome).toBe("ANCHOR_NOT_FOUND");
    expect(happy([]).outcome).toBe("ANCHOR_NOT_FOUND");
    const p1 = fullPage(999, 100);
    const p2 = fullPage(979, 200);
    const p3 = fullPage(959, 300);
    const three = [
      ...cutoffPair(),
      pageExchange(12, 3, S_C, p1),
      pageExchange(13, 4, S_C, p2, p1.at(-1)!.signature),
      pageExchange(14, 5, S_C, p3, p2.at(-1)!.signature),
    ];
    expect(finalOf(three).outcome).toBe("MAX_PAGES_EXHAUSTED");
    expect(finalOf(three).usable).toBe(false);
    const extra = [
      ...cutoffPair(),
      pageExchange(12, 3, S_C, MIXED_PAGE),
      pageExchange(13, 4, S_C, []),
    ];
    expect(finalOf(extra)).toMatchObject({
      outcome: "REQUEST_MISMATCH",
      detail: "EXCHANGE_AFTER_WITNESS",
    });
    const six = [...three, pageExchange(15, 6, S_C, []), pageExchange(16, 7, S_C, [])];
    expect(finalOf(six)).toMatchObject({
      outcome: "REQUEST_MISMATCH",
      detail: "TOO_MANY_EXCHANGES",
    });
  });

  it("C02/C14: request reconstruction and cutoff binding are exact", () => {
    const [s, t] = cutoffPair();
    const p = pageExchange(12, 3, S_C, MIXED_PAGE);
    const cases: [CpmmHistoryExchange[], string, string | null][] = [
      [
        [withExchange(s!, { requestBody: cpmmCutoffSlotBody(99) }), t!, p],
        "CUTOFF_FAILED",
        "CUTOFF_SLOT_REQUEST_MISMATCH",
      ],
      [
        [withExchange(s!, { entry: { ...s!.entry, purpose: CPMM_HISTORY_PURPOSES.PAGE } }), t!, p],
        "CUTOFF_FAILED",
        "CUTOFF_SLOT_REQUEST_MISMATCH",
      ],
      [
        [s!, blockTimeExchange(11, 2, S_C - 1, T_C), p],
        "CUTOFF_FAILED",
        "BLOCK_TIME_REQUEST_NOT_BOUND_TO_SLOT",
      ],
      [
        [s!, t!, withExchange(p, { entry: { ...p.entry, owner: "SECURITY" } })],
        "REQUEST_MISMATCH",
        "PAGE_1",
      ],
      [
        [s!, t!, withExchange(p, { entry: { ...p.entry, requestedIdentity: SYNTHETIC_MINT } })],
        "REQUEST_MISMATCH",
        "PAGE_1",
      ],
      [
        [s!, t!, withExchange(p, { requestBody: cpmmBootstrapPageBody(SYNTHETIC_POOL, 3) })],
        "REQUEST_MISMATCH",
        "PAGE_1",
      ],
      [[s!, t!, withExchange(p, { kind: "BOOTSTRAP_PAGE" })], "REQUEST_MISMATCH", "PAGE_1"],
      [
        [
          s!,
          t!,
          withExchange(p, { entry: { ...p.entry, dispatchedAtMs: t!.entry.completedAtMs! - 1 } }),
        ],
        "CUTOFF_FAILED",
        "PAGE_DISPATCHED_BEFORE_CUTOFF",
      ],
      [
        [s!, withExchange(t!, { entry: { ...t!.entry, seq: 9 } }), p],
        "REQUEST_MISMATCH",
        "SEQUENCE_NOT_INCREASING",
      ],
    ];
    for (const [xs, outcome, detail] of cases) {
      const e = finalOf(xs);
      expect(e.outcome, String(detail)).toBe(outcome);
      expect(e.detail, String(detail)).toBe(detail);
      expect(e.usable).toBe(false);
    }
    expect(finalOf(cases[2]![0]).cutoffOutcome).toBe("INVALID_SOURCE_CUTOFF");
    expect(finalOf(cases[7]![0]).cutoffOutcome).toBe("INVALID_SOURCE_CUTOFF");
    // A wrong before cursor on page 2.
    const p1 = fullPage(999, 100);
    expect(
      finalOf([
        ...cutoffPair(),
        pageExchange(12, 3, S_C, p1),
        pageExchange(13, 4, S_C, [anchorRec()], SIG(1)),
      ]),
    ).toMatchObject({ outcome: "REQUEST_MISMATCH", detail: "PAGE_2" });
  });

  it("C14: getSlot/getBlockTime strictness, null cutoff time and the acquisition lower bound", () => {
    const p = pageExchange(12, 3, S_C, MIXED_PAGE);
    const t = blockTimeExchange(11, 2, S_C, T_C);
    const slotWith = (response: string) =>
      syntheticExchange("CUTOFF_SLOT", 10, cpmmCutoffSlotBody(1), response);
    const cases: [CpmmHistoryExchange[], string, string | null][] = [
      [[slotWith(errorResponse(1, -32005)), t, p], "CUTOFF_UNAVAILABLE", "RPC_ERROR:-32005"],
      [[slotWith(scalarResponse(2, S_C)), t, p], "INVALID_SOURCE_CUTOFF", "RESPONSE_ID_MISMATCH"],
      [
        [slotWith(JSON.stringify({ jsonrpc: "2.0", id: 1, result: S_C, extra: 1 })), t, p],
        "INVALID_SOURCE_CUTOFF",
        "RESPONSE_SHAPE_INVALID",
      ],
      [[slotWith(scalarResponse(1, -1)), t, p], "INVALID_SOURCE_CUTOFF", "SLOT_RESULT_INVALID"],
      [[slotWith(scalarResponse(1, 1.5)), t, p], "INVALID_SOURCE_CUTOFF", "SLOT_RESULT_INVALID"],
      [[slotWith("not json"), t, p], "INVALID_SOURCE_CUTOFF", "NOT_JSON"],
      [
        [slotExchange(10, 1, S_C), blockTimeExchange(11, 2, S_C, null), p],
        "MISSING_SOURCE_CUTOFF",
        "BLOCK_TIME_NULL",
      ],
      [
        [slotExchange(10, 1, S_C), blockTimeExchange(11, 2, S_C, 0), p],
        "INVALID_SOURCE_CUTOFF",
        "BLOCK_TIME_INVALID",
      ],
      [
        [slotExchange(10, 1, S_C), blockTimeExchange(11, 2, S_C, "x"), p],
        "INVALID_SOURCE_CUTOFF",
        "BLOCK_TIME_INVALID",
      ],
      [
        [
          slotExchange(10, 1, S_C),
          syntheticExchange(
            "CUTOFF_BLOCK_TIME",
            11,
            cpmmCutoffBlockTimeBody(S_C, 2),
            errorResponse(2, -32004),
          ),
          p,
        ],
        "CUTOFF_UNAVAILABLE",
        "RPC_ERROR:-32004",
      ],
    ];
    for (const [xs, cutoffOutcome, detail] of cases) {
      const e = finalOf(xs);
      expect(e, String(detail)).toMatchObject({ outcome: "CUTOFF_FAILED", cutoffOutcome, detail });
      expect(e.cutoff).toBeNull();
    }
    const below = analyzeCpmmEnumeration({
      binding: SYNTHETIC_BINDING,
      anchor: ANCHOR,
      acquisitionContextSlot: S_C + 1,
      exchanges: cutoffPair(),
    });
    expect(below).toMatchObject({
      status: "FINAL",
      evidence: { cutoffOutcome: "CUTOFF_BEFORE_ACQUISITION" },
    });
  });

  it("C15: transport classes for cutoff and pages (overflow, not read, non-200)", () => {
    const [s, t] = cutoffPair();
    const p = pageExchange(12, 3, S_C, MIXED_PAGE);
    // Legitimate bounded-reader shapes (see R2 for accounting that the reader cannot produce).
    expect(finalOf([asOverflow(s!), t!, p])).toMatchObject({
      cutoffOutcome: "CUTOFF_UNAVAILABLE",
      detail: "RESPONSE_LIMIT_EXCEEDED",
    });
    expect(finalOf([s!, asNotRead(t!), p])).toMatchObject({
      cutoffOutcome: "CUTOFF_UNAVAILABLE",
      detail: "TRANSPORT_ERROR",
    });
    expect(finalOf([s!, t!, asOverflow(p)]).outcome).toBe("RESPONSE_LIMIT_EXCEEDED");
    expect(finalOf([s!, t!, asNotRead(p)]).outcome).toBe("TRANSPORT_ERROR");
    expect(
      finalOf([s!, t!, withExchange(p, { entry: { ...p.entry, httpStatus: 500 } })]).outcome,
    ).toBe("HTTP_ERROR");
    expect(finalOf([s!, t!, asNotRead(p, "REQUEST_ABORTED")])).toMatchObject({
      outcome: "TRANSPORT_ERROR",
      detail: "REQUEST_ABORTED",
    });
  });

  it("C13: pages use the unchanged activity analyzer; -32016 is CONTEXT_SLOT_NOT_REACHED", () => {
    const [s, t] = cutoffPair();
    const pageWith = (response: string) =>
      syntheticExchange("PAGE", 12, cpmmHistoryPageBody(SYNTHETIC_POOL, 3, S_C), response);
    expect(finalOf([s!, t!, pageWith(errorResponse(3, -32016))]).outcome).toBe(
      "CONTEXT_SLOT_NOT_REACHED",
    );
    expect(finalOf([s!, t!, pageWith(errorResponse(3, -32000))])).toMatchObject({
      outcome: "RPC_ERROR",
      detail: "RPC_ERROR:-32000",
    });
    const bad = (mutate: (r: Record<string, unknown>) => void) => {
      const r = JSON.parse(pageResponse(3, [anchorRec()])) as { result: Record<string, unknown>[] };
      mutate(r.result[0]!);
      return JSON.stringify(r);
    };
    for (const [response, reason] of [
      [bad((r) => (r.confirmationStatus = "processed")), "CONFIRMATION_STATUS_INVALID:0"],
      [bad((r) => (r.extra = 1)), "RECORD_SHAPE_INVALID:0"],
      [bad((r) => (r.signature = "short")), "SIGNATURE_INVALID:0"],
      [
        pageResponse(
          3,
          Array.from({ length: 21 }, (_, i) => rec(5000 + i, 990 - i, T_C - 1)),
        ),
        "TOO_MANY_RECORDS",
      ],
      [pageResponse(3, [rec(1, 900, T_C), rec(2, 950, T_C)]), "NOT_NEWEST_FIRST:1"],
    ] as const) {
      expect(finalOf([s!, t!, pageWith(response)]), reason).toMatchObject({
        outcome: "MALFORMED_PAGE",
        detail: reason,
      });
    }
  });

  it("C11: continuity: boundary violation and duplicates across pages", () => {
    const p1 = fullPage(999, 100);
    const oldest = p1.at(-1)!;
    expect(
      finalOf([
        ...cutoffPair(),
        pageExchange(12, 3, S_C, p1),
        pageExchange(
          13,
          4,
          S_C,
          [rec(7000, oldest.slot + 1, T_C - 50), anchorRec()],
          oldest.signature,
        ),
      ]),
    ).toMatchObject({ outcome: "BOUNDARY_VIOLATION", detail: "PAGE_2" });
    expect(
      finalOf([
        ...cutoffPair(),
        pageExchange(12, 3, S_C, p1),
        pageExchange(13, 4, S_C, [{ ...p1[5]!, slot: oldest.slot }, anchorRec()], oldest.signature),
      ]),
    ).toMatchObject({ outcome: "DUPLICATE_ACROSS_PAGES", detail: "PAGE_2" });
  });

  it("C17: anchor identity, unknown time, not before cutoff and invalid claims", () => {
    const page = (anchor: SyntheticHistoryRecord) => [rec(950, 950, T_C - 200), anchor];
    expect(happy(page({ ...anchorRec(), slot: 901 }))).toMatchObject({
      outcome: "ANCHOR_IDENTITY_MISMATCH",
      detail: "SLOT",
    });
    expect(happy(page({ ...anchorRec(), blockTime: ANCHOR_T + 1 }))).toMatchObject({
      outcome: "ANCHOR_IDENTITY_MISMATCH",
      detail: "BLOCK_TIME",
    });
    const noTimeClaim: CpmmAnchorClaim = { ...ANCHOR, blockTimeSec: null };
    expect(
      finalOf(
        [...cutoffPair(), pageExchange(12, 3, S_C, page({ ...anchorRec(), blockTime: null }))],
        noTimeClaim,
      ).outcome,
    ).toBe("ANCHOR_TIME_UNKNOWN");
    const atCutoff: CpmmAnchorClaim = { ...ANCHOR, slot: S_C };
    expect(finalOf(cutoffPair(), atCutoff).outcome).toBe("ANCHOR_NOT_BEFORE_CUTOFF");
    expect(finalOf(cutoffPair(), { ...ANCHOR, slot: S_C + 5 }).outcome).toBe(
      "ANCHOR_NOT_BEFORE_CUTOFF",
    );
    for (const bad of [
      { ...ANCHOR, signature: "nope" },
      { ...ANCHOR, slot: -1 },
      { ...ANCHOR, blockTimeSec: 0 },
      { ...ANCHOR, ledgerSequence: -1 },
      { ...ANCHOR, source: "GUESS" },
    ]) {
      expect(enumerate([], bad as CpmmAnchorClaim)).toMatchObject({
        status: "FINAL",
        evidence: { outcome: "ANCHOR_INVALID" },
      });
    }
    // A claim without a block time is witnessed by slot alone.
    expect(
      finalOf([...cutoffPair(), pageExchange(12, 3, S_C, MIXED_PAGE)], noTimeClaim).outcome,
    ).toBe("ANCHOR_WITNESSED");
  });

  it("C18: classification by slot, never by intra-slot order", () => {
    const classes = Object.fromEntries(happy().records.map((r) => [r.signature, r.class]));
    expect(classes[SIG(1005)]).toBe("AFTER_CUTOFF");
    expect(classes[SIG(1000)]).toBe("BETWEEN");
    expect(classes[SIG(950)]).toBe("BETWEEN");
    expect(classes[SIG(9001)]).toBe("ANCHOR_SLOT");
    expect(classes[ANCHOR_SIG]).toBe("ANCHOR");
    expect(classes[SIG(9002)]).toBe("ANCHOR_SLOT");
    expect(classes[SIG(850)]).toBe("OLDER_THAN_ANCHOR");
    // Not witnessed: records are retained but unclassified.
    expect(happy([rec(950, 950, T_C - 200)]).records.map((r) => r.class)).toEqual(["UNCLASSIFIED"]);
  });

  it("C16: one time per slot, monotone times and consistency with the cutoff", () => {
    const contra = (page: SyntheticHistoryRecord[]) => happy(page).timeOrder;
    expect(contra(MIXED_PAGE)).toBe("CONSISTENT");
    expect(contra([rec(950, 950, T_C - 200), rec(951, 950, T_C - 199), anchorRec()])).toBe(
      "CONTRADICTION",
    );
    expect(contra([rec(960, 960, T_C - 300), rec(950, 950, T_C - 200), anchorRec()])).toBe(
      "CONTRADICTION",
    );
    expect(contra([rec(1000, S_C, T_C - 1), anchorRec()])).toBe("CONTRADICTION");
    expect(contra([rec(1005, 1005, T_C - 1), anchorRec()])).toBe("CONTRADICTION");
    expect(contra([rec(9001, ANCHOR_SLOT, ANCHOR_T + 1), anchorRec()])).toBe("CONTRADICTION");
    // An older record (slot below the anchor) with a later time than the anchor.
    expect(contra([anchorRec(), rec(850, 850, ANCHOR_T + 1)])).toBe("CONTRADICTION");
    // Null times never contradict.
    expect(contra([rec(950, 950, null), anchorRec(), rec(850, 850, null)])).toBe("CONSISTENT");
  });

  it("C19/C20: exact coverage and membership boundaries", () => {
    const e = happy();
    const A = ANCHOR_T * 1000;
    const C = T_C * 1000;
    expect(evaluateCpmmHistoryWindow(e, { startMs: A, endMs: C })).toEqual({
      status: "WINDOW_NOT_COVERED",
    });
    expect(evaluateCpmmHistoryWindow(e, { startMs: A + 1, endMs: C })).toMatchObject({
      status: "COVERED",
    });
    expect(evaluateCpmmHistoryWindow(e, { startMs: A + 1000, endMs: C })).toMatchObject({
      status: "COVERED",
    });
    expect(evaluateCpmmHistoryWindow(e, { startMs: A + 1, endMs: C + 1 })).toEqual({
      status: "WINDOW_NOT_COVERED",
    });
    // Membership: inclusive start, exclusive end; the cutoff-slot record (t = T_c) is outside.
    const t950 = (T_C - 200) * 1000;
    expect(evaluateCpmmHistoryWindow(e, { startMs: t950, endMs: C })).toEqual({
      status: "COVERED",
      signatures: [SIG(950)],
    });
    expect(evaluateCpmmHistoryWindow(e, { startMs: A + 1, endMs: t950 })).toEqual({
      status: "COVERED",
      signatures: [SIG(920)],
    });
    expect(evaluateCpmmHistoryWindow(e, { startMs: A + 1, endMs: C })).toEqual({
      status: "COVERED",
      signatures: [SIG(950), SIG(920)],
    });
    // Anchor-slot records are outside every covered window whatever their order.
    const covered = evaluateCpmmHistoryWindow(e, { startMs: A + 1, endMs: C });
    if (covered.status !== "COVERED") throw new Error("expected COVERED");
    const all = covered.signatures;
    expect(all).not.toContain(SIG(9001));
    expect(all).not.toContain(SIG(9002));
    expect(evaluateCpmmHistoryWindow(e, { startMs: 5, endMs: 5 })).toEqual({
      status: "WINDOW_INVALID",
    });
    expect(evaluateCpmmHistoryWindow(e, { startMs: 1.5, endMs: 5 })).toEqual({
      status: "WINDOW_INVALID",
    });
  });

  it("C21: any BETWEEN record with a null time makes every window ambiguous; others do not", () => {
    const A = ANCHOR_T * 1000;
    const C = T_C * 1000;
    const nullBetween = happy([rec(950, 950, T_C - 200), rec(940, 940, null), anchorRec()]);
    expect(nullBetween.nullTimeBetween).toBe(1);
    // Even a window it could not fall into, and even with a same-slot non-null record.
    expect(
      evaluateCpmmHistoryWindow(nullBetween, { startMs: (T_C - 100) * 1000, endMs: C }),
    ).toEqual({ status: "AMBIGUOUS_TIMESTAMP" });
    const pinned = happy([rec(950, 950, T_C - 200), rec(951, 950, null), anchorRec()]);
    expect(evaluateCpmmHistoryWindow(pinned, { startMs: A + 1, endMs: C })).toEqual({
      status: "AMBIGUOUS_TIMESTAMP",
    });
    // Null times on AFTER_CUTOFF, ANCHOR_SLOT and OLDER_THAN_ANCHOR records leave windows covered.
    const others = happy([
      rec(1005, 1005, null),
      rec(950, 950, T_C - 200),
      rec(9001, ANCHOR_SLOT, null),
      anchorRec(),
      rec(850, 850, null),
    ]);
    expect(others.nullTimeBetween).toBe(0);
    expect(evaluateCpmmHistoryWindow(others, { startMs: A + 1, endMs: C })).toEqual({
      status: "COVERED",
      signatures: [SIG(950)],
    });
    // Coverage is decided before ambiguity; contradiction before both.
    expect(evaluateCpmmHistoryWindow(nullBetween, { startMs: A, endMs: C })).toEqual({
      status: "WINDOW_NOT_COVERED",
    });
    const contra = happy([
      rec(960, 960, T_C - 300),
      rec(950, 950, T_C - 200),
      rec(940, 940, null),
      anchorRec(),
    ]);
    expect(evaluateCpmmHistoryWindow(contra, { startMs: A + 1, endMs: C })).toEqual({
      status: "TIME_ORDER_CONTRADICTION",
    });
    // Unusable evidence is never evaluated.
    expect(evaluateCpmmHistoryWindow(happy([]), { startMs: A + 1, endMs: C })).toEqual({
      status: "EVIDENCE_NOT_USABLE",
    });
  });

  it("C23: conversions are accepted by the unchanged ledger summarize and match the evaluator's getBlockTime rules", () => {
    const e = happy();
    const cutoff = toCpmmAccountingCutoff(e)!;
    expect(cutoff).toEqual({
      slot: S_C,
      blockTimeMs: T_C * 1000,
      provenance: "ON_CHAIN_BLOCK_TIME",
    });
    // The real ledger (only getBinding is called on the adapter at construction).
    const adapter = Object.create(RaydiumCpmmTransactionSourceAdapter.prototype, {
      getBinding: { value: () => ({ ...SYNTHETIC_BINDING }) },
    }) as RaydiumCpmmTransactionSourceAdapter;
    const tracker = {
      getPoolId: () => SYNTHETIC_POOL,
      getTokenMint: () => SYNTHETIC_MINT,
      ingestTrade: () => undefined,
    };
    const ledger = new CpmmResolutionAccountingLedger({
      binding: { ...SYNTHETIC_BINDING },
      adapter,
      tracker: tracker as never,
      limits: { maxSignatureRecords: 4, maxDuplicateDetailsPerRecord: 1, maxEpochs: 2 },
    });
    expect(ledger.openEpoch({ epoch: 1, observationStartMs: 5_000 })).toMatchObject({
      status: "OPENED",
    });
    const window = (windowEndMs: number) => ({
      epoch: 1,
      windowStartMs: ANCHOR_T * 1000 + 1,
      windowEndMs,
      cutoff,
      receiptFrontierMs: 6_000,
    });
    expect(
      evaluateCpmmHistoryWindow(e, { startMs: ANCHOR_T * 1000 + 1, endMs: T_C * 1000 }).status,
    ).toBe("COVERED");
    expect(ledger.summarize(window(T_C * 1000)).status).toBe("SUMMARY");
    expect(
      evaluateCpmmHistoryWindow(e, { startMs: ANCHOR_T * 1000 + 1, endMs: T_C * 1000 + 1 }).status,
    ).toBe("WINDOW_NOT_COVERED");
    expect(ledger.summarize(window(T_C * 1000 + 1))).toEqual({
      status: "WINDOW_INVALID",
      code: "WINDOW_BEYOND_CUTOFF",
    });
    // The evaluator's documented getBlockTime rules: payload, field, result × 1000, slot context.
    const s = toSourceCutoffEvidence(e)!;
    expect(s).toMatchObject({
      sourceMethod: "getBlockTime",
      responseField: "result",
      commitment: "confirmed",
      provenance: "ON_CHAIN_BLOCK_TIME",
      slot: S_C,
      cutoffTimestampMs: T_C * 1000,
      requestContext: { slot: S_C },
    });
    const payload = s.responsePayload as { result: number; error?: unknown };
    expect(payload.result * 1000).toBe(s.cutoffTimestampMs);
    expect(payload.error).toBeUndefined();
    expect(toCpmmAccountingCutoff(happy([]))).toBeNull();
    expect(toSourceCutoffEvidence(happy([]))).toBeNull();
  });

  it("C07/C17: bootstrap analysis gives a BOOTSTRAP_PAGE anchor claim from the head record", () => {
    const b = analyzeCpmmBootstrap(
      SYNTHETIC_BINDING,
      bootstrapExchange(4, 1, [anchorRec(), rec(850, 850, T_C - 700)]),
    );
    expect(b).toMatchObject({
      outcome: "BOOTSTRAP_ANCHOR",
      anchor: {
        source: "BOOTSTRAP_PAGE",
        signature: ANCHOR_SIG,
        slot: ANCHOR_SLOT,
        blockTimeSec: ANCHOR_T,
        bootstrapSeq: 4,
      },
    });
    expect(analyzeCpmmBootstrap(SYNTHETIC_BINDING, bootstrapExchange(4, 1, []))).toMatchObject({
      outcome: "BOOTSTRAP_EMPTY",
      anchor: null,
    });
    const x = bootstrapExchange(4, 1, [anchorRec()]);
    expect(
      analyzeCpmmBootstrap(
        SYNTHETIC_BINDING,
        withExchange(x, { requestBody: cpmmHistoryPageBody(SYNTHETIC_POOL, 1, S_C) }),
      ).outcome,
    ).toBe("REQUEST_MISMATCH");
    expect(
      analyzeCpmmBootstrap(
        SYNTHETIC_BINDING,
        syntheticExchange(
          "BOOTSTRAP_PAGE",
          4,
          cpmmBootstrapPageBody(SYNTHETIC_POOL, 1),
          errorResponse(1, -32000),
        ),
      ),
    ).toMatchObject({ outcome: "RPC_ERROR", detail: "RPC_ERROR:-32000" });
    expect(analyzeCpmmBootstrap(SYNTHETIC_BINDING, asOverflow(x)).outcome).toBe(
      "RESPONSE_LIMIT_EXCEEDED",
    );
    // The bootstrap anchor is then witnessed by the enumeration exactly like any claim.
    expect(
      finalOf([...cutoffPair(), pageExchange(12, 3, S_C, MIXED_PAGE)], b.anchor!).outcome,
    ).toBe("ANCHOR_WITNESSED");
  });

  it("C17: ledger anchors need a non-null verifiedSlot", () => {
    const record = {
      sequence: 3,
      signature: ANCHOR_SIG,
      verifiedSlot: ANCHOR_SLOT,
      verifiedBlockTimeSec: ANCHOR_T,
    } as unknown as CpmmSignatureAccountingRecord;
    expect(cpmmAnchorFromLedgerRecord(record)).toEqual({
      source: "LEDGER_RECORD",
      signature: ANCHOR_SIG,
      slot: ANCHOR_SLOT,
      blockTimeSec: ANCHOR_T,
      ledgerSequence: 3,
    });
    expect(cpmmAnchorFromLedgerRecord({ ...record, verifiedSlot: null })).toBeNull();
    expect(cpmmAnchorFromLedgerRecord({ ...record, signature: "bad" })).toBeNull();
  });

  it("C22: binding refusals", () => {
    expect(validateCpmmHistoryBinding(SYNTHETIC_BINDING, syntheticPoolContext())).toBe(true);
    expect(validateCpmmHistoryBinding(SYNTHETIC_BINDING, syntheticPoolContext({ ok: false }))).toBe(
      false,
    );
    for (const flag of [
      "ownerVerified",
      "vaultAuthoritiesVerified",
      "tokenProgramsVerified",
      "authBumpVerified",
    ]) {
      const ctx = syntheticPoolContext();
      const v = {
        ...(ctx as unknown as { verification: Record<string, unknown> }).verification,
        [flag]: "true",
      };
      expect(
        validateCpmmHistoryBinding(SYNTHETIC_BINDING, syntheticPoolContext({ verification: v })),
        flag,
      ).toBe(false);
    }
    expect(
      validateCpmmHistoryBinding(
        SYNTHETIC_BINDING,
        syntheticPoolContext({ poolAddress: SYNTHETIC_MINT }),
      ),
    ).toBe(false);
    expect(
      validateCpmmHistoryBinding(
        SYNTHETIC_BINDING,
        syntheticPoolContext({ candidateMint: SYNTHETIC_POOL }),
      ),
    ).toBe(false);
    expect(
      validateCpmmHistoryBinding(
        SYNTHETIC_BINDING,
        syntheticPoolContext({ poolId: SYNTHETIC_POOL }),
      ),
    ).toBe(false);
    expect(
      validateCpmmHistoryBinding(
        { poolAddress: "x", candidateMint: SYNTHETIC_MINT },
        syntheticPoolContext(),
      ),
    ).toBe(false);
  });

  it("C24/C25: literal false flags, verbatim assumptions, and no AMM v4, fetch or environment use", () => {
    const e: CpmmWitnessedHistoryEvidence = happy();
    expect(e.nonCertifications).toEqual({
      isCryptographicCompletenessEstablished: false,
      isProductionCompletenessEstablished: false,
      notificationCompletenessEstablished: false,
      quietWindowEstablished: false,
      qualificationEligible: false,
    });
    expect(e.nonCertifications).toBe(CPMM_HISTORY_NON_CERTIFICATIONS);
    expect(e.providerAssumptions).toEqual([
      ...DEFAULT_PROVIDER_INDEX_ASSUMPTIONS,
      ...CPMM_HISTORY_PROVIDER_ASSUMPTIONS,
    ]);
    expect(e.unresolvedUncertainties).toEqual([...DEFAULT_UNRESOLVED_UNCERTAINTIES]);
    const source = readFileSync(
      fileURLToPath(new URL("./CpmmWitnessedHistory.ts", import.meta.url)),
      "utf8",
    );
    const imports = source.split("\n").filter((l) => /^\s*(import|from)\b|\bfrom "/.test(l));
    expect(imports.join("\n")).not.toMatch(/RaydiumAmmV4/);
    expect(source).not.toMatch(/globalThis\.fetch|process\.env|loadEnvFile|readFileSync/);
  });
});

// ---------------------------------------------------------------------------------------------
// Collector (bounded; real PaperRequestSession, fake timers, strict scripted RPC)
// ---------------------------------------------------------------------------------------------

const FOREIGN_URL = "https://foreign.synthetic.invalid/other-owner";
const DEFAULT_SCRIPT: SyntheticHistoryScript = {
  cutoffSlot: S_C,
  cutoffTime: T_C,
  bootstrap: [anchorRec(), rec(850, 850, T_C - 700)],
  pages: [MIXED_PAGE],
};
const BOOTSTRAP_ANCHOR_OF = (seq: number): CpmmAnchorClaim => ({
  source: "BOOTSTRAP_PAGE",
  signature: ANCHOR_SIG,
  slot: ANCHOR_SLOT,
  blockTimeSec: ANCHOR_T,
  bootstrapSeq: seq,
});

interface HarnessConfig {
  script?: SyntheticHistoryScript;
  /** Replaces the strict responder for owned requests. */
  respond?: (body: string, signal: AbortSignal) => Response | Promise<Response>;
  foreign?: (signal: AbortSignal) => Response | Promise<Response>;
  observe?: (
    e: PaperRequestExchangeEvidence,
    forward: (e: PaperRequestExchangeEvidence) => void,
  ) => void;
  SessionClass?: typeof PaperRequestSession;
  clock?: () => number;
  pool?: ReturnType<typeof syntheticPoolContext>;
  timers?: PaperRequestSessionTimers;
}

const harnessSessions: PaperRequestSession[] = [];

function harness(config: HarnessConfig = {}) {
  const responder = strictHistoryResponder(config.script ?? DEFAULT_SCRIPT);
  const ownedCalls: string[] = [];
  const unexpected: string[] = [];
  const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
    if (url === FOREIGN_URL) return config.foreign?.(init!.signal!) ?? new Response("{}");
    if (url !== SYNTHETIC_RPC_URL) {
      unexpected.push(String(url));
      throw new Error("UNEXPECTED_URL");
    }
    const body = String(init!.body);
    ownedCalls.push(body);
    if (config.respond) return config.respond(body, init!.signal!);
    try {
      return new Response(responder(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    } catch (err) {
      unexpected.push((err as Error).message);
      throw err;
    }
  });
  const owned = new Set<unknown>();
  const timers: PaperRequestSessionTimers = config.timers ?? {
    setTimeout(fn, ms) {
      const handle = setTimeout(() => {
        owned.delete(handle);
        fn();
      }, ms);
      owned.add(handle);
      return handle;
    },
    clearTimeout(handle) {
      owned.delete(handle);
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
  const box: { collector: CpmmWitnessedHistoryCollector | null } = { collector: null };
  const SessionClass = config.SessionClass ?? PaperRequestSession;
  const session = new SessionClass({
    executionContext: "PAPER_SIMULATION",
    fetchFn,
    clock: config.clock ?? Date.now,
    timers: { setTimeout, clearTimeout },
    limits: {
      lifetimeMs: 600_000,
      maxHttpAttempts: 12,
      requestTimeoutMs: 20_000,
      lanes: {
        SOLANA_RPC: { maxAttempts: 12, pacingMs: 2_500, maxResponseBytes: 65_536 },
        RUGCHECK: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
        SOLANA_TRACKER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
        DEXSCREENER: { maxAttempts: 0, pacingMs: 1, maxResponseBytes: 1 },
      },
    },
    onExchangeComplete: (e) =>
      config.observe
        ? config.observe(e, collector.onExchangeComplete)
        : collector.onExchangeComplete(e),
  });
  harnessSessions.push(session);
  session.open();
  const collector = new CpmmWitnessedHistoryCollector({
    session,
    rpcUrl: SYNTHETIC_RPC_URL,
    binding: SYNTHETIC_BINDING,
    pool: config.pool ?? syntheticPoolContext(),
    acquisitionContextSlot: ACQ_SLOT,
    timers,
  });
  box.collector = collector;
  const settle = async <T>(p: Promise<T>, ms = 120_000): Promise<T> => {
    await vi.advanceTimersByTimeAsync(ms);
    return p;
  };
  const foreign = (purpose: string = CPMM_HISTORY_PURPOSES.PAGE) =>
    session.dispatch({
      lane: "SOLANA_RPC",
      owner: "FLOW",
      purpose,
      requestedIdentity: SYNTHETIC_POOL,
      method: "GET",
      url: FOREIGN_URL,
    });
  return { session, collector, fetchFn, ownedCalls, unexpected, owned, settle, foreign };
}

describe("CpmmWitnessedHistory collector (bounded, offline)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    for (const s of harnessSessions.splice(0)) s.stop("TEST_CLEANUP");
    vi.useRealTimers();
  });

  it("C10: bootstrap then enumeration: exact bodies, at most 1 + 5 requests, pacing, usable", async () => {
    const h = harness();
    const b = await h.settle(h.collector.bootstrap());
    expect(b).toMatchObject({
      operation: "BOOTSTRAP",
      outcome: "BOOTSTRAP_ANCHOR",
      failures: [],
      usable: false,
    });
    expect(h.ownedCalls).toEqual([cpmmBootstrapPageBody(SYNTHETIC_POOL, 1)]);
    const anchor = b.bootstrap!.anchor!;
    expect(anchor).toEqual(BOOTSTRAP_ANCHOR_OF(1));
    const e = await h.settle(h.collector.enumerate({ anchor }));
    expect(e).toMatchObject({
      operation: "ENUMERATION",
      outcome: "ANCHOR_WITNESSED",
      failures: [],
      usable: true,
    });
    expect(h.ownedCalls.slice(1)).toEqual([
      cpmmCutoffSlotBody(2),
      cpmmCutoffBlockTimeBody(S_C, 3),
      cpmmHistoryPageBody(SYNTHETIC_POOL, 4, S_C),
    ]);
    const ledger = h.session.getLedgerSince(0);
    expect(ledger.map((x) => x.purpose)).toEqual([
      CPMM_HISTORY_PURPOSES.BOOTSTRAP_PAGE,
      CPMM_HISTORY_PURPOSES.CUTOFF_SLOT,
      CPMM_HISTORY_PURPOSES.CUTOFF_BLOCK_TIME,
      CPMM_HISTORY_PURPOSES.PAGE,
    ]);
    for (let i = 1; i < ledger.length; i++) {
      expect(ledger[i]!.dispatchedAtMs - ledger[i - 1]!.dispatchedAtMs).toBeGreaterThanOrEqual(
        2_500,
      );
    }
    expect(ledger.every((x) => x.owner === "FLOW" && x.lane === "SOLANA_RPC")).toBe(true);
    // Ordinary cleanup (the intentional own-controller abort) preserved success.
    expect(e.evidence?.usable).toBe(true);
    expect(Object.isFrozen(e)).toBe(true);
    expect(h.owned.size).toBe(0);
    expect(h.unexpected).toEqual([]);
  });

  it("C11: enumeration stops at the witness on page 2 with exact before cursor; 5 requests at most", async () => {
    const p1 = fullPage(999, 100);
    const h = harness({ script: { ...DEFAULT_SCRIPT, pages: [p1, [anchorRec()]] } });
    const e = await h.settle(h.collector.enumerate({ anchor: ANCHOR }));
    expect(e).toMatchObject({ outcome: "ANCHOR_WITNESSED", usable: true });
    expect(h.ownedCalls.at(-1)).toBe(
      cpmmHistoryPageBody(SYNTHETIC_POOL, 4, S_C, p1.at(-1)!.signature),
    );
    const exhaust = harness({
      script: {
        ...DEFAULT_SCRIPT,
        pages: [fullPage(999, 100), fullPage(979, 200), fullPage(959, 300)],
      },
    });
    const x = await exhaust.settle(exhaust.collector.enumerate({ anchor: ANCHOR }));
    expect(x).toMatchObject({ outcome: "MAX_PAGES_EXHAUSTED", usable: false });
    expect(exhaust.ownedCalls).toHaveLength(5);
  });

  it("C01/C06: unrelated same-purpose exchanges are ignored; fan-out wiring works", async () => {
    let collectorRef: CpmmWitnessedHistoryCollector | null = null;
    const seen: number[] = [];
    const fanOut = createExchangeObserverFanOut({
      observers: [
        { label: "witnessed-history", observe: (ev) => collectorRef!.onExchangeComplete(ev) },
        { label: "other", observe: (ev) => void seen.push(ev.entry.seq) },
      ],
      maxRetainedFailures: 4,
    });
    const h = harness({ observe: (e) => fanOut.observe(e) });
    collectorRef = h.collector;
    const foreignDone = h.foreign();
    const run = h.collector.enumerate({ anchor: ANCHOR });
    const e = await h.settle(run);
    await foreignDone;
    expect(e).toMatchObject({ outcome: "ANCHOR_WITNESSED", usable: true, failures: [] });
    expect(e.exchanges.map((x) => x.entry.seq)).not.toContain(1);
    expect(h.session.getLedgerSince(0)[0]!.purpose).toBe(CPMM_HISTORY_PURPOSES.PAGE); // the foreign one
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(fanOut.diagnostics().instrumentationComplete).toBe(true);
  });

  it("C02/C03/C04: forged, duplicated or missing evidence fails the operation", async () => {
    const forged =
      (patch: (e: PaperRequestExchangeEvidence) => PaperRequestExchangeEvidence) => () =>
        harness({ observe: (e, forward) => forward(e.entry.seq === 1 ? patch(e) : e) });
    // Each case gets a fresh harness when it runs (no shared session lifetime).
    const cases: [() => ReturnType<typeof harness>, string][] = [
      [
        forged((e) => ({ ...e, entry: { ...e.entry, purpose: "OTHER" } })),
        "EVIDENCE_ENTRY_MISMATCH:purpose",
      ],
      [
        forged((e) => ({ ...e, entry: { ...e.entry, jsonRpcId: 99 } })),
        "EVIDENCE_ENTRY_MISMATCH:jsonRpcId",
      ],
      [forged((e) => ({ ...e, url: FOREIGN_URL })), "EVIDENCE_BODY_MISMATCH"],
      [forged((e) => ({ ...e, requestBody: cpmmCutoffSlotBody(77) })), "EVIDENCE_BODY_MISMATCH"],
      [() => harness({ observe: (e, forward) => (forward(e), forward(e)) }), "EVIDENCE_DUPLICATED"],
      [
        () => harness({ observe: (e, forward) => (e.entry.seq === 2 ? undefined : forward(e)) }),
        "EVIDENCE_MISSING",
      ],
    ];
    for (const [make, code] of cases) {
      const h = make();
      const r = await h.settle(h.collector.enumerate({ anchor: ANCHOR }));
      expect(r.outcome, code).toBe(code);
      expect(r.usable, code).toBe(false);
      // A failed request is never followed by another.
      expect(h.ownedCalls.length, code).toBe(code === "EVIDENCE_MISSING" ? 2 : 1);
    }
  });

  it("C04/C05: exactly-once accounting across dispatch records, evidence and the final ledger", async () => {
    class DoubleDispatchSession extends PaperRequestSession {
      override dispatch(req: PaperRequestDispatch) {
        return super.dispatch({
          ...req,
          onDispatched: (entry) => {
            req.onDispatched?.(entry);
            req.onDispatched?.(entry);
          },
        });
      }
    }
    const tamperLedger = (mutate: (l: PaperRequestLedgerEntry[]) => PaperRequestLedgerEntry[]) =>
      class extends PaperRequestSession {
        override getLedgerSince(start: number) {
          return mutate([...super.getLedgerSince(start)]);
        }
      };
    const cases: [typeof PaperRequestSession, string][] = [
      [DoubleDispatchSession, "DISPATCH_RECORD_DUPLICATED"],
      [tamperLedger((l) => l.slice(1)), "LEDGER_ENTRY_MISSING"],
      [tamperLedger((l) => [...l, l[0]!]), "LEDGER_ENTRY_DUPLICATED"],
      [
        tamperLedger((l) => [{ ...l[0]!, httpStatus: 201 }, ...l.slice(1)]),
        "LEDGER_EVIDENCE_MISMATCH",
      ],
    ];
    for (const [SessionClass, code] of cases) {
      const h = harness({ SessionClass });
      const r = await h.settle(h.collector.enumerate({ anchor: ANCHOR }));
      expect(r.failures, code).toContain(code);
      expect(r.usable, code).toBe(false);
      if (code === "DISPATCH_RECORD_DUPLICATED") {
        expect(r.outcome).toBe(code);
        expect(h.ownedCalls).toHaveLength(1); // nothing is sent after the duplicate
      }
    }
    // Interleaved unrelated entries remain permissible.
    const h = harness();
    const f1 = h.foreign();
    const run = h.collector.enumerate({ anchor: ANCHOR });
    const f2 = h.foreign();
    const r = await h.settle(run);
    await Promise.all([f1, f2]);
    expect(r).toMatchObject({ failures: [], usable: true });
  });

  it("C07/C08/C09: operations never overlap, never chain, and the bootstrap must come first", async () => {
    const h = harness();
    const b = h.collector.bootstrap();
    // While the bootstrap runs, both operations are refused and nothing is sent.
    expect(await h.collector.enumerate({ anchor: ANCHOR })).toMatchObject({
      outcome: "OPERATION_IN_PROGRESS",
      exchanges: [],
    });
    expect(await h.collector.bootstrap()).toMatchObject({ outcome: "OPERATION_IN_PROGRESS" });
    const done = await h.settle(b);
    expect(done.outcome).toBe("BOOTSTRAP_ANCHOR");
    expect(h.ownedCalls).toHaveLength(1); // never chained into an enumeration
    expect(await h.collector.bootstrap()).toMatchObject({ outcome: "ALREADY_STARTED" });
    const e = await h.settle(h.collector.enumerate({ anchor: done.bootstrap!.anchor! }));
    expect(e.outcome).toBe("ANCHOR_WITNESSED");
    expect(await h.collector.enumerate({ anchor: ANCHOR })).toMatchObject({
      outcome: "ALREADY_STARTED",
    });
    expect(h.ownedCalls.length).toBeLessThanOrEqual(CPMM_HISTORY_LIMITS.instanceMaxRequests);

    const after = harness();
    await after.settle(after.collector.enumerate({ anchor: ANCHOR }));
    expect(await after.collector.bootstrap()).toMatchObject({
      outcome: "BOOTSTRAP_AFTER_ENUMERATION",
    });

    const early = harness();
    const r = await early.settle(early.collector.enumerate({ anchor: BOOTSTRAP_ANCHOR_OF(1) }));
    expect(r).toMatchObject({ outcome: "ANCHOR_SOURCE_NOT_SETTLED", exchanges: [] });
    expect(early.ownedCalls).toEqual([]);

    const wrongSeq = harness();
    await wrongSeq.settle(wrongSeq.collector.bootstrap());
    const w = await wrongSeq.settle(
      wrongSeq.collector.enumerate({ anchor: BOOTSTRAP_ANCHOR_OF(9) }),
    );
    expect(w.outcome).toBe("ANCHOR_SOURCE_NOT_SETTLED");
    expect(wrongSeq.ownedCalls).toHaveLength(1);

    const empty = harness({ script: { ...DEFAULT_SCRIPT, bootstrap: [] } });
    expect(await empty.settle(empty.collector.bootstrap())).toMatchObject({
      outcome: "BOOTSTRAP_EMPTY",
      failures: [],
    });
  });

  it("C12: deadlines, cancellation, clock failures and session stop end the operation with no further request", async () => {
    const hang = (_body: string, signal: AbortSignal) =>
      new Promise<Response>((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    // Bootstrap deadline: 10 s; enumeration deadline: 30 s (both from the operation's start).
    const b = harness({ respond: hang });
    const t0 = Date.now();
    const br = await b.settle(b.collector.bootstrap(), 11_000);
    expect(br).toMatchObject({ outcome: "DEADLINE_EXPIRED", usable: false });
    expect(br.decidedAtMs! - t0).toBeLessThanOrEqual(CPMM_HISTORY_LIMITS.bootstrapDeadlineMs);
    // Enumeration deadline: each response takes 9 s (under the 10 s request timeout), so the
    // cumulative 30 s deadline expires during page 2.
    const slow = strictHistoryResponder({
      ...DEFAULT_SCRIPT,
      pages: [fullPage(999, 100), [anchorRec()]],
    });
    const en = harness({
      respond: (body, signal) =>
        new Promise<Response>((resolve, reject) => {
          const t = setTimeout(() => resolve(new Response(slow(body))), 9_000);
          signal.addEventListener("abort", () => (clearTimeout(t), reject(new Error("aborted"))));
        }),
    });
    const t1 = Date.now();
    const er = await en.settle(en.collector.enumerate({ anchor: ANCHOR }), 40_000);
    expect(er.outcome).toBe("DEADLINE_EXPIRED");
    expect(er.decidedAtMs! - t1).toBeLessThanOrEqual(CPMM_HISTORY_LIMITS.enumerationDeadlineMs);
    expect(en.ownedCalls).toHaveLength(4);
    // A hanging request ends at its own request timeout, before the deadline.
    const hung = harness({
      respond: (body, signal) =>
        JSON.parse(body).method === "getSignaturesForAddress"
          ? hang(body, signal)
          : new Response(strictHistoryResponder(DEFAULT_SCRIPT)(body)),
    });
    const hr = await hung.settle(hung.collector.enumerate({ anchor: ANCHOR }), 31_000);
    expect(hr).toMatchObject({ outcome: "TRANSPORT_ERROR", usable: false });
    expect(hr.exchanges.at(-1)!.entry.error).toBe("REQUEST_TIMED_OUT");
    expect(hung.ownedCalls).toHaveLength(3);

    // Cancellation before any dispatch, and in flight.
    const pre = harness();
    const c0 = new AbortController();
    c0.abort();
    expect(
      await pre.settle(pre.collector.enumerate({ anchor: ANCHOR, signal: c0.signal })),
    ).toMatchObject({ outcome: "OPERATOR_CANCELLED", exchanges: [] });
    expect(pre.ownedCalls).toEqual([]);
    const mid = harness({ respond: hang });
    const c1 = new AbortController();
    const run = mid.collector.enumerate({ anchor: ANCHOR, signal: c1.signal });
    await vi.advanceTimersByTimeAsync(100);
    c1.abort();
    const mr = await mid.settle(run);
    expect(mr.outcome).toBe("OPERATOR_CANCELLED");
    expect(mid.ownedCalls).toHaveLength(1);

    // A throwing or regressing clock on the collector's guarded reads (session.now() only; the
    // session's own internals keep a sound clock).
    const clockSession = (bad: (n: number, real: number) => number) =>
      class extends PaperRequestSession {
        #reads = 0;
        override now(): number {
          return bad(++this.#reads, super.now());
        }
      };
    const throwing = harness({
      SessionClass: clockSession((n, real) => {
        if (n > 3) throw new Error("clock");
        return real;
      }),
    });
    const tr = await throwing.settle(throwing.collector.enumerate({ anchor: ANCHOR }));
    expect(tr.failures[0]).toBe("CLOCK_FAILURE");
    expect(tr.usable).toBe(false);
    const regressing = harness({
      SessionClass: clockSession((n, real) => (n > 3 ? real - 10_000 : real)),
    });
    const rr = await regressing.settle(regressing.collector.enumerate({ anchor: ANCHOR }));
    expect(rr.failures[0]).toBe("CLOCK_FAILURE");
    const notNumber = harness({
      SessionClass: clockSession((n, real) => (n > 2 ? Number.NaN : real)),
    });
    expect(
      (await notNumber.settle(notNumber.collector.enumerate({ anchor: ANCHOR }))).failures[0],
    ).toBe("CLOCK_FAILURE");

    // The session stopping (by another owner) ends the operation.
    const stopped = harness();
    const sr = stopped.collector.enumerate({ anchor: ANCHOR });
    await vi.advanceTimersByTimeAsync(10);
    stopped.session.stop("OTHER_OWNER_STOPPED");
    const s = await stopped.settle(sr);
    expect(["SESSION_STOPPED", "SESSION_REFUSED:REQUEST_SESSION_STOPPED"]).toContain(s.outcome);
    expect(s.usable).toBe(false);

    // A 429 stops the session (its own rule) and the operation fails without another request.
    const limited = harness({ respond: () => new Response("busy", { status: 429 }) });
    const lr = await limited.settle(limited.collector.enumerate({ anchor: ANCHOR }));
    expect(lr.usable).toBe(false);
    expect(limited.ownedCalls).toHaveLength(1);

    for (const h of [b, en, hung, pre, mid, throwing, regressing, notNumber, stopped, limited])
      expect(h.owned.size).toBe(0);
  });

  it("C12: an owned dispatch that never settles is bounded (CLEANUP_UNSETTLED) and its late completion changes nothing", async () => {
    let release!: (x: unknown) => void;
    class HangingSession extends PaperRequestSession {
      override dispatch(req: PaperRequestDispatch) {
        return new Promise<never>((resolve) => {
          release = (x) => resolve(x as never);
          req.onDispatched?.({
            seq: 1,
            lane: "SOLANA_RPC",
            owner: "FLOW",
            purpose: req.purpose,
            requestedIdentity: req.requestedIdentity,
            jsonRpcId: req.jsonRpcId ?? null,
            dispatchedAtMs: Date.now(),
            completedAtMs: null,
            httpStatus: null,
            bodyComplete: false,
            error: null,
          });
        });
      }
    }
    const h = harness({ SessionClass: HangingSession });
    const t0 = Date.now();
    const r = await h.settle(h.collector.bootstrap(), 20_000);
    expect(r.failures[0]).toBe("CLEANUP_UNSETTLED");
    expect(r.decidedAtMs! - t0).toBeLessThanOrEqual(
      CPMM_HISTORY_LIMITS.bootstrapDeadlineMs + CPMM_HISTORY_LIMITS.cleanupGraceMs,
    );
    const snapshot = JSON.stringify(r);
    // Late completion: evidence and the dispatch result arrive after the decision.
    h.collector.onExchangeComplete({
      entry: { ...r.exchanges[0]?.entry, seq: 1 } as never,
      method: "POST",
      url: SYNTHETIC_RPC_URL,
      requestBody: cpmmBootstrapPageBody(SYNTHETIC_POOL, 1),
      responseHeaders: {},
      bodyState: "COMPLETE",
      body: Buffer.from(pageResponse(1, [anchorRec()])),
      observedBodyBytes: 10,
      maxResponseBytes: 65_536,
    });
    release({ dispatched: true, ok: true, bodyComplete: true, status: 200 });
    await vi.advanceTimersByTimeAsync(10);
    expect(JSON.stringify(r)).toBe(snapshot);
    expect(Object.isFrozen(r)).toBe(true);
  });

  it("C12: anything settling at or after the deadline is DEADLINE_EXPIRED even if the deadline timer runs late", async () => {
    const hang = (_body: string, signal: AbortSignal) =>
      new Promise<Response>((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    const late = harness({
      respond: hang,
      timers: {
        // Owned timers fire a minute late (e.g. a starved event loop); the session's own request
        // timeout still ends the request at the deadline.
        setTimeout: (fn, ms) => setTimeout(fn, ms + 60_000),
        clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
    });
    const r = await late.settle(late.collector.bootstrap(), 80_000);
    expect(r.outcome).toBe("DEADLINE_EXPIRED");
    expect(r.failures).toEqual(["DEADLINE_EXPIRED"]);
    expect(r.usable).toBe(false);
    // The exchange that settled at the deadline is retained for audit but never analyzed.
    expect(r.bootstrap).toBeNull();
    expect(r.exchanges.map((x) => [x.entry.seq, x.entry.error])).toEqual([
      [1, "REQUEST_TIMED_OUT"],
    ]);
  });

  it("C12a: waiting behind unrelated work is bounded; the queued owned request never dispatches later", async () => {
    let finishForeign!: () => void;
    const h = harness({
      foreign: () =>
        new Promise<Response>((resolve) => (finishForeign = () => resolve(new Response("{}")))),
    });
    const foreign = h.foreign("OTHER_OWNER_SLOW");
    await vi.advanceTimersByTimeAsync(10);
    const start = Date.now();
    const r = await h.settle(
      h.collector.enumerate({ anchor: ANCHOR, deadlineMs: start + 5_000 }),
      6_000,
    );
    expect(r).toMatchObject({ outcome: "DEADLINE_EXPIRED", usable: false });
    expect(r.decidedAtMs! - start).toBeLessThanOrEqual(5_000);
    // The unrelated request completes untouched; the session is still open.
    finishForeign();
    expect((await foreign).ok).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.session.isOpen()).toBe(true);
    // The queued owned request was declined, never dispatched.
    expect(h.ownedCalls).toEqual([]);
    expect(h.session.getLedgerSince(0).map((e) => e.purpose)).toEqual(["OTHER_OWNER_SLOW"]);
    const refusals = h.session.getStatus().refusalsByReason;
    expect(
      Object.keys(refusals).some((k) => k.startsWith("CPMM_HISTORY_") || k === "CALLER_CANCELLED"),
    ).toBe(true);
  });

  it("C12b: the final decision boundary: guarded clock then actual cancellation; earlier failures keep first place", async () => {
    // A clock read that aborts the caller's signal: the final read happens after cleanup.
    const controller = new AbortController();
    let armed = false;
    const h = harness({
      clock: () => {
        if (armed) controller.abort();
        return Date.now();
      },
      timers: {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => {
          armed = true; // cleanup has started: the next clock read is the boundary read
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        },
      },
    });
    const r = await h.settle(h.collector.enumerate({ anchor: ANCHOR, signal: controller.signal }));
    expect(r.outcome).toBe("OPERATOR_CANCELLED");
    expect(r.usable).toBe(false);
    expect(r.evidence?.outcome).toBe("ANCHOR_WITNESSED");

    // Cancellation during cleanup, after an earlier failure: the earlier failure keeps first place.
    const c2 = new AbortController();
    const h2 = harness({
      observe: (e, forward) => (e.entry.seq === 2 ? undefined : forward(e)),
      timers: {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => {
          c2.abort();
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        },
      },
    });
    const r2 = await h2.settle(h2.collector.enumerate({ anchor: ANCHOR, signal: c2.signal }));
    expect(r2.failures[0]).toBe("EVIDENCE_MISSING");
    expect(r2.failures).toContain("OPERATOR_CANCELLED");
    // The result is immutable afterwards.
    expect(Object.isFrozen(r2)).toBe(true);
    expect(Object.isFrozen(r2.failures)).toBe(true);
  });

  it("C22: an invalid binding or invalid options send nothing", async () => {
    const bad = harness({ pool: syntheticPoolContext({ ok: false }) });
    expect(await bad.settle(bad.collector.enumerate({ anchor: ANCHOR }))).toMatchObject({
      outcome: "POOL_BINDING_REFUSED",
      exchanges: [],
    });
    expect(bad.ownedCalls).toEqual([]);
    const opts = harness();
    for (const offset of [0, -1, CPMM_HISTORY_LIMITS.enumerationDeadlineMs + 1, Number.NaN]) {
      const h = harness();
      const deadlineMs = Number.isNaN(offset) ? 1.5 : Date.now() + offset;
      expect(
        await h.settle(h.collector.enumerate({ anchor: ANCHOR, deadlineMs })),
        String(deadlineMs),
      ).toMatchObject({ outcome: "OPTIONS_INVALID", failures: ["OPTIONS_INVALID"] });
      expect(h.ownedCalls).toEqual([]);
    }
    expect(
      await opts.settle(
        opts.collector.bootstrap({
          deadlineMs: Date.now() + CPMM_HISTORY_LIMITS.bootstrapDeadlineMs + 1,
        }),
      ),
    ).toMatchObject({ outcome: "OPTIONS_INVALID" });
    expect(() => new CpmmWitnessedHistoryCollector({} as never)).toThrow(/CPMM_HISTORY_INIT/);
  });
});

// C26: optional, read-only local regression against a sealed historical page. Never required:
// data/ is git-ignored, so this is skipped in CI and reported as skipped, never as a pass.
const SEALED_ACTIVITY = path.resolve(
  fileURLToPath(new URL("../../../", import.meta.url)),
  "data/research/cpmm-activity-checks/cpmm-activity-check-02/activity.json",
);
describe("CpmmWitnessedHistory optional local regression", () => {
  it.skipIf(!existsSync(SEALED_ACTIVITY))(
    "C26: a sealed real head page reproduces a bootstrap anchor (local only)",
    () => {
      const sealed = JSON.parse(readFileSync(SEALED_ACTIVITY, "utf8")) as {
        poolAddress: string;
        request: { jsonRpcId: number; rpcParams: unknown[] };
        response: { payload: string; originalSha256: string; state: string };
        recorded: {
          page: { records: { signature: string; slot: number; blockTime: number | null }[] };
        };
      };
      expect(sealed.response.state).toBe("ORIGINAL");
      const body = Buffer.from(sealed.response.payload, "utf8");
      expect(createHash("sha256").update(body).digest("hex")).toBe(sealed.response.originalSha256);
      const binding = { poolAddress: sealed.poolAddress, candidateMint: SYNTHETIC_MINT };
      const requestBody = cpmmBootstrapPageBody(sealed.poolAddress, sealed.request.jsonRpcId);
      expect((JSON.parse(requestBody) as { params: unknown[] }).params).toEqual(
        sealed.request.rpcParams,
      );
      const x = syntheticExchange("BOOTSTRAP_PAGE", 1, requestBody, body.toString("utf8"), {
        requestedIdentity: sealed.poolAddress,
      });
      const head = sealed.recorded.page.records[0]!;
      expect(analyzeCpmmBootstrap(binding, x)).toMatchObject({
        outcome: "BOOTSTRAP_ANCHOR",
        anchor: { signature: head.signature, slot: head.slot, blockTimeSec: head.blockTime },
      });
    },
  );
});

// ---------------------------------------------------------------------------------------------
// Review regressions on 0f58328 (R1-R4): each failed on that baseline before its fix.
// ---------------------------------------------------------------------------------------------

const PAGE_CAP = CPMM_HISTORY_LIMITS.pageMaxResponseBytes;
const CUTOFF_CAP = CPMM_HISTORY_LIMITS.cutoffMaxResponseBytes;
/** Whitespace-pads a COMPLETE response to `size` bytes (still valid JSON), observed count updated. */
const padTo = (x: CpmmHistoryExchange, size: number): CpmmHistoryExchange => {
  const text = x.body!.toString("utf8");
  const body = Buffer.from(text + " ".repeat(size - text.length), "utf8");
  return { ...x, body, observedBodyBytes: body.length };
};
const entryOf = (
  x: CpmmHistoryExchange,
  over: Partial<CpmmHistoryExchange["entry"]>,
): CpmmHistoryExchange => ({ ...x, entry: { ...x.entry, ...over } });
const HAPPY_PATH = () => [...cutoffPair(), pageExchange(12, 3, S_C, MIXED_PAGE)];
const POSITION_DETAIL = ["CUTOFF_SLOT", "CUTOFF_BLOCK_TIME", "PAGE_1", "PAGE_2"] as const;
const replaceAt = (i: number, f: (x: CpmmHistoryExchange) => CpmmHistoryExchange) =>
  HAPPY_PATH().map((x, j) => (j === i ? f(x) : x));
const expectIntegrityFailure = (
  e: CpmmWitnessedHistoryEvidence,
  i: number,
  code: string,
  label: string,
) => {
  expect(e.usable, label).toBe(false);
  if (i < 2) {
    expect(e, label).toMatchObject({
      outcome: "CUTOFF_FAILED",
      cutoffOutcome: "INVALID_SOURCE_CUTOFF",
      detail: `${POSITION_DETAIL[i]}:${code}`,
    });
  } else {
    expect(e, label).toMatchObject({
      outcome: "EXCHANGE_INVALID",
      cutoffOutcome: "CUTOFF_BOUND",
      detail: `${POSITION_DETAIL[i]}:${code}`,
    });
  }
};

describe("CpmmWitnessedHistory review regressions (pure analyzer)", () => {
  it("R2: response accounting is validated against the request-kind cap and the bounded reader before parsing", () => {
    expect(finalOf(HAPPY_PATH()).usable).toBe(true);
    const tampers: [string, (x: CpmmHistoryExchange) => CpmmHistoryExchange][] = [
      ["observedBodyBytes 0 on a nonempty COMPLETE body", (x) => ({ ...x, observedBodyBytes: 0 })],
      ["observedBodyBytes null on COMPLETE", (x) => ({ ...x, observedBodyBytes: null })],
      ["observed count off by one", (x) => ({ ...x, observedBodyBytes: x.body!.length + 1 })],
      ["maxResponseBytes 1", (x) => ({ ...x, maxResponseBytes: 1 })],
      [
        "the other kind cap",
        (x) => ({
          ...x,
          maxResponseBytes:
            x.kind === "CUTOFF_SLOT" || x.kind === "CUTOFF_BLOCK_TIME" ? PAGE_CAP : CUTOFF_CAP,
        }),
      ],
      ["padded beyond the kind cap, observed updated", (x) => padTo(x, x.maxResponseBytes + 1)],
      ["COMPLETE with bodyComplete false", (x) => entryOf(x, { bodyComplete: false })],
      ["COMPLETE with a recorded error", (x) => entryOf(x, { error: "REQUEST_ABORTED" })],
      ["COMPLETE without a status", (x) => entryOf(x, { httpStatus: null })],
      ["PARTIAL_OVERFLOW observed within the cap", (x) => asOverflow(x, x.maxResponseBytes)],
      [
        "PARTIAL_OVERFLOW retaining less than the cap",
        (x) => ({ ...asOverflow(x), body: Buffer.alloc(x.maxResponseBytes - 1, 0x20) }),
      ],
      [
        "PARTIAL_OVERFLOW marked bodyComplete",
        (x) => entryOf(asOverflow(x), { bodyComplete: true }),
      ],
      ["NOT_READ carrying a body", (x) => ({ ...asNotRead(x), body: x.body })],
      ["NOT_READ carrying an observed count", (x) => ({ ...asNotRead(x), observedBodyBytes: 0 })],
      ["NOT_READ without an error", (x) => entryOf(asNotRead(x), { error: null })],
      ["a body that is not a Buffer", (x) => ({ ...x, body: new Uint8Array(x.body!) as never })],
    ];
    for (let i = 0; i < 3; i++) {
      for (const [label, f] of tampers) {
        expectIntegrityFailure(
          finalOf(replaceAt(i, f)),
          i,
          "ACCOUNTING_INVALID",
          `${POSITION_DETAIL[i]}: ${label}`,
        );
      }
    }

    // Bootstrap exchanges are held to the same accounting.
    const boot = bootstrapExchange(1, 1, [anchorRec()]);
    expect(analyzeCpmmBootstrap(SYNTHETIC_BINDING, boot).outcome).toBe("BOOTSTRAP_ANCHOR");
    for (const [label, f] of tampers) {
      expect(analyzeCpmmBootstrap(SYNTHETIC_BINDING, f(boot)), label).toMatchObject({
        outcome: "EXCHANGE_INVALID",
        detail: "ACCOUNTING_INVALID",
        anchor: null,
      });
    }

    // Legitimate controls: a COMPLETE body exactly at the cap, an empty COMPLETE body, a
    // bounded-reader overflow, and unread responses keep their transport classes.
    expect(finalOf(replaceAt(0, (x) => padTo(x, CUTOFF_CAP))).usable).toBe(true);
    expect(finalOf(replaceAt(1, (x) => padTo(x, CUTOFF_CAP))).usable).toBe(true);
    expect(finalOf(replaceAt(2, (x) => padTo(x, PAGE_CAP))).usable).toBe(true);
    expect(analyzeCpmmBootstrap(SYNTHETIC_BINDING, padTo(boot, PAGE_CAP)).outcome).toBe(
      "BOOTSTRAP_ANCHOR",
    );
    const empty = (x: CpmmHistoryExchange) => ({
      ...x,
      body: Buffer.alloc(0),
      observedBodyBytes: 0,
    });
    expect(finalOf(replaceAt(0, empty))).toMatchObject({
      cutoffOutcome: "INVALID_SOURCE_CUTOFF",
      detail: "NOT_JSON",
    });
    for (let i = 0; i < 2; i++) {
      expect(finalOf(replaceAt(i, (x) => asOverflow(x))), `overflow ${i}`).toMatchObject({
        outcome: "CUTOFF_FAILED",
        cutoffOutcome: "CUTOFF_UNAVAILABLE",
        detail: "RESPONSE_LIMIT_EXCEEDED",
      });
      expect(finalOf(replaceAt(i, (x) => asNotRead(x))), `not read ${i}`).toMatchObject({
        cutoffOutcome: "CUTOFF_UNAVAILABLE",
        detail: "TRANSPORT_ERROR",
      });
      expect(
        finalOf(replaceAt(i, (x) => asNotRead(x, "HTTP_429_RECEIVED", 429))),
        `429 ${i}`,
      ).toMatchObject({ cutoffOutcome: "CUTOFF_UNAVAILABLE", detail: "HTTP_ERROR" });
    }
    expect(finalOf(replaceAt(2, (x) => asOverflow(x, PAGE_CAP + 10_000))).outcome).toBe(
      "RESPONSE_LIMIT_EXCEEDED",
    );
    expect(finalOf(replaceAt(2, (x) => asNotRead(x, "REQUEST_ABORTED")))).toMatchObject({
      outcome: "TRANSPORT_ERROR",
      detail: "REQUEST_ABORTED",
    });
    expect(finalOf(replaceAt(2, (x) => asNotRead(x, "RESPONSE_TOO_LARGE", 200))).outcome).toBe(
      "TRANSPORT_ERROR",
    );
    expect(finalOf(replaceAt(2, (x) => entryOf(x, { httpStatus: 500 }))).outcome).toBe(
      "HTTP_ERROR",
    );
    expect(analyzeCpmmBootstrap(SYNTHETIC_BINDING, asOverflow(boot)).outcome).toBe(
      "RESPONSE_LIMIT_EXCEEDED",
    );
    expect(analyzeCpmmBootstrap(SYNTHETIC_BINDING, asNotRead(boot)).outcome).toBe(
      "TRANSPORT_ERROR",
    );
  });

  it("R3: chronology: timestamp ranges, dispatch/completion order, sequential dependencies and pacing", () => {
    const [s0, t0, p0] = HAPPY_PATH() as [
      CpmmHistoryExchange,
      CpmmHistoryExchange,
      CpmmHistoryExchange,
    ];
    const at = (x: CpmmHistoryExchange, dispatchedAtMs: number, completedAtMs: number | null) =>
      entryOf(x, { dispatchedAtMs, completedAtMs });
    // The reviewed reproductions.
    expectIntegrityFailure(
      finalOf([entryOf(s0, { completedAtMs: t0.entry.dispatchedAtMs + 1 }), t0, p0]),
      1,
      "CHRONOLOGY_INVALID",
      "getSlot completed after getBlockTime was dispatched",
    );
    expectIntegrityFailure(
      finalOf([s0, entryOf(t0, { completedAtMs: -1 }), p0]),
      1,
      "CHRONOLOGY_INVALID",
      "getBlockTime completedAtMs -1",
    );
    // Ranges and per-exchange order.
    const own: [string, number, (x: CpmmHistoryExchange) => CpmmHistoryExchange][] = [
      ["negative dispatch", 0, (x) => at(x, -1, 5)],
      ["fractional dispatch", 0, (x) => at(x, 1.5, 200)],
      ["unsafe completion", 0, (x) => at(x, 100, Number.MAX_SAFE_INTEGER + 2)],
      [
        "completion before dispatch",
        0,
        (x) => entryOf(x, { completedAtMs: x.entry.dispatchedAtMs - 1 }),
      ],
      ["not completed", 0, (x) => entryOf(x, { completedAtMs: null })],
      ["block time not completed", 1, (x) => entryOf(x, { completedAtMs: null })],
      [
        "page completion before dispatch",
        2,
        (x) => entryOf(x, { completedAtMs: x.entry.dispatchedAtMs - 1 }),
      ],
      ["page not completed", 2, (x) => entryOf(x, { completedAtMs: null })],
      ["page completion NaN", 2, (x) => entryOf(x, { completedAtMs: Number.NaN })],
    ];
    for (const [label, i, f] of own) {
      expectIntegrityFailure(finalOf(replaceAt(i, f)), i, "CHRONOLOGY_INVALID", label);
    }
    // Increasing sequence numbers alone do not establish chronology: getBlockTime dispatched
    // before getSlot was.
    expectIntegrityFailure(
      finalOf([s0, at(t0, s0.entry.dispatchedAtMs - 3_000, s0.entry.dispatchedAtMs - 2_900), p0]),
      1,
      "CHRONOLOGY_INVALID",
      "dispatched before its predecessor",
    );
    // Pacing between consecutive owned dispatches (MIN_SOLANA_RPC_PACING_MS).
    const tFast = at(t0, s0.entry.dispatchedAtMs + 2_499, s0.entry.dispatchedAtMs + 2_600);
    expectIntegrityFailure(finalOf([s0, tFast, p0]), 1, "PACING_INVALID", "block time pacing");
    const pFast = at(p0, t0.entry.dispatchedAtMs + 2_499, t0.entry.dispatchedAtMs + 2_600);
    expectIntegrityFailure(finalOf([s0, t0, pFast]), 2, "PACING_INVALID", "page pacing");
    // A later page dispatched before the previous page completed.
    const p1 = pageExchange(12, 3, S_C, fullPage(999, 100));
    const p2 = pageExchange(13, 4, S_C, [anchorRec()], fullPage(999, 100).at(-1)!.signature);
    expect(finalOf([s0, t0, p1, p2]).usable).toBe(true);
    expectIntegrityFailure(
      finalOf([s0, t0, entryOf(p1, { completedAtMs: p2.entry.dispatchedAtMs + 1 }), p2]),
      3,
      "CHRONOLOGY_INVALID",
      "page 2 before page 1 completed",
    );
    // The page-before-cutoff rule keeps its own detail.
    expect(
      finalOf([s0, t0, entryOf(p0, { dispatchedAtMs: t0.entry.completedAtMs! - 1 })]),
    ).toMatchObject({ outcome: "CUTOFF_FAILED", detail: "PAGE_DISPATCHED_BEFORE_CUTOFF" });

    // Legitimate equality boundaries: completion equal to dispatch, the next dispatch equal to
    // the previous completion, and spacing exactly the pacing minimum.
    const d = 50_000;
    const eq = finalOf([
      at(s0, d, d + 2_500),
      at(t0, d + 2_500, d + 2_500),
      at(p0, d + 5_000, d + 5_000),
    ]);
    expect(eq.usable).toBe(true);
    expect(eq.cutoff?.retrievedAtMs).toBe(d + 2_500);
    expect(finalOf([at(s0, 0, 0), at(t0, 2_500, 2_600), at(p0, 5_000, 5_100)]).usable).toBe(true);
    // Bootstrap chronology.
    const boot = bootstrapExchange(1, 1, [anchorRec()]);
    for (const f of [
      (x: CpmmHistoryExchange) => entryOf(x, { completedAtMs: -1 }),
      (x: CpmmHistoryExchange) => entryOf(x, { completedAtMs: null }),
      (x: CpmmHistoryExchange) => entryOf(x, { dispatchedAtMs: -5, completedAtMs: 0 }),
    ]) {
      expect(analyzeCpmmBootstrap(SYNTHETIC_BINDING, f(boot))).toMatchObject({
        outcome: "EXCHANGE_INVALID",
        detail: "CHRONOLOGY_INVALID",
        anchor: null,
      });
    }
    expect(
      analyzeCpmmBootstrap(
        SYNTHETIC_BINDING,
        entryOf(boot, { completedAtMs: boot.entry.dispatchedAtMs }),
      ).outcome,
    ).toBe("BOOTSTRAP_ANCHOR");
  });
});

describe("CpmmWitnessedHistory review regressions (collector)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    for (const s of harnessSessions.splice(0)) s.stop("TEST_CLEANUP");
    vi.useRealTimers();
  });

  /** A harness whose clock jumps to `decideAt` when the collector's cleanup clears its timers. */
  const cleanupJump = (decideAt: number, extra: HarnessConfig = {}) => {
    let skew = 0;
    return harness({
      ...extra,
      clock: () => Date.now() + skew,
      timers: {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => {
          skew = decideAt - Date.now();
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        },
      },
    });
  };

  it("R1: the deadline is rechecked at the final decision boundary; cleanup grace never extends success", async () => {
    expect(Date.now()).toBe(1_000_000);
    const h = cleanupJump(1_030_001);
    const r = await h.settle(h.collector.enumerate({ anchor: ANCHOR, deadlineMs: 1_030_000 }));
    expect(h.ownedCalls).toHaveLength(3);
    expect(r.startedAtMs).toBe(1_000_000);
    expect(r.decidedAtMs).toBe(1_030_001);
    expect(r.evidence?.outcome).toBe("ANCHOR_WITNESSED");
    expect(r).toMatchObject({ outcome: "DEADLINE_EXPIRED", failures: ["DEADLINE_EXPIRED"] });
    expect(r.usable).toBe(false);
  });

  it("R1: a decision exactly at the deadline has expired; one just before it has not", async () => {
    const start = Date.now();
    const at = cleanupJump(start + 30_000);
    const r = await at.settle(
      at.collector.enumerate({ anchor: ANCHOR, deadlineMs: start + 30_000 }),
    );
    expect(r).toMatchObject({ outcome: "DEADLINE_EXPIRED", usable: false });
    const start2 = Date.now();
    const before = cleanupJump(start2 + 29_999);
    const ok = await before.settle(
      before.collector.enumerate({ anchor: ANCHOR, deadlineMs: start2 + 30_000 }),
    );
    expect(ok).toMatchObject({ outcome: "ANCHOR_WITNESSED", failures: [], usable: true });
    expect(ok.decidedAtMs).toBe(start2 + 29_999);
    // Bootstrap: the same boundary rule against its own deadline.
    const start3 = Date.now();
    const b = cleanupJump(start3 + 10_001);
    expect(await b.settle(b.collector.bootstrap())).toMatchObject({
      outcome: "DEADLINE_EXPIRED",
      usable: false,
    });
  });

  it("R1: an earlier failure keeps first place when the deadline also passes during cleanup", async () => {
    const start = Date.now();
    const h = cleanupJump(start + 30_001, {
      observe: (e, forward) => (e.entry.seq === 2 ? undefined : forward(e)),
    });
    const r = await h.settle(h.collector.enumerate({ anchor: ANCHOR, deadlineMs: start + 30_000 }));
    expect(r.failures[0]).toBe("EVIDENCE_MISSING");
    expect(r.failures).toContain("DEADLINE_EXPIRED");
    expect(r.outcome).toBe("EVIDENCE_MISSING");
    expect(r.usable).toBe(false);
  });

  it("R4: claimed dispatched exchanges are retained when cancellation prevents success", async () => {
    const c = new AbortController();
    const h = harness({
      observe: (e, forward) => {
        forward(e);
        if (e.entry.seq === 1) c.abort();
      },
    });
    const r = await h.settle(h.collector.enumerate({ anchor: ANCHOR, signal: c.signal }));
    expect(r.outcome).toBe("OPERATOR_CANCELLED");
    expect(r.usable).toBe(false);
    expect(h.fetchFn).toHaveBeenCalledTimes(1);
    expect(h.session.getLedgerSince(0).map((e) => e.seq)).toEqual([1]);
    expect(r.exchanges.map((x) => [x.kind, x.entry.seq, x.bodyState])).toEqual([
      ["CUTOFF_SLOT", 1, "COMPLETE"],
    ]);
    expect(r.exchanges[0]!.requestBody).toBe(cpmmCutoffSlotBody(1));
    expect(r.exchanges[0]!.body?.toString("utf8")).toBe(scalarResponse(1, S_C));
    expect(r.unclaimedDispatches).toEqual([]);
    expect(Object.isFrozen(r.exchanges[0])).toBe(true);
  });

  it("R4: claimed exchanges are retained when the deadline prevents success", async () => {
    const start = Date.now();
    let skew = 0;
    const h = harness({
      clock: () => Date.now() + skew,
      observe: (e, forward) => {
        forward(e);
        if (e.entry.seq === 2) skew = start + 30_000 - Date.now();
      },
    });
    const r = await h.settle(h.collector.enumerate({ anchor: ANCHOR, deadlineMs: start + 30_000 }));
    expect(r).toMatchObject({ outcome: "DEADLINE_EXPIRED", usable: false });
    expect(h.ownedCalls).toHaveLength(2);
    expect(r.exchanges.map((x) => [x.kind, x.entry.seq])).toEqual([
      ["CUTOFF_SLOT", 1],
      ["CUTOFF_BLOCK_TIME", 2],
    ]);
    expect(r.unclaimedDispatches).toEqual([]);
  });

  it("R4: dispatched but unclaimed or unsettled evidence is explicit, never silently dropped or duplicated", async () => {
    // Evidence never forwarded, then cancellation: the dispatch is listed as not claimed.
    const c = new AbortController();
    const h = harness({
      observe: (e) => {
        if (e.entry.seq === 1) c.abort();
      },
    });
    const r = await h.settle(h.collector.enumerate({ anchor: ANCHOR, signal: c.signal }));
    expect(r.failures).toEqual(["OPERATOR_CANCELLED", "EVIDENCE_MISSING"]);
    expect(r.exchanges).toEqual([]);
    expect(r.unclaimedDispatches).toEqual([
      {
        kind: "CUTOFF_SLOT",
        seq: 1,
        jsonRpcId: 1,
        dispatchedAtMs: h.session.getLedgerSince(0)[0]!.dispatchedAtMs,
        reason: "EVIDENCE_NOT_CLAIMED",
      },
    ]);
    expect(r.usable).toBe(false);

    // Duplicated evidence: the first claim is retained once; the issue is explicit.
    const dup = harness({
      observe: (e, forward) => {
        forward(e);
        if (e.entry.seq === 1) forward(e);
      },
    });
    const d = await dup.settle(dup.collector.enumerate({ anchor: ANCHOR }));
    expect(d.failures[0]).toBe("EVIDENCE_DUPLICATED");
    expect(d.exchanges.map((x) => x.entry.seq)).toEqual([1]);
    expect(d.unclaimedDispatches).toEqual([]);

    // A forged claim (body mismatch): nothing is claimed and the claim issue is the reason.
    const forged = harness({
      observe: (e, forward) =>
        forward(e.entry.seq === 1 ? { ...e, requestBody: cpmmCutoffSlotBody(99) } : e),
    });
    const f = await forged.settle(forged.collector.enumerate({ anchor: ANCHOR }));
    expect(f.failures[0]).toBe("EVIDENCE_BODY_MISMATCH");
    expect(f.exchanges).toEqual([]);
    expect(f.unclaimedDispatches.map((u) => [u.seq, u.reason])).toEqual([
      [1, "EVIDENCE_BODY_MISMATCH"],
    ]);

    // A completed run retains every owned exchange exactly once, in dispatch order.
    const ok = harness();
    const o = await ok.settle(ok.collector.enumerate({ anchor: ANCHOR }));
    expect(o.usable).toBe(true);
    expect(o.exchanges.map((x) => x.entry.seq)).toEqual([1, 2, 3]);
    expect(o.unclaimedDispatches).toEqual([]);

    // Genuinely unsettled: the dispatch never settled before the bounded decision.
    class HangingSession extends PaperRequestSession {
      override dispatch(req: PaperRequestDispatch) {
        return new Promise<never>(() => {
          req.onDispatched?.({
            seq: 1,
            lane: "SOLANA_RPC",
            owner: "FLOW",
            purpose: req.purpose,
            requestedIdentity: req.requestedIdentity,
            jsonRpcId: req.jsonRpcId ?? null,
            dispatchedAtMs: Date.now(),
            completedAtMs: null,
            httpStatus: null,
            bodyComplete: false,
            error: null,
          });
        });
      }
    }
    const hung = harness({ SessionClass: HangingSession });
    const t0 = Date.now();
    const u = await hung.settle(hung.collector.bootstrap(), 20_000);
    expect(u.failures[0]).toBe("CLEANUP_UNSETTLED");
    expect(u.exchanges).toEqual([]);
    expect(u.unclaimedDispatches).toEqual([
      { kind: "BOOTSTRAP_PAGE", seq: 1, jsonRpcId: 1, dispatchedAtMs: t0, reason: "NOT_SETTLED" },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Review regression on eee53cf (R5): a session stopped by another owner prevents success.
// ---------------------------------------------------------------------------------------------

describe("CpmmWitnessedHistory review regressions (session state at the decision)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    for (const s of harnessSessions.splice(0)) s.stop("TEST_CLEANUP");
    vi.useRealTimers();
  });

  const OTHER = "OTHER_OWNER_STOPPED";
  const seqKinds = (r: { exchanges: readonly CpmmHistoryExchange[] }) =>
    r.exchanges.map((x) => [x.kind, x.entry.seq]);
  const ALL_THREE = [
    ["CUTOFF_SLOT", 1],
    ["CUTOFF_BLOCK_TIME", 2],
    ["PAGE", 3],
  ];

  it("R5: another observer stopping the session from the final page response prevents success", async () => {
    const ref: { session: PaperRequestSession | null } = { session: null };
    const c = new AbortController();
    const h = harness({
      observe: (e, forward) => {
        forward(e);
        if (e.entry.purpose === CPMM_HISTORY_PURPOSES.PAGE) ref.session!.stop(OTHER);
      },
    });
    ref.session = h.session;
    const start = Date.now();
    const r = await h.settle(
      h.collector.enumerate({ anchor: ANCHOR, signal: c.signal, deadlineMs: start + 30_000 }),
    );
    expect(c.signal.aborted).toBe(false);
    expect(r.decidedAtMs!).toBeLessThan(start + 30_000);
    expect(r.evidence?.outcome).toBe("ANCHOR_WITNESSED");
    expect(r).toMatchObject({ outcome: "SESSION_STOPPED", failures: ["SESSION_STOPPED"] });
    expect(r.usable).toBe(false);
    expect(seqKinds(r)).toEqual(ALL_THREE);
    expect(r.unclaimedDispatches).toEqual([]);
    expect(h.session.getStopReason()).toBe(OTHER);
    expect(h.ownedCalls).toHaveLength(3);
  });

  it("R5: a stop during cleanup or during the final clock read prevents success", async () => {
    // During cleanup: another owner stops the session while the collector clears its timers.
    const ref: { session: PaperRequestSession | null } = { session: null };
    const cleanup = harness({
      timers: {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => {
          ref.session!.stop(OTHER);
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        },
      },
    });
    ref.session = cleanup.session;
    const a = await cleanup.settle(cleanup.collector.enumerate({ anchor: ANCHOR }));
    expect(a).toMatchObject({ outcome: "SESSION_STOPPED", failures: ["SESSION_STOPPED"] });
    expect(a.usable).toBe(false);
    expect(seqKinds(a)).toEqual(ALL_THREE);
    expect(cleanup.session.getStopReason()).toBe(OTHER);

    // During the final guarded clock read (armed once cleanup starts).
    let armed = false;
    class StopOnReadSession extends PaperRequestSession {
      override now(): number {
        const v = super.now();
        if (armed) this.stop(OTHER);
        return v;
      }
    }
    const read = harness({
      SessionClass: StopOnReadSession,
      timers: {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => {
          armed = true;
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        },
      },
    });
    const b = await read.settle(read.collector.enumerate({ anchor: ANCHOR }));
    expect(b).toMatchObject({ outcome: "SESSION_STOPPED", failures: ["SESSION_STOPPED"] });
    expect(b.usable).toBe(false);
    expect(b.evidence?.outcome).toBe("ANCHOR_WITNESSED");
    expect(seqKinds(b)).toEqual(ALL_THREE);
    expect(read.session.getStopReason()).toBe(OTHER);

    // A session-state accessor that throws at the decision counts as not open.
    let throwing = false;
    class ThrowingStateSession extends PaperRequestSession {
      override isOpen(): boolean {
        if (throwing) throw new Error("state unavailable");
        return super.isOpen();
      }
    }
    const thrown = harness({
      SessionClass: ThrowingStateSession,
      timers: {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (handle) => {
          throwing = true;
          clearTimeout(handle as ReturnType<typeof setTimeout>);
        },
      },
    });
    const t = await thrown.settle(thrown.collector.enumerate({ anchor: ANCHOR }));
    throwing = false;
    expect(t).toMatchObject({ outcome: "SESSION_STOPPED", usable: false });
    expect(seqKinds(t)).toEqual(ALL_THREE);

    // The bootstrap is held to the same rule.
    const bref: { session: PaperRequestSession | null } = { session: null };
    const boot = harness({
      observe: (e, forward) => {
        forward(e);
        bref.session!.stop(OTHER);
      },
    });
    bref.session = boot.session;
    const br = await boot.settle(boot.collector.bootstrap());
    expect(br).toMatchObject({ outcome: "SESSION_STOPPED", usable: false });
    expect(br.bootstrap?.outcome).toBe("BOOTSTRAP_ANCHOR");
    expect(br.exchanges.map((x) => x.entry.seq)).toEqual([1]);
  });

  it("R5: controls: an open session still succeeds and the collector never stops it; an earlier failure keeps first place", async () => {
    const ok = harness();
    const o = await ok.settle(ok.collector.enumerate({ anchor: ANCHOR }));
    expect(o).toMatchObject({ outcome: "ANCHOR_WITNESSED", failures: [], usable: true });
    expect(ok.session.isOpen()).toBe(true);
    expect(ok.session.getStopReason()).toBeNull();
    // Failed operations do not stop the shared session either (cleanup stays owned-only).
    const c = new AbortController();
    const cancelled = harness({
      observe: (e, forward) => {
        forward(e);
        if (e.entry.seq === 1) c.abort();
      },
    });
    const x = await cancelled.settle(
      cancelled.collector.enumerate({ anchor: ANCHOR, signal: c.signal }),
    );
    expect(x.outcome).toBe("OPERATOR_CANCELLED");
    expect(cancelled.session.isOpen()).toBe(true);

    // Already stopped before the operation: a refusal that sends nothing reports only its own
    // reason; an operation that runs reports SESSION_STOPPED once and sends nothing.
    const pre = harness();
    pre.session.stop(OTHER);
    expect(
      await pre.settle(pre.collector.enumerate({ anchor: ANCHOR, deadlineMs: Date.now() })),
    ).toMatchObject({ outcome: "OPTIONS_INVALID", failures: ["OPTIONS_INVALID"] });
    const pre2 = harness();
    pre2.session.stop(OTHER);
    const p2 = await pre2.settle(pre2.collector.enumerate({ anchor: ANCHOR }));
    expect(p2).toMatchObject({ outcome: "SESSION_STOPPED", failures: ["SESSION_STOPPED"] });
    expect(p2.exchanges).toEqual([]);
    expect(pre2.ownedCalls).toEqual([]);

    // Earlier failure (seq 2 evidence never forwarded), then a stop from the page observer.
    const ref: { session: PaperRequestSession | null } = { session: null };
    const h = harness({
      observe: (e, forward) => {
        if (e.entry.seq !== 2) forward(e);
        if (e.entry.purpose === CPMM_HISTORY_PURPOSES.CUTOFF_BLOCK_TIME) ref.session!.stop(OTHER);
      },
    });
    ref.session = h.session;
    const r = await h.settle(h.collector.enumerate({ anchor: ANCHOR }));
    expect(r.failures[0]).toBe("EVIDENCE_MISSING");
    expect(r.failures).toContain("SESSION_STOPPED");
    expect(r.outcome).toBe("EVIDENCE_MISSING");
    expect(r.usable).toBe(false);
    expect(seqKinds(r)).toEqual([["CUTOFF_SLOT", 1]]);
    expect(r.unclaimedDispatches.map((u) => [u.seq, u.reason])).toEqual([
      [2, "EVIDENCE_NOT_CLAIMED"],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Slice 2 stage 0: collector metadata (inputs, request records, ledger snapshot, decision state)
// ---------------------------------------------------------------------------------------------

describe("CpmmWitnessedHistory stage 0 metadata", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date", "setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    for (const s of harnessSessions.splice(0)) s.stop("TEST_CLEANUP");
    vi.useRealTimers();
  });

  const LEDGER_KEYS = [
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
  ];
  const BINDING = {
    poolAddress: SYNTHETIC_BINDING.poolAddress,
    candidateMint: SYNTHETIC_BINDING.candidateMint,
  };
  const CAP = {
    BOOTSTRAP_PAGE: CPMM_HISTORY_LIMITS.pageMaxResponseBytes,
    PAGE: CPMM_HISTORY_LIMITS.pageMaxResponseBytes,
    CUTOFF_SLOT: CPMM_HISTORY_LIMITS.cutoffMaxResponseBytes,
    CUTOFF_BLOCK_TIME: CPMM_HISTORY_LIMITS.cutoffMaxResponseBytes,
  } as const;
  const hang = (_body: string, signal: AbortSignal) =>
    new Promise<Response>((_, reject) =>
      signal.addEventListener("abort", () => reject(new Error("aborted"))),
    );
  /** Counts the collector-relevant session reads. */
  class CountingSession extends PaperRequestSession {
    readonly reads = { isOpen: 0, getLedgerSince: 0, getLedgerLength: 0 };
    override isOpen(): boolean {
      this.reads.isOpen++;
      return super.isOpen();
    }
    override getLedgerSince(start: number): readonly PaperRequestLedgerEntry[] {
      this.reads.getLedgerSince++;
      return super.getLedgerSince(start);
    }
    override getLedgerLength(): number {
      this.reads.getLedgerLength++;
      return super.getLedgerLength();
    }
  }
  const deepFrozen = (v: unknown): boolean => {
    if (v === null || typeof v !== "object" || Buffer.isBuffer(v)) return true;
    return Object.isFrozen(v) && Object.values(v).every(deepFrozen);
  };
  const expectMetadataFrozen = (r: CpmmHistoryOperationResult) => {
    expect(deepFrozen(r.inputs)).toBe(true);
    expect(deepFrozen(r.requests)).toBe(true);
    expect(deepFrozen(r.ledger)).toBe(true);
  };

  it("S01: success: inputs, request records, ledger snapshot and the sampled session state", async () => {
    const h = harness({ SessionClass: CountingSession });
    const session = h.session as CountingSession;
    const b = await h.settle(h.collector.bootstrap());
    expect(b.outcome).toBe("BOOTSTRAP_ANCHOR");
    expect(b.inputs).toEqual({
      binding: BINDING,
      acquisitionContextSlot: null,
      anchor: null,
      anchorStatus: "NOT_APPLICABLE",
      deadlineMs: b.startedAtMs! + CPMM_HISTORY_LIMITS.bootstrapDeadlineMs,
      deadlineSupplied: false,
      signalSupplied: false,
    });
    const bEntry = b.exchanges[0]!.entry;
    expect(b.requests).toEqual([
      {
        kind: "BOOTSTRAP_PAGE",
        jsonRpcId: 1,
        createdAtMs: b.startedAtMs,
        timeoutMs: CPMM_HISTORY_LIMITS.requestTimeoutMs,
        maxResponseBytes: CAP.BOOTSTRAP_PAGE,
        dispatchedSeq: bEntry.seq,
        disposition: "CLAIMED",
        detail: null,
        stickyRefusal: null,
      },
    ]);
    expect(b.ledger).toEqual({ startLength: 0, endLength: 1, entries: [bEntry] });
    expect(b.sessionOpenAtDecision).toBe(true);
    expectMetadataFrozen(b);

    // Unrelated work between the operations sits outside the enumeration's window.
    await h.settle(h.foreign("OTHER_OWNER_BETWEEN"));
    const anchor = { ...b.bootstrap!.anchor! };
    const options = {
      anchor,
      signal: new AbortController().signal,
      deadlineMs: Date.now() + CPMM_HISTORY_LIMITS.enumerationDeadlineMs,
    };
    const before = { ...session.reads };
    const e = await h.settle(h.collector.enumerate(options));
    const after = { ...session.reads };
    expect(e).toMatchObject({ outcome: "ANCHOR_WITNESSED", usable: true, failures: [] });
    // Exactly one ledger-length read, one ledger read and one state read per operation.
    expect([
      after.getLedgerLength - before.getLedgerLength,
      after.getLedgerSince - before.getLedgerSince,
      after.isOpen - before.isOpen,
    ]).toEqual([1, 1, 1]);
    expect(e.inputs).toEqual({
      binding: BINDING,
      acquisitionContextSlot: ACQ_SLOT,
      anchor: BOOTSTRAP_ANCHOR_OF(1),
      anchorStatus: "VALID",
      deadlineMs: options.deadlineMs,
      deadlineSupplied: true,
      signalSupplied: true,
    });
    // The collector's own copy is consumed and returned; caller-owned objects are never frozen.
    expect(e.inputs!.anchor).not.toBe(anchor);
    expect(e.evidence!.anchor.claim).toBe(e.inputs!.anchor);
    expect(Object.isFrozen(anchor)).toBe(false);
    expect(Object.isFrozen(options)).toBe(false);
    expect(e.requests.map((q) => [q.kind, q.jsonRpcId, q.dispatchedSeq, q.disposition])).toEqual([
      ["CUTOFF_SLOT", 2, 3, "CLAIMED"],
      ["CUTOFF_BLOCK_TIME", 3, 4, "CLAIMED"],
      ["PAGE", 4, 5, "CLAIMED"],
    ]);
    e.requests.forEach((q, i) => {
      const x = e.exchanges[i]!;
      expect(q.maxResponseBytes).toBe(CAP[q.kind]);
      expect(q.maxResponseBytes).toBe(x.maxResponseBytes);
      expect(q.timeoutMs).toBe(
        Math.min(CPMM_HISTORY_LIMITS.requestTimeoutMs, options.deadlineMs - q.createdAtMs),
      );
      expect(q.createdAtMs).toBeLessThanOrEqual(x.entry.dispatchedAtMs);
      if (i > 0)
        expect(q.createdAtMs).toBeGreaterThanOrEqual(e.exchanges[i - 1]!.entry.completedAtMs!);
      expect([q.detail, q.stickyRefusal]).toEqual([null, null]);
    });
    expect(e.ledger!.startLength).toBe(2);
    expect(e.ledger!.endLength).toBe(5);
    expect(e.ledger!.entries).toEqual(e.exchanges.map((x) => x.entry));
    for (const entry of e.ledger!.entries) expect(Object.keys(entry)).toEqual(LEDGER_KEYS);
    expect(e.sessionOpenAtDecision).toBe(true);
    expectMetadataFrozen(e);

    // Later unrelated work changes neither snapshot.
    const snapshot = JSON.stringify([b, e]);
    await h.settle(h.foreign("OTHER_OWNER_AFTER"));
    expect(h.session.getLedgerLength()).toBe(6);
    expect(JSON.stringify([b, e])).toBe(snapshot);
  });

  it("S02: unrelated entries inside the window are kept with exactly the ledger fields; no URL is recorded", async () => {
    const h = harness();
    const run = h.collector.enumerate({ anchor: ANCHOR });
    const foreign = h.foreign("OTHER_OWNER_DURING");
    const r = await h.settle(run);
    await foreign;
    expect(r).toMatchObject({ outcome: "ANCHOR_WITNESSED", usable: true });
    expect(r.ledger!.entries.map((x) => [x.seq, x.purpose])).toEqual([
      [1, CPMM_HISTORY_PURPOSES.CUTOFF_SLOT],
      [2, "OTHER_OWNER_DURING"],
      [3, CPMM_HISTORY_PURPOSES.CUTOFF_BLOCK_TIME],
      [4, CPMM_HISTORY_PURPOSES.PAGE],
    ]);
    expect(r.ledger).toMatchObject({ startLength: 0, endLength: 4 });
    expect(r.ledger!.entries).toEqual(h.session.getLedgerSince(0));
    for (const entry of r.ledger!.entries) expect(Object.keys(entry)).toEqual(LEDGER_KEYS);
    expect(r.requests.map((q) => q.dispatchedSeq)).toEqual([1, 3, 4]);
    const json = JSON.stringify(r);
    expect(json).not.toContain(SYNTHETIC_RPC_URL);
    expect(json).not.toContain(FOREIGN_URL);
  });

  it("S03: preflight failures record nothing they did not establish", async () => {
    // Invalid options: no effective deadline, the anchor never consumed, nothing sent or sampled.
    const opts = harness();
    const o = await opts.settle(
      opts.collector.enumerate({ anchor: ANCHOR, deadlineMs: Date.now() + 30_001 }),
    );
    expect(o.failures).toEqual(["OPTIONS_INVALID"]);
    expect(o.inputs).toEqual({
      binding: BINDING,
      acquisitionContextSlot: ACQ_SLOT,
      anchor: null,
      anchorStatus: "NOT_CONSUMED",
      deadlineMs: null,
      deadlineSupplied: true,
      signalSupplied: false,
    });
    expect(o.requests).toEqual([]);
    expect(o.ledger).toEqual({ startLength: 0, endLength: 0, entries: [] });
    expect(o.sessionOpenAtDecision).toBeNull();
    expectMetadataFrozen(o);

    // A start clock failure: no deadline is established.
    class FirstReadThrows extends PaperRequestSession {
      #reads = 0;
      override now(): number {
        if (++this.#reads === 1) throw new Error("clock");
        return super.now();
      }
    }
    const clock = harness({ SessionClass: FirstReadThrows });
    const c = await clock.settle(clock.collector.bootstrap());
    expect(c.failures[0]).toBe("CLOCK_FAILURE");
    expect(c.inputs).toMatchObject({ deadlineMs: null, deadlineSupplied: false });
    expect([c.requests, c.sessionOpenAtDecision]).toEqual([[], null]);

    // A refused binding: no binding is reported as established.
    const bad = harness({ pool: syntheticPoolContext({ ok: false }) });
    const br = await bad.settle(bad.collector.enumerate({ anchor: ANCHOR }));
    expect(br.outcome).toBe("POOL_BINDING_REFUSED");
    expect(br.inputs).toMatchObject({
      binding: null,
      anchor: null,
      anchorStatus: "NOT_CONSUMED",
      deadlineMs: br.startedAtMs! + CPMM_HISTORY_LIMITS.enumerationDeadlineMs,
    });
    expect([br.requests, br.sessionOpenAtDecision]).toEqual([[], null]);

    // Cancelled before the start: the signal was supplied, nothing consumed.
    const pre = harness();
    const ac = new AbortController();
    ac.abort();
    const pr = await pre.settle(pre.collector.enumerate({ anchor: ANCHOR, signal: ac.signal }));
    expect(pr.outcome).toBe("OPERATOR_CANCELLED");
    expect(pr.inputs).toMatchObject({ signalSupplied: true, anchorStatus: "NOT_CONSUMED" });
    expect(pr.sessionOpenAtDecision).toBeNull();
  });

  it("S04: invalid anchor claims are consumed as copies, reported INVALID and never frozen", async () => {
    const cases: [string, unknown][] = [
      ["negative slot", { ...ANCHOR, slot: -1 }],
      ["unknown source", { ...ANCHOR, source: "SOMEWHERE" }],
      ["object-valued time", { ...ANCHOR, blockTimeSec: { nested: true } }],
      ["not a record", "anchor"],
    ];
    for (const [label, claim] of cases) {
      const h = harness();
      const r = await h.settle(h.collector.enumerate({ anchor: claim as CpmmAnchorClaim }));
      expect(r.outcome, label).toBe("ANCHOR_INVALID");
      expect(r.inputs, label).toMatchObject({ anchor: null, anchorStatus: "INVALID" });
      expect(r.requests, label).toEqual([]);
      expect(r.sessionOpenAtDecision, label).toBe(true);
      if (typeof claim === "object" && claim !== null) {
        expect(Object.isFrozen(claim), label).toBe(false);
        expect(
          Object.values(claim).some(
            (v) => typeof v === "object" && v !== null && Object.isFrozen(v),
          ),
          label,
        ).toBe(false);
        expect(r.evidence!.anchor.claim, label).not.toBe(claim);
        // No caller-owned object is retained: changing the caller's objects changes nothing.
        const snapshot = JSON.stringify(r);
        for (const v of Object.values(claim)) {
          if (typeof v === "object" && v !== null)
            (v as Record<string, unknown>).nested = "changed";
        }
        (claim as Record<string, unknown>).slot = 12_345;
        expect(JSON.stringify(r), label).toBe(snapshot);
      } else {
        expect(r.evidence!.anchor.claim, label).toBeNull();
      }
      expect(h.ownedCalls, label).toEqual([]);
    }
  });

  it("S05: a caller changing its anchor object after the start changes nothing the operation consumed", async () => {
    const h = harness();
    const anchor = { ...ANCHOR };
    const run = h.collector.enumerate({ anchor });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.ownedCalls).toHaveLength(1);
    anchor.slot = ANCHOR_SLOT + 1;
    anchor.signature = SIG(1);
    const r = await h.settle(run);
    expect(r).toMatchObject({ outcome: "ANCHOR_WITNESSED", usable: true });
    expect(r.inputs!.anchor).toEqual(ANCHOR);
    expect(r.evidence!.anchor.claim).toEqual(ANCHOR);
    expect(Object.isFrozen(anchor)).toBe(false);
  });

  it("S06: interrupted operations: session stop, a decline the session reported, deadline and unsettled dispatch", async () => {
    // Another owner stops the session after the first exchange: the next request is declined by
    // the session itself (observed), and the decision samples a non-open session.
    const ref: { session: PaperRequestSession | null } = { session: null };
    const stopped = harness({
      observe: (e, forward) => {
        forward(e);
        if (e.entry.purpose === CPMM_HISTORY_PURPOSES.CUTOFF_SLOT) ref.session!.stop("OTHER");
      },
    });
    ref.session = stopped.session;
    const s = await stopped.settle(stopped.collector.enumerate({ anchor: ANCHOR }));
    expect(s.failures[0]).toBe("SESSION_STOPPED");
    expect(s.requests.map((q) => [q.kind, q.dispatchedSeq, q.disposition, q.detail])).toEqual([
      ["CUTOFF_SLOT", 1, "CLAIMED", null],
      ["CUTOFF_BLOCK_TIME", null, "DECLINED", "REQUEST_SESSION_STOPPED"],
    ]);
    expect(s.requests[1]!.stickyRefusal).toBeNull();
    expect(s.sessionOpenAtDecision).toBe(false);
    expect(s.ledger!.entries.map((x) => x.seq)).toEqual([1]);

    // A deadline in flight: the request's timeout is bounded by the supplied deadline.
    const d = harness({ respond: hang });
    const start = Date.now();
    const dr = await d.settle(d.collector.bootstrap({ deadlineMs: start + 4_000 }), 20_000);
    expect(dr.outcome).toBe("DEADLINE_EXPIRED");
    expect(dr.inputs).toMatchObject({ deadlineMs: start + 4_000, deadlineSupplied: true });
    expect(dr.requests).toEqual([
      expect.objectContaining({
        createdAtMs: start,
        timeoutMs: 4_000,
        dispatchedSeq: 1,
        disposition: "CLAIMED",
      }),
    ]);
    expect(dr.ledger!.entries.map((x) => [x.seq, x.completedAtMs !== null])).toEqual([[1, true]]);

    // A dispatch that never settles: UNCLAIMED NOT_SETTLED, and its late settlement changes nothing.
    let release!: (x: unknown) => void;
    class HangingSession extends PaperRequestSession {
      override dispatch(req: PaperRequestDispatch) {
        return new Promise<never>((resolve) => {
          release = (x) => resolve(x as never);
          req.onDispatched?.({
            seq: 1,
            lane: "SOLANA_RPC",
            owner: "FLOW",
            purpose: req.purpose,
            requestedIdentity: req.requestedIdentity,
            jsonRpcId: req.jsonRpcId ?? null,
            dispatchedAtMs: Date.now(),
            completedAtMs: null,
            httpStatus: null,
            bodyComplete: false,
            error: null,
          });
        });
      }
    }
    const u = harness({ SessionClass: HangingSession });
    const ur = await u.settle(u.collector.bootstrap(), 20_000);
    expect(ur.failures[0]).toBe("CLEANUP_UNSETTLED");
    expect(ur.requests.map((q) => [q.dispatchedSeq, q.disposition, q.detail])).toEqual([
      [1, "UNCLAIMED", "NOT_SETTLED"],
    ]);
    expect(ur.requests[0]!.detail).toBe(ur.unclaimedDispatches[0]!.reason);
    const snapshot = JSON.stringify(ur);
    release({ dispatched: false, ok: false, bodyComplete: false, error: "LATE" });
    await vi.advanceTimersByTimeAsync(10);
    expect(JSON.stringify(ur)).toBe(snapshot);
    expectMetadataFrozen(ur);
  });

  it("S07: a queued request with a sticky refusal is PENDING, not DECLINED, and the later decline changes nothing", async () => {
    for (const how of ["cancel", "deadline"] as const) {
      let finishForeign!: () => void;
      const h = harness({
        foreign: () =>
          new Promise<Response>((resolve) => (finishForeign = () => resolve(new Response("{}")))),
      });
      const foreign = h.foreign("OTHER_OWNER_SLOW");
      await vi.advanceTimersByTimeAsync(10);
      const start = Date.now();
      const ac = new AbortController();
      const run = h.collector.enumerate({
        anchor: ANCHOR,
        signal: ac.signal,
        deadlineMs: start + 5_000,
      });
      await vi.advanceTimersByTimeAsync(100);
      if (how === "cancel") ac.abort();
      const r = await h.settle(run, 6_000);
      expect(r.failures[0], how).toBe(how === "cancel" ? "OPERATOR_CANCELLED" : "DEADLINE_EXPIRED");
      expect(r.requests, how).toEqual([
        {
          kind: "CUTOFF_SLOT",
          jsonRpcId: 1,
          createdAtMs: start,
          timeoutMs: 5_000,
          maxResponseBytes: CAP.CUTOFF_SLOT,
          dispatchedSeq: null,
          disposition: "PENDING",
          detail: null,
          stickyRefusal:
            how === "cancel" ? "CPMM_HISTORY_OPERATOR_CANCELLED" : "CPMM_HISTORY_DEADLINE_EXPIRED",
        },
      ]);
      expect(r.unclaimedDispatches, how).toEqual([]);
      // The unrelated in-flight request predates the window; no owned entry was ever added.
      expect(r.ledger, how).toMatchObject({ startLength: 1, endLength: 1, entries: [] });
      const snapshot = JSON.stringify(r);
      finishForeign();
      expect((await foreign).ok, how).toBe(true);
      await vi.advanceTimersByTimeAsync(30_000);
      // The session declined the queued request only after the decision; the result is unchanged.
      expect(Object.keys(h.session.getStatus().refusalsByReason), how).toContain(
        r.requests[0]!.stickyRefusal,
      );
      expect(h.ownedCalls, how).toEqual([]);
      expect(JSON.stringify(r), how).toBe(snapshot);
      expectMetadataFrozen(r);
    }

    // The window includes unrelated work started before the operation but completing after it.
    let finish!: () => void;
    const w = harness({
      foreign: () =>
        new Promise<Response>((resolve) => (finish = () => resolve(new Response("{}")))),
    });
    const wRun = w.collector.enumerate({ anchor: ANCHOR, deadlineMs: Date.now() + 5_000 });
    const wForeign = w.foreign("OTHER_OWNER_SLOW");
    const wr = await w.settle(wRun, 6_000);
    expect(wr.ledger!.entries.map((x) => [x.purpose, x.completedAtMs === null])).toContainEqual([
      "OTHER_OWNER_SLOW",
      true,
    ]);
    const wSnap = JSON.stringify(wr);
    finish();
    await wForeign;
    expect(w.session.getLedgerSince(0).every((x) => x.completedAtMs !== null)).toBe(true);
    expect(JSON.stringify(wr)).toBe(wSnap);
  });

  it("S08: a decline observed during the pacing wait is DECLINED with the session's code", async () => {
    const h = harness();
    const ac = new AbortController();
    const run = h.collector.enumerate({ anchor: ANCHOR, signal: ac.signal });
    await vi.advanceTimersByTimeAsync(100);
    expect(h.ownedCalls).toHaveLength(1);
    ac.abort(); // the second request is waiting for lane pacing
    const r = await h.settle(run);
    expect(r.failures[0]).toBe("OPERATOR_CANCELLED");
    expect(
      r.requests.map((q) => [q.kind, q.dispatchedSeq, q.disposition, q.detail, q.stickyRefusal]),
    ).toEqual([
      ["CUTOFF_SLOT", 1, "CLAIMED", null, null],
      [
        "CUTOFF_BLOCK_TIME",
        null,
        "DECLINED",
        "CPMM_HISTORY_OPERATOR_CANCELLED",
        "CPMM_HISTORY_OPERATOR_CANCELLED",
      ],
    ]);
    expect(h.ownedCalls).toHaveLength(1);
  });

  it("S09: usage refusals consumed nothing and record no metadata", async () => {
    const h = harness();
    const run = h.collector.enumerate({ anchor: ANCHOR });
    const refusals = [h.collector.bootstrap(), h.collector.enumerate({ anchor: ANCHOR })];
    const done = await h.settle(run);
    refusals.push(h.collector.enumerate({ anchor: ANCHOR }), h.collector.bootstrap());
    const results = await Promise.all(refusals);
    expect(results.map((x) => x.outcome)).toEqual([
      "OPERATION_IN_PROGRESS",
      "OPERATION_IN_PROGRESS",
      "ALREADY_STARTED",
      "BOOTSTRAP_AFTER_ENUMERATION",
    ]);
    for (const x of results) {
      expect(x).toMatchObject({
        inputs: null,
        requests: [],
        ledger: null,
        sessionOpenAtDecision: null,
      });
      expectMetadataFrozen(x);
    }
    // The refusals consumed no JSON-RPC id.
    expect(done.requests.map((q) => q.jsonRpcId)).toEqual([1, 2, 3]);
  });

  it("S10: the integrity and response-cap helpers are exported unchanged", () => {
    expect(cpmmHistoryResponseCap("BOOTSTRAP_PAGE")).toBe(CPMM_HISTORY_LIMITS.pageMaxResponseBytes);
    expect(cpmmHistoryResponseCap("PAGE")).toBe(CPMM_HISTORY_LIMITS.pageMaxResponseBytes);
    expect(cpmmHistoryResponseCap("CUTOFF_SLOT")).toBe(CPMM_HISTORY_LIMITS.cutoffMaxResponseBytes);
    expect(cpmmHistoryResponseCap("CUTOFF_BLOCK_TIME")).toBe(
      CPMM_HISTORY_LIMITS.cutoffMaxResponseBytes,
    );
    const [s, t] = cutoffPair() as [CpmmHistoryExchange, CpmmHistoryExchange];
    const p = pageExchange(12, 3, S_C, MIXED_PAGE);
    expect(cpmmHistoryExchangeIntegrity(s, null)).toBeNull();
    expect(cpmmHistoryExchangeIntegrity(t, s)).toBeNull();
    expect(cpmmHistoryExchangeIntegrity(p, t)).toBeNull();
    expect(cpmmHistoryExchangeIntegrity(withExchange(s, { maxResponseBytes: 1 }), null)).toBe(
      "ACCOUNTING_INVALID",
    );
    expect(
      cpmmHistoryExchangeIntegrity(
        withExchange(t, { entry: { ...t.entry, completedAtMs: t.entry.dispatchedAtMs - 1 } }),
        s,
      ),
    ).toBe("CHRONOLOGY_INVALID");
    const close = withExchange(s, {
      entry: {
        ...s.entry,
        dispatchedAtMs: t.entry.dispatchedAtMs - 1,
        completedAtMs: t.entry.dispatchedAtMs - 1,
      },
    });
    expect(cpmmHistoryExchangeIntegrity(t, close)).toBe("PACING_INVALID");
    // The same rule the analyzer applies: the analyzer refuses exactly what the helper refuses.
    expect(finalOf([withExchange(s, { maxResponseBytes: 1 }), t])).toMatchObject({
      outcome: "CUTOFF_FAILED",
      detail: "CUTOFF_SLOT:ACCOUNTING_INVALID",
    });
  });
});
