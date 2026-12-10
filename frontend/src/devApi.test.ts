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
