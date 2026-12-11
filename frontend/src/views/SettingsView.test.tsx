import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { DashboardSettings } from "@nexustrade/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readPaperWallet, type PaperWalletState } from "../hooks/useLiveSessionState.js";
import {
  DEFAULT_SETTINGS,
  SESSION_HISTORY_URL,
  SESSION_START_URL,
  SettingsView,
  defaultSessionId,
} from "./SettingsView.js";

// 2026-12-10 19:32:05 local time.
const NOW = new Date(2026, 11, 10, 19, 32, 5).getTime();

function respond(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

/** A fetch that records every call and answers from a table of URLs. */
function mockFetch(answers: Record<string, () => Promise<Response>>) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const fetchFn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    const answer = answers[url.split("?")[0]!];
    return answer ? answer() : Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

afterEach(() => {
  cleanup();
});

describe("reading the paper wallet", () => {
  it("reads the balance, and never reports signing as ready", async () => {
    const { fetchFn, calls } = mockFetch({
      "/api/wallet/telemetry": () =>
        Promise.resolve(
          respond(200, {
            solBalance: 7.925865,
            deployableSol: 7.8759,
            tokens: [],
            signatureReady: true,
            fetchedAt: "2026-12-10T19:00:00.000Z",
          }),
        ),
    });
    const state = await readPaperWallet(fetchFn, 0.05);
    expect(state).toMatchObject({
      kind: "ok",
      telemetry: { solBalance: 7.925865, signatureReady: false },
    });
    expect(calls).toEqual([{ url: "/api/wallet/telemetry?reserve=0.05", method: "GET" }]);
  });

  it("is unavailable, with the reason, on a non-OK answer, a failed request or no balance", async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [
        () =>
          Promise.resolve(
            respond(503, {
              ok: false,
              error: "WALLET_UNAVAILABLE",
              message: "Canonical virtual wallet is not available.",
            }),
          ),
        "Canonical virtual wallet is not available. (the dev API answered 503)",
      ],
      [
        () => Promise.resolve(respond(500, { ok: false, error: "WALLET_CORRUPTED" })),
        "WALLET_CORRUPTED (the dev API answered 500)",
      ],
      [() => Promise.resolve(respond(404, "nope")), "No reason given. (the dev API answered 404)"],
      [
        () => Promise.reject(new TypeError("Failed to fetch")),
        "The dev API didn't answer (Failed to fetch).",
      ],
      [
        () => Promise.resolve(respond(200, { solBalance: "10" })),
        "The dev API's answer has no balance.",
      ],
    ];
    for (const [answer, reason] of cases) {
      const { fetchFn } = mockFetch({ "/api/wallet/telemetry": answer });
      await expect(readPaperWallet(fetchFn, 0.05)).resolves.toEqual({
        kind: "unavailable",
        reason,
      });
    }
  });
});

