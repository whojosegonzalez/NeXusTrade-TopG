// Filters: what the scanner saw in the latest session and why it passed on candidates, from the
// daemon's observation report as it is. Read only.

import { useEffect, useState, type ReactNode } from "react";

import { TokenLink } from "../components/TokenLink.js";
import { formatClockTime, formatNumber, rejectionReasonWords } from "../format.js";
import type {
  AvoidedRug,
  MissedWinner,
  ObservationReport,
  ObservationReportResult,
} from "../observationReport.js";

const DASH = "—";

export interface FiltersViewProps {
  /** Loads the live report; called once each time the tab opens. */
  readonly load?: () => Promise<ObservationReportResult>;
  /** A report to show as it is, instead of loading one (demo mode's generated report). */
  readonly report?: ObservationReport;
  /** Demo mode: the report comes from the simulation, not the daemon. */
  readonly demo?: boolean;
  readonly nowMs?: number;
}

type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "missing"; readonly message: string }
  | { readonly status: "failed"; readonly message: string }
  | { readonly status: "loaded"; readonly report: ObservationReport };

export function FiltersView({ load, report, demo = false, nowMs = Date.now() }: FiltersViewProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (report || !load) return;
    let current = true;
    setState({ status: "loading" });
    load().then(
      (result) => {
        if (!current) return;
        setState(
          result.kind === "ok"
            ? { status: "loaded", report: result.report }
            : { status: "missing", message: result.message },
        );
      },
      (error: unknown) => {
        if (!current) return;
        setState({
          status: "failed",
          message: error instanceof Error ? error.message : String(error),
        });
      },
    );
    return () => {
      current = false;
    };
  }, [load, report, attempt]);

  const shown: LoadState = report ? { status: "loaded", report } : state;

  return (
    <div className="view filters" data-testid="filters-view">
      <div className="view-head">
        <h1>Filters</h1>
      </div>
      {shown.status === "loading" ? (
        <p className="empty-line">Loading the observation report…</p>
      ) : shown.status === "missing" ? (
        <p className="empty-line">Not available. {shown.message}</p>
      ) : shown.status === "failed" ? (
        <div className="empty-line">
          <p>Couldn&apos;t load the observation report. {shown.message}</p>
          <button type="button" className="btn btn-sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : (
        <ReportBody report={shown.report} demo={demo} nowMs={nowMs} />
      )}
    </div>
  );
}

function ReportBody({
  report,
  demo,
  nowMs,
}: {
  readonly report: ObservationReport;
  readonly demo: boolean;
  readonly nowMs: number;
}) {
  const generatedMs = report.generatedAt === undefined ? NaN : Date.parse(report.generatedAt);
  const generated = Number.isFinite(generatedMs)
    ? `, generated ${formatClockTime(generatedMs, nowMs)}`
    : "";
  return (
    <>
      <p className="meta view-scope">
        {demo ? (
          <>
            This demo session&apos;s observation report{generated}, built from its made-up
            candidates the way the daemon builds its own.
          </>
        ) : (
          <>
            The latest session&apos;s observation report{generated}. The daemon rewrites it during
            every session, so earlier sessions&apos; reports aren&apos;t kept.
          </>
        )}
      </p>

      <section aria-label="Candidate counts">
        <dl className="figures">
          <Count label="Candidates seen" value={report.totalCandidatesObserved} />
          <Count label="Bought" value={report.executedBuysCount} />
          <Count label="Rejected" value={report.filteredRejectedCount} />
          <Count
            label="Still on the watchlist"
            value={report.watchlistRadarCount}
            sub="Neither bought nor rejected"
          />
        </dl>
      </section>

      <RejectionReasons breakdown={report.rejectionReasonBreakdown} />
      {!demo && (
        <p className="caution-note" role="note" data-testid="report-caution">
          {REPORT_UNITS_CAUTION}
        </p>
      )}
      <MissedWinners rows={report.missedWinners} />
      <AvoidedRugs rows={report.avoidedRugs} />
    </>
  );
}

function Count({
  label,
  value,
  sub,
}: {
  readonly label: string;
  readonly value: number | undefined;
  readonly sub?: string;
}) {
  return (
    <div className="figure">
      <dt>{label}</dt>
      <dd>{value === undefined ? DASH : formatNumber(value, 0)}</dd>
      {sub !== undefined && <dd className="figure-sub">{sub}</dd>}
    </div>
  );
}

/** "+17,179.76%", "−94.86%". */
function signedPct(value: number | undefined): string {
  if (value === undefined) return DASH;
  return `${value > 0 ? "+" : ""}${formatNumber(value, 2)}%`;
}

/** The reason in plain words, with the daemon's code in a tooltip. */
function Reason({ code, fallback = DASH }: { readonly code?: string; readonly fallback?: string }) {
  if (code === undefined) return <>{fallback}</>;
  return (
    <span className="has-tip" title={code}>
      {rejectionReasonWords(code)}
    </span>
  );
}

