import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { LivePaperPosition } from "@nexustrade/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatClockTime } from "../format.js";
import type { OverviewSession } from "../sessionTypes.js";
import { ActiveSessionView, TRADE_FLASH_MS, positionOpenedAtMs } from "./ActiveSessionView.js";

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
    currentPortfolioSol: 10.875,
    realizedPnlSol: 0.75,
    unrealizedPnlSol: 0.125,
    netSessionPnlSol: 0.875,
    netSessionPnlPct: 8.75,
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
        costBasisSol: 0.5,
        tokensHeld: 500,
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
      {
        timestamp: startedAtMs + 3_000_000,
        type: "BUY",
        message: "bought at 0.001 SOL",
        symbol: "POPCAT",
        mintAddress: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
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

  it("shows the daemon's health quietly when all is well", () => {
    render(
      <ActiveSessionView
        session={{
          ...mockSession,
          consecutiveErrorCount: 0,
          unresolvedPositionCount: 0,
          currentCashSol: 7.925865,
        }}
      />,
    );
    const line = screen.getByTestId("health-line");
    expect(line).toHaveTextContent(
      "Daemon health0 errors in a row0 unresolved positions7.9259 SOL cash",
    );
    expect(line).not.toHaveClass("warn");
  });

  it("turns the health line amber on a tick error or an unresolved position", () => {
    const { rerender } = render(
      <ActiveSessionView
        session={{ ...mockSession, consecutiveErrorCount: 1, unresolvedPositionCount: 0 }}
      />,
    );
    expect(screen.getByTestId("health-line")).toHaveClass("warn");
    expect(screen.getByTestId("health-line")).toHaveTextContent(
      "Daemon health: check1 error in a row0 unresolved positions",
    );

    // A feed that passes the raw snapshot through has the list, not a count.
    rerender(
      <ActiveSessionView
        session={{ ...mockSession, consecutiveErrorCount: 0, unresolvedPositions: [{}] }}
      />,
    );
    expect(screen.getByTestId("health-line")).toHaveClass("warn");
    expect(screen.getByTestId("health-line")).toHaveTextContent("1 unresolved position");
  });

  it("shows — for health figures the feed doesn't have, without turning amber", () => {
    render(<ActiveSessionView session={mockSession} />);
    const line = screen.getByTestId("health-line");
    expect(line).toHaveTextContent("— errors in a row— unresolved positions— SOL cash");
    expect(line).not.toHaveClass("warn");
  });

  it("notes scratches under Wins only when there are some", () => {
    render(<ActiveSessionView session={{ ...mockSession, scratchesCount: 1 }} />);
    const figures = screen.getByRole("region", { name: "Performance Counters" });
    expect(within(figures).getByText(/1 scratch at\s+exactly 0 SOL/)).toBeDefined();
  });

  it("shows portfolio equity with the session change, and the four figures", () => {
    render(<ActiveSessionView session={mockSession} />);

    const hero = screen.getByRole("region", { name: "Telemetry Banner" });
    expect(within(hero).getByText("10.8750")).toBeDefined();
    const change = within(hero).getByText("+0.8750 SOL (+8.75%)");
    expect(change).toHaveClass("gain");

    const figures = screen.getByRole("region", { name: "Performance Counters" });
    const labels = within(figures)
      .getAllByRole("term")
      .map((term) => term.textContent);
    expect(labels).toEqual(["Realized P/L", "Unrealized P/L", "Wins (P/L > 0)", "Open positions"]);
    expect(within(figures).getByText("Wins (P/L > 0)").parentElement).toHaveAttribute(
      "title",
      expect.stringContaining("a win is a trade closed with P/L above 0 SOL"),
    );
    expect(within(figures).queryByText(/scratch/)).not.toBeInTheDocument();
    expect(within(figures).getByText("+0.7500 SOL")).toHaveClass("gain");
    expect(within(figures).getByText("+0.1250 SOL")).toHaveClass("gain");
    expect(within(figures).getByText("of 2 closed")).toBeDefined();
    expect(within(figures).getByText("of 3")).toBeDefined();

    const watchlist = screen.getByRole("region", { name: "Watchlist Table" });
    expect(within(watchlist).getByTestId("watch-count")).toHaveTextContent("1 token watched");
  });

  it("shows the unrealized P/L in the hero while positions are open", () => {
    const { rerender } = render(<ActiveSessionView session={mockSession} />);
    const unrealized = screen.getByTestId("hero-unrealized");
    // 0.125 SOL on 0.5 SOL at cost.
    expect(within(unrealized).getByText("+0.1250 SOL (+25.00%)")).toHaveClass("gain");
    expect(unrealized).toHaveTextContent("unrealized in 1 open position");

    rerender(
      <ActiveSessionView
        session={{ ...mockSession, openPositions: [], openPositionCount: 0, unrealizedPnlSol: 0 }}
      />,
    );
    expect(screen.queryByTestId("hero-unrealized")).toBeNull();
  });

  it("gives the hero's unrealized P/L no percentage when a position's size is missing", () => {
    const { costBasisSol: _cost, tokensHeld: _tokens, ...unsized } = mockSession.openPositions[0]!;
    void _cost;
    void _tokens;
    render(<ActiveSessionView session={{ ...mockSession, openPositions: [unsized] }} />);
    expect(within(screen.getByTestId("hero-unrealized")).getByText("+0.1250 SOL")).toHaveClass(
      "gain",
    );

    // The row falls back to the percentage alone.
    const cell = within(screen.getByTestId("active-pos-pos-001")).getByTestId(
      "position-unrealized",
    );
    expect(cell).toHaveTextContent(/^\+25\.00%$/);
  });

  it("draws the equity chart from the closed trades", () => {
    render(<ActiveSessionView session={mockSession} />);
    expect(screen.getAllByTestId("equity-marker")).toHaveLength(2);
  });

  it("lists open positions with price, unrealized P/L, peak, stop floor, tier and hold time", () => {
    render(<ActiveSessionView session={mockSession} />);
    const row = screen.getByTestId("active-pos-pos-001");

    expect(within(row).getByRole("link", { name: "POPCAT" })).toBeDefined();
    expect(within(row).getByTestId("position-tier")).toHaveTextContent("Tier 1 locked (+20%)");
    expect(within(row).getByText("0.001000 SOL")).toBeDefined();
    expect(within(row).getByText("0.001250 SOL")).toBeDefined();
    // 500 tokens × 0.00125 SOL − 0.5 SOL at cost.
    expect(within(row).getByText("+0.1250 SOL")).toHaveClass("gain");
    expect(within(row).getByText("+25.00%")).toHaveClass("gain");
    expect(within(row).getByTestId("position-peak")).toHaveTextContent("+30.00%");
    expect(within(row).getByTestId("position-stop-floor")).toHaveTextContent("+20.00%");
    expect(within(row).getByText("5.00% above stop")).toBeDefined();
    expect(within(row).getByText("held 10m")).toBeDefined();
    expect(
      within(row).getByRole("img", { name: "Stop floor +20.00%, now +25.00%, peak +30.00%" }),
    ).toBeDefined();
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

  it("shows only the exit price of a written-off or reconciled trade, with no hold time", () => {
    const notRecorded = "Entry price and timing weren't recorded for this trade.";
    // As the daemon writes them: the entry price and open time are the last observed ones.
    const writeOff = {
      positionId: "pos-writeoff",
      mintAddress: "RugdMintAddress11111111111111111111111pump",
      symbol: "RUGD",
      entryPriceSol: 0.0000031,
      exitPriceSol: 0,
      costBasisSol: 0.5,
      proceedsSol: 0,
      realizedPnlSol: -0.5,
      realizedPnlBps: -10_000,
      exitReason: "FINAL_DISPOSAL_RUG_PULL",
      openedAtMs: startedAtMs + 2_000_000,
      closedAtMs: startedAtMs + 2_100_000,
      peakGainBps: 0,
      finalTier: "BASELINE",
    };
    const reconciled = {
      positionId: "pos-reconciled",
      mintAddress: "RecoMintAddress11111111111111111111111pump",
      symbol: "RECO",
      entryPriceSol: 0.0000025,
      exitPriceSol: 0.0000026,
      costBasisSol: 0.5,
      proceedsSol: 0.52,
      realizedPnlSol: 0.02,
      realizedPnlBps: 400,
      exitReason: "MANUAL_RECONCILIATION",
      openedAtMs: startedAtMs + 2_200_000,
      closedAtMs: startedAtMs + 2_300_000,
      peakGainBps: 400,
      finalTier: "TIER_1",
    };
    render(
      <ActiveSessionView
        session={{
          ...mockSession,
          closedTrades: [...mockSession.closedTrades!, writeOff, reconciled],
          closedTradesCount: 4,
        }}
      />,
    );

    for (const [id, words, exitText] of [
      ["pos-writeoff", "Written off", "0"],
      ["pos-reconciled", "Reconciled manually", "0.0₅2600"],
    ] as const) {
      const row = screen.getByTestId(`trade-${id}`);
      expect(within(row).getByText(words)).toBeDefined();
      const cell = within(row).getByTestId("trade-exit-only");
      expect(within(cell).getByText(exitText)).toBeDefined();
      expect(cell).toHaveTextContent(`Exit price ${exitText}`);
      expect(cell).toHaveTextContent(notRecorded);
      expect(row).not.toHaveTextContent("→");
      expect(row).not.toHaveTextContent(/held/);
    }
    // A trade with a real entry keeps both prices and its hold time.
    const sealcat = screen.getByTestId("trade-pos-new");
    expect(within(sealcat).getByText("held 7m 25s")).toBeDefined();
    expect(within(sealcat).queryByTestId("trade-exit-only")).toBeNull();
  });

  it("shows trade empty states", () => {
    const { rerender } = render(
      <ActiveSessionView
        session={{
          ...mockSession,
          closedTrades: [],
          closedTradesCount: 0,
          openPositions: [],
          openPositionCount: 0,
        }}
      />,
    );
    expect(screen.getByText("No closed trades yet.")).toBeDefined();
    expect(
      screen.getByText("No trades yet. The equity line starts with the first position."),
    ).toBeDefined();

    // With a position open and nothing closed, the chart draws the open segment only.
    rerender(
      <ActiveSessionView session={{ ...mockSession, closedTrades: [], closedTradesCount: 0 }} />,
    );
    expect(screen.getByTestId("equity-open")).toBeDefined();
    expect(screen.queryByText(/The equity line starts with the first position/)).toBeNull();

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
    expect(within(feed).getByText("Raw activity (2)")).toBeDefined();
    expect(within(feed).getByText("POPCAT stop floor advanced to TIER 1 (+20.0%)")).toBeDefined();
  });

  it("times the raw activity in the app's 24-hour clock", () => {
    render(<ActiveSessionView session={mockSession} />);
    const feed = screen.getByRole("group", { name: "Activity Feed" });
    const times = [...feed.querySelectorAll("td.activity-time")].map((cell) => cell.textContent);
    // The feed's clock is the session's: started an hour ago, so both entries are today.
    const nowMs = startedAtMs + 3_600_000;
    expect(times).toEqual([
      formatClockTime(startedAtMs + 3_500_000, nowMs),
      formatClockTime(startedAtMs + 3_000_000, nowMs),
    ]);
    for (const time of times) expect(time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it("shows the watchlist", () => {
    render(<ActiveSessionView session={mockSession} />);
    const watchlist = screen.getByRole("region", { name: "Watchlist Table" });
    expect(within(watchlist).getByText("BONK")).toBeDefined();
    expect(within(watchlist).getByText("$15k")).toBeDefined();
  });

  it("makes every token name a Birdeye link that opens in a new tab", () => {
    render(<ActiveSessionView session={mockSession} />);
    const regions: ReadonlyArray<readonly [string, readonly string[]]> = [
      ["Open Positions Grid", ["POPCAT"]],
      ["Closed Trades", ["SEALCAT", "NEIL", "POPCAT"]],
      ["Watchlist Table", ["BONK"]],
    ];
    for (const [region, names] of regions) {
      const links = within(screen.getByRole("region", { name: region })).getAllByRole("link", {
        hidden: true,
      });
      expect(links.map((link) => link.textContent)).toEqual(names);
      for (const link of links) {
        expect(link).toHaveAttribute("target", "_blank");
        expect(link).toHaveAttribute("rel", "noopener noreferrer");
        expect(link).toHaveAttribute("title", `Open ${link.textContent} on Birdeye`);
        expect(link.getAttribute("href")).toMatch(/^https:\/\/birdeye\.so\/solana\/token\//);
        expect(link).toHaveClass("token-link");
        expect(link.querySelector("svg.external-icon")).toHaveAttribute("aria-hidden", "true");
      }
    }
    // The activity entry with a mint is in the folded feed, inside the trades section.
    const feed = screen.getByRole("group", { name: "Activity Feed" });
    expect(within(feed).getByRole("link", { name: "POPCAT", hidden: true })).toHaveAttribute(
      "href",
      "https://birdeye.so/solana/token/7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr?tab=trades&trades_layout=table",
    );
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

  describe("the equity chart and the Trades table", () => {
    const scrollIntoView = vi.fn();
    const chartDot = (positionId: string) =>
      screen
        .getAllByTestId("equity-dot")
        .find((element) => element.dataset.positionId === positionId)!;
    const chartMarker = (positionId: string) =>
      screen
        .getAllByTestId("equity-marker")
        .find((element) => element.dataset.positionId === positionId)!;

    beforeEach(() => {
      vi.useFakeTimers();
      scrollIntoView.mockClear();
      // jsdom has no scrollIntoView.
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
        value: scrollIntoView,
        configurable: true,
        writable: true,
      });
    });
    afterEach(() => {
      vi.useRealTimers();
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });

    it("scrolls to a clicked dot's trade row and highlights it for a few seconds", () => {
      render(<ActiveSessionView session={mockSession} />);
      const row = screen.getByTestId("trade-pos-old");
      expect(row).not.toHaveClass("trade-flash");

      fireEvent.click(chartDot("pos-old"));

      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.contexts[0]).toBe(row);
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
      expect(row).toHaveClass("trade-flash");
      expect(screen.getByTestId("trade-pos-new")).not.toHaveClass("trade-flash");

      act(() => {
        vi.advanceTimersByTime(TRADE_FLASH_MS - 1);
      });
      expect(row).toHaveClass("trade-flash");
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(row).not.toHaveClass("trade-flash");
    });

    it("moves the highlight with Enter on another dot, and restarts it on the same one", () => {
      render(<ActiveSessionView session={mockSession} />);
      fireEvent.click(chartDot("pos-old"));
      act(() => {
        vi.advanceTimersByTime(TRADE_FLASH_MS - 500);
      });
      fireEvent.keyDown(chartDot("pos-new"), { key: "Enter" });
      expect(scrollIntoView.mock.contexts[1]).toBe(screen.getByTestId("trade-pos-new"));
      expect(screen.getByTestId("trade-pos-new")).toHaveClass("trade-flash");
      expect(screen.getByTestId("trade-pos-old")).not.toHaveClass("trade-flash");

      act(() => {
        vi.advanceTimersByTime(TRADE_FLASH_MS - 500);
      });
      fireEvent.click(chartDot("pos-new"));
      act(() => {
        vi.advanceTimersByTime(TRADE_FLASH_MS - 1);
      });
      expect(screen.getByTestId("trade-pos-new")).toHaveClass("trade-flash");
    });

    it("highlights a trade's dot while its row is hovered or focused", () => {
      render(<ActiveSessionView session={mockSession} />);
      const row = screen.getByTestId("trade-pos-new");
      expect(chartMarker("pos-new")).not.toHaveClass("highlighted");

      fireEvent.mouseEnter(row);
      expect(chartMarker("pos-new")).toHaveClass("highlighted");
      expect(chartMarker("pos-old")).not.toHaveClass("highlighted");
      fireEvent.mouseLeave(row);
      expect(chartMarker("pos-new")).not.toHaveClass("highlighted");

      // Focus inside the row, on its Birdeye link, counts too.
      act(() => within(row).getByRole("link", { name: "SEALCAT" }).focus());
      expect(chartMarker("pos-new")).toHaveClass("highlighted");
      act(() => within(row).getByRole("link", { name: "SEALCAT" }).blur());
      expect(chartMarker("pos-new")).not.toHaveClass("highlighted");
    });

    it("shows the Now card from the session's own figures", () => {
      render(<ActiveSessionView session={mockSession} />);
      fireEvent.pointerEnter(screen.getByTestId("equity-now-dot"));
      const card = screen.getByTestId("equity-card");
      expect(card).toHaveTextContent("Equity10.8750 SOL");
      expect(card).toHaveTextContent("Unrealized P/L+0.1250 SOL");
      expect(card).toHaveTextContent("Open positions1");
    });
  });
});
