"use client";

import { useEffect } from "react";

import { flatten } from "@/components/ticket/trading";
import { Button } from "@/components/ui/controls";
import { useFlash } from "@/components/ui/useFlash";
import { useApi } from "@/lib/api-context";
import { DASH, fmtNumber, fmtSigned, signClass } from "@/lib/format";

import { useAccount, watchMarks } from "./account-store";

function Figure({
  label,
  title,
  value,
  children,
  tone = "text-text",
}: {
  label: string;
  title: string;
  value: number | null;
  children: string;
  tone?: string;
}) {
  const figure = useFlash<HTMLSpanElement>(value);
  return (
    <span className="flex min-w-0 flex-col" title={title}>
      <span className="truncate text-2xs text-muted">{label}</span>
      <span ref={figure} className={`num text-data ${tone}`}>
        {children}
      </span>
    </span>
  );
}

/** In cents, until they would not fit. */
function money(value: number | null): string {
  return fmtSigned(value, Math.abs(value ?? 0) < 10_000 ? 2 : 0);
}

/** What the visitor holds in one market and how it is doing, over the ticket. */
export function PositionStrip({
  simulationId,
  symbol,
  decimals,
  closed,
}: {
  simulationId: string;
  symbol: string;
  decimals: number;
  /** The market takes no orders now. */
  closed: boolean;
}) {
  const api = useApi();
  const portfolio = useAccount((state) => state.portfolio);
  useEffect(watchMarks, []);
  const position = portfolio?.positions.find((entry) => entry.symbol === symbol);
  const quantity = position?.quantity ?? 0;
  const held = position !== undefined && quantity !== 0;
  const unrealized = held ? position.unrealized_pnl : null;
  const total = portfolio?.total_pnl ?? null;
  return (
    <div
      data-testid="position-strip"
      data-quantity={quantity}
      className="grid min-h-10 shrink-0 grid-cols-[repeat(4,minmax(0,auto))_auto] items-center justify-between gap-x-2 border-b border-line bg-raised px-2.5 py-1"
    >
      <Figure
        label="Position"
        title={`Shares of ${symbol} you hold. Below zero you are short: you sold shares you did not own, and profit if the price falls.`}
        value={null}
        tone={held ? (quantity > 0 ? "text-bid" : "text-ask") : "text-muted"}
      >
        {held ? fmtSigned(quantity, 0) : "0"}
      </Figure>
      <Figure
        label="Avg price"
        title="What you paid (or got) per share, on average"
        value={null}
        tone={held ? "text-text" : "text-muted"}
      >
        {held ? fmtNumber(position.average_price, decimals) : DASH}
      </Figure>
      <Figure
        label="Unrealized"
        title="Profit or loss on this position at the current price, if you closed it now"
        value={unrealized}
        tone={signClass(unrealized)}
      >
        {money(unrealized)}
      </Figure>
      <Figure
        label="Total P&L"
        title="Profit or loss of all your trading in this simulation"
        value={total}
        tone={signClass(total)}
      >
        {money(total)}
      </Figure>
      <Button
        className="h-7 touch:px-2.5"
        disabled={!held || closed}
        onClick={() => void flatten(api, simulationId, symbol)}
        title={`Close the position: ${quantity < 0 ? "buy back" : "sell"} all of it at the market`}
        data-testid="flatten"
      >
        Flatten
      </Button>
    </div>
  );
}
