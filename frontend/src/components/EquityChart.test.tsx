import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { buildEquityPoints, layoutEquity } from "../equity.js";
import type { SessionClosedTrade } from "../sessionTypes.js";
import { EquityChart } from "./EquityChart.js";

const START_MS = 1_000_000;

function trade(
  id: string,
  closedAtMs: number,
  realizedPnlSol: number,
  symbol?: string,
): SessionClosedTrade {
  return {
    positionId: id,
    mintAddress: `${id}MintAddress1111111111111111111111pump`,
    ...(symbol ? { symbol } : {}),
    entryPriceSol: 0.000002,
    exitPriceSol: 0.0000018,
    costBasisSol: 0.5,
    proceedsSol: 0.5 + realizedPnlSol,
    realizedPnlSol,
    realizedPnlBps: Math.round((realizedPnlSol / 0.5) * 10_000),
    exitReason: "CATASTROPHIC_HARD_STOP",
    openedAtMs: closedAtMs - 60_000,
    closedAtMs,
  };
}

describe("equity chart points", () => {
  it("starts at the starting equity and steps through each trade, oldest first", () => {
    const trades = [
      trade("c", START_MS + 300_000, 0.2),
      trade("a", START_MS + 100_000, -0.05),
      trade("b", START_MS + 200_000, -0.1),
    ];

    const points = buildEquityPoints(8, START_MS, trades);

    expect(points.map((point) => point.t)).toEqual([
      START_MS,
      START_MS + 100_000,
      START_MS + 200_000,
      START_MS + 300_000,
    ]);
    expect(points.map((point) => point.trade?.positionId)).toEqual([undefined, "a", "b", "c"]);
    expect(points[0]!.equitySol).toBe(8);
    expect(points[1]!.equitySol).toBeCloseTo(7.95, 10);
    expect(points[2]!.equitySol).toBeCloseTo(7.85, 10);
    expect(points[3]!.equitySol).toBeCloseTo(8.05, 10);
  });

  it("has only the starting point before the first trade", () => {
    expect(buildEquityPoints(10, START_MS, [])).toEqual([{ t: START_MS, equitySol: 10 }]);
  });

  it("lays the points out as a step line with the start line and one marker per trade", () => {
    const points = buildEquityPoints(8, START_MS, [
      trade("a", START_MS + 100_000, 0.5),
      trade("b", START_MS + 200_000, -1),
    ]);
    const frame = { width: 400, height: 200, padTop: 0, padRight: 0, padBottom: 0, padLeft: 0 };

    const layout = layoutEquity(points, frame, START_MS + 400_000);

    // Values 8 → 8.5 → 7.5, padded 12% of the 1 SOL spread: the domain is 7.38 to 8.62.
    const y = (sol: number) => Math.round(((8.62 - sol) / 1.24) * 200 * 100) / 100;
    expect(layout.startY).toBeCloseTo(y(8), 1);
    expect(layout.markers.map((marker) => marker.x)).toEqual([100, 200]);
    expect(layout.markers.map((marker) => marker.y)).toEqual([
      expect.closeTo(y(8.5), 1),
      expect.closeTo(y(7.5), 1),
    ]);
    // Flat until each trade closes, then a vertical step; extended to "now" at x = 400.
    expect(layout.stepPath).toMatch(/^M 0 [\d.]+ H 100 V [\d.]+ H 200 V [\d.]+ H 400$/);
  });
});

