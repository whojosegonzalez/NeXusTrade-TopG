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
  /** SVG path of the step line: flat until each trade closes, then a vertical step. */
  readonly stepPath: string;
  /** Y of the dashed line at the starting equity. */
  readonly startY: number;
  readonly markers: readonly EquityMarker[];
  readonly minSol: number;
  readonly maxSol: number;
  readonly startT: number;
  readonly endT: number;
}

/** Places the points in an SVG frame. `endT` extends the last step to "now". */
export function layoutEquity(
  points: readonly EquityPoint[],
  frame: ChartFrame,
  endT?: number,
): EquityLayout {
  const first = points[0];
  if (!first) throw new Error("layoutEquity needs at least the starting point.");
  const last = points[points.length - 1]!;
  const startT = first.t;
  const finalT = Math.max(last.t, endT ?? last.t);
  const spanT = finalT > startT ? finalT - startT : 1;

  const values = points.map((point) => point.equitySol);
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
  if (finalT > last.t) commands.push(`H ${round(x(finalT))}`);

  return {
    stepPath: commands.join(" "),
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
