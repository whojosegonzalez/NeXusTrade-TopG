import { describe, expect, it, vi } from "vitest";

import { loadArchivedSessions } from "./historyArchive.js";

function respond(body: unknown, ok = true, status = 200) {
  return vi.fn(() =>
    Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("loadArchivedSessions", () => {
  it("reads the history endpoint's archive with a plain GET", async () => {
    const fetchFn = respond([{ sessionId: "session-paper-12.84-01" }]);
    const sessions = await loadArchivedSessions(fetchFn);
    expect(sessions).toEqual([{ sessionId: "session-paper-12.84-01" }]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // No init: a GET with no body, the dev API's read-only route.
    expect(fetchFn).toHaveBeenCalledWith("/api/session/history?archive=true");
  });

  it("reads a body that isn't a list as no sessions", async () => {
    expect(await loadArchivedSessions(respond({ error: "nope" }))).toEqual([]);
  });

  it("fails on an error status", async () => {
    await expect(loadArchivedSessions(respond([], false, 500))).rejects.toThrow(
      "The archive request failed (HTTP 500).",
    );
  });
});
