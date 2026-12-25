/**
 * One WebSocket connection to a simulation's stream, independent of React.
 *
 * - Messages are delivered in batches, about ten a second and aligned to animation frames, so
 *   a burst of updates becomes one state change and one render. What the user is waiting for
 *   (a snapshot, a change of state or of focus, an event, a trade of their own) is delivered at once.
 * - A dropped connection is retried with exponential backoff. The server starts every
 *   connection with a snapshot, which replaces whatever the client held, so nothing is lost.
 * - It is not retried when the server says the simulation or a symbol does not exist (close
 *   codes 4404 and 4400), that it already has as many viewers as it may (4429), or that the
 *   simulation was deleted. A `closed` message says each of these too, and is enough: a proxy
 *   may never pass on the server's close.
 * - `pause()` closes it until `resume()`: a hidden tab needs no stream.
 */
import { takeEarlySocket } from "../early";
import { MANUAL_TRADER_ID } from "../types";
import { parseFrame, type ClosedMessage, type StreamMessage } from "./messages";

export type ConnectionState = "idle" | "connecting" | "live" | "reconnecting" | "paused" | "closed";

/** Least time between two batches. With the server's frames 50 or 100 ms apart and the wait for
 * an animation frame, this comes to about ten batches a second. */
export const FLUSH_MS = 90;
/** A frame the browser never paints (a tab being hidden) must not hold messages back. */
const FRAME_TIMEOUT_MS = 100;
export const MAX_RETRY_MS = 5_000;
/** The server has no such simulation (docs/api.md), which is also how a deleted one is reported. */
export const GONE = 4404;
const FINAL_CLOSE_CODES = new Set([4400, GONE, 4429]);

/** What the stream sends books and bars for. */
export interface StreamFocus {
  symbol: string | null;
  intervalSeconds: number | null;
}

export interface ConnectionCallbacks {
  onMessages(messages: StreamMessage[]): void;
  /** ``code`` is why a connection is ``closed`` for good. */
  onState(state: ConnectionState, detail: string | null, code?: number): void;
  /** Something that is not a known message (reported, then ignored). */
  onInvalid?(data: unknown): void;
}

/** The parts of the browser's WebSocket used here, so tests can substitute a fake. */
export interface SocketLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}
export type SocketFactory = (url: string) => SocketLike;

const browserSocket: SocketFactory = (url) =>
  takeEarlySocket(url) ?? (new WebSocket(url) as unknown as SocketLike);

export function retryDelay(attempt: number): number {
  return Math.min(MAX_RETRY_MS, 250 * 2 ** attempt);
}

function sameFocus(a: StreamFocus, b: StreamFocus): boolean {
  return a.symbol === b.symbol && a.intervalSeconds === b.intervalSeconds;
}

/** Runs ``work`` on the next animation frame (at once where there are none); returns a cancel. */
function onNextFrame(work: () => void): () => void {
  if (typeof requestAnimationFrame !== "function" || document.hidden) {
    work();
    return () => {};
  }
  const run = () => {
    cancel();
    work();
  };
  const frame = requestAnimationFrame(run);
  const timer = setTimeout(run, FRAME_TIMEOUT_MS);
  const cancel = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  return cancel;
}

export class StreamConnection {
  private socket: SocketLike | null = null;
  private live = false; // This socket has delivered its snapshot.
  private wasLive = false; // Some socket has.
  private buffer: StreamMessage[] = [];
  private lastFlush = Number.NEGATIVE_INFINITY;
  private cancelFlush: (() => void) | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private stopped = false;
  private paused = false;
  private ended = false;
  private state: string | null = null;
  /** What the server last said, or was told, this connection looks at. */
  private serverFocus: StreamFocus;

  /** ``url`` gives the address for a focus: every connection starts with the current one. */
  constructor(
    private readonly url: (focus: StreamFocus) => string,
    private readonly callbacks: ConnectionCallbacks,
    private focus: StreamFocus = { symbol: null, intervalSeconds: null },
    private readonly createSocket: SocketFactory = browserSocket,
  ) {
    this.serverFocus = focus;
  }

  start(): void {
    this.stopped = false;
    this.open();
  }

  /** Closes the connection for good; pending messages are dropped. */
  stop(): void {
    this.stopped = true;
    this.buffer = [];
    this.disconnect("client closed");
  }

