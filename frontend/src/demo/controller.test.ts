import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDemoController } from "./controller.js";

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
});
