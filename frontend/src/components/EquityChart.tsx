import { buildEquityPoints, layoutEquity, type ChartFrame } from "../equity.js";
import {
  direction,
  exitReasonWords,
  formatNumber,
  formatSignedPct,
  formatSignedSol,
  shortenMint,
} from "../format.js";
import { useElementWidth } from "../hooks/useElementWidth.js";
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
  /** Equity now, open positions at current prices: the headline figure. */
  readonly currentEquitySol?: number | undefined;
  readonly openPositionCount?: number;
}

export function EquityChart({
  startingSol,
  startedAtMs,
  nowMs,
  trades,
  closedTradesCount,
  currentEquitySol,
  openPositionCount = 0,
}: EquityChartProps) {
  const current =
    currentEquitySol !== undefined && Number.isFinite(currentEquitySol)
      ? currentEquitySol
      : undefined;
  const drawable = trades !== undefined && (trades.length > 0 || openPositionCount > 0);
  return (
    <figure className="equity" aria-label="Equity chart">
      {drawable ? (
        <EquityPlot
          startingSol={startingSol}
          startedAtMs={startedAtMs}
          nowMs={nowMs}
          trades={trades}
          currentSol={current}
        />
      ) : (
        <div className="equity-empty">
          <p>
            {trades === undefined && closedTradesCount > 0
              ? `${closedTradesCount} closed ${closedTradesCount === 1 ? "trade" : "trades"}, but this session feed doesn't include them, so there is no line to draw.`
              : "No trades yet. The equity line starts with the first position."}
          </p>
        </div>
      )}
      {drawable && current !== undefined && (
        <p className="equity-legend" data-testid="equity-legend">
          <span>
            <LegendSwatch dashed={false} /> Realized
          </span>
          <span>
            <LegendSwatch dashed /> Open positions at current prices
          </span>
        </p>
      )}
      <div className="range" role="group" aria-label="Chart range">
        <button type="button" className="range-option" aria-pressed="true">
          Session
        </button>
      </div>
    </figure>
  );
}

function LegendSwatch({ dashed }: { readonly dashed: boolean }) {
  return (
    <svg className="equity-swatch" width="22" height="8" viewBox="0 0 22 8" aria-hidden="true">
      <line className={dashed ? "equity-open" : "equity-line"} x1="1" x2="21" y1="4" y2="4" />
    </svg>
  );
}

function EquityPlot({
  startingSol,
  startedAtMs,
  nowMs,
  trades,
  currentSol,
}: {
  readonly startingSol: number;
  readonly startedAtMs: number;
  readonly nowMs: number;
  readonly trades: readonly SessionClosedTrade[];
  readonly currentSol: number | undefined;
}) {
  const { width, ref } = useElementWidth(FALLBACK_WIDTH);
  const frame: ChartFrame = {
    width,
    height: HEIGHT,
    padTop: 16,
    padRight: 8,
    padBottom: 28,
    padLeft: 8,
  };
  const points = buildEquityPoints(startingSol, startedAtMs, trades);
  const layout = layoutEquity(points, frame, nowMs, currentSol);
  const finalSol = points[points.length - 1]!.equitySol;
  // Coloured by where equity stands now, open positions included, against the start.
  const lineDirection = direction((currentSol ?? finalSol) - startingSol);
  const realized = `Realized equity from ${formatNumber(startingSol, 4)} to ${formatNumber(finalSol, 4)} SOL across ${trades.length} closed ${trades.length === 1 ? "trade" : "trades"}`;
  const summary =
    currentSol === undefined
      ? `${realized}.`
      : `${realized}; ${formatNumber(currentSol, 4)} SOL now, with open positions at current prices.`;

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
        <path
          className={`equity-line ${lineDirection}`}
          d={layout.stepPath}
          data-testid="equity-realized"
        />
        {layout.openPath && (
          <path
            className={`equity-open ${lineDirection}`}
            d={layout.openPath}
            data-testid="equity-open"
          />
        )}
        {layout.now && currentSol !== undefined && (
          <circle
            className={`equity-now ${lineDirection}`}
            cx={layout.now.x}
            cy={layout.now.y}
            r={4}
            data-testid="equity-now"
          >
            <title>{`Now: ${formatNumber(currentSol, 4)} SOL with open positions at current prices`}</title>
          </circle>
        )}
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
