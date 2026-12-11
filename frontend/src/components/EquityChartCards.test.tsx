import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatClockTime } from "../format.js";
import type { SessionClosedTrade } from "../sessionTypes.js";
import { EquityChart } from "./EquityChart.js";

const START_MS = Date.UTC(2026, 11, 10, 15, 0, 0);
const NOW_MS = START_MS + 3_600_000;

function trade(
  id: string,
  closeMinute: number,
  realizedPnlSol: number,
  extra: Partial<SessionClosedTrade> = {},
): SessionClosedTrade {
  const closedAtMs = START_MS + closeMinute * 60_000;
  return {
    positionId: id,
    mintAddress: `${id}MintAddress1111111111111111111111pump`,
    entryPriceSol: 0.000002,
    exitPriceSol: 0.0000018,
    costBasisSol: 0.5,
    proceedsSol: 0.5 + realizedPnlSol,
    realizedPnlSol,
    realizedPnlBps: Math.round((realizedPnlSol / 0.5) * 10_000),
    exitReason: "CATASTROPHIC_HARD_STOP",
    openedAtMs: closedAtMs - 125_000,
    closedAtMs,
    ...extra,
  };
}

const WIN = trade("win", 10, 0.1, {
  symbol: "WINR",
  exitReason: "RATCHET_TIER_1_BREACH",
  exitPriceSol: 0.0000024,
  peakGainBps: 3_150,
  finalTier: "TIER_1",
});
const LOSS = trade("loss", 20, -0.05, { symbol: "LOSR" });
const SCRATCH = trade("scratch", 30, 0, { exitReason: "STAGNANCY_TIMEOUT_EXIT" });
// As the daemon writes them: the entry price and open time are the last observed price and time,
// and the peak is a stand-in (0 for a write-off, max(P/L, 0) for a reconciliation).
const WRITE_OFF = trade("writeoff", 40, -0.5, {
  symbol: "RUGD",
  exitReason: "FINAL_DISPOSAL_RUG_PULL",
  entryPriceSol: 0.0000031,
  exitPriceSol: 0,
  proceedsSol: 0,
  realizedPnlBps: -10_000,
  peakGainBps: 0,
  finalTier: "BASELINE",
  openedAtMs: START_MS + 38 * 60_000,
});
const RECONCILED = trade("reconciled", 50, 0.02, {
  symbol: "RECO",
  exitReason: "MANUAL_RECONCILIATION",
  entryPriceSol: 0.0000025,
  exitPriceSol: 0.0000026,
  realizedPnlBps: 400,
  peakGainBps: 400,
  finalTier: "TIER_1",
  openedAtMs: START_MS + 49 * 60_000,
});
const NOT_RECORDED = "Entry price and timing weren't recorded for this trade.";

function renderChart(
  props: Partial<Parameters<typeof EquityChart>[0]> = {},
  trades: readonly SessionClosedTrade[] = [WIN, LOSS, SCRATCH],
) {
  return render(
    <EquityChart
      startingSol={10}
      startedAtMs={START_MS}
      nowMs={NOW_MS}
      trades={trades}
      closedTradesCount={trades.length}
      currentEquitySol={10.2}
      openPositionCount={2}
      unrealizedPnlSol={0.15}
      {...props}
    />,
  );
}

function dot(positionId: string): HTMLElement {
  const found = screen
    .getAllByTestId("equity-dot")
    .find((element) => element.dataset.positionId === positionId);
  if (!found) throw new Error(`No dot for ${positionId}`);
  return found;
}

/** A pointerdown with its pointer type; jsdom has no PointerEvent, so the type is set by hand. */
function pointerDown(element: Element, pointerType: "mouse" | "touch") {
  const event = createEvent.pointerDown(element);
  Object.defineProperty(event, "pointerType", { value: pointerType });
  fireEvent(element, event);
}

/** The card's rows as label → value, and its head. */
function readCard() {
  const card = screen.getByTestId("equity-card");
  const rows: Record<string, string> = {};
  for (const term of card.querySelectorAll("dt")) {
    rows[term.textContent ?? ""] = term.nextElementSibling?.textContent ?? "";
  }
  return {
    card,
    title: card.querySelector(".equity-card-title")?.textContent,
    badge: card.querySelector(".equity-card-badge"),
    rows,
  };
}

