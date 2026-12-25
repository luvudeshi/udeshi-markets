"use client";

import { memo, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

import { useTicket } from "@/components/ticket/ticket-store";
import { useDirection, useFlash } from "@/components/ui/useFlash";
import { DASH, fmtInt, fmtNumber } from "@/lib/format";
import type { OrderBookOut } from "@/lib/types";

import { neighbour, placeOf, type BookSide, type HeldLevel } from "./holding";
import { useHeldBook } from "./useHeldBook";
import { useLoaded, useMine, type Mine } from "./useMine";

/** Where both sides are stacked: the ladder of a mouse. With a finger they stand side by side
 * instead (`touch:`), which leaves room for rows of 44 px. */
const COLUMNS =
  "grid grid-cols-[1.35fr_0.9fr_0.5fr_1fr] items-center gap-x-2 px-2.5 touch:grid-cols-2";

/** The stream's 15 levels: a side takes no more height than they fill. */
const SIDE =
  "flex min-h-0 flex-1 flex-col overflow-hidden [container-type:size] max-h-[calc(15*var(--row-book))]";
/** Inside it, as many rows as fit whole. */
const ROWS = "flex overflow-hidden max-h-[round(down,100cqh,var(--row-book))]";

/** The deepest cumulative quantity on either side: the full width of a depth bar. */
export function deepestLevel(book: OrderBookOut): number {
  return Math.max(
    book.bids.at(-1)?.cumulative_quantity ?? 0,
    book.asks.at(-1)?.cumulative_quantity ?? 0,
  );
}

/** Flashes when the size at a price changes. Keyed by price: another price in the same row is
 * not a change of size. */
function Quantity({ value }: { value: number }) {
  const element = useFlash<HTMLSpanElement>(value, "neutral");
  return <span ref={element}>{fmtInt(value)}</span>;
}

interface RowProps {
  side: BookSide;
  price: number;
  ticks: number;
  /** Null: nothing is left at this price. */
  quantity: number | null;
  orders: number;
  cumulative: number;
  /** A rendering scale: the depth bar's share of the panel width, nothing more. */
  share: number;
  /** What the visitor has resting here, and whether some of it is still on its way. */
  mine: number;
  pending: boolean;
  /** The ticket holds an order at this price. */
  loaded: boolean;
  decimals: number;
  tabStop: boolean;
  /** Null: it can only be read. */
  verb: "Buy" | "Sell" | null;
}

/** One row of the ladder. Rows are slots: they stay where they are and what they show changes,
 * so the element under the pointer is the same one from press to release. */
const LevelRow = memo(function LevelRow(props: RowProps) {
  const { side, price, ticks, quantity, share, mine, pending, loaded, decimals, verb } = props;
  const ask = side === "ask";
  const Row = verb === null ? "div" : "button";
  const shown = fmtNumber(price, decimals);
  return (
    <Row
      type={verb === null ? undefined : "button"}
      data-testid={ask ? "book-ask-row" : "book-bid-row"}
      data-price={price}
      data-side={side}
      data-mine={mine || undefined}
      data-loaded={loaded || undefined}
      data-gone={quantity === null || undefined}
      {...(verb !== null && { "data-roving": "", tabIndex: props.tabStop ? 0 : -1 })}
      className={`num relative h-(--row-book) shrink-0 text-left text-data leading-(--row) touch:text-figure ${COLUMNS} ${
        verb === null
          ? ""
          : "group cursor-pointer outline-offset-[-1px] select-none hover:bg-hover active:bg-accent-soft"
      } ${
        loaded ? "shadow-[inset_0_0_0_1px_var(--color-accent)]" : ""
      } ${mine > 0 && !loaded ? "shadow-[inset_2px_0_0_var(--color-accent)]" : ""}`}
    >
      <span
        aria-hidden="true"
        className={`absolute inset-x-0 inset-y-px transition-transform duration-120 ease-linear ${ask ? "origin-right bg-ask-soft touch:origin-left" : "origin-right bg-bid-soft"}`}
        style={{ transform: `scaleX(${share})` }}
      />
      <span
        className={`relative flex items-center gap-1.5 ${quantity === null ? "text-faint" : ask ? "text-ask" : "text-bid"} ${ask ? "" : "touch:order-2 touch:flex-row-reverse"}`}
      >
        {/* The row's name reads "Buy at 103.14 yours: 10 60 in 3 orders". */}
        {verb !== null && <span className="sr-only">{verb} at </span>}
        {shown}
        {mine > 0 && <span className="sr-only">yours: </span>}
        {mine > 0 && (
          <span
            data-testid="book-mine"
            title={pending ? "Your order, on its way" : "Your resting orders at this price"}
            className={`rounded-[2px] px-1 text-2xs leading-3.5 font-medium ${pending ? "animate-pulse text-accent ring-1 ring-accent/60 ring-inset" : "bg-accent text-bg"}`}
          >
            {fmtInt(mine)}
          </span>
        )}
      </span>
      <span className={`relative text-right text-text ${ask ? "" : "touch:text-left"}`}>
        {quantity === null ? DASH : <Quantity key={ticks} value={quantity} />}
        <span className="sr-only"> in </span>
      </span>
      <span className="relative text-right text-faint touch:hidden">
        {quantity === null ? "" : props.orders}
        <span className="sr-only"> orders</span>
      </span>
      <span className="relative text-right text-muted touch:hidden" aria-hidden="true">
        <span className="group-hover:invisible group-focus-visible:invisible">
          {quantity === null ? "\u00a0" : fmtInt(props.cumulative)}
        </span>
        {/* What a press here is for. */}
        <span
          className={`invisible absolute inset-y-0 right-0 font-sans font-medium group-hover:visible group-focus-visible:visible ${ask ? "text-bid" : "text-ask"}`}
        >
          {verb}
        </span>
      </span>
    </Row>
  );
});

function NoLevels({ children }: { children: string }) {
  return (
    <div className="flex h-(--row-book) shrink-0 items-center px-2.5 text-data text-faint">
      {children}
    </div>
  );
}

function Quote({
  label,
  value,
  testId,
  tone = "text-text",
}: {
  label: string;
  value: string;
  testId: string;
  tone?: string;
}) {
  return (
    <span className="flex flex-col items-end">
      <span className="text-2xs text-muted">{label}</span>
      <span className={`num ${tone}`} data-testid={testId}>
        {value}
      </span>
    </span>
  );
}

/** Between the two sides: the midprice, the largest number on the screen, with the way it last
 * moved, and the best prices around it. */
function Inside({ book, decimals }: { book: OrderBookOut; decimals: number }) {
  const direction = useDirection(book.midprice);
  const mid = useFlash<HTMLSpanElement>(book.midprice);
  return (
    <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-y border-line bg-raised px-2.5 touch:col-span-2 touch:row-start-1 touch:border-t-0">
      <span className="flex items-center gap-1.5" title="Midprice">
        {/* The mid of two prices on the tick grid needs one more decimal place. */}
        <span ref={mid} className="num text-price font-medium text-text" data-testid="book-mid">
          {fmtNumber(book.midprice, decimals + 1)}
        </span>
        <svg
          width="8"
          height="7"
          viewBox="0 0 8 7"
          aria-hidden="true"
          className={
            direction === 0 ? "invisible" : direction > 0 ? "text-bid" : "rotate-180 text-ask"
          }
        >
          <path d="M4 0l4 7H0z" fill="currentColor" />
        </svg>
      </span>
      <span className="flex gap-3.5">
        <Quote
          label="Bid"
          value={fmtNumber(book.best_bid, decimals)}
          testId="best-bid"
          tone="text-bid"
        />
        <Quote
          label="Ask"
          value={fmtNumber(book.best_ask, decimals)}
          testId="best-ask"
          tone="text-ask"
        />
        <Quote label="Spread" value={fmtNumber(book.spread, decimals)} testId="book-spread" />
      </span>
    </div>
  );
}

function Rows({
  side,
  levels,
  book,
  decimals,
  deepest,
  mine,
  loadedPrice,
  trades,
}: {
  side: BookSide;
  levels: readonly HeldLevel[];
  book: OrderBookOut;
  decimals: number;
  deepest: number;
  mine: ReadonlyMap<number, Mine>;
  loadedPrice: number | null;
  /** A press on a level is an order. */
  trades: boolean;
}) {
  const ask = side === "ask";
  if (levels.length === 0) {
    const nobody = (ask ? book.best_ask : book.best_bid) === null;
    return <NoLevels>{nobody ? (ask ? "No asks" : "No bids") : ""}</NoLevels>;
  }
  return levels.map((level, slot) => {
    const own = mine.get(level.price_ticks);
    return (
      <LevelRow
        key={slot}
        side={side}
        price={level.price}
        ticks={level.price_ticks}
        quantity={level.gone ? null : level.quantity}
        orders={level.orders}
        cumulative={level.cumulative_quantity}
        share={level.gone || deepest === 0 ? 0 : level.cumulative_quantity / deepest}
        mine={own?.quantity ?? 0}
        pending={own?.pending ?? false}
        loaded={level.price === loadedPrice}
        decimals={decimals}
        tabStop={ask && slot === 0}
        verb={trades ? (ask ? "Buy" : "Sell") : null}
      />
    );
  });
}

const rowOf = (target: EventTarget) => (target as HTMLElement).closest<HTMLElement>("[data-price]");
const sideOf = (row: HTMLElement) => row.dataset.side as BookSide;

/**
 * The price ladder: asks above (the best ask next to the middle), bids below (best first), or
 * side by side where it is worked with a finger. Each side shows as many levels as fit; the ones
 * nearest the spread are always visible. A side with a best price but no levels is one the
 * server has not sent yet: it stays blank.
 *
 * Pressing a level picks it (see pickLevel). In a busy market the price in a row changes several
 * times a second, so the rows hold their prices while the pointer is aiming (see useHeldBook),
 * and what counts is the price that was there when the button went down.
 */
export function BookLadder({
  book,
  decimals,
  onPick,
  onAim,
}: {
  book: OrderBookOut;
  decimals: number;
  /** Null: the visitor only watches, and there is nothing to press. */
  onPick: ((side: BookSide, price: number) => void) | null;
  /** Told when the rows start and stop holding their prices. */
  onAim?: (holding: boolean) => void;
}) {
  const oneClick = useTicket((state) => state.oneClick);
  const mine = useMine(book.symbol);
  const loaded = useLoaded(book.symbol);
  const { levels, holding, aim, release } = useHeldBook(book, onAim);
  const pressed = useRef<{ row: HTMLElement; side: BookSide; price: number } | null>(null);
  const deepest = deepestLevel(book);

  const read = (row: HTMLElement) => ({
    row,
    side: sideOf(row),
    price: Number(row.dataset.price),
  });
  const onPointerDown = (event: PointerEvent) => {
    const row = event.button === 0 ? rowOf(event.target) : null;
    pressed.current = row === null ? null : read(row);
    if (row !== null && onPick !== null) aim(sideOf(row), true);
  };
  const onClick = (event: MouseEvent) => {
    const row = rowOf(event.target);
    // From the keyboard there was no press: the price is the one the row shows now.
    const picked = event.detail === 0 && row !== null ? read(row) : pressed.current;
    pressed.current = null;
    if (picked === null || picked.row !== row) return; // Let go of somewhere else: a change of mind.
    onPick?.(picked.side, picked.price);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const from = rowOf(event.target);
    if (from === null || event.altKey || event.ctrlKey || event.metaKey) return;
    if ((event.key === "Enter" || event.key === " ") && event.repeat) event.preventDefault();
    aim(sideOf(from));
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-price]")];
    const next = neighbour(event.key, rows.map(placeOf), rows.indexOf(from));
    if (next === null) return;
    event.preventDefault();
    rows[next]?.focus();
  };

  const side = (name: BookSide) => (
    <Rows
      side={name}
      levels={levels(name)}
      book={book}
      decimals={decimals}
      deepest={deepest}
      mine={name === "ask" ? mine.ask : mine.bid}
      loadedPrice={loaded?.side === name ? loaded.price : null}
      trades={onPick !== null}
    />
  );
  return (
    <div
      data-testid="book-ladder"
      data-holding={holding || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={(event) => {
        const row = event.pointerType === "mouse" ? rowOf(event.target) : null;
        if (row !== null && onPick !== null) aim(sideOf(row), pressed.current !== null);
      }}
      onPointerUp={() => {
        if (pressed.current !== null) aim(pressed.current.side);
      }}
      onPointerLeave={(event) => {
        // A mouse dragged out has let go of its row. A finger always leaves before the click.
        if (event.pointerType === "mouse") pressed.current = null;
        release();
      }}
      onPointerCancel={release}
      onClick={onClick}
      onKeyDown={onKeyDown}
      className={`flex min-h-0 flex-[1000] flex-col touch:grid touch:grid-cols-2 touch:grid-rows-[auto_auto_minmax(0,1fr)] ${
        oneClick ? "outline outline-offset-[-1px] outline-accent" : ""
      }`}
    >
      <div className={`label-caps h-(--row) shrink-0 border-b border-line touch:hidden ${COLUMNS}`}>
        <span>Price</span>
        <span className="text-right">Qty</span>
        <span className="text-right">Ord</span>
        <span className="text-right">Total</span>
      </div>
      <div className="label-caps col-span-2 row-start-2 hidden h-(--row) grid-cols-4 items-center gap-x-2 border-b border-line px-2.5 touch:grid">
        <span>Qty</span>
        <span className="pr-1 text-right">Bid</span>
        <span className="pl-1">Ask</span>
        <span className="text-right">Qty</span>
      </div>
      <div
        className={`justify-end touch:col-start-2 touch:row-start-3 touch:max-h-none touch:justify-start ${SIDE}`}
        role="group"
        aria-label="Asks"
      >
        {/* Best first; stacked above the middle, that is from the bottom up. */}
        <div className={`flex-col-reverse touch:flex-col ${ROWS}`}>{side("ask")}</div>
      </div>
      <Inside book={book} decimals={decimals} />
      <div
        className={`touch:col-start-1 touch:row-start-3 touch:max-h-none touch:border-r touch:border-line ${SIDE}`}
        role="group"
        aria-label="Bids"
      >
        <div className={`flex-col ${ROWS}`}>{side("bid")}</div>
      </div>
    </div>
  );
}
