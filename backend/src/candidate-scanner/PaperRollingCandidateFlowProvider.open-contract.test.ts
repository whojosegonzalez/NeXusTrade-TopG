/**
 * PaperRollingCandidateFlowProvider under the `ws` open contract (offline, synthetic).
 *
 * Stage B's live transport (WsWebSocketTransport) is CONNECTING when created and refuses send() until it
 * opens. These tests drive the real provider with transports that keep that contract (see
 * WsOpenContractTransport.test-support.ts) over the shared harness's in-memory mocks: one subscription per
 * connection, sent only on an open socket, on the first connection and on the reconnect; a socket that is
 * already open; and genuine failures (a send that throws on an open socket, an error event), which must
 * still be recorded. Every input is SYNTHETIC; time is virtual; no network.
 */
import { describe, expect, it } from "vitest";
import { PaperRollingCandidateFlowProvider } from "./PaperRollingCandidateFlowProvider.js";
import {
  OFFLINE_TEST_LIMITS,
  START_MS,
  TARGET,
  TEST_RPC_URL,
  createHarness,
  drive,
  expectExecutionInvariants,
  sig,
  txSlot,
} from "./PaperRollingCandidateFlowProvider.test-support.js";
import type { PaperRollingFlowLimits } from "./PaperRollingCandidateFlowProvider.js";
import {
  SYNTHETIC_SEND_FAILURE,
  WS_OPEN,
  createWsContractFactory,
  type WsContractOptions,
} from "./WsOpenContractTransport.test-support.js";

function contractRun(
  o: {
    readonly stopAtMs: number;
    readonly disconnectAtMs?: readonly number[];
    readonly latencyFor?: (method: string, now: number) => number | undefined;
    readonly rawMessagesAtMs?: readonly { readonly atMs: number; readonly data: string }[];
    readonly limits?: Partial<PaperRollingFlowLimits>;
    /** Only the first `ackTransports` connections are acknowledged by the harness. */
    readonly ackTransports?: number;
  } & Omit<WsContractOptions, "sched" | "inner">,
) {
  const h = createHarness({
    disconnectAtMs: o.disconnectAtMs ?? [],
    ...(o.ackTransports !== undefined ? { ackTransports: o.ackTransports } : {}),
    ...(o.latencyFor ? { latencyFor: o.latencyFor } : {}),
    ...(o.rawMessagesAtMs ? { rawMessagesAtMs: o.rawMessagesAtMs } : {}),
  });
  const ws = createWsContractFactory({
    sched: h.sched,
    inner: () => h.createWebSocketTransport(),
    ...(o.mode ? { mode: o.mode } : {}),
    ...(o.openDelayMs !== undefined ? { openDelayMs: o.openDelayMs } : {}),
    ...(o.openLate ? { openLate: o.openLate } : {}),
    ...(o.openAtMs ? { openAtMs: o.openAtMs } : {}),
    ...(o.failSendOn ? { failSendOn: o.failSendOn } : {}),
    ...(o.ignoreCloseOn ? { ignoreCloseOn: o.ignoreCloseOn } : {}),
    ...(o.holdMessagesUntilMs ? { holdMessagesUntilMs: o.holdMessagesUntilMs } : {}),
    ...(o.holdLate ? { holdLate: o.holdLate } : {}),
  });
  /** Each prior-anchor read, with the close requests made before it was dispatched. */
  const anchorReads: { atMs: number; closeRequestsBefore: number }[] = [];
  const fetchFn = (async (input: unknown, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? init.body : "";
    const parsed = body ? (JSON.parse(body) as { method?: string; params?: unknown[] }) : {};
    const opts1 = parsed.params?.[1] as { limit?: number; before?: string } | undefined;
    if (parsed.method === "getSignaturesForAddress" && opts1?.limit === 1 && !opts1.before) {
      anchorReads.push({
        atMs: h.sched.now - START_MS,
        closeRequestsBefore: ws.closeRequests.length,
      });
    }
    return h.fetchFn(input as never, init);
  }) as typeof fetch;
  const provider = new PaperRollingCandidateFlowProvider({
    target: TARGET,
    executionContext: "PAPER_SIMULATION",
    rpcUrl: TEST_RPC_URL,
    fetchFn,
    createWebSocketTransport: ws.create,
    limits: { ...OFFLINE_TEST_LIMITS, ...o.limits },
    clock: h.clock,
    timers: h.timers,
  });
  h.sched.at(START_MS + o.stopAtMs, () => provider.stop("TEST_WINDOW_END"), true);
  return { h, ws, provider, anchorReads, run: () => drive(h.sched, provider.start()) };
}

