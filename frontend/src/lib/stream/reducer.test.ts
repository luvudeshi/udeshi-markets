import { describe, expect, it } from "vitest";

import type { AgentOut, BarOut, MarketOut, NewsOut, OrderBookOut, TradeOut } from "../types";
import { candleKey } from "./candles";
import type { SnapshotMessage, StreamMessage, VisitorEvent } from "./messages";
import { EMPTY_STREAM, NEWS_KEPT, TRADES_KEPT, reduce, reduceAll } from "./reducer";

function book(symbol: string, bid: number | null): OrderBookOut {
  return {
    symbol,
    time_seconds: 1,
    bids:
      bid === null
        ? []
        : [{ price: bid, price_ticks: bid * 100, quantity: 5, orders: 1, cumulative_quantity: 5 }],
    asks: [],
    best_bid: bid,
    best_ask: null,
    midprice: null,
    spread: null,
  };
}

function market(symbol: string, last: number | null): MarketOut {
  return {
    symbol,
    tick_size: 0.01,
    reference_price: 100,
    last_price: last,
    change: null,
    change_percent: null,
    open: null,
    high: null,
    low: null,
    volume: 0,
    trade_count: 0,
    vwap: null,
    best_bid: null,
    best_ask: null,
    midprice: null,
    spread: null,
    fundamental_value: 100,
  };
}

function trade(id: number): TradeOut {
  return {
    trade_id: id,
    time_seconds: id,
    price: 100,
    price_ticks: 10_000,
    quantity: 1,
    aggressor_side: "buy",
    buyer: 1,
    seller: 2,
  };
}

function bar(start: number): BarOut {
  return {
    start_seconds: start,
    end_seconds: start + 1,
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    volume: 0,
    trade_count: 0,
    vwap: null,
  };
}

const news: NewsOut = {
  time_seconds: 3,
  symbol: "ACME",
  impact: 0.01,
  change_percent: 1.005017,
  sentiment: "positive",
  headline: "ACME beats expectations",
  source: "market",
};

function snapshot(overrides: Partial<SnapshotMessage> = {}): SnapshotMessage {
  return {
    type: "snapshot",
    run: 0,
    bar_interval_seconds: 1,
    simulation: {
      id: "s1",
      state: "running",
      time_seconds: 1,
      progress: 0.1,
      speed: 1,
      error: null,
      name: null,
      warmup_seconds: 0,
      warming: false,
      effective_speed: null,
      idle: false,
      viewers: 1,
      controlled: false,
    },
    markets: [
      {
        symbol: "ACME",
        market: market("ACME", null),
        trades: [trade(1)],
      },
      {
        symbol: "NOVA",
        market: { ...market("NOVA", null), best_bid: 50 },
        trades: [],
      },
    ],
    focus: { symbol: "ACME", interval_seconds: 1, book: book("ACME", 99), bars: [bar(0)] },
    agents: [],
    news: [],
    events: [],
    ...overrides,
  };
}

