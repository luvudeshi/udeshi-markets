/**
 * Everything the visitor can do to the market, callable from any part of the page: the ticket,
 * the book, the portfolio, a shortcut. Each shows at once what was asked for, sends it, and says
 * what came of it.
 */
import { changeOrders, refreshAccount, useAccount } from "@/components/account/account-store";
import { useView } from "@/components/shell/view-store";
import { toast } from "@/components/ui/toast";
import type { Api } from "@/lib/api";
import { describeError } from "@/lib/errors";
import { decimalsOf } from "@/lib/format";
import { useTerminal } from "@/lib/stream/store";
import type { SimulationStatus } from "@/lib/stream/messages";
import type { OrderIn, OrderOut } from "@/lib/types";

import { describeOrder, describeRefusal, type Outcome, type Request } from "./outcome";
import { draftKey, draftOf, parseQuantity, useTicket, type Side } from "./ticket-store";

/** The same order again within this long of the last is a double click, not a second order. */
const REPEAT_MS = 400;

/** Orders under way (Infinity), or just answered: until when the same one is not sent again. */
const recent = new Map<string, number>();

/** Whether ``key`` may be sent now. If so it may not again until ``settle`` and a moment more. */
function claim(key: string): boolean {
  const now = Date.now();
  if ((recent.get(key) ?? 0) > now) return false;
  recent.set(key, Number.POSITIVE_INFINITY);
  return true;
}
function settle(key: string, sentAt: number): void {
  recent.set(key, sentAt + REPEAT_MS);
  for (const [other, until] of recent) if (until <= Date.now()) recent.delete(other);
}

/** Why orders cannot be sent now, or null if they can. */
export function whyClosed(status: SimulationStatus | null, gone: boolean): string | null {
  if (gone) return "This market is gone: reload to find another.";
  if (status === null) return "Waiting for the market.";
  if (status.warming) return "The market opens in a moment.";
  switch (status.state) {
    case "created":
      return "Press Start to open this market, then trade.";
    case "running":
    case "paused":
      return null;
    case "failed":
      return "This market stopped with an error. Reset it to trade again.";
    default:
      return "This market has finished. Reset it to trade again.";
  }
}

function tickOf(symbol: string): number {
  return useTerminal.getState().markets[symbol]?.market.tick_size ?? 0.01;
}

/** Whether the ticket's place for outcomes is in sight. Where it is not (another tab, a short
 * window, a phone's keyboard over it), an outcome is said in a toast. */
let inSight: () => boolean = () => false;
export function ticketShown(place: () => boolean): () => void {
  inSight = place;
  return () => {
    if (inSight === place) inSight = () => false;
  };
}

function report(simulationId: string, symbol: string, outcome: Outcome): void {
  useTicket.getState().report(draftKey(simulationId, symbol), outcome);
  if (useTerminal.getState().selectedSymbol === symbol && inSight()) return;
  if (outcome.kind === "error") {
    const { title, detail } = describeRefusal(outcome.problem, String(tickOf(symbol)));
    toast({ title, tone: "error", detail: detail ?? undefined });
  } else {
    const { title, detail, tone } = describeOrder(outcome.request, outcome.order, outcome.decimals);
    const looks = { good: "success", waiting: "info", none: "warning", bad: "error" } as const;
    toast({ title, tone: looks[tone], detail: detail ?? undefined });
  }
}

let nextPending = 1;

/** Sends ``request`` with ``call``: pending at once, and then as the exchange answered. */
async function place(
  simulationId: string,
  key: string,
  request: Request,
  call: () => Promise<OrderOut>,
): Promise<void> {
  if (!claim(key)) return;
  const sentAt = Date.now();
  const { symbol, side, price, quantity } = request;
  const id = nextPending++;
  const { run } = useTerminal.getState();
  useAccount.setState(({ pending }) => ({
    pending: [...pending, { id, symbol, side, price, quantity }],
  }));
  let outcome: Outcome;
  try {
    const order = await call();
    const sized = request.flatten
      ? { ...request, quantity: order.filled_quantity + order.cancelled_quantity }
      : request;
    outcome = { kind: "order", request: sized, order, decimals: decimalsOf(tickOf(symbol)) };
  } catch (error) {
    const problem = describeError(error);
    if (problem.code === "not_yours") useTicket.getState().refused(simulationId);
    outcome = { kind: "error", problem };
  }
  settle(key, sentAt);
  useAccount.setState(({ pending }) => ({ pending: pending.filter((order) => order.id !== id) }));
  const { simulationId: current, run: currentRun, status } = useTerminal.getState();
  // Another market is on screen, or this one has started over: the order is not in it.
  if (current !== simulationId || currentRun !== run) return;
  if (outcome.kind === "order" && price !== null && outcome.order.resting_quantity > 0) {
    const { order_id, resting_quantity } = outcome.order;
    changeOrders((orders) =>
      order_id === null || orders.some((order) => order.order_id === order_id)
        ? orders
        : [
            ...orders,
            {
              order_id,
              symbol,
              side,
              price,
              price_ticks: Math.round(price / tickOf(symbol)),
              original_quantity: quantity,
              remaining_quantity: resting_quantity,
              time_seconds: status?.time_seconds ?? 0,
            },
          ],
    );
  }
  report(simulationId, symbol, outcome);
  refreshAccount();
}

