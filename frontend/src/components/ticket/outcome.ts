/** What the exchange did with an order, in words. The numbers are the API's. */
import type { ErrorDescription } from "@/lib/errors";
import { fmtInt, fmtNumber } from "@/lib/format";
import type { AccountFillOut, OpenOrderOut, OrderIn, OrderOut } from "@/lib/types";

/** What was asked for. Flattening is an order too, sized by the server. */
export interface Request {
  symbol: string;
  side: OrderIn["side"];
  /** Null for a market order. */
  price: number | null;
  quantity: number;
  flatten?: boolean;
}

export type Outcome =
  | { kind: "order"; request: Request; order: OrderOut; decimals: number }
  | { kind: "error"; problem: ErrorDescription };

/** What the words need of an order: the exchange's answer to it, or what has become of it since. */
type Settled = Pick<
  OrderOut,
  | "status"
  | "reject_reason"
  | "cancel_reason"
  | "filled_quantity"
  | "resting_quantity"
  | "cancelled_quantity"
> & { fills: readonly Pick<OrderOut["fills"][number], "trade_id" | "price" | "quantity">[] };

/**
 * ``order`` as it stands now. One that was left waiting in the book trades later, or is cancelled:
 * without this the ticket would go on saying that it waits. ``orders`` are those still resting,
 * and ``fills`` the visitor's, newest first.
 */
export function followOrder(
  order: OrderOut,
  orders: readonly OpenOrderOut[],
  fills: readonly AccountFillOut[],
): Settled {
  const { order_id, resting_quantity, cancelled_quantity } = order;
  if (resting_quantity === 0) return order;
  const own = fills.filter((fill) => fill.order_id === order_id).toReversed();
  const traded = own.reduce((sum, fill) => sum + fill.quantity, 0);
  const filled = Math.max(order.filled_quantity, traded);
  const waits = orders.some((entry) => entry.order_id === order_id);
  if (waits && filled === order.filled_quantity) return order;
  const left = order.filled_quantity + resting_quantity - filled;
  return {
    ...order,
    status: left === 0 ? "filled" : waits ? "resting" : "cancelled",
    filled_quantity: filled,
    resting_quantity: waits ? left : 0,
    cancelled_quantity: cancelled_quantity + (waits ? 0 : left),
    fills: traded === filled ? own : order.fills,
  };
}

export type OutcomeTone = "good" | "waiting" | "none" | "bad";

export interface OutcomeText {
  /** One word or two for the badge. */
  label: string;
  tone: OutcomeTone;
  title: string;
  /** What follows from it, where that is not obvious. */
  detail: string | null;
}

/** "at 103.14", or "at 103.14 to 103.20" when several levels were traded with. */
function atPrices(prices: readonly number[], decimals: number): string {
  if (prices.length === 0) return "";
  const low = fmtNumber(Math.min(...prices), decimals);
  const high = fmtNumber(Math.max(...prices), decimals);
  return low === high ? ` at ${low}` : ` at ${low} to ${high}`;
}

function whyCancelled({ symbol, side, price, flatten }: Request, order: Settled, limit: string) {
  switch (order.cancel_reason) {
    case "no_liquidity": {
      const others = side === "buy" ? "selling" : "buying";
      const more = order.filled_quantity > 0 ? "Nobody else was" : "Nobody was";
      const where = price === null ? "" : ` at ${limit} or better`;
      const again = flatten ? " Flatten again once there are orders to trade with." : "";
      return `${more} ${others} ${symbol}${where}.${again}`;
    }
    case "self_trade_prevention":
      return "It met your own resting order, and you cannot trade with yourself.";
    default:
      return order.cancel_reason === null
        ? null
        : `Reason: ${order.cancel_reason.replaceAll("_", " ")}.`;
  }
}

