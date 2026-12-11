import { useCallback, useEffect, useState } from "react";
import type {
  ActiveSessionTelemetry,
  DashboardSettings,
  HistoricalSessionSummary,
  WalletTelemetry,
} from "@nexustrade/shared";

import { DEFAULT_SETTINGS } from "../views/SettingsView.js";

/** The URL the paper wallet is read from: the dev API reads .tmp/virtual-wallet.json. */
export const PAPER_WALLET_URL = "/api/wallet/telemetry";

/** The paper wallet as the dashboard last read it. There is no made-up fallback. */
export type PaperWalletState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ok"; readonly telemetry: WalletTelemetry }
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * Reads the paper wallet once. Any failed or non-OK answer, or one without a balance, is
 * "unavailable" with the reason.
 */
export async function readPaperWallet(
  fetchFn: typeof fetch,
  gasReserveSol: number,
): Promise<PaperWalletState> {
  let response: Response;
  try {
    response = await fetchFn(`${PAPER_WALLET_URL}?reserve=${encodeURIComponent(gasReserveSol)}`);
  } catch (error) {
    return {
      kind: "unavailable",
      reason: `The dev API didn't answer (${error instanceof Error ? error.message : String(error)}).`,
    };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  if (!response.ok) {
    const message = typeof record.message === "string" ? record.message : undefined;
    const code = typeof record.error === "string" ? record.error : undefined;
    return {
      kind: "unavailable",
      reason: `${message ?? code ?? "No reason given."} (the dev API answered ${response.status})`,
    };
  }
  const solBalance = record.solBalance;
  if (typeof solBalance !== "number" || !Number.isFinite(solBalance)) {
    return { kind: "unavailable", reason: "The dev API's answer has no balance." };
  }
  return {
    kind: "ok",
    telemetry: {
      solBalance,
      deployableSol:
        typeof record.deployableSol === "number" && Number.isFinite(record.deployableSol)
          ? record.deployableSol
          : Math.max(0, solBalance - gasReserveSol),
      // Paper trades aren't signed, whatever the answer says.
      signatureReady: false,
      fetchedAt: typeof record.fetchedAt === "string" ? record.fetchedAt : new Date().toISOString(),
      tokens: Array.isArray(record.tokens) ? (record.tokens as WalletTelemetry["tokens"]) : [],
    },
  };
}

export interface LiveSessionStateOptions {
  readonly pollIntervalMs?: number;
  readonly initialSettings?: DashboardSettings;
  readonly initialSession?: ActiveSessionTelemetry;
  readonly initialHistory?: readonly HistoricalSessionSummary[];
  readonly fetchFn?: typeof fetch;
}

export function useLiveSessionState(options: LiveSessionStateOptions = {}) {
  const {
    pollIntervalMs = 1500,
    initialSettings = DEFAULT_SETTINGS,
    initialSession,
    initialHistory = [],
    fetchFn = globalThis.fetch,
  } = options;

  const [settings, setSettings] = useState<DashboardSettings>(initialSettings);
  const [wallet, setWallet] = useState<PaperWalletState>({ kind: "idle" });
  const [activeSession, setActiveSession] = useState<ActiveSessionTelemetry | undefined>(
    initialSession,
  );
  const [historySessions, setHistorySessions] =
    useState<readonly HistoricalSessionSummary[]>(initialHistory);

  // Reads the paper wallet when asked. Session commands aren't sent from the live pages: the
  // daemon doesn't read them, so this hook has no command sender and no goal auto-exit.
  const refreshWallet = useCallback(async () => {
    setWallet({ kind: "loading" });
    setWallet(await readPaperWallet(fetchFn, settings.gasReserveSol));
  }, [fetchFn, settings.gasReserveSol]);

  // Polling loop for active session telemetry
  useEffect(() => {
    let isMounted = true;

    const poll = async () => {
      try {
        const res = await fetchFn("/api/session/active");
        if (res.ok && isMounted) {
          const telemetry = (await res.json()) as ActiveSessionTelemetry;
          setActiveSession(telemetry);
        }
      } catch {
        // Keep existing activeSession on network error
      }
    };

    const interval = setInterval(() => {
      void poll();
    }, pollIntervalMs);

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [fetchFn, pollIntervalMs]);

  // Polling loop for historical session ledger
  useEffect(() => {
    let isMounted = true;

    const fetchHistory = async () => {
      try {
        const res = await fetchFn("/api/session/history");
        if (res.ok && isMounted) {
          const history = (await res.json()) as HistoricalSessionSummary[];
          if (Array.isArray(history) && history.length > 0) {
            setHistorySessions(history);
          }
        }
      } catch {
        // Keep existing historySessions
      }
    };

    void fetchHistory();
    const interval = setInterval(
      () => {
        void fetchHistory();
      },
      Math.max(5000, pollIntervalMs * 3),
    );

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [fetchFn, pollIntervalMs]);

  return {
    settings,
    setSettings,
    wallet,
    activeSession,
    historySessions,
    setHistorySessions,
    refreshWallet,
  };
}
