import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { App } from "../App.js";
import { DemoApp, demoStartFrom, mountDemo } from "./DemoApp.js";
import { DEMO_SEEDS, createDemoController } from "./controller.js";

/** Every request API the page could use, each recording its calls. */
function watchNetwork() {
  // Never settles: a request, if one were made, would neither succeed nor throw.
  const fetchSpy: Mock = vi.fn(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", fetchSpy);
  const xhrOpen = vi.spyOn(XMLHttpRequest.prototype, "open").mockImplementation(() => {});
  const beacon = vi.fn(() => true);
  Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
  const urls = () => [
    ...fetchSpy.mock.calls.map(([input]) => String(input)),
    ...xhrOpen.mock.calls.map((args) => String(args[1])),
    ...beacon.mock.calls.map((args: unknown[]) => String(args[0])),
  ];
  return { fetchSpy, xhrOpen, beacon, urls };
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("demo mode makes no requests", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 10, 18, 0, 0));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it.each(["?demo=7", "?demo=profitable"])(
    "sends nothing anywhere from %s, through every control and tab",
    (search) => {
      const network = watchNetwork();
      const container = document.body.appendChild(document.createElement("div"));
      let unmount = () => {};
      act(() => {
        unmount = mountDemo(container, search);
      });
      const page = within(container);
      const picker = page.getByRole("group", { name: "Demo scenario" });
      const pressed = within(picker).getByRole("button", { pressed: true });
      expect(pressed).toHaveTextContent(search === "?demo=profitable" ? "Profitable" : "Mixed");

      // Ten minutes in, a few positions are open.
      advance(3_000 * 200);
      expect(page.getByText("Demo data")).toBeInTheDocument();
      expect(page.queryByText("Paper")).not.toBeInTheDocument();
      expect(
        page.getAllByRole("button", { name: /^Market close position:/ }).length,
      ).toBeGreaterThan(0);
      // Made-up tokens are not links.
      expect(container.querySelectorAll("a").length).toBe(0);

      fireEvent.click(page.getByRole("button", { name: "10×" }));
      expect(page.getByRole("button", { name: "10×" })).toHaveAttribute("aria-pressed", "true");
      advance(300 * 50);

      fireEvent.click(page.getByRole("button", { name: "Pause session" }));
      fireEvent.click(page.getByRole("button", { name: "Resume session" }));
      advance(3_000);
      fireEvent.click(page.getAllByRole("button", { name: /^Market close position:/ })[0]!);

      const nav = page.getByRole("navigation", { name: "Main Navigation" });
      for (const tab of ["History", "Filters", "Settings", "Research", "Overview"]) {
        fireEvent.click(within(nav).getByRole("button", { name: tab }));
        advance(3_000);
        expect(container.querySelectorAll("a").length).toBe(0);
      }

      const elapsed = () => container.querySelector(".session-pill-time")?.textContent;
      const before = elapsed();
      fireEvent.click(page.getByRole("button", { name: "Skip 30 min" }));
      expect(elapsed()).not.toBe(before);
      expect(elapsed()).toMatch(/^4\dm/);

      // The equity chart's cards and its link to the Trades table work here too.
      const dots = page.getAllByTestId("equity-dot");
      expect(dots.length).toBeGreaterThan(0);
      const first = dots[0]!;
      fireEvent.pointerEnter(first);
      expect(page.getByTestId("equity-card")).toHaveTextContent(/Win|Loss|Scratch/);
      expect(page.getByTestId("equity-hold")).toBeInTheDocument();
      fireEvent.pointerLeave(first);
      fireEvent.click(first);
      expect(page.getByTestId(`trade-${first.dataset.positionId}`)).toHaveClass("trade-flash");
      const nowDot = page.getByTestId("equity-now-dot");
      act(() => nowDot.focus());
      expect(page.getByTestId("equity-card")).toHaveTextContent(/^Now/);
      fireEvent.keyDown(nowDot, { key: "Escape" });
      expect(page.queryByTestId("equity-card")).not.toBeInTheDocument();
      act(() => nowDot.blur());

      fireEvent.click(page.getByRole("button", { name: "Start exiting" }));
      vi.spyOn(window, "confirm").mockReturnValue(true);
      fireEvent.click(page.getByRole("button", { name: "Emergency stop" }));
      advance(30_000);
      expect(page.queryByRole("button", { name: "Emergency stop" })).not.toBeInTheDocument();

      expect(network.urls()).toEqual([]);
      expect(network.fetchSpy).not.toHaveBeenCalled();
      expect(network.xhrOpen).not.toHaveBeenCalled();
      act(() => unmount());
    },
  );

  it("switches scenarios in place: a fresh 10 SOL session, its own History, still no requests", () => {
    const network = watchNetwork();
    window.history.replaceState(null, "", "/?demo");
    const container = document.body.appendChild(document.createElement("div"));
    let unmount = () => {};
    act(() => {
      unmount = mountDemo(container, window.location.search);
    });
    const page = within(container);
    advance(3_000 * 200);
    const picker = page.getByRole("group", { name: "Demo scenario" });
    const nav = page.getByRole("navigation", { name: "Main Navigation" });

    fireEvent.click(within(nav).getByRole("button", { name: "History" }));
    const mixedRows = page.getAllByTestId("session-row").map((row) => row.textContent);

    fireEvent.click(within(picker).getByRole("button", { name: "Profitable" }));
    expect(within(picker).getByRole("button", { name: "Profitable" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // The address bar keeps the choice for a reload; the page doesn't navigate.
    expect(window.location.search).toBe("?demo=profitable");
    expect(demoStartFrom(window.location.search)).toEqual({ scenario: "profitable" });
    const profitableRows = page.getAllByTestId("session-row").map((row) => row.textContent);
    expect(profitableRows).not.toEqual(mixedRows);

    fireEvent.click(within(nav).getByRole("button", { name: "Overview" }));
    expect(container.querySelector(".hero-value")).toHaveTextContent("10.0000 SOL");
    advance(3_000 * 200);
    fireEvent.click(within(picker).getByRole("button", { name: "Mixed" }));
    expect(window.location.search).toBe("?demo=mixed");
    expect(container.querySelector(".hero-value")).toHaveTextContent("10.0000 SOL");

    expect(network.urls()).toEqual([]);
    act(() => unmount());
  });

  it("would catch the live dashboard's /api/ requests with the same watch", () => {
    const network = watchNetwork();
    render(<App />);
    advance(2_000);
    expect(network.urls().some((url) => url.startsWith("/api/"))).toBe(true);
  });

  it("shows the generated sessions on History, never the real ledger", () => {
    const network = watchNetwork();
    const controller = createDemoController({ seed: 7 });
    render(<DemoApp controller={controller} defaultTab="HISTORY" />);
    expect(screen.getByTestId("history-view")).toBeInTheDocument();
    const rows = screen.getAllByTestId("session-row");
    expect(rows).toHaveLength(controller.getHistory().length);
    for (const row of rows) expect(row).toHaveTextContent(/demo-session-\d\d/);
    // No Ledger / Archive switch: the archive is real data.
    expect(screen.queryByRole("group", { name: "Session source" })).not.toBeInTheDocument();

    // Expanded trades name their made-up tokens without linking them.
    const traded = rows.find((row) => !/—/.test(row.children[2]!.textContent ?? ""))!;
    fireEvent.click(within(traded).getByRole("button"));
    expect(screen.getAllByTestId("trade-row").length).toBeGreaterThan(0);
    expect(document.querySelectorAll("a").length).toBe(0);
    expect(document.querySelector(".trades-table .token-name")).not.toBeNull();
    expect(network.urls()).toEqual([]);
  });
});

describe("demo start", () => {
  it("reads the scenario or a seed from ?demo and falls back to the mixed default", () => {
    expect(demoStartFrom("?demo")).toEqual({ scenario: "mixed" });
    expect(demoStartFrom("?demo=")).toEqual({ scenario: "mixed" });
    expect(demoStartFrom("?demo=profitable")).toEqual({ scenario: "profitable" });
    expect(demoStartFrom("?demo=mixed")).toEqual({ scenario: "mixed" });
    expect(demoStartFrom("?demo=42")).toEqual({ scenario: "mixed", seed: 42 });
    expect(demoStartFrom("?demo=abc")).toEqual({ scenario: "mixed" });
    expect(demoStartFrom("?demo=-1")).toEqual({ scenario: "mixed" });
  });

  it("opens ?demo=profitable on that scenario's fixed seed", () => {
    const controller = createDemoController(demoStartFrom("?demo=profitable"));
    expect(controller.getScenario()).toBe("profitable");
    expect(controller.getSeed()).toBe(DEMO_SEEDS.profitable);
  });
});
