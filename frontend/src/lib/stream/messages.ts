/**
 * The WebSocket stream's messages, in the compact format (docs/api.md, "Compact format"). A
 * frame is one server tick: a JSON array of messages, whose levels, trades and bars are arrays.
 * `parseFrame` gives them back as the REST models, so these types are built from the generated
 * ones and nothing past this file knows the encoding.
 */
import type {
  AgentOut,
  BarOut,
  EventOut,
  LevelOut,
  MarketOut,
  NewsOut,
  OrderBookOut,
  SimulationOut,
  TradeOut,
} from "../types";

export type SimulationStatus = Pick<
  SimulationOut,
  | "id"
  | "state"
  | "time_seconds"
  | "progress"
  | "speed"
  | "error"
  | "name"
  | "warmup_seconds"
  | "warming"
  | "effective_speed"
  | "idle"
  | "viewers"
  | "controlled"
>;

/** Something a visitor did to the market. (``type`` names the message, so the event's own type
 * is its ``kind``.) */
export type VisitorEvent = Omit<EventOut, "type"> & { kind: EventOut["type"] };

export interface MarketSnapshot {
  symbol: string;
  market: MarketOut;
  trades: TradeOut[];
}

/** The symbol being looked at: its book, and its most recent bars at the chart's interval,
 * oldest first, ending with the one still forming. */
export interface FocusSnapshot {
  symbol: string;
  interval_seconds: number;
  book: OrderBookOut;
  bars: BarOut[];
}

export type SnapshotMessage = {
  type: "snapshot";
  /** Counts the simulation's resets: bars of one run stay valid within it. */
  run: number;
  /** The simulation's own bar interval. */
  bar_interval_seconds: number;
  simulation: SimulationStatus;
  markets: MarketSnapshot[];
  focus: FocusSnapshot;
  agents: AgentOut[];
  news: NewsOut[];
  events: VisitorEvent[];
};
export type FocusMessage = { type: "focus" } & FocusSnapshot;
/** Only the fields that changed, like ``market`` and each entry of ``agents``. */
export type SimulationMessage = { type: "simulation" } & Partial<SimulationStatus>;
export type MarketMessage = { type: "market"; symbol: string } & Partial<MarketOut>;
export type AgentsMessage = { type: "agents"; agents: (Partial<AgentOut> & { id: number })[] };
export type BookMessage = { type: "book" } & OrderBookOut;
export type TradesMessage = { type: "trades"; symbol: string; trades: TradeOut[] };
/** Every bar that changed since the last tick, the forming one last. */
export type BarsMessage = {
  type: "bars";
  symbol: string;
  interval_seconds: number;
  bars: BarOut[];
};
export type NewsMessage = { type: "news" } & NewsOut;
export type EventMessage = { type: "event" } & VisitorEvent;
/** The simulation was deleted; with a ``code`` (a close code), the stream was refused. */
export type ClosedMessage = { type: "closed"; code?: number; reason?: string };

export type StreamMessage =
  | SnapshotMessage
  | FocusMessage
  | SimulationMessage
  | BookMessage
  | MarketMessage
  | TradesMessage
  | BarsMessage
  | NewsMessage
  | EventMessage
  | AgentsMessage
  | ClosedMessage;

type LevelRow = [number, number, number, number, number];
type TradeRow = [
  id: number,
  time: number,
  price: number,
  ticks: number,
  quantity: number,
  side: 1 | -1,
  buyer: number | null,
  seller: number | null,
];
type BarRow = [
  start: number,
  end: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  trades: number,
  vwap: number | null,
];
type CompactBook = Omit<OrderBookOut, "symbol" | "bids" | "asks"> & {
  bids: LevelRow[];
  asks: LevelRow[];
};

function level(row: LevelRow): LevelOut {
  const [price, price_ticks, quantity, orders, cumulative_quantity] = row;
  return { price, price_ticks, quantity, orders, cumulative_quantity };
}

function trade(row: TradeRow): TradeOut {
  const [trade_id, time_seconds, price, price_ticks, quantity, side, buyer, seller] = row;
  const aggressor_side = side === 1 ? "buy" : "sell";
  return { trade_id, time_seconds, price, price_ticks, quantity, aggressor_side, buyer, seller };
}

function bar(row: BarRow): BarOut {
  const [start_seconds, end_seconds, open, high, low, close, volume, trade_count, vwap] = row;
  return { start_seconds, end_seconds, open, high, low, close, volume, trade_count, vwap };
}

function book(symbol: string, compact: CompactBook): OrderBookOut {
  return { ...compact, symbol, bids: compact.bids.map(level), asks: compact.asks.map(level) };
}

interface CompactFocus {
  symbol: string;
  interval_seconds: number;
  book: CompactBook;
  bars: BarRow[];
}

function focus({ symbol, interval_seconds, ...rest }: CompactFocus): FocusSnapshot {
  return { symbol, interval_seconds, book: book(symbol, rest.book), bars: rest.bars.map(bar) };
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the wire format, checked by its type tag
   here and against a recording of the server in recording.test.ts. */
const DECODERS: Record<StreamMessage["type"], (message: any) => StreamMessage> = {
  snapshot: (message) => ({
    ...message,
    markets: message.markets.map((entry: { trades: TradeRow[] }) => ({
      ...entry,
      trades: entry.trades.map(trade),
    })),
    focus: focus(message.focus),
  }),
  focus: (message) => ({ type: "focus", ...focus(message) }),
  book: ({ type, symbol, ...rest }) => ({ type, ...book(symbol, rest) }),
  trades: (message) => ({ ...message, trades: message.trades.map(trade) }),
  bars: (message) => ({ ...message, bars: message.bars.map(bar) }),
  simulation: (message) => message,
  market: (message) => message,
  agents: (message) => message,
  news: (message) => message,
  event: (message) => message,
  closed: (message) => message,
};
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * The messages of one frame, in order. Anything that is not a known message goes to
 * ``onInvalid`` and is skipped, without losing the rest of the frame.
 */
export function parseFrame(data: unknown, onInvalid?: (data: unknown) => void): StreamMessage[] {
  let frame: unknown;
  try {
    frame = typeof data === "string" ? JSON.parse(data) : null;
  } catch {
    frame = null;
  }
  if (!Array.isArray(frame)) {
    onInvalid?.(data);
    return [];
  }
  const messages: StreamMessage[] = [];
  for (const item of frame as unknown[]) {
    const type = (item as { type?: unknown } | null)?.type;
    if (typeof type === "string" && Object.hasOwn(DECODERS, type)) {
      messages.push(DECODERS[type as StreamMessage["type"]](item));
    } else {
      onInvalid?.(item);
    }
  }
  return messages;
}
