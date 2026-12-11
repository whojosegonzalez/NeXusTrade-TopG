import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { buildEquityPoints, layoutEquity, timeToX, type ChartFrame } from "../equity.js";
import { cardLabel, nowCard, placeCard, tradeCard, type CardContent } from "../equityCards.js";
import { direction, formatClockTime, formatNumber } from "../format.js";
import { entryNotRecorded } from "../historyStats.js";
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
  /** Unrealized P/L of the open positions, for the "now" card. */
  readonly unrealizedPnlSol?: number | undefined;
  /** A trade highlighted from elsewhere, such as a hovered row of the Trades table. */
  readonly linkedTradeId?: string | undefined;
  /** Called when a trade's dot is clicked, or pressed with Enter or Space. */
  readonly onSelectTrade?: ((positionId: string) => void) | undefined;
}

export function EquityChart({
  startingSol,
  startedAtMs,
  nowMs,
  trades,
  closedTradesCount,
  currentEquitySol,
  openPositionCount = 0,
  unrealizedPnlSol,
  linkedTradeId,
  onSelectTrade,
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
          unrealizedPnlSol={unrealizedPnlSol}
          openPositionCount={openPositionCount}
          linkedTradeId={linkedTradeId}
          onSelectTrade={onSelectTrade}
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

type Target = { readonly kind: "trade"; readonly id: string } | { readonly kind: "now" };

function sameTarget(left: Target | undefined, right: Target | undefined): boolean {
  if (!left || !right || left.kind !== right.kind) return false;
  return left.kind === "now" || (right.kind === "trade" && left.id === right.id);
}

function targetKey(target: Target): string {
  return target.kind === "now" ? "now" : `trade:${target.id}`;
}

/** Keys that move focus among the dots: one step in time, or to either end. */
const MOVE_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

const SELECT_HINT = "Select to show it in the Trades table.";

function EquityPlot({
  startingSol,
  startedAtMs,
  nowMs,
  trades,
  currentSol,
  unrealizedPnlSol,
  openPositionCount,
  linkedTradeId,
  onSelectTrade,
}: {
  readonly startingSol: number;
  readonly startedAtMs: number;
  readonly nowMs: number;
  readonly trades: readonly SessionClosedTrade[];
  readonly currentSol: number | undefined;
  readonly unrealizedPnlSol: number | undefined;
  readonly openPositionCount: number | undefined;
  readonly linkedTradeId: string | undefined;
  readonly onSelectTrade: ((positionId: string) => void) | undefined;
}) {
  const { width, ref } = useElementWidth(FALLBACK_WIDTH);
  // A card shows for the dot under the pointer, else the focused one, else the one tapped last.
  const [hovered, setHovered] = useState<Target>();
  const [focused, setFocused] = useState<Target>();
  const [tapped, setTapped] = useState<Target>();
  // Esc hides the card until the pointer, focus or a tap picks a dot again.
  const [dismissed, setDismissed] = useState(false);
  const lastPointerType = useRef<string | undefined>(undefined);
  const active = dismissed ? undefined : (hovered ?? focused ?? tapped);
  // The dots are one tab stop (a roving tabindex): the dot focused last, else the latest trade.
  const [lastFocused, setLastFocused] = useState<Target>();
  const dotElements = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDismissed(true);
        setTapped(undefined);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active]);

  useEffect(() => {
    if (!tapped) return;
    // A tap anywhere but on a dot puts the tapped card away.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".equity-dot")) return;
      setTapped(undefined);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [tapped]);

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

  const markers = layout.markers.map(({ x, y, point }) => {
    const trade = point.trade!;
    return { x, y, trade, card: tradeCard(trade, point.equitySol, nowMs) };
  });
  const now = layout.now && currentSol !== undefined ? layout.now : undefined;
  const nowContent =
    now && currentSol !== undefined
      ? nowCard({ currentSol, unrealizedPnlSol, openPositionCount })
      : undefined;
  const activeMarker =
    active?.kind === "trade"
      ? markers.find((marker) => marker.trade.positionId === active.id)
      : undefined;
  const shown = activeMarker
    ? { card: activeMarker.card, anchor: { x: activeMarker.x, y: activeMarker.y } }
    : active?.kind === "now" && now && nowContent
      ? { card: nowContent, anchor: now }
      : undefined;
  // No shade for a written-off or reconciled trade: its buy time is a stand-in.
  // The dots in time order, the Now dot last: the order the arrow keys move in.
  const order: Target[] = [
    ...markers.map((marker): Target => ({ kind: "trade", id: marker.trade.positionId })),
    ...(now && nowContent ? [{ kind: "now" } as const] : []),
  ];
  const latestTrade = markers.length > 0 ? order[markers.length - 1] : order[0];
  const tabStop =
    lastFocused && order.some((target) => sameTarget(target, lastFocused))
      ? lastFocused
      : latestTrade;
  const groupLabel =
    markers.length === 0
      ? "Equity now on the chart."
      : `${markers.length} closed ${markers.length === 1 ? "trade" : "trades"} on the chart, oldest to newest${
          now && nowContent ? ", then now" : ""
        }. Left and right arrow keys move between them; Home and End jump to the first and the last.`;
  const registerDot = (target: Target) => (element: HTMLElement | null) => {
    if (element) dotElements.current.set(targetKey(target), element);
    else dotElements.current.delete(targetKey(target));
  };
  const moveFocus = (from: Target, key: string) => {
    const index = order.findIndex((target) => sameTarget(target, from));
    if (index < 0) return;
    const last = order.length - 1;
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? last
          : key === "ArrowRight"
            ? Math.min(index + 1, last)
            : Math.max(index - 1, 0);
    const target = order[next]!;
    setLastFocused(target);
    dotElements.current.get(targetKey(target))?.focus();
  };

  const holdStartX =
    activeMarker && !entryNotRecorded(activeMarker.trade.exitReason)
      ? timeToX(layout, frame, activeMarker.trade.openedAtMs)
      : undefined;

  /** Pointer, focus, tap, keyboard and click handling shared by every dot. */
  const dotEvents = (target: Target, onActivate: (() => void) | undefined) => ({
    onPointerEnter: (event: ReactPointerEvent) => {
      if (event.pointerType === "touch") return;
      setHovered(target);
      setDismissed(false);
    },
    onPointerLeave: (event: ReactPointerEvent) => {
      if (event.pointerType === "touch") return;
      setHovered((current) => (sameTarget(current, target) ? undefined : current));
    },
    onPointerDown: (event: ReactPointerEvent) => {
      lastPointerType.current = event.pointerType;
    },
    // A mouse click shouldn't move focus to the dot, or its card would stay after the pointer left.
    onMouseDown: (event: ReactMouseEvent) => event.preventDefault(),
    onFocus: () => {
      setFocused(target);
      setLastFocused(target);
      setDismissed(false);
    },
    onBlur: () => setFocused((current) => (sameTarget(current, target) ? undefined : current)),
    tabIndex: sameTarget(target, tabStop) ? 0 : -1,
    ref: registerDot(target),
    // The arrow keys, Home and End move between the dots. Enter and Space act as a click does;
    // cancelling the key's default stops the browser from also clicking, so the action runs once.
    onKeyDown: (event: ReactKeyboardEvent) => {
      if (MOVE_KEYS.has(event.key)) {
        event.preventDefault();
        moveFocus(target, event.key);
        return;
      }
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onActivate?.();
    },
    onClick: () => {
      const touch = lastPointerType.current === "touch";
      lastPointerType.current = undefined;
      if (touch) {
        // On a touch screen the first tap shows the card; tapping the same dot again acts.
        if (!sameTarget(tapped, target) || dismissed) {
          setTapped(target);
          setDismissed(false);
          return;
        }
        if (!onActivate) {
          setTapped(undefined);
          return;
        }
      }
      onActivate?.();
    },
  });

  return (
    <div className="equity-plot" ref={ref}>
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={summary}
      >
        {activeMarker && holdStartX !== undefined && (
          <rect
            className="equity-hold"
            x={holdStartX}
            y={frame.padTop}
            width={Math.max(activeMarker.x - holdStartX, 1)}
            height={HEIGHT - frame.padTop - frame.padBottom}
            data-testid="equity-hold"
          />
        )}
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
        {now && (
          <circle
            className={`equity-now ${lineDirection}`}
            cx={now.x}
            cy={now.y}
            r={active?.kind === "now" ? 5 : 4}
            data-testid="equity-now"
          />
        )}
        {markers.map(({ x, y, trade }) => {
          const highlighted =
            activeMarker?.trade.positionId === trade.positionId ||
            linkedTradeId === trade.positionId;
          return (
            <circle
              key={trade.positionId}
              className={`equity-marker ${direction(trade.realizedPnlSol)}${highlighted ? " highlighted" : ""}`}
              cx={x}
              cy={y}
              r={highlighted ? 6 : 4}
              data-testid="equity-marker"
              data-position-id={trade.positionId}
            />
          );
        })}
        <text className="equity-axis" x={frame.padLeft} y={HEIGHT - 8}>
          {formatClockTime(layout.startT, nowMs)}
        </text>
        <text className="equity-axis" x={width - frame.padRight} y={HEIGHT - 8} textAnchor="end">
          {formatClockTime(layout.endT, nowMs)}
        </text>
      </svg>
      <div className="equity-dots" role="group" aria-label={groupLabel}>
        {markers.map(({ x, y, trade, card }) => (
          <button
            key={trade.positionId}
            type="button"
            className="equity-dot"
            style={{ left: x, top: y }}
            aria-label={cardLabel(card, onSelectTrade ? SELECT_HINT : undefined)}
            data-testid="equity-dot"
            data-position-id={trade.positionId}
            {...dotEvents(
              { kind: "trade", id: trade.positionId },
              onSelectTrade ? () => onSelectTrade(trade.positionId) : undefined,
            )}
          />
        ))}
        {/* After the trades: on top where the last trade closed just before now, and last, as
            it is in time. */}
        {now && nowContent && (
          <span
            className="equity-dot equity-dot-now"
            style={{ left: now.x, top: now.y }}
            role="img"
            aria-label={cardLabel(nowContent)}
            data-testid="equity-now-dot"
            {...dotEvents({ kind: "now" }, undefined)}
          />
        )}
      </div>
      {shown && <ChartCard card={shown.card} anchor={shown.anchor} width={width} />}
    </div>
  );
}

/** The hover card. Hidden from screen readers: each dot's label says the same. */
function ChartCard({
  card,
  anchor,
  width,
}: {
  readonly card: CardContent;
  readonly anchor: { readonly x: number; readonly y: number };
  readonly width: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Measured before paint, so the card is placed (and flipped) inside the chart at once.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const next = { width: element.offsetWidth, height: element.offsetHeight };
    setSize((current) =>
      current.width === next.width && current.height === next.height ? current : next,
    );
  });
  const place = placeCard(anchor, size, { width, height: HEIGHT });
  return (
    <div
      ref={ref}
      className={`equity-card side-${place.side}`}
      style={{ left: place.left, top: place.top }}
      aria-hidden="true"
      data-testid="equity-card"
    >
      <p className="equity-card-head">
        <span className="equity-card-title">{card.title}</span>
        {card.badge && (
          <span className={`equity-card-badge ${card.badge.tone}`}>{card.badge.text}</span>
        )}
      </p>
      {card.subtitle && <p className="equity-card-sub">{card.subtitle}</p>}
      <dl>
        {card.rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd className={row.tone}>{row.value}</dd>
          </div>
        ))}
      </dl>
      {card.note && <p className="equity-card-note">{card.note}</p>}
    </div>
  );
}
