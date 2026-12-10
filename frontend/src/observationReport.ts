// The daemon's observation report (.tmp/session-paper-observation-report.json), read through the
// dev API's read-only GET. The daemon rewrites it during each session, so it describes the latest
// session only. Every field may be missing here; the view shows a missing one as "—".

export const OBSERVATION_REPORT_URL = "/api/session/observation-report";

/** A candidate that wasn't bought, then rose at least 15% from the first price seen. */
export interface MissedWinner {
  readonly symbol?: string;
  readonly mintAddress?: string;
  /** FILTERED_REJECTED, or WATCHLIST_RADAR for one still being watched. */
  readonly cohort?: string;
  readonly rejectionReason?: string;
  readonly initialPriceSol?: number;
  readonly peakPriceSol?: number;
  readonly peakGainPct?: number;
  /** From first seen to last sampled. */
  readonly durationMinutes?: number;
}

/** A rejected candidate that then fell at least 30% from the first price seen. */
export interface AvoidedRug {
  readonly symbol?: string;
  readonly mintAddress?: string;
  readonly rejectionReason?: string;
  readonly initialPriceSol?: number;
  readonly lowestPriceSol?: number;
  readonly maxLossPct?: number;
}

export interface ObservationReport {
  readonly generatedAt?: string;
  readonly totalCandidatesObserved?: number;
  readonly executedBuysCount?: number;
  readonly watchlistRadarCount?: number;
  readonly filteredRejectedCount?: number;
  readonly rejectionReasonBreakdown: Readonly<Record<string, number>>;
  readonly missedWinners: readonly MissedWinner[];
  readonly avoidedRugs: readonly AvoidedRug[];
}

export type ObservationReportResult =
  | { readonly kind: "ok"; readonly report: ObservationReport }
  | { readonly kind: "missing"; readonly message: string };

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(fields: Fields, key: string): number | undefined {
  const value = fields[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(fields: Fields, key: string): string | undefined {
  const value = fields[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function rows(fields: Fields, key: string): Fields[] {
  const value = fields[key];
  return Array.isArray(value) ? value.filter(isFields) : [];
}

/** Keeps the fields the Filters page shows, each only when it has the expected type. */
export function parseObservationReport(value: unknown): ObservationReport {
  if (!isFields(value)) throw new Error("The observation report isn't a JSON object.");
  const breakdown: Record<string, number> = {};
  const rawBreakdown = value.rejectionReasonBreakdown;
  if (isFields(rawBreakdown)) {
    for (const [code, count] of Object.entries(rawBreakdown)) {
      if (typeof count === "number" && Number.isFinite(count)) breakdown[code] = count;
    }
  }
  return {
    generatedAt: str(value, "generatedAt"),
    totalCandidatesObserved: num(value, "totalCandidatesObserved"),
    executedBuysCount: num(value, "executedBuysCount"),
    watchlistRadarCount: num(value, "watchlistRadarCount"),
    filteredRejectedCount: num(value, "filteredRejectedCount"),
    rejectionReasonBreakdown: breakdown,
    missedWinners: rows(value, "missedWinners").map((row) => ({
      symbol: str(row, "symbol"),
      mintAddress: str(row, "mintAddress"),
      cohort: str(row, "cohort"),
      rejectionReason: str(row, "rejectionReason"),
      initialPriceSol: num(row, "initialPriceSol"),
      peakPriceSol: num(row, "peakPriceSol"),
      peakGainPct: num(row, "peakGainPct"),
      durationMinutes: num(row, "durationMinutes"),
    })),
    avoidedRugs: rows(value, "avoidedRugs").map((row) => ({
      symbol: str(row, "symbol"),
      mintAddress: str(row, "mintAddress"),
      rejectionReason: str(row, "rejectionReason"),
      initialPriceSol: num(row, "initialPriceSol"),
      lowestPriceSol: num(row, "lowestPriceSol"),
      maxLossPct: num(row, "maxLossPct"),
    })),
  };
}

/** GETs the report. A 404 means there is none yet; any other failure throws. */
export async function loadObservationReport(
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<ObservationReportResult> {
  const response = await fetchFn(OBSERVATION_REPORT_URL);
  if (response.status === 404) {
    let message = "There is no observation report yet.";
    try {
      const body: unknown = await response.json();
      if (isFields(body) && typeof body.message === "string") message = body.message;
    } catch {
      // keep the default message
    }
    return { kind: "missing", message };
  }
  if (!response.ok) throw new Error(`The dev API answered ${response.status}.`);
  return { kind: "ok", report: parseObservationReport(await response.json()) };
}
