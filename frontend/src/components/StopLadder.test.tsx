import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { StopLadder, stopLadderLayout } from "./StopLadder.js";

describe("stopLadderLayout", () => {
  it("places the current P/L between the stop floor and the peak", () => {
    // −8% floor, +12% peak: +2% is halfway, entry (0%) is 40% along.
    expect(stopLadderLayout(-800, 200, 1200)).toEqual({ currentPct: 50, entryPct: 40 });
    expect(stopLadderLayout(-800, -800, 1200)).toEqual({ currentPct: 0, entryPct: 40 });
    expect(stopLadderLayout(-800, 1200, 1200)).toEqual({ currentPct: 100, entryPct: 40 });
    expect(stopLadderLayout(-800, 0, 400)).toEqual({ currentPct: 66.67, entryPct: 66.67 });
  });

  it("clamps a current P/L outside the bar to its ends", () => {
    expect(stopLadderLayout(-800, -950, 1200).currentPct).toBe(0);
    expect(stopLadderLayout(-800, 1500, 1200).currentPct).toBe(100);
  });

  it("marks the entry only when it lies strictly inside the bar", () => {
    // A ratcheted floor above entry.
    expect(stopLadderLayout(2000, 2500, 3000)).toEqual({ currentPct: 50 });
    expect(stopLadderLayout(0, 100, 200)).toEqual({ currentPct: 50 });
  });

  it("handles a bar with no length", () => {
    expect(stopLadderLayout(0, 0, 0)).toEqual({ currentPct: 50 });
    expect(stopLadderLayout(0, -100, 0)).toEqual({ currentPct: 0 });
    expect(stopLadderLayout(0, 100, 0)).toEqual({ currentPct: 100 });
  });
});

describe("StopLadder", () => {
  afterEach(() => {
    cleanup();
  });

  it("draws the bar with a mark at the current P/L, coloured by direction", () => {
    render(<StopLadder stopFloorBps={-800} currentBps={200} peakBps={1200} />);
    const bar = screen.getByRole("img", { name: "Stop floor −8.00%, now +2.00%, peak +12.00%" });
    expect(bar).toHaveAttribute("title", "Stop floor −8.00%, now +2.00%, peak +12.00%");
    const mark = screen.getByTestId("stop-ladder-mark");
    expect(mark.style.left).toBe("50%");
    expect(mark).toHaveClass("gain");
    expect(bar.querySelector(".ladder-entry")).toHaveStyle({ left: "40%" });
  });

  it("colours a mark below entry as a loss and leaves out the entry tick above it", () => {
    const { rerender } = render(<StopLadder stopFloorBps={-800} currentBps={-300} peakBps={0} />);
    expect(screen.getByTestId("stop-ladder-mark")).toHaveClass("loss");
    expect(screen.getByTestId("stop-ladder-mark").style.left).toBe("62.5%");

    rerender(<StopLadder stopFloorBps={2000} currentBps={2500} peakBps={3000} />);
    expect(screen.getByTestId("stop-ladder").querySelector(".ladder-entry")).toBeNull();
  });
});
