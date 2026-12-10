import { direction, formatDay, formatNumber } from "../format.js";
import { useElementWidth } from "../hooks/useElementWidth.js";
import type { HistoryEquity, WalletReset } from "../historyStats.js";

const HEIGHT = 240;
const FALLBACK_WIDTH = 720;
const PAD = { top: 30, right: 8, bottom: 28, left: 8 } as const;

export interface HistoryEquityChartProps {
  readonly equity: HistoryEquity;
  readonly sessionCount: number;
  readonly nowMs: number;
}

/** "Wallet reset on Oct 10: 8.4432 → 10.0000 SOL." */
export function describeReset(reset: WalletReset, nowMs: number): string {
  return `Wallet reset on ${formatDay(reset.t, nowMs)}: ${formatNumber(reset.fromSol, 4)} → ${formatNumber(reset.toSol, 4)} SOL`;
}

/**
 * Cumulative equity across past sessions as a step line, broken wherever a session started
 * with different capital from where the previous one ended.
 */
export function HistoryEquityChart({ equity, sessionCount, nowMs }: HistoryEquityChartProps) {
  const points = equity.segments.flatMap((segment) => segment.points);
  if (points.length === 0) {
    return (
      <figure className="equity" aria-label="Cumulative equity chart">
        <div className="equity-empty">
          <p>No session in this range has a starting balance to chart.</p>
        </div>
      </figure>
    );
  }
  return (
    <figure className="equity" aria-label="Cumulative equity chart">
      <HistoryEquityPlot equity={equity} sessionCount={sessionCount} nowMs={nowMs} />
      {equity.resets.length > 0 && (
        <figcaption className="meta equity-caption">
          The line breaks where the wallet was reset between sessions:{" "}
          {equity.resets.map((reset) => describeReset(reset, nowMs)).join("; ")}.
        </figcaption>
      )}
    </figure>
  );
}

function HistoryEquityPlot({ equity, sessionCount, nowMs }: HistoryEquityChartProps) {
  const { width, ref } = useElementWidth(FALLBACK_WIDTH);
  const points = equity.segments.flatMap((segment) => segment.points);
  const first = points[0]!;
  const last = points.at(-1)!;

  const startT = first.t;
  const spanT = last.t > startT ? last.t - startT : 1;
  const values = points.map((point) => point.equitySol);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = high > low ? (high - low) * 0.1 : Math.max(Math.abs(high) * 0.01, 0.0001);
  const minSol = low - pad;
  const maxSol = high + pad;

  const plotWidth = width - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const round = (value: number) => Math.round(value * 100) / 100;
  const x = (t: number) => round(PAD.left + ((t - startT) / spanT) * plotWidth);
  const y = (sol: number) => round(PAD.top + ((maxSol - sol) / (maxSol - minSol)) * plotHeight);

  const paths = equity.segments
    .filter((segment) => segment.points.length > 0)
    .map((segment) => {
      const [head, ...rest] = segment.points;
      const commands = [`M ${x(head!.t)} ${y(head!.equitySol)}`];
      for (const point of rest) commands.push(`H ${x(point.t)}`, `V ${y(point.equitySol)}`);
      const tail = segment.points.at(-1)!;
      return { d: commands.join(" "), direction: direction(tail.equitySol - head!.equitySol) };
    });

  const resetWords =
    equity.resets.length === 0
      ? ""
      : equity.resets.length === 1
        ? " One wallet reset breaks the line."
        : ` ${equity.resets.length} wallet resets break the line.`;
  const summary = `Cumulative equity over ${sessionCount} ${sessionCount === 1 ? "session" : "sessions"}, ${formatDay(first.t, nowMs)} to ${formatDay(last.t, nowMs)}: from ${formatNumber(first.equitySol, 4)} to ${formatNumber(last.equitySol, 4)} SOL, between ${formatNumber(low, 4)} and ${formatNumber(high, 4)}.${resetWords}`;

  return (
    <div className="equity-plot" ref={ref}>
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={summary}
      >
        {[high, low].map((value, index) => (
          <g key={index}>
            <line
              className="equity-grid"
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y(value)}
              y2={y(value)}
            />
            <text
              className="equity-axis"
              x={width - PAD.right}
              y={y(value) + (index === 0 ? -6 : 16)}
              textAnchor="end"
            >
              {formatNumber(value, 4)} SOL
            </text>
          </g>
        ))}
        {equity.resets.map((reset) => {
          const at = x(reset.t);
          const leftSide = at > width / 2;
          return (
            <g key={`${reset.sessionId}-${reset.t}`} data-testid="wallet-reset">
              <line
                className="equity-reset"
                x1={at}
                x2={at}
                y1={PAD.top - 12}
                y2={HEIGHT - PAD.bottom}
              />
              <text
                className="equity-reset-label"
                x={leftSide ? at - 6 : at + 6}
                y={PAD.top - 16}
                textAnchor={leftSide ? "end" : "start"}
              >
                Wallet reset
              </text>
              <title>{describeReset(reset, nowMs)}</title>
            </g>
          );
        })}
        {paths.map((path, index) => (
          <path
            key={index}
            className={`equity-line ${path.direction}`}
            d={path.d}
            data-testid="equity-segment"
          />
        ))}
        <text className="equity-axis" x={PAD.left} y={HEIGHT - 8}>
          {formatDay(first.t, nowMs)}
        </text>
        <text className="equity-axis" x={width - PAD.right} y={HEIGHT - 8} textAnchor="end">
          {formatDay(last.t, nowMs)}
        </text>
      </svg>
    </div>
  );
}
