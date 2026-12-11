import type { LivePaperPosition, RatchetTier, SessionControlAction } from "@nexustrade/shared";
import { useEffect, useRef, useState } from "react";

import { EquityChart } from "../components/EquityChart.js";
import { StopLadder } from "../components/StopLadder.js";
import { TokenLink } from "../components/TokenLink.js";
import { Watchlist } from "../components/Watchlist.js";
import {
  direction,
  exitReasonWords,
  formatClockTime,
  formatDurationShort,
  formatNumber,
  formatPriceSol,
  formatSignedPct,
  formatSignedSol,
  sentenceCase,
  shortenMint,
} from "../format.js";
import { ENTRY_NOT_RECORDED, entryNotRecorded, WIN_RULE_WORDS } from "../historyStats.js";
import type { OverviewPosition, OverviewSession, SessionClosedTrade } from "../sessionTypes.js";

export interface ActiveSessionViewProps {
  readonly session?: OverviewSession | undefined;
  readonly onSendCommand?: (action: SessionControlAction, targetPositionId?: string) => void;
  /**
   * When set, the session and position controls are shown disabled with this note, and no
   * command is ever sent. The live pages set it; the demo, whose controls work, doesn't.
   */
  readonly controlsDisabledNote?: string | undefined;
}

const CONTROLS_NOTE_ID = "session-controls-note";

/** How long a Trades row stays highlighted after its chart dot is clicked. */
export const TRADE_FLASH_MS = 3000;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const TIER_WORDS: Readonly<Record<RatchetTier, string>> = {
  TIER_2: "Tier 2 locked (+35%)",
  TIER_1: "Tier 1 locked (+20%)",
  SCRATCH: "Scratch armed (+0.5%)",
  RUNNING: "Running",
  TIER_0_DRAWDOWN: "Smart hold (−8% grace)",
  HARD_STOP: "Entry stop",
};

/** The session's own clock: its start plus the elapsed time the feed reports. */
export function sessionNowMs(
  session: Pick<OverviewSession, "startedAtMs" | "elapsedSeconds">,
): number {
  return session.startedAtMs + session.elapsedSeconds * 1000;
}

/**
 * When the position opened. The dev API's transform sends `openedAt` (ISO) in place of
 * `openedAtMs`, so both are read.
 */
