import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ActiveSessionTelemetry } from "@nexustrade/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EMERGENCY_STOP_CONFIRMATION, TopBar, isSessionRunning } from "./TopBar.js";

const session: ActiveSessionTelemetry = {
  sessionId: "session-test-01",
  status: "RUNNING",
  startedAtMs: 1_000_000,
  durationHours: 4,
  elapsedSeconds: 3_900,
  initialPortfolioSol: 10,
  currentPortfolioSol: 10,
  realizedPnlSol: 0,
  unrealizedPnlSol: 0,
  netSessionPnlSol: 0,
  netSessionPnlPct: 0,
  openPositionCount: 0,
  maxConcurrentPositions: 3,
  closedTradesCount: 0,
  winsCount: 0,
  lossesCount: 0,
  scratchesCount: 0,
  openPositions: [],
  watchlist: [],
  recentActivityLogs: [],
};

function withStatus(status: string): ActiveSessionTelemetry {
  // The dev API passes the daemon's status through, which can be outside the enum ("STOPPED").
  return { ...session, status: status as ActiveSessionTelemetry["status"] };
}

describe("TopBar", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the renamed tabs in order and keeps their ids", () => {
    const onSelectTab = vi.fn();
    render(<TopBar activeTab="HISTORY" onSelectTab={onSelectTab} />);

    const nav = screen.getByRole("navigation", { name: "Main Navigation" });
    const tabs = within(nav).getAllByRole("button");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Overview",
      "History",
      "Filters",
      "Settings",
      "Research",
    ]);
    expect(within(nav).getByRole("button", { name: "History" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    tabs.forEach((tab) => fireEvent.click(tab));
    expect(onSelectTab.mock.calls.map(([id]) => id)).toEqual([
      "ACTIVE_SESSION",
      "HISTORY",
      "FILTERS",
      "SETTINGS",
      "ARCHIVE",
    ]);
  });

  it("shows the Paper badge and the session status with elapsed of planned", () => {
    const { rerender } = render(<TopBar activeTab="ACTIVE_SESSION" onSelectTab={vi.fn()} />);
    expect(screen.getByText("Paper")).toBeDefined();
    expect(screen.getByText("No session")).toBeDefined();

    rerender(<TopBar activeTab="ACTIVE_SESSION" onSelectTab={vi.fn()} session={session} />);
    expect(screen.getByText("Running")).toBeDefined();
    expect(screen.getByText("1h 5m of 4h")).toBeDefined();

    rerender(
      <TopBar
        activeTab="ACTIVE_SESSION"
        onSelectTab={vi.fn()}
        session={{ ...withStatus("STOPPED"), elapsedSeconds: 4_620, durationHours: 24 }}
      />,
    );
    expect(screen.getByText("Stopped")).toBeDefined();
    expect(screen.getByText("1h 17m of 24h")).toBeDefined();
  });

  it.each(["RUNNING", "PAUSED", "EXITING"])("offers Emergency stop while %s", (status) => {
    render(
      <TopBar activeTab="ACTIVE_SESSION" onSelectTab={vi.fn()} session={withStatus(status)} />,
    );
    expect(screen.getByRole("button", { name: "Emergency stop" })).toBeDefined();
    expect(isSessionRunning(withStatus(status))).toBe(true);
  });

  it.each(["IDLE", "COMPLETED", "HALTED", "STOPPED"])("hides Emergency stop when %s", (status) => {
    render(
      <TopBar activeTab="ACTIVE_SESSION" onSelectTab={vi.fn()} session={withStatus(status)} />,
    );
    expect(screen.queryByRole("button", { name: "Emergency stop" })).toBeNull();
    expect(isSessionRunning(withStatus(status))).toBe(false);
  });

  it("hides Emergency stop with no session", () => {
    render(<TopBar activeTab="ACTIVE_SESSION" onSelectTab={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Emergency stop" })).toBeNull();
  });

  it("asks for confirmation, then sends EMERGENCY_STOP", () => {
    const onSendCommand = vi.fn();
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    render(
      <TopBar
        activeTab="ACTIVE_SESSION"
        onSelectTab={vi.fn()}
        session={session}
        onSendCommand={onSendCommand}
      />,
    );
    const stop = screen.getByRole("button", { name: "Emergency stop" });

    fireEvent.click(stop);
    expect(confirm).toHaveBeenCalledWith(EMERGENCY_STOP_CONFIRMATION);
    expect(onSendCommand).not.toHaveBeenCalled();

    fireEvent.click(stop);
    expect(onSendCommand).toHaveBeenCalledTimes(1);
    expect(onSendCommand).toHaveBeenCalledWith("EMERGENCY_STOP");
  });

  it("shows the freshness label beside the status pill, amber once a running feed is stale", () => {
    vi.useFakeTimers();
    try {
      const now = new Date(2026, 11, 10, 14, 5, 30).getTime();
      vi.setSystemTime(now);
      const { rerender } = render(
        <TopBar
          activeTab="ACTIVE_SESSION"
          onSelectTab={vi.fn()}
          session={{ ...session, lastTickAtMs: now - 2_000 }}
        />,
      );
      const label = screen.getByTestId("freshness");
      expect(label).toHaveTextContent("Updated 2s ago");
      expect(label.previousElementSibling).toHaveClass("session-pill");

      act(() => {
        vi.advanceTimersByTime(9_000);
      });
      expect(label).toHaveTextContent("Updated 11s ago");
      expect(label).toHaveClass("stale");

      const last = new Date(2026, 11, 10, 13, 2, 3).getTime();
      rerender(
        <TopBar
          activeTab="ACTIVE_SESSION"
          onSelectTab={vi.fn()}
          session={{ ...withStatus("STOPPED"), lastTickAtMs: last }}
        />,
      );
      expect(screen.getByTestId("freshness")).toHaveTextContent("Updated 13:02:03");
      expect(screen.getByTestId("freshness")).not.toHaveClass("stale");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows Paper, and no speed control, outside demo mode", () => {
    render(<TopBar activeTab="ACTIVE_SESSION" onSelectTab={vi.fn()} session={session} />);
    expect(screen.getByText("Paper")).toHaveClass("paper-badge");
    expect(screen.queryByText("Demo data")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Demo speed" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Demo scenario" })).not.toBeInTheDocument();
  });

  const scenarios = [
    { id: "mixed", label: "Mixed", title: "A choppy session" },
    { id: "profitable", label: "Profitable", title: "A good session" },
  ];

  it("replaces Paper with a Demo data badge and a 1× / 10× control in demo mode", () => {
    const onSpeedChange = vi.fn();
    render(
      <TopBar
        activeTab="ACTIVE_SESSION"
        onSelectTab={vi.fn()}
        session={session}
        demo={{ speed: 1, onSpeedChange, scenario: "mixed", scenarios, onScenarioChange: vi.fn() }}
      />,
    );
    expect(screen.getByText("Demo data")).toHaveClass("demo-badge");
    expect(screen.queryByText("Paper")).not.toBeInTheDocument();

    const speed = screen.getByRole("group", { name: "Demo speed" });
    const [slow, fast] = within(speed).getAllByRole("button");
    expect(slow).toHaveTextContent("1×");
    expect(slow).toHaveAttribute("aria-pressed", "true");
    expect(fast).toHaveTextContent("10×");
    expect(fast).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(fast!);
    expect(onSpeedChange).toHaveBeenCalledWith(10);
  });

  it("puts a Mixed / Profitable scenario picker by the Demo data badge", () => {
    const onScenarioChange = vi.fn();
    render(
      <TopBar
        activeTab="ACTIVE_SESSION"
        onSelectTab={vi.fn()}
        session={session}
        demo={{
          speed: 1,
          onSpeedChange: vi.fn(),
          scenario: "profitable",
          scenarios,
          onScenarioChange,
        }}
      />,
    );
    const picker = screen.getByRole("group", { name: "Demo scenario" });
    expect(picker.previousElementSibling).toBe(screen.getByText("Demo data"));
    const [mixed, profitable] = within(picker).getAllByRole("button");
    expect(mixed).toHaveTextContent("Mixed");
    expect(mixed).toHaveAttribute("aria-pressed", "false");
    expect(profitable).toHaveTextContent("Profitable");
    expect(profitable).toHaveAttribute("aria-pressed", "true");
    expect(mixed).toHaveAttribute(
      "title",
      expect.stringContaining("restarts the demo from 10 SOL"),
    );
    fireEvent.click(mixed!);
    expect(onScenarioChange).toHaveBeenCalledWith("mixed");
  });

  it("offers Skip 30 min in demo mode, disabled once the session has ended", () => {
    const onSkip = vi.fn();
    const demo = {
      speed: 1 as const,
      onSpeedChange: vi.fn(),
      scenario: "profitable",
      scenarios: [{ id: "profitable", label: "Profitable", title: "A good session" }],
      onScenarioChange: vi.fn(),
      onSkip,
    };
    const { rerender } = render(
      <TopBar activeTab="ACTIVE_SESSION" onSelectTab={vi.fn()} demo={{ ...demo, canSkip: true }} />,
    );
    const skip = screen.getByRole("button", { name: "Skip 30 min" });
    expect(skip).toHaveAttribute("title", expect.stringContaining("Same seed, same results"));
    fireEvent.click(skip);
    expect(onSkip).toHaveBeenCalledTimes(1);

    rerender(
      <TopBar
        activeTab="ACTIVE_SESSION"
        onSelectTab={vi.fn()}
        demo={{ ...demo, canSkip: false }}
      />,
    );
    expect(screen.getByRole("button", { name: "Skip 30 min" })).toBeDisabled();

    rerender(<TopBar activeTab="ACTIVE_SESSION" onSelectTab={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Skip 30 min" })).toBeNull();
  });

  it("styles Emergency stop as the red outlined button", () => {
    render(<TopBar activeTab="ACTIVE_SESSION" onSelectTab={vi.fn()} session={session} />);
    const stop = screen.getByRole("button", { name: "Emergency stop" });
    expect(stop).toHaveClass("btn", "btn-stop");
    expect(stop).not.toHaveClass("btn-danger");
  });
});
