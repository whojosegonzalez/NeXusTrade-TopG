import { useState } from "react";
import type { DashboardSettings } from "@nexustrade/shared";

import { formatClockTime, formatNumber } from "../format.js";
import type { PaperWalletState } from "../hooks/useLiveSessionState.js";

export interface SettingsViewProps {
  readonly initialSettings?: DashboardSettings;
  /** The paper wallet as last read; idle until read. */
  readonly wallet?: PaperWalletState;
  readonly onRefreshWallet?: () => Promise<void>;
  readonly onSaveSettings?: (settings: DashboardSettings) => void;
  readonly onNavigateToActive?: () => void;
  /** Session IDs already in the session history; a new session may not reuse one. */
  readonly existingSessionIds?: readonly string[];
  /** For starting a session; defaults to the global fetch. */
  readonly fetchFn?: typeof fetch;
  /** The time the default session ID is made from; defaults to now. */
  readonly nowMs?: number;
}

/** A fresh session ID from the local time, to the second: session-paper-YYYYMMDD-HHMMSS. */
export function defaultSessionId(nowMs: number): string {
  const date = new Date(nowMs);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `session-paper-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export const SESSION_HISTORY_URL = "/api/session/history";
export const SESSION_START_URL = "/api/session/start";

const envMeta = import.meta as unknown as { env?: Record<string, string | undefined> };
const envWallet =
  typeof envMeta !== "undefined" && envMeta.env?.VITE_SOLANA_PUBLIC_KEY
    ? String(envMeta.env.VITE_SOLANA_PUBLIC_KEY)
    : "";

export const DEFAULT_SETTINGS: DashboardSettings = {
  maxConcurrentPositions: 3,
  positionSizeSol: 1.0,
  gasReserveSol: 0.05,
  goalMode: "PERCENT_GAIN",
  targetGoalValue: 10.0,
  walletAddress: envWallet,
  strategyThresholds: {
    minLmcRatio: 0.15,
    maxLmcRatio: 0.3,
    minBuyToSellRatio: 1.5,
    minVolume5mUsd: 2500,
    minMaturityAgeSec: 300,
    maxMaturityAgeSec: 900,
  },
};

export function SettingsView({
  initialSettings = DEFAULT_SETTINGS,
  wallet = { kind: "idle" },
  onRefreshWallet,
  onSaveSettings,
  onNavigateToActive,
  existingSessionIds = [],
  fetchFn = globalThis.fetch,
  nowMs,
}: SettingsViewProps) {
  const [settings, setSettings] = useState<DashboardSettings>(initialSettings);
  const [savedNotification, setSavedNotification] = useState(false);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (onSaveSettings) {
      onSaveSettings(settings);
    }
    setSavedNotification(true);
    setTimeout(() => setSavedNotification(false), 3000);
  };

  return (
    <div className="view-container" data-testid="settings-view">
      <div className="view-header">
        <h1>Trading Dashboard Settings & Control Plane</h1>
        <p className="subtitle">
          Configure capital sizing, wallet connection, target profit goals, and quantitative
          screening thresholds.
        </p>
      </div>

      <form onSubmit={handleSave} className="settings-form">
        <PaperWalletBlock
          wallet={wallet}
          positionSizeSol={settings.positionSizeSol}
          gasReserveSol={settings.gasReserveSol}
          onRead={onRefreshWallet}
        />

        <section className="dashboard-section">
          <h2>Live wallet address (not used in paper mode)</h2>
          <div className="form-group">
            <label htmlFor="walletAddress">Live wallet address</label>
            <input
              id="walletAddress"
              type="text"
              value={settings.walletAddress}
              onChange={(e) => setSettings({ ...settings, walletAddress: e.target.value })}
              placeholder="Solana public key, for a future live mode"
              className="text-input"
            />
            <small className="help-text">
              Paper sessions don&apos;t use a real wallet: nothing is signed and no RPC is queried.
            </small>
          </div>
        </section>

        {/* 2. Position Sizing & Concurrency */}
        <section className="dashboard-section">
          <h2>2. Capital Allocation & Concurrency Guardrails</h2>
          <div className="form-grid">
            <div className="form-group">
              <label htmlFor="maxConcurrentPositions">
                Max Concurrent Positions: <strong>{settings.maxConcurrentPositions}</strong>
              </label>
              <input
                id="maxConcurrentPositions"
                type="range"
                min={1}
                max={10}
                value={settings.maxConcurrentPositions}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    maxConcurrentPositions: parseInt(e.target.value, 10),
                  })
                }
                className="slider"
              />
              <span className="hint">Bounded between 1 and 10 active positions.</span>
            </div>

            <div className="form-group">
              <label htmlFor="positionSizeSol">Position Size (SOL per Trade)</label>
              <input
                id="positionSizeSol"
                type="number"
                step="0.1"
                min="0.1"
                max="100"
                value={settings.positionSizeSol}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    positionSizeSol: parseFloat(e.target.value) || 0.1,
                  })
                }
                className="text-input"
              />
            </div>

            <div className="form-group">
              <label htmlFor="gasReserveSol">Gas Fee Reserve (SOL Buffer)</label>
              <input
                id="gasReserveSol"
                type="number"
                step="0.01"
                min="0"
                max="10"
                value={settings.gasReserveSol}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    gasReserveSol: parseFloat(e.target.value) || 0,
                  })
                }
                className="text-input"
              />
              <span className="hint">Reserved for Solana base & priority transaction fees.</span>
            </div>
          </div>
        </section>

        {/* 3. Target Goal Setting with Mode Toggle */}
        <section className="dashboard-section">
          <h2>3. Session Profit Target Goal</h2>
          <div className="goal-mode-toggle">
            <button
              type="button"
              className={`toggle-btn ${settings.goalMode === "PERCENT_GAIN" ? "active" : ""}`}
              onClick={() => setSettings({ ...settings, goalMode: "PERCENT_GAIN" })}
            >
              % Portfolio Gain Goal
            </button>
            <button
              type="button"
              className={`toggle-btn ${settings.goalMode === "FINAL_SOL_BALANCE" ? "active" : ""}`}
              onClick={() => setSettings({ ...settings, goalMode: "FINAL_SOL_BALANCE" })}
            >
              Final Wallet SOL Target
            </button>
          </div>

          <div className="form-group">
            <label htmlFor="targetGoalValue">
              {settings.goalMode === "PERCENT_GAIN"
                ? "Target Portfolio Return (%)"
                : "Target Final Wallet Balance (SOL)"}
            </label>
            <input
              id="targetGoalValue"
              type="number"
              step={settings.goalMode === "PERCENT_GAIN" ? "1.0" : "0.5"}
              min="0.1"
              value={settings.targetGoalValue}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  targetGoalValue: parseFloat(e.target.value) || 1.0,
                })
              }
              className="text-input"
            />
            <div className="info-banner">
              Not connected yet: the dashboard doesn&apos;t send Start exiting, so reaching this
              goal doesn&apos;t end the session.
            </div>
          </div>
        </section>

        {/* 4. Strategy & Screening Thresholds */}
        <section className="dashboard-section">
          <h2>4. Quantitative Screening Thresholds (Stage 1 & Stage 2)</h2>
          <div className="form-grid">
            <div className="form-group">
              <label htmlFor="minLmcRatio">
                Min L/MC Ratio:{" "}
                <strong>{(settings.strategyThresholds.minLmcRatio * 100).toFixed(0)}%</strong>
              </label>
              <input
                id="minLmcRatio"
                type="range"
                min="0.05"
                max="0.40"
                step="0.01"
                value={settings.strategyThresholds.minLmcRatio}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    strategyThresholds: {
                      ...settings.strategyThresholds,
                      minLmcRatio: parseFloat(e.target.value),
                    },
                  })
                }
                className="slider"
              />
            </div>

            <div className="form-group">
              <label htmlFor="maxLmcRatio">
                Max L/MC Ratio:{" "}
                <strong>{(settings.strategyThresholds.maxLmcRatio * 100).toFixed(0)}%</strong>
              </label>
              <input
                id="maxLmcRatio"
                type="range"
                min="0.15"
                max="0.60"
                step="0.01"
                value={settings.strategyThresholds.maxLmcRatio}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    strategyThresholds: {
                      ...settings.strategyThresholds,
                      maxLmcRatio: parseFloat(e.target.value),
                    },
                  })
                }
                className="slider"
              />
            </div>

            <div className="form-group">
              <label htmlFor="minBuyToSellRatio">
                Min Buy / Sell Volume Ratio:{" "}
                <strong>{settings.strategyThresholds.minBuyToSellRatio}x</strong>
              </label>
              <input
                id="minBuyToSellRatio"
                type="range"
                min="1.0"
                max="3.0"
                step="0.1"
                value={settings.strategyThresholds.minBuyToSellRatio}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    strategyThresholds: {
                      ...settings.strategyThresholds,
                      minBuyToSellRatio: parseFloat(e.target.value),
                    },
                  })
                }
                className="slider"
              />
            </div>

            <div className="form-group">
              <label htmlFor="minVolume5mUsd">Min 5-Minute Volume ($ USD)</label>
              <input
                id="minVolume5mUsd"
                type="number"
                step="250"
                min="500"
                value={settings.strategyThresholds.minVolume5mUsd}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    strategyThresholds: {
                      ...settings.strategyThresholds,
                      minVolume5mUsd: parseFloat(e.target.value) || 500,
                    },
                  })
                }
                className="text-input"
              />
            </div>
          </div>
        </section>

        <LaunchSessionBlock
          existingSessionIds={existingSessionIds}
          fetchFn={fetchFn}
          nowMs={nowMs}
          onStarted={onNavigateToActive}
        />

        {/* Action Controls */}
        <div className="form-actions">
          <button type="submit" className="btn btn-primary">
            Save & Apply Settings
          </button>
          {savedNotification && (
            <span className="save-success" aria-live="polite">
              ✓ Settings saved successfully!
            </span>
          )}
        </div>
      </form>
    </div>
  );
}

/** The paper wallet: the daemon's own SOL, read from .tmp/virtual-wallet.json by the dev API. */
function PaperWalletBlock({
  wallet,
  positionSizeSol,
  gasReserveSol,
  onRead,
}: {
  readonly wallet: PaperWalletState;
  readonly positionSizeSol: number;
  readonly gasReserveSol: number;
  readonly onRead?: (() => Promise<void>) | undefined;
}) {
  return (
    <section className="block paper-wallet" aria-labelledby="paper-wallet-heading">
      <div className="block-head">
        <h2 id="paper-wallet-heading">Paper wallet</h2>
        <span className="meta">
          Read from <code>.tmp\virtual-wallet.json</code>
        </span>
      </div>
      <p className="view-scope">
        The paper daemon&apos;s own SOL. Paper trades aren&apos;t signed and no RPC is queried: the
        dev API reads the file.
      </p>
      <PaperWalletBody
        wallet={wallet}
        positionSizeSol={positionSizeSol}
        gasReserveSol={gasReserveSol}
      />
      {onRead && (
        <button
          type="button"
          className="btn"
          disabled={wallet.kind === "loading"}
          onClick={() => void onRead()}
        >
          {wallet.kind === "idle" ? "Read paper wallet" : "Read again"}
        </button>
      )}
    </section>
  );
}

function PaperWalletBody({
  wallet,
  positionSizeSol,
  gasReserveSol,
}: {
  readonly wallet: PaperWalletState;
  readonly positionSizeSol: number;
  readonly gasReserveSol: number;
}) {
  if (wallet.kind === "idle") return <p className="empty-line">Not read yet.</p>;
  if (wallet.kind === "loading") return <p className="empty-line">Reading…</p>;
  if (wallet.kind === "unavailable") {
    return (
      <p className="empty-line wallet-unavailable" role="status" data-testid="wallet-unavailable">
        Not available. {wallet.reason}
      </p>
    );
  }
  const { telemetry } = wallet;
  const deployableSol = Math.max(0, telemetry.solBalance - gasReserveSol);
  const capacity = positionSizeSol > 0 ? Math.floor(deployableSol / positionSizeSol) : 0;
  const readAtMs = Date.parse(telemetry.fetchedAt);
  return (
    <>
      <dl className="figures" data-testid="paper-wallet-figures">
        <div className="figure">
          <dt>Balance</dt>
          <dd>{formatNumber(telemetry.solBalance, 4)} SOL</dd>
        </div>
        <div className="figure">
          <dt>Deployable</dt>
          <dd>{formatNumber(deployableSol, 4)} SOL</dd>
          <dd className="figure-sub">After a {formatNumber(gasReserveSol, 2)} SOL reserve</dd>
        </div>
        <div className="figure">
          <dt>Capacity</dt>
          <dd>
            {capacity} <span className="of">positions</span>
          </dd>
          <dd className="figure-sub">At {formatNumber(positionSizeSol, 2)} SOL each</dd>
        </div>
      </dl>
      {Number.isFinite(readAtMs) && (
        <p className="meta">Read at {formatClockTime(readAtMs, Date.now())}</p>
      )}
      {telemetry.tokens.length > 0 && (
        <div className="token-holdings-list">
          <h3>SPL Token Holdings ({telemetry.tokens.length})</h3>
          <ul className="tokens-ul">
            {telemetry.tokens.map((token) => (
              <li key={token.mint} className="token-li">
                <span className="token-symbol">{token.symbol}</span>
                <span className="token-amount">
                  {token.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                </span>
                <span className="token-mint" title={token.mint}>
                  {token.mint.slice(0, 4)}...{token.mint.slice(-4)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/**
 * Starts a paper session: a fresh ID by default, an ID already in the session history refused
 * (checked again just before starting), and a confirmation first, because starting launches the
 * daemon.
 */
function LaunchSessionBlock({
  existingSessionIds,
  fetchFn,
  nowMs,
  onStarted,
}: {
  readonly existingSessionIds: readonly string[];
  readonly fetchFn: typeof fetch;
  readonly nowMs: number | undefined;
  readonly onStarted?: (() => void) | undefined;
}) {
  const [durationHours, setDurationHours] = useState(4);
  const [sessionId, setSessionId] = useState(() => defaultSessionId(nowMs ?? Date.now()));
  const [launchMaxPositions, setLaunchMaxPositions] = useState(5);
  const [confirming, setConfirming] = useState(false);
  const [isStartingSession, setIsStartingSession] = useState(false);
  const [startSessionError, setStartSessionError] = useState<string | null>(null);

  const trimmedId = sessionId.trim();
  const duplicate = existingSessionIds.includes(trimmedId);

  const handleConfirm = async () => {
    setIsStartingSession(true);
    setStartSessionError(null);
    try {
      // The history may have changed since the page loaded: check it again before starting.
      let history: unknown;
      try {
        const response = await fetchFn(SESSION_HISTORY_URL);
        if (!response.ok) throw new Error(`the dev API answered ${response.status}`);
        history = await response.json();
        if (!Array.isArray(history)) throw new Error("the answer isn't a list");
      } catch (error) {
        throw new Error(
          `Couldn't check the session history, so nothing was started (${error instanceof Error ? error.message : String(error)}).`,
        );
      }
      if (
        history.some(
          (entry: unknown) =>
            typeof entry === "object" &&
            entry !== null &&
            (entry as { sessionId?: unknown }).sessionId === trimmedId,
        )
      ) {
        throw new Error(
          `${trimmedId} is already in the session history, so nothing was started. Choose another ID.`,
        );
      }
      const response = await fetchFn(SESSION_START_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          durationHours,
          sessionId: trimmedId,
          maxConcurrentPositions: launchMaxPositions,
        }),
      });
      if (!response.ok) {
        throw new Error(`The dev API didn't start the session (${response.status}).`);
      }
      setConfirming(false);
      onStarted?.();
    } catch (err) {
      setConfirming(false);
      setStartSessionError(err instanceof Error ? err.message : "Failed to start session");
    } finally {
      setIsStartingSession(false);
    }
  };

  return (
    <section
      className="block launch-session"
      aria-label="Launch Paper Trading Session"
      aria-labelledby="launch-heading"
    >
      <div className="block-head">
        <h2 id="launch-heading">Start a paper session</h2>
        <span className="meta">Sent to the daemon when it starts</span>
      </div>
      <div className="form-grid">
        <div className="form-group">
          <label htmlFor="launchDurationHours">Duration (hours)</label>
          <input
            id="launchDurationHours"
            type="number"
            min="0.1"
            max="24"
            step="0.5"
            value={durationHours}
            onChange={(e) => setDurationHours(parseFloat(e.target.value) || 4)}
            className="text-input"
          />
          <small className="help-text">Default 4 h, from 0.5 to 24 h</small>
        </div>

        <div className="form-group">
          <label htmlFor="launchSessionId">Session ID</label>
          <input
            id="launchSessionId"
            type="text"
            value={sessionId}
            onChange={(e) => {
              setSessionId(e.target.value);
              setStartSessionError(null);
            }}
            className="text-input"
            aria-invalid={duplicate || trimmedId === "" ? true : undefined}
            aria-describedby="launchSessionIdHelp"
          />
          <small
            id="launchSessionIdHelp"
            className={duplicate ? "help-text field-error" : "help-text"}
          >
            {duplicate
              ? "Already in the session history. A reused ID would replace that session's history and skip settling the wallet, so choose another."
              : "Made from the time; change it if you like."}
          </small>
        </div>

        <div className="form-group">
          <label htmlFor="launchMaxPositions">
            Session Max Positions: <strong>{launchMaxPositions}</strong>
          </label>
          <input
            id="launchMaxPositions"
            type="range"
            min="1"
            max="10"
            step="1"
            value={launchMaxPositions}
            onChange={(e) => setLaunchMaxPositions(parseInt(e.target.value, 10))}
            className="slider"
          />
        </div>
      </div>

      {confirming ? (
        <div
          className="confirm-panel"
          role="alertdialog"
          aria-labelledby="start-confirm-title"
          aria-describedby="start-confirm-body"
        >
          <p className="confirm-title" id="start-confirm-title">
            {`Start paper session ${trimmedId}?`}
          </p>
          <p id="start-confirm-body">
            {`This launches the paper daemon with live market data. It writes the paper wallet (.tmp\\virtual-wallet.json) and the session history. It runs for ${durationHours} h with up to ${launchMaxPositions} positions. The dashboard can't stop it: to stop it early, stop the daemon process.`}
          </p>
          <div className="confirm-actions">
            <button
              type="button"
              className="btn btn-success"
              disabled={isStartingSession}
              onClick={() => void handleConfirm()}
            >
              {isStartingSession ? "Starting…" : "Start session"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={isStartingSession}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="launch-actions">
          <button
            type="button"
            className="btn btn-success"
            disabled={trimmedId === "" || duplicate}
            onClick={() => {
              setStartSessionError(null);
              setConfirming(true);
            }}
          >
            Start paper trading session…
          </button>
        </div>
      )}
      {startSessionError && (
        <p className="field-error" role="alert">
          {startSessionError}
        </p>
      )}
    </section>
  );
}
