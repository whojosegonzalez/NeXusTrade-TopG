import type { SessionClosedTrade } from "./sessionTypes.js";

export interface EquityPoint {
  /** Epoch milliseconds. */
  readonly t: number;
  /** Portfolio equity in SOL after this point's trade. */
  readonly equitySol: number;
  /** The closed trade that produced this point; absent on the starting point. */
  readonly trade?: SessionClosedTrade;
}

/**
 * The session's equity steps: the starting equity, then one point per closed trade
 * (oldest first), each adding that trade's realized P/L to the running total.
 */
export function buildEquityPoints(
  startingSol: number,
  startedAtMs: number,
  trades: readonly SessionClosedTrade[],
): EquityPoint[] {
  const ordered = [...trades].sort((left, right) => left.closedAtMs - right.closedAtMs);
  const points: EquityPoint[] = [{ t: startedAtMs, equitySol: startingSol }];
  let equity = startingSol;
  for (const trade of ordered) {
    equity += trade.realizedPnlSol;
    points.push({ t: Math.max(trade.closedAtMs, startedAtMs), equitySol: equity, trade });
  }
  return points;
}

export interface ChartFrame {
  readonly width: number;
  readonly height: number;
  readonly padTop: number;
  readonly padRight: number;
  readonly padBottom: number;
  readonly padLeft: number;
}

export interface EquityMarker {
  readonly x: number;
  readonly y: number;
  readonly point: EquityPoint;
}

export interface EquityLayout {
  /**
   * SVG path of the realized step line: flat until each trade closes, then a vertical step. With
   * a current equity it ends at the last closed trade; without one it runs on to `endT`.
   */
  readonly stepPath: string;
  /**
   * With a current equity: the dashed path from the last closed trade (or the start) to `endT`,
   * at the current equity including open positions.
   */
  readonly openPath?: string;
  /** Where the open segment ends: now, at the current equity. */
  readonly now?: { readonly x: number; readonly y: number };
  /** Y of the dashed line at the starting equity. */
  readonly startY: number;
  readonly markers: readonly EquityMarker[];
  readonly minSol: number;
  readonly maxSol: number;
  readonly startT: number;
  readonly endT: number;
}

/**
 * Places the points in an SVG frame. `endT` is "now". Without `currentSol` the last step runs on
 * to it; with `currentSol` (equity including open positions) the realized line stops at the last
 * closed trade and a separate open segment runs from there to now at the current equity.
 */
export function layoutEquity(
  points: readonly EquityPoint[],
  frame: ChartFrame,
  endT?: number,
  currentSol?: number,
): EquityLayout {
  const first = points[0];
  if (!first) throw new Error("layoutEquity needs at least the starting point.");
  const last = points[points.length - 1]!;
  const startT = first.t;
  const finalT = Math.max(last.t, endT ?? last.t);
  const spanT = finalT > startT ? finalT - startT : 1;

  const current = currentSol !== undefined && Number.isFinite(currentSol) ? currentSol : undefined;
  const values = points.map((point) => point.equitySol);
  if (current !== undefined) values.push(current);
  let minSol = Math.min(...values);
  let maxSol = Math.max(...values);
  const spread = maxSol - minSol;
  const pad = spread > 0 ? spread * 0.12 : Math.max(Math.abs(first.equitySol) * 0.01, 0.0001);
  minSol -= pad;
  maxSol += pad;

  const plotWidth = frame.width - frame.padLeft - frame.padRight;
  const plotHeight = frame.height - frame.padTop - frame.padBottom;
  const x = (t: number) => frame.padLeft + ((t - startT) / spanT) * plotWidth;
  const y = (sol: number) => frame.padTop + ((maxSol - sol) / (maxSol - minSol)) * plotHeight;
  const round = (value: number) => Math.round(value * 100) / 100;

  const commands = [`M ${round(x(first.t))} ${round(y(first.equitySol))}`];
  for (const point of points.slice(1)) {
    commands.push(`H ${round(x(point.t))}`, `V ${round(y(point.equitySol))}`);
  }
  if (current === undefined && finalT > last.t) commands.push(`H ${round(x(finalT))}`);
  const open =
    current === undefined
      ? undefined
      : {
          path: `M ${round(x(last.t))} ${round(y(last.equitySol))} V ${round(y(current))} H ${round(x(finalT))}`,
          now: { x: round(x(finalT)), y: round(y(current)) },
        };

  return {
    stepPath: commands.join(" "),
    ...(open ? { openPath: open.path, now: open.now } : {}),
    startY: round(y(first.equitySol)),
    markers: points
      .filter((point) => point.trade !== undefined)
      .map((point) => ({ x: round(x(point.t)), y: round(y(point.equitySol)), point })),
    minSol,
    maxSol,
    startT,
    endT: finalT,
  };
}

/** The x of a time in the frame of a layout, clamped to the chart's time span. */
export function timeToX(layout: EquityLayout, frame: ChartFrame, t: number): number {
  const spanT = layout.endT > layout.startT ? layout.endT - layout.startT : 1;
  const clamped = Math.min(Math.max(t, layout.startT), layout.endT);
  const plotWidth = frame.width - frame.padLeft - frame.padRight;
  return Math.round((frame.padLeft + ((clamped - layout.startT) / spanT) * plotWidth) * 100) / 100;
}
