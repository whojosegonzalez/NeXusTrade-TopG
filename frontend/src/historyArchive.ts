import type { HistoricalSessionSummary } from "@nexustrade/shared";

/**
 * The archived past sessions, from the dev API's read-only history endpoint with its archive
 * option. A body that isn't a list reads as no sessions.
 */
export async function loadArchivedSessions(
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<readonly HistoricalSessionSummary[]> {
  const response = await fetchFn("/api/session/history?archive=true");
  if (!response.ok) throw new Error(`The archive request failed (HTTP ${response.status}).`);
  const body: unknown = await response.json();
  return Array.isArray(body) ? (body as HistoricalSessionSummary[]) : [];
}
