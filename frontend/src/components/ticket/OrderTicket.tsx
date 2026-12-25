"use client";

import { useEffect, useId, useRef, type FormEvent, type KeyboardEvent } from "react";

import { useAccount } from "@/components/account/account-store";
import { PositionStrip } from "@/components/account/PositionStrip";
import { useControls } from "@/components/controls/controls-store";
import { Button, Segmented, TextInput } from "@/components/ui/controls";
import { prefersReducedMotion } from "@/components/ui/motion";
import { Empty } from "@/components/ui/Panel";
import { useRoving } from "@/components/ui/roving";
import { useApi } from "@/lib/api-context";
import { decimalsOf, fmtInt, fmtNumber } from "@/lib/format";
import { useTerminal } from "@/lib/stream/store";
import type { OrderIn } from "@/lib/types";

import { OneClickToggle } from "./OneClickToggle";
import { OpenOrders } from "./OpenOrders";
import {
  draftKey,
  draftOf,
  orderFrom,
  parsePrice,
  parseQuantity,
  priceText,
  stepPrice,
  useTicket,
  type Draft,
  type OrderType,
  type Side,
  type TimeInForce,
} from "./ticket-store";
import { TicketResult } from "./TicketResult";
import { sendOrder, ticketShown, whyClosed } from "./trading";

const TYPES: readonly OrderType[] = ["limit", "market"];
const TIME_IN_FORCE: readonly TimeInForce[] = ["gtc", "ioc"];
const QUICK_QUANTITIES = [10, 50, 100, 500] as const;
/** Steps of an arrow key with Shift held. */
const BIG_STEP = 10;

/** Whether the first lines of ``place`` can be seen: in the window, not scrolled out of its panel,
 * and with nothing over it. */
function seen(place: HTMLElement | null): boolean {
  if (place === null) return false;
  const { left, top } = place.getBoundingClientRect();
  const [x, y] = [left + 12, top + 30];
  const view = window.visualViewport; // Without what a phone's keyboard covers.
  if (view !== null && y > view.offsetTop + view.height) return false;
  return place.contains(document.elementFromPoint(x, y));
}

/** What the order would do, for somebody who has not sent one before. */
function explain({ side, type, timeInForce }: Draft, price: string | null): string {
  const verb = side === "buy" ? "Buys" : "Sells";
  if (type === "market") {
    return `${verb} at once, at the best prices ${side === "buy" ? "on offer" : "bid"}, whatever they are.`;
  }
  const limit = price === null ? "your price" : price;
  const rest = timeInForce === "gtc" ? "waits in the book" : "is cancelled";
  return `${verb} at ${limit} or better. What does not trade at once ${rest}.`;
}

const SIDES: readonly Side[] = ["buy", "sell"];

function SideToggle({ side, onChange }: { side: Side; onChange: (side: Side) => void }) {
  const roving = useRoving({ keys: SIDES, current: side });
  return (
    <div
      role="radiogroup"
      aria-label="Side"
      className="grid w-24 grow grid-cols-2 gap-1 touch:w-full touch:shrink-0"
      {...roving.group}
    >
      {SIDES.map((option) => {
        const selected = option === side;
        return (
          <Button
            key={option}
            role="radio"
            aria-checked={selected}
            tone={selected ? (option === "buy" ? "bid" : "ask") : "default"}
            className={`h-5.5 ${selected ? "" : "text-muted"}`}
            onClick={() => onChange(option)}
            {...roving.item(option)}
          >
            {option === "buy" ? "Buy" : "Sell"}
          </Button>
        );
      })}
    </div>
  );
}

