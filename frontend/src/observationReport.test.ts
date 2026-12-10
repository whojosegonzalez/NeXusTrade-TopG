import { describe, expect, it, vi } from "vitest";

import {
  OBSERVATION_REPORT_URL,
  loadObservationReport,
  parseObservationReport,
} from "./observationReport.js";

function respond(status: number, body: unknown) {
  return vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status })),
  ) as unknown as typeof fetch;
}

describe("observation report", () => {
  it("keeps each field only when it has the expected type", () => {
    const report = parseObservationReport({
      generatedAt: "2026-10-13T22:39:07.964Z",
      totalCandidatesObserved: 41,
      executedBuysCount: "2",
      filteredRejectedCount: null,
      rejectionReasonBreakdown: { FAILED_BASELINE_SCANNER_PRESCREEN: 29, BAD: "x" },
      missedWinners: [{ symbol: "FLOYD", peakGainPct: 17_179.76, durationMinutes: "77" }, 4],
      avoidedRugs: "none",
    });
    expect(report.totalCandidatesObserved).toBe(41);
    expect(report.executedBuysCount).toBeUndefined();
    expect(report.filteredRejectedCount).toBeUndefined();
    expect(report.rejectionReasonBreakdown).toEqual({ FAILED_BASELINE_SCANNER_PRESCREEN: 29 });
    expect(report.missedWinners).toHaveLength(1);
    expect(report.missedWinners[0]).toMatchObject({ symbol: "FLOYD", peakGainPct: 17_179.76 });
    expect(report.missedWinners[0]!.durationMinutes).toBeUndefined();
    expect(report.avoidedRugs).toEqual([]);
    expect(() => parseObservationReport([1, 2])).toThrow("isn't a JSON object");
  });

  it("GETs the dev API's report and reads a 404 as not available", async () => {
    const ok = respond(200, { totalCandidatesObserved: 3 });
    await expect(loadObservationReport(ok)).resolves.toMatchObject({
      kind: "ok",
      report: { totalCandidatesObserved: 3 },
    });
    expect(ok).toHaveBeenCalledWith(OBSERVATION_REPORT_URL);
    expect(OBSERVATION_REPORT_URL).toBe("/api/session/observation-report");

    await expect(
      loadObservationReport(respond(404, { ok: false, message: "No observation report yet." })),
    ).resolves.toEqual({ kind: "missing", message: "No observation report yet." });
    await expect(loadObservationReport(respond(500, {}))).rejects.toThrow("answered 500");
  });
});