describe("equity chart cards", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows a win's card at once on hover, with every fact the trade carries", () => {
    renderChart();
    expect(screen.queryByTestId("equity-card")).toBeNull();

    fireEvent.pointerEnter(dot("win"), { pointerType: "mouse" });

    const { title, badge, rows } = readCard();
    expect(title).toBe("WINR");
    expect(badge).toHaveTextContent("Win");
    expect(badge).toHaveClass("gain");
    expect(rows).toEqual({
      "P/L": "+0.1000 SOL (+20.00%)",
      Exit: "Tier 1 stop hit",
      "Entry → exit": "0.0₅2000 → 0.0₅2400 SOL",
      Size: "0.5000 SOL",
      "Bought → sold": `${formatClockTime(WIN.openedAtMs, NOW_MS)} → ${formatClockTime(WIN.closedAtMs, NOW_MS)}`,
      Held: "2m 5s",
      "Equity after": "10.1000 SOL",
      "Peak gain": "+31.50%",
      "Final tier": "Tier 1",
    });
  });

  it("shows a loss's card in red, leaving out the peak and tier it doesn't carry", () => {
    renderChart();
    fireEvent.pointerEnter(dot("loss"), { pointerType: "mouse" });

    const { title, badge, rows, card } = readCard();
    expect(title).toBe("LOSR");
    expect(badge).toHaveTextContent("Loss");
    expect(badge).toHaveClass("loss");
    expect(rows["P/L"]).toBe("−0.0500 SOL (−10.00%)");
    expect(rows["Equity after"]).toBe("10.0500 SOL");
    expect(Object.keys(rows)).not.toContain("Peak gain");
    expect(Object.keys(rows)).not.toContain("Final tier");
    // Nothing made up in their place.
    expect(card).not.toHaveTextContent("+0.00%");
    expect(dot("loss").getAttribute("aria-label")).not.toMatch(/Peak|tier/);
  });

  it("calls a trade at exactly 0 SOL a scratch and names it by its short mint", () => {
    renderChart();
    fireEvent.pointerEnter(dot("scratch"), { pointerType: "mouse" });

    const { title, badge, rows } = readCard();
    expect(title).toBe("scra…pump");
    expect(badge).toHaveTextContent("Scratch");
    expect(badge).toHaveClass("flat");
    expect(rows["P/L"]).toBe("0.0000 SOL (0.00%)");
    expect(rows.Exit).toBe("Timed out flat");
  });

  it("gives each dot a label with the same facts, and drops the native tooltip", () => {
    const { container } = renderChart({ onSelectTrade: () => {} });
    expect(container.querySelector("title")).toBeNull();
    expect(dot("win")).toHaveAccessibleName(
      `WINR, win. P/L +0.1000 SOL (+20.00%). Exit Tier 1 stop hit. Entry 0.000002000 SOL, exit 0.000002400 SOL. Size 0.5000 SOL at cost. Bought ${formatClockTime(WIN.openedAtMs, NOW_MS)}, sold ${formatClockTime(WIN.closedAtMs, NOW_MS)}. Held 2m 5s. Equity after 10.1000 SOL. Peak gain +31.50%. Final tier Tier 1. Select to show it in the Trades table.`,
    );
  });

  it("shades the holding period from the buy to the sell while a dot is hovered", () => {
    renderChart();
    expect(screen.queryByTestId("equity-hold")).toBeNull();

    fireEvent.pointerEnter(dot("loss"), { pointerType: "mouse" });
    const hold = screen.getByTestId("equity-hold");
    const marker = screen
      .getAllByTestId("equity-marker")
      .find((element) => element.dataset.positionId === "loss")!;
    const sellX = Number(marker.getAttribute("cx"));
    const x = Number(hold.getAttribute("x"));
    const width = Number(hold.getAttribute("width"));
    expect(x + width).toBeCloseTo(sellX, 1);
    // 125 s of a 60-minute chart (704 px of plot at the fallback width of 720).
    expect(width).toBeCloseTo((125 / 3600) * 704, 0);
    expect(marker).toHaveClass("highlighted");

    fireEvent.pointerLeave(dot("loss"), { pointerType: "mouse" });
    expect(screen.queryByTestId("equity-hold")).toBeNull();
    expect(screen.queryByTestId("equity-card")).toBeNull();
  });

  it("shows a written-off trade's card without its stand-in entry, buy time, hold or peak", () => {
    renderChart({ onSelectTrade: () => {} }, [WIN, WRITE_OFF, RECONCILED]);
    fireEvent.pointerEnter(dot("writeoff"), { pointerType: "mouse" });

    const { title, badge, rows, card } = readCard();
    expect(title).toBe("RUGD");
    expect(badge).toHaveTextContent("Loss");
    expect(rows).toEqual({
      "P/L": "−0.5000 SOL (−100.00%)",
      Exit: "Written off",
      Size: "0.5000 SOL",
      Closed: formatClockTime(WRITE_OFF.closedAtMs, NOW_MS),
      "Equity after": "9.6000 SOL",
      "Final tier": "Baseline",
    });
    expect(card.querySelector(".equity-card-note")).toHaveTextContent(NOT_RECORDED);
    // No holding period: its start is the last time the daemon saw the token, not the buy.
    expect(screen.queryByTestId("equity-hold")).toBeNull();
    expect(
      screen
        .getAllByTestId("equity-marker")
        .find((marker) => marker.dataset.positionId === "writeoff"),
    ).toHaveClass("highlighted");
    expect(dot("writeoff")).toHaveAccessibleName(
      `RUGD, loss. P/L −0.5000 SOL (−100.00%). Exit Written off. Size 0.5000 SOL at cost. Closed ${formatClockTime(WRITE_OFF.closedAtMs, NOW_MS)}. Equity after 9.6000 SOL. Final tier Baseline. ${NOT_RECORDED} Select to show it in the Trades table.`,
    );
  });

  it("shows a reconciled trade's card the same way, with no hold shading on focus", () => {
    renderChart({}, [WIN, WRITE_OFF, RECONCILED]);
    act(() => dot("reconciled").focus());

    const { title, rows, card } = readCard();
    expect(title).toBe("RECO");
    expect(rows).toEqual({
      "P/L": "+0.0200 SOL (+4.00%)",
      Exit: "Reconciled manually",
      Size: "0.5000 SOL",
      Closed: formatClockTime(RECONCILED.closedAtMs, NOW_MS),
      "Equity after": "9.6200 SOL",
      "Final tier": "Tier 1",
    });
    expect(card).toHaveTextContent(NOT_RECORDED);
    expect(card).not.toHaveTextContent(/Entry →|Bought|Held|Peak/);
    expect(dot("reconciled").getAttribute("aria-label")).not.toMatch(
      /Entry 0|Bought|Held|Peak gain/,
    );
    expect(screen.queryByTestId("equity-hold")).toBeNull();

    // A trade with a real entry still gets its shading.
    act(() => dot("win").focus());
    expect(screen.getByTestId("equity-hold")).toBeInTheDocument();
    expect(readCard().card.querySelector(".equity-card-note")).toBeNull();
  });

  it("labels the axis in the app's 24-hour clock", () => {
    const { container } = renderChart();
    const axis = [...container.querySelectorAll("text.equity-axis")].map(
      (text) => text.textContent,
    );
    expect(axis).toEqual([
      "Start 10.0000",
      formatClockTime(START_MS, NOW_MS),
      formatClockTime(NOW_MS, NOW_MS),
    ]);
    expect(axis.join(" ")).not.toMatch(/AM|PM/);
  });

  it("makes the dots one tab stop in a labelled group, on the latest trade at first", () => {
    renderChart({ onSelectTrade: () => {} });
    const group = screen.getByRole("group", { name: /arrow keys/ });
    expect(group).toHaveAccessibleName(
      "3 closed trades on the chart, oldest to newest, then now. Left and right arrow keys move between them; Home and End jump to the first and the last.",
    );
    const nowDot = screen.getByTestId("equity-now-dot");
    expect(within(group).getAllByTestId("equity-dot")).toEqual([
      dot("win"),
      dot("loss"),
      dot("scratch"),
    ]);
    expect([...group.querySelectorAll('[tabindex="0"]')]).toEqual([dot("scratch")]);
    expect([...group.querySelectorAll('[tabindex="-1"]')]).toEqual([
      dot("win"),
      dot("loss"),
      nowDot,
    ]);
    // The figure's tab stops: that one dot, then the range button. Tab leaves the chart.
    const figure = screen.getByRole("figure", { name: "Equity chart" });
    const stops = [...figure.querySelectorAll<HTMLElement>("button, [tabindex]")].filter(
      (element) => element.tabIndex >= 0,
    );
    expect(stops).toEqual([dot("scratch"), screen.getByRole("button", { name: "Session" })]);
  });

  it("moves with the arrow keys in time order, Now last, and with Home and End to the ends", () => {
    renderChart();
    const nowDot = screen.getByTestId("equity-now-dot");
    act(() => dot("scratch").focus());

    // The page doesn't scroll: the keys' defaults are cancelled.
    expect(fireEvent.keyDown(dot("scratch"), { key: "ArrowLeft" })).toBe(false);
    expect(dot("loss")).toHaveFocus();
    expect(readCard().title).toBe("LOSR");
    expect(dot("loss")).toHaveAttribute("tabindex", "0");
    expect(dot("scratch")).toHaveAttribute("tabindex", "-1");

    fireEvent.keyDown(dot("loss"), { key: "Home" });
    expect(dot("win")).toHaveFocus();
    fireEvent.keyDown(dot("win"), { key: "ArrowLeft" });
    expect(dot("win")).toHaveFocus();
    fireEvent.keyDown(dot("win"), { key: "ArrowRight" });
    expect(dot("loss")).toHaveFocus();

    fireEvent.keyDown(dot("loss"), { key: "End" });
    expect(nowDot).toHaveFocus();
    expect(nowDot).toHaveAttribute("tabindex", "0");
    expect(readCard().title).toBe("Now");
    fireEvent.keyDown(nowDot, { key: "ArrowRight" });
    expect(nowDot).toHaveFocus();
    fireEvent.keyDown(nowDot, { key: "ArrowLeft" });
    expect(dot("scratch")).toHaveFocus();
    expect(readCard().title).toBe("scra…pump");
  });

  it("enters on the dot focused last, else on the latest trade as trades arrive", () => {
    const props = {
      startingSol: 10,
      startedAtMs: START_MS,
      nowMs: NOW_MS,
      currentEquitySol: 10.2,
      openPositionCount: 1,
    };
    const later = trade("later", 45, 0.01);
    const { rerender } = render(
      <EquityChart {...props} trades={[WIN, LOSS]} closedTradesCount={2} />,
    );
    expect(dot("loss")).toHaveAttribute("tabindex", "0");
    // Nothing focused yet: a new trade becomes the stop.
    rerender(<EquityChart {...props} trades={[WIN, LOSS, later]} closedTradesCount={3} />);
    expect(dot("later")).toHaveAttribute("tabindex", "0");

    act(() => dot("win").focus());
    act(() => dot("win").blur());
    rerender(<EquityChart {...props} trades={[WIN, LOSS, later, SCRATCH]} closedTradesCount={4} />);
    expect(dot("win")).toHaveAttribute("tabindex", "0");
    expect(document.querySelectorAll('.equity-dots [tabindex="0"]')).toHaveLength(1);
  });

  it("makes the Now dot the stop when no trade has closed", () => {
    renderChart({}, []);
    const nowDot = screen.getByTestId("equity-now-dot");
    expect(nowDot).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("group", { name: "Equity now on the chart." })).toContainElement(
      nowDot,
    );
  });

  it("shows the card on focus, acts on Enter and Space, hides on Esc", () => {
    const onSelectTrade = vi.fn();
    renderChart({ onSelectTrade });
    const target = dot("win");
    expect(target.tagName).toBe("BUTTON");

    act(() => target.focus());
    expect(target).toHaveFocus();
    expect(readCard().title).toBe("WINR");
    expect(screen.getByTestId("equity-hold")).toBeInTheDocument();

    fireEvent.keyDown(target, { key: "Enter" });
    expect(onSelectTrade).toHaveBeenCalledWith("win");
    fireEvent.keyDown(target, { key: " " });
    expect(onSelectTrade).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(target, { key: "Escape" });
    expect(screen.queryByTestId("equity-card")).toBeNull();
    expect(screen.queryByTestId("equity-hold")).toBeNull();
    expect(target).toHaveFocus();

    // Focus on another dot shows its card again.
    act(() => dot("loss").focus());
    expect(readCard().title).toBe("LOSR");
    act(() => dot("loss").blur());
    expect(screen.queryByTestId("equity-card")).toBeNull();
  });

  it("acts on a mouse click, and only shows the card on a first tap", () => {
    const onSelectTrade = vi.fn();
    renderChart({ onSelectTrade });

    pointerDown(dot("loss"), "mouse");
    fireEvent.click(dot("loss"));
    expect(onSelectTrade).toHaveBeenCalledWith("loss");

    onSelectTrade.mockClear();
    pointerDown(dot("win"), "touch");
    fireEvent.click(dot("win"));
    expect(onSelectTrade).not.toHaveBeenCalled();
    expect(readCard().title).toBe("WINR");

    // A second tap on the same dot acts.
    pointerDown(dot("win"), "touch");
    fireEvent.click(dot("win"));
    expect(onSelectTrade).toHaveBeenCalledWith("win");

    // A tap elsewhere puts the card away.
    pointerDown(document.body, "touch");
    expect(screen.queryByTestId("equity-card")).toBeNull();
  });

  it("highlights the dot of a trade picked elsewhere", () => {
    renderChart({ linkedTradeId: "scratch" });
    const markers = screen.getAllByTestId("equity-marker");
    const highlighted = markers.filter((marker) => marker.classList.contains("highlighted"));
    expect(highlighted.map((marker) => marker.dataset.positionId)).toEqual(["scratch"]);
    expect(highlighted[0]).toHaveAttribute("r", "6");
  });

  it("shows the Now card with current equity, unrealized P/L and open positions", () => {
    renderChart();
    const nowDot = screen.getByTestId("equity-now-dot");
    // Last in the arrow keys' order and on top of the trades' targets, as it is last in time.
    const targets = document.querySelectorAll(
      '[data-testid="equity-dot"], [data-testid="equity-now-dot"]',
    );
    expect(targets[targets.length - 1]).toBe(nowDot);
    expect(nowDot).toHaveAccessibleName(
      "Now, open positions at current prices. Equity 10.2000 SOL. Unrealized P/L +0.1500 SOL. Open positions 2.",
    );

    act(() => nowDot.focus());
    const { title, rows, card } = readCard();
    expect(title).toBe("Now");
    expect(within(card).getByText("Open positions at current prices")).toBeInTheDocument();
    expect(rows).toEqual({
      Equity: "10.2000 SOL",
      "Unrealized P/L": "+0.1500 SOL",
      "Open positions": "2",
    });
    expect(screen.queryByTestId("equity-hold")).toBeNull();

    fireEvent.keyDown(nowDot, { key: "Escape" });
    expect(screen.queryByTestId("equity-card")).toBeNull();
  });

  it("leaves a missing unrealized P/L out of the Now card", () => {
    renderChart({ unrealizedPnlSol: undefined });
    fireEvent.pointerEnter(screen.getByTestId("equity-now-dot"), { pointerType: "mouse" });
    expect(Object.keys(readCard().rows)).toEqual(["Equity", "Open positions"]);
  });

  it("has no Now dot without a current equity", () => {
    renderChart({ currentEquitySol: undefined });
    expect(screen.queryByTestId("equity-now-dot")).toBeNull();
  });
});
