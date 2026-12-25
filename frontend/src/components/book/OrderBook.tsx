"use client";

import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { decimalsOf, fmtSimTime } from "@/lib/format";
import { useSelectedMarket } from "@/lib/stream/store";

import { BookLadder } from "./BookLadder";
import { DepthChart } from "./DepthChart";

/** The selected market's live order book: best prices, the ladder and a depth chart, all as
 * the backend streamed them. */
export function OrderBook({ className = "" }: { className?: string }) {
  const selected = useSelectedMarket();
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
        <span className="num text-2xs text-faint" title="Simulated time of this book">
          {fmtSimTime(book.time_seconds, true)}
        </span>
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        <BookLadder key={book.symbol} book={book} decimals={decimals} />
        <DepthChart book={book} decimals={decimals} />
      </div>
    </Panel>
  );
}
