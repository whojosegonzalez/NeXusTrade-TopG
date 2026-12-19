import { describe, it, expect } from "vitest";
import {
  BoundedAmmV4CreationWatch,
  DEFAULT_CREATION_WATCH_LIMITS,
  DEFAULT_WATCH_FEE_DESTINATION,
  FOUR_HOUR_CREATION_WATCH_LIMITS,
  FOUR_HOUR_RECONNECT_WATCH_LIMITS,
  EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
  type BoundedAmmV4CreationWatchLimits,
  type BoundedAmmV4CreationWatchResult,
  type BoundedWatchTimers,
} from "./BoundedAmmV4CreationWatch.js";
import type { ISolanaKeepaliveWebSocketTransport } from "./RaydiumTransportObservationProbe.js";
import {
  EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
  FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY,
  WATCH_RUN_POLICY_4H,
  WATCH_RUN_POLICY_4H_R1,
  WATCH_RUN_POLICY_4H_R1_M210,
  WATCH_RUN_POLICY_8H_R1_M210,
  reviewedSubscriptionPayload,
  validateWatchedDiscoveryEvidence,
  watchHistoryPolicyViolations,
} from "./AmmV4WatchCandidateValidation.js";

const VALID_SIG_A =
  "CeD7gRMFdZKnrBxCWczhvDmfAz4ke5NFKvqAi9jSwzCQReUhecVgBJb112WuuR9eVmzFDwMsQDWEa1WWhbF3aoB";
const VALID_SIG_B =
  "QHREMqhWG7eahNuQ2EzQqSYKLy8WH9jVerfLRJTttyPorHxQJDzMMcB1142poqJHzYyVSsijoS1U9222QBV6AbM";

/**
 * Deterministic virtual timer queue that executes scheduled callbacks in virtual time.
 */
class VirtualTimerEnvironment {
  private currentTime: number;
  private timerIdCounter = 1;
  private timers = new Map<number, { dueTime: number; fn: () => void }>();

  constructor(startTime = 1_700_000_000_000) {
    this.currentTime = startTime;
  }

  clock = (): number => this.currentTime;

  getTimers(): BoundedWatchTimers {
    return {
      setTimeout: (fn: () => void, ms: number) => {
        const id = this.timerIdCounter++;
        this.timers.set(id, { dueTime: this.currentTime + ms, fn });
        return id;
      },
      clearTimeout: (handle: unknown) => {
        if (typeof handle === "number") {
          this.timers.delete(handle);
        }
      },
    };
  }

