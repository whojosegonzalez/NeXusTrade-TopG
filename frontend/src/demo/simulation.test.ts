import { describe, expect, it } from "vitest";

import { buildEquityPoints } from "../equity.js";
import { DEMO_SEEDS } from "./controller.js";
import {
  DEFAULT_DEMO_CONFIG,
  DEMO_EXIT_CODES,
  DEMO_REJECTION_CODES,
  applyCommand,
  createSimulation,
  demoMint,
  runToEnd,
  stepSimulation,
  toObservationReport,
  toSession,
  type SimulationState,
} from "./simulation.js";

const startedAtMs = Date.UTC(2026, 11, 10, 18, 0, 0);

function simulation(seed = 7, overrides: Partial<typeof DEFAULT_DEMO_CONFIG> = {}) {
  return createSimulation({ ...DEFAULT_DEMO_CONFIG, ...overrides, seed, startedAtMs });
}

function run(state: SimulationState, ticks: number) {
  for (let index = 0; index < ticks; index += 1) stepSimulation(state);
  return state;
}

/** Steps until the condition holds, failing after `limit` ticks. */
function runUntil(state: SimulationState, done: (state: SimulationState) => boolean, limit = 4000) {
  for (let index = 0; index < limit && !done(state); index += 1) stepSimulation(state);
  if (!done(state)) throw new Error("condition never met");
  return state;
}

