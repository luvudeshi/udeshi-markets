"use client";

import { useEffect, useRef, type FocusEvent } from "react";

import { useAccount, type PendingOrder } from "@/components/account/account-store";
import { Button } from "@/components/ui/controls";
import { useApi } from "@/lib/api-context";
import { describeError } from "@/lib/errors";
import { decimalsOf, fmtInt, fmtNumber } from "@/lib/format";
import { useTerminal } from "@/lib/stream/store";
import type { OpenOrderOut } from "@/lib/types";

import { cancelAll, cancelOrder } from "./trading";

const COLUMNS = "grid grid-cols-[1.1fr_0.8fr_1fr_1.3fr_3.4rem] items-center gap-x-2 px-2.5";

function useDecimals(symbol: string): number {
  return useTerminal((state) => decimalsOf(state.markets[symbol]?.market.tick_size ?? 0.01));
}

function SideCell({ side }: { side: OpenOrderOut["side"] }) {
  return (
    <span role="cell" className={side === "buy" ? "text-bid" : "text-ask"}>
      {side === "buy" ? "Buy" : "Sell"}
    </span>
  );
}

/** An order that has been sent and not answered yet: shown at once, where it will rest if it
 * does. */
function Pending({ order }: { order: PendingOrder }) {
  const decimals = useDecimals(order.symbol);
  return (
    <div
      role="row"
      data-testid="pending-order-row"
      className={`h-(--row-tap) animate-pulse text-data opacity-70 ${COLUMNS}`}
    >
      <span role="cell">{order.symbol}</span>
      <SideCell side={order.side} />
      <span role="cell" className="num text-right">
        {order.price === null ? "Market" : fmtNumber(order.price, decimals)}
      </span>
      <span role="cell" className="num text-right">
        {fmtInt(order.quantity)}
      </span>
      <span role="cell" className="text-right text-muted">
        Sending
      </span>
    </div>
  );
}

function Resting({ order, simulationId }: { order: OpenOrderOut; simulationId: string }) {
  const api = useApi();
  const decimals = useDecimals(order.symbol);
  const cancelling = useAccount((state) => state.cancelling.has(order.order_id));
  return (
    <div
      role="row"
      data-testid="open-order-row"
      data-order-id={order.order_id}
      className={`h-(--row-tap) text-data hover:bg-hover ${COLUMNS} ${cancelling ? "opacity-50" : ""}`}
    >
      <span role="cell">{order.symbol}</span>
      <SideCell side={order.side} />
      <span role="cell" className={`num text-right ${cancelling ? "line-through" : ""}`}>
        {fmtNumber(order.price, decimals)}
      </span>
      <span role="cell" className="num text-right">
        {fmtInt(order.remaining_quantity)}
        <span className="text-faint"> / {fmtInt(order.original_quantity)}</span>
      </span>
      <span role="cell" className="flex justify-end">
        <Button
          tone="ghost"
          className="h-(--row) px-1.5"
          aria-disabled={cancelling}
          onClick={() => void cancelOrder(api, simulationId, order.symbol, order.order_id)}
          aria-label={`Cancel order ${order.order_id}`}
        >
          Cancel
        </Button>
      </span>
    </div>
  );
}

/** Keeps the keyboard in the list when the button it was on goes with its order: on the next
 * order's, or on the heading after the last. */
function useKeptFocus(orders: readonly OpenOrderOut[]) {
  const list = useRef<HTMLElement>(null);
  const at = useRef<number | null>(null);
  const buttons = () => [...(list.current?.querySelectorAll("button") ?? [])];
  useEffect(() => {
    if (at.current === null || document.activeElement !== document.body) return;
    const left = buttons();
    const next = left[Math.min(at.current, left.length - 1)] ?? list.current?.querySelector("h3");
    next?.focus({ preventScroll: true });
  }, [orders]);
  return {
    ref: list,
    onFocus: (event: FocusEvent) => {
      at.current = buttons().indexOf(event.target as HTMLButtonElement);
    },
    onBlur: () => {
      at.current = null; // Not called for what is taken out of the page.
    },
  };
}

/** The visitor's resting orders in every market, and those on their way. */
export function OpenOrders({ simulationId }: { simulationId: string }) {
  const api = useApi();
  const orders = useAccount((state) => state.orders);
  const pending = useAccount((state) => state.pending);
  const ready = useAccount((state) => state.ready);
  const error = useAccount((state) => state.error);
  const focus = useKeptFocus(orders);
  const none = orders.length === 0 && pending.length === 0;
  return (
    <section
      data-testid="open-orders"
      aria-label="Your resting orders"
      // Not a box of its own: its header sticks to the ticket's lower edge (below).
      className="contents"
      {...focus}
    >
      {/* While there are any it stays in view, however far down the list is. */}
      <header
        className={`flex h-7 shrink-0 items-center justify-between border-y border-line bg-raised px-2.5 touch:static touch:h-12 ${none ? "" : "sticky bottom-0 z-10"}`}
      >
        <h3 tabIndex={-1} className="font-medium outline-none">
          Your orders{" "}
          <span className="num text-2xs font-normal text-muted">
            {ready && orders.length > 0 ? orders.length : ""}
          </span>
        </h3>
        {orders.length > 0 && (
          <Button
            tone="ghost"
            className="h-5.5 px-1.5"
            onClick={() => void cancelAll(api, simulationId)}
            data-testid="cancel-all"
          >
            Cancel all
          </Button>
        )}
      </header>
      {error !== null && (
        <div role="alert" className="px-2.5 py-1 text-data text-ask">
          Could not load your orders: {describeError(error).message}
        </div>
      )}
      {none ? (
        <div className="px-2.5 py-2 text-data text-faint">
          {ready
            ? "No resting orders. A limit order that does not trade at once waits here."
            : error === null && "Loading"}
        </div>
      ) : (
        <div role="table" aria-label="Your resting orders" className="flex flex-col">
          <div role="row" className={`label-caps h-(--row) ${COLUMNS}`}>
            <span role="columnheader">Market</span>
            <span role="columnheader">Side</span>
            <span role="columnheader" className="text-right">
              Price
            </span>
            <span
              role="columnheader"
              className="text-right"
              title="Shares still to trade, of those ordered"
            >
              Left / Qty
            </span>
            <span role="columnheader" className="sr-only">
              Action
            </span>
          </div>
          {/* The newest first: it is the one just sent. */}
          {pending.toReversed().map((order) => (
            <Pending key={order.id} order={order} />
          ))}
          {orders.toReversed().map((order) => (
            <Resting key={order.order_id} order={order} simulationId={simulationId} />
          ))}
        </div>
      )}
    </section>
  );
}
