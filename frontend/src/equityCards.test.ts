import { describe, expect, it } from "vitest";

import { cardLabel, nowCard, placeCard, tradeCard } from "./equityCards.js";
import { tradeOutcome } from "./historyStats.js";
import type { SessionClosedTrade } from "./sessionTypes.js";

const BOX = { width: 720, height: 220 };
const CARD = { width: 248, height: 180 };

describe("placing a chart card", () => {
  it("sits to the right of the point, centred on it", () => {
    expect(placeCard({ x: 100, y: 110 }, CARD, BOX)).toEqual({ left: 112, top: 20, side: "right" });
  });

  it("flips to the left of the point near the right edge", () => {
    expect(placeCard({ x: 600, y: 110 }, CARD, BOX)).toEqual({ left: 340, top: 20, side: "left" });
  });

  it("stays inside the chart at the top and bottom edges", () => {
    expect(placeCard({ x: 100, y: 10 }, CARD, BOX).top).toBe(0);
    expect(placeCard({ x: 100, y: 215 }, CARD, BOX).top).toBe(BOX.height - CARD.height);
  });

  it("is clamped inside a chart too narrow for either side", () => {
    const narrow = { width: 380, height: 220 };
    const place = placeCard({ x: 190, y: 110 }, CARD, narrow);
    expect(place.left).toBe(narrow.width - CARD.width);
    expect(place.left + CARD.width).toBeLessThanOrEqual(narrow.width);
  });
});

describe("the win rule for one trade", () => {
  it("is the ledger's: above 0 SOL wins, below loses, exactly 0 scratches", () => {
    expect(tradeOutcome(0.0000001)).toBe("Win");
    expect(tradeOutcome(-0.0000001)).toBe("Loss");
    expect(tradeOutcome(0)).toBe("Scratch");
    expect(tradeOutcome(Number.NaN)).toBeUndefined();
  });
});

describe("card contents", () => {
  const base: SessionClosedTrade = {
    positionId: "p1",
    mintAddress: "Mint1111111111111111111111111111pump",
    entryPriceSol: 0.001,
    exitPriceSol: 0.0011,
    costBasisSol: 0.25,
    proceedsSol: 0.275,
    realizedPnlSol: 0.025,
    realizedPnlBps: 1_000,
    exitReason: "SOMETHING_NEW",
    openedAtMs: 1_000,
    closedAtMs: 61_000,
  };

  it("shows the peak gain and tier the trade records, and leaves out missing ones", () => {
    const labels = (trade: SessionClosedTrade) =>
      tradeCard(trade, 10, 61_000).rows.map((row) => row.label);
    expect(labels(base)).not.toContain("Peak gain");
    expect(labels(base)).not.toContain("Final tier");
    expect(labels({ ...base, finalTier: "BASELINE" })).toContain("Final tier");
    const recorded = tradeCard({ ...base, peakGainBps: 0, finalTier: "TIER_2" }, 10, 61_000);
    expect(recorded.rows.find((row) => row.label === "Peak gain")?.value).toBe("0.00%");
    expect(recorded.rows.find((row) => row.label === "Final tier")?.value).toBe("Tier 2");
  });

  it("puts unknown exit reasons and tiers in sentence case rather than dropping them", () => {
    const card = tradeCard({ ...base, finalTier: "TIER_3" }, 10, 61_000);
    expect(card.rows.find((row) => row.label === "Exit")?.value).toBe("Something new");
    expect(card.rows.find((row) => row.label === "Final tier")?.value).toBe("Tier 3");
  });

  it("puts bought and sold on one row, or shows the one time it has", () => {
    const labels = (trade: SessionClosedTrade) =>
      tradeCard(trade, 10, 61_000).rows.map((row) => row.label);
    expect(labels(base)).toContain("Bought → sold");
    expect(labels(base)).toContain("Held");
    const noOpen = { ...base, openedAtMs: Number.NaN };
    expect(labels(noOpen)).toContain("Sold");
    expect(labels(noOpen)).not.toContain("Held");
  });

  it("doesn't repeat the date when a trade on an earlier day was bought and sold that day", () => {
    const opened = new Date(2026, 11, 10, 23, 6, 30).getTime();
    const closed = new Date(2026, 11, 10, 23, 59, 10).getTime();
    const afterMidnight = new Date(2026, 11, 11, 0, 40).getTime();
    const sameDay = { ...base, openedAtMs: opened, closedAtMs: closed };
    const row = (trade: SessionClosedTrade, now: number) =>
      tradeCard(trade, 10, now).rows.find((entry) => entry.label === "Bought → sold");
    expect(row(sameDay, afterMidnight)?.value).toBe("Dec 10, 23:06 → 23:59");
    expect(row(sameDay, afterMidnight)?.spoken).toBe("Bought Dec 10, 23:06, sold 23:59");
    // Today's trades keep their seconds.
    expect(row(sameDay, closed + 30_000)?.value).toBe("23:06:30 → 23:59:10");
    // Across midnight both dates stay.
    const across = { ...sameDay, closedAtMs: new Date(2026, 11, 11, 0, 5).getTime() };
    expect(row(across, new Date(2026, 11, 12, 9, 0).getTime())?.value).toBe(
      "Dec 10, 23:06 → Dec 11, 00:05",
    );
  });

  it("leaves out Now figures the session doesn't have", () => {
    const card = nowCard({ currentSol: 9.5 });
    expect(card.rows.map((row) => row.label)).toEqual(["Equity"]);
    expect(cardLabel(card)).toBe("Now, open positions at current prices. Equity 9.5000 SOL.");
  });
});