describe("demo simulation", () => {
  it("repeats exactly for the same seed and differs for another", () => {
    const first = toSession(run(simulation(11), 900), 0);
    const second = toSession(run(simulation(11), 900), 0);
    const other = toSession(run(simulation(12), 900), 0);

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(JSON.stringify(other)).not.toBe(JSON.stringify(first));
  });

  it("starts from 10 SOL and moves in 3 s ticks", () => {
    const state = simulation();
    const start = toSession(state, 0);
    expect(start.initialPortfolioSol).toBe(10);
    expect(start.currentPortfolioSol).toBe(10);
    expect(start.status).toBe("RUNNING");

    run(state, 20);
    expect(state.nowMs - startedAtMs).toBe(60_000);
    expect(toSession(state, 0).elapsedSeconds).toBe(60);
  });

  it("keeps every trade's P/L consistent with its entry and exit prices", () => {
    const state = runUntil(simulation(3), (current) => current.trades.length >= 40);
    for (const trade of state.trades) {
      const ratio = trade.exitPriceSol / trade.entryPriceSol;
      expect(trade.realizedPnlSol).toBeCloseTo(trade.costBasisSol * (ratio - 1), 12);
      expect(trade.proceedsSol).toBeCloseTo(trade.costBasisSol * ratio, 12);
      expect(trade.realizedPnlBps).toBe(Math.round((ratio - 1) * 10_000));
      expect(trade.closedAtMs).toBeGreaterThanOrEqual(trade.openedAtMs);
      expect(trade.peakGainBps).toBeGreaterThanOrEqual(Math.max(0, trade.realizedPnlBps));
      expect(DEMO_EXIT_CODES).toContain(trade.exitReason);
    }
  });

  it("keeps realized, unrealized, equity, counts, chart and activity in agreement", () => {
    const state = run(simulation(5), 1200);
    const session = toSession(state, 0);
    const trades = session.closedTrades ?? [];

    expect(trades.length).toBeGreaterThan(5);
    expect(session.realizedPnlSol).toBeCloseTo(
      trades.reduce((total, trade) => total + trade.realizedPnlSol, 0),
      12,
    );
    expect(session.unrealizedPnlSol).toBeCloseTo(
      session.openPositions.reduce(
        (total, position) =>
          total + (position.tokensHeld ?? 0) * position.spotPriceSol - (position.costBasisSol ?? 0),
        0,
      ),
      12,
    );
    expect(session.currentPortfolioSol - session.initialPortfolioSol).toBeCloseTo(
      session.realizedPnlSol + session.unrealizedPnlSol,
      9,
    );
    expect(session.netSessionPnlSol).toBeCloseTo(
      session.realizedPnlSol + session.unrealizedPnlSol,
      9,
    );
    expect(session.closedTradesCount).toBe(trades.length);
    expect(session.openPositionCount).toBe(session.openPositions.length);
    expect(session.winsCount + session.lossesCount + session.scratchesCount).toBe(trades.length);

    // The equity chart's last point is the start plus realized P/L.
    const points = buildEquityPoints(session.initialPortfolioSol, startedAtMs, trades);
    expect(points.at(-1)!.equitySol).toBeCloseTo(
      session.initialPortfolioSol + session.realizedPnlSol,
      9,
    );

    // Each open position is a bought watchlist token, and the latest activity names it.
    for (const position of session.openPositions) {
      const token = session.watchlist.find((item) => item.mintAddress === position.mintAddress);
      expect(token?.status).toBe("BUY_TRIGGERED");
      expect(position.currentPnlBps).toBe(
        Math.round((position.spotPriceSol / position.entryPriceSol - 1) * 10_000),
      );
      expect(position.peakGainBps).toBeGreaterThanOrEqual(position.currentPnlBps);
    }
    for (const log of session.recentActivityLogs) {
      expect(log.timestamp).toBeLessThanOrEqual(state.nowMs);
    }
  });

  it("raises the stop floor with the tiers and never lowers it", () => {
    const state = simulation(9);
    const floors = new Map<string, number>();
    for (let index = 0; index < 2000; index += 1) {
      stepSimulation(state);
      for (const position of state.positions) {
        const previous = floors.get(position.positionId) ?? -Infinity;
        expect(position.currentStopFloorBps).toBeGreaterThanOrEqual(previous);
        floors.set(position.positionId, position.currentStopFloorBps);
        if (position.activeTier === "TIER_1") expect(position.currentStopFloorBps).toBe(1000);
        if (position.activeTier === "TIER_2") expect(position.currentStopFloorBps).toBe(3500);
      }
    }
    const tiers = new Set(state.trades.map((trade) => trade.finalTier));
    expect(tiers.has("TIER_1")).toBe(true);
  });

  it("adds tokens, drops some with real rejection codes and buys some", () => {
    const state = simulation(4);
    const dropped = new Map<string, string>();
    let bought = 0;
    for (let index = 0; index < 2000; index += 1) {
      stepSimulation(state);
      for (const token of state.tokens) {
        if (token.status === "DROPPED") dropped.set(token.symbol, token.rejectionReason ?? "");
      }
      bought = Math.max(bought, state.nextPositionId - 1);
    }
    expect(state.tokensSeen).toBeGreaterThan(10);
    expect(dropped.size).toBeGreaterThan(0);
    expect(bought).toBeGreaterThan(5);
    for (const reason of dropped.values()) expect(DEMO_REJECTION_CODES).toContain(reason);
    expect(state.tokens.length).toBeLessThanOrEqual(16);
  });

  it("keeps some dropped tokens in view and uses every rejection code over a session", () => {
    const state = simulation(20_261_210);
    const codes = new Set<string>();
    let ticks = 0;
    let withDropped = 0;
    while (state.status === "RUNNING") {
      stepSimulation(state);
      const droppedNow = state.tokens.filter((token) => token.status === "DROPPED");
      for (const token of droppedNow) codes.add(token.rejectionReason ?? "");
      // From ten minutes in, once the first tokens have had time to fail.
      if (state.tick > 200) {
        ticks += 1;
        if (droppedNow.length > 0) withDropped += 1;
      }
    }
    expect(withDropped / ticks).toBeGreaterThan(0.9);
    expect([...codes].sort()).toEqual([...DEMO_REJECTION_CODES].sort());
  });

  it("uses made-up symbols and obviously fake mints", () => {
    const session = toSession(run(simulation(), 400), 0);
    expect(demoMint(7)).toBe(`DEMO0007${"x".repeat(32)}fake`);
    for (const item of session.watchlist) {
      expect(item.mintAddress).toMatch(/^DEMO\d{4}x{32}fake$/);
      expect(item.poolId).toMatch(/^demo-pool-/);
    }
  });

  it("finishes at the planned duration, closing what is open", () => {
    const state = simulation(2, { durationHours: 0.5 });
    runToEnd(state);
    const session = toSession(state, 0);
    expect(session.status).toBe("COMPLETED");
    expect(session.haltReason).toBe("DURATION_ELAPSED");
    expect(session.openPositions).toEqual([]);
    expect(session.unrealizedPnlSol).toBe(0);
    expect(session.elapsedSeconds).toBe(1800);
    expect(state.cashSol).toBeCloseTo(10 + session.realizedPnlSol, 9);
  });
});

const TIER_EXITS = [
  "ARMED_BREAKEVEN_BREACH",
  "RATCHET_TIER_1_BREACH",
  "RATCHET_TIER_2_BREACH",
  "HARD_TAKE_PROFIT_CAP_TRIGGERED",
];
const HARD_STOPS = ["UNCONFIRMED_PRE_BREAKEVEN_CUT", "CATASTROPHIC_HARD_STOP"];

