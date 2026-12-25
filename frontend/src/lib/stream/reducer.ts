/**
 * The terminal's market state, built from the stream: a snapshot replaces everything, then each
 * update replaces, merges or appends what it carries. Pure functions, so they are unit-tested
 * directly.
 *
 * Nothing is computed here. Books, summaries and the leaderboard are taken as the server sent
 * them; trades, news and events are appended and capped to what the panels show, and bars are placed
 * among those already held (see candles.ts).
 */
import type { AgentOut, BarOut, MarketOut, NewsOut, OrderBookOut, TradeOut } from "../types";
import { candleKey, withHistory, withStreamed, type Candles } from "./candles";
import type {
  FocusSnapshot,
  SimulationStatus,
  SnapshotMessage,
  StreamMessage,
  VisitorEvent,
} from "./messages";

export const TRADES_KEPT = 200;
export const NEWS_KEPT = 200;
export const EVENTS_KEPT = 200;

export interface MarketState {
  symbol: string;
  market: MarketOut;
  /** Live for the symbol being looked at; for the others, as it was when they last were (no
   * levels if they never were). */
  book: OrderBookOut;
  /** Most recent trades, oldest first. */
  trades: TradeOut[];
}

export interface StreamState {
  status: SimulationStatus | null;
  /** The simulation's own bar interval, in seconds. */
  barInterval: number | null;
  /** Instrument order, as in the snapshot. */
  symbols: string[];
  markets: Record<string, MarketState>;
  /** Bars by symbol and interval (`candleKey`), for everything looked at in this run. */
  candles: Record<string, Candles>;
  /** Which of them the stream is keeping current (`candleKey`). */
  focused: string | null;
  agents: AgentOut[];
  /** Most recent news, oldest first. */
  news: NewsOut[];
  /** What visitors did to the market most recently, oldest first. */
  events: VisitorEvent[];
  /** Snapshots received: one per connection, plus one after every reset or resync. */
  snapshots: number;
  /** Which run of the simulation this is (a reset starts another). */
  run: number;
  /** The simulation was deleted on the server. */
  closed: boolean;
}

export const EMPTY_STREAM: StreamState = {
  status: null,
  barInterval: null,
  symbols: [],
  markets: {},
  candles: {},
  focused: null,
  agents: [],
  news: [],
  events: [],
  snapshots: 0,
  run: 0,
  closed: false,
};

function tail<T>(items: T[], limit: number): T[] {
  return items.length > limit ? items.slice(items.length - limit) : items;
}

/** A book whose levels are not known: only its best prices, from the market's summary. */
function unseenBook(market: MarketOut, time_seconds: number): OrderBookOut {
  const { symbol, best_bid, best_ask, midprice, spread } = market;
  return { symbol, time_seconds, bids: [], asks: [], best_bid, best_ask, midprice, spread };
}

function isEmpty(book: OrderBookOut): boolean {
  return book.bids.length === 0 && book.asks.length === 0;
}

function fromSnapshot(state: StreamState, message: SnapshotMessage): StreamState {
  const status = message.simulation;
  const sameRun = state.status?.id === status.id && state.run === message.run;
  const markets: Record<string, MarketState> = {};
  for (const { symbol, market, trades } of message.markets) {
    const held = sameRun ? state.markets[symbol]?.book : undefined;
    const book =
      held === undefined || isEmpty(held) ? unseenBook(market, status.time_seconds) : held;
    markets[symbol] = { symbol, market, book, trades: tail(trades, TRADES_KEPT) };
  }
  const next: StreamState = {
    status,
    barInterval: message.bar_interval_seconds,
    symbols: message.markets.map((entry) => entry.symbol),
    markets,
    candles: sameRun ? state.candles : {},
    focused: null,
    agents: message.agents,
    news: tail(message.news, NEWS_KEPT),
    events: tail(message.events, EVENTS_KEPT),
    snapshots: state.snapshots + 1,
    run: message.run,
    closed: false,
  };
  return withFocus(next, message.focus);
}

