import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TokenLink, TokenLinksContext, birdeyeTokenUrl } from "./TokenLink.js";

const mint = "Ct6HvaYv79FVwyr73MrEYNvLdtQouLquVmmZnuEkpump";

describe("TokenLink", () => {
  afterEach(() => {
    cleanup();
  });

  it("opens the token on Birdeye in a new tab, without an opener or referrer", () => {
    render(<TokenLink mintAddress={mint} symbol="NEIL" />);
    const link = screen.getByRole("link", { name: "NEIL" });

    expect(link).toHaveAttribute("href", birdeyeTokenUrl(mint));
    expect(link).toHaveAttribute(
      "href",
      `https://birdeye.so/solana/token/${mint}?tab=trades&trades_layout=table`,
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("title", "Open NEIL on Birdeye");
    expect(link).toHaveClass("token-link");
  });

  it("adds a decorative external-link icon", () => {
    render(<TokenLink mintAddress={mint} symbol="NEIL" />);
    const icon = screen.getByRole("link").querySelector("svg");
    expect(icon).toHaveClass("external-icon");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).toHaveAttribute("focusable", "false");
  });

  it("shows plain text, with no link, when links are off (demo mode)", () => {
    render(
      <TokenLinksContext.Provider value={false}>
        <TokenLink mintAddress={mint} symbol="NEIL" />
      </TokenLinksContext.Provider>,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("NEIL")).toHaveClass("token-name");
    expect(screen.getByText("NEIL").tagName).toBe("SPAN");
  });

  it("falls back to the shortened mint when there is no symbol", () => {
    render(<TokenLink mintAddress={mint} />);
    const link = screen.getByRole("link", { name: "Ct6H…pump" });
    expect(link).toHaveAttribute("title", "Open Ct6H…pump on Birdeye");
  });

  it("encodes the mint in the URL", () => {
    expect(birdeyeTokenUrl("a/b c")).toBe(
      "https://birdeye.so/solana/token/a%2Fb%20c?tab=trades&trades_layout=table",
    );
  });
});
