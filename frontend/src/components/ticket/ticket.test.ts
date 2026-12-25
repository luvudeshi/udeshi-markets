import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAccount } from "@/components/account/account-store";
import { useView } from "@/components/shell/view-store";
import { useToasts } from "@/components/ui/toast";
import { ApiError, type Api } from "@/lib/api";
import { candleKey } from "@/lib/stream/candles";
import { useTerminal } from "@/lib/stream/store";
import type { AccountFillOut, OpenOrderOut, OrderIn, OrderOut } from "@/lib/types";

import {
  describeOrder,
  describePassive,
  describeRefusal,
  followOrder,
  type Request,
} from "./outcome";
import {
  draftKey,
  draftOf,
  orderFrom,
  parsePrice,
  parseQuantity,
  stepPrice,
  useTicket,
} from "./ticket-store";
import { cancelAll, cancelOrder, pickLevel, sendOrder, ticketShown, whyClosed } from "./trading";

const KEY = draftKey("s1", "ACME");

function answer(changes: Partial<OrderOut> = {}): OrderOut {
  return {
    order_id: 1,
    symbol: "ACME",
    status: "filled",
    reject_reason: null,
    cancel_reason: null,
    filled_quantity: 0,
    resting_quantity: 0,
    cancelled_quantity: 0,
    fills: [],
    ...changes,
  };
}
const fillAt = (price: number, quantity = 1, trade_id = 1) => ({
  trade_id,
  price,
  price_ticks: Math.round(price * 100),
  quantity,
  is_aggressor: true,
});

describe("the draft", () => {
  beforeEach(() => useTicket.setState({ drafts: {}, outcomes: {}, oneClick: false }));
  const draft = (key = KEY) => draftOf(useTicket.getState(), key);

  it("is kept for each market", () => {
    useTicket.getState().edit(KEY, { price: "99.5", quantity: "7" });
    useTicket.getState().edit(draftKey("s1", "NOVA"), { side: "sell" });
    expect(draft()).toMatchObject({ side: "buy", price: "99.5", quantity: "7" });
    expect(draft(draftKey("s1", "NOVA"))).toMatchObject({ side: "sell", price: "" });
  });

  it("takes a level of the book as a limit order, and keeps the quantity", () => {
    useTicket.getState().edit(KEY, { type: "market", quantity: "25", timeInForce: "ioc" });
    useTicket.getState().pick(KEY, "sell", "100.10");
    expect(draft()).toEqual({
      side: "sell",
      type: "limit",
      price: "100.10",
      quantity: "25",
      timeInForce: "ioc",
    });
  });

  it("follows the best price until one is typed", () => {
    expect(orderFrom(draft(), 100.2)).toMatchObject({ side: "buy", price: 100.2, quantity: 10 });
    expect(orderFrom(draft(), null)).toBeNull(); // Nobody to trade with, and no price.
    useTicket.getState().edit(KEY, { price: "99" });
    expect(orderFrom(draft(), 100.2)?.price).toBe(99);
    useTicket.getState().edit(KEY, { type: "market" });
    expect(orderFrom(draft(), null)).toEqual({ side: "buy", type: "market", quantity: 10 });
  });

  it("keeps the quantity but no price or outcome when the simulation starts over", () => {
    const other = draftKey("s2", "ACME");
    for (const market of [KEY, other]) {
      useTicket.getState().edit(market, { price: "99", quantity: "7" });
      useTicket.getState().report(market, {} as never);
    }
    useTicket.getState().startOver("s1");
    expect(draft()).toMatchObject({ price: "", quantity: "7" });
    expect(draft(other).price).toBe("99");
    expect(Object.keys(useTicket.getState().outcomes)).toEqual([other]);
  });

  it("sends nothing that is not a number", () => {
    for (const text of ["", "0", "-5", "1.5", "1e3", "ten"]) expect(parseQuantity(text)).toBeNull();
    for (const text of ["", "0", ".", "-1", "1,000"]) expect(parsePrice(text)).toBeNull();
    expect([parseQuantity("12"), parsePrice(".5"), parsePrice("3.")]).toEqual([12, 0.5, 3]);
  });

  it("steps along the market's price grid", () => {
    expect(stepPrice(100.29, 0.01, 1, 2)).toBe("100.30"); // Not 100.30000000000001.
    expect(stepPrice(100.29, 0.01, -10, 2)).toBe("100.19");
    expect(stepPrice(0.01, 0.01, -1, 2)).toBe("0.01");
    expect(stepPrice(7, 0.5, 1, 1)).toBe("7.5");
  });
});

