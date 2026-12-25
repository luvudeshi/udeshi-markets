/**
 * What the visitor is about to send. There is one draft per market of a simulation, kept while
 * other tabs and markets are looked at, and filled in by a click in the book.
 */
import { create } from "zustand";

import type { OrderIn } from "@/lib/types";

import type { Outcome } from "./outcome";

export type Side = OrderIn["side"];
export type OrderType = NonNullable<OrderIn["type"]>;
export type TimeInForce = NonNullable<OrderIn["time_in_force"]>;

export interface Draft {
  side: Side;
  type: OrderType;
  /** As typed. Empty: whatever the best price on the other side is when the order is sent. */
  price: string;
  quantity: string;
  timeInForce: TimeInForce;
}

const NEW_DRAFT: Draft = {
  side: "buy",
  type: "limit",
  price: "",
  quantity: "10",
  timeInForce: "gtc",
};

interface TicketStore {
  drafts: Record<string, Draft>;
  /** What became of the last order, by market, until its draft is changed. */
  outcomes: Record<string, Outcome>;
  /** A click in the book sends an order at once. Off at every visit: nothing should be sent by
   * somebody who does not remember turning it on. */
  oneClick: boolean;
  /** The market whose draft was just picked in the book, until the ticket has shown it. */
  arriving: string | null;
  /** Simulations that refused an order because they are somebody else's. */
  refusedBy: ReadonlySet<string>;

  edit(key: string, changes: Partial<Draft>): void;
  /** A level picked in the book: a limit order at its price, at the quantity already set. */
  pick(key: string, side: Side, price: string): void;
  arrived(): void;
  /** The simulation starts over: prices and outcomes of the run before are about nothing now. */
  startOver(simulationId: string): void;
  report(key: string, outcome: Outcome): void;
  setOneClick(on: boolean): void;
  refused(simulationId: string): void;
}

/** Where a market's draft is kept. */
export function draftKey(simulationId: string, symbol: string): string {
  return `${simulationId}/${symbol}`;
}

export function draftOf(state: Pick<TicketStore, "drafts">, key: string): Draft {
  return state.drafts[key] ?? NEW_DRAFT;
}

function without<T>(entries: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _, ...others } = entries;
  return others;
}

export const useTicket = create<TicketStore>()((set) => ({
  drafts: {},
  outcomes: {},
  oneClick: false,
  arriving: null,
  refusedBy: new Set<string>(),

  edit: (key, changes) =>
    set((state) => ({
      drafts: { ...state.drafts, [key]: { ...draftOf(state, key), ...changes } },
      outcomes: without(state.outcomes, key),
    })),
  pick: (key, side, price) =>
    set((state) => ({
      arriving: key,
      drafts: { ...state.drafts, [key]: { ...draftOf(state, key), side, type: "limit", price } },
      outcomes: without(state.outcomes, key),
    })),
  arrived: () => set({ arriving: null }),
  startOver: (simulationId) =>
    set(({ drafts, outcomes }) => {
      const mine = ([key]: [string, unknown]) => key.startsWith(draftKey(simulationId, ""));
      return {
        drafts: Object.fromEntries(
          Object.entries(drafts).map((entry) =>
            mine(entry) ? [entry[0], { ...entry[1], price: "" }] : entry,
          ),
        ),
        outcomes: Object.fromEntries(Object.entries(outcomes).filter((entry) => !mine(entry))),
      };
    }),
  report: (key, outcome) => set(({ outcomes }) => ({ outcomes: { ...outcomes, [key]: outcome } })),
  setOneClick: (oneClick) => set({ oneClick }),
  refused: (simulationId) =>
    set(({ refusedBy }) => ({ refusedBy: new Set([...refusedBy, simulationId]) })),
}));

// ---- Input parsing: is this a well-formed number? The API validates everything else ----------

const QUANTITY = /^\d+$/;
const PRICE = /^(\d+\.?\d*|\.\d+)$/;

export function parseQuantity(text: string): number | null {
  return QUANTITY.test(text) && Number(text) >= 1 ? Number(text) : null;
}

export function parsePrice(text: string): number | null {
  return PRICE.test(text) && Number(text) > 0 ? Number(text) : null;
}

/** A price as the ticket's input holds it: the market's decimals, no separators. */
export function priceText(price: number, decimals: number): string {
  return price.toFixed(decimals);
}

/** ``price`` moved by ``steps`` of the market's price grid, and never to zero. */
export function stepPrice(price: number, tick: number, steps: number, decimals: number): string {
  return priceText(Math.max(1, Math.round(price / tick) + steps) * tick, decimals);
}

/** The order a draft makes, with the price ``best`` standing in for one left empty; null while
 * something is missing. */
export function orderFrom(draft: Draft, best: number | null): OrderIn | null {
  const { side, type } = draft;
  const quantity = parseQuantity(draft.quantity);
  if (quantity === null) return null;
  if (type === "market") return { side, type, quantity };
  const price = draft.price === "" ? best : parsePrice(draft.price);
  if (price === null) return null;
  return { side, type, price, quantity, time_in_force: draft.timeInForce };
}