/** A SYNTHETIC notification for the harness subscription id of connection `n` (100 + n). */
const notificationFor = (n: number, k: number, atMs: number) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "logsNotification",
    params: {
      subscription: 100 + n,
      result: {
        context: { slot: txSlot(atMs) },
        value: { signature: sig(k), err: null, logs: ["Program log: SYNTHETIC"] },
      },
    },
  });
/** The replacement's prior-anchor read takes 200 ms (7,600 to 7,800 ms) instead of 100 ms. */
const slowReplacementAnchor = (method: string, now: number) =>
  method === "getSignaturesForAddress" && now >= START_MS + 7_000 ? 200 : undefined;
const closesOf = (c: ReturnType<typeof contractRun>, n: number) =>
  c.ws.closeRequests.filter((r) => r.connection === n).map((r) => r.atMs - START_MS);

/** Recorded gaps as [start relative to START_MS, reason]. A test stop while subscribed closes the
 *  coordinator, which records COORDINATOR_CLOSED at the stop time (unchanged behaviour). */
const gaps = (provider: PaperRollingCandidateFlowProvider) =>
  provider.getRecordedGaps().map((g) => [g.gapStartMs - START_MS, g.reason]);

describe("PaperRollingCandidateFlowProvider: subscription under the ws open contract (synthetic, offline)", () => {
  it("OC-01: the first connection and the reconnect each subscribe once, after open; no SUBSCRIPTION_ERROR gap; the real disconnect is recorded", async () => {
    const c = contractRun({ stopAtMs: 150_000, disconnectAtMs: [100_000] });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.stopReason).toBe("TEST_WINDOW_END");
    expect(report.status.reconnects).toBe(1);
    expect(report.status.deadlineMs).toBe(START_MS + OFFLINE_TEST_LIMITS.lifetimeMs);
    expect(c.ws.connections).toHaveLength(2);
    // No frame is ever offered to a socket that is not open.
    expect(c.ws.attempts.filter((a) => a.readyState !== WS_OPEN)).toEqual([]);
    for (const conn of c.ws.connections) {
      const sends = c.ws.sends(conn.connection);
      expect(sends, `connection ${conn.connection}`).toHaveLength(1);
      expect(sends[0]).toMatchObject({
        method: "logsSubscribe",
        outcome: "DISPATCHED",
        error: null,
      });
      expect(conn.openedAtMs).toBe(conn.createdAtMs + 50);
      expect(sends[0]!.atMs).toBe(conn.openedAtMs);
    }
    // One request id per connection: none is spent on a refused send.
    expect(c.ws.sends().map((a) => a.id)).toEqual([1, 2]);
    expect(c.h.transports.map((t) => t.subscribed)).toEqual([true, true]);
    // The genuine disconnect and the test stop are the only recorded gaps.
    expect(gaps(c.provider)).toEqual([
      [100_000, "SUBSCRIPTION_DISCONNECT"],
      [150_000, "COORDINATOR_CLOSED"],
    ]);
  });

  it("OC-02: a socket that is already open (no open event) is subscribed once when attached, on the first connection and the reconnect", async () => {
    const c = contractRun({ stopAtMs: 150_000, disconnectAtMs: [100_000], mode: "already-open" });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(1);
    expect(c.ws.connections).toHaveLength(2);
    for (const conn of c.ws.connections) {
      const sends = c.ws.sends(conn.connection);
      expect(sends, `connection ${conn.connection}`).toHaveLength(1);
      expect(sends[0]).toMatchObject({ method: "logsSubscribe", outcome: "DISPATCHED" });
      expect(sends[0]!.atMs).toBe(conn.createdAtMs);
    }
    expect(c.ws.sends().map((a) => a.id)).toEqual([1, 2]);
    expect(c.h.transports.map((t) => t.subscribed)).toEqual([true, true]);
    expect(gaps(c.provider)).toEqual([
      [100_000, "SUBSCRIPTION_DISCONNECT"],
      [150_000, "COORDINATOR_CLOSED"],
    ]);
  });

  it("OC-03: a send that throws on an open socket is still a SUBSCRIPTION_ERROR; the epoch fails at the ack deadline and the one reconnect subscribes", async () => {
    const c = contractRun({ stopAtMs: 60_000, failSendOn: (n) => n === 1 });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(1);
    expect(c.ws.connections).toHaveLength(2);
    const [first, second] = c.ws.connections;
    expect(c.ws.sends(1)).toEqual([
      expect.objectContaining({
        atMs: first!.openedAtMs,
        readyState: WS_OPEN,
        outcome: "THREW",
        error: SYNTHETIC_SEND_FAILURE,
        id: 1,
      }),
    ]);
    // The failed connection is abandoned only after the unchanged ack timeout.
    expect(second!.createdAtMs).toBeGreaterThanOrEqual(
      first!.createdAtMs + OFFLINE_TEST_LIMITS.subscriptionAckTimeoutMs,
    );
    expect(c.ws.sends(2)).toEqual([
      expect.objectContaining({ atMs: second!.openedAtMs, outcome: "DISPATCHED", id: 2 }),
    ]);
    expect(c.h.transports.map((t) => t.subscribed)).toEqual([false, true]);
    // The tracker merges the failure with the disconnect recorded when the failed connection is
    // replaced, keeping both reasons (unchanged behaviour).
    expect(gaps(c.provider)).toEqual([
      [first!.openedAtMs! - START_MS, "SUBSCRIPTION_ERROR; SUBSCRIPTION_DISCONNECT"],
      [60_000, "COORDINATOR_CLOSED"],
    ]);
  });

  it("OC-04: a transport error after subscription is still recorded and ends the epoch; the reconnect subscribes once after open", async () => {
    const c = contractRun({ stopAtMs: 120_000 });
    c.h.sched.at(START_MS + 30_000, () =>
      c.ws.connections[0]!.transport.failWith("SYNTHETIC reset"),
    );
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(1);
    expect(c.ws.connections).toHaveLength(2);
    expect(
      c.ws.attempts.filter((a) => a.kind === "SEND").map((a) => [a.connection, a.outcome]),
    ).toEqual([
      [1, "DISPATCHED"],
      [2, "DISPATCHED"],
    ]);
    expect(c.ws.sends(2)[0]!.atMs).toBe(c.ws.connections[1]!.openedAtMs);
    // The error and the close that follows it form one gap with both reasons (unchanged behaviour).
    expect(gaps(c.provider)).toEqual([
      [30_000, "SUBSCRIPTION_ERROR; SUBSCRIPTION_DISCONNECT"],
      [120_000, "COORDINATOR_CLOSED"],
    ]);
  });
});