describe("what happened, in words", () => {
  const buy: Request = { symbol: "ACME", side: "buy", price: 103.14, quantity: 100 };
  const say = (request: Request, order: Partial<OrderOut>) =>
    describeOrder(request, answer(order), 2);

  it("says how much of a part-filled order traded, and what became of the rest", () => {
    const cancelled = say(buy, {
      status: "cancelled",
      cancel_reason: "no_liquidity",
      filled_quantity: 40,
      cancelled_quantity: 60,
      fills: [fillAt(103.1, 30), fillAt(103.14, 10)],
    });
    expect(cancelled.title).toBe("Bought 40 of 100 ACME at 103.10 to 103.14, 60 cancelled");
    expect(cancelled.detail).toBe("Nobody else was selling ACME at 103.14 or better.");
    expect(cancelled.label).toBe("Part filled");
    const waiting = say(buy, {
      status: "resting",
      filled_quantity: 40,
      resting_quantity: 60,
      fills: [fillAt(103.14, 40)],
    });
    expect(waiting.title).toBe("Bought 40 of 100 ACME at 103.14, 60 waiting in the book");
  });

  it("covers the plain cases", () => {
    const fills = [fillAt(103.14, 100)];
    expect(say(buy, { filled_quantity: 100, fills }).title).toBe("Bought 100 ACME at 103.14");
    expect(say(buy, { status: "resting", resting_quantity: 100 }).title).toBe(
      "Your order to buy 100 ACME at 103.14 is in the book",
    );
    const market = { ...buy, side: "sell", price: null } as const;
    const none = say(market, {
      status: "cancelled",
      cancel_reason: "no_liquidity",
      cancelled_quantity: 100,
    });
    expect(none.title).toBe("Nothing sold: all 100 cancelled");
    expect(none.detail).toBe("Nobody was buying ACME.");
    expect(say(buy, { status: "rejected", reject_reason: "invalid_price" }).tone).toBe("bad");
  });

  it("says when flattening left something", () => {
    const flat: Request = {
      symbol: "ACME",
      side: "sell",
      price: null,
      quantity: 40,
      flatten: true,
    };
    const fills = [fillAt(103, 40)];
    expect(say(flat, { filled_quantity: 40, fills }).title).toBe(
      "Position closed: sold 40 ACME at 103.00",
    );
    const part = say(flat, {
      status: "cancelled",
      cancel_reason: "no_liquidity",
      filled_quantity: 25,
      cancelled_quantity: 15,
      fills: [fillAt(103, 25)],
    });
    expect(part.title).toBe("Sold 25 of 40 ACME at 103.00, 15 cancelled");
    expect(part.detail).toContain("Flatten again");
  });

  it("puts the API's refusals in the ticket's terms, and passes on what it does not know", () => {
    const problem = (code: string) => ({ code, message: "as sent", title: "", lines: [] });
    expect(describeRefusal(problem("invalid_price"), "0.01").title).toBe(
      "Prices here move in steps of 0.01",
    );
    expect(describeRefusal(problem("network_error"), "0.01").detail).toContain("may have arrived");
    expect(describeRefusal(problem("teapot"), "0.01").title).toBe("as sent");
  });

  it("announces resting orders that traded", () => {
    const fill = (order_id: number, quantity: number): AccountFillOut => ({
      trade_id: quantity,
      order_id,
      time_seconds: 1,
      symbol: "ACME",
      side: "sell",
      price: 101,
      quantity,
      is_aggressor: false,
    });
    const left = [{ order_id: 4, remaining_quantity: 5 }] as never;
    expect(describePassive([fill(4, 2), fill(4, 3)], left, () => 2)).toEqual({
      title: "Sold 5 ACME at 101.00",
      detail: "Your resting order has 5 left.",
    });
    expect(describePassive([fill(4, 2)], [], () => 2)?.detail).toContain("filled");
    expect(describePassive([fill(4, 2), fill(5, 3)], [], () => 2)?.title).toContain("2 of your");
    expect(describePassive([], [], () => 2)).toBeNull();
  });
});