/** A whole profitable session, with every rejection code seen on the way. */
function profitableSession(seed: number = DEMO_SEEDS.profitable) {
  const state = simulation(seed, { scenario: "profitable" });
  const codes = new Set<string>();
  while (state.status === "RUNNING") {
    stepSimulation(state);
    for (const token of state.tokens) {
      if (token.status === "DROPPED") codes.add(token.rejectionReason ?? "");
    }
  }
  return { state, codes };
}

const returnPct = (state: SimulationState) => (state.cashSol / 10 - 1) * 100;

describe("the profitable scenario", () => {
  it("ends its default seed's 4 hours up 5–15%, winning 55–65% of trades", () => {
    const { state } = profitableSession();
    expect(state.status).toBe("COMPLETED");
    expect(state.positions).toHaveLength(0);
    expect(state.nowMs - startedAtMs).toBeGreaterThanOrEqual(4 * 3_600_000);
    expect(returnPct(state)).toBeGreaterThanOrEqual(5);
    expect(returnPct(state)).toBeLessThanOrEqual(15);

    // As the ledger counts them: a win is P/L above zero.
    const wins = state.trades.filter((trade) => trade.realizedPnlSol > 0).length;
    const winRate = (wins / state.trades.length) * 100;
    expect(winRate).toBeGreaterThanOrEqual(55);
    expect(winRate).toBeLessThanOrEqual(65);
  });

  it("exits mostly at a tier, stops out less, and still loses trades and drops tokens", () => {
    const { state, codes } = profitableSession();
    const trades = state.trades;
    const tierExits = trades.filter((trade) => TIER_EXITS.includes(trade.exitReason)).length;
    const hardStops = trades.filter((trade) => HARD_STOPS.includes(trade.exitReason)).length;
    expect(tierExits).toBeGreaterThan(trades.length / 2);
    expect(hardStops).toBeGreaterThan(0);
    expect(hardStops).toBeLessThan(tierExits);
    expect(trades.filter((trade) => trade.realizedPnlSol <= 0).length).toBeGreaterThanOrEqual(5);
    expect([...codes].sort()).toEqual([...DEMO_REJECTION_CODES].sort());
  });

  it("keeps every trade's P/L consistent with its prices, and the cash with the trades", () => {
    const { state } = profitableSession();
    expect(state.trades.length).toBeGreaterThan(20);
    for (const trade of state.trades) {
      const ratio = trade.exitPriceSol / trade.entryPriceSol;
      expect(trade.realizedPnlSol).toBeCloseTo(trade.costBasisSol * (ratio - 1), 12);
      expect(trade.proceedsSol).toBeCloseTo(trade.costBasisSol * ratio, 12);
      expect(trade.realizedPnlBps).toBe(Math.round((ratio - 1) * 10_000));
      expect(trade.peakGainBps).toBeGreaterThanOrEqual(Math.max(0, trade.realizedPnlBps));
      expect(DEMO_EXIT_CODES).toContain(trade.exitReason);
    }
    const session = toSession(state, 0);
    expect(session.currentPortfolioSol).toBeCloseTo(
      10 + state.trades.reduce((total, trade) => total + trade.realizedPnlSol, 0),
      9,
    );
    expect(session.unrealizedPnlSol).toBe(0);
  });

  it("is a good market, not one lucky seed: every one of 20 seeds ends higher than Mixed's median", () => {
    const profitable: number[] = [];
    const mixed: number[] = [];
    for (let seed = 1; seed <= 20; seed += 1) {
      profitable.push(returnPct(profitableSession(seed).state));
      const plain = simulation(seed);
      runToEnd(plain);
      mixed.push(returnPct(plain));
    }
    const median = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return (sorted[9]! + sorted[10]!) / 2;
    };
    expect(profitable.filter((value) => value > 0).length).toBeGreaterThanOrEqual(18);
    expect(median(profitable)).toBeGreaterThan(5);
    expect(median(profitable)).toBeLessThan(20);
    expect(Math.min(...profitable)).toBeGreaterThan(median(mixed));
  });
});