  /** Closes the connection until ``resume``, keeping what it delivered. */
  pause(): void {
    if (this.stopped || this.paused || this.ended) return;
    this.paused = true;
    this.flush();
    this.disconnect("hidden");
    this.callbacks.onState("paused", null);
  }

  /** Reconnects now: after ``pause``, or instead of waiting for the next retry. */
  resume(): void {
    if (this.stopped || this.ended) return;
    this.paused = false;
    if (this.socket !== null) return;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.attempt = 0;
    this.open();
  }

  /** Changes what books and bars are sent for. */
  setFocus(focus: StreamFocus): void {
    if (sameFocus(focus, this.focus) && sameFocus(focus, this.serverFocus)) return;
    this.focus = focus;
    if (this.live) this.sendFocus(); // Else the snapshot's arrival does it.
  }

  private sendFocus(): void {
    const { symbol, intervalSeconds } = this.focus;
    if (symbol === null || sameFocus(this.focus, this.serverFocus)) return;
    this.serverFocus = this.focus;
    this.socket?.send(
      JSON.stringify({ type: "focus", symbol, interval_seconds: intervalSeconds ?? undefined }),
    );
  }

  private disconnect(reason: string): void {
    this.cancelFlush?.();
    this.cancelFlush = null;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.live = false;
    socket?.close(1000, reason);
  }

  private open(): void {
    this.retryTimer = null;
    this.live = false;
    this.callbacks.onState(
      this.attempt === 0 && !this.wasLive ? "connecting" : "reconnecting",
      null,
    );
    const requested = this.focus;
    const socket = this.createSocket(this.url(this.focus));
    this.socket = socket;
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      const messages = parseFrame(event.data, this.callbacks.onInvalid);
      if (messages.length === 0) return;
      this.buffer.push(...messages);
      let urgent = false;
      let closed: ClosedMessage | null = null;
      for (const message of messages) {
        if (message.type === "snapshot") {
          this.attempt = 0;
          this.live = this.wasLive = true;
          this.callbacks.onState("live", null);
          const { symbol, interval_seconds } = message.focus;
          this.serverFocus = { symbol, intervalSeconds: interval_seconds };
          if (this.focus !== requested) this.sendFocus(); // It changed while connecting.
        } else if (message.type === "closed") {
          closed = message;
        }
        urgent = this.isUrgent(message) || urgent;
      }
      if (urgent) this.flush();
      else this.scheduleFlush();
      if (closed !== null && this.socket === socket) {
        this.disconnect("ended");
        this.end(closed.code, closed.reason);
      }
    };
    socket.onerror = () => {
      // A close event always follows; the retry is decided there.
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.live = false;
      this.flush();
      if (this.stopped) return;
      if (FINAL_CLOSE_CODES.has(event.code)) {
        this.end(event.code, event.reason);
        return;
      }
      this.callbacks.onState("reconnecting", event.reason || null);
      this.retryTimer = setTimeout(() => this.open(), retryDelay(this.attempt));
      this.attempt += 1;
    };
  }

  /** The server will not serve this stream again. */
  private end(code: number = GONE, reason: string = ""): void {
    this.ended = true;
    this.callbacks.onState("closed", reason || "the simulation was deleted", code);
  }

  /** Whether the user is waiting for this message, so that it must not wait for a batch. */
  private isUrgent(message: StreamMessage): boolean {
    switch (message.type) {
      case "snapshot":
        this.state = message.simulation.state;
        return true;
      case "focus":
      case "event":
      case "closed":
        return true;
      case "simulation": {
        const changed = message.state !== undefined && message.state !== this.state;
        this.state = message.state ?? this.state;
        return changed;
      }
      case "trades":
        return message.trades.some(
          (trade) => trade.buyer === MANUAL_TRADER_ID || trade.seller === MANUAL_TRADER_ID,
        );
      default:
        return false;
    }
  }

  private scheduleFlush(): void {
    if (this.cancelFlush !== null) return;
    const wait = Math.max(0, this.lastFlush + FLUSH_MS - Date.now());
    const timer = setTimeout(() => {
      this.cancelFlush = () => {}; // Still scheduled, should the frame come synchronously.
      const cancel = onNextFrame(() => this.flush());
      if (this.cancelFlush !== null) this.cancelFlush = cancel;
    }, wait);
    this.cancelFlush = () => clearTimeout(timer);
  }

  private flush(): void {
    this.cancelFlush?.();
    this.cancelFlush = null;
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    this.lastFlush = Date.now();
    this.callbacks.onMessages(batch);
  }
}
