"use client";

import { useMemo } from "react";

import { useAccount } from "@/components/account/account-store";
import { draftKey, parsePrice, useTicket } from "@/components/ticket/ticket-store";
import { useTerminal } from "@/lib/stream/store";

import type { BookSide } from "./holding";

/** The visitor's own quantity at one price. */
export interface Mine {
  quantity: number;
  /** Some of it is still on its way to the exchange. */
  pending: boolean;
}

/** The visitor's orders in a market by price (in ticks), for each side of its book. */
export function useMine(symbol: string): Record<BookSide, ReadonlyMap<number, Mine>> {
  const orders = useAccount((state) => state.orders);
  const pending = useAccount((state) => state.pending);
  const tick = useTerminal((state) => state.markets[symbol]?.market.tick_size ?? 0.01);
  return useMemo(() => {
    const mine = { bid: new Map<number, Mine>(), ask: new Map<number, Mine>() };
    const add = (side: BookSide, ticks: number, quantity: number, waiting: boolean) => {
      const levels = mine[side];
      const at = levels.get(ticks);
      levels.set(ticks, {
        quantity: (at?.quantity ?? 0) + quantity,
        pending: waiting || (at?.pending ?? false),
      });
    };
    for (const order of orders) {
      if (order.symbol !== symbol) continue;
      add(order.side === "buy" ? "bid" : "ask", order.price_ticks, order.remaining_quantity, false);
    }
    for (const order of pending) {
      if (order.symbol !== symbol || order.price === null) continue;
      // It will rest on its own side, or trade with the level that was pressed on the other one:
      // whichever row has its price shows it.
      for (const side of ["bid", "ask"] as const) {
        add(side, Math.round(order.price / tick), order.quantity, true);
      }
    }
    return mine;
  }, [orders, pending, symbol, tick]);
}

/** The level the ticket holds, if its order is at a price somebody chose: buying is done on the
 * ask side and selling on the bid side. */
export function useLoaded(symbol: string): { side: BookSide; price: number } | null {
  const simulationId = useTerminal((state) => state.simulationId);
  const draft = useTicket((state) =>
    simulationId === null ? undefined : state.drafts[draftKey(simulationId, symbol)],
  );
  return useMemo(() => {
    if (draft === undefined || draft.type === "market" || draft.price === "") return null;
    const price = parsePrice(draft.price);
    return price === null ? null : { side: draft.side === "buy" ? "ask" : "bid", price };
  }, [draft]);
}
