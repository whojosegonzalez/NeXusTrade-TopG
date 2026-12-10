import { describe, expect, it } from "vitest";

import { generateDemoHistory } from "./history.js";
import { DEMO_EXIT_CODES } from "./simulation.js";

const now = Date.UTC(2026, 11, 10, 20, 0, 0);

describe("generated demo history", () => {
  it("repeats exactly for the same seed and time", () => {
    expect(JSON.stringify(generateDemoHistory(5, now))).toBe(
      JSON.stringify(generateDemoHistory(5, now)),
    );
    expect(JSON.stringify(generateDemoHistory(6, now))).not.toBe(
      JSON.stringify(generateDemoHistory(5, now)),
    );
  });

  it("lists past sessions newest first, all before now", () => {
    const sessions = generateDemoHistory(5, now);
    expect(sessions.length).toBe(10);
    const ends = sessions.map((session) => Date.parse(session.endedAt));
    expect([...ends].sort((a, b) => b - a)).toEqual(ends);
    for (const session of sessions) {
      expect(Date.parse(session.endedAt)).toBeLessThan(now);
      expect(session.sessionId).toMatch(/^demo-session-/);
    }
  });

  it("chains capital from session to session, except at one wallet reset", () => {
    const oldestFirst = [...generateDemoHistory(5, now)].reverse();
    expect(oldestFirst[0]!.startingCapitalSol).toBe(10);
    const breaks: string[] = [];
    for (let index = 1; index < oldestFirst.length; index += 1) {
      const previous = oldestFirst[index - 1]!;
      const session = oldestFirst[index]!;
      if (session.startingCapitalSol !== previous.endingCapitalSol) breaks.push(session.sessionId);
    }
    expect(breaks).toEqual(["demo-session-05"]);
    expect(oldestFirst[4]!.startingCapitalSol).toBe(10);
  });

  it("keeps each session's figures consistent with its trades", () => {
    for (const session of generateDemoHistory(5, now)) {
      const trades = session.trades;
      expect(session.totalTrades).toBe(trades.length);
      expect(session.netPnlSol).toBeCloseTo(
        session.endingCapitalSol - session.startingCapitalSol,
        9,
      );
      expect(session.netPnlSol).toBeCloseTo(
        trades.reduce((total, trade) => total + trade.finalPnlSol, 0),
        9,
      );
      // The ledger's rule: a win is any trade with P/L above zero, everything else a loss.
      expect(session.winsCount).toBe(trades.filter((trade) => trade.finalPnlSol > 0).length);
      expect(session.winsCount + session.lossesCount).toBe(trades.length);
      expect(session.scratchesCount).toBe(0);
      for (const trade of trades) {
        const ratio = trade.exitPriceSol / trade.entryPriceSol;
        expect(trade.finalPnlSol).toBeCloseTo(trade.sizeSol * (ratio - 1), 12);
        expect(trade.finalPnlBps).toBe(Math.round((ratio - 1) * 10_000));
        expect(Date.parse(trade.enteredAt)).toBeGreaterThanOrEqual(Date.parse(session.startedAt));
        expect(Date.parse(trade.exitedAt)).toBeLessThanOrEqual(Date.parse(session.endedAt));
        expect(DEMO_EXIT_CODES).toContain(trade.exitReason);
        expect(trade.mintAddress).toMatch(/^DEMO\d{4}x{32}fake$/);
      }
    }
  });

  it("includes one session that never traded", () => {
    const empty = generateDemoHistory(5, now).filter((session) => session.totalTrades === 0);
    expect(empty.map((session) => session.sessionId)).toEqual(["demo-session-04"]);
    expect(empty[0]!.endingCapitalSol).toBe(empty[0]!.startingCapitalSol);
  });
});
