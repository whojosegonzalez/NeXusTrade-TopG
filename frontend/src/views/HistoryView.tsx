import type { HistoricalSessionSummary, HistoricalTrade } from "@nexustrade/shared";
import { Fragment, useState, type ReactNode } from "react";

import { HistoryEquityChart } from "../components/HistoryEquityChart.js";
import { PnlCalendar } from "../components/PnlCalendar.js";
import { TokenLink } from "../components/TokenLink.js";
import {
  direction,
  exitReasonWords,
  formatDay,
  formatDurationShort,
  formatNumber,
  formatPriceSol,
  formatSignedPct,
  formatSignedSol,
  sentenceCase,
  shortenMint,
} from "../format.js";
import {
  HISTORY_RANGES,
  breakdown,
  buildHistoryEquity,
  dailyPnl,
  finite,
  givenBack,
  sessionEndMs,
  sessionFigures,
  sessionStartMs,
  sessionsInRange,
  sessionsNewestFirst,
  sessionsOnDay,
  summarizeHistory,
  tierBreakdown,
  tierWords,
  tradesOf,
  dayBounds,
  ENTRY_NOT_RECORDED,
  entryNotRecorded,
  WIN_RULE_WORDS,
  type BreakdownRow,
  type HistoryRange,
} from "../historyStats.js";

const DASH = "—";

export interface HistoryViewProps {
  readonly sessions?: readonly HistoricalSessionSummary[];
  /** Loads the archived sessions. Without it there is no Ledger / Archive switch (demo mode). */
  readonly loadArchive?: () => Promise<readonly HistoricalSessionSummary[]>;
  /** The clock the 1W and 1M ranges count back from; defaults to now. */
  readonly nowMs?: number;
}

type Source = "LEDGER" | "ARCHIVE";

type ArchiveState =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "loaded"; readonly sessions: readonly HistoricalSessionSummary[] }
  | { readonly status: "failed"; readonly message: string };

export function HistoryView({ sessions = [], loadArchive, nowMs: fixedNowMs }: HistoryViewProps) {
  const [source, setSource] = useState<Source>("LEDGER");
  const [archive, setArchive] = useState<ArchiveState>({ status: "idle" });
  const [range, setRange] = useState<HistoryRange>("ALL");
  const [selectedDay, setSelectedDay] = useState<string>();
  const nowMs = fixedNowMs ?? Date.now();

  const chooseSource = (next: Source) => {
    setSource(next);
    setSelectedDay(undefined);
    if (
      next === "ARCHIVE" &&
      loadArchive &&
      (archive.status === "idle" || archive.status === "failed")
    ) {
      setArchive({ status: "loading" });
      loadArchive().then(
        (loaded) => setArchive({ status: "loaded", sessions: loaded }),
        (error: unknown) =>
          setArchive({
            status: "failed",
            message: error instanceof Error ? error.message : String(error),
          }),
      );
    }
  };

  const active: readonly HistoricalSessionSummary[] =
    source === "LEDGER" ? sessions : archive.status === "loaded" ? archive.sessions : [];
  const inRange = sessionsInRange(active, range, nowMs);
  const rangeWords = HISTORY_RANGES.find((option) => option.id === range)!.words;

  return (
    <div className="view history" data-testid="history-view">
      <div className="view-head">
        <h1>History</h1>
        <div className="view-controls">
          {loadArchive && (
            <Segmented
              label="Session source"
              value={source}
              options={[
                { id: "LEDGER", label: "Ledger" },
                { id: "ARCHIVE", label: "Archive" },
              ]}
              onChange={chooseSource}
            />
          )}
          <Segmented
            label="Range"
            value={range}
            options={HISTORY_RANGES}
            onChange={(next) => {
              setRange(next);
              setSelectedDay(undefined);
            }}
          />
        </div>
      </div>

      {source === "ARCHIVE" && archive.status === "loading" ? (
        <p className="empty-line">Loading the archive…</p>
      ) : source === "ARCHIVE" && archive.status === "failed" ? (
        <div className="empty-line">
          <p>Couldn&apos;t load the archive. {archive.message}</p>
          <button type="button" className="btn btn-sm" onClick={() => chooseSource("ARCHIVE")}>
            Try again
          </button>
        </div>
      ) : active.length === 0 ? (
        <p className="empty-line">
          {source === "ARCHIVE" ? "The archive has no sessions." : "No past sessions yet."}
        </p>
      ) : inRange.length === 0 ? (
        <p className="empty-line">
          No sessions ended in {rangeWords}. <LastSessionNote sessions={active} nowMs={nowMs} />
        </p>
      ) : (
        <HistoryBody
          sessions={inRange}
          selectedDay={selectedDay}
          onSelectDay={setSelectedDay}
          nowMs={nowMs}
        />
      )}
    </div>
  );
}

