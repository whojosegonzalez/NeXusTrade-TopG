import { useEffect, useState } from "react";

import { formatClockTime, formatDurationShort } from "../format.js";

/**
 * The paper daemon writes its session snapshot every 3 s (`persistState` in
 * backend/src/scripts/paper-trading-daemon.ts, checked once per pass of its monitoring loop) and
 * the dashboard polls every 1.5 s, so while a session runs, a snapshot older than 10 s means the
 * daemon has missed more than one write.
 */
export const STALE_AFTER_MS = 10_000;

export interface FreshnessState {
  readonly text: string;
  readonly stale: boolean;
}

/**
 * The label beside the status pill. While a session runs it counts the snapshot's age; once
 * the session has stopped it names the time of the last update.
 */
export function freshnessState(
  lastTickAtMs: number,
  nowMs: number,
  running: boolean,
): FreshnessState {
  if (!running) return { text: `Updated ${formatClockTime(lastTickAtMs, nowMs)}`, stale: false };
  const ageMs = Math.max(0, nowMs - lastTickAtMs);
  return {
    text: `Updated ${formatDurationShort(ageMs / 1000)} ago`,
    stale: ageMs > STALE_AFTER_MS,
  };
}

/** The current time, refreshed every second while `ticking`. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

export interface FreshnessProps {
  readonly lastTickAtMs?: number | undefined;
  readonly running: boolean;
}

export function Freshness({ lastTickAtMs, running }: FreshnessProps) {
  const known = lastTickAtMs !== undefined && Number.isFinite(lastTickAtMs);
  const nowMs = useNow(known && running);
  if (!known) return null;
  const state = freshnessState(lastTickAtMs, nowMs, running);
  return (
    <time
      className={`freshness${state.stale ? " stale" : ""}`}
      dateTime={new Date(lastTickAtMs).toISOString()}
      data-testid="freshness"
      title={
        state.stale
          ? "No new snapshot for over 10 s; the daemon writes one every 3 s"
          : `Last snapshot ${new Date(lastTickAtMs).toLocaleString()}`
      }
    >
      {state.text}
    </time>
  );
}
