import type {
  DashboardCandidate,
  DashboardCohort,
  DashboardRun,
  DashboardSafety,
} from "@nexustrade/shared";

import type { DashboardData } from "../dashboardData.js";
import { formatClockTime, formatDay, formatDurationShort } from "../format.js";

const outcomeLabels = ["TARGET_FIRST", "STOP_FIRST", "MAX_HOLD"] as const;

export interface ResearchFilters {
  readonly phase: string;
  readonly setPhase: (phase: string) => void;
  readonly runId: string;
  readonly setRunId: (runId: string) => void;
  readonly reportKind: string;
  readonly setReportKind: (kind: string) => void;
  readonly providerEvidence: string;
  readonly setProviderEvidence: (evidence: string) => void;
  readonly selectedCandidateId?: string | undefined;
  readonly setSelectedCandidateId: (id?: string) => void;
}

export interface ResearchViewProps extends ResearchFilters {
  /** The exported archive, once loaded. */
  readonly data: DashboardData | undefined;
  /** Why it couldn't be loaded. */
  readonly error: string | undefined;
  /** For the export's age; defaults to now. */
  readonly nowMs?: number;
}

/**
 * Research: the local research archive the dashboard export wrote, read-only. The page says
 * when that export was made and which phases it holds, since it isn't refreshed on its own.
 */
export function ResearchView({ data, error, nowMs, ...filters }: ResearchViewProps) {
  return (
    <div className="view research" data-testid="research-view">
      <div className="view-head">
        <h1>Research</h1>
      </div>
      {error ? (
        <section className="state-panel" aria-live="polite">
          <h2>Local dashboard data is unavailable</h2>
          <p>{error}</p>
          <p>Generate archive data locally, then refresh this read-only page.</p>
        </section>
      ) : !data ? (
        <p className="empty-line">Loading local research archive data…</p>
      ) : (
        <ArchiveExplorer data={data} nowMs={nowMs ?? Date.now()} {...filters} />
      )}
    </div>
  );
}