/** ``what`` tells orders apart: while one is under way, and for a moment after, the same is not
 * sent again. */
export function sendOrder(
  api: Api,
  simulationId: string,
  symbol: string,
  order: OrderIn,
  what = JSON.stringify(order),
): Promise<void> {
  const key = `${simulationId}/${symbol}/${what}`;
  const { side, quantity } = order;
  const request = { symbol, side, price: order.price ?? null, quantity };
  return place(simulationId, key, request, () => api.submitOrder(simulationId, symbol, order));
}

/** Closes the position in ``symbol`` at the market, as far as the book allows. */
export function flatten(api: Api, simulationId: string, symbol: string): Promise<void> {
  const position = useAccount
    .getState()
    .portfolio?.positions.find((entry) => entry.symbol === symbol);
  const held = position?.quantity ?? 0;
  const request: Request = {
    symbol,
    side: held < 0 ? "buy" : "sell",
    price: null,
    quantity: Math.abs(held),
    flatten: true,
  };
  // The rest of a position that closed in part is another order.
  return place(simulationId, `${simulationId}/${symbol}/flatten/${held}`, request, () =>
    api.flatten(simulationId, symbol),
  );
}

function setCancelling(ids: readonly number[], on: boolean): void {
  useAccount.setState((state) => {
    const cancelling = new Set(state.cancelling);
    for (const id of ids)
      if (on) cancelling.add(id);
      else cancelling.delete(id);
    return { cancelling };
  });
}

/** Whether they were cancelled. */
async function cancelling(
  simulationId: string,
  ids: readonly number[],
  call: () => Promise<unknown>,
): Promise<boolean> {
  // Order ids start over with every run and simulation: the answer is about those shown then.
  const { run } = useTerminal.getState();
  const elsewhere = () => {
    const now = useTerminal.getState();
    return now.simulationId !== simulationId || now.run !== run;
  };
  setCancelling(ids, true);
  try {
    await call();
    if (elsewhere()) return false;
    changeOrders((orders) => orders.filter((order) => !ids.includes(order.order_id)));
    return true;
  } catch (error) {
    if (elsewhere()) return false;
    const problem = describeError(error);
    if (problem.code === "not_yours") useTicket.getState().refused(simulationId);
    if (problem.code === "order_not_found") {
      toast({
        title: "Too late to cancel",
        tone: "info",
        detail: "That order is no longer resting.",
      });
    } else {
      const { title, detail } = describeRefusal(problem, "");
      const what = problem.code === "network_error" ? "It may not have been cancelled." : detail;
      toast({ title, tone: "error", detail: what ?? undefined });
    }
    return false;
  } finally {
    if (!elsewhere()) {
      setCancelling(ids, false);
      refreshAccount();
    }
  }
}

export async function cancelOrder(
  api: Api,
  simulationId: string,
  symbol: string,
  orderId: number,
): Promise<void> {
  if (useAccount.getState().cancelling.has(orderId)) return;
  await cancelling(simulationId, [orderId], () => api.cancelOrder(simulationId, symbol, orderId));
}

/** Cancels the visitor's resting orders in every market, and returns how many there were (0 if
 * nothing was cancelled). */
export async function cancelAll(api: Api, simulationId: string): Promise<number> {
  const { orders, cancelling: under } = useAccount.getState();
  const ids = orders.map((order) => order.order_id);
  if (ids.length === 0 || ids.every((id) => under.has(id))) return 0;
  const done = await cancelling(simulationId, ids, () => api.cancelAllOrders(simulationId));
  return done ? ids.length : 0;
}

/**
 * A level of the book was pressed. The offers (asks) are there to be bought and the bids to be
 * sold to: it goes onto the ticket, or, with one-click trading on, straight to the market. Either
 * way at the price that was under the pointer, as a limit: however the book has moved since, it
 * cannot trade at a worse one.
 */
export function pickLevel(api: Api, symbol: string, side: Side, price: number): void {
  const { simulationId, status, closed, connection, focused } = useTerminal.getState();
  if (simulationId === null) return;
  const { oneClick, refusedBy, pick } = useTicket.getState();
  const key = draftKey(simulationId, symbol);
  const draft = draftOf(useTicket.getState(), key);
  const quantity = parseQuantity(draft.quantity);
  const open = whyClosed(status, closed) === null && !refusedBy.has(simulationId);
  // Just after another market is selected, or the stream is lost, the levels shown are old ones.
  const current = connection === "live" && focused?.split("|")[0] === symbol;
  if (oneClick && open && current && quantity !== null) {
    const time_in_force = draft.timeInForce;
    const order: OrderIn = { side, type: "limit", price, quantity, time_in_force };
    void sendOrder(api, simulationId, symbol, order);
    return;
  }
  pick(key, side, price.toFixed(decimalsOf(tickOf(symbol))));
  useView.getState().show("trade");
}
