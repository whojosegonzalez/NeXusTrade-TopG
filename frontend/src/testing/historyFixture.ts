// A small past-sessions ledger for the History tests, in local time so calendar days are the
// same in every time zone. Used by tests only.

import type { HistoricalSessionSummary, HistoricalTrade } from "@nexustrade/shared";

/** Local time in 2026 as the ledger's ISO string. */
export function at(month: number, day: number, hour = 12, minute = 0): string {
  return new Date(2026, month - 1, day, hour, minute).toISOString();
}

export const FIXTURE_NOW = new Date(2026, 9, 10, 12, 0).getTime();

let tradeCounter = 0;

export function makeTrade(overrides: Partial<HistoricalTrade> = {}): HistoricalTrade {
  tradeCounter += 1;
  return {
    tradeId: `trade-${tradeCounter}`,
    poolId: `pool-${tradeCounter}`,
    mintAddress: `Mint${tradeCounter}AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump`,
    symbol: `TK${tradeCounter}`,
    entryPriceSol: 0.000001,
    exitPriceSol: 0.0000011,
    sizeSol: 0.5,
    enteredAt: at(10, 1, 10),
    exitedAt: at(10, 1, 11),
    holdDurationSeconds: 3600,
    peakGainBps: 1500,
    finalPnlBps: 1000,
    finalPnlSol: 0.05,
    exitReason: "RATCHET_TIER_1_BREACH",
    finalTier: "TIER_1",
    ...overrides,
  };
}

export function makeSession(
  overrides: Partial<HistoricalSessionSummary> = {},
): HistoricalSessionSummary {
  const trades = overrides.trades ?? [];
  const wins = trades.filter((trade) => trade.finalPnlSol > 0).length;
  return {
    sessionId: "session-test",
    startedAt: at(10, 1, 10),
    endedAt: at(10, 1, 14),
    durationMinutes: 240,
    startingCapitalSol: 10,
    endingCapitalSol: 10,
    netPnlSol: 0,
    netPnlPct: 0,
    totalTrades: trades.length,
    buysCount: trades.length,
    sellsCount: trades.length,
    winsCount: wins,
    lossesCount: trades.length - wins,
    scratchesCount: 0,
    winRatePct: trades.length > 0 ? (wins / trades.length) * 100 : 0,
    coinsWatchedCount: 0,
    missedOpportunitiesCount: 0,
    trades,
    ...overrides,
  };
}

export const tradeA = makeTrade({
  symbol: "ALPHA",
  exitedAt: at(10, 1, 11),
  finalPnlSol: 0.5,
  finalPnlBps: 10_000,
  peakGainBps: 12_000,
  exitReason: "RATCHET_TIER_2_BREACH",
  finalTier: "TIER_2",
});
export const tradeB = makeTrade({
  symbol: "BRAVO",
  exitedAt: at(10, 1, 13),
  finalPnlSol: -0.2,
  finalPnlBps: -4_000,
  peakGainBps: 300,
  exitReason: "CATASTROPHIC_HARD_STOP",
  finalTier: "BASELINE",
});
export const tradeC = makeTrade({
  symbol: "CHARLIE",
  enteredAt: at(10, 3, 22, 10),
  exitedAt: at(10, 3, 23),
  finalPnlSol: -0.5,
  finalPnlBps: -10_000,
  peakGainBps: 0,
  exitReason: "CATASTROPHIC_HARD_STOP",
  finalTier: "BASELINE",
});
export const tradeD = makeTrade({
  symbol: "DELTA",
  enteredAt: at(10, 4, 0, 30),
  exitedAt: at(10, 4, 1),
  finalPnlSol: 0.1,
  finalPnlBps: 2_000,
  peakGainBps: 3_000,
  exitReason: "RATCHET_TIER_1_BREACH",
  finalTier: "TIER_1",
});
export const tradeE = makeTrade({
  symbol: "ECHO",
  enteredAt: at(10, 8, 9, 30),
  exitedAt: at(10, 8, 10),
  finalPnlSol: 0.2,
  finalPnlBps: 4_000,
  peakGainBps: 5_000,
  exitReason: "RATCHET_TIER_1_BREACH",
  finalTier: "TIER_1",
});
export const tradeF = makeTrade({
  symbol: "FOXTROT",
  enteredAt: at(10, 8, 10, 30),
  exitedAt: at(10, 8, 11),
  finalPnlSol: -0.3,
  finalPnlBps: -6_000,
  peakGainBps: 100,
  exitReason: "CATASTROPHIC_HARD_STOP",
  finalTier: "BASELINE",
});

/** Oct 1: +0.3. */
export const sessionOne = makeSession({
  sessionId: "session-one",
  startedAt: at(10, 1, 10),
  endedAt: at(10, 1, 14),
  durationMinutes: 240,
  startingCapitalSol: 10,
  endingCapitalSol: 10.3,
  netPnlSol: 0.3,
  netPnlPct: 3,
  trades: [tradeA, tradeB],
});

/** Oct 3 22:00 to Oct 4 02:00, starting a rounding hair above the last end: no reset. */
export const sessionTwo = makeSession({
  sessionId: "session-two",
  startedAt: at(10, 3, 22),
  endedAt: at(10, 4, 2),
  durationMinutes: 240,
  startingCapitalSol: 10.30002,
  endingCapitalSol: 9.9,
  netPnlSol: -0.4,
  netPnlPct: -3.8835,
  trades: [tradeC, tradeD],
});

/** Oct 5, one minute, no trades. */
export const sessionThree = makeSession({
  sessionId: "session-three",
  startedAt: at(10, 5, 12),
  endedAt: at(10, 5, 12, 1),
  durationMinutes: 1,
  startingCapitalSol: 9.9,
  endingCapitalSol: 9.9,
  netPnlSol: 0,
  netPnlPct: 0,
  trades: [],
});

/** Oct 8, after a wallet reset from 9.9 back to 10. */
export const sessionFour = makeSession({
  sessionId: "session-four",
  startedAt: at(10, 8, 9),
  endedAt: at(10, 8, 12),
  durationMinutes: 180,
  startingCapitalSol: 10,
  endingCapitalSol: 9.9,
  netPnlSol: -0.1,
  netPnlPct: -1,
  trades: [tradeE, tradeF],
});

/** Newest first, as the ledger lists them. */
export const LEDGER: readonly HistoricalSessionSummary[] = [
  sessionFour,
  sessionThree,
  sessionTwo,
  sessionOne,
];