function LastSessionNote({
  sessions,
  nowMs,
}: {
  readonly sessions: readonly HistoricalSessionSummary[];
  readonly nowMs: number;
}) {
  const ends = sessions.map(sessionEndMs).filter(finite);
  if (ends.length === 0) return null;
  return <>The last one ended {formatDay(Math.max(...ends), nowMs)}.</>;
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly { readonly id: T; readonly label: string }[];
  readonly onChange: (value: T) => void;
}) {
  return (
    <div className="range" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          className="range-option"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function HistoryBody({
  sessions,
  selectedDay,
  onSelectDay,
  nowMs,
}: {
  readonly sessions: readonly HistoricalSessionSummary[];
  readonly selectedDay: string | undefined;
  readonly onSelectDay: (key: string | undefined) => void;
  readonly nowMs: number;
}) {
  const summary = summarizeHistory(sessions);
  const equity = buildHistoryEquity(sessions);
  const days = dailyPnl(sessions);
  const day = selectedDay !== undefined && days.has(selectedDay) ? selectedDay : undefined;
  const listed = sessionsNewestFirst(day ? sessionsOnDay(sessions, day) : sessions);
  const trades = sessions.flatMap((session) => tradesOf(session) ?? []);
  const starts = sessions.map(sessionStartMs).filter(finite);
  const ends = sessions.map(sessionEndMs).filter(finite);

  return (
    <>
      <p className="meta view-scope">
        {sessions.length} {sessions.length === 1 ? "session" : "sessions"}
        {starts.length > 0 && ends.length > 0
          ? `, ${formatDay(Math.min(...starts), nowMs)} – ${formatDay(Math.max(...ends), nowMs)}`
          : ""}
      </p>
      <HeadlineFigures summary={summary} />

      <section className="block" aria-labelledby="history-equity-heading">
        <div className="block-head">
          <h2 id="history-equity-heading">Cumulative equity</h2>
        </div>
        <HistoryEquityChart equity={equity} sessionCount={sessions.length} nowMs={nowMs} />
      </section>

      <section className="block" aria-labelledby="history-calendar-heading">
        <div className="block-head">
          <h2 id="history-calendar-heading">Daily P/L</h2>
          <span className="meta">By trade close, local time · select a day for its sessions</span>
        </div>
        <PnlCalendar days={days} selectedDay={day} onSelectDay={onSelectDay} nowMs={nowMs} />
      </section>

      <section className="block" aria-labelledby="history-sessions-heading">
        <div className="block-head">
          <h2 id="history-sessions-heading">Sessions</h2>
          <span className="meta" data-testid="session-count">
            {day ? (
              <>
                {listed.length} on {formatDay(dayBounds(day).start, nowMs)} ·{" "}
                <button
                  type="button"
                  className="link-button"
                  onClick={() => onSelectDay(undefined)}
                >
                  Show all {sessions.length}
                </button>
              </>
            ) : (
              `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}`
            )}
          </span>
        </div>
        <SessionsTable sessions={listed} nowMs={nowMs} />
      </section>

      <section className="block" aria-labelledby="history-breakdown-heading">
        <div className="block-head">
          <h2 id="history-breakdown-heading">Breakdown</h2>
          <span className="meta">
            {trades.length} {trades.length === 1 ? "trade" : "trades"}
          </span>
        </div>
        {trades.length === 0 ? (
          <p className="empty-line">No trades in this range.</p>
        ) : (
          <div className="breakdowns">
            <BreakdownTable
              title="By exit reason"
              keyHeading="Exit reason"
              rows={breakdown(trades, (trade) => trade.exitReason)}
              labelOf={(key) => (key ? exitReasonWords(key) : "Not recorded")}
            />
            <BreakdownTable
              title="By final tier"
              keyHeading="Final tier"
              rows={tierBreakdown(trades)}
              labelOf={(key) => tierWords(key) ?? (key ? sentenceCase(key) : "Not recorded")}
            />
          </div>
        )}
      </section>
    </>
  );
}

function Figure({
  label,
  value,
  tone,
  sub,
  title,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly tone?: string | undefined;
  readonly sub?: ReactNode;
  readonly title?: string | undefined;
}) {
  return (
    <div className="figure" title={title}>
      <dt>{label}</dt>
      <dd className={tone}>{value}</dd>
      {sub !== undefined && <dd className="figure-sub">{sub}</dd>}
    </div>
  );
}

/** What the time-weighted return is, for its tooltip. */
export function timeWeightedWords(walletResets: number): string {
  const resets =
    walletResets === 0
      ? ""
      : walletResets === 1
        ? " The wallet reset between sessions is stepped over, so refilling the wallet counts as neither a gain nor a loss."
        : ` The ${walletResets} wallet resets between sessions are stepped over, so refilling the wallet counts as neither a gain nor a loss.`;
  return `Time-weighted return: each session's return on the capital it started with, compounded in order.${resets} Net P/L in SOL is the plain sum of every session's P/L.`;
}

/** "43 wins · 75 losses", and scratches when there are any. */
function outcomeWords(wins: number, losses: number, scratches: number, separator: string): string {
  return [
    plural(wins, "win", "wins"),
    plural(losses, "loss", "losses"),
    ...(scratches > 0 ? [plural(scratches, "scratch", "scratches")] : []),
  ].join(separator);
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function tradeName(trade: HistoricalTrade): string {
  if (typeof trade.symbol === "string" && trade.symbol) return trade.symbol;
  return typeof trade.mintAddress === "string" ? shortenMint(trade.mintAddress) : DASH;
}

function solText(value: number | undefined): string {
  return value === undefined ? DASH : `${formatSignedSol(value)} SOL`;
}

function HeadlineFigures({ summary }: { readonly summary: ReturnType<typeof summarizeHistory> }) {
  const {
    netPnlSol,
    netPnlPct,
    tradeCount,
    walletResets,
    wins,
    losses,
    scratches,
    winRatePct,
    averageWin,
    averageLoss,
    bestTrade,
    worstTrade,
    worstDrawdown,
  } = summary;
  const traded = tradeCount !== undefined && tradeCount > 0;
  const tradeSub = (trade: HistoricalTrade | undefined) =>
    trade
      ? `${tradeName(trade)}${finite(trade.finalPnlBps) ? ` · ${formatSignedPct(trade.finalPnlBps / 100)}` : ""}`
      : undefined;

  return (
    <section aria-label="Headline figures">
      <dl className="figures history-figures">
        <Figure
          label="Net P/L"
          value={solText(netPnlSol)}
          tone={netPnlSol === undefined ? undefined : direction(netPnlSol)}
          sub={
            netPnlPct === undefined ? undefined : (
              <span className="has-tip">{formatSignedPct(netPnlPct)} time-weighted</span>
            )
          }
          title={timeWeightedWords(walletResets)}
        />
        <Figure
          label="Win rate (P/L > 0)"
          value={winRatePct === undefined ? DASH : `${winRatePct.toFixed(1)}%`}
          sub={
            wins + losses + scratches > 0
              ? outcomeWords(wins, losses, scratches, " · ")
              : "No trades"
          }
          title={WIN_RULE_WORDS}
        />
        <Figure
          label="Trades"
          value={traded ? String(tradeCount) : DASH}
          sub={`in ${plural(summary.sessionCount, "session", "sessions")}`}
        />
        <Figure
          label="Average win"
          value={solText(averageWin?.sol)}
          tone={averageWin ? direction(averageWin.sol) : undefined}
          sub={averageWin?.pct === undefined ? undefined : formatSignedPct(averageWin.pct)}
        />
        <Figure
          label="Average loss"
          value={solText(averageLoss?.sol)}
          tone={averageLoss ? direction(averageLoss.sol) : undefined}
          sub={averageLoss?.pct === undefined ? undefined : formatSignedPct(averageLoss.pct)}
        />
        <Figure
          label="Best trade"
          value={solText(bestTrade?.finalPnlSol)}
          tone={bestTrade ? direction(bestTrade.finalPnlSol) : undefined}
          sub={tradeSub(bestTrade)}
        />
        <Figure
          label="Worst trade"
          value={solText(worstTrade?.finalPnlSol)}
          tone={worstTrade ? direction(worstTrade.finalPnlSol) : undefined}
          sub={tradeSub(worstTrade)}
        />
        <Figure
          label="Worst drawdown"
          value={worstDrawdown === undefined ? DASH : formatSignedPct(worstDrawdown.pct)}
          tone={worstDrawdown && worstDrawdown.pct < 0 ? "loss" : undefined}
          sub={
            worstDrawdown === undefined
              ? undefined
              : worstDrawdown.sol < 0
                ? `${formatSignedSol(worstDrawdown.sol)} SOL from ${formatNumber(worstDrawdown.peakSol, 4)}`
                : "Never below a peak"
          }
          title="Largest fall from a running peak of equity, trade by trade; a wallet reset starts a new peak"
        />
      </dl>
    </section>
  );
}

function formatStarted(ms: number, nowMs: number): string {
  const at = new Date(ms);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${formatDay(ms, nowMs)}, ${two(at.getHours())}:${two(at.getMinutes())}`;
}

function sessionKey(session: HistoricalSessionSummary, index: number): string {
  return `${String(session.sessionId)}-${String(session.startedAt)}-${index}`;
}

function SessionsTable({
  sessions,
  nowMs,
}: {
  readonly sessions: readonly HistoricalSessionSummary[];
  readonly nowMs: number;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div
      className="table-scroll"
      role="region"
      aria-label="Sessions; scroll horizontally for all columns"
      tabIndex={0}
    >
      <table className="sessions-table">
        <thead>
          <tr>
            <th scope="col">Started</th>
            <th scope="col" className="num">
              Duration
            </th>
            <th scope="col" className="num">
              Trades
            </th>
            <th scope="col" className="num" title={WIN_RULE_WORDS}>
              Win rate
            </th>
            <th scope="col" className="num">
              P/L
            </th>
            <th scope="col" className="num">
              Capital
            </th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((session, index) => {
            const key = sessionKey(session, index);
            return (
              <SessionRows
                key={key}
                id={`session-trades-${index}`}
                session={session}
                expanded={open.has(key)}
                onToggle={() => toggle(key)}
                nowMs={nowMs}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SessionRows({
  id,
  session,
  expanded,
  onToggle,
  nowMs,
}: {
  readonly id: string;
  readonly session: HistoricalSessionSummary;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly nowMs: number;
}) {
  const figures = sessionFigures(session);
  const started = sessionStartMs(session);
  const noTrades = figures.tradeCount === 0;
  const showPnl = figures.netPnlSol !== undefined && !(noTrades && figures.netPnlSol === 0);
  const capital = (value: number | undefined) =>
    value === undefined ? DASH : formatNumber(value, 4);

  return (
    <Fragment>
      <tr className="session-row" data-testid="session-row">
        <td>
          <button
            type="button"
            className="row-toggle"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={onToggle}
          >
            <svg className="chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            </svg>
            <span className="sr-only">Trades of the session started </span>
            {started === undefined ? DASH : formatStarted(started, nowMs)}
          </button>
          {typeof session.sessionId === "string" && (
            <span className="sub mono">{session.sessionId}</span>
          )}
        </td>
        <td className="num">
          {figures.durationSeconds === undefined
            ? DASH
            : formatDurationShort(figures.durationSeconds)}
        </td>
        <td className="num">{figures.tradeCount ? figures.tradeCount : DASH}</td>
        <td
          className="num"
          title={
            figures.wins !== undefined && figures.losses !== undefined && !noTrades
              ? outcomeWords(figures.wins, figures.losses, figures.scratches ?? 0, ", ")
              : undefined
          }
        >
          {figures.winRatePct === undefined ? DASH : `${figures.winRatePct.toFixed(1)}%`}
        </td>
        <td className="num">
          {showPnl ? (
            <>
              <span className={direction(figures.netPnlSol!)}>{solText(figures.netPnlSol)}</span>
              {figures.netPnlPct !== undefined && (
                <span className={`sub ${direction(figures.netPnlSol!)}`}>
                  {formatSignedPct(figures.netPnlPct)}
                </span>
              )}
            </>
          ) : (
            DASH
          )}
        </td>
        <td className="num">
          {capital(figures.startSol)} → {capital(figures.endSol)}
        </td>
      </tr>
      {expanded && (
        <tr className="session-detail" id={id}>
          <td colSpan={6}>
            <SessionTrades session={session} tradeCount={figures.tradeCount} nowMs={nowMs} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function SessionTrades({
  session,
  tradeCount,
  nowMs,
}: {
  readonly session: HistoricalSessionSummary;
  readonly tradeCount: number | undefined;
  readonly nowMs: number;
}) {
  const trades = tradesOf(session);
  if (!trades) {
    return (
      <p className="empty-line">
        {tradeCount
          ? `This ledger entry records ${plural(tradeCount, "trade", "trades")} but not their details.`
          : "This ledger entry doesn't record its trades."}
      </p>
    );
  }
  if (trades.length === 0) return <p className="empty-line">No trades in this session.</p>;
  const ordered = [...trades].sort(
    (left, right) => (Date.parse(left.exitedAt) || 0) - (Date.parse(right.exitedAt) || 0),
  );

  return (
    <table className="trades-table">
      <caption className="sr-only">Trades of {String(session.sessionId)}</caption>
      <thead>
        <tr>
          <th scope="col">Token</th>
          <th scope="col" className="num">
            Entry → exit
          </th>
          <th scope="col">Exit reason</th>
          <th scope="col" className="num">
            Held
          </th>
          <th scope="col" className="num">
            P/L
          </th>
          <th scope="col" className="num">
            Given back
          </th>
        </tr>
      </thead>
      <tbody>
        {ordered.map((trade, index) => (
          <TradeRow key={`${String(trade.tradeId)}-${index}`} trade={trade} nowMs={nowMs} />
        ))}
      </tbody>
    </table>
  );
}

function priceText(value: unknown) {
  return finite(value) ? formatPriceSol(value) : { display: DASH, full: "not recorded" };
}

function TradeRow({ trade, nowMs }: { readonly trade: HistoricalTrade; readonly nowMs: number }) {
  const entry = priceText(trade.entryPriceSol);
  const exit = priceText(trade.exitPriceSol);
  const exitedAt = Date.parse(trade.exitedAt);
  const tier =
    typeof trade.finalTier === "string"
      ? (tierWords(trade.finalTier) ?? sentenceCase(trade.finalTier))
      : undefined;
  const back = givenBack(trade);
  const pnl = finite(trade.finalPnlSol) ? trade.finalPnlSol : undefined;
  // A written-off or reconciled trade: its entry, hold time and peak are stand-ins.
  const standIn = entryNotRecorded(trade.exitReason);

  return (
    <tr data-testid="trade-row">
      <td>
        {typeof trade.mintAddress === "string" && trade.mintAddress ? (
          <TokenLink mintAddress={trade.mintAddress} symbol={trade.symbol || undefined} />
        ) : (
          <span className="token-name">{tradeName(trade)}</span>
        )}
        <span className="sub">
          {Number.isFinite(exitedAt) ? `Closed ${formatStarted(exitedAt, nowMs)}` : DASH}
        </span>
      </td>
      {standIn ? (
        <td className="num" title={`Exit ${exit.full} SOL. ${ENTRY_NOT_RECORDED}`}>
          <span className="sr-only">Exit price </span>
          {exit.display}
          <span className="sr-only">. {ENTRY_NOT_RECORDED}</span>
        </td>
      ) : (
        <td className="num" title={`Entry ${entry.full} SOL, exit ${exit.full} SOL`}>
          {entry.display} → {exit.display}
        </td>
      )}
      <td>
        {typeof trade.exitReason === "string" && trade.exitReason
          ? exitReasonWords(trade.exitReason)
          : DASH}
        <span className="sub">{tier ? `Final tier: ${tier}` : DASH}</span>
      </td>
      <td className="num" title={standIn ? ENTRY_NOT_RECORDED : undefined}>
        {!standIn && finite(trade.holdDurationSeconds)
          ? formatDurationShort(trade.holdDurationSeconds)
          : DASH}
      </td>
      <td className="num">
        {pnl === undefined ? (
          DASH
        ) : (
          <>
            <span className={direction(pnl)}>{solText(pnl)}</span>
            {finite(trade.finalPnlBps) && (
              <span className={`sub ${direction(pnl)}`}>
                {formatSignedPct(trade.finalPnlBps / 100)}
              </span>
            )}
          </>
        )}
      </td>
      <td
        className="num"
        title={
          standIn
            ? "Peak not recorded for this trade"
            : back
              ? `Peak ${formatSignedPct(trade.peakGainBps / 100)}, exit ${formatSignedPct(trade.finalPnlBps / 100)}`
              : finite(trade.peakGainBps)
                ? "Never above its entry price"
                : "Peak not recorded"
        }
      >
        {back ? (
          <>
            {back.points.toFixed(2)} pts
            {back.sol !== undefined && <span className="sub">{formatNumber(back.sol, 4)} SOL</span>}
          </>
        ) : (
          DASH
        )}
      </td>
    </tr>
  );
}

function BreakdownTable({
  title,
  keyHeading,
  rows,
  labelOf,
}: {
  readonly title: string;
  readonly keyHeading: string;
  readonly rows: readonly BreakdownRow[];
  readonly labelOf: (key: string) => string;
}) {
  return (
    <div
      className="table-scroll"
      role="region"
      aria-label={`${title}; scroll horizontally for all columns`}
      tabIndex={0}
    >
      <table className="breakdown-table">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{keyHeading}</th>
            <th scope="col" className="num">
              Trades
            </th>
            <th scope="col" className="num">
              Win rate
            </th>
            <th scope="col" className="num">
              P/L
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} data-testid="breakdown-row">
              <th scope="row">{labelOf(row.key)}</th>
              <td className="num">{row.trades}</td>
              <td className="num">{row.winRatePct.toFixed(1)}%</td>
              <td className={`num ${direction(row.pnlSol)}`}>{solText(row.pnlSol)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