function TicketForm({ simulationId, symbol }: { simulationId: string; symbol: string }) {
  const api = useApi();
  const priceId = useId();
  const quantityId = useId();
  const key = draftKey(simulationId, symbol);
  const draft = useTicket((state) => draftOf(state, key));
  const outcome = useTicket((state) => state.outcomes[key]);
  const arriving = useTicket((state) => state.arriving === key);
  const refused = useTicket((state) => state.refusedBy.has(simulationId));
  const sending = useAccount((state) => state.pending.some((order) => order.symbol === symbol));
  const tick = useTerminal((state) => state.markets[symbol]?.market.tick_size ?? 0.01);
  // The backend's best price on the other side: what a marketable order would trade against.
  const best = useTerminal((state) => {
    const book = state.markets[symbol]?.book;
    return (draft.side === "buy" ? book?.best_ask : book?.best_bid) ?? null;
  });
  const closed = useTerminal((state) => whyClosed(state.status, state.closed));
  const paused = useTerminal((state) => state.status?.state === "paused");

  const { side, type } = draft;
  const decimals = decimalsOf(tick);
  const limit = type === "limit";
  const order = orderFrom(draft, best);
  const edit = (changes: Partial<Draft>) => useTicket.getState().edit(key, changes);

  // What the button said when it was pressed is what is sent, though a price that follows the
  // market may have moved before the press ends.
  const pressed = useRef<OrderIn | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const sent = pressed.current ?? order;
    pressed.current = null;
    if (sent === null || closed !== null || refused) return;
    // Pressed twice in a row it is one order, though a price that follows may differ by then.
    void sendOrder(api, simulationId, symbol, sent, JSON.stringify(draft));
  };

  const place = useRef<HTMLDivElement>(null);
  useEffect(() => ticketShown(() => seen(place.current)), []);

  // A level picked in the book arrives: the price lights up, and the quantity is ready to be
  // typed over or sent with Enter. (Not with a finger: that would bring up the keyboard.)
  const price = useRef<HTMLInputElement>(null);
  const quantity = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!arriving) return;
    useTicket.getState().arrived();
    if (window.matchMedia("(pointer: fine)").matches) {
      quantity.current?.focus({ preventScroll: true });
      quantity.current?.select();
    }
    if (prefersReducedMotion()) return;
    price.current?.animate(
      [{ backgroundColor: "rgb(226 166 64 / 0.4)" }, { backgroundColor: "transparent" }],
      { duration: 450, easing: "ease-out" },
    );
  }, [arriving]);

  // Steps go from the price there is, or with nobody to trade with from the last one there was.
  const last = useTerminal((state) => state.markets[symbol]?.market.last_price ?? null);
  const from = draft.price === "" ? (best ?? last) : parsePrice(draft.price);
  const move = (steps: number) => {
    if (from !== null) edit({ price: stepPrice(from, tick, steps, decimals) });
  };
  const add = (steps: number) =>
    edit({ quantity: String(Math.max(1, (parseQuantity(draft.quantity) ?? 0) + steps)) });
  const arrows = (step: (by: number) => void) => (event: KeyboardEvent) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    step((event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? BIG_STEP : 1));
  };

  const limitPrice = order?.price ?? null;
  const shownPrice = limitPrice === null ? null : fmtNumber(limitPrice, decimals);
  const verb = side === "buy" ? "Buy" : "Sell";
  const missing =
    parseQuantity(draft.quantity) === null
      ? "Enter a quantity"
      : `Nobody is ${side === "buy" ? "selling" : "buying"}: enter a price`;

  return (
    <form
      onSubmit={submit}
      // A key held down is one order.
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.repeat) event.preventDefault();
      }}
      className="flex flex-col gap-2 p-2.5"
      noValidate
    >
      {/* One row, or with a finger two. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SideToggle side={side} onChange={(next) => edit({ side: next })} />
        <Segmented
          label="Order type"
          options={TYPES}
          value={type}
          onChange={(next) => edit({ type: next })}
          format={(value) => (value === "limit" ? "Limit" : "Market")}
        />
        {/* Elsewhere it is over the book, which a phone does not show together with this. */}
        <OneClickToggle className="md:hidden" />
        <Segmented
          label="What to do with the part that does not trade at once"
          options={TIME_IN_FORCE}
          value={draft.timeInForce}
          onChange={(next) => edit({ timeInForce: next })}
          format={(value) => (
            <abbr
              className="no-underline"
              title={
                value === "gtc"
                  ? "Good till cancelled: it waits in the book"
                  : "Immediate or cancel: it is cancelled"
              }
            >
              {value.toUpperCase()}
            </abbr>
          )}
          disabled={!limit}
        />
      </div>
      <div className="grid grid-cols-2 gap-2 touch:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-1 touch:grid touch:grid-cols-[1fr_7rem] touch:gap-x-2">
          <label htmlFor={priceId} className="label-caps touch:col-span-2">
            Price
          </label>
          <div className="flex">
            <Button
              className="h-7 w-6 shrink-0 rounded-r-none border-r-0 px-0 touch:w-11 touch:px-0"
              disabled={!limit || from === null}
              onClick={() => move(-1)}
              aria-label={`One step down (${tick})`}
            >
              −
            </Button>
            <TextInput
              ref={price}
              id={priceId}
              inputMode="decimal"
              autoComplete="off"
              placeholder={limit ? (best === null ? "" : priceText(best, decimals)) : "Market"}
              value={limit ? draft.price : ""}
              disabled={!limit}
              onChange={(event) => edit({ price: event.target.value.trim() })}
              onKeyDown={arrows(move)}
              aria-invalid={limit && draft.price !== "" && parsePrice(draft.price) === null}
              className="rounded-none text-center placeholder:text-muted"
            />
            <Button
              className="h-7 w-6 shrink-0 rounded-l-none border-l-0 px-0 touch:w-11 touch:px-0"
              disabled={!limit || from === null}
              onClick={() => move(1)}
              aria-label={`One step up (${tick})`}
            >
              +
            </Button>
          </div>
          <button
            type="button"
            className={`h-5.5 rounded-[2px] border text-2xs disabled:opacity-40 touch:h-11 touch:text-data ${limit && draft.price === "" ? "border-accent/40 bg-accent-soft text-accent" : "border-line-strong text-muted enabled:hover:bg-hover enabled:hover:text-text"}`}
            disabled={!limit}
            aria-pressed={draft.price === ""}
            onClick={() => edit({ price: "" })}
            title={`Follow the best ${side === "buy" ? "ask: the lowest anybody sells at" : "bid: the highest anybody buys at"}`}
          >
            Best {side === "buy" ? "ask" : "bid"}
          </button>
        </div>
        <div className="flex min-w-0 flex-col gap-1 touch:grid touch:grid-cols-[1fr_9rem] touch:gap-x-2">
          <label htmlFor={quantityId} className="label-caps touch:col-span-2">
            Quantity
          </label>
          <TextInput
            ref={quantity}
            id={quantityId}
            inputMode="numeric"
            autoComplete="off"
            value={draft.quantity}
            onChange={(event) => edit({ quantity: event.target.value.trim() })}
            onKeyDown={arrows(add)}
            aria-invalid={draft.quantity !== "" && parseQuantity(draft.quantity) === null}
            className="text-center"
          />
          <div
            role="group"
            aria-label="Quick quantities"
            className="grid grid-cols-4 touch:grid-cols-3"
          >
            {QUICK_QUANTITIES.map((shares) => {
              const chosen = draft.quantity === String(shares);
              return (
                <button
                  key={shares}
                  type="button"
                  aria-pressed={chosen}
                  aria-label={`${shares} shares`}
                  onClick={() => edit({ quantity: String(shares) })}
                  className={`num h-5.5 border-y border-r border-line-strong text-2xs first:rounded-l-[2px] first:border-l last:rounded-r-[2px] touch:last:hidden touch:h-11 touch:text-data ${chosen ? "bg-accent-soft text-accent" : "text-muted hover:bg-hover hover:text-text"}`}
                >
                  {shares}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      {/* On a short screen the form scrolls under it. */}
      <div className="touch:sticky touch:bottom-0 touch:z-10 touch:-my-1.5 touch:bg-panel touch:py-1.5">
        <Button
          type="submit"
          tone={side === "buy" ? "bid" : "ask"}
          className={`h-8 w-full text-figure ${sending ? "animate-pulse" : ""}`}
          aria-busy={sending}
          disabled={order === null || closed !== null || refused}
          onPointerDown={() => (pressed.current = order)}
          onClick={(event) => {
            if (event.detail === 0) pressed.current = null; // From the keyboard: no press before it.
          }}
          data-testid="ticket-submit"
        >
          {order === null ? (
            missing
          ) : (
            <>
              {verb} <span className="num">{fmtInt(order.quantity)}</span> {symbol}{" "}
              {shownPrice === null ? (
                "at market"
              ) : (
                <>
                  @ <span className="num">{shownPrice}</span>
                </>
              )}
            </>
          )}
        </Button>
      </div>
      <div ref={place} className="min-h-8">
        {refused ? (
          <div
            role="status"
            className="flex items-center justify-between gap-2 text-data text-muted"
          >
            <span>This market is somebody else&apos;s: you can watch it, not trade in it.</span>
            <Button onClick={() => useControls.getState().openDialog()}>Open my own</Button>
          </div>
        ) : closed !== null ? (
          <p role="status" data-testid="ticket-closed" className="text-data text-accent">
            {closed}
          </p>
        ) : outcome !== undefined ? (
          <div className={sending ? "opacity-50" : ""}>
            <TicketResult outcome={outcome} tick={String(tick)} />
          </div>
        ) : (
          <p className="text-2xs text-muted" data-testid="ticket-note">
            {explain(draft, shownPrice)}
            {paused && " Paused: the others react once you resume."}
          </p>
        )}
      </div>
    </form>
  );
}

/**
 * Order entry for the selected market, as the API user (participant 1,000,000): the same
 * kernel path, ownership checks and digest as any agent's orders. Above it what the visitor
 * holds, below it their resting orders.
 */
export function OrderTicket() {
  const simulationId = useTerminal((state) => state.simulationId);
  const symbol = useTerminal((state) =>
    state.selectedSymbol !== null && state.markets[state.selectedSymbol] !== undefined
      ? state.selectedSymbol
      : null,
  );
  const decimals = useTerminal((state) =>
    decimalsOf((symbol === null ? undefined : state.markets[symbol]?.market.tick_size) ?? 0.01),
  );
  const closed = useTerminal((state) => whyClosed(state.status, state.closed) !== null);

  if (simulationId === null || symbol === null) return <Empty>No market selected</Empty>;
  return (
    <div data-testid="order-ticket" className="flex flex-col">
      <PositionStrip
        simulationId={simulationId}
        symbol={symbol}
        decimals={decimals}
        closed={closed}
      />
      <TicketForm
        key={draftKey(simulationId, symbol)}
        simulationId={simulationId}
        symbol={symbol}
      />
      <OpenOrders simulationId={simulationId} />
    </div>
  );
}