describe("reduce", () => {
  it("replaces everything with a snapshot", () => {
    const state = reduce(EMPTY_STREAM, snapshot());
    expect(state.symbols).toEqual(["ACME", "NOVA"]);
    expect(state.status?.state).toBe("running");
    expect(state.markets.ACME?.trades).toEqual([trade(1)]);
    expect(state.snapshots).toBe(1);
    expect(state.markets.ACME?.book).toEqual(book("ACME", 99));
    // Nobody has looked at NOVA: its best prices are known, its levels are not.
    expect(state.markets.NOVA?.book).toMatchObject({ best_bid: 50, bids: [], asks: [] });

    // A later snapshot (after a reset, or a resync) drops what came before it.
    const after = reduceAll(state, [
      { type: "trades", symbol: "ACME", trades: [trade(2)] },
      snapshot({ markets: [] }),
    ]);
    expect(after.symbols).toEqual([]);
    expect(after.markets).toEqual({});
    expect(after.snapshots).toBe(2);
  });

  it("applies updates to the market they name, and only that one", () => {
    const start = reduce(EMPTY_STREAM, snapshot());
    const messages: StreamMessage[] = [
      { type: "book", ...book("ACME", 98) },
      { type: "market", ...market("ACME", 99.5) },
      { type: "trades", symbol: "ACME", trades: [trade(2), trade(3)] },
      { type: "bars", symbol: "ACME", interval_seconds: 1, bars: [bar(1), bar(2)] },
    ];
    const state = reduceAll(start, messages);
    const acme = state.markets.ACME;
    expect(acme?.book).toEqual(book("ACME", 98)); // Stored without the message's type.
    expect(acme?.market.last_price).toBe(99.5);
    expect(acme?.trades.map((t) => t.trade_id)).toEqual([1, 2, 3]);
    const candles = state.candles[candleKey("ACME", 1)];
    expect(candles?.bars.map((b) => b.start_seconds)).toEqual([0, 1, 2]);
    expect(state.markets.NOVA).toBe(start.markets.NOVA); // Untouched, same object.
  });

  it("merges changes into what it holds", () => {
    const start = reduce(EMPTY_STREAM, snapshot());
    const state = reduceAll(start, [
      { type: "simulation", time_seconds: 5 },
      { type: "market", symbol: "ACME", last_price: 101 },
    ]);
    expect(state.status).toEqual({ ...start.status, time_seconds: 5 });
    expect(state.markets.ACME?.market).toEqual({ ...market("ACME", 101) });
    // Changes to a state that never arrived mean nothing.
    expect(reduce(EMPTY_STREAM, { type: "simulation", time_seconds: 5 })).toBe(EMPTY_STREAM);
  });

  it("follows the best prices of a book nobody has looked at yet", () => {
    const start = reduce(EMPTY_STREAM, snapshot());
    const moved = reduceAll(start, [
      { type: "simulation", time_seconds: 7 },
      { type: "market", symbol: "NOVA", best_bid: 52, best_ask: 53 },
    ]);
    const unseen = { best_bid: 52, best_ask: 53, time_seconds: 7, bids: [], asks: [] };
    expect(moved.markets.NOVA?.book).toMatchObject(unseen);
    expect(reduce(moved, snapshot()).markets.NOVA?.book.best_bid).toBe(50); // Reconnected.
  });

  it("keeps the last book of a symbol no longer looked at, and takes the new focus's", () => {
    const start = reduce(EMPTY_STREAM, snapshot());
    const focus = { symbol: "NOVA", interval_seconds: 5, book: book("NOVA", 51), bars: [bar(0)] };
    const state = reduce(start, { type: "focus", ...focus });
    expect(state.markets.NOVA?.book).toEqual(book("NOVA", 51));
    expect(state.markets.ACME?.book).toEqual(book("ACME", 99));
    expect(state.focused).toBe(candleKey("NOVA", 5));
    const again = reduce(state, snapshot()); // A reconnection within the same run.
    expect(again.markets.NOVA?.book).toEqual(book("NOVA", 51));
    const reset = reduce(state, snapshot({ run: 1 }));
    expect(reset.markets.NOVA?.book.bids).toEqual([]);
    expect(Object.keys(reset.candles)).toEqual([candleKey("ACME", 1)]);
  });

  it("ignores updates for symbols the snapshot did not include", () => {
    const start = reduce(EMPTY_STREAM, snapshot());
    expect(reduce(start, { type: "book", ...book("ZZZ", 1) })).toBe(start);
    expect(reduce(start, { type: "trades", symbol: "ZZZ", trades: [trade(9)] })).toBe(start);
  });

  it("keeps only the most recent trades and news", () => {
    const start = reduce(EMPTY_STREAM, snapshot());
    const many = Array.from({ length: TRADES_KEPT + 50 }, (_, i) => trade(i + 2));
    const state = reduce(start, { type: "trades", symbol: "ACME", trades: many });
    const ids = state.markets.ACME?.trades.map((t) => t.trade_id) ?? [];
    expect(ids).toHaveLength(TRADES_KEPT);
    expect(ids.at(-1)).toBe(TRADES_KEPT + 51);

    let withNews = start;
    for (let i = 0; i < NEWS_KEPT + 3; i++) {
      withNews = reduce(withNews, { type: "news", ...news, time_seconds: i });
    }
    expect(withNews.news).toHaveLength(NEWS_KEPT);
    expect(withNews.news[0]).toEqual({ ...news, time_seconds: 3 });
  });

  it("keeps what visitors did, in order", () => {
    const event = (id: number): VisitorEvent => ({
      kind: "shock",
      id,
      time_seconds: id,
      symbol: "ACME",
      description: "ACME's value jumped",
      change_percent: 3,
      side: null,
      quantity: null,
      filled_quantity: null,
      average_price: null,
      seconds: null,
      price_before: 100,
      reactions: [],
      activity: null,
    });
    const start = reduce(EMPTY_STREAM, snapshot({ events: [event(1)] }));
    const after = reduce(start, { type: "event", ...event(2) });
    expect(after.events).toEqual([event(1), event(2)]);
    // One that has a reaction now takes the place of the one held.
    const reactions = [{ after_seconds: 1, price: 101, change_percent: 1 }];
    const measured = reduce(after, { type: "event", ...event(1), reactions });
    expect(measured.events).toEqual([{ ...event(1), reactions }, event(2)]);
    // A snapshot carries only the latest: a reaction to an older one is not a new event.
    const later = reduce(EMPTY_STREAM, snapshot({ events: [event(5)] }));
    expect(reduce(later, { type: "event", ...event(1), reactions })).toBe(later);
  });

  it("tracks status, the leaderboard and deletion", () => {
    const agents: AgentOut[] = [
      {
        id: 1,
        name: "market_maker-1",
        strategy: "market_maker",
        symbols: ["ACME"],
        cash: 1,
        equity: 1,
        total_pnl: 0,
        realized_pnl: 0,
        unrealized_pnl: 0,
        return_pct: 0,
        sharpe_ratio: null,
        positions: {},
        trades: 0,
        orders_submitted: 0,
        fills: 0,
        filled_quantity: 0,
      },
    ];
    const state = reduceAll(reduce(EMPTY_STREAM, snapshot({ agents })), [
      {
        type: "simulation",
        id: "s1",
        state: "paused",
        time_seconds: 2,
        progress: 0.2,
        speed: 5,
        error: null,
      },
      { type: "agents", agents: [{ id: 1, trades: 3 }] },
      { type: "closed" },
    ]);
    expect(state.status).toEqual({
      ...snapshot().simulation,
      id: "s1",
      state: "paused",
      time_seconds: 2,
      progress: 0.2,
      speed: 5,
      error: null,
    });
    expect(state.agents).toEqual([{ ...agents[0], trades: 3 }]);
    expect(state.closed).toBe(true);
  });
});
