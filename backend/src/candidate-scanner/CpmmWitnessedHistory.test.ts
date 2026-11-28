/**
 * CpmmWitnessedHistory (Step 7 slice 1): synthetic, portable tests. No network, environment file
 * or data/ input is required; the only historical capture use (C26) is an optional, read-only
 * local regression that is skipped when the sealed bundle is absent (always in CI).
 */
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CPMM_HISTORY_LIMITS,
  CPMM_HISTORY_NON_CERTIFICATIONS,
  CPMM_HISTORY_PROVIDER_ASSUMPTIONS,
  CPMM_HISTORY_PURPOSES,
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
  SYNTHETIC_BINDING,
  SYNTHETIC_MINT,
  SYNTHETIC_POOL,
  blockTimeExchange,
  bootstrapExchange,
  errorResponse,
  pageExchange,
  pageResponse,
  scalarResponse,
  slotExchange,
  syntheticExchange,
  syntheticPoolContext,
  syntheticSignature,
  type SyntheticHistoryRecord,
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
