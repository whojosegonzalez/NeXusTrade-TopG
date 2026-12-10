import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLiveSessionState } from "../hooks/useLiveSessionState.js";
import type { OverviewPosition, OverviewSession } from "../sessionTypes.js";
import { ActiveSessionView } from "./ActiveSessionView.js";

const startedAtMs = 1_791_926_480_848;

function position(spotPriceSol: number, currentPnlBps: number): OverviewPosition {
  return {
    positionId: "pos-001",
    mintAddress: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
    symbol: "POPCAT",
    entryPriceSol: 0.001,
    spotPriceSol,
    peakPriceSol: 0.0013,
    currentPnlBps,
    peakGainBps: 3000,
    currentStopFloorBps: -800,
    activeTier: "RUNNING",
    drawdownState: "NORMAL",
    openedAtMs: startedAtMs + 60_000,
    costBasisSol: 0.5,
    tokensHeld: 500,
  };
}

function snapshot(
  elapsedSeconds: number,
  unrealizedPnlSol: number,
  open: OverviewPosition,
): OverviewSession {
  return {
    sessionId: "session-poll-test",
    status: "RUNNING",
    startedAtMs,
    lastTickAtMs: startedAtMs + elapsedSeconds * 1000,
    durationHours: 4,
    elapsedSeconds,
    initialPortfolioSol: 10,
    currentPortfolioSol: 10 + unrealizedPnlSol,
    realizedPnlSol: 0,
    unrealizedPnlSol,
    netSessionPnlSol: unrealizedPnlSol,
    netSessionPnlPct: unrealizedPnlSol * 10,
    openPositionCount: 1,
    maxConcurrentPositions: 3,
    closedTradesCount: 0,
    closedTrades: [],
    winsCount: 0,
    lossesCount: 0,
    scratchesCount: 0,
    openPositions: [open],
    watchlist: [],
    recentActivityLogs: [],
  };
}

function Harness({ fetchFn }: { readonly fetchFn: typeof fetch }) {
  const live = useLiveSessionState({ fetchFn, pollIntervalMs: 1000 });
  return <ActiveSessionView session={live.activeSession} />;
}

function jsonResponse(body: unknown): Response {
  return { ok: true, json: () => Promise.resolve(body) } as unknown as Response;
}

describe("Overview polling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("updates the unrealized figures, hero and position row on every poll", async () => {
    const polls = [
      // 500 tokens at 0.00125 against 0.5 SOL at cost: +0.125 SOL, +25%.
      snapshot(600, 0.125, position(0.00125, 2500)),
      // 500 tokens at 0.0009: −0.05 SOL, −10%.
      snapshot(603, -0.05, position(0.0009, -1000)),
    ];
    const urls: string[] = [];
    const fetchFn = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url === "/api/session/active") return Promise.resolve(jsonResponse(polls.shift()));
      return Promise.resolve(jsonResponse([]));
    }) as unknown as typeof fetch;

    render(<Harness fetchFn={fetchFn} />);
    expect(screen.getByText(/No active paper trading daemon/)).toBeDefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const figures = () => screen.getByRole("region", { name: "Performance Counters" });
    const unrealizedFigure = () => within(figures()).getByText("Unrealized P/L").nextElementSibling;
    const row = () => screen.getByTestId("active-pos-pos-001");

    expect(unrealizedFigure()).toHaveTextContent("+0.1250 SOL");
    expect(unrealizedFigure()).toHaveClass("gain");
    expect(screen.getByTestId("hero-unrealized")).toHaveTextContent("+0.1250 SOL (+25.00%)");
    expect(within(row()).getByTestId("position-unrealized")).toHaveTextContent(
      "+0.1250 SOL+25.00%",
    );
    expect(within(row()).getByText("held 9m")).toBeDefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(unrealizedFigure()).toHaveTextContent("−0.0500 SOL");
    expect(unrealizedFigure()).toHaveClass("loss");
    expect(screen.getByTestId("hero-unrealized")).toHaveTextContent("−0.0500 SOL (−10.00%)");
    expect(within(row()).getByTestId("position-unrealized")).toHaveTextContent(
      "−0.0500 SOL−10.00%",
    );
    expect(within(row()).getByText("held 9m 3s")).toBeDefined();
    expect(within(row()).getByTestId("stop-ladder-mark")).toHaveClass("loss");

    // Reading the feed sends nothing back to the daemon.
    expect(urls.filter((url) => url !== "/api/session/active")).toEqual(["/api/session/history"]);
  });
});
