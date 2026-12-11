// Runs the demo simulation on a timer and hands snapshots to React. Commands act on the
// simulation only: nothing here calls fetch or any other network API.

import type { HistoricalSessionSummary, SessionControlAction } from "@nexustrade/shared";

import type { ObservationReport } from "../observationReport.js";
import type { OverviewSession } from "../sessionTypes.js";
import { generateDemoHistory } from "./history.js";
import {
  DEFAULT_DEMO_CONFIG,
  TICK_MS,
  applyCommand,
  createSimulation,
  isFinished,
  stepSimulation,
  toObservationReport,
  toSession,
  type DemoScenario,
  type SimulationState,
} from "./simulation.js";

export type DemoSpeed = 1 | 10;

/** How far one press of "Skip 30 min" moves the simulated session. */
export const DEMO_SKIP_MS = 30 * 60 * 1000;

/** Each scenario's fixed seed: switching to a scenario always replays the same session. */
export const DEMO_SEEDS: Readonly<Record<DemoScenario, number>> = {
  mixed: 20_261_210,
  profitable: 20_261_411,
};

export const DEFAULT_DEMO_SEED = DEMO_SEEDS.mixed;

export interface DemoController {
  getScenario(): DemoScenario;
  getSeed(): number;
  /** Restarts from the starting balance with the scenario's fixed seed. */
  setScenario(scenario: DemoScenario): void;
  /** The latest snapshot; the same object until the next tick or command. */
  getSession(): OverviewSession;
  /** Generated past sessions for the current scenario, made on first use. */
  getHistory(): readonly HistoricalSessionSummary[];
  /** The running session's observation report, for the Filters tab; the same object per tick. */
  getObservationReport(): ObservationReport;
  getSpeed(): DemoSpeed;
  setSpeed(speed: DemoSpeed): void;
  sendCommand(action: SessionControlAction, targetPositionId?: string): void;
  /**
   * Runs the next `ms` of simulated time at once (30 min by default), tick by tick, exactly as
   * the timer would: the same seed gives the same session. Stops at the session's end.
   */
  skip(ms?: number): void;
  subscribe(listener: () => void): () => void;
  /** Starts ticking: every 3 s at 1×, every 0.3 s at 10×. */
  start(): void;
  stop(): void;
}

export interface DemoControllerOptions {
  /** Defaults to "mixed". */
  readonly scenario?: DemoScenario;
  /** Overrides the scenario's fixed seed for the first session. */
  readonly seed?: number;
  /** Wall-clock time the simulated session starts at; defaults to now. */
  readonly nowMs?: number;
  /** The wall clock, for "Updated Xs ago"; defaults to Date.now. */
  readonly clock?: () => number;
}

export function createDemoController(options: DemoControllerOptions = {}): DemoController {
  const clock = options.clock ?? (() => Date.now());
  let scenario: DemoScenario = options.scenario ?? "mixed";
  let seed = options.seed ?? DEMO_SEEDS[scenario];
  let startedAtMs = options.nowMs ?? clock();
  let simulation = simulate();
  const listeners = new Set<() => void>();
  let speed: DemoSpeed = 1;
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastWriteMs = startedAtMs;
  let snapshot = snapshotOf();
  let history: readonly HistoricalSessionSummary[] | undefined;
  let report: { readonly of: OverviewSession; readonly value: ObservationReport } | undefined;

  function simulate(): SimulationState {
    return createSimulation({
      ...DEFAULT_DEMO_CONFIG,
      seed,
      scenario,
      sessionId: `demo-session-${scenario}-${seed}`,
      startedAtMs,
    });
  }

  function snapshotOf(): OverviewSession {
    return toSession(simulation, lastWriteMs);
  }

  function publish() {
    snapshot = snapshotOf();
    for (const listener of listeners) listener();
  }

  function tick() {
    if (isFinished(simulation)) {
      stopTimer();
      return;
    }
    stepSimulation(simulation);
    // Like the daemon's snapshot time: when this state was written.
    lastWriteMs = clock();
    publish();
  }

  function stopTimer() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  }

  function startTimer() {
    stopTimer();
    if (isFinished(simulation)) return;
    timer = setInterval(tick, TICK_MS / speed);
  }

  let running = false;

  return {
    getScenario: () => scenario,
    getSeed: () => seed,
    setScenario: (next) => {
      scenario = next;
      seed = DEMO_SEEDS[next];
      startedAtMs = clock();
      lastWriteMs = startedAtMs;
      simulation = simulate();
      history = undefined;
      if (running) startTimer();
      publish();
    },
    getSession: () => snapshot,
    getObservationReport: () => {
      if (report?.of !== snapshot)
        report = { of: snapshot, value: toObservationReport(simulation) };
      return report.value;
    },
    getHistory: () => {
      history ??= generateDemoHistory(seed, startedAtMs, scenario);
      return history;
    },
    getSpeed: () => speed,
    setSpeed: (next) => {
      if (next === speed) return;
      speed = next;
      if (running) startTimer();
      for (const listener of listeners) listener();
    },
    sendCommand: (action, targetPositionId) => {
      applyCommand(simulation, action, targetPositionId);
      lastWriteMs = clock();
      if (isFinished(simulation)) stopTimer();
      publish();
    },
    skip: (ms = DEMO_SKIP_MS) => {
      const ticks = Math.round(ms / TICK_MS);
      for (let step = 0; step < ticks && !isFinished(simulation); step += 1) {
        stepSimulation(simulation);
      }
      lastWriteMs = clock();
      if (isFinished(simulation)) stopTimer();
      publish();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: () => {
      running = true;
      startTimer();
    },
    stop: () => {
      running = false;
      stopTimer();
    },
  };
}
