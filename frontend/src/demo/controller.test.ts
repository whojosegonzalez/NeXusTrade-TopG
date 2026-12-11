import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEMO_SEEDS, DEMO_SKIP_MS, createDemoController } from "./controller.js";

const start = Date.UTC(2026, 11, 10, 18, 0, 0);

describe("demo controller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ticks every 3 s at 1× and every 0.3 s at 10×", () => {
    const controller = createDemoController({ seed: 3 });
    controller.start();

    vi.advanceTimersByTime(9_000);
    expect(controller.getSession().elapsedSeconds).toBe(9);

    controller.setSpeed(10);
    expect(controller.getSpeed()).toBe(10);
    vi.advanceTimersByTime(900);
    // Three more 3 s ticks of simulated time in 0.9 s of wall time.
    expect(controller.getSession().elapsedSeconds).toBe(18);

    controller.setSpeed(1);
    vi.advanceTimersByTime(2_999);
    expect(controller.getSession().elapsedSeconds).toBe(18);
    vi.advanceTimersByTime(1);
    expect(controller.getSession().elapsedSeconds).toBe(21);
    controller.stop();
  });

  it("keeps the same snapshot between ticks and stamps each tick with the wall clock", () => {
    const controller = createDemoController({ seed: 3 });
    const listener = vi.fn();
    controller.subscribe(listener);
    controller.start();

    const first = controller.getSession();
    expect(controller.getSession()).toBe(first);
    expect(first.lastTickAtMs).toBe(start);

    vi.advanceTimersByTime(3_000);
    const second = controller.getSession();
    expect(second).not.toBe(first);
    expect(second.lastTickAtMs).toBe(start + 3_000);
    expect(listener).toHaveBeenCalledTimes(1);
    controller.stop();
  });

  it("stops ticking on stop()", () => {
    const controller = createDemoController({ seed: 3 });
    controller.start();
    vi.advanceTimersByTime(6_000);
    controller.stop();
    vi.advanceTimersByTime(60_000);
    expect(controller.getSession().elapsedSeconds).toBe(6);
  });

  it("applies commands to the simulation and publishes them at once", () => {
    const controller = createDemoController({ seed: 3 });
    const listener = vi.fn();
    controller.subscribe(listener);

    controller.sendCommand("PAUSE");
    expect(controller.getSession().status).toBe("PAUSED");
    expect(listener).toHaveBeenCalledTimes(1);

    controller.sendCommand("RESUME");
    controller.sendCommand("EMERGENCY_STOP");
    expect(controller.getSession().status).toBe("HALTED");
    expect(controller.getSession().haltReason).toBe("MANUAL_STOP");

    // A halted session stays as it is.
    controller.start();
    const halted = controller.getSession();
    vi.advanceTimersByTime(60_000);
    expect(controller.getSession()).toBe(halted);
  });

  it("skips 30 simulated minutes at once, exactly as the timer would have run them", () => {
    const skipped = createDemoController({
      scenario: "profitable",
      nowMs: start,
      clock: () => start,
    });
    const timed = createDemoController({
      scenario: "profitable",
      nowMs: start,
      clock: () => start,
    });
    timed.start();
    for (let press = 1; press <= 6; press += 1) {
      skipped.skip();
      vi.advanceTimersByTime(DEMO_SKIP_MS);
      const { lastTickAtMs: _skippedTick, ...afterSkip } = skipped.getSession();
      const { lastTickAtMs: _timedTick, ...afterTimer } = timed.getSession();
      void _skippedTick;
      void _timedTick;
      expect(afterSkip.elapsedSeconds).toBe(press * 1_800);
      expect(afterSkip).toEqual(afterTimer);
    }
    timed.stop();
    // Three hours in, the profitable session's later, better stretch is on screen.
    expect(skipped.getSession().currentPortfolioSol).toBeGreaterThan(10);
  });

  it("repeats a skip for the same seed, and stops at the session's end", () => {
    const first = createDemoController({
      scenario: "profitable",
      nowMs: start,
      clock: () => start,
    });
    const second = createDemoController({
      scenario: "profitable",
      nowMs: start,
      clock: () => start,
    });
    first.skip();
    first.skip();
    second.skip(2 * DEMO_SKIP_MS);
    expect(second.getSession()).toEqual(first.getSession());
    expect(first.getObservationReport()).toEqual(second.getObservationReport());

    const listener = vi.fn();
    first.subscribe(listener);
    first.start();
    for (let press = 0; press < 10; press += 1) first.skip();
    expect(first.getSession().status).toBe("COMPLETED");
    expect(first.getSession().elapsedSeconds).toBe(4 * 3_600);
    // The timer stopped with the session: nothing more is published.
    listener.mockClear();
    vi.advanceTimersByTime(60_000);
    expect(listener).not.toHaveBeenCalled();
  });

  it("repeats for the same seed", () => {
    const run = () => {
      const controller = createDemoController({ seed: 9 });
      controller.start();
      vi.advanceTimersByTime(600_000);
      controller.stop();
      // The wall-clock stamp is the only part that may differ between runs.
      return JSON.stringify({ ...controller.getSession(), lastTickAtMs: 0 });
    };
    const first = run();
    vi.setSystemTime(start);
    expect(run()).toBe(first);
  });

  it("generates its past sessions once, from the seed", () => {
    const controller = createDemoController({ seed: 9 });
    const history = controller.getHistory();
    expect(controller.getHistory()).toBe(history);
    expect(JSON.stringify(createDemoController({ seed: 9 }).getHistory())).toBe(
      JSON.stringify(history),
    );
    expect(history.every((session) => session.sessionId.startsWith("demo-session-"))).toBe(true);
  });

  it("restarts from 10 SOL with the scenario's fixed seed when the scenario changes", () => {
    const controller = createDemoController({ seed: 3 });
    const listener = vi.fn();
    controller.subscribe(listener);
    controller.start();
    vi.advanceTimersByTime(3_000 * 400);
    expect(controller.getSession().closedTradesCount).toBeGreaterThan(0);
    const mixedHistory = controller.getHistory();

    controller.setScenario("profitable");
    expect(controller.getScenario()).toBe("profitable");
    expect(controller.getSeed()).toBe(DEMO_SEEDS.profitable);
    expect(listener).toHaveBeenCalled();
    const restarted = controller.getSession();
    expect(restarted.initialPortfolioSol).toBe(10);
    expect(restarted.currentPortfolioSol).toBe(10);
    expect(restarted.closedTradesCount).toBe(0);
    expect(restarted.elapsedSeconds).toBe(0);
    expect(controller.getHistory()).not.toBe(mixedHistory);

    // Still ticking, and the same session as a fresh start in that scenario at another time.
    const later = createDemoController({ scenario: "profitable", nowMs: start + 3_600_000 });
    later.start();
    vi.advanceTimersByTime(3_000 * 800);
    const trades = (session: ReturnType<typeof controller.getSession>) =>
      (session.closedTrades ?? []).map((trade) => [trade.symbol, trade.realizedPnlSol]);
    expect(trades(controller.getSession()).length).toBeGreaterThanOrEqual(3);
    expect(trades(controller.getSession())).toEqual(trades(later.getSession()));
    expect(controller.getSession().elapsedSeconds).toBe(2_400);
    controller.stop();
    later.stop();
  });
});
