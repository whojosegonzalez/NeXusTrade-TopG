import type { ActiveSessionTelemetry, ClosedTrade, LivePaperPosition } from "@nexustrade/shared";

// Declared here rather than in `shared`: `shared` is a pinned dependency of the paper runner
// (see RUNNER_DEPENDENCY_PATHS in backend/src/scripts/paper-pilot-handoff.ts).

/** A closed trade as the paper daemon's session file records it; `symbol` is optional there. */
export type SessionClosedTrade = ClosedTrade & { readonly symbol?: string };

/**
 * An open position with the size fields of the daemon's `PaperPosition`, which the dev API's
 * read-only transform passes through. Other sources may leave them out.
 */
export type OverviewPosition = LivePaperPosition & {
  /** SOL still at cost in the position (it falls as partial exits sell tokens). */
  readonly costBasisSol?: number;
  readonly tokensHeld?: number;
};

/**
 * The active-session feed as the Overview reads it. The dev API's read-only transform passes
 * through the session file's closed trades, the position sizes and the snapshot's write time;
 * other sources may leave them out.
 */
export type OverviewSession = Omit<ActiveSessionTelemetry, "openPositions"> & {
  readonly openPositions: OverviewPosition[];
  readonly closedTrades?: readonly SessionClosedTrade[];
  /** When the daemon wrote the snapshot (epoch ms). */
  readonly lastTickAtMs?: number;
  /** Tick errors in a row; the daemon halts the session at 3. */
  readonly consecutiveErrorCount?: number;
  /** Positions closed without a fresh price: valued at 0 and left out of equity. */
  readonly unresolvedPositionCount?: number;
  /** The raw snapshot's list, when a feed passes the file through untransformed. */
  readonly unresolvedPositions?: readonly unknown[];
  /** SOL not tied up in open positions. */
  readonly currentCashSol?: number;
};
