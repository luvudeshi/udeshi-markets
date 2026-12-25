import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FLUSH_MS,
  StreamConnection,
  GONE,
  retryDelay,
  type ConnectionState,
  type SocketLike,
  type StreamFocus,
} from "./connection";
import { MANUAL_TRADER_ID } from "../types";
import type { StreamMessage } from "./messages";

class FakeSocket implements SocketLike {
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closedWith: number | null = null;
  readonly sent: unknown[] = [];
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number) {
    this.closedWith = code ?? 1000;
  }
  /** One frame: these messages, or text as it is. */
  receive(...messages: object[] | [string]) {
    const [first] = messages;
    this.onmessage?.({ data: typeof first === "string" ? first : JSON.stringify(messages) });
  }
  drop(code: number, reason = "") {
    this.onclose?.({ code, reason });
  }
}

const SNAPSHOT = {
  type: "snapshot",
  run: 0,
  bar_interval_seconds: 1,
  simulation: { state: "running" },
  markets: [],
  focus: { symbol: "ACME", interval_seconds: 5, book: { bids: [], asks: [] }, bars: [] },
  agents: [],
  news: [],
  events: [],
};
const TICK = { type: "simulation", time_seconds: 1 };
const FOCUS: StreamFocus = { symbol: null, intervalSeconds: 5 };

/** An execution as the wire has it: [id, time, price, ticks, quantity, side, buyer, seller]. */
const trades = (buyer: number) => ({
  type: "trades",
  symbol: "ACME",
  trades: [[1, 1, 100, 10_000, 1, 1, buyer, 2]],
});