function ArchiveExplorer({
  data,
  nowMs,
  phase,
  setPhase,
  runId,
  setRunId,
  reportKind,
  setReportKind,
  providerEvidence,
  setProviderEvidence,
  selectedCandidateId,
  setSelectedCandidateId,
}: ResearchFilters & { readonly data: DashboardData; readonly nowMs: number }) {
  const phases = [...new Set([...data.runs, ...data.cohorts].map((item) => item.phase))].sort();
  const reportKinds = [
    ...new Set([
      ...data.runs.flatMap((run) => run.reportKinds ?? ["NOT_REPORTED"]),
      ...data.cohorts.map((cohort) => cohort.reportKind ?? "NOT_REPORTED"),
    ]),
  ].sort();
  const runsById = new Map(data.runs.map((run) => [run.id, run]));
  const visibleRuns = data.runs.filter((run) => {
    const hasProviderEvidence = run.providerPressure.length > 0;
    return (
      (phase === "ALL" || run.phase === phase) &&
      (runId === "ALL" || run.id === runId) &&
      (reportKind === "ALL" || (run.reportKinds ?? ["NOT_REPORTED"]).includes(reportKind)) &&
      (providerEvidence === "ALL" ||
        (providerEvidence === "REPORTED" ? hasProviderEvidence : !hasProviderEvidence))
    );
  });
  const visibleCohorts = data.cohorts.filter(
    (cohort) =>
      (phase === "ALL" || cohort.phase === phase) &&
      (reportKind === "ALL" || (cohort.reportKind ?? "NOT_REPORTED") === reportKind),
  );
  const cohortsById = new Map(data.cohorts.map((cohort) => [cohort.id, cohort]));
  const visibleCandidates = data.candidates.filter((candidate) => {
    const candidateRun = runsById.get(candidate.runId);
    const candidateCohort = cohortsById.get(candidate.cohortId);
    return (
      (phase === "ALL" || candidateRun?.phase === phase) &&
      (runId === "ALL" || candidate.runId === runId) &&
      (reportKind === "ALL" ||
        (candidateRun?.reportKinds ?? ["NOT_REPORTED"]).includes(reportKind) ||
        (candidateCohort?.reportKind ?? "NOT_REPORTED") === reportKind)
    );
  });
  const selectedCandidate =
    visibleCandidates.find((candidate) => candidate.id === selectedCandidateId) ??
    visibleCandidates[0];

  const exportedMs = Date.parse(data.manifest.generatedAt);
  const { safety } = data.manifest;
  const holdings = [
    plural(data.runs.length, "run", "runs"),
    plural(data.cohorts.length, "cohort", "cohorts"),
    plural(data.candidates.length, "candidate", "candidates"),
  ].join(", ");

  return (
    <>
      <p className="meta view-scope" data-testid="research-scope">
        The local research archive: earlier phases&apos; runs, cohorts and candidates, as the
        dashboard export last wrote them. It isn&apos;t refreshed on its own, and nothing here is a
        strategy input.
      </p>
      <dl className="figures research-figures" aria-label="Research archive">
        <div className="figure">
          <dt>Data exported</dt>
          <dd data-testid="research-exported">
            {Number.isFinite(exportedMs) ? formatDay(exportedMs, nowMs) : "Unknown"}
          </dd>
          {Number.isFinite(exportedMs) && (
            <dd className="figure-sub">
              {formatClockTime(exportedMs, nowMs)} · {formatAge(nowMs - exportedMs)}
            </dd>
          )}
        </div>
        <div className="figure">
          <dt>Phases</dt>
          <dd data-testid="research-phases">{phases.length > 0 ? phases.join(", ") : "None"}</dd>
          <dd className="figure-sub">{holdings}</dd>
        </div>
        <div className="figure">
          <dt>Mode</dt>
          <dd>PAPER / shadow-only</dd>
          <dd className="figure-sub">Execution disabled</dd>
        </div>
        <div className="figure">
          <dt>Baseline</dt>
          <dd>
            BUY {safety.buyScoreThreshold} · WATCH {safety.watchScoreThreshold}
          </dd>
          <dd className="figure-sub">Score thresholds at export</dd>
        </div>
      </dl>

      <section className="provenance meta" aria-label="Data provenance">
        <span>
          Archive root: <code>{data.manifest.archiveRoot}</code>
        </span>
        <span>Includes: {data.manifest.requestedPhaseIncludes.join(", ")}</span>
        <span>
          Fingerprint: <code>{data.manifest.contentFingerprint}</code>
        </span>
      </section>

      <section className="block research-filters" aria-label="Archive filters">
        <div className="form-group">
          <label htmlFor="phase-filter">Display phase</label>
          <select
            id="phase-filter"
            value={phase}
            onChange={(event) => {
              setPhase(event.target.value);
              setRunId("ALL");
            }}
          >
            <option value="ALL">All included phases</option>
            {phases.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </div>
        <div className="form-group">
          <label htmlFor="run-filter">Display run</label>
          <select id="run-filter" value={runId} onChange={(event) => setRunId(event.target.value)}>
            <option value="ALL">All displayed runs</option>
            {data.runs
              .filter((run) => phase === "ALL" || run.phase === phase)
              .map((run) => (
                <option key={run.id} value={run.id}>
                  {run.label}
                </option>
              ))}
          </select>
        </div>
        <div className="form-group">
          <label htmlFor="report-kind-filter">Report kind</label>
          <select
            id="report-kind-filter"
            value={reportKind}
            onChange={(event) => setReportKind(event.target.value)}
          >
            <option value="ALL">All report kinds</option>
            {reportKinds.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </div>
        <div className="form-group">
          <label htmlFor="provider-evidence-filter">Provider pressure evidence</label>
          <select
            id="provider-evidence-filter"
            value={providerEvidence}
            onChange={(event) => setProviderEvidence(event.target.value)}
          >
            <option value="ALL">Reported and not reported</option>
            <option value="REPORTED">Reported</option>
            <option value="NOT_REPORTED">Not reported</option>
          </select>
        </div>
        <p className="hint">Filters affect this local view only; they are not strategy inputs.</p>
      </section>

      <ArchiveLibrary runs={visibleRuns} />
      <OutcomeComparison cohorts={visibleCohorts} runs={data.runs} />
      <ProviderPressure runs={visibleRuns} />
      <CandidateInspector
        candidates={visibleCandidates}
        selected={selectedCandidate}
        onSelect={setSelectedCandidateId}
        safety={data.manifest.safety}
      />
    </>
  );
}

function ArchiveLibrary({ runs }: { readonly runs: DashboardData["runs"] }) {
  return (
    <section className="block" aria-labelledby="archive-library-heading">
      <div className="block-head">
        <h2 id="archive-library-heading">Archived runs</h2>
        <span className="meta">{plural(runs.length, "run", "runs")} shown</span>
      </div>
      <div
        className="table-scroll"
        role="region"
        aria-label="Archived runs table; scroll horizontally for all columns"
        tabIndex={0}
      >
        <table className="research-runs">
          <thead>
            <tr>
              <th>Phase</th>
              <th>Run</th>
              <th>Safety</th>
              <th>Cycles</th>
              <th>Recorded UTC</th>
              <th>Report kind</th>
              <th>Archive</th>
              <th>Structured source</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id}>
                <td>{run.phase}</td>
                <td>{run.label}</td>
                <td>{run.safetyStatus}</td>
                <td>{run.cycleCount}</td>
                <td>{formatDateRange(run.startedAt, run.endedAt)}</td>
                <td>{(run.reportKinds ?? ["NOT_REPORTED"]).join(", ")}</td>
                <td>
                  <code>{run.archivePath}</code>
                </td>
                <td>
                  {run.sourceReports.map((report) => (
                    <code key={report}>{report}</code>
                  ))}
                </td>
              </tr>
            ))}
            {runs.length === 0 && (
              <tr>
                <td colSpan={8}>No runs match the selected display filter.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function OutcomeComparison({
  cohorts,
  runs,
}: {
  readonly cohorts: readonly DashboardCohort[];
  readonly runs: readonly DashboardRun[];
}) {
  const runLabels = new Map(runs.map((run) => [run.id, run.label]));
  return (
    <section className="block" aria-labelledby="outcome-heading">
      <h2 id="outcome-heading">Outcome labels (later observations, not entry inputs)</h2>
      {cohorts.map((cohort) => (
        <OutcomeCohort key={cohort.id} cohort={cohort} runLabels={runLabels} />
      ))}
      {cohorts.length === 0 && <p>No supported outcome cohort was included in this export.</p>}
    </section>
  );
}

function OutcomeCohort({
  cohort,
  runLabels,
}: {
  readonly cohort: DashboardCohort;
  readonly runLabels: ReadonlyMap<string, string>;
}) {
  const maximum = Math.max(1, ...outcomeLabels.map((label) => cohort.labelCounts[label] ?? 0));
  return (
    <article className="cohort-card">
      <h3>{cohort.label}</h3>
      <p>
        <strong>{cohort.conclusion}</strong>: {cohort.conclusionReason}
      </p>
      <div className="outcome-bars" aria-label={`${cohort.label} label counts`}>
        {outcomeLabels.map((label) => {
          const count = cohort.labelCounts[label] ?? 0;
          return (
            <div key={label}>
              <span>{label}</span>
              <meter min="0" max={maximum} value={count}>
                {count}
              </meter>
              <b>{count}</b>
            </div>
          );
        })}
      </div>
      <div
        className="table-scroll cohort-table"
        role="region"
        aria-label="Cohort evidence table; scroll horizontally for all columns"
        tabIndex={0}
      >
        <table>
          <caption>Cohort evidence and provenance</caption>
          <thead>
            <tr>
              <th>Selected</th>
              <th>Exact 3/5/15 coverage</th>
              <th>Member runs</th>
              <th>Report kind</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{cohort.candidateCount}</td>
              <td>{cohort.exactCoverageCount}</td>
              <td>{cohort.memberRunIds.map((id) => runLabels.get(id) ?? id).join(", ")}</td>
              <td>{cohort.reportKind ?? "NOT_REPORTED"}</td>
              <td>
                <code>{cohort.sourceReport}</code>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="cohort-evidence-grid">
        <EvidenceList
          title="Selected source-run shares"
          values={cohort.concentration.selectedRunSharesPct}
        />
        <EvidenceList
          title="Target-first source-run shares"
          values={cohort.concentration.targetRunSharesPct}
        />
        <EvidenceList
          title="Non-target source-run shares"
          values={cohort.concentration.nonTargetRunSharesPct}
        />
      </div>
      <div
        className="table-scroll cohort-table"
        role="region"
        aria-label="Cohort gates table; scroll horizontally for all columns"
        tabIndex={0}
      >
        <table>
          <caption>Pre-registered cohort gates</caption>
          <thead>
            <tr>
              <th>Gate</th>
              <th>Result</th>
              <th>Recorded detail</th>
            </tr>
          </thead>
          <tbody>
            {cohort.gates.map((gate) => (
              <tr key={gate.name}>
                <td>{gate.name}</td>
                <td>{gate.passed ? "PASS" : "NOT MET"}</td>
                <td>{gate.detail}</td>
              </tr>
            ))}
            {cohort.gates.length === 0 && (
              <tr>
                <td colSpan={3}>NOT_REPORTED</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </article>
  );
}

function EvidenceList({
  title,
  values,
}: {
  readonly title: string;
  readonly values: Readonly<Record<string, number>>;
}) {
  const entries = Object.entries(values).sort(([left], [right]) => left.localeCompare(right));
  return (
    <section className="evidence-list">
      <h4>{title}</h4>
      {entries.length === 0 ? (
        <p>NOT_REPORTED</p>
      ) : (
        <ul>
          {entries.map(([label, value]) => (
            <li key={label}>
              {label}: {formatPercent(value)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ProviderPressure({ runs }: { readonly runs: DashboardData["runs"] }) {
  const pressure = runs.flatMap((run) =>
    run.providerPressure.map((row) => ({ ...row, run: run.label })),
  );
  return (
    <section className="block" aria-labelledby="provider-heading">
      <h2 id="provider-heading">Provider pressure</h2>
      <div
        className="provider-table-scroll"
        role="region"
        aria-label="Provider pressure table; scroll horizontally for all columns"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th>Run</th>
              <th>Provider</th>
              <th>Stage</th>
              <th>Live upstream</th>
              <th>Upstream rate limits</th>
              <th>Upstream errors</th>
              <th>Cache</th>
              <th>Cooldown skips</th>
              <th>Budget deferrals</th>
              <th>Controller deferrals</th>
              <th>Venue guard (skip / allow)</th>
              <th>Unavailable</th>
              <th>Provenance</th>
            </tr>
          </thead>
          <tbody>
            {pressure.map((row) => (
              <tr key={`${row.run}-${row.provider}`}>
                <td>{row.run}</td>
                <td>{row.provider}</td>
                <td>{row.stage}</td>
                <td>{row.liveUpstreamRows}</td>
                <td>{row.upstreamRateLimited}</td>
                <td>{row.upstreamErrors}</td>
                <td>{row.cacheHits}</td>
                <td>{row.cooldownSkips}</td>
                <td>{formatCount(row.quoteBudgetDeferrals)}</td>
                <td>{formatCount(row.controllerDeferrals)}</td>
                <td>
                  {formatCount(row.venueGuardSkips)} / {formatCount(row.venueGuardAllows)}
                </td>
                <td>{row.unavailable}</td>
                <td>
                  <details className="provider-provenance">
                    <summary>Show source path</summary>
                    <code>{row.sourceReport}</code>
                  </details>
                </td>
              </tr>
            ))}
            {pressure.length === 0 && (
              <tr>
                <td colSpan={13}>NOT_REPORTED for the displayed runs.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="hint">
        Upstream outcomes, cache behavior, local controller/budget deferrals, and venue guards are
        intentionally separate. NOT_REPORTED is not zero.
      </p>
    </section>
  );
}

function CandidateInspector(input: {
  readonly candidates: readonly DashboardCandidate[];
  readonly selected?: DashboardCandidate;
  readonly onSelect: (candidateId: string) => void;
  readonly safety: DashboardSafety;
}) {
  return (
    <section className="block" aria-labelledby="candidate-heading">
      <h2 id="candidate-heading">Candidate inspector</h2>
      <div className="candidate-pick">
        <label htmlFor="candidate-select">Archived candidate</label>
        <select
          id="candidate-select"
          value={input.selected?.id ?? ""}
          onChange={(event) => input.onSelect(event.target.value)}
        >
          {input.candidates.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.symbol ?? candidate.mintAddress} · {candidate.decisionId}
            </option>
          ))}
        </select>
      </div>
      {input.selected ? (
        <CandidateDetail candidate={input.selected} safety={input.safety} />
      ) : (
        <p>No candidate is available.</p>
      )}
    </section>
  );
}

function CandidateDetail({
  candidate,
  safety,
}: {
  readonly candidate: DashboardCandidate;
  readonly safety: DashboardSafety;
}) {
  const score = candidate.decisionFeatures.find((feature) => feature.key === "score")?.value;
  return (
    <article className="candidate-detail">
      <h3>{candidate.symbol ?? candidate.mintAddress}</h3>
      <dl className="candidate-context">
        <div>
          <dt>Original decision</dt>
          <dd>{candidate.classification}</dd>
        </div>
        <div>
          <dt>Original decision time</dt>
          <dd>{new Date(candidate.decidedAt).toLocaleString()}</dd>
        </div>
        <div>
          <dt>Original score</dt>
          <dd>{score === undefined ? "MISSING" : formatValue(score)}</dd>
        </div>
        <div>
          <dt>Original threshold context</dt>
          <dd>
            BUY {safety.buyScoreThreshold} · WATCH {safety.watchScoreThreshold}
          </dd>
        </div>
        <div className="candidate-reason">
          <dt>Recorded reason</dt>
          <dd>{candidate.classificationReason}</dd>
        </div>
      </dl>
      <div
        className="candidate-table-scroll"
        role="region"
        aria-label="Decision-time facts table; scroll horizontally for all columns"
        tabIndex={0}
      >
        <table>
          <caption>Decision-time facts</caption>
          <thead>
            <tr>
              <th>Family</th>
              <th>Fact</th>
              <th>Value</th>
              <th>Availability</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {candidate.decisionFeatures.map((feature) => (
              <tr key={`${feature.family}-${feature.key}`}>
                <td>{feature.family}</td>
                <td>{feature.key}</td>
                <td>{feature.value === undefined ? "MISSING" : formatValue(feature.value)}</td>
                <td>{feature.availability}</td>
                <td>
                  {feature.sourceKind}: {feature.sourcePath}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <aside className="outcome-label">
        <h4>Outcome label (not an entry input)</h4>
        <p>
          {candidate.outcomeLabel.label}; exact coverage:{" "}
          {candidate.outcomeLabel.exactCoverage
            .map((row) => `${row.horizonMinutes}m ${row.onTime ? "on time" : "late"}`)
            .join(", ")}
          .
        </p>
        <p>
          Source: <code>{candidate.outcomeLabel.sourceReport}</code>
        </p>
      </aside>
    </article>
  );
}

function formatValue(value: string | number | boolean | readonly string[]): string {
  return Array.isArray(value) ? value.join(", ") : String(value);
}

function formatCount(value: number | undefined): string {
  return value === undefined ? "NOT_REPORTED" : String(value);
}

function formatPercent(value: number): string {
  return `${value.toFixed(2)}%`;
}

function formatDateRange(startedAt: string, endedAt: string): string {
  const format = (value: string) => value.replace(".000Z", "Z");
  return `${format(startedAt)} – ${format(endedAt)}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "3 h ago", "113 days ago". */
function formatAge(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 0) return "just now";
  const days = Math.floor(ageMs / 86_400_000);
  if (days >= 1) return `${plural(days, "day", "days")} ago`;
  return `${formatDurationShort(ageMs / 1000)} ago`;
}
