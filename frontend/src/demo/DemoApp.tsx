// Demo mode's app: the same top bar and views as the live dashboard, fed by the in-browser
// simulation. It is loaded only by main.tsx, only in dev and only with `?demo` in the URL.

import { StrictMode, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { TokenLinksContext } from "../components/TokenLink.js";
import { TopBar, type DashboardTab } from "../components/TopBar.js";
import { ActiveSessionView } from "../views/ActiveSessionView.js";
import { HistoryView } from "../views/HistoryView.js";
import { createDemoController, type DemoController } from "./controller.js";

export interface DemoAppProps {
  readonly controller: DemoController;
  readonly defaultTab?: DashboardTab;
}

export function DemoApp({ controller, defaultTab = "ACTIVE_SESSION" }: DemoAppProps) {
  const [activeTab, setActiveTab] = useState<DashboardTab>(defaultTab);
  const session = useSyncExternalStore(controller.subscribe, controller.getSession);
  const speed = useSyncExternalStore(controller.subscribe, controller.getSpeed);
  const [history] = useState(() => controller.getHistory());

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
        demo={{ speed, onSpeedChange: controller.setSpeed }}
      />
      <main>
        {activeTab === "ACTIVE_SESSION" && (
          <ActiveSessionView session={session} onSendCommand={controller.sendCommand} />
        )}
        {activeTab === "HISTORY" && <HistoryView sessions={history} />}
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

/** The demo seed from `?demo=<seed>`; a bare `?demo` uses the default. */
export function demoSeedFrom(search: string): number | undefined {
  const value = new URLSearchParams(search).get("demo");
  if (value === null || value.trim() === "") return undefined;
  const seed = Number(value);
  return Number.isSafeInteger(seed) && seed >= 0 ? seed : undefined;
}

/** Renders demo mode into `container`; returns a function that unmounts it. */
export function mountDemo(container: HTMLElement, search: string): () => void {
  const seed = demoSeedFrom(search);
  const controller = createDemoController(seed === undefined ? {} : { seed });
  const root = createRoot(container);
  root.render(
    <StrictMode>
      <DemoApp controller={controller} />
    </StrictMode>,
  );
  return () => root.unmount();
}
