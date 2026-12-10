import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Freshness, STALE_AFTER_MS, freshnessState } from "./Freshness.js";

// Local times, so the clock labels don't depend on the machine's time zone.
const now = new Date(2026, 11, 10, 14, 5, 30).getTime();

describe("freshnessState", () => {
  it("counts the snapshot's age while running and turns stale after 10 s", () => {
    expect(STALE_AFTER_MS).toBe(10_000);
    expect(freshnessState(now - 4_000, now, true)).toEqual({
      text: "Updated 4s ago",
      stale: false,
    });
    expect(freshnessState(now - 10_000, now, true)).toEqual({
      text: "Updated 10s ago",
      stale: false,
    });
    expect(freshnessState(now - 10_500, now, true)).toEqual({
      text: "Updated 10s ago",
      stale: true,
    });
    expect(freshnessState(now - 75_000, now, true)).toEqual({
      text: "Updated 1m 15s ago",
      stale: true,
    });
    // A snapshot stamped a moment ahead of the browser's clock reads as fresh.
    expect(freshnessState(now + 500, now, true)).toEqual({ text: "Updated 0s ago", stale: false });
  });

  it("names the time of the last update once stopped, and never turns stale", () => {
    const sameDay = new Date(2026, 11, 10, 9, 4, 7).getTime();
    expect(freshnessState(sameDay, now, false)).toEqual({ text: "Updated 09:04:07", stale: false });

    const earlier = new Date(2026, 9, 13, 22, 39, 7).getTime();
    expect(freshnessState(earlier, now, false)).toEqual({
      text: "Updated Oct 13, 22:39",
      stale: false,
    });
  });
});

describe("Freshness", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("refreshes every second while running and turns amber past 10 s", () => {
    render(<Freshness lastTickAtMs={now - 4_000} running />);
    const label = screen.getByTestId("freshness");
    expect(label).toHaveTextContent("Updated 4s ago");
    expect(label).not.toHaveClass("stale");
    expect(label.tagName).toBe("TIME");
    expect(label).toHaveAttribute("datetime", new Date(now - 4_000).toISOString());

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(label).toHaveTextContent("Updated 5s ago");

    act(() => {
      vi.advanceTimersByTime(6_000);
    });
    expect(label).toHaveTextContent("Updated 11s ago");
    expect(label).toHaveClass("stale");
    expect(label).toHaveAttribute(
      "title",
      "No new snapshot for over 10 s; the daemon writes one every 3 s",
    );
  });

  it("goes back to fresh when a new snapshot arrives", () => {
    const { rerender } = render(<Freshness lastTickAtMs={now - 12_000} running />);
    expect(screen.getByTestId("freshness")).toHaveClass("stale");

    rerender(<Freshness lastTickAtMs={now - 1_000} running />);
    expect(screen.getByTestId("freshness")).toHaveTextContent("Updated 1s ago");
    expect(screen.getByTestId("freshness")).not.toHaveClass("stale");
  });

  it("shows the time of the last update when stopped and does not tick", () => {
    const last = new Date(2026, 11, 10, 13, 59, 2).getTime();
    render(<Freshness lastTickAtMs={last} running={false} />);
    const label = screen.getByTestId("freshness");
    expect(label).toHaveTextContent("Updated 13:59:02");

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(label).toHaveTextContent("Updated 13:59:02");
    expect(label).not.toHaveClass("stale");
  });

  it("shows nothing when the feed has no snapshot time", () => {
    const { container } = render(<Freshness lastTickAtMs={undefined} running />);
    expect(container).toBeEmptyDOMElement();
  });
});
