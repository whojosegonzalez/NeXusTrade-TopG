import { direction, formatSignedPct } from "../format.js";

export interface StopLadderLayout {
  /** Where the current P/L sits between the stop floor (0) and the peak (100), clamped. */
  readonly currentPct: number;
  /** Where the entry price (0% P/L) sits, when it lies strictly between the two ends. */
  readonly entryPct?: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Places the current P/L on a bar that runs from the stop floor to the peak gain, in bps. */
export function stopLadderLayout(
  stopFloorBps: number,
  currentBps: number,
  peakBps: number,
): StopLadderLayout {
  const low = Math.min(stopFloorBps, peakBps);
  const high = Math.max(stopFloorBps, peakBps);
  const span = high - low;
  const at = (bps: number) => {
    if (span <= 0) return bps < low ? 0 : bps > high ? 100 : 50;
    return round2(Math.min(100, Math.max(0, ((bps - low) / span) * 100)));
  };
  return {
    currentPct: at(currentBps),
    ...(low < 0 && high > 0 ? { entryPct: at(0) } : {}),
  };
}

export function stopLadderLabel(stopFloorBps: number, currentBps: number, peakBps: number) {
  return `Stop floor ${formatSignedPct(stopFloorBps / 100)}, now ${formatSignedPct(
    currentBps / 100,
  )}, peak ${formatSignedPct(peakBps / 100)}`;
}

export interface StopLadderProps {
  readonly stopFloorBps: number;
  readonly currentBps: number;
  readonly peakBps: number;
}

/** A small bar from the stop floor to the peak gain, with a mark at the current P/L. */
export function StopLadder({ stopFloorBps, currentBps, peakBps }: StopLadderProps) {
  const layout = stopLadderLayout(stopFloorBps, currentBps, peakBps);
  const label = stopLadderLabel(stopFloorBps, currentBps, peakBps);
  return (
    <span className="ladder" role="img" aria-label={label} title={label} data-testid="stop-ladder">
      {layout.entryPct !== undefined && (
        <span className="ladder-entry" style={{ left: `${layout.entryPct}%` }} />
      )}
      <span
        className={`ladder-mark ${direction(currentBps / 100, 2)}`}
        data-testid="stop-ladder-mark"
        style={{ left: `${layout.currentPct}%` }}
      />
    </span>
  );
}
