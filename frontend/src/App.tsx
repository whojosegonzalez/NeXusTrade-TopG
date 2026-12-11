import { useEffect, useState } from "react";

import { TopBar, type DashboardTab } from "./components/TopBar.js";
import { loadDashboardData, type DashboardData } from "./dashboardData.js";
import { loadArchivedSessions } from "./historyArchive.js";
import { CONTROLS_NOT_CONNECTED } from "./liveControls.js";
import { loadObservationReport } from "./observationReport.js";
import { useLiveSessionState } from "./hooks/useLiveSessionState.js";
import { ActiveSessionView } from "./views/ActiveSessionView.js";
import { FiltersView } from "./views/FiltersView.js";
import { HistoryView } from "./views/HistoryView.js";
import { ResearchView } from "./views/ResearchView.js";
import { SettingsView } from "./views/SettingsView.js";

export type { DashboardTab };

interface AppProps {
  readonly load?: () => Promise<DashboardData>;
  readonly defaultTab?: DashboardTab;
}

export function App({ load = loadDashboardData, defaultTab = "ACTIVE_SESSION" }: AppProps) {
  const [activeTab, setActiveTab] = useState<DashboardTab>(defaultTab);
  const liveState = useLiveSessionState();

  const [data, setData] = useState<DashboardData>();
  const [error, setError] = useState<string>();
  const [phase, setPhase] = useState("ALL");
  const [runId, setRunId] = useState("ALL");
  const [reportKind, setReportKind] = useState("ALL");
  const [providerEvidence, setProviderEvidence] = useState("ALL");
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>();

  useEffect(() => {
    void load()
      .then((loaded) => {
        setData(loaded);
        setSelectedCandidateId(loaded.candidates[0]?.id);
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : "Could not load local dashboard data.");
      });
  }, [load]);

  return (
    <>
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        session={liveState.activeSession}
        controlsDisabledNote={CONTROLS_NOT_CONNECTED}
      />
      <main>
        {activeTab === "ACTIVE_SESSION" && (
          <ActiveSessionView
            session={liveState.activeSession}
            controlsDisabledNote={CONTROLS_NOT_CONNECTED}
          />
        )}

        {activeTab === "SETTINGS" && (
          <SettingsView
            initialSettings={liveState.settings}
            wallet={liveState.wallet}
            onRefreshWallet={liveState.refreshWallet}
            existingSessionIds={liveState.historySessions.map((entry) => entry.sessionId)}
            onSaveSettings={liveState.setSettings}
            onNavigateToActive={() => setActiveTab("ACTIVE_SESSION")}
          />
        )}

        {activeTab === "HISTORY" && (
          <HistoryView sessions={liveState.historySessions} loadArchive={loadArchivedSessions} />
        )}

        {activeTab === "FILTERS" && <FiltersView load={loadObservationReport} />}

        {activeTab === "ARCHIVE" && (
          <ResearchView
            data={data}
            error={error}
            phase={phase}
            setPhase={setPhase}
            runId={runId}
            setRunId={setRunId}
            reportKind={reportKind}
            setReportKind={setReportKind}
            providerEvidence={providerEvidence}
            setProviderEvidence={setProviderEvidence}
            selectedCandidateId={selectedCandidateId}
            setSelectedCandidateId={setSelectedCandidateId}
          />
        )}
      </main>
    </>
  );
}
