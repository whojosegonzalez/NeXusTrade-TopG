import type { HistoricalSessionSummary } from "@nexustrade/shared";
import { describe, expect, it } from "vitest";

import {
  breakdown,
  buildHistoryEquity,
  dailyPnl,
  entryNotRecorded,
  givenBack,
  localDayKey,
  sessionFigures,
  sessionsInRange,
  sessionsOnDay,
  summarizeHistory,
  tierBreakdown,
  worstDrawdown,
} from "./historyStats.js";
import {
  FIXTURE_NOW,
  LEDGER,
  at,
  makeSession,
  makeTrade,
  sessionFour,
  sessionOne,
  sessionThree,
  sessionTwo,
  tradeA,
  tradeB,
  tradeC,
  tradeD,
  tradeE,
  tradeF,
} from "./testing/historyFixture.js";

const day = (month: number, date: number) => localDayKey(new Date(2026, month - 1, date).getTime());

describe("headline figures", () => {
  it("adds up net P/L, compounds the returns and counts wins as the ledger does", () => {
    const summary = summarizeHistory(LEDGER);
    expect(summary.sessionCount).toBe(4);
    expect(summary.tradeCount).toBe(6);
    expect(summary.netPnlSol).toBeCloseTo(-0.2, 9);
    expect(summary.netPnlPct).toBeCloseTo((1.03 * (1 - 0.038835) * 1 * 0.99 - 1) * 100, 9);
    expect(summary.wins).toBe(3);
    expect(summary.losses).toBe(3);
    expect(summary.scratches).toBe(0);
    expect(summary.winRatePct).toBe(50);
    expect(summary.walletResets).toBe(1);
  });

  it("counts a trade closed at exactly 0 SOL as a scratch, and win rate over all trades", () => {
    const flat = makeTrade({
      tradeId: "flat",
      exitedAt: at(10, 3, 15),
      finalPnlSol: 0,
      finalPnlBps: 0,
    });
    const tiny = makeTrade({ tradeId: "tiny", exitedAt: at(10, 3, 16), finalPnlSol: 0.0001 });
    const session = makeSession({ ...sessionOne, trades: [...sessionOne.trades, flat, tiny] });
    const figures = sessionFigures(session);
    expect(figures.wins).toBe(2);
    expect(figures.losses).toBe(1);
    expect(figures.scratches).toBe(1);
    expect(figures.winRatePct).toBe(50);

    const summary = summarizeHistory([session]);
    expect(summary.scratches).toBe(1);
    expect(summary.winRatePct).toBe(50);
    // A scratch is neither a win nor a loss in the averages.
    expect(summary.averageLoss?.sol).toBeCloseTo(sessionOne.trades[1]!.finalPnlSol, 9);
  });

  it("averages wins and losses and finds the best and worst trade", () => {
    const summary = summarizeHistory(LEDGER);
    expect(summary.averageWin!.sol).toBeCloseTo(0.8 / 3, 9);
    expect(summary.averageWin!.pct).toBeCloseTo((100 + 20 + 40) / 3, 9);
    expect(summary.averageLoss!.sol).toBeCloseTo(-1 / 3, 9);
    expect(summary.averageLoss!.pct).toBeCloseTo((-40 - 100 - 60) / 3, 9);
    expect(summary.bestTrade).toBe(tradeA);
    expect(summary.worstTrade).toBe(tradeC);
  });

  it("measures the worst drawdown trade by trade", () => {
    // From the 10.5 peak after ALPHA down to 9.80002 after CHARLIE.
    const drawdown = summarizeHistory(LEDGER).worstDrawdown!;
    expect(drawdown.peakSol).toBeCloseTo(10.5, 9);
    expect(drawdown.troughSol).toBeCloseTo(9.80002, 9);
    expect(drawdown.pct).toBeCloseTo(((9.80002 - 10.5) / 10.5) * 100, 9);
    expect(drawdown.sol).toBeCloseTo(9.80002 - 10.5, 9);
  });

  it("leaves every trade figure undefined when no session traded", () => {
    const summary = summarizeHistory([sessionThree]);
    expect(summary.tradeCount).toBe(0);
    expect(summary.winRatePct).toBeUndefined();
    expect(summary.averageWin).toBeUndefined();
    expect(summary.averageLoss).toBeUndefined();
    expect(summary.bestTrade).toBeUndefined();
    expect(summary.worstTrade).toBeUndefined();
    expect(summary.worstDrawdown).toBeUndefined();
  });
});