describe("Settings: the paper wallet block", () => {
  const wallet = (state: PaperWalletState) => {
    render(<SettingsView initialSettings={DEFAULT_SETTINGS} wallet={state} nowMs={NOW} />);
    return screen.getByRole("region", { name: "Paper wallet" });
  };

  it("is labelled as the paper wallet read from .tmp\\virtual-wallet.json", () => {
    const block = wallet({ kind: "idle" });
    expect(block).toHaveTextContent("Read from .tmp\\virtual-wallet.json");
    expect(block).toHaveTextContent("Paper trades aren't signed and no RPC is queried");
    expect(within(block).getByText("Not read yet.")).toBeInTheDocument();
    expect(screen.queryByText(/Querying RPC|Signature Readiness|CONNECTED \/ READY/)).toBeNull();
  });

  it("says Not available with the reason, and nothing about signing", () => {
    const block = wallet({
      kind: "unavailable",
      reason: "WALLET_CORRUPTED (the dev API answered 500)",
    });
    expect(within(block).getByTestId("wallet-unavailable")).toHaveTextContent(
      "Not available. WALLET_CORRUPTED (the dev API answered 500)",
    );
    expect(within(block).queryByTestId("paper-wallet-figures")).toBeNull();
    expect(screen.queryByText(/ready/i)).toBeNull();
  });

  it("shows the balance, what's deployable after the reserve, and the capacity", () => {
    const block = wallet({
      kind: "ok",
      telemetry: {
        solBalance: 7.925865,
        deployableSol: 7.8759,
        signatureReady: false,
        fetchedAt: "2026-12-10T19:00:00.000Z",
        tokens: [],
      },
    });
    const figures = within(block).getByTestId("paper-wallet-figures");
    expect(figures).toHaveTextContent("Balance7.9259 SOL");
    expect(figures).toHaveTextContent("Deployable7.8759 SOLAfter a 0.05 SOL reserve");
    expect(figures).toHaveTextContent("Capacity7 positionsAt 1.00 SOL each");
  });

  it("reads the wallet when asked, without needing an address", () => {
    const onRefreshWallet = vi.fn().mockResolvedValue(undefined);
    render(
      <SettingsView
        initialSettings={{ ...DEFAULT_SETTINGS, walletAddress: "" }}
        onRefreshWallet={onRefreshWallet}
        nowMs={NOW}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Read paper wallet" }));
    expect(onRefreshWallet).toHaveBeenCalledTimes(1);
  });
});

describe("Settings: starting a session", () => {
  const launch = () => screen.getByRole("region", { name: "Start a paper session" });

  it("defaults to a fresh ID made from the time", () => {
    expect(defaultSessionId(NOW)).toBe("session-paper-20261210-193205");
    render(<SettingsView nowMs={NOW} />);
    expect(screen.getByLabelText("Session ID")).toHaveValue("session-paper-20261210-193205");
  });

  it("refuses an ID that's already in the session history", () => {
    const { fetchFn, calls } = mockFetch({});
    render(
      <SettingsView
        nowMs={NOW}
        fetchFn={fetchFn}
        existingSessionIds={["session-paper-12.93-pc-afternoon"]}
      />,
    );
    fireEvent.change(screen.getByLabelText("Session ID"), {
      target: { value: "session-paper-12.93-pc-afternoon" },
    });
    expect(within(launch()).getByText(/Already in the session history/)).toBeInTheDocument();
    expect(screen.getByLabelText("Session ID")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Start paper trading session…" })).toBeDisabled();
    expect(calls).toEqual([]);
  });

  it("asks for confirmation first, saying what starting does, and Cancel sends nothing", () => {
    const { fetchFn, calls } = mockFetch({});
    render(<SettingsView nowMs={NOW} fetchFn={fetchFn} />);
    fireEvent.click(screen.getByRole("button", { name: "Start paper trading session…" }));

    const dialog = screen.getByRole("alertdialog", {
      name: "Start paper session session-paper-20261210-193205?",
    });
    expect(dialog).toHaveAccessibleDescription(
      /launches the paper daemon with live market data\. It writes the paper wallet \(.tmp\\virtual-wallet.json\) and the session history\. It runs for 4 h with up to 5 positions/,
    );
    expect(calls).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("checks the history again on confirming, then starts with the chosen settings", async () => {
    const { fetchFn, calls } = mockFetch({
      [SESSION_HISTORY_URL]: () =>
        Promise.resolve(respond(200, [{ sessionId: "session-paper-12.93-pc-afternoon" }])),
      [SESSION_START_URL]: () => Promise.resolve(respond(200, { ok: true })),
    });
    const onNavigateToActive = vi.fn();
    render(<SettingsView nowMs={NOW} fetchFn={fetchFn} onNavigateToActive={onNavigateToActive} />);
    fireEvent.change(screen.getByLabelText("Duration (hours)"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Start paper trading session…" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    });

    expect(calls).toEqual([
      { url: SESSION_HISTORY_URL, method: "GET" },
      {
        url: SESSION_START_URL,
        method: "POST",
        body: {
          durationHours: 2,
          sessionId: "session-paper-20261210-193205",
          maxConcurrentPositions: 5,
        },
      },
    ]);
    expect(onNavigateToActive).toHaveBeenCalledTimes(1);
  });

  it("starts nothing when the fresh history check finds the ID, or can't be made", async () => {
    const taken = mockFetch({
      [SESSION_HISTORY_URL]: () =>
        Promise.resolve(respond(200, [{ sessionId: "session-paper-20261210-193205" }])),
    });
    render(<SettingsView nowMs={NOW} fetchFn={taken.fetchFn} />);
    fireEvent.click(screen.getByRole("button", { name: "Start paper trading session…" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "session-paper-20261210-193205 is already in the session history, so nothing was started.",
    );
    expect(taken.calls.map((call) => call.method)).toEqual(["GET"]);
    cleanup();

    const down = mockFetch({
      [SESSION_HISTORY_URL]: () => Promise.resolve(respond(500, {})),
    });
    render(<SettingsView nowMs={NOW} fetchFn={down.fetchFn} />);
    fireEvent.click(screen.getByRole("button", { name: "Start paper trading session…" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't check the session history, so nothing was started (the dev API answered 500).",
    );
    expect(down.calls.map((call) => call.method)).toEqual(["GET"]);
  });
});

describe("Settings: the page", () => {
  it("renders in order: the paper wallet, starting a session, then what isn't used, closed", () => {
    render(<SettingsView initialSettings={DEFAULT_SETTINGS} nowMs={NOW} />);
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.getByTestId("settings-view")).toHaveTextContent(
      "Only the duration, session ID and max positions under Start a paper session reach the daemon",
    );
    const wallet = screen.getByRole("region", { name: "Paper wallet" });
    const launch = screen.getByRole("region", { name: "Start a paper session" });
    const notUsed = screen.getByRole("group", { name: "Not used by the daemon yet" });
    expect(wallet.compareDocumentPosition(launch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(launch.compareDocumentPosition(notUsed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // The sizing inputs sit with the figures they feed.
    expect(within(wallet).getByLabelText("Position Size (SOL per Trade)")).toHaveValue(1);
    expect(within(wallet).getByLabelText("Gas Fee Reserve (SOL Buffer)")).toHaveValue(0.05);
    // Only one max-positions setting: the one that is sent.
    expect(screen.queryByLabelText(/Max Concurrent Positions/)).toBeNull();
    expect(within(launch).getByLabelText(/Session Max Positions/)).toHaveValue("5");

    // The goal, the thresholds and the live address are folded away, closed.
    expect(notUsed.tagName).toBe("DETAILS");
    expect(notUsed).not.toHaveAttribute("open");
    for (const label of [
      /Min L\/MC Ratio/,
      /Max L\/MC Ratio/,
      /Min Buy \/ Sell Volume Ratio/,
      "Min 5-Minute Volume ($ USD)",
      "Target Portfolio Return (%)",
      "Live wallet address",
    ]) {
      expect(within(notUsed).getByLabelText(label)).toBeInTheDocument();
    }
  });

  it("still saves every setting, the folded and the removed ones included", () => {
    const onSaveSettings = vi.fn();
    const initial = { ...DEFAULT_SETTINGS, maxConcurrentPositions: 4 };
    render(<SettingsView initialSettings={initial} onSaveSettings={onSaveSettings} nowMs={NOW} />);
    fireEvent.change(screen.getByLabelText(/Min L\/MC Ratio/), { target: { value: "0.2" } });
    fireEvent.submit(screen.getByRole("button", { name: "Save settings" }).closest("form")!);
    expect(onSaveSettings).toHaveBeenCalledWith({
      ...initial,
      strategyThresholds: { ...initial.strategyThresholds, minLmcRatio: 0.2 },
    });
    expect(screen.getByText("Saved on this page.")).toBeInTheDocument();
  });
});

describe("Settings: the rest of the form", () => {
  it("toggles goal mode between % gain and final SOL target", () => {
    render(<SettingsView initialSettings={DEFAULT_SETTINGS} nowMs={NOW} />);
    fireEvent.click(screen.getByText("Final Wallet SOL Target"));
    expect(screen.getByText("Target Final Wallet Balance (SOL)")).toBeDefined();
    fireEvent.click(screen.getByText("% Portfolio Gain Goal"));
    expect(screen.getByText("Target Portfolio Return (%)")).toBeDefined();
  });

  it("submits the form and calls onSaveSettings", () => {
    const onSaveSettings = vi.fn();
    render(
      <SettingsView
        initialSettings={DEFAULT_SETTINGS}
        onSaveSettings={onSaveSettings}
        nowMs={NOW}
      />,
    );
    fireEvent.change(screen.getByLabelText(/Position Size/), { target: { value: "2.5" } });
    fireEvent.submit(screen.getByRole("button", { name: "Save settings" }).closest("form")!);
    expect(onSaveSettings).toHaveBeenCalledWith(
      expect.objectContaining<Partial<DashboardSettings>>({ positionSizeSol: 2.5 }),
    );
  });
});
