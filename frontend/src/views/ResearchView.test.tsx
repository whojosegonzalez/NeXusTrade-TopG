import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { candidates, cohorts, manifest, runs } from "../testing/researchFixtures.js";
import { ResearchView, type ResearchFilters } from "./ResearchView.js";

// The fixture was exported 2026-08-18T23:00Z; "now" is 113 days later.
const NOW = Date.parse("2026-12-10T12:00:00.000Z");

const filters: ResearchFilters = {
  phase: "ALL",
  setPhase: vi.fn(),
  runId: "ALL",
  setRunId: vi.fn(),
  reportKind: "ALL",
  setReportKind: vi.fn(),
  providerEvidence: "ALL",
  setProviderEvidence: vi.fn(),
  selectedCandidateId: undefined,
  setSelectedCandidateId: vi.fn(),
};

afterEach(() => {
  cleanup();
});

describe("ResearchView", () => {
  it("says when its data was exported, how long ago, and which phases it holds", () => {
    render(
      <ResearchView
        data={{ manifest, runs, cohorts, candidates }}
        error={undefined}
        nowMs={NOW}
        {...filters}
      />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Research" })).toBeInTheDocument();
    expect(screen.getByTestId("research-scope")).toHaveTextContent(
      "as the dashboard export last wrote them. It isn't refreshed on its own",
    );

    const figures = screen.getByTestId("research-exported").closest("dl")!;
    expect(figures).toHaveAttribute("aria-label", "Research archive");
    const exported = new Date(Date.parse(manifest.generatedAt));
    expect(screen.getByTestId("research-exported")).toHaveTextContent(
      `${exported.toLocaleString("en-US", { month: "short" })} ${exported.getDate()}`,
    );
    expect(within(figures).getByText(/113 days ago$/)).toBeInTheDocument();
    expect(screen.getByTestId("research-phases")).toHaveTextContent("phase9.28, phase9.29");
    expect(within(figures).getByText("2 runs, 1 cohort, 1 candidate")).toBeInTheDocument();
    // The requested includes and the provenance stay below the figures.
    expect(
      within(screen.getByRole("region", { name: "Data provenance" })).getByText(
        "Includes: phase9.28, phase9.29",
      ),
    ).toBeInTheDocument();

    for (const heading of [
      "Archived runs",
      "Outcome labels (later observations, not entry inputs)",
      "Provider pressure",
      "Candidate inspector",
    ]) {
      expect(screen.getByRole("heading", { level: 2, name: heading })).toBeInTheDocument();
    }
    expect(
      screen.getByRole("region", {
        name: "Archived runs table; scroll horizontally for all columns",
      }),
    ).toHaveClass("table-scroll");
  });

  it("shows loading, then an unavailable state, under the same heading", () => {
    const { rerender } = render(
      <ResearchView data={undefined} error={undefined} nowMs={NOW} {...filters} />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Research" })).toBeInTheDocument();
    expect(screen.getByText("Loading local research archive data…")).toBeInTheDocument();

    rerender(
      <ResearchView
        data={undefined}
        error="Dashboard manifest is missing."
        nowMs={NOW}
        {...filters}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "Local dashboard data is unavailable" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Dashboard manifest is missing.")).toBeInTheDocument();
    expect(screen.queryByTestId("research-exported")).toBeNull();
  });
});
