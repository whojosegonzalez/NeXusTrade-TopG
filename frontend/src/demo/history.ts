// Generated past sessions for demo mode's History tab. Each one is a full run of the same
// simulation, so its trades, counts and capital agree with each other. Nothing here reads or
// writes the real past-sessions ledger.

import type { HistoricalSessionSummary, HistoricalTrade } from "@nexustrade/shared";

import { deriveSeed } from "./random.js";
import {
  DEFAULT_DEMO_CONFIG,
  createSimulation,
  runToEnd,
  type DemoScenario,
  type SimTrade,
} from "./simulation.js";

const DAY_MS = 86_400_000;

interface SessionPlan {
  readonly daysAgo: number;
  readonly hours: number;
  /** The wallet was reset to the starting balance before this session. */
  readonly reset?: boolean;
  /** A session that stopped before it traded. */
  readonly empty?: boolean;
}

// Oldest first. One reset and one session with no trades, as the real ledger has.
const MIXED_PLAN: readonly SessionPlan[] = [
  { daysAgo: 26, hours: 2 },
  { daysAgo: 22, hours: 3 },
  { daysAgo: 18, hours: 1.5 },
  { daysAgo: 15, hours: 0.1, empty: true },
  { daysAgo: 12, hours: 2.5, reset: true },
  { daysAgo: 9, hours: 2 },
  { daysAgo: 6, hours: 3 },
  { daysAgo: 4, hours: 1 },
  { daysAgo: 2, hours: 2.5 },
  { daysAgo: 1, hours: 2 },
];

const PLANS: Readonly<Record<DemoScenario, readonly SessionPlan[]>> = {
  mixed: MIXED_PLAN,
  // The same days in a good market. The wallet only grows, so it is never reset.
  profitable: MIXED_PLAN.map((plan) => ({ ...plan, reset: false })),
};

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

function toHistoricalTrade(trade: SimTrade): HistoricalTrade {
  return {
    tradeId: trade.positionId,
    poolId: `demo-pool-${trade.positionId}`,
    mintAddress: trade.mintAddress,
    symbol: trade.symbol,
    entryPriceSol: trade.entryPriceSol,
    exitPriceSol: trade.exitPriceSol,
    sizeSol: trade.costBasisSol,
    enteredAt: new Date(trade.openedAtMs).toISOString(),
    exitedAt: new Date(trade.closedAtMs).toISOString(),
    holdDurationSeconds: Math.round((trade.closedAtMs - trade.openedAtMs) / 1000),
    peakGainBps: trade.peakGainBps,
    finalPnlBps: trade.realizedPnlBps,
    finalPnlSol: trade.realizedPnlSol,
    exitReason: trade.exitReason,
    finalTier: trade.finalTier,
  };
}

/**
 * Past sessions ending before `nowMs`, newest first like the daemon's ledger. The same seed
 * and `nowMs` always give the same sessions.
 */
export function generateDemoHistory(
  seed: number,
  nowMs: number,
  scenario: DemoScenario = "mixed",
): readonly HistoricalSessionSummary[] {
  const sessions: HistoricalSessionSummary[] = [];
  let capital = DEFAULT_DEMO_CONFIG.initialPortfolioSol;

  PLANS[scenario].forEach((plan, index) => {
    if (plan.reset) capital = DEFAULT_DEMO_CONFIG.initialPortfolioSol;
    const durationMs = Math.round(plan.hours * 3_600_000);
    // Each session starts in the afternoon, `daysAgo` days back.
    const day = new Date(nowMs - plan.daysAgo * DAY_MS);
    day.setHours(13, 0, 0, 0);
    const startedAtMs = day.getTime() + (index % 3) * 1_800_000;

    const sessionId = `demo-session-${String(index + 1).padStart(2, "0")}`;
    let trades: readonly SimTrade[] = [];
    let tokensSeen = 0;
    let endingCapital = capital;
    let endedAtMs = startedAtMs + durationMs;
    if (!plan.empty) {
      const simulation = createSimulation({
        ...DEFAULT_DEMO_CONFIG,
        seed: deriveSeed(seed, index),
        scenario,
        sessionId,
        startedAtMs,
        initialPortfolioSol: capital,
        durationHours: plan.hours,
      });
      runToEnd(simulation);
      trades = simulation.trades;
      tokensSeen = simulation.tokensSeen;
      endingCapital = simulation.cashSol;
      // The last tick can land up to 3 s past the planned end.
      endedAtMs = simulation.nowMs;
    }

    // As the daemon's ledger counts them: a win is any trade with P/L above zero.
    const wins = trades.filter((trade) => trade.realizedPnlSol > 0).length;
    const losses = trades.length - wins;
    const netPnlSol = endingCapital - capital;
    sessions.push({
      sessionId,
      startedAt: new Date(startedAtMs).toISOString(),
      endedAt: new Date(endedAtMs).toISOString(),
      durationMinutes: Math.round((endedAtMs - startedAtMs) / 60_000),
      startingCapitalSol: capital,
      endingCapitalSol: endingCapital,
      netPnlSol,
      netPnlPct: round4((netPnlSol / capital) * 100),
      totalTrades: trades.length,
      buysCount: trades.length,
      sellsCount: trades.length,
      winsCount: wins,
      lossesCount: losses,
      scratchesCount: 0,
      // The daemon writes 0 for a session without trades.
      winRatePct: trades.length > 0 ? (wins / trades.length) * 100 : 0,
      coinsWatchedCount: tokensSeen,
      missedOpportunitiesCount: 0,
      trades: trades.map(toHistoricalTrade),
    });
    capital = endingCapital;
  });

  return sessions.reverse();
}