describe("demo health line and Filters report", () => {
  it("reports every candidate once, by what happened to it, as the daemon's tracker does", () => {
    const state = simulation(20_261_210);
    runToEnd(state);
    const report = toObservationReport(state);
    expect(report.totalCandidatesObserved).toBe(state.tokensSeen);
    expect(
      (report.executedBuysCount ?? 0) +
        (report.watchlistRadarCount ?? 0) +
        (report.filteredRejectedCount ?? 0),
    ).toBe(report.totalCandidatesObserved);
    expect(report.executedBuysCount).toBe(state.trades.length);
    expect(Object.values(report.rejectionReasonBreakdown).reduce((a, b) => a + b, 0)).toBe(
      report.filteredRejectedCount,
    );
    for (const code of Object.keys(report.rejectionReasonBreakdown)) {
      expect(DEMO_REJECTION_CODES).toContain(code);
    }
    expect(report.missedWinners.length).toBeGreaterThan(0);
    for (const winner of report.missedWinners) {
      expect(winner.cohort).not.toBe("EXECUTED_BUY");
      expect(winner.peakGainPct).toBeGreaterThanOrEqual(15);
      expect(winner.peakGainPct).toBeCloseTo(
        (winner.peakPriceSol! / winner.initialPriceSol! - 1) * 100,
        1,
      );
    }
    expect(report.avoidedRugs.length).toBeGreaterThan(0);
    for (const rug of report.avoidedRugs) {
      expect(rug.maxLossPct).toBeLessThanOrEqual(-30);
      expect(DEMO_REJECTION_CODES).toContain(rug.rejectionReason);
    }
    expect(Date.parse(report.generatedAt!)).toBe(state.nowMs);
  });

  it("has brief tick-error streaks that never reach the daemon's halt at 3", () => {
    const state = simulation(20_261_210);
    const streaks: number[] = [];
    while (state.status === "RUNNING") {
      stepSimulation(state);
      const session = toSession(state, 0);
      streaks.push(session.consecutiveErrorCount ?? -1);
      expect(session.unresolvedPositionCount).toBe(0);
      expect(session.currentCashSol).toBe(state.cashSol);
    }
    expect(Math.max(...streaks)).toBeGreaterThan(0);
    expect(Math.max(...streaks)).toBeLessThan(3);
    // Quiet: errors on well under 1% of ticks.
    expect(streaks.filter((count) => count > 0).length / streaks.length).toBeLessThan(0.01);
  });
});

describe("demo commands act on the simulation", () => {
  it("pauses buying and resumes it", () => {
    const state = simulation(6);
    applyCommand(state, "PAUSE");
    expect(state.status).toBe("PAUSED");
    const opened = state.nextPositionId;
    run(state, 400);
    expect(state.nextPositionId).toBe(opened);

    applyCommand(state, "RESUME");
    expect(state.status).toBe("RUNNING");
    runUntil(state, (current) => current.nextPositionId > opened);
  });

  it("closes one position at its current price on Close", () => {
    const state = runUntil(simulation(6), (current) => current.positions.length > 0);
    const position = state.positions[0]!;
    const spot = position.spotPriceSol;
    applyCommand(state, "MANUAL_EXIT", position.positionId);

    const trade = state.trades.at(-1)!;
    expect(trade.positionId).toBe(position.positionId);
    expect(trade.exitReason).toBe("MANUAL_OPERATOR_EXIT");
    expect(trade.exitPriceSol).toBe(spot);
    expect(state.positions.some((item) => item.positionId === position.positionId)).toBe(false);
  });

  it("stops buying on Start exiting and completes once flat", () => {
    const state = runUntil(simulation(8), (current) => current.positions.length > 0);
    applyCommand(state, "START_EXITING");
    expect(state.status).toBe("EXITING");
    const opened = state.nextPositionId;
    runUntil(state, (current) => current.status === "COMPLETED");
    expect(state.nextPositionId).toBe(opened);
    expect(state.positions).toEqual([]);
  });

  it("closes everything and halts on Emergency stop", () => {
    const state = runUntil(simulation(8), (current) => current.positions.length > 1);
    const open = state.positions.length;
    const closedBefore = state.trades.length;
    applyCommand(state, "EMERGENCY_STOP");

    expect(state.status).toBe("HALTED");
    expect(state.haltReason).toBe("MANUAL_STOP");
    expect(state.positions).toEqual([]);
    expect(state.trades.length).toBe(closedBefore + open);
    expect(state.logs[0]!.message).toBe(`Emergency stop: closed ${open} positions`);

    // A halted session no longer moves.
    const frozen = JSON.stringify(toSession(state, 0));
    run(state, 50);
    expect(JSON.stringify(toSession(state, 0))).toBe(frozen);
  });

  it("gives the same result for the same commands at the same ticks", () => {
    const script = (state: SimulationState) => {
      run(state, 100);
      applyCommand(state, "PAUSE");
      run(state, 50);
      applyCommand(state, "RESUME");
      run(state, 300);
      if (state.positions[0]) applyCommand(state, "MANUAL_EXIT", state.positions[0].positionId);
      run(state, 200);
      return JSON.stringify(toSession(state, 0));
    };
    expect(script(simulation(21))).toBe(script(simulation(21)));
  });
});