export function positionOpenedAtMs(position: LivePaperPosition): number | undefined {
  if (Number.isFinite(position.openedAtMs)) return position.openedAtMs;
  const openedAt = (position as { readonly openedAt?: unknown }).openedAt;
  if (typeof openedAt === "string") {
    const parsed = Date.parse(openedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * A position's unrealized P/L in SOL: tokens held at the current price, less the SOL still at
 * cost. This is the daemon's own formula for `totalUnrealizedPnlSol`. Undefined when the feed
 * doesn't carry the position's size.
 */
export function positionUnrealizedSol(position: OverviewPosition): number | undefined {
  const { tokensHeld, costBasisSol, spotPriceSol } = position;
  if (
    tokensHeld === undefined ||
    costBasisSol === undefined ||
    !Number.isFinite(tokensHeld) ||
    !Number.isFinite(costBasisSol) ||
    !Number.isFinite(spotPriceSol)
  ) {
    return undefined;
  }
  return tokensHeld * spotPriceSol - costBasisSol;
}

/** SOL at cost across the open positions; undefined unless every position reports it. */
export function openCostBasisSol(positions: readonly OverviewPosition[]): number | undefined {
  let total = 0;
  for (const position of positions) {
    if (position.costBasisSol === undefined || !Number.isFinite(position.costBasisSol)) {
      return undefined;
    }
    total += position.costBasisSol;
  }
  return total > 0 ? total : undefined;
}

/** Closed trades, newest first. */
export function tradesNewestFirst(
  trades: readonly SessionClosedTrade[],
): readonly SessionClosedTrade[] {
  return [...trades].sort((left, right) => right.closedAtMs - left.closedAtMs);
}

export function ActiveSessionView({
  session,
  onSendCommand,
  controlsDisabledNote,
}: ActiveSessionViewProps) {
  // The equity chart and the Trades table point at each other: a row under the pointer or focus
  // highlights its dot, and a clicked dot scrolls to its row and highlights it for a moment.
  const tradeRows = useRef(new Map<string, HTMLTableRowElement>());
  const [linkedTradeId, setLinkedTradeId] = useState<string>();
  const [flash, setFlash] = useState<{ readonly id: string; readonly count: number }>();
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(undefined), TRADE_FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);
  const selectTrade = (positionId: string) => {
    const row = tradeRows.current.get(positionId);
    if (!row) return;
    if (typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
    }
    // A new object each time, so clicking the same dot again restarts the highlight.
    setFlash((current) => ({ id: positionId, count: (current?.count ?? 0) + 1 }));
  };
  const registerTradeRow = (positionId: string, row: HTMLTableRowElement | null) => {
    if (row) tradeRows.current.set(positionId, row);
    else tradeRows.current.delete(positionId);
  };

  if (!session) {
    return (
      <div className="view overview" data-testid="active-session-view">
        <div className="empty-session">
          <h1>Overview</h1>
          <p>No active paper trading daemon running or session state file found.</p>
          <p className="hint">
            Start the daemon via <code>pnpm daemon:paper</code> to begin streaming live session
            telemetry.
          </p>
        </div>
      </div>
    );
  }

  const disabled = controlsDisabledNote !== undefined;
  const send = (action: SessionControlAction, positionId?: string) => {
    if (!disabled) onSendCommand?.(action, positionId);
  };
  const controls: ControlsState = disabled
    ? { disabled: true, note: controlsDisabledNote, noteId: CONTROLS_NOTE_ID }
    : { disabled: false };
  const showsControls = hasSessionControls(session.status) || session.openPositions.length > 0;
  const nowMs = sessionNowMs(session);
  const netDirection = direction(session.netSessionPnlSol);

  return (
    <div className="view overview" data-testid="active-session-view">
      <section className="hero" aria-label="Telemetry Banner">
        <div>
          <h1 className="label">Portfolio equity</h1>
          <p className="hero-value">
            {formatNumber(session.currentPortfolioSol, 4)}
            <span className="unit"> SOL</span>
          </p>
          <p className="hero-change">
            <span className={netDirection}>
              {formatSignedSol(session.netSessionPnlSol)} SOL (
              {formatSignedPct(session.netSessionPnlPct)})
            </span>{" "}
            <span className="muted">this session</span>
          </p>
          {session.openPositions.length > 0 && <HeroUnrealized session={session} />}
          <p className="hero-meta">
            <code>{session.sessionId}</code>
            {session.haltReason ? ` · ${sentenceCase(session.haltReason)}` : ""}
          </p>
          <HealthLine session={session} />
        </div>
        <div className="hero-side">
          <SessionControls status={session.status} onAction={send} controls={controls} />
          {controls.disabled && showsControls && (
            <p className="controls-note" id={controls.noteId} data-testid="controls-note">
              {controls.note}
            </p>
          )}
        </div>
      </section>

      <EquityChart
        startingSol={session.initialPortfolioSol}
        startedAtMs={session.startedAtMs}
        nowMs={nowMs}
        trades={session.closedTrades}
        closedTradesCount={session.closedTradesCount}
        currentEquitySol={session.currentPortfolioSol}
        openPositionCount={session.openPositions.length}
        unrealizedPnlSol={session.unrealizedPnlSol}
        linkedTradeId={linkedTradeId}
        onSelectTrade={selectTrade}
      />

      <section aria-label="Performance Counters">
        <dl className="figures">
          <div className="figure">
            <dt>Realized P/L</dt>
            <dd className={direction(session.realizedPnlSol)}>
              {formatSignedSol(session.realizedPnlSol)} SOL
            </dd>
          </div>
          <div className="figure">
            <dt>Unrealized P/L</dt>
            <dd className={direction(session.unrealizedPnlSol)}>
              {formatSignedSol(session.unrealizedPnlSol)} SOL
            </dd>
          </div>
          <div className="figure" title={WIN_RULE_WORDS}>
            <dt>Wins (P/L &gt; 0)</dt>
            <dd>
              {session.winsCount} <span className="of">of {session.closedTradesCount} closed</span>
            </dd>
            {session.scratchesCount > 0 && (
              <dd className="figure-sub">
                {session.scratchesCount} scratch{session.scratchesCount === 1 ? "" : "es"} at
                exactly 0 SOL
              </dd>
            )}
          </div>
          <div className="figure">
            <dt>Open positions</dt>
            <dd>
              {session.openPositionCount}{" "}
              <span className="of">of {session.maxConcurrentPositions}</span>
            </dd>
          </div>
        </dl>
      </section>

      <OpenPositions session={session} nowMs={nowMs} onAction={send} controls={controls} />
      <Trades
        session={session}
        flashTradeId={flash?.id}
        onLinkTrade={setLinkedTradeId}
        registerRow={registerTradeRow}
      />
      <Watchlist items={session.watchlist} />
    </div>
  );
}

/**
 * The daemon's own health figures, quietly: amber when a tick has failed or a position closed
 * without a price.
 */
function HealthLine({ session }: { readonly session: OverviewSession }) {
  const errors = finiteCount(session.consecutiveErrorCount);
  const unresolved =
    finiteCount(session.unresolvedPositionCount) ??
    (Array.isArray(session.unresolvedPositions) ? session.unresolvedPositions.length : undefined);
  const cash =
    typeof session.currentCashSol === "number" && Number.isFinite(session.currentCashSol)
      ? session.currentCashSol
      : undefined;
  const warn = (errors ?? 0) > 0 || (unresolved ?? 0) > 0;
  return (
    <p className={warn ? "health-line warn" : "health-line"} data-testid="health-line">
      <span className="health-label">{warn ? "Daemon health: check" : "Daemon health"}</span>
      <span title="Tick errors in a row. The daemon halts the session at 3.">
        {errors ?? "—"} {errors === 1 ? "error" : "errors"} in a row
      </span>
      <span title="Positions closed without a fresh price. They're valued at 0 and left out of equity until reconciled.">
        {unresolved ?? "—"} unresolved {unresolved === 1 ? "position" : "positions"}
      </span>
      <span title="SOL not tied up in open positions.">
        {cash === undefined ? "—" : formatNumber(cash, 4)} SOL cash
      </span>
    </p>
  );
}

function finiteCount(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function HeroUnrealized({ session }: { readonly session: OverviewSession }) {
  const costBasis = openCostBasisSol(session.openPositions);
  const pct = costBasis === undefined ? undefined : (session.unrealizedPnlSol / costBasis) * 100;
  const count = session.openPositions.length;
  return (
    <p className="hero-unrealized" data-testid="hero-unrealized">
      <span className={direction(session.unrealizedPnlSol)}>
        {formatSignedSol(session.unrealizedPnlSol)} SOL
        {pct === undefined ? "" : ` (${formatSignedPct(pct)})`}
      </span>{" "}
      <span className="muted">
        unrealized in {count} open position{count === 1 ? "" : "s"}
      </span>
    </p>
  );
}

/** Whether the controls work, or are shown disabled with a note explaining why. */
type ControlsState =
  | { readonly disabled: false }
  | { readonly disabled: true; readonly note: string; readonly noteId: string };

function hasSessionControls(status: string): boolean {
  return status === "RUNNING" || status === "PAUSED";
}

/** Props for a control button: disabled and described by the note, or working. */
function controlProps(controls: ControlsState, onClick: () => void, title?: string) {
  return controls.disabled
    ? { disabled: true, title: controls.note, "aria-describedby": controls.noteId }
    : { onClick, ...(title ? { title } : {}) };
}

function SessionControls({
  status,
  onAction,
  controls,
}: {
  readonly status: string;
  readonly onAction: (action: SessionControlAction) => void;
  readonly controls: ControlsState;
}) {
  if (!hasSessionControls(status)) return null;
  return (
    <div className="session-controls" role="group" aria-label="Session Control Suite">
      {status === "RUNNING" && (
        <button type="button" className="btn" {...controlProps(controls, () => onAction("PAUSE"))}>
          Pause session
        </button>
      )}
      {status === "PAUSED" && (
        <button type="button" className="btn" {...controlProps(controls, () => onAction("RESUME"))}>
          Resume session
        </button>
      )}
      <button
        type="button"
        className="btn"
        {...controlProps(
          controls,
          () => onAction("START_EXITING"),
          "Graceful wind-down: no new buys; open positions ride to their exits",
        )}
      >
        Start exiting
      </button>
    </div>
  );
}

function OpenPositions({
  session,
  nowMs,
  onAction,
  controls,
}: {
  readonly session: OverviewSession;
  readonly nowMs: number;
  readonly onAction: (action: SessionControlAction, positionId?: string) => void;
  readonly controls: ControlsState;
}) {
  const positions = session.openPositions;
  return (
    <section className="block" aria-label="Open Positions Grid">
      <div className="block-head">
        <h2>Open positions</h2>
        <span className="meta">
          {positions.length} of {session.maxConcurrentPositions}
        </span>
      </div>
      {positions.length === 0 ? (
        <p className="empty-line">No open positions.</p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          aria-label="Open positions; scroll horizontally for all columns"
          tabIndex={0}
        >
          <table className="positions-table">
            <thead>
              <tr>
                <th scope="col">Token</th>
                <th scope="col" className="num">
                  Entry → current
                </th>
                <th scope="col" className="num">
                  Unrealized P/L
                </th>
                <th scope="col">Stop floor → peak</th>
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {positions.map((position) => (
                <PositionRow
                  key={position.positionId}
                  position={position}
                  nowMs={nowMs}
                  onAction={onAction}
                  controls={controls}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function PositionRow({
  position,
  nowMs,
  onAction,
  controls,
}: {
  readonly position: OverviewPosition;
  readonly nowMs: number;
  readonly onAction: (action: SessionControlAction, positionId?: string) => void;
  readonly controls: ControlsState;
}) {
  const name = position.symbol ?? shortenMint(position.mintAddress);
  const openedAt = positionOpenedAtMs(position);
  const held = openedAt === undefined ? "—" : formatDurationShort((nowMs - openedAt) / 1000);
  const pnlPct = position.currentPnlBps / 100;
  const pnlDirection = direction(pnlPct, 2);
  const unrealizedSol = positionUnrealizedSol(position);
  const aboveStop = (position.currentPnlBps - position.currentStopFloorBps) / 100;
  return (
    <tr
      className={position.drawdownState === "EVALUATING_DRAWDOWN" ? "row-drawdown" : undefined}
      data-testid={`active-pos-${position.positionId}`}
    >
      <td>
        <TokenLink mintAddress={position.mintAddress} symbol={position.symbol} />
        <span className="sub" data-testid="position-tier">
          {TIER_WORDS[position.activeTier] ?? sentenceCase(position.activeTier)}
          {position.drawdownState === "EVALUATING_DRAWDOWN" ? " · smart hold" : ""}
        </span>
      </td>
      <td className="num">
        <PriceMove from={position.entryPriceSol} to={position.spotPriceSol} />
        <span className="sub">held {held}</span>
      </td>
      <td className="num" data-testid="position-unrealized">
        {unrealizedSol === undefined ? (
          <span className={pnlDirection}>{formatSignedPct(pnlPct)}</span>
        ) : (
          <>
            <span className={direction(unrealizedSol)}>{formatSignedSol(unrealizedSol)} SOL</span>
            <span className={`sub ${pnlDirection}`}>{formatSignedPct(pnlPct)}</span>
          </>
        )}
      </td>
      <td>
        <span className="ladder-row">
          <span className="ladder-end" data-testid="position-stop-floor">
            {formatSignedPct(position.currentStopFloorBps / 100)}
          </span>
          <StopLadder
            stopFloorBps={position.currentStopFloorBps}
            currentBps={position.currentPnlBps}
            peakBps={position.peakGainBps}
          />
          <span className="ladder-end" data-testid="position-peak">
            {formatSignedPct(position.peakGainBps / 100)}
          </span>
        </span>
        <span className="sub">
          {aboveStop >= 0
            ? `${aboveStop.toFixed(2)}% above stop`
            : `${Math.abs(aboveStop).toFixed(2)}% below stop`}
        </span>
      </td>
      <td className="num">
        <button
          type="button"
          className="btn btn-sm"
          aria-label={`Market close position: ${name}`}
          {...controlProps(controls, () => onAction("MANUAL_EXIT", position.positionId))}
        >
          Close
        </button>
      </td>
    </tr>
  );
}

function Trades({
  session,
  flashTradeId,
  onLinkTrade,
  registerRow,
}: {
  readonly session: OverviewSession;
  readonly flashTradeId: string | undefined;
  readonly onLinkTrade: (positionId: string | undefined) => void;
  readonly registerRow: (positionId: string, row: HTMLTableRowElement | null) => void;
}) {
  const trades = session.closedTrades;
  return (
    <section className="block" aria-label="Closed Trades">
      <div className="block-head">
        <h2>Trades</h2>
        <span className="meta">{session.closedTradesCount} closed</span>
      </div>
      {!trades || trades.length === 0 ? (
        <p className="empty-line">
          {trades === undefined && session.closedTradesCount > 0
            ? "This session feed doesn't include the closed trades."
            : "No closed trades yet."}
        </p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          aria-label="Trades; scroll horizontally for all columns"
          tabIndex={0}
        >
          <table className="trades-table">
            <thead>
              <tr>
                <th scope="col">Token</th>
                <th scope="col" className="num">
                  Entry → exit
                </th>
                <th scope="col" className="num">
                  P/L
                </th>
              </tr>
            </thead>
            <tbody>
              {tradesNewestFirst(trades).map((trade) => {
                const tradeDirection = direction(trade.realizedPnlSol);
                return (
                  <tr
                    key={trade.positionId}
                    ref={(row) => registerRow(trade.positionId, row)}
                    className={flashTradeId === trade.positionId ? "trade-flash" : undefined}
                    data-testid={`trade-${trade.positionId}`}
                    onMouseEnter={() => onLinkTrade(trade.positionId)}
                    onMouseLeave={() => onLinkTrade(undefined)}
                    onFocus={() => onLinkTrade(trade.positionId)}
                    onBlur={() => onLinkTrade(undefined)}
                  >
                    <td>
                      <TokenLink mintAddress={trade.mintAddress} symbol={trade.symbol} />
                      <span className="sub" title={trade.exitReason}>
                        {exitReasonWords(trade.exitReason)}
                      </span>
                    </td>
                    {entryNotRecorded(trade.exitReason) ? (
                      // A written-off or reconciled trade: its entry and buy time are stand-ins.
                      <td className="num" data-testid="trade-exit-only">
                        <span className="sr-only">Exit price </span>
                        <Price value={trade.exitPriceSol} />
                        <span className="sr-only">. {ENTRY_NOT_RECORDED}</span>
                      </td>
                    ) : (
                      <td className="num">
                        <PriceMove from={trade.entryPriceSol} to={trade.exitPriceSol} />
                        <span className="sub">
                          held {formatDurationShort((trade.closedAtMs - trade.openedAtMs) / 1000)}
                        </span>
                      </td>
                    )}
                    <td className="num">
                      <span className={tradeDirection}>
                        {formatSignedSol(trade.realizedPnlSol)} SOL
                      </span>
                      <span className={`sub ${tradeDirection}`}>
                        {formatSignedPct(trade.realizedPnlBps / 100)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ActivityFeed session={session} />
    </section>
  );
}

function ActivityFeed({ session }: { readonly session: OverviewSession }) {
  const logs = session.recentActivityLogs;
  // The session's clock, as the rest of the Overview uses: today's entries show seconds.
  const nowMs = sessionNowMs(session);
  return (
    <details className="raw-feed" aria-label="Activity Feed">
      <summary>Raw activity ({logs.length})</summary>
      {logs.length === 0 ? (
        <p className="empty-line">No activity logged yet.</p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          aria-label="Raw activity; scroll horizontally for all columns"
          tabIndex={0}
        >
          <table className="activity-table">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Type</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log, index) => (
                <tr key={`${log.timestamp}-${index}`}>
                  <td className="activity-time">{formatClockTime(log.timestamp, nowMs)}</td>
                  <td className="activity-type">{sentenceCase(log.type)}</td>
                  <td>
                    {log.mintAddress ? (
                      <>
                        <TokenLink mintAddress={log.mintAddress} symbol={log.symbol} />{" "}
                        <span>{log.message}</span>
                      </>
                    ) : (
                      log.message
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

function PriceMove({ from, to }: { readonly from: number; readonly to: number }) {
  return (
    <>
      <Price value={from} />
      <span aria-hidden="true"> → </span>
      <span className="sr-only"> to </span>
      <Price value={to} />
    </>
  );
}

function Price({ value }: { readonly value: number }) {
  const price = formatPriceSol(value);
  return (
    <span title={`${price.full} SOL`}>
      <span aria-hidden="true">{price.display}</span>
      <span className="sr-only">{price.full} SOL</span>
    </span>
  );
}