describe("PaperRollingCandidateFlowProvider: an expired socket is retired before replacement work (synthetic, offline)", () => {
  // Connection 1 is created at 2,600 ms; its acknowledgement deadline is 7,600 ms (2,600 + 5,000).
  it("LC-01: a socket that opens after its acknowledgement deadline, during the replacement's prior-anchor read, never sends (its close is ignored)", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      openDelayMs: (n) => (n === 1 ? 5_125 : 50),
      ignoreCloseOn: (n) => n === 1,
      latencyFor: slowReplacementAnchor,
    });
    const report = await c.run();
    // Nothing was ever offered to connection 1, and it never subscribed.
    expect(c.ws.attempts.filter((a) => a.connection === 1)).toEqual([]);
    expect(c.h.transports[0]!.subscribed).toBe(false);
    expectExecutionInvariants(report.status);
    expect(report.stopReason).toBe("TEST_WINDOW_END");
    expect(report.status.reconnects).toBe(1);
    expect(report.status.epochEstablished).toBe(false); // ended by the test stop
    const [first, second] = c.ws.connections;
    expect(first!.createdAtMs - START_MS).toBe(2_600);
    expect(first!.openedAtMs! - START_MS).toBe(7_725); // the late open still arrives on the wire
    expect(second!.createdAtMs - START_MS).toBe(7_800);
    // Retired at its deadline, before the replacement's prior-anchor read was dispatched.
    expect(closesOf(c, 1)[0]).toBe(7_600);
    expect(c.anchorReads).toEqual([
      { atMs: 2_500, closeRequestsBefore: 0 },
      { atMs: 7_600, closeRequestsBefore: 1 },
    ]);
    // The replacement subscribes once, after its open, with the first request id.
    expect(c.ws.sends(2)).toEqual([
      expect.objectContaining({ atMs: second!.openedAtMs, outcome: "DISPATCHED", id: 1 }),
    ]);
    // No interruption gap: connection 1 never had a subscription.
    expect(gaps(c.provider)).toEqual([[60_000, "COORDINATOR_CLOSED"]]);
  });

  it("LC-02: the same sequence with the close honoured: connection 1 closes at its deadline and never opens", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      openDelayMs: (n) => (n === 1 ? 5_125 : 50),
      latencyFor: slowReplacementAnchor,
    });
    const report = await c.run();
    expect(c.ws.attempts.filter((a) => a.connection === 1)).toEqual([]);
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(1);
    const [first, second] = c.ws.connections;
    expect(first!.closedAtMs! - START_MS).toBe(7_600);
    expect(first!.openedAtMs).toBeNull();
    expect(c.ws.sends(2).map((a) => [a.atMs - START_MS, a.outcome, a.id])).toEqual([
      [second!.openedAtMs! - START_MS, "DISPATCHED", 1],
    ]);
    expect(gaps(c.provider)).toEqual([[60_000, "COORDINATOR_CLOSED"]]);
  });

  it("LC-03: a late acknowledgement and a later notification on the expired socket never reach the subscription", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      ignoreCloseOn: (n) => n === 1,
      holdMessagesUntilMs: (n) => (n === 1 ? START_MS + 7_725 : undefined),
      rawMessagesAtMs: [{ atMs: 7_750, data: notificationFor(1, 90, 7_740) }],
      latencyFor: slowReplacementAnchor,
    });
    const report = await c.run();
    // Neither the late acknowledgement nor the notification after it is accepted.
    expect(report.status.notificationsReceived).toBe(0);
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(1);
    // Connection 1 subscribed in time, but its acknowledgement arrived 125 ms after the deadline.
    expect(c.ws.sends(1).map((a) => [a.atMs - START_MS, a.outcome, a.id])).toEqual([
      [2_650, "DISPATCHED", 1],
    ]);
    expect(closesOf(c, 1)[0]).toBe(7_600);
    // Both frames still count against the message ceiling.
    expect(report.status.ws.messages).toBe(3); // late ack, notification, then connection 2's ack
    expect(report.status.ledger.filter((e) => e.purpose === "TRANSACTION_RETRIEVAL")).toEqual([]);
    // The one established epoch is connection 2's, after its own acknowledgement.
    const second = c.ws.connections[1]!;
    expect(c.ws.sends(2).map((a) => [a.atMs - START_MS, a.id])).toEqual([
      [second.openedAtMs! - START_MS, 2],
    ]);
    expect(report.status.currentEpoch).toBe(2);
    expect(report.status.observationStartMs!).toBeGreaterThanOrEqual(second.openedAtMs!);
    // The abandoned pending subscription is recorded when it is replaced, and the coordinator closes
    // that gap when connection 2 subscribes (7,800 to 7,850 ms; unchanged behaviour).
    expect(
      c.provider
        .getRecordedGaps()
        .map((g) => [g.gapStartMs - START_MS, g.gapEndMs - START_MS, g.reason]),
    ).toEqual([
      [7_800, 7_850, "TRANSPORT_REPLACEMENT_INTERRUPTION; SUBSCRIPTION_DISCONNECT"],
      [60_000, 60_001, "COORDINATOR_CLOSED"],
    ]);
  });

  it("AB-01: an acknowledgement 1 ms before the deadline establishes the epoch at the deadline poll; nothing is retired", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      holdMessagesUntilMs: (n) => (n === 1 ? START_MS + 7_599 : undefined),
    });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(0);
    expect(c.ws.connections).toHaveLength(1);
    // The ack wait polls; the acknowledgement processed at 7,599 is seen by the poll at 7,600.
    expect(report.status.observationStartMs! - START_MS).toBe(7_600);
    // Closed only at the test stop: retired, then closed by the coordinator.
    expect(c.ws.closeRequests.map((r) => [r.connection, r.atMs - START_MS, r.reason])).toEqual([
      [1, 60_000, "RETIRED: EPOCH_ENDED"],
      [1, 60_000, "Coordinator closed"],
    ]);
    expect(gaps(c.provider)).toEqual([[60_000, "COORDINATOR_CLOSED"]]);
  });

  it("AB-02: an acknowledgement at the deadline, after the deadline decision, is late: the socket is retired and the frame dropped", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      ignoreCloseOn: (n) => n === 1,
      holdMessagesUntilMs: (n) => (n === 1 ? START_MS + 7_600 : undefined),
      holdLate: true,
      rawMessagesAtMs: [{ atMs: 7_650, data: notificationFor(1, 91, 7_640) }],
    });
    const report = await c.run();
    expect(report.status.notificationsReceived).toBe(0);
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(1);
    expect(closesOf(c, 1)[0]).toBe(7_600);
    expect(c.ws.connections).toHaveLength(2);
    expect(report.status.currentEpoch).toBe(2);
  });

  it("RC-01: the single reconnect allowance is kept: two sockets that never open are each retired at their deadline, then the flow stops", async () => {
    const c = contractRun({ stopAtMs: 60_000, openDelayMs: 1_000_000 });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.stopReason).toBe("RECONNECT_CEILING_REACHED");
    expect(report.status.reconnects).toBe(1);
    expect(
      c.ws.connections.map((x) => [x.createdAtMs - START_MS, x.closedAtMs! - START_MS]),
    ).toEqual([
      [2_600, 7_600],
      [7_700, 12_700],
    ]);
    expect(c.ws.attempts).toEqual([]);
    expect(report.status.ledger.map((e) => e.purpose)).toEqual([
      "POOL_LAYOUT",
      "PRIOR_ANCHOR",
      "PRIOR_ANCHOR",
    ]);
    expect(gaps(c.provider)).toEqual([]);
  });

  // Lifetime 70,000 ms and a disconnect at 66,000 ms: the epoch loop leaves at its next idle step
  // (66,150 ms), the prior-anchor read takes 100 ms, and connection 2 is created at 66,250 ms, so its
  // acknowledgement wait (polled every 50 ms) is cut by the lifetime deadline at 70,000 ms.
  const lifetimeRun = (o: Partial<Parameters<typeof contractRun>[0]> = {}) =>
    contractRun({
      stopAtMs: 600_000,
      disconnectAtMs: [66_000],
      limits: { lifetimeMs: 70_000 },
      ...o,
    });

  it("LB-01: at the lifetime deadline during the replacement's acknowledgement wait, the socket is retired and its late open never sends", async () => {
    const c = lifetimeRun({
      openDelayMs: (n) => (n === 2 ? 3_800 : 50),
      ignoreCloseOn: (n) => n === 2,
    });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.stopReason).toBe("LIFETIME_EXPIRED");
    expect(report.status.stoppedAtMs! - START_MS).toBe(70_000);
    expect(report.status.reconnects).toBe(1);
    const second = c.ws.connections[1]!;
    expect(second.createdAtMs - START_MS).toBe(66_250);
    expect(closesOf(c, 2)[0]).toBe(70_000);
    // Advance past the stop: the late open of connection 2 (whose close was ignored) arrives at 70,050.
    expect(c.h.sched.fireNext()).toBe(true);
    expect(second.openedAtMs! - START_MS).toBe(70_050);
    expect(c.ws.attempts.filter((a) => a.connection === 2)).toEqual([]);
    expect(c.ws.connections).toHaveLength(2);
    expect(c.anchorReads.map((r) => r.atMs)).toEqual([2_500, 66_150]);
  });

  it("LB-02: an acknowledgement seen by the last poll before the lifetime deadline establishes the epoch, which the deadline then ends", async () => {
    const c = lifetimeRun({
      holdMessagesUntilMs: (n) => (n === 2 ? START_MS + 69_949 : undefined),
    });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.stopReason).toBe("LIFETIME_EXPIRED");
    expect(report.status.stoppedAtMs! - START_MS).toBe(70_000);
    expect(report.status.currentEpoch).toBe(2);
    expect(report.status.observationStartMs! - START_MS).toBe(69_950);
    expect(
      c.provider
        .getRecordedGaps()
        .map((g) => [g.gapStartMs - START_MS, g.gapEndMs - START_MS, g.reason]),
    ).toEqual([
      [66_000, 69_949, "SUBSCRIPTION_DISCONNECT"],
      [70_000, 70_001, "COORDINATOR_CLOSED"],
    ]);
  });

  it("LB-03: an acknowledgement after the last poll before the lifetime deadline does not establish the epoch", async () => {
    const c = lifetimeRun({
      holdMessagesUntilMs: (n) => (n === 2 ? START_MS + 69_999 : undefined),
    });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.stopReason).toBe("LIFETIME_EXPIRED");
    expect(report.status.stoppedAtMs! - START_MS).toBe(70_000);
    expect(report.status.epochEstablished).toBe(false);
    // The only established epoch was connection 1's.
    expect(report.status.observationStartMs! - START_MS).toBeLessThan(66_000);
    expect(report.status.reconnects).toBe(1);
    expect(c.ws.connections).toHaveLength(2);
    expect(closesOf(c, 2)[0]).toBe(70_000);
  });
});

