/**
 * SYNTHETIC WebSocket transports with the `ws` open contract of WsWebSocketTransport (offline tests only).
 *
 * The shared PAPER harness mock replays `open` to every listener and never refuses a send, so it cannot show
 * a send made before the socket opens. This wrapper adds that contract around any in-memory transport:
 *  - readyState is CONNECTING (0) until ONE `open` event, `openDelayMs` of virtual time after creation; OPEN
 *    (1) afterwards; CLOSED (3) after a close. A listener registered after `open` never receives it.
 *  - send() and ping() throw `[WEBSOCKET_NOT_OPEN] ...` unless OPEN, as WsWebSocketTransport does.
 *  - mode "already-open": OPEN at creation and no `open` event at all (a socket handed over connected).
 *  - failSendOn / failPingOn: send() or ping() throws even while OPEN (a genuine send failure).
 *  - failWith(): an `error` event, then the inner transport's 1006 close (as `ws` reports a reset).
 *  - ignoreCloseOn: close() is recorded but has no effect, so a late `open` and late frames still arrive
 *    (the strictest case for a socket the client has given up on).
 *  - holdMessagesUntilMs: incoming frames on a connection are delivered no earlier than that virtual
 *    time (a late acknowledgement); `holdLate` delivers them after the timers due at the same ms.
 *  - openLate: the `open` event fires after the timers due at the same ms (by default it fires before
 *    any timer scheduled after the socket was created).
 *  - openAtMs: an `open` for a connection at an absolute virtual time, scheduled when the factory is
 *    created, so it fires before every timer due at that ms that was scheduled later (for example a
 *    provider's lifetime deadline).
 * Every send and ping attempt and every close request is recorded with its connection and time. No network.
 */
import type { ISolanaKeepaliveWebSocketTransport } from "./RaydiumTransportObservationProbe.js";

export const WS_CONNECTING = 0;
export const WS_OPEN = 1;
export const WS_CLOSED = 3;
export const NOT_OPEN_MESSAGE =
  "[WEBSOCKET_NOT_OPEN] Cannot send message: socket is not in OPEN state";
export const NOT_OPEN_PING_MESSAGE =
  "[WEBSOCKET_NOT_OPEN] Cannot send ping: socket is not in OPEN state";
export const SYNTHETIC_SEND_FAILURE = "SYNTHETIC send failure on an open socket";
export const SYNTHETIC_PING_FAILURE = "SYNTHETIC ping failure on an open socket";

export interface ContractScheduler {
  readonly now: number;
  add(fn: () => void, ms: number, owner: "provider" | "harness", late?: boolean): number;
}

export interface CloseRequest {
  readonly connection: number;
  readonly atMs: number;
  readonly readyState: number;
  readonly code: number | null;
  readonly reason: string | null;
  readonly honoured: boolean;
}

export interface WireAttempt {
  readonly connection: number;
  readonly kind: "SEND" | "PING";
  readonly atMs: number;
  readonly readyState: number;
  readonly outcome: "DISPATCHED" | "THREW";
  readonly error: string | null;
  /** JSON-RPC method and id of a sent frame (null for pings or unparseable data). */
  readonly method: string | null;
  readonly id: number | null;
}

export interface ContractConnection {
  readonly connection: number;
  readonly createdAtMs: number;
  openedAtMs: number | null;
  closedAtMs: number | null;
  readonly transport: ContractTransport;
}

export interface ContractTransport extends ISolanaKeepaliveWebSocketTransport {
  readonly readyState: number;
  /** An `error` event, then the inner transport's 1006 close (when it has one). */
  failWith(message: string): void;
}

export interface WsContractOptions {
  readonly sched: ContractScheduler;
  /** Creates the wrapped in-memory transport (for example the shared harness factory). */
  readonly inner: () => ISolanaKeepaliveWebSocketTransport & { emitClose?: () => void };
  readonly mode?: "connecting" | "already-open";
  /** Virtual time from creation to the single `open` event (mode "connecting"). Default 50 ms. */
  readonly openDelayMs?: number | ((connection: number) => number);
  /** The `open` event fires after the timers due at the same virtual ms. */
  readonly openLate?: boolean;
  /** Opens connection `connection` at absolute virtual `atMs` (if it is still CONNECTING then). */
  readonly openAtMs?: readonly { readonly connection: number; readonly atMs: number }[];
  readonly failSendOn?: (connection: number) => boolean;
  readonly failPingOn?: (connection: number) => boolean;
  readonly ignoreCloseOn?: (connection: number) => boolean;
  /** Absolute virtual time before which incoming frames on the connection are held. */
  readonly holdMessagesUntilMs?: (connection: number) => number | undefined;
  readonly holdLate?: boolean;
}

