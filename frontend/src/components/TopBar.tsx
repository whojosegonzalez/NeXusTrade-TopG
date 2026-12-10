import type { SessionControlAction } from "@nexustrade/shared";

import { formatDurationShort, sentenceCase } from "../format.js";
import type { OverviewSession } from "../sessionTypes.js";
import { Freshness } from "./Freshness.js";

export type DashboardTab = "ACTIVE_SESSION" | "SETTINGS" | "HISTORY" | "ARCHIVE";

export const DASHBOARD_TABS: ReadonlyArray<{ readonly id: DashboardTab; readonly label: string }> =
  [
    { id: "ACTIVE_SESSION", label: "Overview" },
    { id: "HISTORY", label: "History" },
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

export interface TopBarProps {
  readonly activeTab: DashboardTab;
  readonly onSelectTab: (tab: DashboardTab) => void;
  readonly session?: OverviewSession | undefined;
  readonly onSendCommand?: (action: SessionControlAction, targetPositionId?: string) => void;
}

export function TopBar({ activeTab, onSelectTab, session, onSendCommand }: TopBarProps) {
  const running = isSessionRunning(session);

  return (
    <header className="top-bar">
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
          <span className="paper-badge" title="Paper trading: no real funds are used">
            Paper
          </span>
          <SessionPill session={session} running={running} />
          {session && <Freshness lastTickAtMs={session.lastTickAtMs} running={running} />}
          {running && (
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
          )}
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