describe("an order left in the book", () => {
  const request: Request = { symbol: "ACME", side: "buy", price: 100, quantity: 10 };
  const sent = answer({
    order_id: 7,
    status: "resting",
    filled_quantity: 4,
    resting_quantity: 6,
    fills: [fillAt(99.9, 4)],
  });
  const waiting = [{ order_id: 7 } as OpenOrderOut];
  const fill = (trade_id: number, price: number, quantity: number) =>
    ({ trade_id, order_id: 7, price, quantity }) as AccountFillOut;
  const title = (orders: OpenOrderOut[], fills: AccountFillOut[]) =>
    describeOrder(request, followOrder(sent, orders, fills), 2).title;

  it("is described as it stands now", () => {
    const [first, second] = [fill(1, 99.9, 4), fill(2, 100, 2)];
    expect(followOrder(sent, waiting, [first])).toBe(sent);
    expect(title(waiting, [second, first])).toBe(
      "Bought 6 of 10 ACME at 99.90 to 100.00, 4 waiting in the book",
    );
    expect(title([], [fill(3, 100, 4), second, first])).toBe("Bought 10 ACME at 99.90 to 100.00");
    expect(title([], [second, first])).toBe("Bought 6 of 10 ACME at 99.90 to 100.00, 4 cancelled");
  });

  it("does not lose what the answer said while the fills are still to be fetched", () => {
    expect(followOrder(sent, waiting, [])).toBe(sent);
    expect(followOrder(sent, [], [])).toMatchObject({ filled_quantity: 4, cancelled_quantity: 6 });
  });
});