function harness() {
  const sockets: FakeSocket[] = [];
  const batches: StreamMessage[][] = [];
  const states: [ConnectionState, string | null][] = [];
  const codes: (number | undefined)[] = [];
  const invalid: unknown[] = [];
  const connection = new StreamConnection(
    ({ symbol, intervalSeconds }) => `ws://test/${symbol}/${intervalSeconds}`,
    {
      onMessages: (messages) => batches.push(messages),
      onState: (state, detail, code) => {
        states.push([state, detail]);
        codes.push(code);
      },
      onInvalid: (data) => invalid.push(data),
    },
    FOCUS,
    (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
  );
  return { connection, sockets, batches, states, codes, invalid };
}

describe("StreamConnection", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("goes live on the snapshot, then batches updates", () => {
    const { connection, sockets, batches, states } = harness();
    connection.start();
    expect(states).toEqual([["connecting", null]]);
    const socket = sockets[0]!;
    socket.receive(SNAPSHOT);
    expect(states.at(-1)).toEqual(["live", null]);
    expect(batches).toHaveLength(1); // At once: the user is waiting for it.
    socket.receive(TICK, { type: "market", symbol: "ACME" });
    vi.advanceTimersByTime(FLUSH_MS / 2);
    socket.receive(TICK);
    expect(batches).toHaveLength(1);
    vi.advanceTimersByTime(FLUSH_MS / 2);
    expect(batches).toHaveLength(2);
    expect(batches[1]?.map((m) => m.type)).toEqual(["simulation", "market", "simulation"]);
  });

  it("delivers about ten batches a second, whatever the server's rate", () => {
    const { connection, sockets, batches } = harness();
    connection.start();
    sockets[0]!.receive(SNAPSHOT);
    for (let elapsed = 0; elapsed < 10_000; elapsed += 20) {
      vi.advanceTimersByTime(20);
      sockets[0]!.receive(TICK);
    }
    vi.advanceTimersByTime(FLUSH_MS);
    expect(batches.length).toBeGreaterThan(80);
    expect(batches.length).toBeLessThanOrEqual(115);
    expect(batches.flat()).toHaveLength(501); // None lost.
  });

  it("does not make the user wait for a change of state or a trade of their own", () => {
    const { connection, sockets, batches } = harness();
    connection.start();
    const socket = sockets[0]!;
    socket.receive(SNAPSHOT);
    socket.receive({ type: "simulation", state: "running" }, trades(1)); // Neither.
    expect(batches).toHaveLength(1);
    socket.receive({ type: "simulation", state: "paused" });
    expect(batches).toHaveLength(2); // With what was waiting, in order.
    expect(batches[1]?.map((m) => m.type)).toEqual(["simulation", "trades", "simulation"]);
    socket.receive(trades(MANUAL_TRADER_ID));
    expect(batches).toHaveLength(3);
    socket.receive({ type: "focus", ...SNAPSHOT.focus });
    expect(batches).toHaveLength(4);
    vi.advanceTimersByTime(60_000);
    expect(batches).toHaveLength(4);
  });

  it("asks for another focus only when it is not what the server sends", () => {
    const { connection, sockets } = harness();
    connection.start();
    const socket = sockets[0]!;
    expect(socket.url).toBe("ws://test/null/5");
    socket.receive(SNAPSHOT);
    connection.setFocus({ symbol: "ACME", intervalSeconds: 5 }); // What the server chose.
    expect(socket.sent).toEqual([]);
    connection.setFocus({ symbol: "NOVA", intervalSeconds: 5 });
    connection.setFocus({ symbol: "NOVA", intervalSeconds: 5 });
    expect(socket.sent).toEqual([{ type: "focus", symbol: "NOVA", interval_seconds: 5 }]);
    socket.drop(1006);
    connection.setFocus({ symbol: "NOVA", intervalSeconds: 60 }); // For the next connection.
    vi.advanceTimersByTime(retryDelay(0));
    const second = sockets[1]!;
    expect(second.url).toBe("ws://test/NOVA/60");
    connection.setFocus({ symbol: "ACME", intervalSeconds: 60 }); // Changed on the way.
    expect(second.sent).toEqual([]);
    second.receive({ ...SNAPSHOT, focus: { ...SNAPSHOT.focus, symbol: "NOVA" } });
    expect(second.sent).toEqual([{ type: "focus", symbol: "ACME", interval_seconds: 60 }]);
  });

  it("pauses without losing what arrived, and resumes at once", () => {
    const { connection, sockets, batches, states } = harness();
    connection.start();
    sockets[0]!.receive(SNAPSHOT);
    sockets[0]!.receive(TICK);
    connection.pause();
    expect(batches).toHaveLength(2);
    expect(sockets[0]!.closedWith).toBe(1000);
    expect(states.at(-1)).toEqual(["paused", null]);
    sockets[0]!.drop(1000);
    vi.advanceTimersByTime(600_000);
    expect(sockets).toHaveLength(1);
    connection.resume();
    expect(sockets).toHaveLength(2);
    expect(states.at(-1)).toEqual(["reconnecting", null]);
    connection.resume(); // Already connecting.
    expect(sockets).toHaveLength(2);
    sockets[1]!.receive(SNAPSHOT);
    expect(states.at(-1)).toEqual(["live", null]);
  });

  it("resumes instead of waiting for the next retry, but never after the end", () => {
    const { connection, sockets, states } = harness();
    connection.start();
    for (let drop = 0; drop < 6; drop += 1) {
      sockets.at(-1)!.drop(1006);
      if (drop < 5) vi.advanceTimersByTime(retryDelay(drop));
    }
    const count = sockets.length;
    connection.resume();
    expect(sockets).toHaveLength(count + 1);
    sockets.at(-1)!.drop(4404, "gone");
    connection.pause();
    connection.resume();
    expect(sockets).toHaveLength(count + 1);
    expect(states.at(-1)).toEqual(["closed", "gone"]);
  });

  it("reports frames that are not known messages", () => {
    const { connection, sockets, batches, invalid } = harness();
    connection.start();
    sockets[0]!.receive("not json");
    sockets[0]!.receive({ type: "mystery" });
    vi.advanceTimersByTime(FLUSH_MS);
    expect(invalid).toHaveLength(2);
    expect(batches).toEqual([]);
  });

  it("reconnects with backoff after a drop, and delivers what arrived first", () => {
    const { connection, sockets, batches, states } = harness();
    connection.start();
    sockets[0]!.receive(SNAPSHOT);
    sockets[0]!.receive(TICK);
    sockets[0]!.drop(1006);
    expect(batches).toHaveLength(2); // Flushed on close.
    expect(states.at(-1)).toEqual(["reconnecting", null]);
    vi.advanceTimersByTime(retryDelay(0) - 1);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    sockets[1]!.drop(1006);
    vi.advanceTimersByTime(retryDelay(1));
    expect(sockets).toHaveLength(3);
    expect(retryDelay(10)).toBe(5_000);
  });

  it("stops for good when the simulation is unknown, full or deleted", () => {
    const unknown = harness();
    unknown.connection.start();
    unknown.sockets[0]!.drop(4404, "no simulation with id 'x'");
    vi.advanceTimersByTime(60_000);
    expect(unknown.sockets).toHaveLength(1);
    expect(unknown.states.at(-1)).toEqual(["closed", "no simulation with id 'x'"]);
    expect(unknown.codes.at(-1)).toBe(GONE);

    const full = harness();
    full.connection.start();
    full.sockets[0]!.drop(4429, "too many viewers");
    vi.advanceTimersByTime(60_000);
    expect(full.sockets).toHaveLength(1);
    expect(full.states.at(-1)).toEqual(["closed", "too many viewers"]);
    expect(full.codes.at(-1)).toBe(4429);

    const deleted = harness();
    deleted.connection.start();
    deleted.sockets[0]!.receive(SNAPSHOT);
    deleted.sockets[0]!.receive({ type: "closed" });
    deleted.sockets[0]!.drop(1000);
    vi.advanceTimersByTime(60_000);
    expect(deleted.sockets).toHaveLength(1);
    expect(deleted.states.at(-1)?.[0]).toBe("closed");
    expect(deleted.codes.at(-1)).toBe(GONE); // However the socket was closed.
  });

  it("takes the message's word for it when a proxy keeps the close to itself", () => {
    for (const [message, code, reason] of [
      [{ type: "closed", code: 4404, reason: "no such market" }, GONE, "no such market"],
      [{ type: "closed", code: 4429, reason: "too many viewers" }, 4429, "too many viewers"],
      [{ type: "closed" }, GONE, "the simulation was deleted"],
    ] as const) {
      const { connection, sockets, states, codes } = harness();
      connection.start();
      sockets[0]!.receive(message);
      expect(states.at(-1)).toEqual(["closed", reason]);
      expect(codes.at(-1)).toBe(code);
      connection.resume();
      vi.advanceTimersByTime(60_000);
      expect(sockets).toHaveLength(1);
    }
  });

  it("stop() closes the socket and never reconnects", () => {
    const { connection, sockets, batches } = harness();
    connection.start();
    sockets[0]!.receive(SNAPSHOT);
    sockets[0]!.receive(TICK);
    connection.stop();
    expect(sockets[0]!.closedWith).toBe(1000);
    sockets[0]!.drop(1000); // The browser's close event arrives afterwards.
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(batches).toHaveLength(1); // Pending messages are dropped.
  });
});
