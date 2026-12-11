// Figures for the History view, computed from the past-sessions ledger. The ledger arrives as
// JSON without validation, so every field is checked before use: a missing or non-numeric
// value becomes `undefined`, which the view shows as "—", never as 0.

import type { HistoricalSessionSummary, HistoricalTrade } from "@nexustrade/shared";

/**
 * The ledger rounds capital to 4 decimals, so a session can start a hair away from where the
 * previous one ended. A larger gap is a wallet reset.
 */
export const RESET_TOLERANCE_SOL = 0.0005;

const DAY_MS = 86_400_000;

export type HistoryRange = "1W" | "1M" | "ALL";

export const HISTORY_RANGES: readonly {
  readonly id: HistoryRange;
  readonly label: string;
  readonly days?: number;
  /** "No sessions ended in {words}." */
  readonly words: string;
}[] = [
  { id: "1W", label: "1W", days: 7, words: "the last week" },
  { id: "1M", label: "1M", days: 30, words: "the last month" },
  { id: "ALL", label: "All", words: "the ledger" },
];

export function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function timeOf(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

export function sessionStartMs(session: HistoricalSessionSummary): number | undefined {
  return timeOf(session.startedAt);
}

/** When the session ended; falls back to its start plus its duration, then to its start. */
export function sessionEndMs(session: HistoricalSessionSummary): number | undefined {
  const ended = timeOf(session.endedAt);
  if (ended !== undefined) return ended;
  const started = sessionStartMs(session);
  if (started === undefined) return undefined;
  return finite(session.durationMinutes) ? started + session.durationMinutes * 60_000 : started;
}

/** Duration in seconds, from the recorded minutes or else from the timestamps. */
export function sessionDurationSeconds(session: HistoricalSessionSummary): number | undefined {
  if (finite(session.durationMinutes)) return session.durationMinutes * 60;
  const started = timeOf(session.startedAt);
  const ended = timeOf(session.endedAt);
  return started !== undefined && ended !== undefined ? (ended - started) / 1000 : undefined;
}

/** The session's trades, or undefined when the ledger entry doesn't carry them. */
export function tradesOf(
  session: HistoricalSessionSummary,
): readonly HistoricalTrade[] | undefined {
  return Array.isArray(session.trades) ? session.trades : undefined;
}

/** Trades whose P/L is known, for the figures that add P/L up. */
function scoredTrades(trades: readonly HistoricalTrade[]): HistoricalTrade[] {
  return trades.filter((trade) => finite(trade.finalPnlSol));
}

/**
 * The ledger's own rule (PaperTradingDaemon's winsCount, lossesCount and scratchesCount): a trade
 * wins when its P/L is above 0 SOL, loses below 0, and scratches at exactly 0. Win rate is wins
 * over all trades.
 */
export function isWin(trade: HistoricalTrade): boolean {
  return finite(trade.finalPnlSol) && trade.finalPnlSol > 0;
}

export function isLoss(trade: HistoricalTrade): boolean {
  return finite(trade.finalPnlSol) && trade.finalPnlSol < 0;
}

export type TradeOutcome = "Win" | "Loss" | "Scratch";

/** The same rule for one trade's P/L in SOL; undefined when the P/L isn't a number. */
export function tradeOutcome(pnlSol: number): TradeOutcome | undefined {
  if (!finite(pnlSol)) return undefined;
  if (pnlSol > 0) return "Win";
  if (pnlSol < 0) return "Loss";
  return "Scratch";
}

/**
 * Whether a closed trade's entry price, buy time and peak are stand-ins. The daemon closes a
 * written-off or reconciled position (reconcileUnresolvedPosition) with the last price and time
 * it observed as the entry, and a peak it doesn't know. It picks these trades out by their exit
 * reason, and so does this: it starts with FINAL_DISPOSAL or contains RECONCILIATION. The exit,
 * P/L, size, close time and final tier of such a trade are real.
 */
export function entryNotRecorded(exitReason: unknown): boolean {
  return (
    typeof exitReason === "string" &&
    (exitReason.startsWith("FINAL_DISPOSAL") || exitReason.includes("RECONCILIATION"))
  );
}

/** What the dashboard says in place of a stand-in entry, buy time, hold time and peak. */
export const ENTRY_NOT_RECORDED = "Entry price and timing weren't recorded for this trade.";

/** Words for the rule, for tooltips. */
export const WIN_RULE_WORDS =
  "Counted as the daemon's ledger counts them: a win is a trade closed with P/L above 0 SOL, a loss below 0, and a scratch at exactly 0. Win rate is wins over all trades.";

export interface SessionFigures {
  /** Undefined when neither the trades nor a count were recorded. */
  readonly tradeCount: number | undefined;
  readonly wins: number | undefined;
  readonly losses: number | undefined;
  readonly scratches: number | undefined;
  /** Undefined for a session without trades. */
  readonly winRatePct: number | undefined;
  readonly netPnlSol: number | undefined;
  readonly netPnlPct: number | undefined;
  readonly startSol: number | undefined;
  readonly endSol: number | undefined;
  readonly durationSeconds: number | undefined;
}

export function sessionFigures(session: HistoricalSessionSummary): SessionFigures {
  const trades = tradesOf(session);
  const startSol = finite(session.startingCapitalSol) ? session.startingCapitalSol : undefined;
  const endSol = finite(session.endingCapitalSol) ? session.endingCapitalSol : undefined;

  let tradeCount: number | undefined;
  let wins: number | undefined;
  let losses: number | undefined;
  let scratches: number | undefined;
  if (trades) {
    const scored = scoredTrades(trades);
    tradeCount = trades.length;
    wins = scored.filter(isWin).length;
    losses = scored.filter(isLoss).length;
    scratches = scored.length - wins - losses;
  } else {
    tradeCount = finite(session.totalTrades) ? session.totalTrades : undefined;
    wins = finite(session.winsCount) ? session.winsCount : undefined;
    losses = finite(session.lossesCount) ? session.lossesCount : undefined;
    scratches = finite(session.scratchesCount) ? session.scratchesCount : undefined;
  }
  const counted = (wins ?? 0) + (losses ?? 0) + (scratches ?? 0);
  const winRatePct =
    wins !== undefined && losses !== undefined && counted > 0 ? (wins / counted) * 100 : undefined;

  const netPnlSol = finite(session.netPnlSol)
    ? session.netPnlSol
    : startSol !== undefined && endSol !== undefined
      ? endSol - startSol
      : trades
        ? scoredTrades(trades).reduce((total, trade) => total + trade.finalPnlSol, 0)
        : undefined;
  const netPnlPct = finite(session.netPnlPct)
    ? session.netPnlPct
    : netPnlSol !== undefined && startSol !== undefined && startSol > 0
      ? (netPnlSol / startSol) * 100
      : undefined;

  return {
    tradeCount,
    wins,
    losses,
    scratches,
    winRatePct,
    netPnlSol,
    netPnlPct,
    startSol,
    endSol,
    durationSeconds: sessionDurationSeconds(session),
  };
}

/** Newest first, by start time; sessions without a valid start go last. */
export function sessionsNewestFirst(
  sessions: readonly HistoricalSessionSummary[],
): HistoricalSessionSummary[] {
  return [...sessions].sort(
    (left, right) => (sessionStartMs(right) ?? -Infinity) - (sessionStartMs(left) ?? -Infinity),
  );
}

/** Sessions that ended within the range, counted back from `nowMs`. */
export function sessionsInRange(
  sessions: readonly HistoricalSessionSummary[],
  range: HistoryRange,
  nowMs: number,
): HistoricalSessionSummary[] {
  const days = HISTORY_RANGES.find((option) => option.id === range)?.days;
  if (days === undefined) return [...sessions];
  const cutoff = nowMs - days * DAY_MS;
  return sessions.filter((session) => {
    const ended = sessionEndMs(session);
    return ended !== undefined && ended >= cutoff;
  });
}

export interface TradeAverage {
  readonly sol: number;
  /** Undefined when no trade in the group has a percentage. */
  readonly pct: number | undefined;
}

export interface Drawdown {
  /** Negative: the largest fall from a peak, as a fraction of that peak, in percent. */
  readonly pct: number;
  readonly sol: number;
  readonly peakSol: number;
  readonly troughSol: number;
}

export interface HistorySummary {
  readonly sessionCount: number;
  readonly tradeCount: number | undefined;
  readonly netPnlSol: number | undefined;
  /**
   * Time-weighted return: each session's return compounded in order, so a wallet reset between
   * sessions counts as neither a gain nor a loss.
   */
  readonly netPnlPct: number | undefined;
  /** Wallet resets the time-weighted return steps over. */
  readonly walletResets: number;
  readonly wins: number;
  readonly losses: number;
  readonly scratches: number;
  readonly winRatePct: number | undefined;
  readonly averageWin: TradeAverage | undefined;
  readonly averageLoss: TradeAverage | undefined;
  readonly bestTrade: HistoricalTrade | undefined;
  readonly worstTrade: HistoricalTrade | undefined;
  readonly worstDrawdown: Drawdown | undefined;
}

function average(trades: readonly HistoricalTrade[]): TradeAverage | undefined {
  if (trades.length === 0) return undefined;
  const withPct = trades.filter((trade) => finite(trade.finalPnlBps));
  return {
    sol: trades.reduce((total, trade) => total + trade.finalPnlSol, 0) / trades.length,
    pct:
      withPct.length > 0
        ? withPct.reduce((total, trade) => total + trade.finalPnlBps, 0) / withPct.length / 100
        : undefined,
  };
}

export function summarizeHistory(sessions: readonly HistoricalSessionSummary[]): HistorySummary {
  const figures = sessions.map(sessionFigures);
  const counts = figures.map((figure) => figure.tradeCount).filter(finite);
  const nets = figures.map((figure) => figure.netPnlSol).filter(finite);
  const pcts = oldestFirst(sessions)
    .map((session) => sessionFigures(session).netPnlPct)
    .filter(finite);

  const trades = sessions.flatMap((session) => scoredTrades(tradesOf(session) ?? []));
  const sessionsWithoutTrades = figures.filter((_, index) => !tradesOf(sessions[index]!));
  const wins =
    trades.filter(isWin).length +
    sessionsWithoutTrades.reduce((total, figure) => total + (figure.wins ?? 0), 0);
  const losses =
    trades.filter(isLoss).length +
    sessionsWithoutTrades.reduce((total, figure) => total + (figure.losses ?? 0), 0);
  const scratches =
    trades.filter((trade) => !isWin(trade) && !isLoss(trade)).length +
    sessionsWithoutTrades.reduce((total, figure) => total + (figure.scratches ?? 0), 0);
  const equity = buildHistoryEquity(sessions);

  const byPnl = [...trades].sort((left, right) => right.finalPnlSol - left.finalPnlSol);
  return {
    sessionCount: sessions.length,
    tradeCount: counts.length > 0 ? counts.reduce((total, count) => total + count, 0) : undefined,
    netPnlSol: nets.length > 0 ? nets.reduce((total, net) => total + net, 0) : undefined,
    netPnlPct:
      pcts.length > 0
        ? (pcts.reduce((growth, pct) => growth * (1 + pct / 100), 1) - 1) * 100
        : undefined,
    walletResets: equity.resets.length,
    wins,
    losses,
    scratches,
    winRatePct:
      wins + losses + scratches > 0 ? (wins / (wins + losses + scratches)) * 100 : undefined,
    averageWin: average(trades.filter(isWin)),
    averageLoss: average(trades.filter(isLoss)),
    bestTrade: byPnl[0],
    worstTrade: byPnl.at(-1),
    worstDrawdown: worstDrawdown(equity),
  };
}

function oldestFirst(sessions: readonly HistoricalSessionSummary[]): HistoricalSessionSummary[] {
  return sessionsNewestFirst(sessions).reverse();
}

export interface HistoryEquityPoint {
  readonly t: number;
  readonly equitySol: number;
  readonly sessionId: string;
  /** The trade that closed here; absent on a session's start and end points. */
  readonly trade?: HistoricalTrade;
}

/** A run of sessions whose capital chains from one to the next. */
export interface EquitySegment {
  readonly points: readonly HistoryEquityPoint[];
}

export interface WalletReset {
  readonly t: number;
  readonly fromSol: number;
  readonly toSol: number;
  readonly sessionId: string;
}

export interface HistoryEquity {
  readonly segments: readonly EquitySegment[];
  readonly resets: readonly WalletReset[];
}

/**
 * Cumulative equity across sessions, oldest first: each session's start, every trade's exit
 * and the session's end. Where a session starts with different capital from the previous
 * session's end, the line breaks and the reset is recorded.
 */
export function buildHistoryEquity(sessions: readonly HistoricalSessionSummary[]): HistoryEquity {
  const segments: HistoryEquityPoint[][] = [];
  const resets: WalletReset[] = [];
  let previousEnd: number | undefined;

  for (const session of oldestFirst(sessions)) {
    const startedAt = sessionStartMs(session);
    const startSol = session.startingCapitalSol;
    if (startedAt === undefined || !finite(startSol)) continue;
    const endedAt = Math.max(startedAt, sessionEndMs(session) ?? startedAt);

    const current = segments.at(-1);
    if (
      current &&
      previousEnd !== undefined &&
      Math.abs(startSol - previousEnd) > RESET_TOLERANCE_SOL
    ) {
      resets.push({
        t: startedAt,
        fromSol: previousEnd,
        toSol: startSol,
        sessionId: session.sessionId,
      });
      segments.push([]);
    } else if (!current) {
      segments.push([]);
    }
    const points = segments.at(-1)!;
    points.push({ t: startedAt, equitySol: startSol, sessionId: session.sessionId });

    let equity = startSol;
    const trades = scoredTrades(tradesOf(session) ?? [])
      .map((trade) => ({ trade, t: timeOf(trade.exitedAt) }))
      .filter((item): item is { trade: HistoricalTrade; t: number } => item.t !== undefined)
      .sort((left, right) => left.t - right.t);
    for (const { trade, t } of trades) {
      equity += trade.finalPnlSol;
      points.push({
        t: Math.min(endedAt, Math.max(startedAt, t)),
        equitySol: equity,
        sessionId: session.sessionId,
        trade,
      });
    }
    const endSol = finite(session.endingCapitalSol) ? session.endingCapitalSol : equity;
    points.push({ t: endedAt, equitySol: endSol, sessionId: session.sessionId });
    previousEnd = endSol;
  }

  return { segments: segments.map((points) => ({ points })), resets };
}

/**
 * The largest fall from a running peak, measured within each segment: a wallet reset starts a
 * new peak. Undefined when no trade has been closed.
 */
export function worstDrawdown(equity: HistoryEquity): Drawdown | undefined {
  const hasTrades = equity.segments.some((segment) =>
    segment.points.some((point) => point.trade !== undefined),
  );
  if (!hasTrades) return undefined;
  let worst: Drawdown = { pct: 0, sol: 0, peakSol: 0, troughSol: 0 };
  for (const segment of equity.segments) {
    let peak = -Infinity;
    for (const point of segment.points) {
      peak = Math.max(peak, point.equitySol);
      if (peak <= 0) continue;
      const pct = ((point.equitySol - peak) / peak) * 100;
      if (pct < worst.pct) {
        worst = { pct, sol: point.equitySol - peak, peakSol: peak, troughSol: point.equitySol };
      }
    }
  }
  return worst;
}

/** "2026-10-05" in the browser's time zone. */
export function localDayKey(ms: number): string {
  const date = new Date(ms);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Local midnight at the start of the day, and of the next day. */
export function dayBounds(key: string): { readonly start: number; readonly end: number } {
  const [year, month, day] = key.split("-").map(Number) as [number, number, number];
  return {
    start: new Date(year, month - 1, day).getTime(),
    end: new Date(year, month - 1, day + 1).getTime(),
  };
}

export interface DayPnl {
  readonly key: string;
  /** Sum of the P/L of trades that closed that day; undefined on a day without a closed trade. */
  readonly pnlSol: number | undefined;
  readonly trades: number;
  readonly sessions: number;
}

/** P/L per local day, from each trade's exit time; every day a session ran is listed. */
export function dailyPnl(sessions: readonly HistoricalSessionSummary[]): Map<string, DayPnl> {
  const days = new Map<string, { pnlSol: number | undefined; trades: number; sessions: number }>();
  const entry = (key: string) => {
    let day = days.get(key);
    if (!day) {
      day = { pnlSol: undefined, trades: 0, sessions: 0 };
      days.set(key, day);
    }
    return day;
  };

  for (const session of sessions) {
    const startedAt = sessionStartMs(session);
    if (startedAt === undefined) continue;
    const endedAt = Math.max(startedAt, sessionEndMs(session) ?? startedAt);
    for (let key = localDayKey(startedAt); ; ) {
      entry(key).sessions += 1;
      const next = dayBounds(key).end;
      if (next > endedAt) break;
      key = localDayKey(next);
    }

    const trades = tradesOf(session);
    if (trades) {
      for (const trade of scoredTrades(trades)) {
        const exitedAt = timeOf(trade.exitedAt);
        if (exitedAt === undefined) continue;
        const day = entry(localDayKey(exitedAt));
        day.pnlSol = (day.pnlSol ?? 0) + trade.finalPnlSol;
        day.trades += 1;
      }
    } else {
      // Without its trades, a session's net P/L is placed on the day it ended.
      const net = sessionFigures(session).netPnlSol;
      if (net !== undefined) {
        const day = entry(localDayKey(endedAt));
        day.pnlSol = (day.pnlSol ?? 0) + net;
      }
    }
  }

  return new Map([...days].map(([key, day]) => [key, { key, ...day }]));
}

/** Sessions that were running at any time during the local day. */
export function sessionsOnDay(
  sessions: readonly HistoricalSessionSummary[],
  key: string,
): HistoricalSessionSummary[] {
  const { start, end } = dayBounds(key);
  return sessions.filter((session) => {
    const startedAt = sessionStartMs(session);
    if (startedAt === undefined) return false;
    const endedAt = Math.max(startedAt, sessionEndMs(session) ?? startedAt);
    return startedAt < end && endedAt >= start;
  });
}

export interface BreakdownRow {
  /** The exit reason or tier code; "" when the trade doesn't record one. */
  readonly key: string;
  readonly trades: number;
  readonly wins: number;
  readonly winRatePct: number;
  readonly pnlSol: number;
}

/** Trades, win rate and P/L per group, largest group first. */
export function breakdown(
  trades: readonly HistoricalTrade[],
  keyOf: (trade: HistoricalTrade) => unknown,
): BreakdownRow[] {
  const groups = new Map<string, { trades: number; wins: number; pnlSol: number }>();
  for (const trade of scoredTrades(trades)) {
    const raw = keyOf(trade);
    const key = typeof raw === "string" ? raw : "";
    const group = groups.get(key) ?? { trades: 0, wins: 0, pnlSol: 0 };
    group.trades += 1;
    group.wins += isWin(trade) ? 1 : 0;
    group.pnlSol += trade.finalPnlSol;
    groups.set(key, group);
  }
  return [...groups]
    .map(([key, group]) => ({ key, ...group, winRatePct: (group.wins / group.trades) * 100 }))
    .sort((left, right) => right.trades - left.trades || right.pnlSol - left.pnlSol);
}

const TIER_ORDER = ["BASELINE", "TIER_1", "TIER_2"];

/** By final tier, in tier order; unrecorded or unknown tiers come last. */
export function tierBreakdown(trades: readonly HistoricalTrade[]): BreakdownRow[] {
  const rank = (key: string) => {
    const index = TIER_ORDER.indexOf(key);
    return index < 0 ? TIER_ORDER.length + (key === "" ? 1 : 0) : index;
  };
  return breakdown(trades, (trade) => trade.finalTier).sort(
    (left, right) => rank(left.key) - rank(right.key),
  );
}

const TIER_WORDS: Readonly<Record<string, string>> = {
  BASELINE: "Baseline",
  TIER_1: "Tier 1",
  TIER_2: "Tier 2",
};

export function tierWords(tier: string): string | undefined {
  return TIER_WORDS[tier];
}

export interface GiveBack {
  /** Percentage points between the peak gain and the exit. */
  readonly points: number;
  readonly sol: number | undefined;
}

/**
 * How much of its best gain a trade gave back before it closed. Undefined when the trade was
 * never above its entry, or the peak or exit isn't recorded, or its peak is a stand-in.
 */
export function givenBack(trade: HistoricalTrade): GiveBack | undefined {
  if (entryNotRecorded(trade.exitReason)) return undefined;
  if (!finite(trade.peakGainBps) || !finite(trade.finalPnlBps) || trade.peakGainBps <= 0) {
    return undefined;
  }
  const bps = Math.max(0, trade.peakGainBps - trade.finalPnlBps);
  return {
    points: bps / 100,
    sol: finite(trade.sizeSol) ? (trade.sizeSol * bps) / 10_000 : undefined,
  };
}