describe("trading", () => {
  const order: OrderIn = { side: "buy", type: "limit", price: 100, quantity: 5 };
  // Another for each test: what one of them sent last is not a repetition in the next.
  let market = "";
  let count = 0;
  const key = () => draftKey(market, "ACME");
  let sent: OrderIn[] = [];
  let respond: { resolve: (order: OrderOut) => void; reject: (error: Error) => void }[] = [];
  const api = {
    submitOrder: (_simulation: string, _symbol: string, body: OrderIn) => {
      sent.push(body);
      return new Promise<OrderOut>((resolve, reject) => respond.push({ resolve, reject }));
    },
  } as unknown as Api;
  const flush = () => vi.advanceTimersByTimeAsync(0);
  let hide: () => void = () => {};
  let visible = true;

  beforeEach(() => {
    vi.useFakeTimers();
    market = `s${(count += 1)}`;
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    [sent, respond] = [[], []];
    useAccount.setState({ orders: [], pending: [], cancelling: new Set() });
    useTicket.setState({ drafts: {}, outcomes: {}, oneClick: false, refusedBy: new Set() });
    useToasts.setState({ items: [] });
    useView.setState({ view: "book", execution: "tape" });
    useTerminal.setState({
      simulationId: market,
      selectedSymbol: "ACME",
      closed: false,
      connection: "live",
      focused: candleKey("ACME", 5),
      status: { state: "running", time_seconds: 3, warming: false } as never,
      markets: { ACME: { symbol: "ACME", market: { tick_size: 0.01 } } } as never,
    });
    hide = ticketShown(() => visible);
    visible = true;
  });
  afterEach(() => {
    hide();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows an order at once, and then as the exchange has it", async () => {
    void sendOrder(api, market, "ACME", order);
    expect(useAccount.getState().pending).toMatchObject([{ side: "buy", price: 100, quantity: 5 }]);
    respond[0]!.resolve(
      answer({ order_id: 8, status: "resting", filled_quantity: 2, resting_quantity: 3 }),
    );
    await flush();
    expect(useAccount.getState().pending).toEqual([]);
    expect(useAccount.getState().orders).toMatchObject([
      { order_id: 8, price_ticks: 10_000, original_quantity: 5, remaining_quantity: 3 },
    ]);
    expect(useTicket.getState().outcomes[key()]).toMatchObject({ kind: "order" });
    expect(useToasts.getState().items).toEqual([]); // The ticket is there to say it.
  });

  it("never sends the same order twice for one double click, nor while it is under way", async () => {
    void sendOrder(api, market, "ACME", order);
    void sendOrder(api, market, "ACME", { ...order });
    await vi.advanceTimersByTimeAsync(5_000);
    void sendOrder(api, market, "ACME", order); // Still no answer.
    expect(sent).toHaveLength(1);
    respond[0]!.resolve(answer());
    await flush();
    void sendOrder(api, market, "ACME", order); // Answered, long after the first press.
    expect(sent).toHaveLength(2);
    respond[1]!.resolve(answer());
    await vi.advanceTimersByTimeAsync(100);
    void sendOrder(api, market, "ACME", order); // The second half of a double click.
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(300);
    void sendOrder(api, market, "ACME", order);
    expect(sent).toHaveLength(3);
  });

  it("does not lose another order sent meanwhile", () => {
    void sendOrder(api, market, "ACME", order);
    void sendOrder(api, market, "ACME", { ...order, price: 101 });
    expect(sent.map((body) => body.price)).toEqual([100, 101]);
    expect(useAccount.getState().pending).toHaveLength(2);
  });

  it("takes back an order that was refused, and remembers whose market it is", async () => {
    void sendOrder(api, market, "ACME", order);
    respond[0]!.reject(new ApiError(403, "not_yours", "no"));
    await flush();
    expect(useAccount.getState()).toMatchObject({ pending: [], orders: [] });
    expect(useTicket.getState().outcomes[key()]).toMatchObject({ kind: "error" });
    expect(useTicket.getState().refusedBy.has(market)).toBe(true);
  });

  it("says the outcome in a toast when no ticket is on screen", async () => {
    visible = false;
    void sendOrder(api, market, "ACME", order);
    respond[0]!.resolve(answer({ filled_quantity: 5, fills: [fillAt(100, 5)] }));
    await flush();
    expect(useToasts.getState().items).toMatchObject([
      { title: "Bought 5 ACME at 100.00", tone: "success" },
    ]);
  });

  it("drops an answer about a run that has been started over", async () => {
    void sendOrder(api, market, "ACME", order);
    useTerminal.setState({ run: useTerminal.getState().run + 1 });
    respond[0]!.resolve(answer({ order_id: 8, status: "resting", resting_quantity: 5 }));
    await flush();
    expect(useAccount.getState()).toMatchObject({ orders: [], pending: [] });
    expect(useTicket.getState().outcomes[key()]).toBeUndefined();
  });

  it("does not cancel another simulation's order of the same number", async () => {
    let cancelled: (value: unknown) => void = () => {};
    const slow = {
      cancelOrder: () => new Promise((resolve) => (cancelled = resolve)),
    } as unknown as Api;
    useAccount.setState({ orders: [{ order_id: 1, symbol: "ACME" }] as never });
    void cancelOrder(slow, market, "ACME", 1);
    useTerminal.setState({ simulationId: "another" });
    cancelled({});
    await flush();
    expect(useAccount.getState().orders).toHaveLength(1);
  });

  it("puts a level on the ticket, and sends it only with one-click on", () => {
    useTicket.getState().edit(key(), { quantity: "25" });
    pickLevel(api, "ACME", "buy", 100.3);
    expect(sent).toEqual([]);
    expect(draftOf(useTicket.getState(), key())).toMatchObject({ side: "buy", price: "100.30" });
    expect(useView.getState().execution).toBe("trade");

    useTicket.getState().setOneClick(true);
    pickLevel(api, "ACME", "sell", 100.1);
    expect(sent).toEqual([
      { side: "sell", type: "limit", price: 100.1, quantity: 25, time_in_force: "gtc" },
    ]);
    expect(draftOf(useTicket.getState(), key()).price).toBe("100.30"); // The ticket is left alone.
  });

  it("does not send at a price from a book that is out of date", () => {
    useTicket.getState().setOneClick(true);
    useTerminal.setState({ focused: candleKey("NOVA", 5) }); // ACME was selected a moment ago.
    pickLevel(api, "ACME", "buy", 100);
    useTerminal.setState({ focused: candleKey("ACME", 5), connection: "reconnecting" });
    pickLevel(api, "ACME", "buy", 101);
    expect(sent).toEqual([]);
    expect(draftOf(useTicket.getState(), key()).price).toBe("101.00");
  });

  it("fills in the ticket instead where one click could not send", () => {
    useTicket.getState().setOneClick(true);
    useTicket.getState().edit(key(), { quantity: "" });
    pickLevel(api, "ACME", "buy", 100);
    useTicket.getState().edit(key(), { quantity: "5" });
    useTerminal.setState({ status: { state: "completed" } as never });
    pickLevel(api, "ACME", "buy", 101);
    expect(sent).toEqual([]);
    expect(draftOf(useTicket.getState(), key()).price).toBe("101.00");
  });

  it("removes a cancelled order when the exchange has cancelled it, and puts back one it has not", async () => {
    const resting = [1, 2, 3].map((order_id) => ({ order_id, symbol: "ACME" }) as never);
    useAccount.setState({ orders: resting });
    const cancelled: number[] = [];
    let work: () => Promise<unknown> = async () => ({});
    const canceller = {
      cancelOrder: (_simulation: string, _symbol: string, id: number) => {
        cancelled.push(id);
        return work();
      },
      cancelAllOrders: () => {
        cancelled.push(0);
        return work();
      },
    } as unknown as Api;
    const left = () => useAccount.getState().orders.map((item) => item.order_id);
    void cancelOrder(canceller, market, "ACME", 2);
    void cancelOrder(canceller, market, "ACME", 2); // Pressed twice.
    expect(useAccount.getState().cancelling.has(2)).toBe(true);
    await flush();
    expect([left(), cancelled]).toEqual([[1, 3], [2]]);

    work = () => Promise.reject(new TypeError("offline"));
    await cancelAll(canceller, market);
    expect(left()).toEqual([1, 3]);
    expect(useAccount.getState().cancelling.size).toBe(0);
    expect(useToasts.getState().items.at(-1)?.tone).toBe("error");
    work = async () => [];
    await cancelAll(canceller, market);
    expect(left()).toEqual([]);
  });

  it("knows when a market takes no orders", () => {
    const status = (state: string, warming = false) => ({ state, warming }) as never;
    expect(whyClosed(status("running"), false)).toBeNull();
    expect(whyClosed(status("paused"), false)).toBeNull();
    for (const state of ["created", "stopped", "completed", "failed"]) {
      expect(whyClosed(status(state), false), state).not.toBeNull();
    }
    expect(whyClosed(status("running", true), false)).toContain("opens");
    expect(whyClosed(status("running"), true)).toContain("gone");
  });
});
