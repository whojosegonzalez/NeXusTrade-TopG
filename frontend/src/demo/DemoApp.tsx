// Demo mode's app: the same top bar and views as the live dashboard, fed by the in-browser
// simulation. It is loaded only by main.tsx, only in dev and only with `?demo` in the URL.

import { StrictMode, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { TokenLinksContext } from "../components/TokenLink.js";
import { TopBar, isSessionRunning, type DashboardTab } from "../components/TopBar.js";
import { ActiveSessionView } from "../views/ActiveSessionView.js";
import { FiltersView } from "../views/FiltersView.js";
import { HistoryView } from "../views/HistoryView.js";
import { createDemoController, type DemoController } from "./controller.js";
import { DEMO_SCENARIOS, type DemoScenario } from "./simulation.js";

/** The scenario picker's choices, in order. */
export const SCENARIO_OPTIONS: ReadonlyArray<{
  readonly id: DemoScenario;
  readonly label: string;
  readonly title: string;
}> = [
  { id: "mixed", label: "Mixed", title: "A choppy session: more losing trades than winning ones" },
  {
    id: "profitable",
    label: "Profitable",
    title: "A good session: the same rules in a calmer market, still with losing trades",
  },
];

function isDemoScenario(value: string): value is DemoScenario {
  return (DEMO_SCENARIOS as readonly string[]).includes(value);
}

export interface DemoAppProps {
  readonly controller: DemoController;
  readonly defaultTab?: DashboardTab;
}

export function DemoApp({ controller, defaultTab = "ACTIVE_SESSION" }: DemoAppProps) {
  const [activeTab, setActiveTab] = useState<DashboardTab>(defaultTab);
  const session = useSyncExternalStore(controller.subscribe, controller.getSession);
  const speed = useSyncExternalStore(controller.subscribe, controller.getSpeed);
  const scenario = useSyncExternalStore(controller.subscribe, controller.getScenario);

  useEffect(() => {
    controller.start();
    return () => controller.stop();
  }, [controller]);

  return (
    <TokenLinksContext.Provider value={false}>
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        session={session}
        onSendCommand={controller.sendCommand}
        demo={{
          speed,
          onSpeedChange: controller.setSpeed,
          scenario,
          scenarios: SCENARIO_OPTIONS,
          onScenarioChange: (id) => {
            if (!isDemoScenario(id) || id === scenario) return;
            controller.setScenario(id);
            showScenarioInUrl(id);
          },
          onSkip: () => controller.skip(),
          canSkip: isSessionRunning(session),
        }}
      />
      <main>
        {activeTab === "ACTIVE_SESSION" && (
          <ActiveSessionView session={session} onSendCommand={controller.sendCommand} />
        )}
        {activeTab === "HISTORY" && (
          <HistoryView key={scenario} sessions={controller.getHistory()} />
        )}
        {activeTab === "FILTERS" && <FiltersView report={controller.getObservationReport()} demo />}
        {activeTab === "SETTINGS" && (
          <DemoNotice title="Settings">
            Settings configure the paper daemon, which demo mode never uses. Open the dashboard
            without <code>?demo</code> to change them.
          </DemoNotice>
        )}
        {activeTab === "ARCHIVE" && (
          <DemoNotice title="Research">
            The research archive is real data, so it isn&apos;t shown in demo mode. Open the
            dashboard without <code>?demo</code> to browse it.
          </DemoNotice>
        )}
      </main>
    </TokenLinksContext.Provider>
  );
}

function DemoNotice({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="view demo-notice" aria-label={`${title} in demo mode`}>
      <h1>{title}</h1>
      <p className="empty-line">{children}</p>
    </section>
  );
}

export interface DemoStart {
  readonly scenario: DemoScenario;
  readonly seed?: number;
}

/**
 * What `?demo` asks for: `?demo=profitable` (or `mixed`) picks a scenario, `?demo=<seed>`
 * replays the mixed scenario with another seed, and a bare `?demo` is the mixed default.
 */
export function demoStartFrom(search: string): DemoStart {
  const value = (new URLSearchParams(search).get("demo") ?? "").trim();
  if (isDemoScenario(value)) return { scenario: value };
  if (value === "") return { scenario: "mixed" };
  const seed = Number(value);
  return Number.isSafeInteger(seed) && seed >= 0
    ? { scenario: "mixed", seed }
    : { scenario: "mixed" };
}

/** Keeps the scenario in the address bar, so a reload replays it. Not a navigation. */
function showScenarioInUrl(scenario: DemoScenario) {
  const url = new URL(window.location.href);
  url.searchParams.set("demo", scenario);
  window.history.replaceState(window.history.state, "", url);
}

/** Renders demo mode into `container`; returns a function that unmounts it. */
export function mountDemo(container: HTMLElement, search: string): () => void {
  const controller = createDemoController(demoStartFrom(search));
  const root = createRoot(container);
  root.render(
    <StrictMode>
      <DemoApp controller={controller} />
    </StrictMode>,
  );
  return () => root.unmount();
}
