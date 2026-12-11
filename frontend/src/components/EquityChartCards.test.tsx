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

  it("reaches the dots with Tab, shows the card on focus, acts on Enter and Space, hides on Esc", () => {
    const onSelectTrade = vi.fn();
    renderChart({ onSelectTrade });
    const target = dot("win");
    // Buttons in the tab order, oldest trade first.
    expect(target.tagName).toBe("BUTTON");
    expect(target).not.toHaveAttribute("tabindex", "-1");
    expect(
      screen.getAllByTestId("equity-dot").map((element) => element.dataset.positionId),
    ).toEqual(["win", "loss", "scratch"]);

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
    expect(nowDot).toHaveAttribute("tabindex", "0");
    // Last in the tab order and on top of the trades' targets, as it is last in time.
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
