"use client";

import { useDirection, useFlash } from "@/components/ui/useFlash";
import { fmtInt, fmtNumber } from "@/lib/format";
import type { LevelOut, OrderBookOut } from "@/lib/types";

type Side = "bid" | "ask";

const COLUMNS = "grid grid-cols-[1.15fr_1fr_0.55fr_1fr] items-center gap-x-2 px-2.5";

/** The stream's 15 levels: a side takes no more height than they fill. */
const SIDE = "flex min-h-0 flex-1 flex-col [container-type:size] max-h-[calc(15*var(--row))]";
/** Inside it, as many rows as fit whole. */
const ROWS = "flex flex-col overflow-hidden max-h-[round(down,100cqh,var(--row))]";

/** The deepest cumulative quantity on either side: the full width of a depth bar. */
export function deepestLevel(book: OrderBookOut): number {
  return Math.max(
    book.bids.at(-1)?.cumulative_quantity ?? 0,
    book.asks.at(-1)?.cumulative_quantity ?? 0,
  );
}

function LevelRow({
  level,
  side,
  decimals,
  deepest,
}: {
  level: LevelOut;
  side: Side;
  decimals: number;
  deepest: number;
}) {
  // A rendering scale: the bar's share of the panel width, nothing more.
  const share = deepest > 0 ? level.cumulative_quantity / deepest : 0;
  const quantity = useFlash<HTMLSpanElement>(level.quantity, "neutral");
  return (
    <div
      data-testid={side === "ask" ? "book-ask-row" : "book-bid-row"}
      data-price={level.price}
      className={`num relative h-(--row) shrink-0 text-data leading-(--row) hover:bg-hover ${COLUMNS}`}
    >
      <div
        aria-hidden="true"
        className={`absolute inset-x-0 inset-y-px origin-right transition-transform duration-120 ease-linear ${side === "ask" ? "bg-ask-soft" : "bg-bid-soft"}`}
        style={{ transform: `scaleX(${share})` }}
      />
      <span className={`relative ${side === "ask" ? "text-ask" : "text-bid"}`}>
        {fmtNumber(level.price, decimals)}
      </span>
      <span ref={quantity} className="relative text-right text-text">
        {fmtInt(level.quantity)}
      </span>
      <span className="relative text-right text-faint">{level.orders}</span>
      <span className="relative text-right text-muted">{fmtInt(level.cumulative_quantity)}</span>
    </div>
  );
}

function NoLevels({ children }: { children: string }) {
  return (
    <div className="flex h-(--row) shrink-0 items-center px-2.5 text-data text-faint">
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
    <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-y border-line bg-raised px-2.5">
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

/**
 * The price ladder: asks above (the best ask next to the middle), bids below (best first).
 * Each side shows as many levels as fit; the ones nearest the spread are always visible. A side
 * with a best price but no levels is one the server has not sent yet: it stays blank.
 */
export function BookLadder({ book, decimals }: { book: OrderBookOut; decimals: number }) {
  const deepest = deepestLevel(book);
  const asks = [...book.asks].reverse(); // Worst first, so the best ask sits by the spread.
  return (
    <div className="flex min-h-0 flex-[1000] flex-col">
      <div className={`label-caps h-(--row) shrink-0 border-b border-line ${COLUMNS}`}>
        <span>Price</span>
        <span className="text-right">Qty</span>
        <span className="text-right">Ord</span>
        <span className="text-right">Total</span>
      </div>
      <div className={`justify-end overflow-hidden ${SIDE}`} role="group" aria-label="Asks">
        <div className={`justify-end ${ROWS}`}>
          {asks.length === 0 ? (
            <NoLevels>{book.best_ask === null ? "No asks" : ""}</NoLevels>
          ) : (
            asks.map((level) => (
              <LevelRow
                key={level.price_ticks}
                level={level}
                side="ask"
                decimals={decimals}
                deepest={deepest}
              />
            ))
          )}
        </div>
      </div>
      <Inside book={book} decimals={decimals} />
      <div className={`overflow-hidden ${SIDE}`} role="group" aria-label="Bids">
        <div className={ROWS}>
          {book.bids.length === 0 ? (
            <NoLevels>{book.best_bid === null ? "No bids" : ""}</NoLevels>
          ) : (
            book.bids.map((level) => (
              <LevelRow
                key={level.price_ticks}
                level={level}
                side="bid"
                decimals={decimals}
                deepest={deepest}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
