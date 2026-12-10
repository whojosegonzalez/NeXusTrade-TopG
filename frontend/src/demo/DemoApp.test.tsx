import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { App } from "../App.js";
import { DemoApp, demoSeedFrom, mountDemo } from "./DemoApp.js";
import { createDemoController } from "./controller.js";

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
  });

  it("sends nothing to /api/ (or anywhere) through every control and tab", () => {
    const network = watchNetwork();
    const container = document.body.appendChild(document.createElement("div"));
    let unmount = () => {};
    act(() => {
      unmount = mountDemo(container, "?demo=7");
    });
    const page = within(container);

    // Run until a few positions are open.
    advance(3_000 * 120);
    expect(page.getByText("Demo data")).toBeInTheDocument();
    expect(page.queryByText("Paper")).not.toBeInTheDocument();
    expect(page.getAllByRole("button", { name: /^Market close position:/ }).length).toBeGreaterThan(
      0,
    );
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
    for (const tab of ["History", "Settings", "Research", "Overview"]) {
      fireEvent.click(within(nav).getByRole("button", { name: tab }));
      advance(3_000);
      expect(container.querySelectorAll("a").length).toBe(0);
    }

    fireEvent.click(page.getByRole("button", { name: "Start exiting" }));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(page.getByRole("button", { name: "Emergency stop" }));
    advance(30_000);
    expect(page.queryByRole("button", { name: "Emergency stop" })).not.toBeInTheDocument();

    expect(network.urls()).toEqual([]);
    expect(network.fetchSpy).not.toHaveBeenCalled();
    expect(network.xhrOpen).not.toHaveBeenCalled();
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

describe("demo seed", () => {
  it("reads the seed from ?demo=<n> and falls back to the default", () => {
    expect(demoSeedFrom("?demo")).toBeUndefined();
    expect(demoSeedFrom("?demo=")).toBeUndefined();
    expect(demoSeedFrom("?demo=42")).toBe(42);
    expect(demoSeedFrom("?demo=abc")).toBeUndefined();
    expect(demoSeedFrom("?demo=-1")).toBeUndefined();
  });
});
