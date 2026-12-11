import type { HistoricalSessionSummary } from "@nexustrade/shared";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FIXTURE_NOW,
  LEDGER,
  at,
  makeSession,
  makeTrade,
  sessionOne,
} from "../testing/historyFixture.js";
import { HistoryView } from "./HistoryView.js";

function figure(label: string) {
  const term = within(screen.getByRole("region", { name: "Headline figures" })).getByText(label, {
    selector: "dt",
  });
  return term.parentElement as HTMLElement;
}

function rows() {
  return screen.queryAllByTestId("session-row");
}

function cells(row: HTMLElement) {
  return within(row).getAllByRole("cell");
}

function rowFor(sessionId: string) {
  const row = rows().find((item) => within(item).queryByText(sessionId));
  if (!row) throw new Error(`no row for ${sessionId}`);
  return row;
}

describe("HistoryView", () => {
  afterEach(() => {
    cleanup();
  });

  it("says so when the ledger is empty", () => {
    render(<HistoryView sessions={[]} nowMs={FIXTURE_NOW} />);
    expect(screen.getByTestId("history-view")).toBeInTheDocument();
    expect(screen.getByText("No past sessions yet.")).toBeInTheDocument();
  });

  it("shows the headline figures", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    expect(figure("Net P/L")).toHaveTextContent("−0.2000 SOL");
    expect(figure("Net P/L")).toHaveTextContent(/−1\.\d\d% time-weighted/);
    expect(figure("Net P/L")).toHaveAttribute(
      "title",
      expect.stringMatching(
        /^Time-weighted return: each session's return .* compounded in order\. The wallet reset between sessions is stepped over/,
      ),
    );
    expect(figure("Win rate (P/L > 0)")).toHaveTextContent("50.0%3 wins · 3 losses");
    expect(figure("Win rate (P/L > 0)")).toHaveAttribute(
      "title",
      expect.stringContaining("a win is a trade closed with P/L above 0 SOL"),
    );
    expect(figure("Trades")).toHaveTextContent("6in 4 sessions");
    expect(figure("Average win")).toHaveTextContent("+0.2667 SOL+53.33%");
    expect(figure("Average loss")).toHaveTextContent("−0.3333 SOL−66.67%");
    expect(figure("Best trade")).toHaveTextContent("+0.5000 SOLALPHA · +100.00%");
    expect(figure("Worst trade")).toHaveTextContent("−0.5000 SOLCHARLIE · −100.00%");
    expect(figure("Worst drawdown")).toHaveTextContent("−6.67%−0.7000 SOL from 10.5000");
  });

  it("breaks the equity line at a wallet reset and labels the break", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    const chart = screen.getByRole("figure", { name: "Cumulative equity chart" });
    expect(within(chart).getAllByTestId("equity-segment")).toHaveLength(2);
    const reset = within(chart).getByTestId("wallet-reset");
    expect(reset).toHaveTextContent("Wallet reset");
    expect(reset.querySelector("title")).toHaveTextContent(
      "Wallet reset on Oct 8: 9.9000 → 10.0000 SOL",
    );
    expect(chart).toHaveTextContent(
      "The line breaks where the wallet was reset between sessions: Wallet reset on Oct 8: 9.9000 → 10.0000 SOL.",
    );
    expect(within(chart).getByRole("img")).toHaveAccessibleName(
      /One wallet reset breaks the line\.$/,
    );
  });

  it("draws one unbroken line when capital chains within rounding", () => {
    // The fixture's second session starts at 10.30002 after the first ended at 10.3.
    render(<HistoryView sessions={LEDGER.slice(1)} nowMs={FIXTURE_NOW} />);
    const chart = screen.getByRole("figure", { name: "Cumulative equity chart" });
    expect(within(chart).getAllByTestId("equity-segment")).toHaveLength(1);
    expect(within(chart).queryByTestId("wallet-reset")).not.toBeInTheDocument();
    expect(chart).not.toHaveTextContent("The line breaks");
  });

  it("labels the calendar by trade close in local time, and counts scratches in words", () => {
    const flat = makeTrade({ tradeId: "flat", exitedAt: at(10, 3, 15), finalPnlSol: 0 });
    render(
      <HistoryView
        sessions={[makeSession({ ...sessionOne, trades: [...sessionOne.trades, flat] })]}
        nowMs={FIXTURE_NOW}
      />,
    );
    const calendar = screen.getByRole("region", { name: "Daily P/L" });
    expect(calendar).toHaveTextContent("By trade close, local time");
    expect(figure("Win rate (P/L > 0)")).toHaveTextContent("1 win · 1 loss · 1 scratch");
    expect(cells(rows()[0]!)[3]).toHaveAttribute("title", "1 win, 1 loss, 1 scratch");
  });

  it("filters the session list to a day picked on the calendar, and clears it", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    expect(rows()).toHaveLength(4);

    const october = screen.getByRole("group", { name: "October 2026" });
    const day = within(october).getByRole("button", { name: /^Oct 4: / });
    expect(day).toHaveAccessibleName("Oct 4: +0.1000 SOL from 1 trade, 1 session");
    expect(day).toHaveClass("gain");
    expect(within(october).getByRole("button", { name: /^Oct 3: / })).toHaveClass("loss");
    expect(within(october).getByRole("button", { name: /^Oct 5: / })).toHaveAccessibleName(
      "Oct 5: no closed trades, 1 session",
    );
    // A day without a session can't be picked.
    expect(within(october).queryByRole("button", { name: /^Oct 2: / })).not.toBeInTheDocument();

    fireEvent.click(day);
    expect(day).toHaveAttribute("aria-pressed", "true");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent("session-two");
    expect(screen.getByTestId("session-count")).toHaveTextContent("1 on Oct 4 · Show all 4");

    fireEvent.click(day);
    expect(day).toHaveAttribute("aria-pressed", "false");
    expect(rows()).toHaveLength(4);

    fireEvent.click(within(october).getByRole("button", { name: /^Oct 1: / }));
    expect(rows().map((row) => cells(row)[0]!.textContent)).toEqual([
      expect.stringContaining("session-one"),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Show all 4" }));
    expect(rows()).toHaveLength(4);
  });

  it("deepens a day's colour with the size of its P/L", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    const october = screen.getByRole("group", { name: "October 2026" });
    const strength = (name: RegExp) =>
      Number(within(october).getByRole("button", { name }).style.getPropertyValue("--strength"));
    // Oct 3 (−0.5) is the largest day; Oct 4 (+0.1) a fifth of it; Oct 5 has no P/L.
    expect(strength(/^Oct 3: /)).toBeCloseTo(0.9, 3);
    expect(strength(/^Oct 4: /)).toBeCloseTo(0.18 + 0.72 * 0.2, 3);
    expect(strength(/^Oct 5: /)).toBe(0);
  });

  it("lists sessions newest first with duration, trades, win rate, P/L and capital", () => {
    render(<HistoryView sessions={[...LEDGER].reverse()} nowMs={FIXTURE_NOW} />);
    expect(rows().map((row) => within(row).getByText(/^session-/).textContent)).toEqual([
      "session-four",
      "session-three",
      "session-two",
      "session-one",
    ]);
    expect(cells(rowFor("session-one")).map((cell) => cell.textContent)).toEqual([
      "Trades of the session started Oct 1, 10:00session-one",
      "4h",
      "2",
      "50.0%",
      "+0.3000 SOL+3.00%",
      "10.0000 → 10.3000",
    ]);
  });

  it("shows — for a session without trades, never 0", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    const [, duration, trades, winRate, pnl, capital] = cells(rowFor("session-three"));
    expect(duration).toHaveTextContent("1m");
    expect(trades).toHaveTextContent(/^—$/);
    expect(winRate).toHaveTextContent(/^—$/);
    expect(pnl).toHaveTextContent(/^—$/);
    expect(capital).toHaveTextContent("9.9000 → 9.9000");

    fireEvent.click(within(rowFor("session-three")).getByRole("button"));
    expect(screen.getByText("No trades in this session.")).toBeInTheDocument();
  });

  it("shows — for every missing field", () => {
    const broken = {
      sessionId: "session-broken",
      startedAt: at(10, 6, 9),
    } as unknown as HistoricalSessionSummary;
    render(<HistoryView sessions={[broken]} nowMs={FIXTURE_NOW} />);
    const [, duration, trades, winRate, pnl, capital] = cells(rowFor("session-broken"));
    for (const cell of [duration, trades, winRate, pnl]) expect(cell).toHaveTextContent(/^—$/);
    expect(capital).toHaveTextContent("— → —");
    expect(figure("Net P/L")).toHaveTextContent(/^Net P\/L—$/);
    expect(figure("Win rate (P/L > 0)")).toHaveTextContent("—No trades");
    expect(figure("Trades")).toHaveTextContent(/^Trades—in 1 session$/);
    expect(figure("Worst drawdown")).toHaveTextContent(/^Worst drawdown—$/);
    expect(screen.getByText("No trades in this range.")).toBeInTheDocument();

    fireEvent.click(within(rowFor("session-broken")).getByRole("button"));
    expect(screen.getByText("This ledger entry doesn't record its trades.")).toBeInTheDocument();
  });

  it("shows — for a trade's missing fields", () => {
    const sparse = makeTrade({
      symbol: "SPARSE",
      entryPriceSol: undefined as unknown as number,
      holdDurationSeconds: undefined as unknown as number,
      peakGainBps: undefined as unknown as number,
      finalTier: undefined as unknown as string,
      exitReason: undefined as unknown as string,
      finalPnlBps: undefined as unknown as number,
    });
    render(
      <HistoryView
        sessions={[makeSession({ sessionId: "session-sparse", trades: [sparse] })]}
        nowMs={FIXTURE_NOW}
      />,
    );
    fireEvent.click(within(rowFor("session-sparse")).getByRole("button"));
    const [, prices, reason, held, pnl, back] = within(
      screen.getByTestId("trade-row"),
    ).getAllByRole("cell");
    expect(prices).toHaveTextContent(/^— → 0\.0₅1100$/);
    expect(reason).toHaveTextContent(/^——$/);
    expect(held).toHaveTextContent(/^—$/);
    expect(pnl).toHaveTextContent(/^\+0\.0500 SOL$/);
    expect(back).toHaveTextContent(/^—$/);
  });

  it("expands a session into its trades, with Birdeye links and the gain given back", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    const toggle = within(rowFor("session-one")).getByRole("button");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const detail = document.getElementById(toggle.getAttribute("aria-controls")!)!;

    const trades = within(detail).getAllByTestId("trade-row");
    expect(trades).toHaveLength(2);
    const link = within(trades[0]!).getByRole("link", { name: "ALPHA" });
    expect(link.getAttribute("href")).toMatch(/^https:\/\/birdeye\.so\/solana\/token\//);
    expect(cells(trades[0]!).map((cell) => cell.textContent)).toEqual([
      "ALPHAClosed Oct 1, 11:00",
      "0.0₅1000 → 0.0₅1100",
      "Tier 2 stop hitFinal tier: Tier 2",
      "1h",
      "+0.5000 SOL+100.00%",
      "20.00 pts0.1000 SOL",
    ]);
    // BRAVO peaked at +3% and closed at −40%: 43 points, 0.215 SOL of a 0.5 SOL position.
    expect(cells(trades[1]!)[2]).toHaveTextContent("Hard stop hitFinal tier: Baseline");
    expect(cells(trades[1]!)[5]).toHaveTextContent("43.00 pts0.2150 SOL");

    fireEvent.click(toggle);
    expect(within(rowFor("session-one")).getByRole("button")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryAllByTestId("trade-row")).toHaveLength(0);
  });

  it("leaves out the entry price, hold time and give-back of written-off and reconciled trades", () => {
    const notRecorded = "Entry price and timing weren't recorded for this trade.";
    // As the daemon writes them: the entry price and time are the last observed ones, and the
    // peak a stand-in.
    const writeOff = makeTrade({
      symbol: "RUGD",
      exitReason: "FINAL_DISPOSAL_RUG_PULL",
      entryPriceSol: 0.0000031,
      exitPriceSol: 0,
      enteredAt: at(10, 3, 10, 50),
      exitedAt: at(10, 3, 11),
      holdDurationSeconds: 600,
      peakGainBps: 0,
      finalPnlBps: -10_000,
      finalPnlSol: -0.5,
      finalTier: "BASELINE",
    });
    const reconciled = makeTrade({
      symbol: "RECO",
      exitReason: "MANUAL_RECONCILIATION",
      entryPriceSol: 0.0000025,
      exitPriceSol: 0.0000026,
      enteredAt: at(10, 3, 11, 50),
      exitedAt: at(10, 3, 12),
      holdDurationSeconds: 600,
      peakGainBps: 400,
      finalPnlBps: 400,
      finalPnlSol: 0.02,
      finalTier: "TIER_1",
    });
    const session = makeSession({
      sessionId: "session-stand-ins",
      startedAt: at(10, 3, 10),
      endedAt: at(10, 3, 14),
      trades: [writeOff, reconciled],
    });
    render(<HistoryView sessions={[session]} nowMs={FIXTURE_NOW} />);
    fireEvent.click(within(rowFor("session-stand-ins")).getByRole("button"));

    const [first, second] = screen.getAllByTestId("trade-row") as [HTMLElement, HTMLElement];
    expect(cells(first).map((cell) => cell.textContent)).toEqual([
      "RUGDClosed Oct 3, 11:00",
      `Exit price 0. ${notRecorded}`,
      "Written offFinal tier: Baseline",
      "—",
      "−0.5000 SOL−100.00%",
      "—",
    ]);
    expect(cells(second).map((cell) => cell.textContent)).toEqual([
      "RECOClosed Oct 3, 12:00",
      `Exit price 0.0₅2600. ${notRecorded}`,
      "Reconciled manuallyFinal tier: Tier 1",
      "—",
      "+0.0200 SOL+4.00%",
      "—",
    ]);
    for (const row of [first, second]) {
      expect(cells(row)[1]).toHaveAttribute("title", expect.stringContaining(notRecorded));
      expect(cells(row)[3]).toHaveAttribute("title", notRecorded);
      expect(cells(row)[5]).toHaveAttribute("title", "Peak not recorded for this trade");
    }
    expect(cells(second)[1]).toHaveAttribute("title", `Exit 0.000002600 SOL. ${notRecorded}`);
  });

  it("shows — for the gain given back by a trade that never rose above its entry", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    fireEvent.click(within(rowFor("session-two")).getByRole("button"));
    const charlie = screen
      .getAllByTestId("trade-row")
      .find((row) => within(row).queryByText("CHARLIE"))!;
    expect(cells(charlie)[5]).toHaveTextContent(/^—$/);
    expect(cells(charlie)[5]).toHaveAttribute("title", "Never above its entry price");
  });

  it("breaks P/L and win rate down by exit reason and by final tier", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    const text = (name: string) =>
      within(screen.getByRole("table", { name }))
        .getAllByTestId("breakdown-row")
        .map((row) => [...row.children].map((cell) => cell.textContent));

    expect(text("By exit reason")).toEqual([
      ["Hard stop hit", "3", "0.0%", "−1.0000 SOL"],
      ["Tier 1 stop hit", "2", "100.0%", "+0.3000 SOL"],
      ["Tier 2 stop hit", "1", "100.0%", "+0.5000 SOL"],
    ]);
    expect(text("By final tier")).toEqual([
      ["Baseline", "3", "0.0%", "−1.0000 SOL"],
      ["Tier 1", "2", "100.0%", "+0.3000 SOL"],
      ["Tier 2", "1", "100.0%", "+0.5000 SOL"],
    ]);
  });

  it("narrows everything to the 1W and 1M ranges", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    const range = screen.getByRole("group", { name: "Range" });
    expect(within(range).getByRole("button", { name: "All" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(within(range).getByRole("button", { name: "1W" }));
    expect(rows()).toHaveLength(3);
    expect(figure("Trades")).toHaveTextContent("4in 3 sessions");
    expect(screen.queryByRole("button", { name: /^Oct 1: / })).not.toBeInTheDocument();

    fireEvent.click(within(range).getByRole("button", { name: "1M" }));
    expect(rows()).toHaveLength(4);
  });

  it("names the last session's date when a range is empty", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW + 60 * 86_400_000} />);
    fireEvent.click(screen.getByRole("button", { name: "1M" }));
    expect(
      screen.getByText("No sessions ended in the last month. The last one ended Oct 8."),
    ).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
  });
});

