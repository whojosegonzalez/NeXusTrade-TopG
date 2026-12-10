import { useLayoutEffect, useState } from "react";

import { buildEquityPoints, layoutEquity, type ChartFrame } from "../equity.js";
import {
  direction,
  exitReasonWords,
  formatNumber,
  formatSignedPct,
  formatSignedSol,
  shortenMint,
} from "../format.js";
import type { SessionClosedTrade } from "../sessionTypes.js";

const HEIGHT = 220;
const FALLBACK_WIDTH = 720;

export interface EquityChartProps {
  readonly startingSol: number;
  readonly startedAtMs: number;
  /** The session's clock: the last step is extended to here. */
  readonly nowMs: number;
  /** Undefined when the session source does not carry the closed trades. */
  readonly trades: readonly SessionClosedTrade[] | undefined;
  readonly closedTradesCount: number;
}

export function EquityChart({
  startingSol,
  startedAtMs,
  nowMs,
  trades,
  closedTradesCount,
}: EquityChartProps) {
  return (
    <figure className="equity" aria-label="Equity chart">
      {trades && trades.length > 0 ? (
        <EquityPlot
          startingSol={startingSol}
          startedAtMs={startedAtMs}
          nowMs={nowMs}
          trades={trades}
        />
      ) : (
        <div className="equity-empty">
          <p>
            {trades === undefined && closedTradesCount > 0
              ? `${closedTradesCount} closed ${closedTradesCount === 1 ? "trade" : "trades"}, but this session feed doesn't include them, so there is no line to draw.`
              : "No closed trades yet. The equity line starts with the first one."}
          </p>
        </div>
      )}
      <div className="range" role="group" aria-label="Chart range">
        <button type="button" className="range-option" aria-pressed="true">
          Session
        </button>
      </div>
    </figure>
  );
}

function EquityPlot({
  startingSol,
  startedAtMs,
  nowMs,
  trades,
}: {
  readonly startingSol: number;
  readonly startedAtMs: number;
  readonly nowMs: number;
  readonly trades: readonly SessionClosedTrade[];
}) {
  const { width, ref } = useElementWidth();
  const frame: ChartFrame = {
    width,
    height: HEIGHT,
    padTop: 16,
    padRight: 8,
    padBottom: 28,
    padLeft: 8,
  };
  const points = buildEquityPoints(startingSol, startedAtMs, trades);
  const layout = layoutEquity(points, frame, nowMs);
  const finalSol = points[points.length - 1]!.equitySol;
  const lineDirection = direction(finalSol - startingSol);
  const summary = `Equity from ${formatNumber(startingSol, 4)} to ${formatNumber(finalSol, 4)} SOL across ${trades.length} closed ${trades.length === 1 ? "trade" : "trades"}.`;

  return (
    <div className="equity-plot" ref={ref}>
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={summary}
      >
        <line
          className="equity-start"
          x1={frame.padLeft}
          x2={width - frame.padRight}
          y1={layout.startY}
          y2={layout.startY}
        />
        <text className="equity-axis" x={frame.padLeft} y={layout.startY - 8}>
          Start {formatNumber(startingSol, 4)}
        </text>
        <path className={`equity-line ${lineDirection}`} d={layout.stepPath} />
        {layout.markers.map(({ x, y, point }) => {
          const trade = point.trade!;
          const name = trade.symbol ?? shortenMint(trade.mintAddress);
          return (
            <circle
              key={trade.positionId}
              className={`equity-marker ${direction(trade.realizedPnlSol)}`}
              cx={x}
              cy={y}
              r={4}
              data-testid="equity-marker"
            >
              <title>
                {`${name} · ${exitReasonWords(trade.exitReason)} · ${formatSignedSol(trade.realizedPnlSol)} SOL (${formatSignedPct(trade.realizedPnlBps / 100)})`}
              </title>
            </circle>
          );
        })}
        <text className="equity-axis" x={frame.padLeft} y={HEIGHT - 8}>
          {formatClock(layout.startT)}
        </text>
        <text className="equity-axis" x={width - frame.padRight} y={HEIGHT - 8} textAnchor="end">
          {formatClock(layout.endT)}
        </text>
      </svg>
    </div>
  );
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** Tracks an element's width so the SVG draws in real pixels; a fixed width without ResizeObserver. */
function useElementWidth(): {
  readonly width: number;
  readonly ref: (element: HTMLDivElement | null) => void;
} {
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  const [element, setElement] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = (measured: number) => {
      if (measured > 0) setWidth(Math.round(measured));
    };
    measure(element.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return { width, ref: setElement };
}
