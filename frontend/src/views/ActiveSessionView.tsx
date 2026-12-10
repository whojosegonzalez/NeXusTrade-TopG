import type {
  ActiveSessionTelemetry,
  LivePaperPosition,
  RatchetTier,
  SessionControlAction,
} from "@nexustrade/shared";

import { EquityChart } from "../components/EquityChart.js";
import { Watchlist, birdeyeTokenUrl } from "../components/Watchlist.js";
import {
  direction,
  exitReasonWords,
  formatDurationShort,
  formatNumber,
  formatPriceSol,
  formatSignedPct,
  formatSignedSol,
  sentenceCase,
  shortenMint,
} from "../format.js";
import type { OverviewSession, SessionClosedTrade } from "../sessionTypes.js";

export interface ActiveSessionViewProps {
  readonly session?: OverviewSession | undefined;
  readonly onSendCommand?: (action: SessionControlAction, targetPositionId?: string) => void;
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
export function sessionNowMs(session: ActiveSessionTelemetry): number {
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

/** Closed trades, newest first. */
export function tradesNewestFirst(
  trades: readonly SessionClosedTrade[],
): readonly SessionClosedTrade[] {
  return [...trades].sort((left, right) => right.closedAtMs - left.closedAtMs);
}

export function ActiveSessionView({ session, onSendCommand }: ActiveSessionViewProps) {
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

  const send = (action: SessionControlAction, positionId?: string) => {
    onSendCommand?.(action, positionId);
  };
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
          <p className="hero-meta">
            <code>{session.sessionId}</code>
            {session.haltReason ? ` · ${sentenceCase(session.haltReason)}` : ""}
          </p>
        </div>
        <SessionControls status={session.status} onAction={send} />
      </section>

      <EquityChart
        startingSol={session.initialPortfolioSol}
        startedAtMs={session.startedAtMs}
        nowMs={nowMs}
        trades={session.closedTrades}
        closedTradesCount={session.closedTradesCount}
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
            <dt>Wins</dt>
            <dd>
              {session.winsCount} <span className="of">of {session.closedTradesCount} closed</span>
            </dd>
          </div>
          <div className="figure">
            <dt>Open positions</dt>
            <dd>
              {session.openPositionCount}{" "}
              <span className="of">of {session.maxConcurrentPositions}</span>
            </dd>
          </div>
          <div className="figure">
            <dt>Tokens watched</dt>
            <dd>{session.watchlist.length}</dd>
          </div>
        </dl>
      </section>

      <OpenPositions session={session} nowMs={nowMs} onAction={send} />
      <Trades session={session} />
      <Watchlist items={session.watchlist} />
    </div>
  );
}

function SessionControls({
  status,
  onAction,
}: {
  readonly status: string;
  readonly onAction: (action: SessionControlAction) => void;
}) {
  if (status !== "RUNNING" && status !== "PAUSED") return null;
  return (
    <div className="session-controls" role="group" aria-label="Session Control Suite">
      {status === "RUNNING" && (
        <button type="button" className="btn" onClick={() => onAction("PAUSE")}>
          Pause session
        </button>
      )}
      {status === "PAUSED" && (
        <button type="button" className="btn" onClick={() => onAction("RESUME")}>
          Resume session
        </button>
      )}
      <button
        type="button"
        className="btn"
        title="Graceful wind-down: no new buys; open positions ride to their exits"
        onClick={() => onAction("START_EXITING")}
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
}: {
  readonly session: ActiveSessionTelemetry;
  readonly nowMs: number;
  readonly onAction: (action: SessionControlAction, positionId?: string) => void;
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
                  P/L
                </th>
                <th scope="col" className="num">
                  Stop floor
                </th>
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {positions.map((position) => {
                const name = position.symbol ?? shortenMint(position.mintAddress);
                const openedAt = positionOpenedAtMs(position);
                const held =
                  openedAt === undefined ? "—" : formatDurationShort((nowMs - openedAt) / 1000);
                const floorDistance = (position.currentPnlBps - position.currentStopFloorBps) / 100;
                return (
                  <tr
                    key={position.positionId}
                    className={
                      position.drawdownState === "EVALUATING_DRAWDOWN" ? "row-drawdown" : undefined
                    }
                    data-testid={`active-pos-${position.positionId}`}
                  >
                    <td>
                      <a
                        href={birdeyeTokenUrl(position.mintAddress)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="token-link"
                        title={`View ${name} on Birdeye`}
                      >
                        {name}
                      </a>
                      <span className="sub">
                        {TIER_WORDS[position.activeTier] ?? sentenceCase(position.activeTier)}
                        {position.drawdownState === "EVALUATING_DRAWDOWN" ? " · smart hold" : ""}
                      </span>
                    </td>
                    <td className="num">
                      <PriceMove from={position.entryPriceSol} to={position.spotPriceSol} />
                      <span className="sub">held {held}</span>
                    </td>
                    <td className="num">
                      <span className={direction(position.currentPnlBps / 100, 2)}>
                        {formatSignedPct(position.currentPnlBps / 100)}
                      </span>
                      <span className="sub">
                        peak {formatSignedPct(position.peakGainBps / 100)}
                      </span>
                    </td>
                    <td className="num">
                      {formatSignedPct(position.currentStopFloorBps / 100)}
                      <span className="sub">{floorDistance.toFixed(2)}% away</span>
                    </td>
                    <td className="num">
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-label={`Market close position: ${name}`}
                        onClick={() => onAction("MANUAL_EXIT", position.positionId)}
                      >
                        Close
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Trades({ session }: { readonly session: OverviewSession }) {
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
                const name = trade.symbol ?? shortenMint(trade.mintAddress);
                const tradeDirection = direction(trade.realizedPnlSol);
                return (
                  <tr key={trade.positionId} data-testid={`trade-${trade.positionId}`}>
                    <td>
                      <a
                        href={birdeyeTokenUrl(trade.mintAddress)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="token-link"
                        title={`View ${name} on Birdeye`}
                      >
                        {name}
                      </a>
                      <span className="sub" title={trade.exitReason}>
                        {exitReasonWords(trade.exitReason)}
                      </span>
                    </td>
                    <td className="num">
                      <PriceMove from={trade.entryPriceSol} to={trade.exitPriceSol} />
                      <span className="sub">
                        held {formatDurationShort((trade.closedAtMs - trade.openedAtMs) / 1000)}
                      </span>
                    </td>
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

function ActivityFeed({ session }: { readonly session: ActiveSessionTelemetry }) {
  const logs = session.recentActivityLogs;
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
                  <td className="activity-time">{new Date(log.timestamp).toLocaleTimeString()}</td>
                  <td className="activity-type">{sentenceCase(log.type)}</td>
                  <td>
                    {log.mintAddress ? (
                      <>
                        <a
                          href={birdeyeTokenUrl(log.mintAddress)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="token-link"
                          title={`View ${log.symbol ?? "token"} on Birdeye`}
                        >
                          {log.symbol ?? shortenMint(log.mintAddress)}
                        </a>{" "}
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