export function describeOrder(request: Request, order: Settled, decimals: number): OutcomeText {
  const { symbol, side, price } = request;
  const done = side === "buy" ? "Bought" : "Sold";
  const asked = fmtInt(request.quantity);
  const limit = fmtNumber(price, decimals);
  const { filled_quantity: filled, resting_quantity, cancelled_quantity } = order;
  const at = atPrices(
    order.fills.map((fill) => fill.price),
    decimals,
  );

  if (order.status === "rejected") {
    const reason = order.reject_reason?.replaceAll("_", " ") ?? "no reason given";
    return {
      label: "Rejected",
      tone: "bad",
      title: "The exchange refused the order",
      detail: `Reason: ${reason}.`,
    };
  }
  if (filled > 0 && resting_quantity === 0 && cancelled_quantity === 0) {
    const closed = request.flatten ? "Position closed: " : "";
    const what = `${closed ? done.toLowerCase() : done} ${fmtInt(filled)} ${symbol}${at}`;
    return { label: "Filled", tone: "good", title: `${closed}${what}`, detail: null };
  }
  if (filled > 0) {
    const rest = [
      ...(resting_quantity > 0 ? [`${fmtInt(resting_quantity)} waiting in the book`] : []),
      ...(cancelled_quantity > 0 ? [`${fmtInt(cancelled_quantity)} cancelled`] : []),
    ].join(", ");
    return {
      label: "Part filled",
      tone: "good",
      title: `${done} ${fmtInt(filled)} of ${asked} ${symbol}${at}, ${rest}`,
      detail:
        cancelled_quantity > 0
          ? whyCancelled(request, order, limit)
          : `The rest trades when somebody ${side === "buy" ? "sells" : "buys"} at ${limit}.`,
    };
  }
  if (resting_quantity > 0) {
    return {
      label: "Resting",
      tone: "waiting",
      title: `Your order to ${side} ${fmtInt(resting_quantity)} ${symbol} at ${limit} is in the book`,
      detail: `It trades when somebody ${side === "buy" ? "sells" : "buys"} at that price.`,
    };
  }
  return {
    label: "Cancelled",
    tone: "none",
    title: `Nothing ${side === "buy" ? "bought" : "sold"}: all ${asked} cancelled`,
    detail: whyCancelled(request, order, limit),
  };
}

/** An order refused by the API, in the terms of the ticket where its own are not. */
export function describeRefusal(
  problem: ErrorDescription,
  step: string,
): Omit<OutcomeText, "tone"> {
  const plain: Record<string, [title: string, detail: string]> = {
    invalid_price: [`Prices here move in steps of ${step}`, "Nothing was sent to the market."],
    invalid_state: ["The market is not open", "Start or reset it to trade."],
    network_error: [
      "No answer from the server",
      "The order may have arrived: check your orders before sending it again.",
    ],
    not_yours: ["This market is somebody else's", "You can watch it, or open your own to trade."],
    flat: ["Nothing to close", "You have no position in this market."],
  };
  const found = plain[problem.code];
  return {
    label: "Not sent",
    title: found?.[0] ?? problem.message,
    detail: found?.[1] ?? (problem.lines.join(". ") || null),
  };
}

/** Resting orders of the visitor's that somebody just traded with. ``orders`` are those still
 * resting afterwards. */
export function describePassive(
  fills: readonly AccountFillOut[],
  orders: readonly OpenOrderOut[],
  decimals: (symbol: string) => number,
): { title: string; detail: string } | null {
  const [first] = fills;
  if (first === undefined) return null;
  const ids = new Set(fills.map((fill) => fill.order_id));
  if (ids.size > 1) {
    return {
      title: `${ids.size} of your resting orders traded`,
      detail: [...new Set(fills.map((fill) => fill.symbol))].join(", "),
    };
  }
  const shares = fills.reduce((sum, fill) => sum + fill.quantity, 0);
  const prices = fills.map((fill) => fill.price);
  const at = atPrices(prices, decimals(first.symbol));
  const left = orders.find((order) => order.order_id === first.order_id)?.remaining_quantity;
  return {
    title: `${first.side === "buy" ? "Bought" : "Sold"} ${fmtInt(shares)} ${first.symbol}${at}`,
    detail:
      left === undefined
        ? "Your resting order is filled."
        : `Your resting order has ${fmtInt(left)} left.`,
  };
}