export function createWsContractFactory(opts: WsContractOptions) {
  const attempts: WireAttempt[] = [];
  const connections: ContractConnection[] = [];
  const closeRequests: CloseRequest[] = [];
  const openers = new Map<number, () => void>();
  for (const o of opts.openAtMs ?? []) {
    opts.sched.add(() => openers.get(o.connection)?.(), o.atMs - opts.sched.now, "harness");
  }

  const create = (): ContractTransport => {
    const index = connections.length + 1;
    const inner = opts.inner();
    const openListeners: (() => void)[] = [];
    const errorListeners: ((err: Error) => void)[] = [];
    let readyState = opts.mode === "already-open" ? WS_OPEN : WS_CONNECTING;
    const entry: ContractConnection = {
      connection: index,
      createdAtMs: opts.sched.now,
      openedAtMs: opts.mode === "already-open" ? opts.sched.now : null,
      closedAtMs: null,
      transport: undefined as unknown as ContractTransport,
    };
    // Registered first, so every later close listener already sees CLOSED.
    inner.on("close", () => {
      readyState = WS_CLOSED;
      entry.closedAtMs ??= opts.sched.now;
    });
    const open = () => {
      if (readyState !== WS_CONNECTING) return;
      readyState = WS_OPEN;
      entry.openedAtMs = opts.sched.now;
      for (const listener of [...openListeners]) listener();
    };
    openers.set(index, open);
    if (opts.mode !== "already-open") {
      opts.sched.add(
        open,
        typeof opts.openDelayMs === "function" ? opts.openDelayMs(index) : (opts.openDelayMs ?? 50),
        "harness",
        opts.openLate === true,
      );
    }
    const attempt = (
      kind: "SEND" | "PING",
      data: string | null,
      failOpen: boolean,
      failOpenMessage: string,
      notOpenMessage: string,
    ): void => {
      let method: string | null = null;
      let id: number | null = null;
      if (data !== null) {
        try {
          const parsed = JSON.parse(data) as { method?: unknown; id?: unknown };
          method = typeof parsed.method === "string" ? parsed.method : null;
          id = typeof parsed.id === "number" ? parsed.id : null;
        } catch {
          // not JSON: recorded without method and id
        }
      }
      const error = readyState !== WS_OPEN ? notOpenMessage : failOpen ? failOpenMessage : null;
      attempts.push({
        connection: index,
        kind,
        atMs: opts.sched.now,
        readyState,
        outcome: error === null ? "DISPATCHED" : "THREW",
        error,
        method,
        id,
      });
      if (error !== null) throw new Error(error);
    };
    const transport: ContractTransport = {
      get readyState() {
        return readyState;
      },
      send(data: string) {
        attempt(
          "SEND",
          data,
          opts.failSendOn?.(index) === true,
          SYNTHETIC_SEND_FAILURE,
          NOT_OPEN_MESSAGE,
        );
        inner.send(data);
      },
      close(code?: number, reason?: string) {
        const honoured = opts.ignoreCloseOn?.(index) !== true;
        closeRequests.push({
          connection: index,
          atMs: opts.sched.now,
          readyState,
          code: code ?? null,
          reason: reason ?? null,
          honoured,
        });
        if (honoured) inner.close(code, reason);
      },
      ping(data?: Buffer, cb?: (err?: Error) => void) {
        attempt(
          "PING",
          null,
          opts.failPingOn?.(index) === true,
          SYNTHETIC_PING_FAILURE,
          NOT_OPEN_PING_MESSAGE,
        );
        inner.ping?.(data, cb);
      },
      on: ((event: string, listener: (...args: never[]) => void) => {
        if (event === "open") openListeners.push(listener as () => void);
        else if (event === "error") errorListeners.push(listener as (err: Error) => void);
        else if (event === "message" && opts.holdMessagesUntilMs?.(index) !== undefined) {
          const until = opts.holdMessagesUntilMs(index)!;
          const deliver = listener as (data: string | Buffer) => void;
          inner.on("message", (data: string | Buffer) => {
            if (opts.sched.now >= until) deliver(data);
            else
              opts.sched.add(() => deliver(data), until - opts.sched.now, "harness", opts.holdLate);
          });
        } else (inner.on as (e: string, l: (...args: never[]) => void) => void)(event, listener);
      }) as ISolanaKeepaliveWebSocketTransport["on"],
      failWith(message: string) {
        for (const listener of [...errorListeners]) listener(new Error(message));
        inner.emitClose?.();
      },
    };
    (entry as { transport: ContractTransport }).transport = transport;
    connections.push(entry);
    return transport;
  };

  return {
    create,
    attempts,
    connections,
    closeRequests,
    sends: (connection?: number) =>
      attempts.filter(
        (a) => a.kind === "SEND" && (connection === undefined || a.connection === connection),
      ),
  };
}
