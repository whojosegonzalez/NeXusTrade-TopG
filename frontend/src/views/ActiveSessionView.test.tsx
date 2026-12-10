import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { LivePaperPosition } from "@nexustrade/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OverviewSession } from "../sessionTypes.js";
import { ActiveSessionView, positionOpenedAtMs } from "./ActiveSessionView.js";

describe("ActiveSessionView (Overview)", () => {
  afterEach(() => {
    cleanup();
  });

  const startedAtMs = 1_791_926_480_848;

  const mockSession: OverviewSession = {
    sessionId: "session-test-20260925-01",
    status: "RUNNING",
    startedAtMs,
    durationHours: 4,
    elapsedSeconds: 3600,
    initialPortfolioSol: 10.0,
    currentPortfolioSol: 11.25,
    realizedPnlSol: 0.75,
    unrealizedPnlSol: 0.5,
    netSessionPnlSol: 1.25,
    netSessionPnlPct: 12.5,
    openPositionCount: 1,
    maxConcurrentPositions: 3,
    closedTradesCount: 2,
    closedTrades: [
      {
        positionId: "pos-old",
        mintAddress: "Ct6HvaYv79FVwyr73MrEYNvLdtQouLquVmmZnuEkpump",
        symbol: "NEIL",
        entryPriceSol: 0.000001773,
        exitPriceSol: 0.000001591,
        costBasisSol: 0.5,
        proceedsSol: 0.448674,
        realizedPnlSol: -0.051326,
        realizedPnlBps: -1027,
        exitReason: "UNCONFIRMED_PRE_BREAKEVEN_CUT",
        openedAtMs: startedAtMs + 129_000,
        closedAtMs: startedAtMs + 421_000,
      },
      {
        positionId: "pos-new",
        mintAddress: "DxnkB7w6f2eS1nfJH8ER1MeoR3apJZQKKA6sspzFpump",
        symbol: "SEALCAT",
        entryPriceSol: 0.0002924,
        exitPriceSol: 0.0002314,
        costBasisSol: 0.5,
        proceedsSol: 1.3,
        realizedPnlSol: 0.8,
        realizedPnlBps: 16000,
        exitReason: "RATCHET_TIER_1_BREACH",
        openedAtMs: startedAtMs + 1_000_000,
        closedAtMs: startedAtMs + 1_445_000,
      },
    ],
    winsCount: 1,
    lossesCount: 1,
    scratchesCount: 0,
    openPositions: [
      {
        positionId: "pos-001",
        mintAddress: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
        symbol: "POPCAT",
        entryPriceSol: 0.001,
        spotPriceSol: 0.00125,
        peakPriceSol: 0.0013,
        currentPnlBps: 2500,
        peakGainBps: 3000,
        currentStopFloorBps: 2000,
        activeTier: "TIER_1",
        drawdownState: "NORMAL",
        openedAtMs: startedAtMs + 3_000_000,
      },
    ],
    watchlist: [
      {
        poolId: "pool-watch-1",
        mintAddress: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
        symbol: "BONK",
        liquidityUsd: 15000,
        marketCapUsd: 60000,
        lmcRatio: 0.25,
        lpBurnPct: 99.5,
        assetAgeSeconds: 420,
        volume5mUsd: 4500,
        buys5m: 45,
        sells5m: 20,
        buyToSellRatio: 2.25,
        status: "WATCHING",
        discoveredAt: new Date().toISOString(),
        lastEvaluatedAt: new Date().toISOString(),
      },
    ],
    recentActivityLogs: [
      {
        timestamp: startedAtMs + 3_500_000,
        type: "RATCHET",
        message: "POPCAT stop floor advanced to TIER 1 (+20.0%)",
      },
    ],
  };

  it("renders empty state placeholder when session is undefined", () => {
    render(<ActiveSessionView session={undefined} />);
    expect(screen.getByTestId("active-session-view")).toBeDefined();
    expect(
      screen.getByText("No active paper trading daemon running or session state file found."),
    ).toBeDefined();
  });

  it("shows portfolio equity with the session change, and the four figures", () => {
    render(<ActiveSessionView session={mockSession} />);

    const hero = screen.getByRole("region", { name: "Telemetry Banner" });
    expect(within(hero).getByText("11.2500")).toBeDefined();
    const change = within(hero).getByText("+1.2500 SOL (+12.50%)");
    expect(change).toHaveClass("gain");

    const figures = screen.getByRole("region", { name: "Performance Counters" });
    expect(within(figures).getByText("+0.7500 SOL")).toHaveClass("gain");
    expect(within(figures).getByText("of 2 closed")).toBeDefined();
    expect(within(figures).getByText("of 3")).toBeDefined();
    expect(within(figures).getByText("Tokens watched").nextElementSibling).toHaveTextContent("1");
  });

  it("draws the equity chart from the closed trades", () => {
    render(<ActiveSessionView session={mockSession} />);
    expect(screen.getAllByTestId("equity-marker")).toHaveLength(2);
  });

  it("lists open positions with entry → current, P/L, stop floor and hold time", () => {
    render(<ActiveSessionView session={mockSession} />);
    const row = screen.getByTestId("active-pos-pos-001");

    expect(within(row).getByText("POPCAT")).toBeDefined();
    expect(within(row).getByText("Tier 1 locked (+20%)")).toBeDefined();
    expect(within(row).getByText("0.001000 SOL")).toBeDefined();
    expect(within(row).getByText("0.001250 SOL")).toBeDefined();
    expect(within(row).getByText("+25.00%")).toHaveClass("gain");
    expect(within(row).getByText("+20.00%")).toBeDefined();
    expect(within(row).getByText("5.00% away")).toBeDefined();
    expect(within(row).getByText("held 10m")).toBeDefined();
  });

  it("has a one-line empty state with no open positions", () => {
    render(<ActiveSessionView session={{ ...mockSession, openPositions: [] }} />);
    expect(screen.getByText("No open positions.")).toBeDefined();
  });

  it("lists trades newest first with the exit reason in plain words", () => {
    render(<ActiveSessionView session={mockSession} />);
    const trades = screen.getByRole("region", { name: "Closed Trades" });
    const rows = within(trades).getAllByTestId(/^trade-/);

    expect(rows.map((row) => row.dataset.testid)).toEqual(["trade-pos-new", "trade-pos-old"]);
    const [newest, oldest] = rows as [HTMLElement, HTMLElement];
    expect(within(newest).getByText("Tier 1 stop hit")).toBeDefined();
    expect(within(newest).getByText("held 7m 25s")).toBeDefined();
    expect(within(newest).getByText("+0.8000 SOL")).toHaveClass("gain");
    expect(within(newest).getByText("+160.00%")).toBeDefined();
    expect(within(oldest).getByText("Cut before breakeven")).toBeDefined();
    expect(within(oldest).getByText("0.0₅1773")).toBeDefined();
    expect(within(oldest).getByText("0.0₅1591")).toBeDefined();
    expect(within(oldest).getByText("−0.0513 SOL")).toHaveClass("loss");
    expect(within(oldest).getByText("−10.27%")).toHaveClass("loss");
  });

  it("shows trade empty states", () => {
    const { rerender } = render(
      <ActiveSessionView session={{ ...mockSession, closedTrades: [], closedTradesCount: 0 }} />,
    );
    expect(screen.getByText("No closed trades yet.")).toBeDefined();
    expect(
      screen.getByText("No closed trades yet. The equity line starts with the first one."),
    ).toBeDefined();

    const { closedTrades: _omitted, ...withoutTrades } = mockSession;
    void _omitted;
    rerender(<ActiveSessionView session={withoutTrades} />);
    expect(screen.getByText("This session feed doesn't include the closed trades.")).toBeDefined();
  });

  it("folds the raw activity feed under the trades", () => {
    render(<ActiveSessionView session={mockSession} />);
    const trades = screen.getByRole("region", { name: "Closed Trades" });
    const feed = within(trades).getByRole("group", { name: "Activity Feed" });

    expect(feed.tagName).toBe("DETAILS");
    expect(feed).not.toHaveAttribute("open");
    expect(within(feed).getByText("Raw activity (1)")).toBeDefined();
    expect(within(feed).getByText("POPCAT stop floor advanced to TIER 1 (+20.0%)")).toBeDefined();
  });

  it("shows the watchlist", () => {
    render(<ActiveSessionView session={mockSession} />);
    const watchlist = screen.getByRole("region", { name: "Watchlist Table" });
    expect(within(watchlist).getByText("BONK")).toBeDefined();
    expect(within(watchlist).getByText("$15k")).toBeDefined();
  });

  it("does not render Emergency stop, which lives in the top bar", () => {
    render(<ActiveSessionView session={mockSession} />);
    expect(screen.queryByRole("button", { name: /emergency stop/i })).toBeNull();
  });

  it("triggers pause and start exiting commands", () => {
    const onSendCommand = vi.fn();
    render(<ActiveSessionView session={mockSession} onSendCommand={onSendCommand} />);

    fireEvent.click(screen.getByRole("button", { name: "Pause session" }));
    expect(onSendCommand).toHaveBeenCalledWith("PAUSE", undefined);

    fireEvent.click(screen.getByRole("button", { name: "Start exiting" }));
    expect(onSendCommand).toHaveBeenCalledWith("START_EXITING", undefined);
  });

  it("triggers resume command when session is paused", () => {
    const onSendCommand = vi.fn();
    render(
      <ActiveSessionView
        session={{ ...mockSession, status: "PAUSED" }}
        onSendCommand={onSendCommand}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Resume session" }));
    expect(onSendCommand).toHaveBeenCalledWith("RESUME", undefined);
  });

  it("triggers manual market exit for an open position", () => {
    const onSendCommand = vi.fn();
    render(<ActiveSessionView session={mockSession} onSendCommand={onSendCommand} />);

    fireEvent.click(screen.getByRole("button", { name: "Market close position: POPCAT" }));

    expect(onSendCommand).toHaveBeenCalledWith("MANUAL_EXIT", "pos-001");
  });

  it("reads the open time from openedAt when the dev API sends that instead of openedAtMs", () => {
    const fromDevApi = {
      ...mockSession.openPositions[0],
      openedAtMs: undefined,
      openedAt: "2026-10-13T21:23:29.785Z",
    } as unknown as LivePaperPosition;
    expect(positionOpenedAtMs(fromDevApi)).toBe(Date.parse("2026-10-13T21:23:29.785Z"));
    expect(positionOpenedAtMs(mockSession.openPositions[0]!)).toBe(startedAtMs + 3_000_000);
  });
});
