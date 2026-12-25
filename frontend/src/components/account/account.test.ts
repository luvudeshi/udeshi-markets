import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Api } from "@/lib/api";
import { useTerminal } from "@/lib/stream/store";
import {
  MANUAL_TRADER_ID,
  type AccountFillOut,
  type AgentOut,
  type OpenOrderOut,
  type PortfolioOut,
  type TradeOut,
} from "@/lib/types";

import {
  changeOrders,
  followAccount,
  mergeFills,
  readSignals,
  useAccount,
  watchMarks,
} from "./account-store";
import { Follower } from "./follower";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A request that is answered when the test says so. */
function answered() {
  const waiting: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const work = vi.fn(
    () => new Promise<void>((resolve, reject) => waiting.push({ resolve, reject })),
  );
  return { work, waiting };
}

describe("Follower", () => {
  it("runs at once, one at a time, and once more for all that was asked meanwhile", async () => {
    const { work, waiting } = answered();
    const follower = new Follower(work, 250, 2_000);
    follower.request();
    expect(work).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i += 1) follower.request();
    await vi.advanceTimersByTimeAsync(1_000); // Slow to answer: nothing is cancelled or doubled.
    expect(work).toHaveBeenCalledTimes(1);
    waiting[0]!.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(work).toHaveBeenCalledTimes(2);
    waiting[1]!.resolve();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(work).toHaveBeenCalledTimes(2); // Nobody asked again.
  });

  it("keeps requests apart, and tries a failed one again", async () => {
    const { work, waiting } = answered();
    const follower = new Follower(work, 250, 2_000);
    follower.request();
    waiting[0]!.resolve();
    await vi.advanceTimersByTimeAsync(100);
    follower.request();
    expect(work).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(150);
    expect(work).toHaveBeenCalledTimes(2);
    waiting[1]!.reject(new Error("no answer"));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(work).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(work).toHaveBeenCalledTimes(3);
    follower.stop();
    waiting[2]!.reject(new Error("no answer"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(work).toHaveBeenCalledTimes(3);
  });
});

const fill = (trade_id: number, order_id = 1): AccountFillOut => ({
  trade_id,
  order_id,
  time_seconds: trade_id,
  symbol: "ACME",
  side: "buy",
  price: 100,
  quantity: 1,
  is_aggressor: false,
});
const ids = (fills: readonly AccountFillOut[] | null) => fills?.map((item) => item.trade_id);

describe("mergeFills", () => {
  it("puts the new ones in front of those held", () => {
    const held = [fill(5), fill(3)];
    expect(ids(mergeFills(held, [fill(8), fill(7), fill(5)], 3))).toEqual([8, 7, 5, 3]);
    expect(mergeFills(held, [fill(5), fill(3)], 3)).toBe(held); // Nothing new: nothing renders.
  });

  it("notices that there may be more in between", () => {
    expect(mergeFills([fill(1)], [fill(9), fill(8)], 2)).toBeNull();
    expect(ids(mergeFills([], [fill(9), fill(8)], 3))).toEqual([9, 8]); // All there are.
  });

  it("tells two fills of one trade apart by their order", () => {
    expect(ids(mergeFills([fill(5, 1)], [fill(5, 2), fill(5, 1)], 3))).toEqual([5, 5]);
  });
});

// ---- Following a simulation -------------------------------------------------------------------

const you = (changes: Partial<AgentOut> = {}) =>
  ({
    id: MANUAL_TRADER_ID,
    strategy: "manual",
    equity: 1_000,
    fills: 0,
    orders_submitted: 0,
    ...changes,
  }) as AgentOut;
const trade = (trade_id: number, buyer: number) =>
  ({ trade_id, buyer, seller: 1, price: 100, quantity: 1 }) as TradeOut;
const order = (order_id: number) =>
  ({ order_id, symbol: "ACME", side: "buy", price: 99, remaining_quantity: 5 }) as OpenOrderOut;

function stream(agent: AgentOut, trades: TradeOut[] = [], run = 1) {
  useTerminal.setState({
    simulationId: "s1",
    run,
    snapshots: run,
    symbols: ["ACME"],
    agents: [agent],
    markets: { ACME: { symbol: "ACME", trades } } as never,
  });
}

describe("readSignals", () => {
  it("sees the visitor's trades, not the others'", () => {
    const state = () => readSignals(useTerminal.getState());
    stream(you(), [trade(1, 7)]);
    const before = state();
    expect(before.active).toBe(false);
    stream(you(), [trade(1, 7), trade(2, 8)]);
    expect(state()).toEqual(before);
    stream(you(), [trade(3, MANUAL_TRADER_ID), trade(4, 7)]);
    expect(state().active).toBe(true);
    expect(state().activity).not.toBe(before.activity);
  });
});

describe("followAccount", () => {
  let server: { orders: OpenOrderOut[]; fills: AccountFillOut[] };
  let stop: () => void = () => {};
  const onTraded = vi.fn();
  const calls = { portfolio: 0, orders: 0, fills: 0 };
  const api = {
    portfolio: async () => {
      calls.portfolio += 1;
      return { total_pnl: calls.portfolio, positions: [] } as unknown as PortfolioOut;
    },
    openOrders: async () => {
      calls.orders += 1;
      return server.orders;
    },
    fills: async (_: string, limit: number) => {
      calls.fills += 1;
      return server.fills.slice(0, limit);
    },
  } as unknown as Api;
  const settle = (ms = 300) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    server = { orders: [], fills: [] };
    Object.assign(calls, { portfolio: 0, orders: 0, fills: 0 });
    onTraded.mockClear();
  });
  afterEach(() => stop());

  it("asks for nothing until the visitor has traded, and then only after changes", async () => {
    stream(you());
    stop = followAccount(api, "s1", onTraded);
    stream(you(), [trade(1, 7)]);
    await settle(5_000);
    expect(calls).toEqual({ portfolio: 0, orders: 0, fills: 0 });
    expect(useAccount.getState().ready).toBe(true); // There is nothing: that is known.

    server.fills = [fill(2)];
    stream(you(), [trade(1, 7), trade(2, MANUAL_TRADER_ID)]);
    await settle();
    expect(ids(useAccount.getState().fills)).toEqual([2]);
    expect(onTraded).toHaveBeenCalledTimes(1);
    await settle(10_000);
    expect(calls).toEqual({ portfolio: 1, orders: 1, fills: 1 }); // No timer.
  });

  it("keeps values current only while somebody looks at them", async () => {
    stream(you({ orders_submitted: 1 }));
    stop = followAccount(api, "s1", onTraded);
    await settle();
    stream(you({ orders_submitted: 1, equity: 1_001 }));
    await settle();
    expect(calls.portfolio).toBe(1);
    const unwatch = watchMarks();
    await settle();
    expect(calls.portfolio).toBe(2); // Out of date: brought up to it.
    stream(you({ orders_submitted: 1, equity: 1_002 }));
    await settle();
    expect(calls).toEqual({ portfolio: 3, orders: 1, fills: 1 }); // The marks alone moved.
    unwatch();
    stream(you({ orders_submitted: 1, equity: 1_003 }));
    await settle();
    expect(calls.portfolio).toBe(3);
  });

  it("does not take fills from before the visit for news", async () => {
    server.fills = [fill(2), fill(1)];
    stream(you({ orders_submitted: 1, fills: 2 }));
    stop = followAccount(api, "s1", onTraded);
    await settle();
    expect(onTraded).not.toHaveBeenCalled();
    server.fills = [fill(3), ...server.fills];
    stream(you({ orders_submitted: 1, fills: 3 }));
    await settle();
    expect(onTraded.mock.calls.map(([fills]) => ids(fills))).toEqual([[3]]);
  });

  it("fetches all fills when more came than one request brings", async () => {
    server.fills = [fill(1)];
    stream(you({ orders_submitted: 1, fills: 1 }));
    stop = followAccount(api, "s1", onTraded);
    await settle();
    server.fills = Array.from({ length: 60 }, (_, index) => fill(60 - index));
    stream(you({ orders_submitted: 1, fills: 60 }));
    await settle();
    expect(useAccount.getState().fills).toHaveLength(60);
  });

  it("does not let a list asked for earlier undo what the exchange has said since", async () => {
    let answer: (orders: OpenOrderOut[]) => void = () => {};
    const slow = {
      ...api,
      openOrders: () => new Promise<OpenOrderOut[]>((resolve) => (answer = resolve)),
    } as Api;
    stream(you({ orders_submitted: 1 }));
    stop = followAccount(slow, "s1", onTraded);
    changeOrders((orders) => [...orders, order(9)]);
    answer([]); // From before order 9.
    await settle();
    expect(useAccount.getState().orders).toEqual([order(9)]);
    answer([order(9), order(10)]); // Asked again.
    await settle();
    expect(useAccount.getState().orders).toHaveLength(2);
  });

  it("tells of a trade once the orders it left are known too", async () => {
    let answer: (orders: OpenOrderOut[]) => void = () => {};
    const slow = {
      ...api,
      openOrders: () => new Promise<OpenOrderOut[]>((resolve) => (answer = resolve)),
    } as Api;
    stream(you({ orders_submitted: 1 }));
    stop = followAccount(slow, "s1", onTraded);
    answer([]);
    await settle();
    server.fills = [fill(1)];
    stream(you({ orders_submitted: 1, fills: 1 }));
    await settle();
    changeOrders((orders) => [...orders, order(9)]); // Answered while the lists are on their way.
    answer([]);
    await settle();
    expect(ids(useAccount.getState().fills)).toEqual([1]);
    expect(onTraded).not.toHaveBeenCalled();
    answer([order(9)]);
    await settle();
    expect(onTraded.mock.calls.map(([fills]) => ids(fills))).toEqual([[1]]);
  });

  it("starts over with another run", async () => {
    server = { orders: [order(1)], fills: [fill(1)] };
    stream(you({ orders_submitted: 1, fills: 1 }));
    stop = followAccount(api, "s1", onTraded);
    await settle();
    expect(useAccount.getState().orders).toHaveLength(1);
    stream(you(), [], 2);
    expect(useAccount.getState()).toMatchObject({ orders: [], fills: [], portfolio: null });
  });
});
