import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App.js";
import { candidates, cohorts, manifest, runs } from "./testing/researchFixtures.js";

describe("App", () => {
  beforeEach(() => {
    // The live pages poll the dev API, which isn't running here: every request fails as it
    // would then, and none leaves the test.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  it("renders traceable cohort, provider, and decision evidence using local-only filters on ARCHIVE tab", async () => {
    render(
      <App load={async () => ({ manifest, runs, cohorts, candidates })} defaultTab="ARCHIVE" />,
    );

    expect(await screen.findByText("PAPER / shadow-only")).toBeDefined();
    expect(screen.getByText("NO_DEFENSIBLE_HYPOTHESIS")).toBeDefined();
    expect(screen.getByText("Outcome label (not an entry input)")).toBeDefined();
    expect(screen.getByText("SCORE_ATTRIBUTION")).toBeDefined();
    expect(screen.getByText("MISSING")).toBeDefined();
    expect(screen.getByText(/StrategyDecision\.quote/)).toBeDefined();
    expect(screen.getByText("Cohort evidence and provenance")).toBeDefined();
    expect(screen.getByText("Selected source-run shares")).toBeDefined();
    expect(screen.getAllByText("Test1: 100.00%")).toHaveLength(3);
    expect(screen.getByText("Pre-registered cohort gates")).toBeDefined();
    expect(screen.getByText("NOT MET")).toBeDefined();
    expect(screen.getByText("Upstream rate limits")).toBeDefined();
    expect(
      screen.getByRole("region", {
        name: "Provider pressure table; scroll horizontally for all columns",
      }),
    ).toHaveClass("provider-table-scroll");
    expect(
      screen.getByRole("row", { name: /Test1.*JUPITER.*RUN_TOTAL.*2.*3.*1.*4.*5.*6.*7 \/ 8/ }),
    ).toBeDefined();
    expect(
      screen.getByRole("row", { name: /Test1.*BIRDEYE.*RUN_TOTAL.*NOT_REPORTED.*NOT_REPORTED/ }),
    ).toBeDefined();
    const sourcePathDisclosure = screen.getAllByText("Show source path")[0]?.closest("details");
    expect(sourcePathDisclosure).not.toHaveAttribute("open");
    expect(screen.getAllByText("phase9.28/test1/runner-output/run.json")).toHaveLength(3);
    expect(screen.getAllByText(/2026-08-18T20:00:00Z.*2026-08-18T22:00:00Z/)).toHaveLength(2);
    expect(screen.getByText("Original decision")).toBeDefined();
    expect(screen.getByText("Original score")).toBeDefined();
    expect(screen.getByText("Original threshold context")).toBeDefined();
    expect(
      screen.getByRole("region", {
        name: "Decision-time facts table; scroll horizontally for all columns",
      }),
    ).toHaveClass("candidate-table-scroll");
    expect(screen.getAllByText("BUY 90 · WATCH 70")).toHaveLength(2);

    fireEvent.change(screen.getByLabelText("Provider pressure evidence"), {
      target: { value: "NOT_REPORTED" },
    });
    expect(screen.getByRole("row", { name: /Test2.*PASS.*0/ })).toBeDefined();
    expect(screen.queryByRole("row", { name: /Test1.*PASS.*34/ })).toBeNull();

    fireEvent.change(screen.getByLabelText("Provider pressure evidence"), {
      target: { value: "ALL" },
    });
    fireEvent.change(screen.getByLabelText("Report kind"), {
      target: { value: "TERMINAL_RUNNER_SUMMARY" },
    });
    expect(screen.getByRole("row", { name: /Test1.*PASS.*34/ })).toBeDefined();

    fireEvent.change(screen.getByLabelText("Report kind"), {
      target: { value: "FAST_ENTRY_ATTRIBUTION_REPORT" },
    });
    expect(screen.getByText("F65E@v1 Phase 9.29 attribution")).toBeDefined();
    expect(screen.getAllByText("FAST_ENTRY_ATTRIBUTION_REPORT")).toHaveLength(2);

    fireEvent.change(screen.getByLabelText("Report kind"), {
      target: { value: "ALL" },
    });
    fireEvent.change(screen.getByLabelText("Display run"), {
      target: { value: "run:phase9-28-test1" },
    });
    expect(screen.queryByRole("row", { name: /Test2.*PASS.*0/ })).toBeNull();

    fireEvent.change(screen.getByLabelText("Display phase"), {
      target: { value: "phase9.29" },
    });
    expect(screen.getByText("F65E@v1 Phase 9.29 attribution")).toBeDefined();
    expect(screen.queryByRole("row", { name: /Test1.*PASS.*34/ })).toBeNull();
  });

  it("navigates across all 4 top-level tabs", async () => {
    render(<App load={async () => ({ manifest, runs, cohorts, candidates })} />);
    const nav = screen.getByRole("navigation", { name: "Main Navigation" });

    // Default tab is Overview (the active session)
    expect(screen.getByTestId("active-session-view")).toBeDefined();
    expect(within(nav).getByRole("button", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    // Switch to History tab
    fireEvent.click(within(nav).getByRole("button", { name: "History" }));
    expect(screen.getByTestId("history-view")).toBeDefined();

    // Switch to Settings tab
    fireEvent.click(within(nav).getByRole("button", { name: "Settings" }));
    expect(screen.getByTestId("settings-view")).toBeDefined();

    // Switch to Research (archive explorer) tab
    fireEvent.click(within(nav).getByRole("button", { name: "Research" }));
    expect(await screen.findByText("PAPER / shadow-only")).toBeDefined();

    // Back to Overview
    fireEvent.click(within(nav).getByRole("button", { name: "Overview" }));
    expect(screen.getByTestId("active-session-view")).toBeDefined();
  });

  it("shows the Paper badge and no Emergency stop without a running session", () => {
    render(<App load={async () => ({ manifest, runs, cohorts, candidates })} />);
    expect(screen.getByText("Paper")).toBeDefined();
    expect(screen.getByText("No session")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Emergency stop" })).toBeNull();
  });
});
