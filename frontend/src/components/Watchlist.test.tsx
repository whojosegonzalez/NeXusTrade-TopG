import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { WatchlistCandidateItem, WatchlistCandidateStatus } from "@nexustrade/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Watchlist, formatLmcPct, sortWatchlist, unrealMetric } from "./Watchlist.js";

function item(
  symbol: string,
  status: WatchlistCandidateStatus,
  overrides: Partial<WatchlistCandidateItem> = {},
): WatchlistCandidateItem {
  return {
    poolId: `pool-${symbol}`,
    mintAddress: `${symbol}Mint1111111111111111111111111111pump`,
    symbol,
    liquidityUsd: 40_812,
    marketCapUsd: 227_700,
    lmcRatio: 0.18,
    lpBurnPct: 100,
    assetAgeSeconds: 2_907,
    volume5mUsd: 23_200,
    buys5m: 1_250,
    sells5m: 300,
    buyToSellRatio: 4.17,
    status,
    discoveredAt: "2026-10-13T21:21:21.000Z",
    lastEvaluatedAt: "2026-10-13T22:38:18.000Z",
    ...overrides,
  };
}

const feed: readonly WatchlistCandidateItem[] = [
  item("DROP1", "DROPPED"),
  item("WATCH1", "WATCHING"),
  item("BOUGHT1", "BUY_TRIGGERED"),
  item("WATCH2", "WATCHING"),
  item("DROP2", "DROPPED"),
  item("BOUGHT2", "BUY_TRIGGERED"),
];

function rowSymbols(): string[] {
  return screen
    .getAllByTestId(/^watchlist-/)
    .map((row) => within(row).getByRole("link").textContent ?? "");
}