describe("the acknowledgement boundary at equality: the earlier of the acknowledgement and lifetime deadlines", () => {
  // Socket 1 is created at 2,600 ms; its acknowledgement deadline is 7,600 ms, when the ack wait's last
  // poll also fires. An event at exactly the boundary is late whichever callback runs first.
  const closesWithReason = (c: ReturnType<typeof contractRun>, n: number) =>
    c.ws.closeRequests.filter((r) => r.connection === n).map((r) => [r.atMs - START_MS, r.reason]);

  it("EQ-01: an open at the deadline, before the deadline poll, never sends; the socket is retired at the deadline", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      openDelayMs: (n) => (n === 1 ? 5_000 : 50),
      ignoreCloseOn: (n) => n === 1,
    });
    const report = await c.run();
    expect(c.ws.attempts.filter((a) => a.connection === 1)).toEqual([]);
    expectExecutionInvariants(report.status);
    expect(c.ws.connections[0]!.openedAtMs! - START_MS).toBe(7_600);
    expect(closesWithReason(c, 1)[0]).toEqual([7_600, "RETIRED: SUBSCRIPTION_ACK_TIMEOUT"]);
    expect(report.status.reconnects).toBe(1);
    expect(report.status.currentEpoch).toBe(2);
    const second = c.ws.attempts.filter((a) => a.connection === 2 && a.kind === "SEND");
    expect(second.map((a) => [a.outcome, a.id])).toEqual([["DISPATCHED", 1]]);
  });

  it("EQ-02: an open at the deadline, after the deadline poll, never sends; the socket is retired at the deadline", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      openDelayMs: (n) => (n === 1 ? 5_000 : 50),
      openLate: true,
      ignoreCloseOn: (n) => n === 1,
    });
    const report = await c.run();
    expect(c.ws.attempts.filter((a) => a.connection === 1)).toEqual([]);
    expectExecutionInvariants(report.status);
    expect(c.ws.connections[0]!.openedAtMs! - START_MS).toBe(7_600);
    expect(closesWithReason(c, 1)[0]).toEqual([7_600, "RETIRED: SUBSCRIPTION_ACK_TIMEOUT"]);
    expect(report.status.reconnects).toBe(1);
    expect(report.status.currentEpoch).toBe(2);
    const second = c.ws.attempts.filter((a) => a.connection === 2 && a.kind === "SEND");
    expect(second.map((a) => [a.outcome, a.id])).toEqual([["DISPATCHED", 1]]);
  });

  it("EQ-03: an acknowledgement at the deadline, before the deadline poll, does not establish the epoch; a notification after it is dropped", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      ignoreCloseOn: (n) => n === 1,
      holdMessagesUntilMs: (n) => (n === 1 ? START_MS + 7_600 : undefined),
      rawMessagesAtMs: [{ atMs: 7_650, data: notificationFor(1, 92, 7_640) }],
    });
    const report = await c.run();
    expect(report.status.notificationsReceived).toBe(0);
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(1);
    expect(closesWithReason(c, 1)[0]).toEqual([7_600, "RETIRED: SUBSCRIPTION_ACK_TIMEOUT"]);
    expect(c.ws.connections).toHaveLength(2);
    expect(report.status.currentEpoch).toBe(2);
    expect(report.status.observationStartMs!).toBeGreaterThanOrEqual(
      c.ws.connections[1]!.openedAtMs!,
    );
  });

  it("EQ-04: an acknowledgement at the deadline, after the deadline poll, does not establish the epoch (the AB-02 order)", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      ignoreCloseOn: (n) => n === 1,
      holdMessagesUntilMs: (n) => (n === 1 ? START_MS + 7_600 : undefined),
      holdLate: true,
    });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(1);
    expect(closesWithReason(c, 1)[0]).toEqual([7_600, "RETIRED: SUBSCRIPTION_ACK_TIMEOUT"]);
    expect(report.status.currentEpoch).toBe(2);
    expect(report.status.observationStartMs!).toBeGreaterThanOrEqual(
      c.ws.connections[1]!.openedAtMs!,
    );
  });

  it("EQ-05: an acknowledgement 1 ms before the deadline is still seen by the deadline poll and establishes the epoch", async () => {
    const c = contractRun({
      stopAtMs: 60_000,
      holdMessagesUntilMs: (n) => (n === 1 ? START_MS + 7_599 : undefined),
      rawMessagesAtMs: [{ atMs: 7_600, data: notificationFor(1, 93, 7_590) }],
    });
    const report = await c.run();
    expectExecutionInvariants(report.status);
    expect(report.status.reconnects).toBe(0);
    expect(report.status.currentEpoch).toBe(1);
    expect(report.status.observationStartMs! - START_MS).toBe(7_600);
    // A frame at the deadline on a socket whose acknowledgement was already accepted is delivered.
    expect(report.status.notificationsReceived).toBe(1);
    expect(closesWithReason(c, 1)).toEqual([
      [60_000, "RETIRED: EPOCH_ENDED"],
      [60_000, "Coordinator closed"],
    ]);
  });

  // Lifetime 70,000 ms with a disconnect at 66,000 ms: connection 2 is created at 66,250 ms and its
  // acknowledgement boundary is the lifetime deadline (70,000 ms), not 71,250 ms.
  const lifetimeRun = (o: Partial<Parameters<typeof contractRun>[0]> = {}) =>
    contractRun({
      stopAtMs: 600_000,
      disconnectAtMs: [66_000],
      limits: { lifetimeMs: 70_000 },
      ...o,
    });

  it("EQ-06: an open at the lifetime deadline, before the lifetime stop and the deadline poll, never sends", async () => {
    // Connection 2 (created 66,250 ms) stays CONNECTING until an open scheduled before the provider
    // started, so it fires at 70,000 ms ahead of the lifetime timer and the ack wait's last poll.
    const c = lifetimeRun({
      openDelayMs: (n) => (n === 2 ? 1_000_000 : 50),
      openAtMs: [{ connection: 2, atMs: START_MS + 70_000 }],
    });
    const report = await c.run();
    expect(c.ws.attempts.filter((a) => a.connection === 2)).toEqual([]);
    expectExecutionInvariants(report.status);
    expect(c.ws.connections[1]!.openedAtMs! - START_MS).toBe(70_000);
    expect(report.stopReason).toBe("LIFETIME_EXPIRED");
    expect(report.status.stoppedAtMs! - START_MS).toBe(70_000);
    expect(closesWithReason(c, 2)[0]).toEqual([70_000, "RETIRED: SUBSCRIPTION_ACK_TIMEOUT"]);
  });

  it("EQ-07: an acknowledgement at the lifetime deadline, before the lifetime stop and the deadline poll, never reaches the subscription", async () => {
    // Connection 2 is not acknowledged by the harness. A raw acknowledgement for its request (id 2) and a
    // notification are emitted on it by a timer scheduled before the provider started, so they arrive
    // at 70,000 ms ahead of the lifetime timer and the ack wait's last poll.
    const c = lifetimeRun({ ackTransports: 1 });
    c.h.sched.at(START_MS + 70_000, () => {
      const second = c.h.transports[1];
      second?.emitRaw(JSON.stringify({ jsonrpc: "2.0", id: 2, result: 102 }));
      second?.emitRaw(notificationFor(2, 94, 69_990));
    });
    const report = await c.run();
    expect(report.status.notificationsReceived).toBe(0);
    expectExecutionInvariants(report.status);
    expect(report.stopReason).toBe("LIFETIME_EXPIRED");
    expect(report.status.epochEstablished).toBe(false);
    expect(report.status.currentEpoch).toBe(1);
    expect(report.status.ws.messages).toBe(3); // connection 1's ack + the two late frames, counted
    expect(closesWithReason(c, 2)[0]).toEqual([70_000, "RETIRED: SUBSCRIPTION_ACK_TIMEOUT"]);
    expect(
      c.ws.attempts
        .filter((a) => a.connection === 2 && a.kind === "SEND")
        .map((a) => [a.atMs - START_MS, a.id]),
    ).toEqual([[66_300, 2]]);
  });
});
