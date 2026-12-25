"use client";

import { useCallback, useState } from "react";

import { OneClickToggle } from "@/components/ticket/OneClickToggle";
import { draftKey, draftOf, parseQuantity, useTicket } from "@/components/ticket/ticket-store";
import { pickLevel } from "@/components/ticket/trading";
import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { useApi } from "@/lib/api-context";
import { decimalsOf, fmtInt, fmtSimTime } from "@/lib/format";
import { useWatching } from "@/lib/role";
import { useSelectedMarket, useTerminal } from "@/lib/stream/store";

import { BookLadder } from "./BookLadder";
import { DepthChart } from "./DepthChart";
import type { BookSide } from "./holding";

/** Over the ladder while a press in it sends an order: that must be impossible to miss. */
function OneClickBanner({ symbol }: { symbol: string }) {
  const simulationId = useTerminal((state) => state.simulationId);
  const quantity = useTicket((state) =>
    parseQuantity(draftOf(state, draftKey(simulationId ?? "", symbol)).quantity),
  );
  return (
    <div
      role="status"
      data-testid="one-click-banner"
      className="flex min-h-7 shrink-0 items-center justify-between gap-2 bg-accent py-0.5 pr-1 pl-2.5 font-medium text-bg"
    >
      <span>
        {quantity === null
          ? "One-click is on, but the ticket has no quantity"
          : `One-click is on: a press sends ${fmtInt(quantity)}`}
      </span>
      <button
        type="button"
        className="h-5.5 rounded-[2px] border border-bg/50 px-1.5 text-2xs hover:bg-bg/15 focus-visible:outline-bg touch:h-11 touch:px-3 touch:text-data"
        onClick={() => useTicket.getState().setOneClick(false)}
      >
        Turn off
      </button>
    </div>
  );
}

/** The selected market's live order book: best prices, the ladder and a depth chart, all as
 * the backend streamed them. A level pressed becomes an order. */
export function OrderBook({ className = "" }: { className?: string }) {
  const api = useApi();
  const selected = useSelectedMarket();
  const oneClick = useTicket((state) => state.oneClick);
  const [holding, setHolding] = useState(false);
  const symbol = selected?.symbol;
  const watching = useWatching();
  const pick = useCallback(
    (side: BookSide, price: number) => {
      if (symbol !== undefined) pickLevel(api, symbol, side === "ask" ? "buy" : "sell", price);
    },
    [api, symbol],
  );
  if (selected === undefined) {
    return (
      <Panel
        title="Order book"
        className={className}
        headerClassName="max-md:hidden"
        testId="orderbook"
      >
        <SkeletonRows rows={30} columns={["22%", "14%", "6%", "18%"]} className="h-full" />
      </Panel>
    );
  }
  const { book, market } = selected;
  const decimals = decimalsOf(market.tick_size);
  return (
    <Panel
      title={`Order book · ${book.symbol}`}
      className={className}
      testId="orderbook"
      headerClassName="max-md:hidden"
      actions={
        <>
          <span
            className="num mr-1 text-2xs text-faint"
            title={
              holding
                ? "The rows keep their prices while you aim, so that you get the one you press"
                : "Simulated time of this book"
            }
          >
            {holding ? "holding still" : fmtSimTime(book.time_seconds, true)}
          </span>
          {!watching && <OneClickToggle />}
        </>
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        {oneClick && !watching && <OneClickBanner symbol={book.symbol} />}
        <BookLadder
          key={book.symbol}
          book={book}
          decimals={decimals}
          onPick={watching ? null : pick}
          onAim={setHolding}
        />
        <DepthChart book={book} decimals={decimals} />
      </div>
    </Panel>
  );
}