describe("per-session figures", () => {
  it("has no win rate for a session without trades, even though the ledger writes 0", () => {
    const figures = sessionFigures(sessionThree);
    expect(sessionThree.winRatePct).toBe(0);
    expect(figures.tradeCount).toBe(0);
    expect(figures.winRatePct).toBeUndefined();
    expect(figures.durationSeconds).toBe(60);
  });

  it("turns missing or non-numeric fields into undefined, never 0", () => {
    const broken = {
      sessionId: "session-broken",
      startedAt: "not a date",
      endedAt: undefined,
      startingCapitalSol: null,
      endingCapitalSol: "9.5",
      netPnlSol: undefined,
      netPnlPct: undefined,
      durationMinutes: undefined,
      totalTrades: undefined,
      winsCount: undefined,
      lossesCount: undefined,
      trades: undefined,
    } as unknown as HistoricalSessionSummary;
    const figures = sessionFigures(broken);
    expect(figures).toEqual({
      tradeCount: undefined,
      wins: undefined,
      losses: undefined,
      winRatePct: undefined,
      netPnlSol: undefined,
      netPnlPct: undefined,
      startSol: undefined,
      endSol: undefined,
      durationSeconds: undefined,
    });
  });

  it("falls back to the recorded counts when the trades aren't listed", () => {
    const counted = { ...sessionOne, trades: undefined } as unknown as HistoricalSessionSummary;
    const figures = sessionFigures(counted);
    expect(figures.tradeCount).toBe(2);
    expect(figures.wins).toBe(1);
    expect(figures.losses).toBe(1);
    expect(figures.winRatePct).toBe(50);

    const withScratch = { ...counted, totalTrades: 3, scratchesCount: 1 };
    expect(sessionFigures(withScratch).scratches).toBe(1);
    expect(sessionFigures(withScratch).winRatePct).toBeCloseTo(100 / 3, 9);
  });
});

