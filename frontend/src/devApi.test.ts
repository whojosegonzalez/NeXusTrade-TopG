// @vitest-environment node
// The dev API in vite.config.ts, driven through its middleware against a temporary folder. It
// never reads or writes the project's own .tmp.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { nexusDevApiPlugin } from "../vite.config.js";

type Middleware = (
  req: { url?: string; method?: string },
  res: FakeResponse,
  next: () => void,
) => void | Promise<void>;

interface FakeResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string | undefined;
  setHeader(name: string, value: string): void;
  end(body?: string): void;
}

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-dev-api-"));
  fs.mkdirSync(path.join(root, ".tmp"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function writeTmp(name: string, value: unknown) {
  fs.writeFileSync(path.join(root, ".tmp", name), JSON.stringify(value));
}

/** Sends one request through the plugin; resolves with the response, or undefined on next(). */
async function request(url: string, method = "GET") {
  let middleware: Middleware | undefined;
  const plugin = nexusDevApiPlugin({ workspaceRoot: root });
  const configure = plugin.configureServer as (server: unknown) => void;
  configure({ middlewares: { use: (fn: Middleware) => (middleware = fn) } });

  const res: FakeResponse = {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(body) {
      this.body = body;
    },
  };
  let passed = false;
  await middleware!({ url, method }, res, () => {
    passed = true;
  });
  if (passed) return undefined;
  return {
    status: res.statusCode,
    json: JSON.parse(res.body ?? "null") as Record<string, unknown>,
  };
}

function trade(positionId: string, realizedPnlSol: number, realizedPnlBps: number) {
  return {
    positionId,
    mintAddress: `${positionId}-mint`,
    symbol: positionId.toUpperCase(),
    entryPriceSol: 1,
    exitPriceSol: 1 + realizedPnlBps / 10_000,
    costBasisSol: 0.5,
    proceedsSol: 0.5 + realizedPnlSol,
    realizedPnlSol,
    realizedPnlBps,
    exitReason: "RATCHET_TIER_1_BREACH",
    openedAtMs: 1_000,
    closedAtMs: 2_000,
  };
}

describe("dev API: GET /api/session/active", () => {
  it("counts wins, losses and scratches as the ledger does: above, below and exactly 0 SOL", async () => {
    writeTmp("paper-session-active.json", {
      sessionId: "s",
      status: "RUNNING",
      startedAtMs: 1_000,
      initialPortfolioSol: 10,
      currentPortfolioSol: 10.2,
      closedTrades: [
        trade("big", 0.3, 600),
        // Within ±100 bps: the old rule called these scratches.
        trade("small", 0.0025, 50),
        trade("dip", -0.0025, -50),
        trade("flat", 0, 0),
      ],
    });
    const response = await request("/api/session/active");
    expect(response?.json).toMatchObject({ winsCount: 2, lossesCount: 1, scratchesCount: 1 });
  });
});

describe("dev API: GET /api/session/active passes the health figures through", () => {
  it("passes consecutiveErrorCount and currentCashSol, and counts unresolved positions", async () => {
    writeTmp("paper-session-active.json", {
      sessionId: "s",
      status: "STOPPED",
      startedAtMs: 1_000,
      initialPortfolioSol: 8.0815,
      currentPortfolioSol: 7.9259,
      currentCashSol: 7.9259,
      consecutiveErrorCount: 1,
      unresolvedPositions: [{ positionId: "u1" }, { positionId: "u2" }],
      closedTrades: [],
    });
    const response = await request("/api/session/active");
    expect(response?.json).toMatchObject({
      consecutiveErrorCount: 1,
      unresolvedPositionCount: 2,
      currentCashSol: 7.9259,
    });
  });

  it("leaves them out when the snapshot doesn't have them", async () => {
    writeTmp("paper-session-active.json", { sessionId: "s", status: "RUNNING", startedAtMs: 1 });
    const json = (await request("/api/session/active"))?.json ?? {};
    expect(json.consecutiveErrorCount).toBeUndefined();
    expect(json.unresolvedPositionCount).toBeUndefined();
    expect(json.currentCashSol).toBeUndefined();
  });
});

describe("dev API: GET /api/session/observation-report", () => {
  const file = () => path.join(root, ".tmp", "session-paper-observation-report.json");

  it("returns the report exactly as the file holds it", async () => {
    // Odd spacing and an extra field: the endpoint must not reshape anything.
    const text =
      '{"generatedAt":"2026-10-13T22:39:07.964Z",  "totalCandidatesObserved": 41,"extra":[1,2]}';
    fs.writeFileSync(file(), text);
    let middleware: Middleware | undefined;
    const configure = nexusDevApiPlugin({ workspaceRoot: root }).configureServer as (
      server: unknown,
    ) => void;
    configure({ middlewares: { use: (fn: Middleware) => (middleware = fn) } });
    let body: string | undefined;
    const headers: Record<string, string> = {};
    await middleware!(
      { url: "/api/session/observation-report", method: "GET" },
      {
        statusCode: 200,
        headers,
        body: undefined,
        setHeader: (name, value) => (headers[name.toLowerCase()] = value),
        end: (value) => (body = value),
      },
      () => {},
    );
    expect(body).toBe(text);
    expect(headers["content-type"]).toBe("application/json");
  });

  it("says plainly when there is no report", async () => {
    const response = await request("/api/session/observation-report");
    expect(response?.status).toBe(404);
    expect(response?.json).toMatchObject({ ok: false, error: "NOT_AVAILABLE" });
    expect(String(response?.json.message)).toContain("session-paper-observation-report.json");
  });

  it("refuses anything but GET, and leaves the file alone", async () => {
    fs.writeFileSync(file(), '{"totalCandidatesObserved":41}');
    const before = fs.statSync(file()).mtimeMs;
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await request("/api/session/observation-report", method);
      expect(response?.status).toBe(405);
    }
    expect(fs.readFileSync(file(), "utf8")).toBe('{"totalCandidatesObserved":41}');
    expect(fs.statSync(file()).mtimeMs).toBe(before);
    expect(fs.readdirSync(path.join(root, ".tmp"))).toEqual([
      "session-paper-observation-report.json",
    ]);
  });
});