function withFocus(state: StreamState, focus: FocusSnapshot): StreamState {
  const { symbol, interval_seconds, book, bars } = focus;
  const looked = withMarket(state, symbol, (market) => ({ ...market, book }));
  const focused = candleKey(symbol, interval_seconds);
  return { ...withBars(looked, symbol, interval_seconds, bars), focused };
}

function withBars(state: StreamState, symbol: string, interval: number, bars: BarOut[]) {
  if (state.markets[symbol] === undefined) return state;
  const key = candleKey(symbol, interval);
  const candles = withStreamed(state.candles[key], bars, interval);
  return { ...state, candles: { ...state.candles, [key]: candles } };
}

/** Adds the history endpoint's answer for one series, unless it is about another run. */
export function addHistory(
  state: StreamState,
  run: number,
  symbol: string,
  interval: number,
  bars: BarOut[],
): StreamState {
  if (state.run !== run || state.markets[symbol] === undefined) return state;
  const key = candleKey(symbol, interval);
  const candles = withHistory(state.candles[key], bars, interval);
  return { ...state, candles: { ...state.candles, [key]: candles } };
}

/** Applies ``update`` to one market; a symbol the snapshot did not include is ignored. */
function withMarket(
  state: StreamState,
  symbol: string,
  update: (market: MarketState) => MarketState,
): StreamState {
  const current = state.markets[symbol];
  if (current === undefined) return state;
  return { ...state, markets: { ...state.markets, [symbol]: update(current) } };
}

export function reduce(state: StreamState, message: StreamMessage): StreamState {
  switch (message.type) {
    case "snapshot":
      return fromSnapshot(state, message);
    case "focus":
      return withFocus(state, message);
    case "simulation": {
      if (state.status === null) return state; // Changes mean nothing before a snapshot.
      const { type, ...changes } = message;
      return { ...state, status: { ...state.status, ...changes } };
    }
    case "book": {
      const { type, ...book } = message;
      return withMarket(state, book.symbol, (market) => ({ ...market, book }));
    }
    case "market": {
      const { type, ...changes } = message;
      return withMarket(state, changes.symbol, (current) => {
        const market = { ...current.market, ...changes };
        const time = state.status?.time_seconds ?? current.book.time_seconds;
        const book = isEmpty(current.book) ? unseenBook(market, time) : current.book;
        return { ...current, market, book };
      });
    }
    case "trades":
      return withMarket(state, message.symbol, (market) => ({
        ...market,
        trades: tail([...market.trades, ...message.trades], TRADES_KEPT),
      }));
    case "bars":
      return withBars(state, message.symbol, message.interval_seconds, message.bars);
    case "news": {
      const { type, ...item } = message;
      return { ...state, news: tail([...state.news, item], NEWS_KEPT) };
    }
    case "event": {
      const { type, ...event } = message;
      // One held already comes again when its reactions have been measured.
      if (state.events.some((other) => other.id === event.id)) {
        const events = state.events.map((other) => (other.id === event.id ? event : other));
        return { ...state, events };
      }
      // Ids count up: one below the newest is a reaction to an event too old for the snapshot.
      if (event.id < (state.events.at(-1)?.id ?? 0)) return state;
      return { ...state, events: tail([...state.events, event], EVENTS_KEPT) };
    }
    case "agents": {
      const changes = new Map(message.agents.map((agent) => [agent.id, agent]));
      const agents = state.agents.map((agent) => {
        const changed = changes.get(agent.id);
        return changed === undefined ? agent : { ...agent, ...changed };
      });
      return { ...state, agents };
    }
    case "closed":
      return { ...state, closed: true };
  }
}

export function reduceAll(state: StreamState, messages: readonly StreamMessage[]): StreamState {
  return messages.reduce(reduce, state);
}