describe("cumulative equity", () => {
  it("chains sessions within the rounding tolerance and breaks at a wallet reset", () => {
    const equity = buildHistoryEquity(LEDGER);
    expect(equity.segments).toHaveLength(2);
    expect(equity.resets).toEqual([
      {
        t: Date.parse(sessionFour.startedAt),
        fromSol: 9.9,
        toSol: 10,
        sessionId: "session-four",
      },
    ]);

    const [first, second] = equity.segments;
    expect(first!.points.map((point) => point.sessionId)).toEqual([
      ...Array(4).fill("session-one"),
      ...Array(4).fill("session-two"),
      ...Array(2).fill("session-three"),
    ]);
    expect(first!.points.map((point) => Number(point.equitySol.toFixed(5)))).toEqual([
      10, 10.5, 10.3, 10.3, 10.30002, 9.80002, 9.90002, 9.9, 9.9, 9.9,
    ]);
    expect(second!.points.map((point) => Number(point.equitySol.toFixed(5)))).toEqual([
      10, 10.2, 9.9, 9.9,
    ]);
    expect(second!.points.filter((point) => point.trade).map((point) => point.trade)).toEqual([
      tradeE,
      tradeF,
    ]);
  });

  it("puts points in time order, oldest first, whatever the ledger's order", () => {
    const equity = buildHistoryEquity([sessionOne, sessionFour, sessionTwo, sessionThree]);
    const times = equity.segments.flatMap((segment) => segment.points.map((point) => point.t));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("restarts the drawdown peak at a wallet reset", () => {
    const high = makeSession({
      sessionId: "high",
      startedAt: at(10, 1),
      endedAt: at(10, 1, 14),
      startingCapitalSol: 10,
      endingCapitalSol: 12,
      trades: [makeTrade({ exitedAt: at(10, 1, 13), finalPnlSol: 2 })],
    });
    const afterReset = makeSession({
      sessionId: "after-reset",
      startedAt: at(10, 2),
      endedAt: at(10, 2, 14),
      startingCapitalSol: 10,
      endingCapitalSol: 9.5,
      trades: [makeTrade({ exitedAt: at(10, 2, 13), finalPnlSol: -0.5 })],
    });
    const equity = buildHistoryEquity([afterReset, high]);
    expect(equity.resets).toHaveLength(1);
    // −5% from the new 10 SOL start, not −20.8% from the 12 SOL peak before the reset.
    expect(worstDrawdown(equity)!.pct).toBeCloseTo(-5, 9);
  });
});

describe("daily P/L", () => {
  it("adds trades up by the local day they closed and lists every day a session ran", () => {
    const days = dailyPnl(LEDGER);
    expect([...days.keys()].sort()).toEqual([
      day(10, 1),
      day(10, 3),
      day(10, 4),
      day(10, 5),
      day(10, 8),
    ]);
    expect(days.get(day(10, 1))).toMatchObject({ trades: 2, sessions: 1 });
    expect(days.get(day(10, 1))!.pnlSol).toBeCloseTo(0.3, 9);
    expect(days.get(day(10, 3))!.pnlSol).toBeCloseTo(-0.5, 9);
    expect(days.get(day(10, 4))!.pnlSol).toBeCloseTo(0.1, 9);
    expect(days.get(day(10, 4))!.sessions).toBe(1);
    // A day with a session but no closed trade has no P/L, not 0.
    expect(days.get(day(10, 5))).toEqual({
      key: day(10, 5),
      pnlSol: undefined,
      trades: 0,
      sessions: 1,
    });
    expect(days.get(day(10, 8))!.pnlSol).toBeCloseTo(-0.1, 9);
  });

  it("places a session's net P/L on its last day when its trades aren't listed", () => {
    const counted = { ...sessionTwo, trades: undefined } as unknown as HistoricalSessionSummary;
    const days = dailyPnl([counted]);
    expect(days.get(day(10, 3))!.pnlSol).toBeUndefined();
    expect(days.get(day(10, 4))!.pnlSol).toBeCloseTo(-0.4, 9);
  });

  it("finds the sessions running on a day, including ones that cross midnight", () => {
    expect(sessionsOnDay(LEDGER, day(10, 3))).toEqual([sessionTwo]);
    expect(sessionsOnDay(LEDGER, day(10, 4))).toEqual([sessionTwo]);
    expect(sessionsOnDay(LEDGER, day(10, 5))).toEqual([sessionThree]);
    expect(sessionsOnDay(LEDGER, day(10, 2))).toEqual([]);
  });
});

describe("breakdowns", () => {
  const trades = [tradeA, tradeB, tradeC, tradeD, tradeE, tradeF];

  it("gives trades, win rate and P/L by exit reason, largest group first", () => {
    const rows = breakdown(trades, (trade) => trade.exitReason);
    expect(
      rows.map(({ key, trades: count, wins, winRatePct }) => [key, count, wins, winRatePct]),
    ).toEqual([
      ["CATASTROPHIC_HARD_STOP", 3, 0, 0],
      ["RATCHET_TIER_1_BREACH", 2, 2, 100],
      ["RATCHET_TIER_2_BREACH", 1, 1, 100],
    ]);
    expect(rows[0]!.pnlSol).toBeCloseTo(-1, 9);
    expect(rows[1]!.pnlSol).toBeCloseTo(0.3, 9);
    expect(rows[2]!.pnlSol).toBeCloseTo(0.5, 9);
  });

  it("orders the tiers Baseline, Tier 1, Tier 2, with unrecorded tiers last", () => {
    const untiered = makeTrade({ finalTier: undefined as unknown as string, finalPnlSol: 0.01 });
    const rows = tierBreakdown([...trades, untiered]);
    expect(rows.map((row) => [row.key, row.trades, row.wins])).toEqual([
      ["BASELINE", 3, 0],
      ["TIER_1", 2, 2],
      ["TIER_2", 1, 1],
      ["", 1, 1],
    ]);
  });

  it("leaves out trades without a P/L", () => {
    const unknown = makeTrade({ finalPnlSol: undefined as unknown as number });
    expect(breakdown([unknown, tradeA], (trade) => trade.exitReason)).toHaveLength(1);
  });
});

describe("given back from the peak", () => {
  it("is the gap between the peak gain and the exit, in points and SOL", () => {
    expect(givenBack(tradeB)).toEqual({ points: 43, sol: 0.215 });
    const back = givenBack(tradeA)!;
    expect(back.points).toBe(20);
    expect(back.sol).toBeCloseTo(0.1, 12);
  });

  it("is undefined for a trade that was never above its entry, or without a peak", () => {
    expect(givenBack(tradeC)).toBeUndefined();
    expect(givenBack(makeTrade({ peakGainBps: undefined as unknown as number }))).toBeUndefined();
  });

  it("is undefined for a reconciled trade, whose peak is a stand-in", () => {
    // The daemon writes max(P/L, 0) as a reconciled trade's peak: 0 points, but not a fact.
    const reconciled = makeTrade({
      exitReason: "MANUAL_RECONCILIATION",
      peakGainBps: 400,
      finalPnlBps: 400,
    });
    expect(givenBack({ ...reconciled, exitReason: "RATCHET_TIER_1_BREACH" })).toEqual({
      points: 0,
      sol: 0,
    });
    expect(givenBack(reconciled)).toBeUndefined();
  });
});

describe("trades with a stand-in entry", () => {
  it("are the ones the daemon writes off or reconciles, by its own rule on the exit reason", () => {
    expect(entryNotRecorded("FINAL_DISPOSAL")).toBe(true);
    expect(entryNotRecorded("FINAL_DISPOSAL_RUG_PULL")).toBe(true);
    expect(entryNotRecorded("MANUAL_RECONCILIATION")).toBe(true);
    expect(entryNotRecorded("OPERATOR_RECONCILIATION_SALE")).toBe(true);
    expect(entryNotRecorded("CATASTROPHIC_HARD_STOP")).toBe(false);
    expect(entryNotRecorded("MANUAL_OPERATOR_EXIT")).toBe(false);
    expect(entryNotRecorded("PRE_FINAL_DISPOSAL")).toBe(false);
    expect(entryNotRecorded("")).toBe(false);
    expect(entryNotRecorded(undefined)).toBe(false);
  });
});

describe("ranges", () => {
  it("keeps the sessions that ended within the last week or month", () => {
    expect(sessionsInRange(LEDGER, "1W", FIXTURE_NOW)).toEqual([
      sessionFour,
      sessionThree,
      sessionTwo,
    ]);
    expect(sessionsInRange(LEDGER, "1M", FIXTURE_NOW)).toEqual([...LEDGER]);
    expect(sessionsInRange(LEDGER, "ALL", FIXTURE_NOW + 365 * 86_400_000)).toEqual([...LEDGER]);
    expect(sessionsInRange(LEDGER, "1M", FIXTURE_NOW + 60 * 86_400_000)).toEqual([]);
  });
});