describe("Watchlist", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("sorts bought, then watching, then dropped, keeping the feed order within each", () => {
    expect(sortWatchlist(feed).map((entry) => entry.symbol)).toEqual([
      "BOUGHT1",
      "BOUGHT2",
      "WATCH1",
      "WATCH2",
      "DROP1",
      "DROP2",
    ]);
  });

  it("hides dropped tokens behind a toggle", () => {
    render(<Watchlist items={feed} />);
    expect(screen.getByTestId("watch-count")).toHaveTextContent("6 tokens watched · 2 dropped");

    expect(rowSymbols()).toEqual(["BOUGHT1", "BOUGHT2", "WATCH1", "WATCH2"]);
    const toggle = screen.getByRole("button", { name: "Show 2 dropped" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggle);

    expect(rowSymbols()).toEqual(["BOUGHT1", "BOUGHT2", "WATCH1", "WATCH2", "DROP1", "DROP2"]);
    expect(screen.getByRole("button", { name: "Hide dropped" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Hide dropped" }));
    expect(rowSymbols()).toEqual(["BOUGHT1", "BOUGHT2", "WATCH1", "WATCH2"]);
  });

  it("shows short dollar figures, a buy/sell bar with exact numbers, age and a short mint", () => {
    render(<Watchlist items={[item("SEALCAT", "BUY_TRIGGERED")]} />);
    const row = screen.getByTestId("watchlist-pool-SEALCAT");

    expect(within(row).getByText("$40.8k")).toBeDefined();
    expect(within(row).getByText("$227.7k")).toBeDefined();
    expect(within(row).getByText("$23.2k")).toBeDefined();
    expect(within(row).getByText("48m 27s")).toBeDefined();
    expect(within(row).getByText("Bought")).toBeDefined();
    expect(within(row).getByText("SEAL…pump")).toBeDefined();

    const bar = within(row).getByRole("img", { name: "1,250 buys · 300 sells in 5m" });
    expect(bar).toHaveAttribute("title", "1,250 buys · 300 sells in 5m");
    const [buys, sells] = Array.from(bar.children) as HTMLElement[];
    expect(parseFloat(buys!.style.width)).toBeCloseTo((1_250 / 1_550) * 100, 6);
    expect(parseFloat(sells!.style.width)).toBeCloseTo((300 / 1_550) * 100, 6);
    expect(screen.queryByRole("button", { name: /dropped/ })).toBeNull();
  });

  it("shows L/MC, the buy/sell ratio and LP burn compactly", () => {
    render(
      <Watchlist
        items={[
          item("A", "WATCHING"),
          item("B", "WATCHING", { lpBurnPct: 99.54, buyToSellRatio: 0.5, lmcRatio: 1.1008 }),
          item("C", "WATCHING", { lpBurnPct: null, buys5m: 0, sells5m: 0, buyToSellRatio: 1 }),
        ]}
      />,
    );
    const cell = (symbol: string, metric: string) =>
      screen.getByTestId(`watchlist-pool-${symbol}`).querySelector(`[data-metric="${metric}"]`);

    expect(cell("A", "lmc")).toHaveTextContent(/^18%$/);
    expect(cell("A", "lmc")).toHaveAttribute("title", "Liquidity ÷ market cap = 0.18");
    expect(
      within(screen.getByTestId("watchlist-pool-A")).getByTestId("buy-sell-ratio"),
    ).toHaveTextContent("4.17×");
    expect(cell("A", "lpBurn")).toHaveTextContent("100%");
    expect(cell("B", "lmc")).toHaveTextContent(/^110%$/);
    expect(
      within(screen.getByTestId("watchlist-pool-B")).getByTestId("buy-sell-ratio"),
    ).toHaveTextContent("0.50×");
    expect(cell("B", "lpBurn")).toHaveTextContent("99.5%");

    // No trades in 5m: the feed's ratio of 1 is not shown as one.
    const quiet = within(screen.getByTestId("watchlist-pool-C")).getByTestId("buy-sell-ratio");
    expect(quiet).toHaveTextContent(/^—No buys or sells in 5m$/);
    expect(quiet).not.toHaveTextContent("1.00");

    // No reading: a dash with a tooltip, not a number.
    expect(cell("C", "lpBurn")).toHaveTextContent(/^—No LP burn reading$/);
    expect(
      within(cell("C", "lpBurn") as HTMLElement).getByTitle("No LP burn reading"),
    ).toBeDefined();
  });

  it("writes L/MC as a whole percentage, as Settings does", () => {
    expect(formatLmcPct(0.25)).toBe("25%");
    expect(formatLmcPct(0.1792)).toBe("18%");
    expect(formatLmcPct(1.1008)).toBe("110%");
    expect(formatLmcPct(0)).toBe("0%");
  });

  it("gives each dropped token its rejection reason in plain words", () => {
    render(
      <Watchlist
        items={[
          item("AGED", "DROPPED", { rejectionReason: "EXCEEDED_MAX_WATCHLIST_AGE_20M" }),
          item("LP", "DROPPED", { rejectionReason: "REJECTED_UNLOCKED_LP_RISK" }),
          item("ODD", "DROPPED", { rejectionReason: "REJECTED_NO_ACTIVE_DEX_PAIR" }),
          item("BARE", "DROPPED"),
          item("LIVE", "WATCHING", { rejectionReason: "EXCEEDED_MAX_WATCHLIST_AGE_60M" }),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show 4 dropped" }));
    const status = (symbol: string) =>
      within(screen.getByTestId(`watchlist-pool-${symbol}`)).getByTestId("watch-status");

    expect(status("AGED")).toHaveTextContent("Dropped · Older than 20 min");
    expect(status("AGED")).toHaveAttribute("title", "EXCEEDED_MAX_WATCHLIST_AGE_20M");
    expect(status("LP")).toHaveTextContent("Dropped · LP not burned");
    expect(status("ODD")).toHaveTextContent("Dropped · No active dex pair");
    expect(status("BARE")).toHaveTextContent("Dropped · no reason recorded");
    // A reason left on a token that is being watched again is not shown.
    expect(status("LIVE")).toHaveTextContent(/^Watching$/);
    expect(status("LIVE")).not.toHaveAttribute("title");
  });

  it("never shows a PLACEHOLDER or UNAVAILABLE figure as a number", () => {
    render(
      <Watchlist
        items={[
          item("FAKE", "WATCHING", {
            metricProvenance: {
              liquidityUsd: "PLACEHOLDER",
              marketCapUsd: "OBSERVED",
              buys5m: "UNAVAILABLE",
              sells5m: "OBSERVED",
              lpBurnPct: "PLACEHOLDER",
              tokenAgeSec: "UNAVAILABLE",
              volume5mUsd: "DERIVED",
            },
          }),
        ]}
      />,
    );
    const row = screen.getByTestId("watchlist-pool-FAKE");
    const cell = (metric: string) => row.querySelector(`[data-metric="${metric}"]`) as HTMLElement;
    const placeholder = "Placeholder from the data source, not a real reading";
    const unavailable = "Not available from the data source";

    expect(cell("liquidity")).toHaveTextContent(`—${placeholder}`);
    expect(within(cell("liquidity")).getByTitle(placeholder)).toBeDefined();
    // L/MC is derived from the placeholder liquidity, so it is not shown either.
    expect(cell("lmc")).toHaveTextContent(`—${placeholder}`);
    expect(cell("buysSells")).toHaveTextContent(`—${unavailable}`);
    expect(within(row).queryByRole("img")).toBeNull();
    expect(cell("lpBurn")).toHaveTextContent(`—${placeholder}`);
    expect(cell("age")).toHaveTextContent(`—${unavailable}`);

    // Observed and derived figures still show.
    expect(cell("marketCap")).toHaveTextContent("$227.7k");
    expect(cell("volume")).toHaveTextContent("$23.2k");

    // The placeholder values appear nowhere, tooltips included.
    expect(row.innerHTML).not.toContain("40.8k");
    expect(row.innerHTML).not.toContain("40,812");
    expect(row.innerHTML).not.toContain("1,250");
    expect(row.innerHTML).not.toContain("48m");
  });

  it("reports why a figure is not real, with UNAVAILABLE taking precedence", () => {
    const flagged = item("X", "WATCHING", {
      metricProvenance: { buyToSellRatio: "PLACEHOLDER", sells5m: "UNAVAILABLE" },
    });
    expect(unrealMetric(flagged, "ratio")).toBe("UNAVAILABLE");
    expect(unrealMetric(flagged, "liquidity")).toBeUndefined();
    expect(unrealMetric(item("Y", "WATCHING"), "ratio")).toBeUndefined();
  });

  it("copies the full mint address", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<Watchlist items={[item("NEIL", "WATCHING")]} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy mint address of NEIL" }));

    expect(writeText).toHaveBeenCalledWith("NEILMint1111111111111111111111111111pump");
    await waitFor(() => expect(screen.getByRole("button", { name: "Copied" })).toBeDefined());
  });

  it("has a one-line empty state", () => {
    render(<Watchlist items={[]} />);
    expect(screen.getByText("Nothing on the watchlist yet.")).toBeDefined();
  });
});
