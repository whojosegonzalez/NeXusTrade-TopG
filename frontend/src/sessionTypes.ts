import type { ActiveSessionTelemetry, ClosedTrade } from "@nexustrade/shared";

// Declared here rather than in `shared`: `shared` is a pinned dependency of the paper runner
// (see RUNNER_DEPENDENCY_PATHS in backend/src/scripts/paper-pilot-handoff.ts).

/** A closed trade as the paper daemon's session file records it; `symbol` is optional there. */
export type SessionClosedTrade = ClosedTrade & { readonly symbol?: string };

/**
 * The active-session feed as the Overview reads it. The dev API's read-only transform passes
 * the session file's closed trades through as `closedTrades`; other sources may leave it out.
 */
export type OverviewSession = ActiveSessionTelemetry & {
  readonly closedTrades?: readonly SessionClosedTrade[];
};
