import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App.js";
import { TopBar } from "./components/TopBar.js";
import { CONTROLS_NOT_CONNECTED } from "./liveControls.js";
import type { OverviewSession } from "./sessionTypes.js";
import { ActiveSessionView } from "./views/ActiveSessionView.js";

const START_MS = 1_791_926_480_848;

const RUNNING: OverviewSession = {
  sessionId: "session-controls-test",
  status: "RUNNING",
  startedAtMs: START_MS,
  lastTickAtMs: START_MS + 600_000,
  durationHours: 4,
  elapsedSeconds: 600,
  initialPortfolioSol: 10,
  currentPortfolioSol: 10.1,
  realizedPnlSol: 0,
  unrealizedPnlSol: 0.1,
  netSessionPnlSol: 0.1,
  netSessionPnlPct: 1,
  openPositionCount: 1,
  maxConcurrentPositions: 3,
  closedTradesCount: 0,
  closedTrades: [],
  winsCount: 0,
  lossesCount: 0,
  scratchesCount: 0,
  openPositions: [
    {
      positionId: "pos-001",
      mintAddress: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
      symbol: "POPCAT",
      entryPriceSol: 0.001,
      spotPriceSol: 0.0012,
      peakPriceSol: 0.0013,
      currentPnlBps: 2000,
      peakGainBps: 3000,
      currentStopFloorBps: 1000,
      activeTier: "TIER_1",
      drawdownState: "NORMAL",
      openedAtMs: START_MS + 60_000,
      costBasisSol: 0.5,
      tokensHeld: 500,
    },
  ],
  watchlist: [],
  recentActivityLogs: [],
};

const CONTROL_NAMES = ["Pause session", "Start exiting", "Market close position: POPCAT"];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("live session controls", () => {
  it("are shown disabled, described by one note, and never send a command", () => {
    const onSendCommand = vi.fn();
    render(
      <ActiveSessionView
        session={RUNNING}
        onSendCommand={onSendCommand}
        controlsDisabledNote={CONTROLS_NOT_CONNECTED}
      />,
    );

    const notes = screen.getAllByTestId("controls-note");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toHaveTextContent(
      "Not connected yet: the daemon doesn't read these commands. To stop a running session, stop the daemon process.",
    );
    for (const name of CONTROL_NAMES) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(CONTROLS_NOT_CONNECTED);
      fireEvent.click(button);
    }
    expect(onSendCommand).not.toHaveBeenCalled();
  });

  it("disables Resume too, on a paused session", () => {
    render(
      <ActiveSessionView
        session={{ ...RUNNING, status: "PAUSED" }}
        controlsDisabledNote={CONTROLS_NOT_CONNECTED}
      />,
    );
    expect(screen.getByRole("button", { name: "Resume session" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Pause session" })).toBeNull();
  });

  it("shows no note when no control is on the page", () => {
    render(
      <ActiveSessionView
        session={{ ...RUNNING, status: "COMPLETED", openPositions: [], openPositionCount: 0 }}
        controlsDisabledNote={CONTROLS_NOT_CONNECTED}
      />,
    );
    expect(screen.queryByTestId("controls-note")).toBeNull();
    expect(screen.queryAllByRole("button", { name: /Pause|Start exiting|close/ })).toEqual([]);
  });

  it("keeps the controls working without a note, as the demo uses them", () => {
    const onSendCommand = vi.fn();
    render(<ActiveSessionView session={RUNNING} onSendCommand={onSendCommand} />);
    expect(screen.queryByTestId("controls-note")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pause session" }));
    expect(onSendCommand).toHaveBeenCalledWith("PAUSE", undefined);
  });

  it("shows Emergency stop disabled in the top bar, without asking or sending", () => {
    const onSendCommand = vi.fn();
    const confirm = vi.spyOn(window, "confirm");
    render(
      <TopBar
        activeTab="ACTIVE_SESSION"
        onSelectTab={vi.fn()}
        session={RUNNING}
        onSendCommand={onSendCommand}
        controlsDisabledNote={CONTROLS_NOT_CONNECTED}
      />,
    );
    const stop = screen.getByRole("button", { name: "Emergency stop" });
    expect(stop).toBeDisabled();
    expect(stop).toHaveAccessibleDescription(CONTROLS_NOT_CONNECTED);
    expect(stop).toHaveAttribute("title", CONTROLS_NOT_CONNECTED);
    fireEvent.click(stop);
    expect(confirm).not.toHaveBeenCalled();
    expect(onSendCommand).not.toHaveBeenCalled();
  });
});

describe("the live app", () => {
  const requests: Array<{ url: string; method: string }> = [];

  beforeEach(() => {
    requests.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, method: (init?.method ?? "GET").toUpperCase() });
        const body = url === "/api/session/active" ? RUNNING : [];
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("disables every control on a running session and makes no control call", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App load={() => new Promise(() => {})} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });

    expect(screen.getByTestId("controls-note")).toHaveTextContent(CONTROLS_NOT_CONNECTED);
    const header = screen.getByRole("banner");
    const buttons = [
      within(header).getByRole("button", { name: "Emergency stop" }),
      ...CONTROL_NAMES.map((name) => screen.getByRole("button", { name })),
    ];
    for (const button of buttons) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });

    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter((request) => request.url.includes("/api/session/control"))).toEqual([]);
    expect(requests.filter((request) => request.method !== "GET")).toEqual([]);
  });
});