  advanceTime(ms: number) {
    const targetTime = this.currentTime + ms;
    while (true) {
      let nextId: number | null = null;
      let nextDue = Infinity;
      for (const [id, timer] of this.timers.entries()) {
        if (timer.dueTime <= targetTime && timer.dueTime < nextDue) {
          nextDue = timer.dueTime;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const timer = this.timers.get(nextId)!;
      this.timers.delete(nextId);
      // Never backwards: a callback may have moved the clock on (skipTime) while it ran.
      this.currentTime = Math.max(this.currentTime, timer.dueTime);
      timer.fn();
    }
    this.currentTime = Math.max(this.currentTime, targetTime);
  }

  pendingTimerCount(): number {
    return this.timers.size;
  }

  /** Moves the clock without firing any timer (a delayed event loop). */
  skipTime(ms: number) {
    this.currentTime += ms;
  }
}

/**
 * Scriptable in-memory WebSocket mock matching ISolanaKeepaliveWebSocketTransport.
 */
class MockKeepaliveTransport implements ISolanaKeepaliveWebSocketTransport {
  readyState?: number; // optional, omitted when testing wrapper-only contracts
  sentMessages: string[] = [];
  sentPings: Buffer[] = [];
  closeCalls: { code?: number | undefined; reason?: string | undefined }[] = [];
  terminateCalled = false;

  autoCloseOnCloseCall = true;
  throwOnClose = false;
  throwOnTerminate = false;
  failToCloseOnTerminate = false;
  synchronousPongPayload?: Buffer | null = undefined;
  supportsPing = true;

  private listeners: {
    open: (() => void)[];
    message: ((data: string | Buffer) => void)[];
    pong: ((data: Buffer) => void)[];
    ping: ((data: Buffer) => void)[];
    error: ((err: Error) => void)[];
    close: ((code: number, reason: string) => void)[];
  } = {
    open: [],
    message: [],
    pong: [],
    ping: [],
    error: [],
    close: [],
  };

  private underlyingSocket?: { readyState: number } | undefined;

  constructor(options?: {
    initialReadyState?: number;
    underlyingSocketReadyState?: number;
    autoCloseOnCloseCall?: boolean;
    supportsPing?: boolean;
    throwOnClose?: boolean;
    throwOnTerminate?: boolean;
    failToCloseOnTerminate?: boolean;
    synchronousPongPayload?: Buffer | null;
  }) {
    if (options?.initialReadyState !== undefined) {
      this.readyState = options.initialReadyState;
    }
    if (options?.underlyingSocketReadyState !== undefined) {
      this.underlyingSocket = { readyState: options.underlyingSocketReadyState };
    }
    if (options?.autoCloseOnCloseCall !== undefined) {
      this.autoCloseOnCloseCall = options.autoCloseOnCloseCall;
    }
    if (options?.throwOnClose !== undefined) {
      this.throwOnClose = options.throwOnClose;
    }
    if (options?.throwOnTerminate !== undefined) {
      this.throwOnTerminate = options.throwOnTerminate;
    }
    if (options?.failToCloseOnTerminate !== undefined) {
      this.failToCloseOnTerminate = options.failToCloseOnTerminate;
    }
    if (options?.synchronousPongPayload !== undefined) {
      this.synchronousPongPayload = options.synchronousPongPayload;
    }
    if (options?.supportsPing === false) {
      this.supportsPing = false;
      // @ts-expect-error intentionally testing unsupported ping method
      this.ping = undefined;
    }
  }

  getUnderlyingSocket(): unknown {
    return this.underlyingSocket;
  }

  on: ISolanaKeepaliveWebSocketTransport["on"] = (event: string, listener: unknown): void => {
    if (event === "open") {
      this.listeners.open.push(listener as () => void);
    } else if (event === "message") {
      this.listeners.message.push(listener as (data: string | Buffer) => void);
    } else if (event === "pong") {
      this.listeners.pong.push(listener as (data: Buffer) => void);
    } else if (event === "ping") {
      this.listeners.ping.push(listener as (data: Buffer) => void);
    } else if (event === "error") {
      this.listeners.error.push(listener as (err: Error) => void);
    } else if (event === "close") {
      this.listeners.close.push(listener as (code: number, reason: string) => void);
    }
  };

  send(data: string): void {
    this.sentMessages.push(data);
  }

  ping?(data?: Buffer): void {
    if (!this.supportsPing) {
      throw new Error("ping is not supported");
    }
    const payload = data ?? Buffer.alloc(0);
    this.sentPings.push(payload);
    if (this.synchronousPongPayload !== undefined) {
      this.emitPong(this.synchronousPongPayload ?? payload);
    }
  }

  close(code?: number, reason?: string): void {
    if (this.throwOnClose) {
      throw new Error("Simulated close failure");
    }
    if (this.autoCloseOnCloseCall) {
      this.readyState = 3;
    }
    this.closeCalls.push({ code, reason });
  }

  terminate(): void {
    if (this.throwOnTerminate) {
      throw new Error("Simulated terminate failure");
    }
    this.terminateCalled = true;
    if (!this.failToCloseOnTerminate) {
      this.readyState = 3;
    }
  }

  // Test helpers to simulate incoming events
  emitOpen(): void {
    this.readyState = 1;
    for (const l of [...this.listeners.open]) l();
  }

  emitMessage(data: string | Buffer): void {
    for (const l of [...this.listeners.message]) l(data);
  }

  emitPong(data?: Buffer): void {
    for (const l of [...this.listeners.pong]) l(data ?? Buffer.alloc(0));
  }

  emitServerPing(data?: Buffer): void {
    for (const l of [...this.listeners.ping]) l(data ?? Buffer.alloc(0));
  }

  emitError(err: Error): void {
    for (const l of [...this.listeners.error]) l(err);
  }

  emitClose(code = 1000, reason = ""): void {
    this.readyState = 3;
    for (const l of [...this.listeners.close]) l(code, reason);
  }
}

describe("BoundedAmmV4CreationWatch", () => {
  it("TC-01: construction is inert and validates configuration without performing I/O", () => {
    let factoryCalled = false;
    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      transportFactory: () => {
        factoryCalled = true;
        return new MockKeepaliveTransport();
      },
    });

    expect(factoryCalled).toBe(false);
    expect(watch.feeDestination).toBe(DEFAULT_WATCH_FEE_DESTINATION);
    expect(watch.limits).toEqual(DEFAULT_CREATION_WATCH_LIMITS);

    // Invalid wssUrl
    expect(() => {
      new BoundedAmmV4CreationWatch({
        wssUrl: "",
        transportFactory: () => new MockKeepaliveTransport(),
      });
    }).toThrow("[WATCH_CONFIG_INVALID]");

    // Invalid transportFactory
    expect(() => {
      new BoundedAmmV4CreationWatch({
        wssUrl: "wss://valid.url",
        transportFactory: null as unknown as (url: string) => ISolanaKeepaliveWebSocketTransport,
      });
    }).toThrow("[WATCH_CONFIG_INVALID]");

    // Invalid durations / limits: NaN, Infinity, negative, zero
    const invalidLimits = [
      { watchCeilingMs: NaN },
      { watchCeilingMs: Infinity },
      { watchCeilingMs: 0 },
      { watchCeilingMs: -100 },
      { ackTimeoutMs: 0 },
      { ackTimeoutMs: -1 },
      { ackTimeoutMs: NaN },
      { pingIntervalMs: 0 },
      { pingIntervalMs: -20 },
      { pongTimeoutMs: 0 },
      { pongTimeoutMs: -50 },
      { cleanupTimeoutMs: 0 },
      { maxPayloadBytes: 0 },
      { maxClientPings: 0 },
      { maxClientPings: 1.5 },
      { maxIncomingControlFrames: 0 },
      { maxIncomingControlFrames: -1 },
      { maxIncomingMessages: 0 },
      // pongTimeoutMs >= pingIntervalMs
      { pongTimeoutMs: 20_000, pingIntervalMs: 20_000 },
      { pongTimeoutMs: 25_000, pingIntervalMs: 20_000 },
    ];

    for (const limitOverride of invalidLimits) {
      expect(
        () =>
          new BoundedAmmV4CreationWatch({
            wssUrl: "wss://valid.url",
            transportFactory: () => new MockKeepaliveTransport(),
            limits: limitOverride,
          }),
        `Expected validation error for: ${JSON.stringify(limitOverride)}`,
      ).toThrow("[WATCH_CONFIG_INVALID]");
    }
  });

  it("TC-02: start() can only be called once per instance", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;
    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const promise = watch.start();
    expect(() => watch.start()).toThrow("[WATCH_ALREADY_STARTED]");

    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 42 }));
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 42,
          result: {
            context: { slot: 300000000 },
            value: { signature: VALID_SIG_A, err: null, logs: ["invoke [1]"] },
          },
        },
      }),
    );

    const res = await promise;
    expect(res.status).toBe("NOTIFICATION_CAPTURED");
  });

  it("TC-03: happy path captures first qualifying notification, dispatches subscription, and closes cleanly", async () => {
    const vEnv = new VirtualTimerEnvironment(1_700_000_000_000);
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();

    // 1. Socket opens
    transport!.emitOpen();
    expect(transport!.sentMessages).toHaveLength(1);
    const sentSub = JSON.parse(transport!.sentMessages[0]!);
    expect(sentSub).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "logsSubscribe",
      params: [{ mentions: [DEFAULT_WATCH_FEE_DESTINATION] }, { commitment: "confirmed" }],
    });

    // 2. Subscription ack arrives at +200 ms
    vEnv.advanceTime(200);
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 101 }));

    // 3. Qualifying creation notification arrives at +1,500 ms
    vEnv.advanceTime(1300);
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 101,
          result: {
            context: { slot: 305100200 },
            value: {
              signature: VALID_SIG_A,
              err: null,
              logs: ["Program 675kPX9... invoke [1]", "initialize2 success"],
            },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
    expect(result.reason).toBe("First qualifying creation notification captured");
    expect(result.notification).not.toBeNull();
    expect(result.notification?.signature).toBe(VALID_SIG_A);
    expect(result.notification?.slot).toBe(305100200);
    expect(result.notification?.receivedAtMs).toBe(1_700_000_001_500);
    expect(result.notification?.logs).toEqual([
      "Program 675kPX9... invoke [1]",
      "initialize2 success",
    ]);
    expect(result.notification?.disclaimer).toContain("PROVISIONAL");

    // Transport closed cleanly
    expect(transport!.closeCalls).toHaveLength(1);
    expect(transport!.closeCalls[0]?.code).toBe(1000);

    // Observations
    expect(result.observations.subscriptionId).toBe(101);
    expect(result.observations.messagesReceivedCount).toBe(2);
    expect(result.observations.durationMs).toBe(1500);
    expect(result.observations.failedNotificationsCount).toBe(0);
    expect(result.observations.rejectedNotificationsCount).toBe(0);
    expect(result.observations.cleanupSettled).toBe(true);
    expect(result.observations.cleanupFailed).toBe(false);
  });

  it("TC-04: subscription ack timeout terminates within 5,000 ms if no ack arrives", async () => {
    const vEnv = new VirtualTimerEnvironment(1_700_000_000_000);
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();

    // Advance 4,999 ms -> still waiting
    vEnv.advanceTime(4999);
    expect(transport!.closeCalls).toHaveLength(0);

    // Advance past 5,000 ms ack deadline
    vEnv.advanceTime(2);
    const result = await watchPromise;

    expect(result.status).toBe("SUBSCRIBE_ACK_TIMEOUT");
    expect(result.reason).toContain("Subscription acknowledgement not received within 5000 ms");
    expect(result.notification).toBeNull();
    expect(transport!.closeCalls).toHaveLength(1);
  });

  it("TC-05: subscription rejection with provider error terminates with SUBSCRIBE_REJECTED", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();

    // Provider rejects subscription
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32600, message: "Subscription limit exceeded for account" },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("SUBSCRIBE_REJECTED");
    expect(result.reason).toContain("Subscription limit exceeded for account");
    expect(result.notification).toBeNull();
  });

  it("TC-06: malformed acknowledgement frames terminate fail-closed with MALFORMED_FRAME", async () => {
    const testCases = [
      { name: "invalid json", raw: "NOT_VALID_JSON" },
      { name: "not an object", raw: "[1, 2, 3]" },
      { name: "wrong jsonrpc version", raw: JSON.stringify({ jsonrpc: "1.0", id: 1, result: 1 }) },
      {
        name: "mismatched request id",
        raw: JSON.stringify({ jsonrpc: "2.0", id: 999, result: 1 }),
      },
      {
        name: "result not positive safe integer",
        raw: JSON.stringify({ jsonrpc: "2.0", id: 1, result: -5 }),
      },
      {
        name: "result string instead of number",
        raw: JSON.stringify({ jsonrpc: "2.0", id: 1, result: "42" }),
      },
    ];

    for (const tc of testCases) {
      const vEnv = new VirtualTimerEnvironment();
      let transport: MockKeepaliveTransport;

      const watch = new BoundedAmmV4CreationWatch({
        wssUrl: "wss://api.mainnet-beta.solana.com",
        clock: vEnv.clock,
        timers: vEnv.getTimers(),
        transportFactory: () => {
          transport = new MockKeepaliveTransport();
          return transport;
        },
      });

      const watchPromise = watch.start();
      transport!.emitOpen();
      transport!.emitMessage(tc.raw);

      const result = await watchPromise;
      expect(result.status, `Failed for case: ${tc.name}`).toBe("MALFORMED_FRAME");
      expect(result.notification).toBeNull();
    }
  });

  it("TC-07: notification with wrong subscription ID is rejected and counted without terminating", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 77 }));

    // Unsolicited notification for subscription 999
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 999,
          result: {
            context: { slot: 100 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    expect(transport!.closeCalls).toHaveLength(0);

    // Matching notification arrives and captures
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 77,
          result: {
            context: { slot: 101 },
            value: { signature: VALID_SIG_B, err: null, logs: [] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
    expect(result.notification?.signature).toBe(VALID_SIG_B);
    expect(result.observations.rejectedNotificationsCount).toBe(1);
  });

  it("TC-08: requires explicit successful transaction status (err === null); absent or non-null err does not qualify", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 55 }));

    // 1. Missing `err` property entirely -> does NOT qualify
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 55,
          result: {
            context: { slot: 298 },
            value: {
              signature: VALID_SIG_A,
              logs: ["invoke [1]"],
            },
          },
        },
      }),
    );
    expect(transport!.closeCalls).toHaveLength(0);

    // 2. `err: undefined` -> does NOT qualify
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 55,
          result: {
            context: { slot: 299 },
            value: {
              signature: VALID_SIG_A,
              err: undefined,
              logs: ["invoke [1]"],
            },
          },
        },
      }),
    );
    expect(transport!.closeCalls).toHaveLength(0);

    // 3. Failed on-chain transaction (err is an object) -> does NOT qualify
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 55,
          result: {
            context: { slot: 300 },
            value: {
              signature: VALID_SIG_A,
              err: { InstructionError: [0, { Custom: 1 }] },
              logs: ["Program 675k... failed"],
            },
          },
        },
      }),
    );
    expect(transport!.closeCalls).toHaveLength(0);

    // 4. Subsequent successful transaction (err === null) captures
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 55,
          result: {
            context: { slot: 301 },
            value: { signature: VALID_SIG_B, err: null, logs: ["success"] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
    expect(result.notification?.signature).toBe(VALID_SIG_B);
    expect(result.observations.failedNotificationsCount).toBe(3);
  });

  it("TC-09: notification with invalid signature or slot is recorded as rejected", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // 1. Invalid slot (0)
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 0 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    // 2. Invalid base58 signature
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 100 },
            value: { signature: "NOT_A_VALID_SOLANA_SIG", err: null, logs: [] },
          },
        },
      }),
    );

    // 3. Valid notification arrives
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 101 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
    expect(result.observations.rejectedNotificationsCount).toBe(2);
  });

  it("TC-10: keepalive ping/pong matches accurately with payload verification", async () => {
    const vEnv = new VirtualTimerEnvironment(1_700_000_000_000);
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Advance 20 s -> first client ping is sent
    vEnv.advanceTime(20_000);
    expect(transport!.sentPings).toHaveLength(1);
    expect(transport!.sentPings[0]!.toString("utf8")).toBe("topg-watch-1");

    // Pong arrives with matching payload
    vEnv.advanceTime(2_000);
    transport!.emitPong(transport!.sentPings[0]);

    // Advance another 18 s (total 40 s from start) -> second client ping
    vEnv.advanceTime(18_000);
    expect(transport!.sentPings).toHaveLength(2);
    expect(transport!.sentPings[1]!.toString("utf8")).toBe("topg-watch-2");

    // Second pong arrives with matching payload
    vEnv.advanceTime(1_000);
    transport!.emitPong(transport!.sentPings[1]);

    // Finally notification arrives
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 123 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
    expect(result.observations.clientPingsSentCount).toBe(2);
    expect(result.observations.matchedPongsCount).toBe(2);
    expect(result.observations.pongsReceivedCount).toBe(2);
  });

  it("TC-10-R: pong matching reproduction: wrong payload does not clear deadline and causes KEEPALIVE_TIMEOUT", async () => {
    const vEnv = new VirtualTimerEnvironment(1_700_000_000_000);
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Advance 20 s -> ping 1 sent
    vEnv.advanceTime(20_000);
    expect(transport!.sentPings).toHaveLength(1);

    // Mismatched pong payload arrives at 22 s
    vEnv.advanceTime(2_000);
    transport!.emitPong(Buffer.from("WRONG_PAYLOAD"));

    // Advance past 30 s deadline (ping at 20s + 10s timeout = 30s)
    vEnv.advanceTime(9_000); // at 31 s

    // Attempt to deliver qualifying notification at 35 s
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 999 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("KEEPALIVE_TIMEOUT");
    expect(result.reason).toContain("First unmatched pong deadline expired");
    expect(result.notification).toBeNull();
    expect(result.observations.matchedPongsCount).toBe(0);
  });

  it("TC-10-S: synchronous mock replies match pong payload correctly without race condition", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport({
          synchronousPongPayload: null, // echoes exact ping payload synchronously
        });
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Advance 20s -> ping triggers synchronous pong reply
    vEnv.advanceTime(20_000);
    expect(transport!.sentPings).toHaveLength(1);

    // Notification arrives
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 100 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
    expect(result.observations.matchedPongsCount).toBe(1);
  });

  it("TC-10-U: unsupported ping capability terminates with TRANSPORT_ERROR", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport({
          supportsPing: false,
        });
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Advance 20s -> ping attempt detects missing ping capability
    vEnv.advanceTime(20_000);

    const result = await watchPromise;
    expect(result.status).toBe("TRANSPORT_ERROR");
    expect(result.reason).toContain("Transport does not support keepalive ping capability");
  });

  it("TC-11: unmatched pong deadline stops watch with KEEPALIVE_TIMEOUT (zero reconnects)", async () => {
    const vEnv = new VirtualTimerEnvironment(1_700_000_000_000);
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Ping sent at 20 s
    vEnv.advanceTime(20_000);
    expect(transport!.sentPings).toHaveLength(1);

    // Advance past 10 s pong timeout (total 30 s from start) -> deadline expires
    vEnv.advanceTime(10_001);

    const result = await watchPromise;
    expect(result.status).toBe("KEEPALIVE_TIMEOUT");
    expect(result.reason).toContain("First unmatched pong deadline expired");
    expect(result.notification).toBeNull();
    expect(result.observations.matchedPongsCount).toBe(0);
  });

  it("TC-12: exceeding max client pings (45) terminates with CLIENT_PING_LIMIT_EXCEEDED", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      limits: { maxClientPings: 3 },
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Ping 1
    vEnv.advanceTime(20_000);
    transport!.emitPong(transport!.sentPings[0]);
    // Ping 2
    vEnv.advanceTime(20_000);
    transport!.emitPong(transport!.sentPings[1]);
    // Ping 3
    vEnv.advanceTime(20_000);
    transport!.emitPong(transport!.sentPings[2]);

    // Ping 4 triggers limit
    vEnv.advanceTime(20_000);

    const result = await watchPromise;
    expect(result.status).toBe("CLIENT_PING_LIMIT_EXCEEDED");
    expect(result.observations.clientPingsSentCount).toBe(3);
  });

  it("TC-13: exceeding max incoming control frames (128) terminates with CONTROL_FRAME_LIMIT_EXCEEDED", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      limits: { maxIncomingControlFrames: 5 },
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Emit 6 server pings
    for (let i = 0; i < 6; i++) {
      transport!.emitServerPing();
    }

    const result = await watchPromise;
    expect(result.status).toBe("CONTROL_FRAME_LIMIT_EXCEEDED");
    expect(result.observations.incomingControlFramesCount).toBe(6);
  });

  it("TC-14: exceeding max incoming application messages (100) terminates with MESSAGE_LIMIT_EXCEEDED", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      limits: { maxIncomingMessages: 3 },
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    // Message 1 (ack)
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));
    // Message 2
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", method: "other" }));
    // Message 3
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", method: "other" }));
    // Message 4 -> triggers limit
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", method: "other" }));

    const result = await watchPromise;
    expect(result.status).toBe("MESSAGE_LIMIT_EXCEEDED");
    expect(result.observations.messagesReceivedCount).toBe(4);
  });

  it("TC-15: exceeding max payload byte ceiling (1 MiB) terminates with PAYLOAD_BYTE_CEILING_EXCEEDED", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      limits: { maxPayloadBytes: 500 },
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Send a frame that exceeds 500 bytes
    const largeFrame = JSON.stringify({
      jsonrpc: "2.0",
      method: "logsNotification",
      params: { padding: "X".repeat(600) },
    });
    transport!.emitMessage(largeFrame);

    const result = await watchPromise;
    expect(result.status).toBe("PAYLOAD_BYTE_CEILING_EXCEEDED");
    expect(result.observations.payloadBytesReceived).toBeGreaterThan(500);
  });

  it("TC-16: 15-minute watch ceiling reached without creations exits with NO_QUALIFYING_NOTIFICATION_OBSERVED", async () => {
    const vEnv = new VirtualTimerEnvironment(1_700_000_000_000);
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Simulate 15 minutes (900,000 ms) in virtual time with keepalive cycles
    for (let i = 0; i < 44; i++) {
      vEnv.advanceTime(20_000);
      transport!.emitPong(transport!.sentPings[i]);
    }
    // Advance remaining time to 900,000 ms
    vEnv.advanceTime(20_000);

    const result = await watchPromise;
    expect(result.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(result.reason).toContain("no qualifying notification observed");
    expect(result.notification).toBeNull();
    expect(transport!.closeCalls).toHaveLength(1);
    expect(result.observations.durationMs).toBe(900_000);
  });

  it("TC-17: absolute deadline enforcement triggers on incoming message even if timer delayed", async () => {
    const vEnv = new VirtualTimerEnvironment(1_700_000_000_000);
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: {
        setTimeout: () => 123, // dummy timer that never fires
        clearTimeout: () => {},
      },
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Advance clock past 900,000 ms without firing timer
    vEnv.advanceTime(900_001);

    // Incoming message triggers deadline check
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 100 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
  });

  it("TC-18: operator cancellation via AbortSignal terminates with OPERATOR_CANCELLED", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;
    const controller = new AbortController();

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      abortSignal: controller.signal,
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();

    controller.abort();

    const result = await watchPromise;
    expect(result.status).toBe("OPERATOR_CANCELLED");
    expect(result.reason).toContain("Operator abort signal triggered");
    expect(transport!.closeCalls).toHaveLength(1);
  });

  it("TC-19: premature transport close and transport error terminate cleanly", async () => {
    // 1. Error
    {
      const vEnv = new VirtualTimerEnvironment();
      let transport: MockKeepaliveTransport;
      const watch = new BoundedAmmV4CreationWatch({
        wssUrl: "wss://api.mainnet-beta.solana.com",
        clock: vEnv.clock,
        timers: vEnv.getTimers(),
        transportFactory: () => {
          transport = new MockKeepaliveTransport();
          return transport;
        },
      });
      const promise = watch.start();
      transport!.emitError(new Error("ECONNRESET: connection reset by peer"));
      const result = await promise;
      expect(result.status).toBe("TRANSPORT_ERROR");
      expect(result.reason).toContain("ECONNRESET");
    }

    // 2. Close
    {
      const vEnv = new VirtualTimerEnvironment();
      let transport: MockKeepaliveTransport;
      const watch = new BoundedAmmV4CreationWatch({
        wssUrl: "wss://api.mainnet-beta.solana.com",
        clock: vEnv.clock,
        timers: vEnv.getTimers(),
        transportFactory: () => {
          transport = new MockKeepaliveTransport();
          return transport;
        },
      });
      const promise = watch.start();
      transport!.emitClose(1006, "Abnormal closure");
      const result = await promise;
      expect(result.status).toBe("TRANSPORT_CLOSED");
      expect(result.reason).toContain("1006");
    }
  });

  it("TC-20: late events after completion cannot mutate the result", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 100 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
    const originalMessagesCount = result.observations.messagesReceivedCount;
    const originalSignature = result.notification?.signature;

    // Inject late messages, pongs, pings, errors
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 200 },
            value: { signature: VALID_SIG_B, err: null, logs: [] },
          },
        },
      }),
    );
    transport!.emitPong();
    transport!.emitError(new Error("Late error"));

    expect(result.observations.messagesReceivedCount).toBe(originalMessagesCount);
    expect(result.notification?.signature).toBe(originalSignature);
  });

  it("TC-21: returned result, observations, and nested error arrays are deep-frozen and immutable", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Failed notification with nested InstructionError array and detail object
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 99 },
            value: {
              signature: VALID_SIG_A,
              err: {
                InstructionError: [0, "Custom"],
                Details: { nestedCode: 123 },
              },
              logs: ["fail"],
            },
          },
        },
      }),
    );

    // Qualifying notification captures
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 100 },
            value: { signature: VALID_SIG_A, err: null, logs: ["test"] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.notification)).toBe(true);
    expect(Object.isFrozen(result.observations)).toBe(true);
    expect(Object.isFrozen(result.observations.events)).toBe(true);
    expect(Object.isFrozen(result.observations.applicationFrames)).toBe(true);

    // Root immutability
    expect(() => {
      (result as unknown as { status: string }).status = "MUTATED";
    }).toThrow();

    // Deep immutability of nested error array in events
    const failedEvent = result.observations.events.find((e) => e.type === "NOTIFICATION_FAILED");
    expect(failedEvent).toBeDefined();
    const details = failedEvent!.details as {
      err: { InstructionError: unknown[]; Details: { nestedCode: number } };
    };

    expect(Object.isFrozen(details)).toBe(true);
    expect(Object.isFrozen(details.err)).toBe(true);
    expect(Object.isFrozen(details.err.InstructionError)).toBe(true);
    expect(Object.isFrozen(details.err.Details)).toBe(true);

    // Modifying nested error array throws in strict mode
    expect(() => {
      details.err.InstructionError.push("ILLEGAL_MUTATION");
    }).toThrow();

    expect(() => {
      (details.err.InstructionError as unknown as unknown[])[0] = 999;
    }).toThrow();

    expect(() => {
      details.err.Details.nestedCode = 999;
    }).toThrow();
  });

  it("TC-22: initializes reliably when socket is already open via getUnderlyingSocket().readyState === 1 without open event", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport({
          underlyingSocketReadyState: 1,
        });
        return transport;
      },
    });

    const watchPromise = watch.start();

    // Without emitting open, subscription should already be dispatched
    expect(transport!.sentMessages).toHaveLength(1);
    expect(JSON.parse(transport!.sentMessages[0]!).method).toBe("logsSubscribe");

    // Ack and notification complete normally
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 99 }));
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 99,
          result: {
            context: { slot: 12345 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
  });

  it("TC-23: retains accepted application frames completely without truncation, tracks byte accounting, and sanitizes WSS URL", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://user:supersecretpass@api.mainnet-beta.solana.com/?api-key=secretTokenKey12345",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();

    // Outgoing subscription frame is dispatched
    // Receive ack
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 10 }));

    // Send a 5,000-byte non-qualifying message (well within the default 1 MiB watch ceiling)
    const padding = "P".repeat(5000);
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 999, // wrong sub ID
          result: { padding },
        },
      }),
    );

    // Send qualifying notification
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 10,
          result: {
            context: { slot: 500 },
            value: { signature: VALID_SIG_A, err: null, logs: ["ok"] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");

    // Check application frames retention: every accepted frame is completely preserved
    const frames = result.observations.applicationFrames;
    expect(frames.length).toBe(4);

    // Frame 0: Outgoing subscription
    expect(frames[0]!.direction).toBe("OUTGOING");
    expect(frames[0]!.isComplete).toBe(true);
    expect(frames[0]!.payload).toContain("logsSubscribe");
    expect(frames[0]!.byteLength).toBeGreaterThan(0);

    // Frame 1: Incoming ack
    expect(frames[1]!.direction).toBe("INCOMING");
    expect(frames[1]!.isComplete).toBe(true);
    expect(frames[1]!.payload).toContain('"result":10');
    expect(frames[1]!.byteLength).toBeGreaterThan(0);

    // Frame 2: Incoming 5,000-byte message -> completely preserved without 4,096-byte truncation
    expect(frames[2]!.direction).toBe("INCOMING");
    expect(frames[2]!.isComplete).toBe(true);
    expect(frames[2]!.byteLength).toBeGreaterThan(5000);
    expect(frames[2]!.payload).not.toBeNull();
    expect(frames[2]!.payload!.length).toBeGreaterThan(5000);
    expect(() => JSON.parse(frames[2]!.payload!)).not.toThrow();

    // Frame 3: Incoming qualifying notification
    expect(frames[3]!.direction).toBe("INCOMING");
    expect(frames[3]!.isComplete).toBe(true);
    expect(frames[3]!.payload).toContain(VALID_SIG_A);

    // Verify WSS URL sanitization in event metadata
    const startedEvent = result.observations.events.find((e) => e.type === "WATCH_STARTED");
    expect(startedEvent).toBeDefined();
    const recordedUrl = String(startedEvent!.details?.wssUrl);
    expect(recordedUrl).toContain("[REDACTED]");
    expect(recordedUrl).not.toContain("supersecretpass");
    expect(recordedUrl).not.toContain("secretTokenKey12345");
  });

  it("TC-23-A: qualifying creation notification above 4,096 bytes retains complete frame and re-parses as valid JSON", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Construct a qualifying creation notification of ~6,249 bytes (50 detailed log entries)
    const logs50 = Array.from(
      { length: 50 },
      (_, i) =>
        `Program log: Instruction initialize2 step ${i} completed successfully with candidate account validation token swap path confirmed`,
    );

    const validLargeNotification = JSON.stringify({
      jsonrpc: "2.0",
      method: "logsNotification",
      params: {
        subscription: 1,
        result: {
          context: { slot: 305100999 },
          value: {
            signature: VALID_SIG_A,
            err: null,
            logs: logs50,
          },
        },
      },
    });

    const expectedByteLength = Buffer.byteLength(validLargeNotification, "utf8");
    expect(expectedByteLength).toBeGreaterThan(4096);
    expect(expectedByteLength).toBeGreaterThan(6000);

    transport!.emitMessage(validLargeNotification);

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
    expect(result.notification?.signature).toBe(VALID_SIG_A);

    // Check that the qualifying frame at index 2 is completely preserved without truncation
    const frames = result.observations.applicationFrames;
    expect(frames.length).toBe(3); // Frame 0: Outgoing sub, Frame 1: Ack, Frame 2: Qualifying notification
    const qualifyingFrame = frames[2]!;

    expect(qualifyingFrame.direction).toBe("INCOMING");
    expect(qualifyingFrame.isComplete).toBe(true);
    expect(qualifyingFrame.byteLength).toBe(expectedByteLength);
    expect(qualifyingFrame.payload).not.toBeNull();
    expect(qualifyingFrame.payload!.length).toBe(validLargeNotification.length);

    // Exact JSON re-parsing succeeds without SyntaxError
    const reparsed = JSON.parse(qualifyingFrame.payload!);
    expect(reparsed.method).toBe("logsNotification");
    expect(reparsed.params.result.value.signature).toBe(VALID_SIG_A);
    expect(reparsed.params.result.value.logs).toHaveLength(50);
  });

  it("TC-23-B: multibyte UTF-8 content maintains exact byte accounting and preserves complete characters", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Notification containing multibyte UTF-8 sequences (emoji, Greek, CJK, accents)
    const multibyteLog = "Initialisation de pool: «NeXusTrade™ 🚀» • 闪电 • 100% α-β-γ";
    const notificationJson = JSON.stringify({
      jsonrpc: "2.0",
      method: "logsNotification",
      params: {
        subscription: 1,
        result: {
          context: { slot: 200 },
          value: {
            signature: VALID_SIG_A,
            err: null,
            logs: [multibyteLog],
          },
        },
      },
    });

    const expectedByteLength = Buffer.byteLength(notificationJson, "utf8");
    // Verify that multibyte byte count is strictly greater than string character length
    expect(expectedByteLength).toBeGreaterThan(notificationJson.length);

    transport!.emitMessage(notificationJson);

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");

    const qualifyingFrame = result.observations.applicationFrames[2]!;
    expect(qualifyingFrame.isComplete).toBe(true);
    expect(qualifyingFrame.byteLength).toBe(expectedByteLength);
    expect(Buffer.byteLength(qualifyingFrame.payload!, "utf8")).toBe(expectedByteLength);

    // Re-parsed payload matches exact characters without corruption
    const reparsed = JSON.parse(qualifyingFrame.payload!);
    expect(reparsed.params.result.value.logs[0]).toBe(multibyteLog);
  });

  it("TC-23-C: exact payload reconstruction and JSON re-parsing across all accepted session frames", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 42 }));

    // Rejected notification (wrong sub ID)
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 999,
          result: { context: { slot: 1 }, value: { signature: VALID_SIG_B, err: null, logs: [] } },
        },
      }),
    );

    // Qualifying notification
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 42,
          result: {
            context: { slot: 100 },
            value: { signature: VALID_SIG_A, err: null, logs: ["done"] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");

    // Every accepted frame must re-parse cleanly as valid JSON
    for (const frame of result.observations.applicationFrames) {
      expect(frame.isComplete).toBe(true);
      expect(frame.payload).not.toBeNull();
      const parsed = JSON.parse(frame.payload!);
      expect(parsed).toBeTypeOf("object");
      expect(parsed).not.toBeNull();
    }
  });

  it("TC-23-D: an over-ceiling frame stops before payload decoding and retains metadata only", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      limits: { maxPayloadBytes: 2500 },
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Send an incoming frame of 4,000 bytes (Buffer), exceeding 2,500 ceiling
    const rawOversizedBuffer = Buffer.alloc(4000, 0x41); // 4,000 bytes of 'A'
    transport!.emitMessage(rawOversizedBuffer);

    const result = await watchPromise;
    expect(result.status).toBe("PAYLOAD_BYTE_CEILING_EXCEEDED");

    const frames = result.observations.applicationFrames;
    expect(frames.length).toBe(3); // Outgoing sub, Ack, Over-ceiling frame

    // Frame 0: Outgoing sub -> complete
    expect(frames[0]!.isComplete).toBe(true);
    expect(frames[0]!.payload).not.toBeNull();

    // Frame 1: Ack -> complete
    expect(frames[1]!.isComplete).toBe(true);
    expect(frames[1]!.payload).not.toBeNull();

    // Frame 2: Over-ceiling frame -> metadata only, payload is null
    const overflowFrame = frames[2]!;
    expect(overflowFrame.direction).toBe("INCOMING");
    expect(overflowFrame.isComplete).toBe(false);
    expect(overflowFrame.payload).toBeNull();
    expect(overflowFrame.overflow).toBe(true);
    expect(overflowFrame.overflowReason).toBe("PAYLOAD_BYTE_CEILING_EXCEEDED");
    expect(overflowFrame.byteLength).toBe(4000);
  });

  it("TC-23-E: no accepted capture whose required frame was omitted (supports beyond hardcoded 128 limit)", async () => {
    const vEnv = new VirtualTimerEnvironment();
    let transport: MockKeepaliveTransport;

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      limits: { maxIncomingMessages: 150 }, // configured above previous 128 hardcoded limit
      transportFactory: () => {
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });

    const watchPromise = watch.start();
    transport!.emitOpen();
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Send 130 non-matching notifications (wrong sub ID) -> messages 2 to 131
    for (let i = 0; i < 130; i++) {
      transport!.emitMessage(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "logsNotification",
          params: {
            subscription: 999,
            result: {
              context: { slot: i + 1 },
              value: { signature: VALID_SIG_B, err: null, logs: [] },
            },
          },
        }),
      );
    }

    // Message 132: valid qualifying creation notification
    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 300000 },
            value: { signature: VALID_SIG_A, err: null, logs: ["success"] },
          },
        },
      }),
    );

    const result = await watchPromise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");

    // All frames are preserved: 1 outgoing sub + 1 ack + 130 rejected + 1 qualifying = 133 frames
    const frames = result.observations.applicationFrames;
    expect(frames.length).toBe(133);

    // The qualifying creation notification is preserved at index 132 in full
    const qualifyingFrame = frames[132]!;
    expect(qualifyingFrame.isComplete).toBe(true);
    expect(qualifyingFrame.payload).not.toBeNull();
    expect(qualifyingFrame.payload).toContain(VALID_SIG_A);
    expect(qualifyingFrame.byteLength).toBe(Buffer.byteLength(qualifyingFrame.payload!, "utf8"));
  });

  it("TC-24: finishes bounded cleanup before resolving (immediate, delayed, forced, and close failure)", async () => {
    // 1. Immediate closure: transport close() synchronously sets readyState = 3
    {
      const vEnv = new VirtualTimerEnvironment();
      let transport: MockKeepaliveTransport;

      const watch = new BoundedAmmV4CreationWatch({
        wssUrl: "wss://api.mainnet-beta.solana.com",
        clock: vEnv.clock,
        timers: vEnv.getTimers(),
        transportFactory: () => {
          transport = new MockKeepaliveTransport({ autoCloseOnCloseCall: true });
          return transport;
        },
      });

      const promise = watch.start();
      transport!.emitOpen();
      transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));
      transport!.emitMessage(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "logsNotification",
          params: {
            subscription: 1,
            result: {
              context: { slot: 10 },
              value: { signature: VALID_SIG_A, err: null, logs: [] },
            },
          },
        }),
      );

      const res = await promise;
      expect(res.status).toBe("NOTIFICATION_CAPTURED");
      expect(res.observations.cleanupSettled).toBe(true);
      expect(res.observations.cleanupFailed).toBe(false);
      expect(vEnv.pendingTimerCount()).toBe(0);
    }

    // 2. Delayed closure: transport close() does not set readyState = 3 until emitClose fires later
    {
      const vEnv = new VirtualTimerEnvironment();
      let transport: MockKeepaliveTransport;

      const watch = new BoundedAmmV4CreationWatch({
        wssUrl: "wss://api.mainnet-beta.solana.com",
        clock: vEnv.clock,
        timers: vEnv.getTimers(),
        transportFactory: () => {
          transport = new MockKeepaliveTransport({ autoCloseOnCloseCall: false });
          return transport;
        },
      });

      let resolved = false;
      const promise = watch.start().then((r) => {
        resolved = true;
        return r;
      });

      transport!.emitOpen();
      transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));
      transport!.emitMessage(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "logsNotification",
          params: {
            subscription: 1,
            result: {
              context: { slot: 10 },
              value: { signature: VALID_SIG_A, err: null, logs: [] },
            },
          },
        }),
      );

      // Not resolved yet because socket close has not settled
      expect(resolved).toBe(false);

      // 500 ms later, close event emits
      vEnv.advanceTime(500);
      transport!.emitClose(1000, "Clean close");

      const res = await promise;
      expect(resolved).toBe(true);
      expect(res.status).toBe("NOTIFICATION_CAPTURED");
      expect(res.observations.cleanupSettled).toBe(true);
      expect(res.observations.cleanupFailed).toBe(false);
      expect(vEnv.pendingTimerCount()).toBe(0);
    }

    // 3. Forced cleanup: transport never emits close; cleanup timer forces terminate()
    {
      const vEnv = new VirtualTimerEnvironment();
      let transport: MockKeepaliveTransport;

      const watch = new BoundedAmmV4CreationWatch({
        wssUrl: "wss://api.mainnet-beta.solana.com",
        clock: vEnv.clock,
        timers: vEnv.getTimers(),
        limits: { cleanupTimeoutMs: 5_000 },
        transportFactory: () => {
          transport = new MockKeepaliveTransport({ autoCloseOnCloseCall: false });
          return transport;
        },
      });

      let resolved = false;
      const promise = watch.start().then((r) => {
        resolved = true;
        return r;
      });

      transport!.emitOpen();
      transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));
      transport!.emitMessage(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "logsNotification",
          params: {
            subscription: 1,
            result: {
              context: { slot: 10 },
              value: { signature: VALID_SIG_A, err: null, logs: [] },
            },
          },
        }),
      );

      expect(resolved).toBe(false);

      // Advance 5,000 ms -> cleanup timer calls terminate() which sets readyState 3
      vEnv.advanceTime(5_000);

      const res = await promise;
      expect(resolved).toBe(true);
      expect(transport!.terminateCalled).toBe(true);
      expect(res.observations.cleanupSettled).toBe(true);
      expect(res.observations.cleanupFailed).toBe(false);
      expect(vEnv.pendingTimerCount()).toBe(0);
    }

    // 4. Close failure: close() throws and terminate() fails to close
    {
      const vEnv = new VirtualTimerEnvironment();
      let transport: MockKeepaliveTransport;

      const watch = new BoundedAmmV4CreationWatch({
        wssUrl: "wss://api.mainnet-beta.solana.com",
        clock: vEnv.clock,
        timers: vEnv.getTimers(),
        transportFactory: () => {
          transport = new MockKeepaliveTransport({
            throwOnClose: true,
            failToCloseOnTerminate: true,
          });
          return transport;
        },
      });

      const promise = watch.start();
      transport!.emitOpen();
      transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));
      transport!.emitMessage(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "logsNotification",
          params: {
            subscription: 1,
            result: {
              context: { slot: 10 },
              value: { signature: VALID_SIG_A, err: null, logs: [] },
            },
          },
        }),
      );

      const res = await promise;
      expect(res.observations.cleanupSettled).toBe(true);
      expect(res.observations.cleanupFailed).toBe(true);
      expect(res.observations.cleanupFailureReason).toContain("Transport close threw");
      expect(vEnv.pendingTimerCount()).toBe(0);
    }
  });

  it("TC-25: zero remaining owned timers/listeners and preserved notification receipt time across delayed cleanup", async () => {
    const vEnv = new VirtualTimerEnvironment(1_700_000_000_000);
    let transport: MockKeepaliveTransport;
    const controller = new AbortController();

    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      abortSignal: controller.signal,
      transportFactory: () => {
        transport = new MockKeepaliveTransport({ autoCloseOnCloseCall: false });
        return transport;
      },
    });

    const promise = watch.start();
    transport!.emitOpen();

    // Advance 1,000 ms to ack
    vEnv.advanceTime(1_000);
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }));

    // Advance 4,000 ms to notification (t = 5,000 ms total)
    vEnv.advanceTime(4_000);
    const notificationArrivalEpochMs = vEnv.clock();
    expect(notificationArrivalEpochMs).toBe(1_700_000_005_000);

    transport!.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 1,
          result: {
            context: { slot: 777 },
            value: { signature: VALID_SIG_A, err: null, logs: [] },
          },
        },
      }),
    );

    // Delay cleanup closure by another 2,000 ms (t = 7,000 ms total)
    vEnv.advanceTime(2_000);
    expect(vEnv.clock()).toBe(1_700_000_007_000);

    // Socket finally closes
    transport!.emitClose(1000, "Delayed close settled");

    const result = await promise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");

    // CRITICAL: notification.receivedAtMs must preserve original receipt time (5,000 ms), NOT cleanup completion time (7,000 ms)
    expect(result.notification?.receivedAtMs).toBe(1_700_000_005_000);
    expect(result.observations.endedAtMs).toBe(1_700_000_005_000);

    // Verify zero owned timers remain active
    expect(vEnv.pendingTimerCount()).toBe(0);
  });

  // -------------------------------------------------------------------------------------------
  // The reviewed four-hour limits (policy AMM_V4_WATCH_4H_V1), on a virtual clock
  // -------------------------------------------------------------------------------------------

  /** A watch on the four-hour limits; the ack arrives at +200 ms with subscription 4242. */
  function startFourHour(
    limits: Partial<typeof DEFAULT_CREATION_WATCH_LIMITS> = FOUR_HOUR_CREATION_WATCH_LIMITS,
  ) {
    const vEnv = new VirtualTimerEnvironment(1_700_000_000_000);
    let transport: MockKeepaliveTransport;
    let transportsOpened = 0;
    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: vEnv.clock,
      timers: vEnv.getTimers(),
      limits,
      transportFactory: () => {
        transportsOpened++;
        transport = new MockKeepaliveTransport();
        return transport;
      },
    });
    const promise = watch.start();
    transport!.emitOpen();
    vEnv.advanceTime(200);
    transport!.emitMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 4242 }));
    return { vEnv, transport: transport!, promise, transportsOpened: () => transportsOpened };
  }
  /**
   * Advance in 20 s steps while a further step stays before `untilMs` (elapsed since watch start),
   * answering every client ping right after it is sent; optionally a server ping every N ms.
   */
  function keepAlive(
    vEnv: VirtualTimerEnvironment,
    transport: MockKeepaliveTransport,
    untilMs: number,
    serverPingEveryMs = 0,
  ) {
    const start = 1_700_000_000_000;
    let answered = 0;
    let nextServerPing = serverPingEveryMs;
    while (vEnv.clock() - start + 20_000 < untilMs) {
      vEnv.advanceTime(20_000);
      for (; answered < transport.sentPings.length; answered++) {
        transport.emitPong(transport.sentPings[answered]);
      }
      while (serverPingEveryMs > 0 && nextServerPing <= vEnv.clock() - start) {
        transport.emitServerPing();
        nextServerPing += serverPingEveryMs;
      }
    }
  }

  it("TC-26: the four-hour limits scale duration, keepalive and control frames together and leave the rest unchanged", () => {
    expect(Object.isFrozen(FOUR_HOUR_CREATION_WATCH_LIMITS)).toBe(true);
    expect(FOUR_HOUR_CREATION_WATCH_LIMITS).toEqual({
      watchCeilingMs: 14_400_000,
      ackTimeoutMs: 5_000,
      pingIntervalMs: 20_000,
      pongTimeoutMs: 10_000,
      maxClientPings: 720,
      maxIncomingControlFrames: 2_048,
      maxIncomingMessages: 100,
      maxPayloadBytes: 1_048_576,
      cleanupTimeoutMs: 5_000,
    });
    // The original limits are untouched.
    expect(DEFAULT_CREATION_WATCH_LIMITS).toEqual({
      watchCeilingMs: 900_000,
      ackTimeoutMs: 5_000,
      pingIntervalMs: 20_000,
      pongTimeoutMs: 10_000,
      maxClientPings: 45,
      maxIncomingControlFrames: 128,
      maxIncomingMessages: 100,
      maxPayloadBytes: 1_048_576,
      cleanupTimeoutMs: 5_000,
    });
    // Each ceiling scales by the same factor (16) as the duration.
    const f =
      FOUR_HOUR_CREATION_WATCH_LIMITS.watchCeilingMs / DEFAULT_CREATION_WATCH_LIMITS.watchCeilingMs;
    expect(f).toBe(16);
    expect(FOUR_HOUR_CREATION_WATCH_LIMITS.maxClientPings).toBe(
      DEFAULT_CREATION_WATCH_LIMITS.maxClientPings * f,
    );
    expect(FOUR_HOUR_CREATION_WATCH_LIMITS.maxIncomingControlFrames).toBe(
      DEFAULT_CREATION_WATCH_LIMITS.maxIncomingControlFrames * f,
    );
    // One ping per interval fits the whole watch exactly.
    expect(FOUR_HOUR_CREATION_WATCH_LIMITS.maxClientPings).toBe(
      FOUR_HOUR_CREATION_WATCH_LIMITS.watchCeilingMs /
        FOUR_HOUR_CREATION_WATCH_LIMITS.pingIntervalMs,
    );
  });

  it("TC-27: a quiet four hours (virtual clock) ends at 14,400 s with 719 matched pongs and no notification", async () => {
    const { vEnv, transport, promise } = startFourHour();
    // A server ping every 30 s on top of the client keepalive (480 server pings in four hours).
    keepAlive(vEnv, transport, 14_400_000, 30_000);
    vEnv.advanceTime(14_400_000 - (vEnv.clock() - 1_700_000_000_000));
    const result = await promise;
    expect(result.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(result.notification).toBeNull();
    expect(result.observations.durationMs).toBe(14_400_000);
    expect(result.observations.clientPingsSentCount).toBe(719);
    expect(result.observations.matchedPongsCount).toBe(719);
    // 719 pongs and 479 server pings: well inside the 2,048 control-frame ceiling.
    expect(result.observations.incomingControlFramesCount).toBe(719 + 479);
    expect(result.observations.messagesReceivedCount).toBe(1);
    expect(transport.closeCalls).toHaveLength(1);
    expect(result.observations.cleanupSettled).toBe(true);
    expect(vEnv.pendingTimerCount()).toBe(0);
  });

  it("TC-28: a longer ceiling alone is not enough: the original ping limit stops the watch at 920 s", async () => {
    const { vEnv, transport, promise } = startFourHour({ watchCeilingMs: 14_400_000 });
    keepAlive(vEnv, transport, 920_000);
    vEnv.advanceTime(20_000);
    const result = await promise;
    expect(result.status).toBe("CLIENT_PING_LIMIT_EXCEEDED");
    expect(result.observations.clientPingsSentCount).toBe(45);
    expect(result.observations.durationMs).toBeGreaterThan(900_000);
    expect(result.observations.durationMs).toBeLessThanOrEqual(920_200);
  });

  it("TC-29: under the four-hour limits a qualifying notification near the deadline is captured", async () => {
    const { vEnv, transport, promise } = startFourHour();
    keepAlive(vEnv, transport, 14_399_000);
    // 14,399 s after watch start, one second before the ceiling.
    vEnv.advanceTime(14_399_000 - (vEnv.clock() - 1_700_000_000_000));
    transport.emitMessage(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "logsNotification",
        params: {
          subscription: 4242,
          result: {
            context: { slot: 405_000_000 },
            value: { signature: VALID_SIG_A, err: null, logs: ["initialize2 success"] },
          },
        },
      }),
    );
    const result = await promise;
    expect(result.status).toBe("NOTIFICATION_CAPTURED");
    expect(result.notification?.receivedAtMs).toBe(1_700_000_000_000 + 14_399_000);
    expect(result.observations.durationMs).toBe(14_399_000);
    expect(result.observations.clientPingsSentCount).toBe(719);
  });

  it("TC-30: under the four-hour limits a disconnect ends the watch once, with no reconnect", async () => {
    const { vEnv, transport, promise, transportsOpened } = startFourHour();
    keepAlive(vEnv, transport, 3 * 3_600_000);
    transport.emitClose(1006, "Abnormal closure");
    const result = await promise;
    expect(result.status).toBe("TRANSPORT_CLOSED");
    expect(result.notification).toBeNull();
    expect(result.observations.durationMs).toBeGreaterThan(3 * 3_600_000 - 20_000);
    expect(result.observations.durationMs).toBeLessThan(3 * 3_600_000);
    // One transport and one subscription request: nothing reopened or resubscribed.
    expect(transportsOpened()).toBe(1);
    expect(transport.sentMessages).toHaveLength(1);
    expect(vEnv.pendingTimerCount()).toBe(0);
  });

  it("TC-31: the four-hour control-frame ceiling (2,048) still terminates", async () => {
    const { transport, promise } = startFourHour();
    for (let i = 0; i < 2_049; i++) transport.emitServerPing();
    const result = await promise;
    expect(result.status).toBe("CONTROL_FRAME_LIMIT_EXCEEDED");
    expect(result.observations.incomingControlFramesCount).toBe(2_049);
  });

  // -------------------------------------------------------------------------------------------
  // One reconnect (policy AMM_V4_WATCH_4H_R1_V1), on a virtual clock. Every honest history is
  // also judged by the policy it ran under: it must pass that policy's history rules.
  // -------------------------------------------------------------------------------------------

  const T0 = 1_700_000_000_000;
  const CEILING = 14_400_000;
  const ackOf = (id: number, sub: number) => JSON.stringify({ jsonrpc: "2.0", id, result: sub });
  const ignoredMethod = JSON.stringify({ jsonrpc: "2.0", method: "slotNotification", params: {} });
  const creationOn = (sub: number, signature = VALID_SIG_A) =>
    JSON.stringify({
      jsonrpc: "2.0",
      method: "logsNotification",
      params: {
        subscription: sub,
        result: {
          context: { slot: 405_000_000 },
          value: { signature, err: null, logs: ["initialize2 success"] },
        },
      },
    });
  /** The history rules of the policy a run is labelled with (by default the one it ran under). */
  const historyUnder = (r: BoundedAmmV4CreationWatchResult, policy = WATCH_RUN_POLICY_4H_R1) =>
    watchHistoryPolicyViolations(JSON.parse(JSON.stringify(r)), policy);
  const discoveryUnderR1 = (r: BoundedAmmV4CreationWatchResult) =>
    validateWatchedDiscoveryEvidence(r, { watchPolicy: FOUR_HOUR_RECONNECT_REVIEWED_WATCH_POLICY });
  /** Advances to `elapsedMs` after watch start. */
  const at = (v: VirtualTimerEnvironment, elapsedMs: number) =>
    v.advanceTime(T0 + elapsedMs - v.clock());

  /**
   * A one-reconnect watch. Each transport answers its own pings at once unless told otherwise; a
   * factory result that is an Error is thrown. `overlapping` counts factory calls made while an
   * earlier transport was not closed (one active socket: always 0).
   */
  function startReconnect(
    o: {
      factory?: (call: number) => MockKeepaliveTransport | Error | undefined;
      abort?: AbortController;
      timers?: (v: VirtualTimerEnvironment) => BoundedWatchTimers;
      clock?: (v: VirtualTimerEnvironment) => () => number;
      /** An error the given connection's send throws (the frame is then not sent). */
      sendError?: (connection: number) => Error | undefined;
      /** The collector limits (default: the one-reconnect four-hour set). */
      limits?: BoundedAmmV4CreationWatchLimits;
    } = {},
  ) {
    const vEnv = new VirtualTimerEnvironment(T0);
    const transports: MockKeepaliveTransport[] = [];
    /** When the factory was actually called (the virtual time itself, not a watch clock read). */
    const factoryAt: number[] = [];
    /** When each send was actually made, on which connection, and whether it threw. */
    const sends: { connection: number; atMs: number; data: string; failed: boolean }[] = [];
    let calls = 0;
    let overlapping = 0;
    const watch = new BoundedAmmV4CreationWatch({
      wssUrl: "wss://api.mainnet-beta.solana.com",
      clock: o.clock ? o.clock(vEnv) : vEnv.clock,
      timers: o.timers ? o.timers(vEnv) : vEnv.getTimers(),
      limits: o.limits ?? FOUR_HOUR_RECONNECT_WATCH_LIMITS,
      ...(o.abort ? { abortSignal: o.abort.signal } : {}),
      transportFactory: () => {
        calls++;
        factoryAt.push(vEnv.clock());
        if (transports.some((t) => t.readyState !== 3)) overlapping++;
        const made =
          o.factory?.(calls) ?? new MockKeepaliveTransport({ synchronousPongPayload: null });
        if (made instanceof Error) throw made;
        const connection = calls;
        const send = made.send.bind(made);
        made.send = (data: string) => {
          const err = o.sendError?.(connection);
          sends.push({ connection, atMs: vEnv.clock(), data, failed: err !== undefined });
          if (err !== undefined) throw err;
          send(data);
        };
        transports.push(made);
        return made;
      },
    });
    const promise = watch.start();
    return {
      vEnv,
      transports,
      promise,
      factoryAt,
      sends,
      calls: () => calls,
      overlapping: () => overlapping,
    };
  }
  type ReconnectRun = ReturnType<typeof startReconnect>;

  /** Watch 04's first connection (ack +384 ms, 19 answered pings), lost with 1001 at +399,855 ms. */
  function loseFirstLikeWatch04(o?: Parameters<typeof startReconnect>[0]) {
    const w = startReconnect(o);
    const t1 = w.transports[0]!;
    t1.emitOpen();
    at(w.vEnv, 384);
    t1.emitMessage(ackOf(1, 4242));
    at(w.vEnv, 399_855);
    t1.emitClose(1001, "");
    return { ...w, t1 };
  }
  /** The reconnect: attempt 1,000 ms after the loss, open 120 ms later, acknowledged 180 ms later. */
  function reconnectAndAck(w: ReconnectRun, sub = 4242, lostAtMs = 399_855) {
    at(w.vEnv, lostAtMs + 1_000);
    const t2 = w.transports[1]!;
    w.vEnv.advanceTime(120);
    t2.emitOpen();
    w.vEnv.advanceTime(180);
    t2.emitMessage(ackOf(2, sub));
    return t2;
  }

  it("RC-00: the one-reconnect limits are the four-hour limits plus one reconnect after 1,000 ms; any other reconnect setting is refused", () => {
    expect(Object.isFrozen(FOUR_HOUR_RECONNECT_WATCH_LIMITS)).toBe(true);
    expect(FOUR_HOUR_RECONNECT_WATCH_LIMITS).toEqual({
      ...FOUR_HOUR_CREATION_WATCH_LIMITS,
      maxReconnects: 1,
      reconnectDelayMs: 1_000,
    });
    // The earlier sets state no reconnect at all (their plans and records stay byte-identical).
    expect("maxReconnects" in FOUR_HOUR_CREATION_WATCH_LIMITS).toBe(false);
    expect("maxReconnects" in DEFAULT_CREATION_WATCH_LIMITS).toBe(false);
    for (const limits of [
      { ...FOUR_HOUR_CREATION_WATCH_LIMITS, maxReconnects: 2, reconnectDelayMs: 1_000 },
      { ...FOUR_HOUR_CREATION_WATCH_LIMITS, maxReconnects: -1 },
      { ...FOUR_HOUR_CREATION_WATCH_LIMITS, maxReconnects: Number.NaN },
      { ...FOUR_HOUR_CREATION_WATCH_LIMITS, maxReconnects: 1 },
      { ...FOUR_HOUR_CREATION_WATCH_LIMITS, maxReconnects: 1, reconnectDelayMs: 0 },
      { ...FOUR_HOUR_CREATION_WATCH_LIMITS, maxReconnects: 1, reconnectDelayMs: 1.5 },
      { ...FOUR_HOUR_CREATION_WATCH_LIMITS, reconnectDelayMs: 1_000 },
      { ...FOUR_HOUR_CREATION_WATCH_LIMITS, maxReconnects: 0, reconnectDelayMs: 1_000 },
    ]) {
      expect(
        () =>
          new BoundedAmmV4CreationWatch({
            wssUrl: "wss://valid.url",
            transportFactory: () => new MockKeepaliveTransport(),
            limits,
          }),
        JSON.stringify(limits),
      ).toThrow("[WATCH_CONFIG_INVALID]");
    }
  });

  it("RC-01: Watch 04's close (1001 at +399,855 ms) reconnects once after 1,000 ms with request id 2 and runs to the original deadline", async () => {
    const w = loseFirstLikeWatch04();
    const { vEnv, t1 } = w;
    // Nothing reopens during the fixed delay; the lost socket is closed before the next call.
    vEnv.advanceTime(999);
    expect(w.calls()).toBe(1);
    vEnv.advanceTime(1);
    expect(w.calls()).toBe(2);
    expect(w.overlapping()).toBe(0);
    const t2 = w.transports[1]!;
    // Nothing is sent before the replacement opens.
    expect(t2.sentMessages).toEqual([]);
    vEnv.advanceTime(120);
    t2.emitOpen();
    expect(t2.sentMessages).toEqual([reviewedSubscriptionPayload(2)]);
    expect(JSON.parse(t2.sentMessages[0]!)).toEqual({
      jsonrpc: "2.0",
      id: 2,
      method: "logsSubscribe",
      params: [{ mentions: [DEFAULT_WATCH_FEE_DESTINATION] }, { commitment: "confirmed" }],
    });
    vEnv.advanceTime(180);
    // The provider reuses the lost connection's numeric subscription id.
    t2.emitMessage(ackOf(2, 4242));
    at(vEnv, CEILING);
    const r = await w.promise;
    expect(r.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(r.reason).toBe(
      "Watch duration ceiling reached (14400000 ms) with no qualifying notification observed",
    );
    const o = r.observations;
    expect(o.durationMs).toBe(CEILING);
    expect(o.subscriptionId).toBe(4242);
    expect(o.reconnectsUsed).toBe(1);
    expect(o.connections).toEqual([
      {
        index: 1,
        attemptedAtMs: T0,
        ackDeadlineAtMs: T0 + 5_000,
        requestId: 1,
        openedAtMs: T0,
        subscribeDispatchedAtMs: T0,
        acknowledgedAtMs: T0 + 384,
        subscriptionId: 4242,
        endedAtMs: T0 + 399_855,
        endedBy: "PEER_CLOSE",
        closeCode: 1001,
        closeReason: null,
      },
      {
        index: 2,
        attemptedAtMs: T0 + 400_855,
        ackDeadlineAtMs: T0 + 405_855,
        requestId: 2,
        openedAtMs: T0 + 400_975,
        subscribeDispatchedAtMs: T0 + 400_975,
        acknowledgedAtMs: T0 + 401_155,
        subscriptionId: 4242,
        endedAtMs: T0 + CEILING,
        endedBy: "WATCH_TERMINATED",
        closeCode: null,
        closeReason: null,
      },
    ]);
    expect(o.disconnectedIntervals).toEqual([
      { fromMs: T0 + 399_855, toMs: T0 + 401_155, durationMs: 1_300, endedBy: "REACKNOWLEDGED" },
    ]);
    // Subscribed for the whole watch except before the first acknowledgement and the gap.
    expect(o.subscribedMs).toBe(CEILING - 384 - 1_300);
    expect(o.staleTransportEventsIgnored).toBe(0);
    // Keepalive restarts on the new connection; counters stay cumulative (19 + 699 pings).
    expect(o.clientPingsSentCount).toBe(19 + 699);
    expect(o.matchedPongsCount).toBe(718);
    expect(o.messagesReceivedCount).toBe(2);
    expect(o.applicationFrames.map((f) => [f.direction, f.connection])).toEqual([
      ["OUTGOING", 1],
      ["INCOMING", 1],
      ["OUTGOING", 2],
      ["INCOMING", 2],
    ]);
    const types = o.events.map((e) => e.type);
    expect(types.filter((t) => t === "CONNECTION_ATTEMPT")).toHaveLength(2);
    expect(types.filter((t) => t === "TRANSPORT_LOST")).toHaveLength(1);
    expect(types).not.toContain("PING_ABANDONED");
    expect(o.events.find((e) => e.type === "TRANSPORT_LOST")?.details).toEqual({
      connection: 1,
      code: 1001,
      reason: null,
      subscriptionId: 4242,
      sinceAckMs: 399_855 - 384,
    });
    expect(o.events.find((e) => e.type === "RECONNECT_SCHEDULED")?.details).toEqual({
      connection: 2,
      delayMs: 1_000,
      reconnectsUsed: 1,
    });
    // The peer closed the lost socket; the watch closes only the current one.
    expect(t1.closeCalls).toHaveLength(0);
    expect(t2.closeCalls).toHaveLength(1);
    expect(vEnv.pendingTimerCount()).toBe(0);
    expect(historyUnder(r)).toEqual([]);
    // The same history cannot pass as the single-connection four-hour policy.
    expect(historyUnder(r, WATCH_RUN_POLICY_4H)).toContain("RECONNECT_NOT_IN_POLICY");
  });

  it("RC-02: after the reconnect a notification is bound to the new acknowledgement (reused or new id) and captured once", async () => {
    // A reused id: captured on connection 2.
    const a = loseFirstLikeWatch04();
    const a2 = reconnectAndAck(a);
    a.vEnv.advanceTime(10_000);
    a2.emitMessage(creationOn(4242));
    const ra = await a.promise;
    expect(ra.status).toBe("NOTIFICATION_CAPTURED");
    expect(ra.observations.subscriptionId).toBe(4242);
    expect(ra.notification?.receivedAtMs).toBe(T0 + 411_155);
    expect(ra.observations.applicationFrames.at(-1)?.connection).toBe(2);
    expect(historyUnder(ra)).toEqual([]);
    expect(discoveryUnderR1(ra)).toMatchObject({
      ok: true,
      discovery: { subscriptionId: 4242, signature: VALID_SIG_A },
    });

    // A new id: the old id is now a wrong subscription on connection 2 (rejected and counted).
    const b = loseFirstLikeWatch04();
    const b2 = reconnectAndAck(b, 777);
    b.vEnv.advanceTime(1_000);
    b2.emitMessage(creationOn(4242, VALID_SIG_B));
    b.vEnv.advanceTime(1_000);
    b2.emitMessage(creationOn(777));
    const rb = await b.promise;
    expect(rb.status).toBe("NOTIFICATION_CAPTURED");
    expect(rb.notification?.signature).toBe(VALID_SIG_A);
    expect(rb.observations.subscriptionId).toBe(777);
    expect(rb.observations.rejectedNotificationsCount).toBe(1);
    expect(rb.observations.events.find((e) => e.type === "NOTIFICATION_REJECTED")?.details).toEqual(
      { reason: "WRONG_SUBSCRIPTION_ID", expected: 777, received: 4242 },
    );
    expect(historyUnder(rb)).toEqual([]);
    expect(discoveryUnderR1(rb)).toMatchObject({ ok: true, discovery: { subscriptionId: 777 } });
  });

  it("RC-03: a second close, a close before the acknowledgement and a close before open are terminal", async () => {
    // A second close.
    const a = loseFirstLikeWatch04();
    const a2 = reconnectAndAck(a);
    a.vEnv.advanceTime(3_600_000);
    a2.emitClose(1006, "Abnormal closure");
    const ra = await a.promise;
    expect(ra.status).toBe("TRANSPORT_CLOSED");
    expect(ra.reason).toBe(
      "Transport closed prematurely (code: 1006, reason: Abnormal closure); connection 2 lost, no further reconnect",
    );
    a.vEnv.advanceTime(60_000);
    expect(a.calls()).toBe(2);
    expect(ra.observations.subscriptionId).toBe(4242);
    expect(ra.observations.connections?.[1]).toMatchObject({
      endedBy: "PEER_CLOSE",
      closeCode: 1006,
      closeReason: "Abnormal closure",
    });
    expect(ra.observations.disconnectedIntervals).toHaveLength(1);
    expect(
      ra.observations.events.filter((e) => e.type === "TRANSPORT_LOST").map((e) => e.details),
    ).toEqual([
      { connection: 1, code: 1001, reason: null, subscriptionId: 4242, sinceAckMs: 399_471 },
      {
        connection: 2,
        code: 1006,
        reason: "Abnormal closure",
        subscriptionId: 4242,
        sinceAckMs: 3_600_000,
      },
    ]);
    expect(a.vEnv.pendingTimerCount()).toBe(0);
    expect(historyUnder(ra)).toEqual([]);

    // A close reason over 123 bytes is recorded cut at a character edge (never split).
    const long = loseFirstLikeWatch04();
    const long2 = reconnectAndAck(long);
    long2.emitClose(4000, "é".repeat(100));
    const rl = await long.promise;
    const lostReason = rl.observations.connections?.[1]?.closeReason ?? "";
    expect(Buffer.byteLength(lostReason)).toBe(122);
    expect(lostReason).toBe("é".repeat(61));
    expect(historyUnder(rl)).toEqual([]);

    // The first connection closes after dispatching but before its acknowledgement.
    const b = startReconnect();
    b.transports[0]!.emitOpen();
    b.vEnv.advanceTime(2_000);
    b.transports[0]!.emitClose(1006, "");
    const rb = await b.promise;
    expect(rb.status).toBe("TRANSPORT_CLOSED");
    expect(rb.reason).toBe(
      "Transport closed prematurely (code: 1006); closed before its subscription was acknowledged, no reconnect",
    );
    expect(b.calls()).toBe(1);
    expect(rb.observations.reconnectsUsed).toBe(0);
    expect(rb.observations.disconnectedIntervals).toEqual([]);
    expect(historyUnder(rb)).toEqual([]);

    // The replacement closes before it ever opens: no subscribe frame on it, terminal.
    const c = loseFirstLikeWatch04();
    at(c.vEnv, 399_855 + 1_500);
    c.transports[1]!.emitClose(1006, "");
    const rc = await c.promise;
    expect(rc.status).toBe("TRANSPORT_CLOSED");
    expect(rc.reason).toBe(
      "Transport closed prematurely (code: 1006); connection 2 lost, no further reconnect",
    );
    expect(c.transports[1]!.sentMessages).toEqual([]);
    expect(rc.observations.connections?.[1]).toMatchObject({
      openedAtMs: null,
      subscribeDispatchedAtMs: null,
      acknowledgedAtMs: null,
      endedBy: "PEER_CLOSE",
    });
    expect(rc.observations.subscriptionId).toBeNull();
    expect(rc.observations.disconnectedIntervals).toEqual([
      { fromMs: T0 + 399_855, toMs: T0 + 401_355, durationMs: 1_500, endedBy: "WATCH_ENDED" },
    ]);
    expect(rc.observations.applicationFrames.filter((f) => f.connection === 2)).toEqual([]);
    expect(historyUnder(rc)).toEqual([]);
  });

  it("RC-04: errors, keepalive timeouts and a throwing factory are terminal, before and after the reconnect", async () => {
    // An error on the acknowledged first connection.
    const a = startReconnect();
    a.transports[0]!.emitOpen();
    a.vEnv.advanceTime(300);
    a.transports[0]!.emitMessage(ackOf(1, 4242));
    a.vEnv.advanceTime(60_000);
    a.transports[0]!.emitError(new Error("ECONNRESET"));
    const ra = await a.promise;
    expect(ra.status).toBe("TRANSPORT_ERROR");
    a.vEnv.advanceTime(10_000);
    expect(a.calls()).toBe(1);
    expect(ra.observations.reconnectsUsed).toBe(0);
    expect(historyUnder(ra)).toEqual([]);

    // A keepalive timeout on the first connection.
    const b = startReconnect();
    const b1 = b.transports[0]!;
    b1.emitOpen();
    b.vEnv.advanceTime(300);
    b1.emitMessage(ackOf(1, 4242));
    delete b1.synchronousPongPayload; // stops answering: ping at 20 s, deadline 30 s
    b.vEnv.advanceTime(30_000);
    const rb = await b.promise;
    expect(rb.status).toBe("KEEPALIVE_TIMEOUT");
    expect(rb.reason).toBe(
      "First unmatched pong deadline expired (10000 ms); a keepalive timeout never reconnects",
    );
    expect(b.calls()).toBe(1);
    expect(historyUnder(rb)).toEqual([]);

    // An error on the replacement before its acknowledgement.
    const c = loseFirstLikeWatch04();
    at(c.vEnv, 399_855 + 1_100);
    c.transports[1]!.emitOpen();
    c.transports[1]!.emitError(new Error("socket hang up"));
    const rc = await c.promise;
    expect(rc.status).toBe("TRANSPORT_ERROR");
    expect(c.calls()).toBe(2);
    expect(historyUnder(rc)).toEqual([]);

    // A keepalive timeout on the replacement.
    const d = loseFirstLikeWatch04();
    const d2 = reconnectAndAck(d);
    delete d2.synchronousPongPayload;
    d.vEnv.advanceTime(30_000);
    const rd = await d.promise;
    expect(rd.status).toBe("KEEPALIVE_TIMEOUT");
    expect(d.calls()).toBe(2);
    expect(historyUnder(rd)).toEqual([]);

    // The factory throws on the reconnect: the attempt was sealed first.
    const e = loseFirstLikeWatch04({
      factory: (call) => (call === 2 ? new Error("dns failure") : undefined),
    });
    e.vEnv.advanceTime(1_000);
    const re = await e.promise;
    expect(re.status).toBe("TRANSPORT_ERROR");
    expect(re.reason).toBe("Transport factory threw on instantiation (connection 2): dns failure");
    expect(e.calls()).toBe(2);
    expect(
      re.observations.events
        .filter((ev) => ev.type === "CONNECTION_ATTEMPT")
        .map((ev) => ev.details),
    ).toEqual([
      { connection: 1, requestId: 1, ackDeadlineAtMs: T0 + 5_000 },
      { connection: 2, requestId: 2, ackDeadlineAtMs: T0 + 405_855 },
    ]);
    expect(re.observations.connections?.[1]).toMatchObject({
      attemptedAtMs: T0 + 400_855,
      openedAtMs: null,
      endedAtMs: T0 + 400_855,
      endedBy: "WATCH_TERMINATED",
    });
    expect(re.observations.disconnectedIntervals).toEqual([
      { fromMs: T0 + 399_855, toMs: T0 + 400_855, durationMs: 1_000, endedBy: "WATCH_ENDED" },
    ]);
    expect(e.vEnv.pendingTimerCount()).toBe(0);
    expect(historyUnder(re)).toEqual([]);

    // The factory throws on the first attempt: the reason is unchanged; one attempt is sealed.
    const f = startReconnect({ factory: () => new Error("boom") });
    const rf = await f.promise;
    expect(rf.status).toBe("TRANSPORT_ERROR");
    expect(rf.reason).toBe("Transport factory threw on instantiation: boom");
    expect(rf.observations.events.map((ev) => ev.type).slice(0, 3)).toEqual([
      "WATCH_STARTED",
      "CONNECTION_ATTEMPT",
      "WATCH_TERMINATED",
    ]);
    expect(historyUnder(rf)).toEqual([]);
  });

  it("RC-05: the replacement's pre-acknowledgement traffic is judged like the first connection's", async () => {
    // A server ping and an unsolicited pong before the acknowledgement are survivable.
    const a = loseFirstLikeWatch04();
    at(a.vEnv, 399_855 + 1_120);
    const a2 = a.transports[1]!;
    a2.emitOpen();
    a2.emitServerPing();
    a2.emitPong(Buffer.from("unsolicited"));
    a.vEnv.advanceTime(100);
    a2.emitMessage(ackOf(2, 9));
    at(a.vEnv, CEILING);
    const ra = await a.promise;
    expect(ra.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(ra.observations.serverPingsReceivedCount).toBe(1);
    expect(ra.observations.subscriptionId).toBe(9);
    expect(historyUnder(ra)).toEqual([]);

    // An RPC rejection of request 2.
    const b = loseFirstLikeWatch04();
    at(b.vEnv, 399_855 + 1_120);
    b.transports[1]!.emitOpen();
    b.vEnv.advanceTime(50);
    b.transports[1]!.emitMessage(
      JSON.stringify({ jsonrpc: "2.0", id: 2, error: { code: -32602, message: "Invalid params" } }),
    );
    const rb = await b.promise;
    expect(rb.status).toBe("SUBSCRIBE_REJECTED");
    expect(rb.observations.subscriptionId).toBeNull();
    expect(rb.observations.connections?.[1]).toMatchObject({
      acknowledgedAtMs: null,
      endedBy: "WATCH_TERMINATED",
    });
    expect(historyUnder(rb)).toEqual([]);

    // An acknowledgement of request 1 on connection 2 is a wrong id.
    const c = loseFirstLikeWatch04();
    at(c.vEnv, 399_855 + 1_120);
    c.transports[1]!.emitOpen();
    c.transports[1]!.emitMessage(ackOf(1, 4242));
    const rc = await c.promise;
    expect(rc.status).toBe("MALFORMED_FRAME");
    expect(rc.reason).toBe("Acknowledgement id mismatch (expected 2, got 1)");
    expect(historyUnder(rc)).toEqual([]);

    // No acknowledgement within 5,000 ms of the attempt (not of the open).
    const d = loseFirstLikeWatch04();
    at(d.vEnv, 399_855 + 4_000);
    d.transports[1]!.emitOpen();
    d.vEnv.advanceTime(1_999);
    expect(d.transports[1]!.closeCalls).toHaveLength(0);
    d.vEnv.advanceTime(1);
    const rd = await d.promise;
    expect(rd.status).toBe("SUBSCRIBE_ACK_TIMEOUT");
    expect(rd.reason).toBe(
      "Subscription acknowledgement for connection 2 not received within 5000 ms deadline",
    );
    expect(rd.observations.durationMs).toBe(400_855 + 5_000);
    expect(historyUnder(rd)).toEqual([]);
  });

  it("RC-06: a ping outstanding at the first close is abandoned with its socket (never a timeout, never matched)", async () => {
    const w = startReconnect();
    const t1 = w.transports[0]!;
    t1.emitOpen();
    w.vEnv.advanceTime(384);
    t1.emitMessage(ackOf(1, 4242));
    at(w.vEnv, 380_000); // 19 pings answered
    delete t1.synchronousPongPayload;
    at(w.vEnv, 400_000); // ping 20 sent, unanswered (its deadline is 410 s)
    expect(t1.sentPings).toHaveLength(20);
    at(w.vEnv, 405_000);
    t1.emitClose(1001, "");
    const t2 = reconnectAndAck(w, 4242, 405_000);
    // Past ping 20's deadline: no timeout, because the socket and its ping are gone.
    w.vEnv.advanceTime(20_000);
    // The lost socket's late pong is dropped.
    t1.emitPong(t1.sentPings[19]);
    at(w.vEnv, CEILING);
    const r = await w.promise;
    expect(r.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    const ev = r.observations.events;
    expect(ev.filter((e) => e.type === "PING_ABANDONED").map((e) => e.details)).toEqual([
      { connection: 1, pingNumber: 20 },
    ]);
    const lostAt = ev.findIndex((e) => e.type === "TRANSPORT_LOST");
    expect(ev[lostAt + 1]?.type).toBe("PING_ABANDONED");
    expect(ev[lostAt + 2]?.type).toBe("RECONNECT_SCHEDULED");
    // Numbering continues on the new connection; ping 20 is never matched.
    expect(t2.sentPings[0]?.toString()).toBe("topg-watch-21");
    expect(r.observations.clientPingsSentCount).toBe(20 + 699);
    expect(r.observations.matchedPongsCount).toBe(r.observations.clientPingsSentCount - 1);
    expect(r.observations.staleTransportEventsIgnored).toBe(1);
    expect(historyUnder(r)).toEqual([]);
  });

  it("RC-07: the lost socket's late frames, pings, pongs, errors and closes are dropped and counted, even with a reused subscription id", async () => {
    const w = loseFirstLikeWatch04();
    const { t1 } = w;
    // During the delay.
    t1.emitMessage(creationOn(4242));
    t1.emitServerPing();
    w.vEnv.advanceTime(500);
    expect(w.calls()).toBe(1);
    const t2 = reconnectAndAck(w);
    // After the replacement was acknowledged with the same id: a qualifying frame on the lost
    // socket is never captured, and nothing it does ends or changes the watch.
    t1.emitMessage(creationOn(4242));
    t1.emitPong(Buffer.from("topg-watch-20"));
    t1.emitError(new Error("late error"));
    t1.emitClose(1006, "late close");
    w.vEnv.advanceTime(60_000);
    expect(w.calls()).toBe(2);
    // The same notification on the current connection is captured.
    t2.emitMessage(creationOn(4242, VALID_SIG_B));
    const r = await w.promise;
    expect(r.status).toBe("NOTIFICATION_CAPTURED");
    expect(r.notification?.signature).toBe(VALID_SIG_B);
    expect(r.observations.staleTransportEventsIgnored).toBe(6);
    expect(r.observations.messagesReceivedCount).toBe(3);
    expect(r.observations.serverPingsReceivedCount).toBe(0);
    expect(r.observations.applicationFrames.map((f) => f.connection)).toEqual([1, 1, 2, 2, 2]);
    expect(historyUnder(r)).toEqual([]);
    expect(discoveryUnderR1(r)).toMatchObject({ ok: true, discovery: { signature: VALID_SIG_B } });
  });

  /** An acknowledged first connection lost `beforeMs` before the ceiling. */
  function loseNearCeiling(beforeMs: number, o?: Parameters<typeof startReconnect>[0]) {
    const w = startReconnect(o);
    const t1 = w.transports[0]!;
    t1.emitOpen();
    w.vEnv.advanceTime(300);
    t1.emitMessage(ackOf(1, 4242));
    at(w.vEnv, CEILING - beforeMs);
    t1.emitClose(1006, "");
    return w;
  }

  it("RC-08: the original deadline ends a watch during the delay, the connect or the acknowledgement wait", async () => {
    // During the delay: the reconnect timer is capped at the deadline; nothing reopens.
    const a = loseNearCeiling(500);
    at(a.vEnv, CEILING);
    const ra = await a.promise;
    expect(ra.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(ra.reason).toBe(
      "Watch duration ceiling reached (14400000 ms) during reconnect (no transport reopened) with no qualifying notification observed",
    );
    expect(a.calls()).toBe(1);
    expect(ra.observations.durationMs).toBe(CEILING);
    expect(ra.observations.subscriptionId).toBeNull();
    expect(ra.observations.disconnectedIntervals).toEqual([
      { fromMs: T0 + CEILING - 500, toMs: T0 + CEILING, durationMs: 500, endedBy: "WATCH_ENDED" },
    ]);
    expect(a.vEnv.pendingTimerCount()).toBe(0);
    expect(historyUnder(ra)).toEqual([]);

    // During the connect: the replacement never opens.
    const b = loseNearCeiling(3_000);
    b.vEnv.advanceTime(1_000);
    expect(b.calls()).toBe(2);
    at(b.vEnv, CEILING);
    const rb = await b.promise;
    expect(rb.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(rb.reason).toBe(
      "Watch duration ceiling reached (14400000 ms) during reconnect (connection 2 opening) with no qualifying notification observed",
    );
    expect(rb.observations.connections?.[1]).toMatchObject({
      ackDeadlineAtMs: T0 + CEILING,
      openedAtMs: null,
    });
    expect(b.transports[1]!.sentMessages).toEqual([]);
    // The replacement that never opened is closed by the normal cleanup.
    expect(b.transports[1]!.closeCalls).toHaveLength(1);
    expect(historyUnder(rb)).toEqual([]);

    // During the acknowledgement wait.
    const c = loseNearCeiling(3_000);
    c.vEnv.advanceTime(1_100);
    c.transports[1]!.emitOpen();
    at(c.vEnv, CEILING);
    const rc = await c.promise;
    expect(rc.reason).toBe(
      "Watch duration ceiling reached (14400000 ms) during reconnect (connection 2 awaiting its acknowledgement) with no qualifying notification observed",
    );
    expect(c.transports[1]!.sentMessages).toEqual([reviewedSubscriptionPayload(2)]);
    expect(historyUnder(rc)).toEqual([]);
  });

  it("RC-09: with the ceiling timer late, the deadline is still checked before reopening, before sending and before accepting an acknowledgement", async () => {
    /** Timers that never run the 14,400 s ceiling timer (a delayed event loop). */
    const lateCeiling = (v: VirtualTimerEnvironment): BoundedWatchTimers => {
      const t = v.getTimers();
      return {
        setTimeout: (fn: () => void, ms: number) => (ms === CEILING ? -1 : t.setTimeout(fn, ms)),
        clearTimeout: t.clearTimeout,
      };
    };
    // Before reopening: the capped reconnect timer fires at the deadline and opens nothing.
    const a = loseNearCeiling(500, { timers: lateCeiling });
    a.vEnv.advanceTime(500);
    const ra = await a.promise;
    expect(a.calls()).toBe(1);
    expect(ra.reason).toBe(
      "Watch duration ceiling reached (14400000 ms) during reconnect (no transport reopened) with no qualifying notification observed",
    );
    expect(historyUnder(ra)).toEqual([]);

    // Before sending: the replacement opens after the deadline; nothing is sent on it.
    const b = loseNearCeiling(3_000, { timers: lateCeiling });
    b.vEnv.advanceTime(1_000);
    b.vEnv.skipTime(2_500);
    b.transports[1]!.emitOpen();
    const rb = await b.promise;
    expect(rb.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(rb.reason).toBe(
      "Watch duration ceiling reached (14400000 ms) during reconnect (connection 2 opening) with no qualifying notification observed",
    );
    expect(b.transports[1]!.sentMessages).toEqual([]);
    expect(historyUnder(rb)).toEqual([]);

    // Before accepting an acknowledgement: it arrives after the deadline and is not recorded.
    const c = loseNearCeiling(3_000, { timers: lateCeiling });
    c.vEnv.advanceTime(1_100);
    c.transports[1]!.emitOpen();
    c.vEnv.skipTime(2_000);
    c.transports[1]!.emitMessage(ackOf(2, 4242));
    const rc = await c.promise;
    expect(rc.reason).toBe(
      "Watch duration ceiling reached (14400000 ms) during reconnect (connection 2 awaiting its acknowledgement) with no qualifying notification observed",
    );
    expect(rc.observations.subscriptionId).toBeNull();
    // Only the first connection's acknowledgement was recorded; the late one left no frame.
    expect(rc.observations.events.filter((e) => e.type === "SUBSCRIBE_ACKNOWLEDGED")).toHaveLength(
      1,
    );
    expect(rc.observations.applicationFrames.filter((f) => f.connection === 2)).toHaveLength(1);
    expect(historyUnder(rc)).toEqual([]);
  });

  it("RC-10: cancellation in the delay, an abort before start and the cumulative message limit end the watch; one socket at a time", async () => {
    const abort = new AbortController();
    const a = loseFirstLikeWatch04({ abort });
    a.vEnv.advanceTime(400);
    abort.abort();
    const ra = await a.promise;
    expect(ra.status).toBe("OPERATOR_CANCELLED");
    a.vEnv.advanceTime(5_000);
    expect(a.calls()).toBe(1);
    expect(ra.observations.disconnectedIntervals).toEqual([
      { fromMs: T0 + 399_855, toMs: T0 + 400_255, durationMs: 400, endedBy: "WATCH_ENDED" },
    ]);
    expect(historyUnder(ra)).toEqual([]);

    // While the replacement is opening, and while it awaits its acknowledgement.
    for (const opened of [false, true]) {
      const stop = new AbortController();
      const w = loseFirstLikeWatch04({ abort: stop });
      at(w.vEnv, 399_855 + 1_050);
      if (opened) w.transports[1]!.emitOpen();
      stop.abort();
      const r = await w.promise;
      expect(r.status).toBe("OPERATOR_CANCELLED");
      w.vEnv.advanceTime(10_000);
      expect(w.calls()).toBe(2);
      expect(w.transports[1]!.sentMessages).toHaveLength(opened ? 1 : 0);
      expect(historyUnder(r)).toEqual([]);
    }

    const pre = new AbortController();
    pre.abort();
    const b = startReconnect({ abort: pre });
    const rb = await b.promise;
    expect(rb.status).toBe("OPERATOR_CANCELLED");
    expect(b.calls()).toBe(0);
    expect(rb.observations.connections).toEqual([]);
    expect(historyUnder(rb)).toEqual([]);

    // The message limit (100) counts both connections: 60 on the first, 41 on the second.
    const c = startReconnect();
    const c1 = c.transports[0]!;
    c1.emitOpen();
    c.vEnv.advanceTime(300);
    c1.emitMessage(ackOf(1, 4242));
    for (let i = 0; i < 59; i++) c1.emitMessage(ignoredMethod);
    c.vEnv.advanceTime(60_000);
    c1.emitClose(1006, "");
    c.vEnv.advanceTime(1_100);
    const c2 = c.transports[1]!;
    c2.emitOpen();
    c2.emitMessage(ackOf(2, 4243));
    for (let i = 0; i < 39; i++) c2.emitMessage(ignoredMethod);
    expect(c.vEnv.pendingTimerCount()).toBeGreaterThan(0); // still running at 100 messages
    c2.emitMessage(ignoredMethod);
    const rc = await c.promise;
    expect(rc.status).toBe("MESSAGE_LIMIT_EXCEEDED");
    expect(rc.observations.messagesReceivedCount).toBe(101);
    expect(c.overlapping()).toBe(0);
    expect(historyUnder(rc)).toEqual([]);

    // The control-frame limit (2,048) counts both connections: 19 pongs on the first, then 2,030
    // server pings on the second. The lost socket's 1,500 late pings are stale and never counted.
    const d = loseFirstLikeWatch04();
    for (let i = 0; i < 1_500; i++) d.t1.emitServerPing();
    expect(d.vEnv.pendingTimerCount()).toBeGreaterThan(0);
    const d2 = reconnectAndAck(d);
    for (let i = 0; i < 2_048 - 19; i++) d2.emitServerPing();
    expect(d.vEnv.pendingTimerCount()).toBeGreaterThan(0); // 19 pongs + 2,029 server pings
    d2.emitServerPing();
    const rd = await d.promise;
    expect(rd.status).toBe("CONTROL_FRAME_LIMIT_EXCEEDED");
    expect(rd.observations.incomingControlFramesCount).toBe(2_049);
    expect(rd.observations.staleTransportEventsIgnored).toBe(1_500);
    expect(historyUnder(rd)).toEqual([]);

    // The payload ceiling (1 MiB) counts both connections.
    const big = (n: number) =>
      JSON.stringify({
        jsonrpc: "2.0",
        method: "slotNotification",
        params: { pad: "x".repeat(n) },
      });
    const e = startReconnect();
    const e1 = e.transports[0]!;
    e1.emitOpen();
    e.vEnv.advanceTime(300);
    e1.emitMessage(ackOf(1, 4242));
    e1.emitMessage(big(600_000));
    e.vEnv.advanceTime(60_000);
    e1.emitClose(1006, "");
    const e2 = reconnectAndAck(e, 4242, 60_300);
    e2.emitMessage(big(400_000));
    expect(e.vEnv.pendingTimerCount()).toBeGreaterThan(0);
    e2.emitMessage(big(100_000));
    const re = await e.promise;
    expect(re.status).toBe("PAYLOAD_BYTE_CEILING_EXCEEDED");
    expect(historyUnder(re)).toEqual([]);
  });

  it("RC-11: without the one-reconnect set nothing changes: no new events, fields, details or frame tags", async () => {
    const { vEnv, transport, promise, transportsOpened } = startFourHour();
    keepAlive(vEnv, transport, 60_000);
    transport.emitClose(1001, "");
    const r = await promise;
    expect(r.status).toBe("TRANSPORT_CLOSED");
    expect(r.reason).toBe("Transport closed prematurely (code: 1001)");
    expect(transportsOpened()).toBe(1);
    for (const k of [
      "reconnectsUsed",
      "connections",
      "disconnectedIntervals",
      "subscribedMs",
      "staleTransportEventsIgnored",
    ]) {
      expect(k in r.observations, k).toBe(false);
    }
    expect(r.observations.applicationFrames.every((f) => !("connection" in f))).toBe(true);
    const types = r.observations.events.map((e) => e.type);
    for (const t of [
      "CONNECTION_ATTEMPT",
      "TRANSPORT_LOST",
      "PING_ABANDONED",
      "RECONNECT_SCHEDULED",
    ]) {
      expect(types).not.toContain(t);
    }
    expect(
      r.observations.events.find((e) => e.type === "TRANSPORT_OPENED")?.details,
    ).toBeUndefined();
    expect(r.observations.events.find((e) => e.type === "SUBSCRIBE_DISPATCHED")?.details).toEqual({
      requestId: 1,
      feeDestination: DEFAULT_WATCH_FEE_DESTINATION,
    });
    expect(r.observations.events.find((e) => e.type === "SUBSCRIBE_ACKNOWLEDGED")?.details).toEqual(
      { subscriptionId: 4242 },
    );
    expect(historyUnder(r, WATCH_RUN_POLICY_4H)).toEqual([]);
    // A single-connection history cannot pass as the one-reconnect policy either.
    expect(historyUnder(r)).toEqual(["RECONNECT_RECORD_MALFORMED"]);
  });

  // -------------------------------------------------------------------------------------------
  // The one-reconnect history and discovery rules reject contradictory histories. Each forgery
  // starts from an honest run above and changes as little as possible.
  // -------------------------------------------------------------------------------------------

  type LooseRun = ReturnType<typeof JSON.parse>;
  const cloneRun = (r: BoundedAmmV4CreationWatchResult): LooseRun => JSON.parse(JSON.stringify(r));
  /** The R1 history flags of a forged copy of `r`. */
  const forged = (r: BoundedAmmV4CreationWatchResult, edit: (f: LooseRun) => void) => {
    const f = cloneRun(r);
    edit(f);
    return watchHistoryPolicyViolations(f, WATCH_RUN_POLICY_4H_R1);
  };
  const eventIndex = (f: LooseRun, type: string, connection?: number) =>
    (f.observations.events as LooseRun[]).findIndex(
      (e) => e.type === type && (connection === undefined || e.details?.connection === connection),
    );

  async function recoveredQuiet() {
    const w = loseFirstLikeWatch04();
    reconnectAndAck(w);
    at(w.vEnv, CEILING);
    return w.promise;
  }
  async function recoveredCaptured(sub = 4242) {
    const w = loseFirstLikeWatch04();
    const t2 = reconnectAndAck(w, sub);
    w.vEnv.advanceTime(10_000);
    t2.emitMessage(creationOn(sub));
    return w.promise;
  }

  /**
   * A clock that moves on by `ms` (to the cutoff) at its `read`-th read once armed, inside whatever
   * callback makes that read: "before" returns the later time (work done before that read), "after"
   * returns the earlier time and moves on at once (work the handler does after that read, such as
   * preparing a call). `disarm()` reports whether it happened.
   */
  function jumpingClock() {
    let armed: { read: number; when: "before" | "after"; ms: number } | null = null;
    let reads = 0;
    let jumped = false;
    return {
      arm: (read: number, when: "before" | "after" = "before", ms = 1) => {
        armed = { read, when, ms };
        reads = 0;
        jumped = false;
      },
      disarm: () => {
        armed = null;
        return { reads, jumped };
      },
      clock: (v: VirtualTimerEnvironment) => (): number => {
        if (armed === null || ++reads !== armed.read) return v.clock();
        jumped = true;
        if (armed.when === "before") {
          v.skipTime(armed.ms);
          return v.clock();
        }
        const t = v.clock();
        v.skipTime(armed.ms);
        return t;
      },
    };
  }
  type ReadRun = {
    read: number;
    jumped: boolean;
    w: ReconnectRun;
    r: BoundedAmmV4CreationWatchResult;
  };
  /** One run of `act` with the clock moving on at its first read, right after returning it. */
  async function afterFirstRead(
    start: (clock: (v: VirtualTimerEnvironment) => () => number) => ReconnectRun,
    act: (w: ReconnectRun) => void,
  ): Promise<ReadRun> {
    const j = jumpingClock();
    const w = start(j.clock);
    j.arm(1, "after");
    act(w);
    const { jumped } = j.disarm();
    at(w.vEnv, CEILING);
    return { read: 1, jumped, w, r: await w.promise };
  }
  /**
   * Runs `act` (one callback) once per clock read it makes, the clock reaching the cutoff just
   * before that read, and once more without a jump inside it; each run then ends at the ceiling.
   */
  async function atEveryRead(
    start: (clock: (v: VirtualTimerEnvironment) => () => number) => ReconnectRun,
    act: (w: ReconnectRun) => void,
  ): Promise<ReadRun[]> {
    const runs: ReadRun[] = [];
    for (let read = 1; read <= 8; read++) {
      const j = jumpingClock();
      const w = start(j.clock);
      j.arm(read);
      act(w);
      const { jumped } = j.disarm();
      at(w.vEnv, CEILING);
      runs.push({ read, jumped, w, r: await w.promise });
      if (!jumped) return runs;
    }
    throw new Error("more clock reads in one callback than expected");
  }
  const GOVERNED = new Set([
    "CONNECTION_ATTEMPT",
    "TRANSPORT_OPENED",
    "SUBSCRIBE_DISPATCHED",
    "SUBSCRIBE_ACKNOWLEDGED",
  ]);
  /** No attempt, open, dispatch, acknowledgement or frame at or after the cutoff. */
  function nothingAtOrAfterCutoff(r: BoundedAmmV4CreationWatchResult) {
    for (const e of r.observations.events) {
      if (GOVERNED.has(e.type)) expect(e.timestampMs, e.type).toBeLessThan(T0 + CEILING);
    }
    for (const fr of r.observations.applicationFrames) {
      expect(fr.timestampMs).toBeLessThan(T0 + CEILING);
    }
  }
  /**
   * The fake factory and transport were called exactly when the evidence says, before the cutoff:
   * each factory call at its attempt, each subscribe send at its frame (and, when the send
   * succeeded, at its dispatch and record).
   */
  function callsMatchEvidence(w: ReconnectRun, r: BoundedAmmV4CreationWatchResult) {
    const o = r.observations;
    expect(w.factoryAt).toEqual(
      o.events.filter((e) => e.type === "CONNECTION_ATTEMPT").map((e) => e.timestampMs),
    );
    expect(o.connections?.map((c) => c.attemptedAtMs)).toEqual(w.factoryAt);
    for (const c of [1, 2]) {
      const sent = w.sends.filter((s) => s.connection === c);
      const frames = o.applicationFrames.filter(
        (fr) => fr.connection === c && fr.direction === "OUTGOING",
      );
      expect(frames.map((fr) => [fr.timestampMs, fr.payload])).toEqual(
        sent.map((s) => [s.atMs, s.data]),
      );
      const succeeded = sent.filter((s) => !s.failed).map((s) => s.atMs);
      expect(
        o.events
          .filter((e) => e.type === "SUBSCRIBE_DISPATCHED" && e.details?.connection === c)
          .map((e) => e.timestampMs),
      ).toEqual(succeeded);
      if (o.connections?.[c - 1] !== undefined) {
        expect(o.connections[c - 1]!.subscribeDispatchedAtMs).toBe(succeeded[0] ?? null);
      }
    }
    for (const t of [...w.factoryAt, ...w.sends.map((s) => s.atMs)]) {
      expect(t).toBeLessThan(T0 + CEILING);
    }
  }
  const of2 = (r: BoundedAmmV4CreationWatchResult, type: string) =>
    r.observations.events.filter((e) => e.type === type && e.details?.connection === 2);

  it("RC-12: the clock reaching the cutoff inside a callback (before any of its reads, or while it prepares a call): no factory call, subscribe send or acknowledgement at or after it; each operation recorded at the timestamp checked at its boundary", async () => {
    const cutoff = T0 + CEILING;
    const reopened =
      "Watch duration ceiling reached (14400000 ms) during reconnect (no transport reopened) with no qualifying notification observed";
    const opening =
      "Watch duration ceiling reached (14400000 ms) during reconnect (connection 2 opening) with no qualifying notification observed";
    const awaiting =
      "Watch duration ceiling reached (14400000 ms) during reconnect (connection 2 awaiting its acknowledgement) with no qualifying notification observed";
    const common = (x: ReadRun) => {
      expect(x.r.status, `read ${x.read}`).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
      expect(x.r.observations.endedAtMs).toBe(cutoff);
      callsMatchEvidence(x.w, x.r);
      nothingAtOrAfterCutoff(x.r);
      expect(historyUnder(x.r), `read ${x.read}`).toEqual([]);
    };

    // 1. The attempt: the capped reconnect timer fires 1 ms before the cutoff. Its callback reads
    //    the clock twice (the deadline check, then the factory-call boundary).
    const startAttempt = (clock: (v: VirtualTimerEnvironment) => () => number) =>
      loseNearCeiling(1_001, { clock });
    const attempt = (w: ReconnectRun) => at(w.vEnv, CEILING - 1);
    const attempts = await atEveryRead(startAttempt, attempt);
    // The cutoff reached while the attempt is prepared (after the deadline check): the factory-call
    // boundary judges it there, so the factory is never called.
    const attemptPrepared = await afterFirstRead(startAttempt, attempt);
    common(attemptPrepared);
    expect(attemptPrepared.jumped).toBe(true);
    expect(attemptPrepared.w.factoryAt).toEqual([T0]);
    expect(of2(attemptPrepared.r, "CONNECTION_ATTEMPT")).toEqual([]);
    expect(attemptPrepared.r.reason).toBe(reopened);
    expect(attempts.map((x) => [x.read, x.jumped])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
    for (const x of attempts) {
      common(x);
      if (x.jumped) {
        // Judged at the cutoff at either read: no factory call, no attempt sealed.
        expect(x.w.calls()).toBe(1);
        expect(of2(x.r, "CONNECTION_ATTEMPT")).toEqual([]);
        expect(x.r.reason).toBe(reopened);
      } else {
        // The factory is called at cutoff - 1 ms, the timestamp its attempt states.
        expect(x.w.factoryAt).toEqual([T0, cutoff - 1]);
        expect(of2(x.r, "CONNECTION_ATTEMPT")).toEqual([
          {
            type: "CONNECTION_ATTEMPT",
            timestampMs: cutoff - 1,
            details: { connection: 2, requestId: 2, ackDeadlineAtMs: cutoff },
          },
        ]);
        expect(x.r.reason).toBe(opening);
      }
    }

    // 2. The open: the replacement opens 1 ms before the cutoff. The handler reads the clock for the
    //    open, then again at the subscribe-call boundary after preparing the frame.
    const startOpen = (clock: (v: VirtualTimerEnvironment) => () => number) => {
      const w = loseNearCeiling(2_000, { clock });
      at(w.vEnv, CEILING - 1);
      return w;
    };
    const open = (w: ReconnectRun) => w.transports[1]!.emitOpen();
    const opens = await atEveryRead(startOpen, open);
    // The cutoff reached while the subscribe frame is prepared (after the open was judged): the
    // send boundary judges it there, so logsSubscribe is never sent (it would have been sent at
    // 14,400,000 ms with a dispatch sealed at 14,399,999 ms).
    const openPrepared = await afterFirstRead(startOpen, open);
    common(openPrepared);
    expect(openPrepared.jumped).toBe(true);
    expect(of2(openPrepared.r, "TRANSPORT_OPENED").map((e) => e.timestampMs)).toEqual([cutoff - 1]);
    expect(openPrepared.w.sends.filter((x) => x.connection === 2)).toEqual([]);
    expect(of2(openPrepared.r, "SUBSCRIBE_DISPATCHED")).toEqual([]);
    expect(openPrepared.r.reason).toBe(opening);
    expect(opens.map((x) => [x.read, x.jumped])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
    for (const x of opens) {
      common(x);
      const sent2 = x.w.sends.filter((s) => s.connection === 2);
      if (x.read === 1) {
        // The open judged at the cutoff: nothing recorded for it, nothing sent.
        expect(of2(x.r, "TRANSPORT_OPENED")).toEqual([]);
        expect(sent2).toEqual([]);
        expect(x.r.reason).toBe(opening);
      } else if (x.read === 2) {
        // Opened before the cutoff, reached at the send boundary: no logsSubscribe sent or recorded.
        expect(of2(x.r, "TRANSPORT_OPENED").map((e) => e.timestampMs)).toEqual([cutoff - 1]);
        expect(sent2).toEqual([]);
        expect(of2(x.r, "SUBSCRIBE_DISPATCHED")).toEqual([]);
        expect(x.r.observations.applicationFrames.filter((fr) => fr.connection === 2)).toEqual([]);
        expect(x.r.observations.connections?.[1]).toMatchObject({
          openedAtMs: cutoff - 1,
          subscribeDispatchedAtMs: null,
        });
        expect(x.r.reason).toBe(opening);
      } else {
        // Sent at cutoff - 1 ms: the frame, the dispatch and the record carry that timestamp.
        expect(sent2).toEqual([
          { connection: 2, atMs: cutoff - 1, data: reviewedSubscriptionPayload(2), failed: false },
        ]);
        expect(of2(x.r, "SUBSCRIBE_DISPATCHED").map((e) => e.timestampMs)).toEqual([cutoff - 1]);
        expect(x.r.reason).toBe(awaiting);
      }
    }

    // 3. The acknowledgement arrives 1 ms before the cutoff. The handler reads the clock once.
    const startAck = (clock: (v: VirtualTimerEnvironment) => () => number) => {
      const w = loseNearCeiling(3_000, { clock });
      at(w.vEnv, CEILING - 1_500);
      w.transports[1]!.emitOpen();
      at(w.vEnv, CEILING - 1);
      return w;
    };
    const ack = (w: ReconnectRun) => w.transports[1]!.emitMessage(ackOf(2, 777));
    const acks = await atEveryRead(startAck, ack);
    // The cutoff reached right after the acknowledgement was judged: it is accepted at that reading.
    const ackJudged = await afterFirstRead(startAck, ack);
    common(ackJudged);
    expect(of2(ackJudged.r, "SUBSCRIBE_ACKNOWLEDGED").map((e) => e.timestampMs)).toEqual([
      cutoff - 1,
    ]);
    expect(acks.map((x) => [x.read, x.jumped])).toEqual([
      [1, true],
      [2, false],
    ]);
    for (const x of acks) {
      common(x);
      const incoming2 = x.r.observations.applicationFrames.filter(
        (fr) => fr.connection === 2 && fr.direction === "INCOMING",
      );
      if (x.jumped) {
        // Judged at the cutoff: not accepted, and its frame is not recorded.
        expect(of2(x.r, "SUBSCRIBE_ACKNOWLEDGED")).toEqual([]);
        expect(incoming2).toEqual([]);
        expect(x.r.observations.subscriptionId).toBeNull();
        expect(x.r.reason).toBe(awaiting);
      } else {
        // Accepted at cutoff - 1 ms: the frame, the event and the record share that timestamp.
        expect(of2(x.r, "SUBSCRIBE_ACKNOWLEDGED").map((e) => e.timestampMs)).toEqual([cutoff - 1]);
        expect(incoming2.map((fr) => fr.timestampMs)).toEqual([cutoff - 1]);
        expect(x.r.observations.connections?.[1]?.acknowledgedAtMs).toBe(cutoff - 1);
        expect(x.r.observations.disconnectedIntervals?.[0]?.toMs).toBe(cutoff - 1);
        expect(x.r.observations.subscriptionId).toBe(777);
      }
    }

    // The verifier refuses each operation at the cutoff, re-forged consistently (records included),
    // and a subscribe frame whose timestamp differs from its dispatch.
    const attempted = attempts.at(-1)!.r;
    const sent = opens.at(-1)!.r;
    const acked = acks.at(-1)!.r;
    const sorted = (v: string[]) => [...v].sort();
    expect(
      forged(attempted, (f) => {
        f.observations.events[eventIndex(f, "CONNECTION_ATTEMPT", 2)].timestampMs = cutoff;
        f.observations.connections[1].attemptedAtMs = cutoff;
      }),
    ).toEqual(["RECONNECT_SEQUENCE_INVALID"]);
    const outgoing = (f: LooseRun, connection: number) =>
      (f.observations.applicationFrames as LooseRun[]).find(
        (fr) => fr.connection === connection && fr.direction === "OUTGOING",
      );
    // The frame alone at the cutoff (its dispatch still 1 ms before it).
    expect(forged(sent, (f) => (outgoing(f, 2).timestampMs = cutoff))).toEqual([
      "OUTGOING_FRAMES_INVALID",
    ]);
    // The dispatch, its frame and its record at the cutoff.
    expect(
      sorted(
        forged(sent, (f) => {
          f.observations.events[eventIndex(f, "SUBSCRIBE_DISPATCHED", 2)].timestampMs = cutoff;
          outgoing(f, 2).timestampMs = cutoff;
          f.observations.connections[1].subscribeDispatchedAtMs = cutoff;
        }),
      ),
    ).toEqual(["OUTGOING_FRAMES_INVALID", "RECONNECT_SEQUENCE_INVALID"]);
    // The open with them.
    expect(
      sorted(
        forged(sent, (f) => {
          f.observations.events[eventIndex(f, "TRANSPORT_OPENED", 2)].timestampMs = cutoff;
          f.observations.events[eventIndex(f, "SUBSCRIBE_DISPATCHED", 2)].timestampMs = cutoff;
          outgoing(f, 2).timestampMs = cutoff;
          f.observations.connections[1].openedAtMs = cutoff;
          f.observations.connections[1].subscribeDispatchedAtMs = cutoff;
        }),
      ),
    ).toEqual(["OUTGOING_FRAMES_INVALID", "RECONNECT_SEQUENCE_INVALID"]);
    // A first-connection frame 1 ms after its dispatch (both well before any deadline).
    expect(forged(sent, (f) => (outgoing(f, 1).timestampMs += 1))).toEqual([
      "OUTGOING_FRAMES_INVALID",
    ]);
    // A dispatch with its frame removed.
    expect(
      forged(sent, (f) => {
        const frames = f.observations.applicationFrames as LooseRun[];
        frames.splice(frames.indexOf(outgoing(f, 2)), 1);
      }),
    ).toEqual(["OUTGOING_FRAMES_INVALID"]);
    expect(
      forged(acked, (f) => {
        f.observations.events[eventIndex(f, "SUBSCRIBE_ACKNOWLEDGED", 2)].timestampMs = cutoff;
        (f.observations.applicationFrames as LooseRun[]).find(
          (fr) => fr.connection === 2 && fr.direction === "INCOMING",
        ).timestampMs = cutoff;
        f.observations.connections[1].acknowledgedAtMs = cutoff;
        f.observations.disconnectedIntervals[0].toMs = cutoff;
        f.observations.disconnectedIntervals[0].durationMs += 1;
        f.observations.subscribedMs -= 1;
      }),
    ).toEqual(["ACKNOWLEDGEMENT_INCONSISTENT"]);
  });

  it("RC-13: honest factory and send failures on either connection record the calls as made and verify", async () => {
    const boom = new Error("socket gone");
    const runs: Record<string, ReconnectRun> = {
      factory1: startReconnect({ factory: () => new Error("boom") }),
      send1: startReconnect({ sendError: (c) => (c === 1 ? boom : undefined) }),
    };
    runs.send1!.transports[0]!.emitOpen();
    runs.factory2 = loseFirstLikeWatch04({
      factory: (call) => (call === 2 ? new Error("dns failure") : undefined),
    });
    runs.factory2.vEnv.advanceTime(1_000);
    runs.send2 = loseFirstLikeWatch04({ sendError: (c) => (c === 2 ? boom : undefined) });
    at(runs.send2.vEnv, 400_855);
    runs.send2.vEnv.advanceTime(120);
    runs.send2.transports[1]!.emitOpen();

    const reasons: Record<string, string> = {
      factory1: "Transport factory threw on instantiation: boom",
      send1: "Failed to send subscription frame: socket gone",
      factory2: "Transport factory threw on instantiation (connection 2): dns failure",
      send2: "Failed to send subscription frame: socket gone",
    };
    for (const [name, w] of Object.entries(runs)) {
      const r = await w.promise;
      expect(r.status, name).toBe("TRANSPORT_ERROR");
      expect(r.reason, name).toBe(reasons[name]);
      callsMatchEvidence(w, r);
      expect(historyUnder(r), name).toEqual([]);
    }
    // The failed send: its frame recorded at the call, no dispatch, the open the last event before
    // the termination.
    const r2 = await runs.send2.promise;
    expect(runs.send2.sends.filter((s) => s.connection === 2)).toEqual([
      {
        connection: 2,
        atMs: T0 + 400_975,
        data: reviewedSubscriptionPayload(2),
        failed: true,
      },
    ]);
    expect(of2(r2, "SUBSCRIBE_DISPATCHED")).toEqual([]);
    expect(r2.observations.events.map((e) => e.type).slice(-3)).toEqual([
      "TRANSPORT_OPENED",
      "WATCH_TERMINATED",
      "CLEANUP_SETTLED",
    ]);
    // Without its dispatch a frame stands only for that failure: as a deadline-ended run it fails.
    expect(
      forged(r2, (f) => {
        const term = f.observations.events[eventIndex(f, "WATCH_TERMINATED")];
        term.details = { ...term.details, status: "NO_QUALIFYING_NOTIFICATION_OBSERVED" };
        f.status = "NO_QUALIFYING_NOTIFICATION_OBSERVED";
        f.observations.terminationStatus = "NO_QUALIFYING_NOTIFICATION_OBSERVED";
      }),
    ).toContain("OUTGOING_FRAMES_INVALID");
  });

  it("RV-H1: a reconnect the policy does not allow is rejected (count, trigger, schedule, timing)", async () => {
    const r = await recoveredQuiet();
    expect(historyUnder(r)).toEqual([]);

    // The schedule removed: a loss followed by a new attempt without a reconnect.
    expect(
      forged(r, (f) => f.observations.events.splice(eventIndex(f, "RECONNECT_SCHEDULED"), 1)),
    ).toEqual(expect.arrayContaining(["RECONNECTS_EXCEED_POLICY", "RECONNECT_TRIGGER_INVALID"]));
    // Two reconnects claimed.
    expect(forged(r, (f) => (f.observations.reconnectsUsed = 2))).toContain(
      "RECONNECTS_EXCEED_POLICY",
    );
    // A third attempt.
    expect(
      forged(r, (f) => {
        const i = eventIndex(f, "CONNECTION_ATTEMPT", 2);
        const third = cloneRun(f.observations.events[i]);
        third.details = { ...third.details, connection: 3, requestId: 3 };
        f.observations.events.splice(i + 1, 0, third);
      }),
    ).toContain("RECONNECTS_EXCEED_POLICY");
    // The second attempt earlier than the fixed delay allows.
    expect(
      forged(r, (f) => {
        const a = f.observations.events[eventIndex(f, "CONNECTION_ATTEMPT", 2)];
        a.timestampMs = T0 + 399_855 + 200;
      }),
    ).toContain("RECONNECT_SEQUENCE_INVALID");
    // A different delay stated in the schedule.
    expect(
      forged(
        r,
        (f) => (f.observations.events[eventIndex(f, "RECONNECT_SCHEDULED")].details.delayMs = 500),
      ),
    ).toContain("RECONNECT_SEQUENCE_INVALID");
    // A capture on the first connection followed by a reconnect.
    expect(
      forged(r, (f) => {
        const i = eventIndex(f, "TRANSPORT_LOST", 1);
        f.observations.events.splice(i, 0, {
          type: "NOTIFICATION_QUALIFYING",
          timestampMs: f.observations.events[i].timestampMs,
          details: { signature: VALID_SIG_A, slot: 1, receivedAtMs: 0 },
        });
      }),
    ).toEqual(
      expect.arrayContaining(["RECONNECT_TRIGGER_INVALID", "SUBSCRIPTION_BINDING_INVALID"]),
    );
    // A reconnect after a first connection that was never acknowledged.
    expect(
      forged(r, (f) => f.observations.events.splice(eventIndex(f, "SUBSCRIBE_ACKNOWLEDGED", 1), 1)),
    ).toContain("RECONNECT_TRIGGER_INVALID");
    // No attempt at all on a run that was not cancelled at start.
    expect(
      forged(r, (f) => {
        f.observations.events = (f.observations.events as LooseRun[]).filter(
          (e) => e.type !== "CONNECTION_ATTEMPT",
        );
      }),
    ).toContain("RECONNECT_SEQUENCE_INVALID");
  });

  it("RV-H2: traffic in the gap, a hidden gap and a changed connection record are rejected", async () => {
    const r = await recoveredQuiet();
    // A frame of the lost connection inside the disconnected interval.
    expect(
      forged(r, (f) => {
        const o = f.observations;
        o.applicationFrames.splice(2, 0, {
          direction: "INCOMING",
          timestampMs: T0 + 399_855 + 500,
          byteLength: ignoredMethod.length,
          payload: ignoredMethod,
          isComplete: true,
          connection: 1,
        });
        o.messagesReceivedCount += 1;
        o.payloadBytesReceived += ignoredMethod.length;
      }),
    ).toContain("TRAFFIC_IN_DISCONNECTED_INTERVAL");
    // An event inside the disconnected interval.
    expect(
      forged(r, (f) => {
        const i = eventIndex(f, "RECONNECT_SCHEDULED");
        f.observations.events.splice(i + 1, 0, {
          type: "SERVER_PING_RECEIVED",
          timestampMs: T0 + 399_855 + 500,
        });
        f.observations.serverPingsReceivedCount += 1;
        f.observations.incomingControlFramesCount += 1;
      }),
    ).toContain("TRAFFIC_IN_DISCONNECTED_INTERVAL");
    // The gap hidden: subscribed time, intervals or connection records rewritten.
    expect(forged(r, (f) => (f.observations.subscribedMs += 1_300))).toContain(
      "RECONNECT_RECORD_MISMATCH",
    );
    expect(forged(r, (f) => (f.observations.disconnectedIntervals = []))).toContain(
      "RECONNECT_RECORD_MISMATCH",
    );
    // An interval off by 1 ms.
    expect(
      forged(r, (f) => {
        f.observations.disconnectedIntervals[0].toMs -= 1;
        f.observations.disconnectedIntervals[0].durationMs -= 1;
      }),
    ).toContain("RECONNECT_RECORD_MISMATCH");
    // Keepalive cadence on the replacement measured from the first dispatch (a ping 1 s after
    // connection 2 subscribed).
    expect(
      forged(r, (f) => {
        const d2 = f.observations.events[eventIndex(f, "SUBSCRIBE_DISPATCHED", 2)];
        const ev = f.observations.events as LooseRun[];
        const ping = ev.find(
          (e) => e.type === "CLIENT_PING_SENT" && e.timestampMs > d2.timestampMs,
        );
        ping.timestampMs = d2.timestampMs + 1_000;
      }),
    ).toContain("KEEPALIVE_CADENCE_INVALID");
    expect(forged(r, (f) => (f.observations.connections[0].endedAtMs = T0 + 400_855))).toContain(
      "RECONNECT_RECORD_MISMATCH",
    );
    // Late events of a detached socket claimed on a run without a reconnect.
    const w = startReconnect();
    w.transports[0]!.emitOpen();
    w.vEnv.advanceTime(300);
    w.transports[0]!.emitMessage(ackOf(1, 5));
    w.transports[0]!.emitError(new Error("reset"));
    const single = await w.promise;
    expect(historyUnder(single)).toEqual([]);
    expect(forged(single, (f) => (f.observations.staleTransportEventsIgnored = 3))).toContain(
      "RECONNECT_RECORD_MISMATCH",
    );
  });

  it("RV-H3: the replacement's subscription, acknowledgement and notifications are bound to that connection", async () => {
    const r = await recoveredQuiet();
    // Connection 2 subscribed with request id 1.
    expect(
      forged(r, (f) => {
        const frame = (f.observations.applicationFrames as LooseRun[]).find(
          (x) => x.direction === "OUTGOING" && x.connection === 2,
        );
        frame.payload = reviewedSubscriptionPayload(1);
      }),
    ).toContain("OUTGOING_FRAMES_INVALID");
    // Connection 2's acknowledgement frame answers request 1.
    expect(
      forged(r, (f) => {
        const frame = (f.observations.applicationFrames as LooseRun[]).find(
          (x) => x.direction === "INCOMING" && x.connection === 2,
        );
        frame.payload = ackOf(1, 4242);
      }),
    ).toContain("ACKNOWLEDGEMENT_INCONSISTENT");
    // Connection 2's acknowledgement after its own deadline (attempt + 5,000 ms).
    expect(
      forged(r, (f) => {
        const ack = f.observations.events[eventIndex(f, "SUBSCRIBE_ACKNOWLEDGED", 2)];
        ack.timestampMs = T0 + 400_855 + 6_000;
        const frame = (f.observations.applicationFrames as LooseRun[]).find(
          (x) => x.direction === "INCOMING" && x.connection === 2,
        );
        frame.timestampMs = ack.timestampMs;
      }),
    ).toContain("ACKNOWLEDGEMENT_INCONSISTENT");

    // A capture whose frame belongs to the lost connection's subscription (the new one is 777).
    const c = await recoveredCaptured(777);
    expect(historyUnder(c)).toEqual([]);
    const staleSub = (f: LooseRun) => {
      const last = f.observations.applicationFrames.at(-1);
      last.payload = creationOn(4242);
      last.byteLength = Buffer.byteLength(last.payload);
    };
    expect(forged(c, staleSub)).toContain("SUBSCRIPTION_BINDING_INVALID");
    const fc = cloneRun(c);
    staleSub(fc);
    expect(discoveryUnderR1(fc)).toMatchObject({ ok: false });
    // The capture moved to connection 1 (after connection 2's frames).
    expect(forged(c, (f) => (f.observations.applicationFrames.at(-1).connection = 1))).toContain(
      "FRAME_CONNECTION_INVALID",
    );
    // The bound subscription rewritten to the lost connection's.
    expect(forged(c, (f) => (f.observations.subscriptionId = 4242))).toContain(
      "ACKNOWLEDGEMENT_INCONSISTENT",
    );
  });

  it("RV-H4: a non-terminal second loss, a wrong abandoned ping and a gap end that claims a subscription are rejected", async () => {
    // A second loss that did not end the watch at once.
    const a = loseFirstLikeWatch04();
    const a2 = reconnectAndAck(a);
    a.vEnv.advanceTime(60_000);
    a2.emitClose(1006, "");
    const second = await a.promise;
    expect(historyUnder(second)).toEqual([]);
    expect(
      forged(second, (f) => f.observations.events.splice(eventIndex(f, "TRANSPORT_LOST", 2), 1)),
    ).toContain("SECOND_LOSS_NOT_TERMINAL");
    expect(
      forged(second, (f) => {
        const i = eventIndex(f, "TRANSPORT_LOST", 2);
        f.observations.events.splice(i + 1, 0, {
          type: "RECONNECT_SCHEDULED",
          timestampMs: f.observations.events[i].timestampMs,
          details: { connection: 3, delayMs: 1_000, reconnectsUsed: 2 },
        });
      }),
    ).toEqual(expect.arrayContaining(["RECONNECTS_EXCEED_POLICY", "RECONNECT_TRIGGER_INVALID"]));

    // The abandoned ping must be exactly the outstanding one.
    const w = startReconnect();
    const t1 = w.transports[0]!;
    t1.emitOpen();
    w.vEnv.advanceTime(384);
    t1.emitMessage(ackOf(1, 4242));
    at(w.vEnv, 380_000);
    delete t1.synchronousPongPayload;
    at(w.vEnv, 405_000);
    t1.emitClose(1001, "");
    reconnectAndAck(w, 4242, 405_000);
    at(w.vEnv, 500_000);
    w.transports[1]!.emitClose(1006, "");
    const abandoned = await w.promise;
    expect(historyUnder(abandoned)).toEqual([]);
    expect(
      forged(
        abandoned,
        (f) => (f.observations.events[eventIndex(f, "PING_ABANDONED")].details.pingNumber = 19),
      ),
    ).toContain("PONG_EVENTS_INCONSISTENT");
    expect(
      forged(abandoned, (f) => f.observations.events.splice(eventIndex(f, "PING_ABANDONED"), 1)),
    ).toContain("PONG_EVENTS_INCONSISTENT");

    // A watch that ended in the gap has no bound subscription.
    const gap = loseNearCeiling(500);
    at(gap.vEnv, CEILING);
    const inGap = await gap.promise;
    expect(historyUnder(inGap)).toEqual([]);
    expect(forged(inGap, (f) => (f.observations.subscriptionId = 4242))).toContain(
      "ACKNOWLEDGEMENT_INCONSISTENT",
    );
    // Nor can it claim to have been rejected or timed out on an acknowledgement.
    expect(
      forged(inGap, (f) => {
        f.status = "SUBSCRIBE_ACK_TIMEOUT";
        f.observations.terminationStatus = "SUBSCRIBE_ACK_TIMEOUT";
        f.observations.events[eventIndex(f, "WATCH_TERMINATED")].details.status =
          "SUBSCRIBE_ACK_TIMEOUT";
      }),
    ).toEqual(
      expect.arrayContaining(["RECONNECT_SEQUENCE_INVALID", "TERMINATION_PHASE_INCONSISTENT"]),
    );
  });

  it("RV-H5: the captured discovery chain under one reconnect is checked per connection", async () => {
    const c = await recoveredCaptured();
    expect(discoveryUnderR1(c)).toMatchObject({ ok: true });
    // Connection 2 subscribed with request id 1.
    const wrongId = cloneRun(c);
    wrongId.observations.applicationFrames[2].payload = reviewedSubscriptionPayload(1);
    wrongId.observations.applicationFrames[2].byteLength = Buffer.byteLength(
      reviewedSubscriptionPayload(1),
    );
    expect(discoveryUnderR1(wrongId)).toMatchObject({ ok: false, status: "DISCOVERY_TAMPERED" });
    // Connection 2 acknowledged after its own deadline.
    const late = cloneRun(c);
    late.observations.applicationFrames[3].timestampMs = T0 + 400_855 + 5_001;
    expect(discoveryUnderR1(late)).toMatchObject({
      ok: false,
      status: "DISCOVERY_EVIDENCE_INVALID",
    });
    // The capture claimed by a connection that was never attempted.
    const noAttempt = cloneRun(c);
    noAttempt.observations.events = (noAttempt.observations.events as LooseRun[]).filter(
      (e) => !(e.type === "CONNECTION_ATTEMPT" && e.details.connection === 2),
    );
    expect(discoveryUnderR1(noAttempt)).toMatchObject({ ok: false });
    // The same capture is never valid under the single-connection four-hour policy.
    expect(
      validateWatchedDiscoveryEvidence(c, {
        watchPolicy: WATCH_RUN_POLICY_4H.sealed,
      }),
    ).toMatchObject({ ok: false });
  });

  // -------------------------------------------------------------------------------------------
  // The one-reconnect eight-hour limits (policy AMM_V4_WATCH_8H_R1_M210_V1), on a virtual clock.
  // Every history is judged by the eight-hour policy's rules and refused by the earlier ones.
  // -------------------------------------------------------------------------------------------

  const CEILING_8H = 28_800_000;
  const startEightHour = () => startReconnect({ limits: EIGHT_HOUR_RECONNECT_WATCH_LIMITS });
  /** Opens and acknowledges the first connection at +300 ms with subscription 4242. */
  function ackFirst(w: ReconnectRun) {
    const t1 = w.transports[0]!;
    t1.emitOpen();
    w.vEnv.advanceTime(300);
    t1.emitMessage(ackOf(1, 4242));
    return t1;
  }
  /** An eight-hour watch whose acknowledged first connection is lost `beforeMs` before 28,800 s. */
  function loseNearEightHourCeiling(beforeMs: number) {
    const w = startEightHour();
    const t1 = ackFirst(w);
    at(w.vEnv, CEILING_8H - beforeMs);
    t1.emitClose(1006, "");
    return w;
  }
  const underEightHour = (r: BoundedAmmV4CreationWatchResult) =>
    historyUnder(r, WATCH_RUN_POLICY_8H_R1_M210);
  const EARLIER_LONG_POLICIES = [
    WATCH_RUN_POLICY_4H,
    WATCH_RUN_POLICY_4H_R1,
    WATCH_RUN_POLICY_4H_R1_M210,
  ];

  it("EH-01: the eight-hour limits double the four-hour duration, ping and control-frame ceilings and keep everything else, the one reconnect included", () => {
    expect(Object.isFrozen(EIGHT_HOUR_RECONNECT_WATCH_LIMITS)).toBe(true);
    expect(EIGHT_HOUR_RECONNECT_WATCH_LIMITS).toEqual({
      watchCeilingMs: 28_800_000,
      ackTimeoutMs: 5_000,
      pingIntervalMs: 20_000,
      pongTimeoutMs: 10_000,
      maxClientPings: 1_440,
      maxIncomingControlFrames: 4_096,
      maxIncomingMessages: 100,
      maxPayloadBytes: 1_048_576,
      cleanupTimeoutMs: 5_000,
      maxReconnects: 1,
      reconnectDelayMs: 1_000,
    });
    expect(EIGHT_HOUR_RECONNECT_WATCH_LIMITS).toEqual({
      ...FOUR_HOUR_RECONNECT_WATCH_LIMITS,
      watchCeilingMs: FOUR_HOUR_RECONNECT_WATCH_LIMITS.watchCeilingMs * 2,
      maxClientPings: FOUR_HOUR_RECONNECT_WATCH_LIMITS.maxClientPings * 2,
      maxIncomingControlFrames: FOUR_HOUR_RECONNECT_WATCH_LIMITS.maxIncomingControlFrames * 2,
    });
    // One ping per interval fits the whole watch exactly.
    expect(EIGHT_HOUR_RECONNECT_WATCH_LIMITS.maxClientPings).toBe(
      EIGHT_HOUR_RECONNECT_WATCH_LIMITS.watchCeilingMs /
        EIGHT_HOUR_RECONNECT_WATCH_LIMITS.pingIntervalMs,
    );
    // The earlier sets are untouched.
    expect(FOUR_HOUR_RECONNECT_WATCH_LIMITS).toEqual({
      ...FOUR_HOUR_CREATION_WATCH_LIMITS,
      maxReconnects: 1,
      reconnectDelayMs: 1_000,
    });
    expect(FOUR_HOUR_CREATION_WATCH_LIMITS).toMatchObject({
      watchCeilingMs: 14_400_000,
      maxClientPings: 720,
      maxIncomingControlFrames: 2_048,
    });
    expect(DEFAULT_CREATION_WATCH_LIMITS).toMatchObject({
      watchCeilingMs: 900_000,
      maxClientPings: 45,
      maxIncomingControlFrames: 128,
    });
    // The collector accepts the set (construction is inert).
    expect(
      () =>
        new BoundedAmmV4CreationWatch({
          wssUrl: "wss://valid.url",
          transportFactory: () => new MockKeepaliveTransport(),
          limits: EIGHT_HOUR_RECONNECT_WATCH_LIMITS,
        }),
    ).not.toThrow();
  });

  it("EH-02: a quiet eight hours ends at 28,800 s with 1,439 matched pongs on one connection and passes only the eight-hour history rules", async () => {
    const w = startEightHour();
    const t1 = ackFirst(w);
    at(w.vEnv, CEILING_8H);
    const r = await w.promise;
    expect(r.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(r.reason).toBe(
      "Watch duration ceiling reached (28800000 ms) with no qualifying notification observed",
    );
    const o = r.observations;
    expect(o.durationMs).toBe(CEILING_8H);
    expect(o.clientPingsSentCount).toBe(1_439);
    expect(o.matchedPongsCount).toBe(1_439);
    expect(o.incomingControlFramesCount).toBe(1_439);
    expect(o.messagesReceivedCount).toBe(1);
    expect(o.reconnectsUsed).toBe(0);
    expect(o.connections).toHaveLength(1);
    expect(o.subscribedMs).toBe(CEILING_8H - 300);
    expect(o.events[0]).toMatchObject({
      type: "WATCH_STARTED",
      details: { watchCeilingMs: CEILING_8H },
    });
    expect(w.calls()).toBe(1);
    expect(t1.closeCalls).toHaveLength(1);
    expect(o.cleanupSettled).toBe(true);
    expect(w.vEnv.pendingTimerCount()).toBe(0);
    expect(underEightHour(r)).toEqual([]);
    for (const p of EARLIER_LONG_POLICIES) {
      expect(historyUnder(r, p), p.id).toEqual(
        expect.arrayContaining(["WATCH_STARTED_CEILING_MISMATCH", "DURATION_EXCEEDS_CEILING"]),
      );
    }
  });

  it("EH-03: the 1,440-ping limit is enforced on its own: with only a longer ceiling, the 1,441st ping stops the watch", async () => {
    const w = startReconnect({
      limits: { ...EIGHT_HOUR_RECONNECT_WATCH_LIMITS, watchCeilingMs: 28_900_000 },
    });
    ackFirst(w);
    at(w.vEnv, 28_900_000);
    const r = await w.promise;
    expect(r.status).toBe("CLIENT_PING_LIMIT_EXCEEDED");
    expect(r.observations.clientPingsSentCount).toBe(1_440);
    expect(r.observations.durationMs).toBeGreaterThan(CEILING_8H);
    expect(r.observations.durationMs).toBeLessThanOrEqual(28_820_300);
  });

  it("EH-04: the 4,096 control-frame ceiling: 2,657 server pings and 1,439 pongs fit a quiet eight hours; one more frame terminates", async () => {
    const fit = startEightHour();
    const f1 = ackFirst(fit);
    for (let i = 0; i < 2_657; i++) f1.emitServerPing();
    at(fit.vEnv, CEILING_8H);
    const rf = await fit.promise;
    expect(rf.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(rf.observations.incomingControlFramesCount).toBe(4_096);
    expect(rf.observations.matchedPongsCount).toBe(1_439);
    expect(underEightHour(rf)).toEqual([]);

    const over = startEightHour();
    const o1 = ackFirst(over);
    for (let i = 0; i < 2_658; i++) o1.emitServerPing();
    at(over.vEnv, CEILING_8H);
    const ro = await over.promise;
    expect(ro.status).toBe("CONTROL_FRAME_LIMIT_EXCEEDED");
    expect(ro.observations.incomingControlFramesCount).toBe(4_097);
    expect(ro.observations.clientPingsSentCount).toBe(1_439);
    expect(ro.observations.durationMs).toBe(28_780_000);
    expect(underEightHour(ro)).toEqual([]);
    // Under the four-hour limits the same frames are far over the ceiling.
    expect(historyUnder(ro, WATCH_RUN_POLICY_4H_R1_M210)).toContain(
      "CONTROL_FRAME_LIMIT_INCONSISTENT",
    );
  });

  it("EH-05: near the original eight-hour deadline a reconnect is cut off by it during the delay, the connect and the acknowledgement wait", async () => {
    // During the delay: nothing reopens.
    const a = loseNearEightHourCeiling(500);
    at(a.vEnv, CEILING_8H);
    const ra = await a.promise;
    expect(ra.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(ra.reason).toBe(
      "Watch duration ceiling reached (28800000 ms) during reconnect (no transport reopened) with no qualifying notification observed",
    );
    expect(a.calls()).toBe(1);
    expect(ra.observations.durationMs).toBe(CEILING_8H);
    expect(ra.observations.subscriptionId).toBeNull();
    expect(ra.observations.disconnectedIntervals).toEqual([
      {
        fromMs: T0 + CEILING_8H - 500,
        toMs: T0 + CEILING_8H,
        durationMs: 500,
        endedBy: "WATCH_ENDED",
      },
    ]);
    expect(a.vEnv.pendingTimerCount()).toBe(0);
    expect(underEightHour(ra)).toEqual([]);

    // Lost exactly one delay before the deadline: the reconnect would start at the deadline, so
    // nothing reopens.
    const e = loseNearEightHourCeiling(1_000);
    at(e.vEnv, CEILING_8H);
    const re = await e.promise;
    expect(re.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(e.calls()).toBe(1);
    expect(re.observations.durationMs).toBe(CEILING_8H);
    expect(underEightHour(re)).toEqual([]);

    // During the connect: the replacement never opens; its acknowledgement deadline is the
    // original deadline, not attempt + 5 s.
    const b = loseNearEightHourCeiling(3_000);
    b.vEnv.advanceTime(1_000);
    expect(b.calls()).toBe(2);
    at(b.vEnv, CEILING_8H);
    const rb = await b.promise;
    expect(rb.reason).toBe(
      "Watch duration ceiling reached (28800000 ms) during reconnect (connection 2 opening) with no qualifying notification observed",
    );
    expect(rb.observations.connections?.[1]).toMatchObject({
      attemptedAtMs: T0 + CEILING_8H - 2_000,
      ackDeadlineAtMs: T0 + CEILING_8H,
      openedAtMs: null,
    });
    expect(b.transports[1]!.sentMessages).toEqual([]);
    expect(b.transports[1]!.closeCalls).toHaveLength(1);
    expect(underEightHour(rb)).toEqual([]);

    // During the acknowledgement wait.
    const c = loseNearEightHourCeiling(3_000);
    c.vEnv.advanceTime(1_100);
    c.transports[1]!.emitOpen();
    at(c.vEnv, CEILING_8H);
    const rc = await c.promise;
    expect(rc.reason).toBe(
      "Watch duration ceiling reached (28800000 ms) during reconnect (connection 2 awaiting its acknowledgement) with no qualifying notification observed",
    );
    expect(c.transports[1]!.sentMessages).toEqual([reviewedSubscriptionPayload(2)]);
    expect(underEightHour(rc)).toEqual([]);
    // None of these late histories passes as a four-hour run.
    for (const r of [ra, re, rb, rc]) {
      expect(historyUnder(r, WATCH_RUN_POLICY_4H_R1_M210)).toContain(
        "WATCH_STARTED_CEILING_MISMATCH",
      );
    }
  });

  it("EH-06: a reconnect seven hours in keeps the original deadline: a quiet replacement ends at 28,800 s and a capture 1 s before it is bound to the new acknowledgement", async () => {
    const lostAt = 7 * 3_600_000;
    // Quiet: the replacement runs to the original deadline, not loss + 8 h.
    const q = startEightHour();
    const q1 = ackFirst(q);
    at(q.vEnv, lostAt);
    q1.emitClose(1001, "");
    reconnectAndAck(q, 4242, lostAt);
    at(q.vEnv, CEILING_8H);
    const rq = await q.promise;
    expect(rq.status).toBe("NO_QUALIFYING_NOTIFICATION_OBSERVED");
    expect(rq.observations.durationMs).toBe(CEILING_8H);
    expect(rq.observations.reconnectsUsed).toBe(1);
    expect(rq.observations.connections?.[1]).toMatchObject({
      attemptedAtMs: T0 + lostAt + 1_000,
      ackDeadlineAtMs: T0 + lostAt + 6_000,
      endedAtMs: T0 + CEILING_8H,
      endedBy: "WATCH_TERMINATED",
    });
    expect(rq.observations.disconnectedIntervals).toEqual([
      {
        fromMs: T0 + lostAt,
        toMs: T0 + lostAt + 1_300,
        durationMs: 1_300,
        endedBy: "REACKNOWLEDGED",
      },
    ]);
    expect(rq.observations.subscribedMs).toBe(CEILING_8H - 300 - 1_300);
    expect(q.vEnv.pendingTimerCount()).toBe(0);
    expect(underEightHour(rq)).toEqual([]);

    // A capture on the replacement 1 s before the deadline.
    const c = startEightHour();
    const c1 = ackFirst(c);
    at(c.vEnv, lostAt);
    c1.emitClose(1001, "");
    const c2 = reconnectAndAck(c, 5151, lostAt);
    at(c.vEnv, CEILING_8H - 1_000);
    c2.emitMessage(creationOn(5151));
    const rc = await c.promise;
    expect(rc.status).toBe("NOTIFICATION_CAPTURED");
    expect(rc.notification?.receivedAtMs).toBe(T0 + CEILING_8H - 1_000);
    expect(rc.observations.subscriptionId).toBe(5151);
    expect(underEightHour(rc)).toEqual([]);
    expect(
      validateWatchedDiscoveryEvidence(rc, {
        watchPolicy: EIGHT_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      }),
    ).toMatchObject({ ok: true });
    // Never valid as a four-hour capture (it came after the four-hour ceiling).
    expect(
      validateWatchedDiscoveryEvidence(rc, {
        watchPolicy: FOUR_HOUR_RECONNECT_DELAYED_MARKET_REVIEWED_WATCH_POLICY,
      }),
    ).toMatchObject({ ok: false });
  });

  it("EH-07: a second loss stays terminal under the eight-hour limits: no third connection, TRANSPORT_CLOSED at once", async () => {
    const w = startEightHour();
    const t1 = ackFirst(w);
    at(w.vEnv, 3 * 3_600_000);
    t1.emitClose(1001, "");
    const t2 = reconnectAndAck(w, 4242, 3 * 3_600_000);
    at(w.vEnv, 7.5 * 3_600_000);
    t2.emitClose(1006, "");
    const r = await w.promise;
    expect(r.status).toBe("TRANSPORT_CLOSED");
    expect(r.observations.durationMs).toBe(27_000_000);
    expect(r.observations.reconnectsUsed).toBe(1);
    w.vEnv.advanceTime(60_000);
    expect(w.calls()).toBe(2);
    expect(w.overlapping()).toBe(0);
    expect(w.vEnv.pendingTimerCount()).toBe(0);
    expect(underEightHour(r)).toEqual([]);
  });
});