describe("EquityChart", () => {
  afterEach(() => {
    cleanup();
  });

  it("draws a marker per closed trade and a dashed start line", () => {
    const { container } = render(
      <EquityChart
        startingSol={8}
        startedAtMs={START_MS}
        nowMs={START_MS + 400_000}
        trades={[
          trade("a", START_MS + 100_000, -0.05, "NEIL"),
          trade("b", START_MS + 200_000, 0.1),
        ]}
        closedTradesCount={2}
      />,
    );

    expect(screen.getAllByTestId("equity-marker")).toHaveLength(2);
    expect(container.querySelector(".equity-start")).not.toBeNull();
    expect(container.querySelector(".equity-line.gain")).not.toBeNull();
    expect(
      screen.getByRole("img", {
        name: "Realized equity from 8.0000 to 8.0500 SOL across 2 closed trades.",
      }),
    ).toBeDefined();
    // The native tooltip is gone; each dot's button carries the facts instead.
    expect(container.querySelector("title")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: /^NEIL, loss\. P\/L −0\.0500 SOL \(−10\.00%\)\. Exit Hard stop hit\./,
      }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Session" })).toHaveAttribute("aria-pressed", "true");
  });

  it("ends the solid realized line at the last close and runs a dashed segment to now at current equity", () => {
    const { container } = render(
      <EquityChart
        startingSol={8}
        startedAtMs={START_MS}
        nowMs={START_MS + 400_000}
        trades={[
          trade("a", START_MS + 100_000, -0.05, "NEIL"),
          trade("b", START_MS + 200_000, 0.1),
        ]}
        closedTradesCount={2}
        currentEquitySol={7.9}
        openPositionCount={1}
      />,
    );
    const realized = screen.getByTestId("equity-realized");
    const open = screen.getByTestId("equity-open");
    // Realized equity ends above the start (8.05), but equity now (7.9) is below it: red.
    expect(realized).toHaveClass("equity-line", "loss");
    expect(open).toHaveClass("equity-open", "loss");
    expect(screen.getByTestId("equity-now")).toHaveClass("loss");

    const layout = layoutEquity(
      buildEquityPoints(8, START_MS, [
        trade("a", START_MS + 100_000, -0.05),
        trade("b", START_MS + 200_000, 0.1),
      ]),
      { width: 720, height: 220, padTop: 16, padRight: 8, padBottom: 28, padLeft: 8 },
      START_MS + 400_000,
      7.9,
    );
    expect(realized).toHaveAttribute("d", layout.stepPath);
    expect(open).toHaveAttribute("d", layout.openPath);
    // The realized line stops at the last close (x of 200 s of 400 s); the dashed one starts
    // there at the realized equity, steps to the current equity and runs to now.
    const [, lastX, lastY] = /H ([\d.]+) V ([\d.]+)$/.exec(layout.stepPath)!;
    expect(layout.openPath).toMatch(
      new RegExp(`^M ${lastX} ${lastY} V ${layout.now!.y} H ${layout.now!.x}$`),
    );
    expect(Number(lastX)).toBeCloseTo(8 + (704 * 200) / 400, 1);
    expect(layout.now!.x).toBe(712);
    expect(layout.minSol).toBeLessThan(7.9);

    expect(screen.getByTestId("equity-legend")).toHaveTextContent(
      "Realized Open positions at current prices",
    );
    expect(
      screen.getByRole("img", {
        name: "Realized equity from 8.0000 to 8.0500 SOL across 2 closed trades; 7.9000 SOL now, with open positions at current prices.",
      }),
    ).toBeDefined();
    expect(container.querySelectorAll(".equity-open")).toHaveLength(2); // the path and the legend
  });

  it("colours the line green when equity now is above the start, even after a realized loss", () => {
    render(
      <EquityChart
        startingSol={10}
        startedAtMs={START_MS}
        nowMs={START_MS + 400_000}
        trades={[trade("a", START_MS + 100_000, -0.05)]}
        closedTradesCount={1}
        currentEquitySol={10.2}
        openPositionCount={2}
      />,
    );
    expect(screen.getByTestId("equity-realized")).toHaveClass("gain");
    expect(screen.getByTestId("equity-open")).toHaveClass("gain");
  });

  it("draws the dashed segment from the start when positions are open before any close", () => {
    render(
      <EquityChart
        startingSol={10}
        startedAtMs={START_MS}
        nowMs={START_MS + 400_000}
        trades={[]}
        closedTradesCount={0}
        currentEquitySol={10.2123}
        openPositionCount={3}
      />,
    );
    expect(screen.getByTestId("equity-open").getAttribute("d")).toMatch(
      /^M 8 [\d.]+ V [\d.]+ H 712$/,
    );
    expect(screen.queryAllByTestId("equity-marker")).toEqual([]);
  });

  it("shows an empty state before the first trade", () => {
    render(
      <EquityChart
        startingSol={8}
        startedAtMs={START_MS}
        nowMs={START_MS}
        trades={[]}
        closedTradesCount={0}
      />,
    );

    expect(
      screen.getByText("No trades yet. The equity line starts with the first position."),
    ).toBeDefined();
    expect(screen.queryByTestId("equity-marker")).toBeNull();
  });

  it("says so when the feed counts closed trades but does not include them", () => {
    render(
      <EquityChart
        startingSol={8}
        startedAtMs={START_MS}
        nowMs={START_MS}
        trades={undefined}
        closedTradesCount={3}
      />,
    );

    expect(
      screen.getByText(/3 closed trades, but this session feed doesn't include them/),
    ).toBeDefined();
  });
});
