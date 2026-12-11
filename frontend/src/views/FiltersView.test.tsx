import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TokenLinksContext } from "../components/TokenLink.js";
import type { ObservationReport, ObservationReportResult } from "../observationReport.js";
import { FiltersView } from "./FiltersView.js";

const NOW = Date.UTC(2026, 11, 10, 20, 0, 0);

// Shaped like the daemon's report, trimmed.
const REPORT: ObservationReport = {
  generatedAt: "2026-10-13T22:39:07.964Z",
  totalCandidatesObserved: 41,
  executedBuysCount: 2,
  watchlistRadarCount: 4,
  filteredRejectedCount: 35,
  rejectionReasonBreakdown: {
    EXCEEDED_MAX_WATCHLIST_AGE_20M: 3,
    FAILED_BASELINE_SCANNER_PRESCREEN: 29,
    EXCEEDED_MAX_ESTABLISHED_AGE_2H: 1,
    EXCEEDED_MAX_WATCHLIST_AGE_60M: 2,
  },
  missedWinners: [
    {
      symbol: "FLOYD",
      mintAddress: "Gjd3JUbNG2C3n5Ww98SfPxyWaqvDk2BkiKongGwEpump",
      cohort: "FILTERED_REJECTED",
      rejectionReason: "EXCEEDED_MAX_ESTABLISHED_AGE_2H",
      peakGainPct: 17_179.76,
      durationMinutes: 77,
    },
    {
      symbol: "RADAR",
      mintAddress: "RadarMint1111111111111111111111111111111111",
      cohort: "WATCHLIST_RADAR",
      peakGainPct: 22.5,
    },
  ],
  avoidedRugs: [
    {
      symbol: "RAY",
      mintAddress: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
      rejectionReason: "FAILED_BASELINE_SCANNER_PRESCREEN",
      maxLossPct: -94.86,
    },
  ],
};

function figure(label: string) {
  const counts = screen.getByRole("region", { name: "Candidate counts" });
  return within(counts).getByText(label, { selector: "dt" }).parentElement as HTMLElement;
}

async function renderLoaded(result: Promise<ObservationReportResult>) {
  const load = vi.fn(() => result);
  await act(async () => {
    render(<FiltersView load={load} nowMs={NOW} />);
  });
  return load;
}

