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
  cpmmHistoryPageBody,
  evaluateCpmmHistoryWindow,
  toCpmmAccountingCutoff,
  toSourceCutoffEvidence,
  validateCpmmHistoryBinding,
  type CpmmAnchorClaim,
  type CpmmHistoryExchange,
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
    const overflow = { bodyState: "PARTIAL_OVERFLOW" as const };
    const notRead = { bodyState: "NOT_READ" as const, body: null, observedBodyBytes: null };
    expect(finalOf([withExchange(s!, overflow), t!, p])).toMatchObject({
      cutoffOutcome: "CUTOFF_UNAVAILABLE",
      detail: "RESPONSE_LIMIT_EXCEEDED",
    });
    expect(finalOf([s!, withExchange(t!, notRead), p])).toMatchObject({
      cutoffOutcome: "CUTOFF_UNAVAILABLE",
      detail: "TRANSPORT_ERROR",
    });
    expect(finalOf([s!, t!, withExchange(p, overflow)]).outcome).toBe("RESPONSE_LIMIT_EXCEEDED");
    expect(finalOf([s!, t!, withExchange(p, notRead)]).outcome).toBe("TRANSPORT_ERROR");
    expect(
      finalOf([
        s!,
        t!,
        withExchange(p, { entry: { ...p.entry, httpStatus: 500, bodyComplete: false } }),
      ]).outcome,
    ).toBe("HTTP_ERROR");
    expect(
      finalOf([s!, t!, withExchange(p, { entry: { ...p.entry, error: "REQUEST_ABORTED" } })]),
    ).toMatchObject({ outcome: "TRANSPORT_ERROR", detail: "REQUEST_ABORTED" });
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
    expect(
      analyzeCpmmBootstrap(SYNTHETIC_BINDING, withExchange(x, { bodyState: "PARTIAL_OVERFLOW" }))
        .outcome,
    ).toBe("RESPONSE_LIMIT_EXCEEDED");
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
    expect(r.usable).toBe(false);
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
      ).toMatchObject({ outcome: "OPTIONS_INVALID" });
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
