import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { WatchlistCandidateItem, WatchlistCandidateStatus } from "@nexustrade/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Watchlist, sortWatchlist } from "./Watchlist.js";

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