function Token({
  symbol,
  mintAddress,
}: {
  readonly symbol?: string;
  readonly mintAddress?: string;
}) {
  if (mintAddress === undefined) return <>{symbol ?? DASH}</>;
  return <TokenLink mintAddress={mintAddress} symbol={symbol} />;
}

/**
 * The daemon's report mixes USD and SOL prices (it passes a USD price where a SOL price is
 * expected), so its largest gains and drops are unreliable. The numbers are shown as the file
 * holds them; this note says so. The demo's generated report has no such mix.
 */
export const REPORT_UNITS_CAUTION =
  "Known issue: this report mixes USD and SOL prices, so the largest gains, the group near +31% and RAY's drop are probably artefacts. A backend fix is planned.";

function Block({
  id,
  title,
  meta,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly meta: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="block" aria-labelledby={id}>
      <div className="block-head">
        <h2 id={id}>{title}</h2>
        <span className="meta">{meta}</span>
      </div>
      {children}
    </section>
  );
}

function Scroll({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div
      className="table-scroll"
      role="region"
      aria-label={`${label}; scroll horizontally for all columns`}
      tabIndex={0}
    >
      {children}
    </div>
  );
}

function RejectionReasons({ breakdown }: { readonly breakdown: Readonly<Record<string, number>> }) {
  const entries = Object.entries(breakdown).sort(
    ([leftCode, left], [rightCode, right]) => right - left || leftCode.localeCompare(rightCode),
  );
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  return (
    <Block
      id="filters-reasons-heading"
      title="Why candidates were rejected"
      meta="Hover a reason for the daemon's code"
    >
      {entries.length === 0 ? (
        <p className="empty-line">No rejections recorded.</p>
      ) : (
        <Scroll label="Rejections by reason">
          <table className="filters-table">
            <thead>
              <tr>
                <th scope="col">Reason</th>
                <th scope="col" className="num">
                  Candidates
                </th>
                <th scope="col" className="num">
                  Share
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map(([code, count]) => (
                <tr key={code} data-testid="reason-row">
                  <th scope="row">
                    <Reason code={code} />
                  </th>
                  <td className="num">{formatNumber(count, 0)}</td>
                  <td className="num">
                    {total > 0 ? `${((count / total) * 100).toFixed(0)}%` : DASH}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      )}
    </Block>
  );
}

function MissedWinners({ rows }: { readonly rows: readonly MissedWinner[] }) {
  return (
    <Block
      id="filters-missed-heading"
      title="Missed winners"
      meta="Not bought, then up 15% or more from the first price seen"
    >
      {rows.length === 0 ? (
        <p className="empty-line">No missed winners recorded.</p>
      ) : (
        <Scroll label="Missed winners">
          <table className="filters-table">
            <thead>
              <tr>
                <th scope="col">Token</th>
                <th scope="col">Why it wasn&apos;t bought</th>
                <th scope="col" className="num">
                  Peak gain
                </th>
                <th scope="col" className="num">
                  Watched
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.mintAddress ?? ""}-${index}`} data-testid="missed-winner-row">
                  <td>
                    <Token symbol={row.symbol} mintAddress={row.mintAddress} />
                  </td>
                  <td>
                    <Reason
                      code={row.rejectionReason}
                      fallback={row.cohort === "WATCHLIST_RADAR" ? "Still on the watchlist" : DASH}
                    />
                  </td>
                  <td className={row.peakGainPct === undefined ? "num" : "num gain"}>
                    {signedPct(row.peakGainPct)}
                  </td>
                  <td className="num">
                    {row.durationMinutes === undefined ? DASH : `${row.durationMinutes} min`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      )}
    </Block>
  );
}

function AvoidedRugs({ rows }: { readonly rows: readonly AvoidedRug[] }) {
  return (
    <Block
      id="filters-rugs-heading"
      title="Avoided rugs"
      meta="Rejected, then down 30% or more from the first price seen"
    >
      {rows.length === 0 ? (
        <p className="empty-line">No avoided rugs recorded.</p>
      ) : (
        <Scroll label="Avoided rugs">
          <table className="filters-table">
            <thead>
              <tr>
                <th scope="col">Token</th>
                <th scope="col">Why it was rejected</th>
                <th scope="col" className="num">
                  Largest drop
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.mintAddress ?? ""}-${index}`} data-testid="avoided-rug-row">
                  <td>
                    <Token symbol={row.symbol} mintAddress={row.mintAddress} />
                  </td>
                  <td>
                    <Reason code={row.rejectionReason} />
                  </td>
                  <td className={row.maxLossPct === undefined ? "num" : "num loss"}>
                    {signedPct(row.maxLossPct)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      )}
    </Block>
  );
}
