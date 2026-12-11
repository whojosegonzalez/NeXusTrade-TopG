import type { SessionControlAction } from "@nexustrade/shared";

import { formatDurationShort, sentenceCase } from "../format.js";
import type { OverviewSession } from "../sessionTypes.js";
import { Freshness } from "./Freshness.js";

export type DashboardTab = "ACTIVE_SESSION" | "HISTORY" | "FILTERS" | "SETTINGS" | "ARCHIVE";

export const DASHBOARD_TABS: ReadonlyArray<{ readonly id: DashboardTab; readonly label: string }> =
  [
    { id: "ACTIVE_SESSION", label: "Overview" },
    { id: "HISTORY", label: "History" },
    { id: "FILTERS", label: "Filters" },
    { id: "SETTINGS", label: "Settings" },
    { id: "ARCHIVE", label: "Research" },
  ];

// Statuses in which the paper daemon is still working a session.
const LIVE_STATUSES: ReadonlySet<string> = new Set(["RUNNING", "PAUSED", "EXITING"]);

/** True while a session is running: the only time Emergency stop is offered. */
export function isSessionRunning(session: { readonly status: string } | undefined): boolean {
  return session !== undefined && LIVE_STATUSES.has(session.status);
}

export const EMERGENCY_STOP_CONFIRMATION =
  "EMERGENCY STOP: Close all positions and halt immediately?";

/** Demo mode's controls; when present, a "Demo data" badge replaces "Paper". */
export interface TopBarDemo {
  readonly speed: 1 | 10;
  readonly onSpeedChange: (speed: 1 | 10) => void;
  readonly scenario: string;
  readonly scenarios: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly title: string;
  }>;
  /** Restarts the simulation with the chosen scenario. */
  readonly onScenarioChange: (scenario: string) => void;
  /** Runs the next 30 simulated minutes at once; absent or disabled once the session ends. */
  readonly onSkip?: () => void;
  readonly canSkip?: boolean;
}

export interface TopBarProps {
  readonly activeTab: DashboardTab;
  readonly onSelectTab: (tab: DashboardTab) => void;
  readonly session?: OverviewSession | undefined;
  readonly onSendCommand?: (action: SessionControlAction, targetPositionId?: string) => void;
  /** When set, Emergency stop is shown disabled with this note, and never sends a command. */
  readonly controlsDisabledNote?: string | undefined;
  readonly demo?: TopBarDemo | undefined;
}

export function TopBar({
  activeTab,
  onSelectTab,
  session,
  onSendCommand,
  controlsDisabledNote,
  demo,
}: TopBarProps) {
  const running = isSessionRunning(session);

  return (
    <header className={demo ? "top-bar top-bar-demo" : "top-bar"}>
      <div className="top-bar-inner">
        <span className="app-name">NeXusTrade</span>

        <nav className="top-nav" aria-label="Main Navigation">
          {DASHBOARD_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`nav-tab ${activeTab === tab.id ? "active" : ""}`}
              aria-current={activeTab === tab.id ? "page" : undefined}
              onClick={() => onSelectTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div className="top-bar-status">
          {demo ? (
            <>
              <span
                className="demo-badge"
                title="Simulated in this browser tab: made-up tokens, no daemon, no wallet"
              >
                Demo data
              </span>
              <div className="demo-toggle" role="group" aria-label="Demo scenario">
                {demo.scenarios.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className="demo-option"
                    title={`${option.title}. Choosing it restarts the demo from 10 SOL.`}
                    aria-pressed={demo.scenario === option.id}
                    onClick={() => demo.onScenarioChange(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div className="demo-toggle" role="group" aria-label="Demo speed">
                {([1, 10] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className="demo-option"
                    aria-pressed={demo.speed === option}
                    onClick={() => demo.onSpeedChange(option)}
                  >
                    {option}×
                  </button>
                ))}
              </div>
              {demo.onSkip && (
                <button
                  type="button"
                  className="demo-skip"
                  title="Runs the next 30 simulated minutes at once. Same seed, same results."
                  disabled={demo.canSkip === false}
                  onClick={demo.onSkip}
                >
                  Skip 30 min
                </button>
              )}
            </>
          ) : (
            <span className="paper-badge" title="Paper trading: no real funds are used">
              Paper
            </span>
          )}
          <SessionPill session={session} running={running} />
          {session && <Freshness lastTickAtMs={session.lastTickAtMs} running={running} />}
          {running &&
            (controlsDisabledNote !== undefined ? (
              <>
                <button
                  type="button"
                  className="btn btn-stop"
                  disabled
                  title={controlsDisabledNote}
                  aria-describedby="emergency-stop-note"
                >
                  Emergency stop
                </button>
                <span className="sr-only" id="emergency-stop-note">
                  {controlsDisabledNote}
                </span>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-stop"
                onClick={() => {
                  if (window.confirm(EMERGENCY_STOP_CONFIRMATION)) {
                    onSendCommand?.("EMERGENCY_STOP");
                  }
                }}
              >
                Emergency stop
              </button>
            ))}
        </div>
      </div>
    </header>
  );
}

function SessionPill({
  session,
  running,
}: {
  readonly session: OverviewSession | undefined;
  readonly running: boolean;
}) {
  if (!session) {
    return (
      <span className="session-pill">
        <span className="session-dot" aria-hidden="true" />
        No session
      </span>
    );
  }
  const elapsed = formatDurationShort(session.elapsedSeconds, { days: false });
  const planned = formatDurationShort(session.durationHours * 3600, { days: false });
  return (
    <span
      className={`session-pill ${running ? "live" : ""}`}
      title={`Session ${session.sessionId}`}
    >
      <span className="session-dot" aria-hidden="true" />
      {sentenceCase(session.status)}
      <span className="session-pill-time">
        {elapsed} of {planned}
      </span>
    </span>
  );
}
