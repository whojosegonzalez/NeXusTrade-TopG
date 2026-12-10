// Runs the demo simulation on a timer and hands snapshots to React. Commands act on the
// simulation only: nothing here calls fetch or any other network API.

import type { HistoricalSessionSummary, SessionControlAction } from "@nexustrade/shared";

import type { OverviewSession } from "../sessionTypes.js";
import { generateDemoHistory } from "./history.js";
import {
  DEFAULT_DEMO_CONFIG,
  TICK_MS,
  applyCommand,
  createSimulation,
  isFinished,
  stepSimulation,
  toSession,
  type SimulationState,
} from "./simulation.js";

export type DemoSpeed = 1 | 10;

export const DEFAULT_DEMO_SEED = 20_261_210;

export interface DemoController {
  readonly seed: number;
  /** The latest snapshot; the same object until the next tick or command. */
  getSession(): OverviewSession;
  getHistory(): readonly HistoricalSessionSummary[];
  getSpeed(): DemoSpeed;
  setSpeed(speed: DemoSpeed): void;
  sendCommand(action: SessionControlAction, targetPositionId?: string): void;
  subscribe(listener: () => void): () => void;
  /** Starts ticking: every 3 s at 1×, every 0.3 s at 10×. */
  start(): void;
  stop(): void;
}

export interface DemoControllerOptions {
  readonly seed?: number;
  /** Wall-clock time the simulated session starts at; defaults to now. */
  readonly nowMs?: number;
  /** The wall clock, for "Updated Xs ago"; defaults to Date.now. */
  readonly clock?: () => number;
}

export function createDemoController(options: DemoControllerOptions = {}): DemoController {
  const seed = options.seed ?? DEFAULT_DEMO_SEED;
  const clock = options.clock ?? (() => Date.now());
  const startedAtMs = options.nowMs ?? clock();
  const simulation: SimulationState = createSimulation({
    ...DEFAULT_DEMO_CONFIG,
    seed,
    sessionId: `demo-session-${seed}`,
    startedAtMs,
  });
  const listeners = new Set<() => void>();
  let speed: DemoSpeed = 1;
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastWriteMs = startedAtMs;
  let snapshot = snapshotOf();
  let history: readonly HistoricalSessionSummary[] | undefined;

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
    seed,
    getSession: () => snapshot,
    getHistory: () => {
      history ??= generateDemoHistory(seed, startedAtMs);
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