describe("FiltersView", () => {
  afterEach(() => {
    cleanup();
  });

  it("labels the report as the latest session's, with when it was generated", async () => {
    const load = await renderLoaded(Promise.resolve({ kind: "ok", report: REPORT }));
    expect(load).toHaveBeenCalledTimes(1);
    const scope = screen.getByText(/The latest session's observation report/);
    expect(scope).toHaveTextContent(/generated Oct 13, \d\d:\d\d/);
    expect(scope).toHaveTextContent("earlier sessions' reports aren't kept");
  });

  it("shows candidates seen, bought, rejected and still watched", async () => {
    await renderLoaded(Promise.resolve({ kind: "ok", report: REPORT }));
    expect(figure("Candidates seen")).toHaveTextContent("41");
    expect(figure("Bought")).toHaveTextContent("2");
    expect(figure("Rejected")).toHaveTextContent("35");
    expect(figure("Still on the watchlist")).toHaveTextContent("4");
  });

  it("counts rejections by reason in plain words, largest first, with the code in a tooltip", async () => {
    await renderLoaded(Promise.resolve({ kind: "ok", report: REPORT }));
    const reasons = screen.getAllByTestId("reason-row");
    expect(reasons.map((row) => row.textContent)).toEqual([
      "Failed the watchlist's entry checks2983%",
      "Older than 20 min39%",
      "Older than 60 min26%",
      "Older than 2 h13%",
    ]);
    expect(within(reasons[0]!).getByText("Failed the watchlist's entry checks")).toHaveAttribute(
      "title",
      "FAILED_BASELINE_SCANNER_PRESCREEN",
    );
  });

  it("lists missed winners and avoided rugs with Birdeye links, reasons and sizes", async () => {
    await renderLoaded(Promise.resolve({ kind: "ok", report: REPORT }));
    const [floyd, radar] = screen.getAllByTestId("missed-winner-row");
    expect(within(floyd!).getByRole("link", { name: "FLOYD" })).toHaveAttribute(
      "href",
      expect.stringContaining(
        "birdeye.so/solana/token/Gjd3JUbNG2C3n5Ww98SfPxyWaqvDk2BkiKongGwEpump",
      ),
    );
    expect(floyd).toHaveTextContent("Older than 2 h+17,179.76%77 min");
    expect(within(floyd!).getByText("Older than 2 h")).toHaveAttribute(
      "title",
      "EXCEEDED_MAX_ESTABLISHED_AGE_2H",
    );
    expect(radar).toHaveTextContent("Still on the watchlist+22.50%—");

    const [ray] = screen.getAllByTestId("avoided-rug-row");
    expect(within(ray!).getByRole("link", { name: "RAY" })).toBeInTheDocument();
    expect(ray).toHaveTextContent("Failed the watchlist's entry checks−94.86%");
  });

  it("puts one caution about the report's mixed units above missed winners and avoided rugs", async () => {
    await renderLoaded(Promise.resolve({ kind: "ok", report: REPORT }));
    const notes = screen.getAllByRole("note");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toHaveTextContent(
      "Known issue: this report mixes USD and SOL prices, so the largest gains, the group near +31% and RAY's drop are probably artefacts. A backend fix is planned.",
    );
    const missed = screen.getByRole("heading", { name: "Missed winners" });
    expect(
      notes[0]!.compareDocumentPosition(missed) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const reasons = screen.getByRole("heading", { name: "Why candidates were rejected" });
    expect(
      reasons.compareDocumentPosition(notes[0]!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The numbers are unchanged: no per-row flags.
    expect(screen.getAllByTestId("missed-winner-row")[0]).toHaveTextContent("+17,179.76%");
  });

  it("leaves the caution out of the demo's generated report", () => {
    render(<FiltersView report={REPORT} demo nowMs={NOW} />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("shows — for missing figures and says when a list is empty", async () => {
    await renderLoaded(
      Promise.resolve({
        kind: "ok",
        report: { rejectionReasonBreakdown: {}, missedWinners: [], avoidedRugs: [] },
      }),
    );
    for (const label of ["Candidates seen", "Bought", "Rejected", "Still on the watchlist"]) {
      expect(figure(label)).toHaveTextContent(`${label}—`);
    }
    expect(screen.getByText(/The latest session's observation report\./)).toBeInTheDocument();
    expect(screen.getByText("No rejections recorded.")).toBeInTheDocument();
    expect(screen.getByText("No missed winners recorded.")).toBeInTheDocument();
    expect(screen.getByText("No avoided rugs recorded.")).toBeInTheDocument();
  });

  it("says when there is no report, and offers a retry when loading fails", async () => {
    await renderLoaded(Promise.resolve({ kind: "missing", message: "No observation report yet." }));
    expect(screen.getByText("Not available. No observation report yet.")).toBeInTheDocument();
    cleanup();

    const load = vi
      .fn<() => Promise<ObservationReportResult>>()
      .mockRejectedValueOnce(new Error("The dev API answered 500."))
      .mockResolvedValueOnce({ kind: "ok", report: REPORT });
    await act(async () => {
      render(<FiltersView load={load} nowMs={NOW} />);
    });
    expect(
      screen.getByText(/Couldn't load the observation report\. The dev API answered 500\./),
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(figure("Candidates seen")).toHaveTextContent("41");
  });

  it("shows a given report as it is without loading, and names tokens without links when links are off", () => {
    render(
      <TokenLinksContext.Provider value={false}>
        <FiltersView report={REPORT} nowMs={NOW} />
      </TokenLinksContext.Provider>,
    );
    expect(figure("Candidates seen")).toHaveTextContent("41");
    expect(screen.getByText(/The latest session's/)).toBeInTheDocument();
    cleanup();

    render(
      <TokenLinksContext.Provider value={false}>
        <FiltersView report={REPORT} demo nowMs={NOW} />
      </TokenLinksContext.Provider>,
    );
    expect(screen.getByText(/This demo session's observation report/)).toHaveTextContent(
      "built from its made-up candidates",
    );
    expect(document.querySelectorAll("a")).toHaveLength(0);
    expect(screen.getAllByText("FLOYD")[0]).toHaveClass("token-name");
  });
});