describe("HistoryView sources", () => {
  afterEach(() => {
    cleanup();
  });

  it("has no Ledger / Archive switch without an archive loader", () => {
    render(<HistoryView sessions={LEDGER} nowMs={FIXTURE_NOW} />);
    expect(screen.queryByRole("group", { name: "Session source" })).not.toBeInTheDocument();
  });

  it("loads the archive once, on request, and switches between the two", async () => {
    const archived = makeSession({ sessionId: "session-archived", trades: [makeTrade()] });
    const loadArchive = vi.fn(() => Promise.resolve([archived]));
    render(<HistoryView sessions={[sessionOne]} loadArchive={loadArchive} nowMs={FIXTURE_NOW} />);
    const source = screen.getByRole("group", { name: "Session source" });
    expect(loadArchive).not.toHaveBeenCalled();
    expect(rows().map((row) => within(row).getByText(/^session-/).textContent)).toEqual([
      "session-one",
    ]);

    fireEvent.click(within(source).getByRole("button", { name: "Archive" }));
    expect(screen.getByText("Loading the archive…")).toBeInTheDocument();
    await act(async () => {});
    expect(rows().map((row) => within(row).getByText(/^session-/).textContent)).toEqual([
      "session-archived",
    ]);

    fireEvent.click(within(source).getByRole("button", { name: "Ledger" }));
    expect(rowFor("session-one")).toBeInTheDocument();
    fireEvent.click(within(source).getByRole("button", { name: "Archive" }));
    expect(rowFor("session-archived")).toBeInTheDocument();
    expect(loadArchive).toHaveBeenCalledTimes(1);
  });

  it("reports a failed archive load and tries again on request", async () => {
    const loadArchive = vi
      .fn<() => Promise<readonly HistoricalSessionSummary[]>>()
      .mockRejectedValueOnce(new Error("HTTP 500."))
      .mockResolvedValueOnce([]);
    render(<HistoryView sessions={[sessionOne]} loadArchive={loadArchive} nowMs={FIXTURE_NOW} />);
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await act(async () => {});
    expect(screen.getByText("Couldn't load the archive. HTTP 500.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {});
    expect(screen.getByText("The archive has no sessions.")).toBeInTheDocument();
    expect(loadArchive).toHaveBeenCalledTimes(2);
  });
});
