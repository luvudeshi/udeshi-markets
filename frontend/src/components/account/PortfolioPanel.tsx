"use client";

import { useEffect } from "react";

import { useView } from "@/components/shell/view-store";
import { flatten, whyClosed } from "@/components/ticket/trading";
import { Button } from "@/components/ui/controls";
import { Empty } from "@/components/ui/Panel";
import { useApi } from "@/lib/api-context";
import { describeError } from "@/lib/errors";
import {
  DASH,
  decimalsOf,
  fmtInt,
  fmtNumber,
  fmtSigned,
  fmtSimTime,
  signClass,
} from "@/lib/format";
import { useTerminal } from "@/lib/stream/store";
import type { AccountFillOut, PortfolioOut, PortfolioPositionOut } from "@/lib/types";

import { useAccount, watchMarks } from "./account-store";

/** Fills listed: the most recent. */
const FILLS_SHOWN = 100;

const TH = "h-6 px-1 label-caps";

/** The decimals of a market's prices: constant, so nothing re-renders as the market moves. */
function useDecimals(symbol: string): number {
  return useTerminal((state) => decimalsOf(state.markets[symbol]?.market.tick_size ?? 0.01));
}

function Total({ label, value, signed }: { label: string; value: number; signed?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted">{label}</dt>
      <dd className={`num ${signed ? signClass(value) : "text-text"}`}>
        {signed ? fmtSigned(value, 2) : fmtNumber(value, 2)}
      </dd>
    </div>
  );
}

function Totals({ portfolio }: { portfolio: PortfolioOut }) {
  return (
    <dl
      data-testid="portfolio-totals"
      className="grid shrink-0 grid-cols-2 gap-x-5 gap-y-0.5 border-b border-line bg-raised px-2.5 py-1.5 text-data"
    >
      <Total label="Total P&L" value={portfolio.total_pnl} signed />
      <Total label="Equity" value={portfolio.equity} />
      <Total label="Realized" value={portfolio.realized_pnl} signed />
      <Total label="Cash" value={portfolio.cash} />
    </dl>
  );
}

function Position({
  position,
  selected,
  closed,
}: {
  position: PortfolioPositionOut;
  selected: boolean;
  closed: boolean;
}) {
  const api = useApi();
  const simulationId = useTerminal((state) => state.simulationId);
  const { symbol, quantity } = position;
  const decimals = useDecimals(symbol);
  const flat = quantity === 0;
  return (
    <tr
      data-testid="portfolio-position"
      data-symbol={symbol}
      className={`h-(--row-tap) border-b border-line/40 ${selected ? "bg-raised" : ""}`}
    >
      <th scope="row" className="p-0 text-left font-medium">
        <button
          type="button"
          onClick={() => useTerminal.getState().selectSymbol(symbol)}
          aria-pressed={selected}
          title={`Show ${symbol} in the other panels`}
          className={`h-(--row-tap) w-full pr-1 pl-2.5 text-left hover:text-accent touch:min-w-11 ${selected ? "text-accent" : ""}`}
        >
          {symbol}
        </button>
      </th>
      <td
        className={`num px-1 text-right ${flat ? "text-faint" : quantity > 0 ? "text-bid" : "text-ask"}`}
      >
        {flat ? "0" : fmtSigned(quantity, 0)}
      </td>
      <td className="num px-1 text-right">{fmtNumber(position.average_price, decimals)}</td>
      <td className="num hidden px-1 text-right text-muted @min-[28rem]:table-cell">
        {fmtNumber(position.market_price, decimals)}
      </td>
      <td className={`num px-1 text-right ${signClass(position.unrealized_pnl)}`}>
        {flat ? DASH : fmtSigned(position.unrealized_pnl, 2)}
      </td>
      <td
        className={`num hidden px-1 text-right @min-[28rem]:table-cell ${signClass(position.realized_pnl)}`}
      >
        {fmtSigned(position.realized_pnl, 2)}
      </td>
      <td className="w-px pr-1.5 text-right">
        {!flat && simulationId !== null && (
          <Button
            tone="ghost"
            className="h-(--row) px-1.5"
            disabled={closed}
            onClick={() => void flatten(api, simulationId, symbol)}
            aria-label={`Flatten ${symbol}`}
            title={`${quantity < 0 ? "Buy back" : "Sell"} all of it at the market`}
          >
            Flatten
          </Button>
        )}
      </td>
    </tr>
  );
}

function Fill({ fill }: { fill: AccountFillOut }) {
  const decimals = useDecimals(fill.symbol);
  const buy = fill.side === "buy";
  return (
    <tr
      data-testid="portfolio-fill"
      data-trade-id={fill.trade_id}
      className="animate-enter h-(--row) border-b border-line/40"
    >
      <td className="num pr-1 pl-2.5 text-muted">{fmtSimTime(fill.time_seconds)}</td>
      <td className="px-1">{fill.symbol}</td>
      <td className={`px-1 ${buy ? "text-bid" : "text-ask"}`}>{buy ? "Buy" : "Sell"}</td>
      <td className="num px-1 text-right">{fmtInt(fill.quantity)}</td>
      <td className="num px-1 text-right">{fmtNumber(fill.price, decimals)}</td>
      <td
        className="pr-2.5 pl-1 text-right text-muted"
        title={
          fill.is_aggressor
            ? "Your order traded with one that was waiting in the book"
            : "Your order was waiting in the book, and somebody traded with it"
        }
      >
        {fill.is_aggressor ? "taker" : "maker"}
      </td>
    </tr>
  );
}

/** Everything the visitor holds and has done in this simulation, as the API reports it. */
export function PortfolioPanel() {
  const portfolio = useAccount((state) => state.portfolio);
  const fills = useAccount((state) => state.fills);
  const ready = useAccount((state) => state.ready);
  const error = useAccount((state) => state.error);
  const selected = useTerminal((state) => state.selectedSymbol);
  const closed = useTerminal((state) => whyClosed(state.status, state.closed) !== null);
  useEffect(watchMarks, []);

  if (portfolio === null || (portfolio.positions.length === 0 && fills.length === 0)) {
    return (
      <div data-testid="portfolio" className="h-full">
        {error !== null ? (
          <Empty>Could not load your portfolio: {describeError(error).message}</Empty>
        ) : ready ? (
          <div className="flex h-full min-h-28 flex-col items-center justify-center gap-2.5 px-4 text-center text-muted">
            <p>You have not traded here yet. Your positions, profit and fills will show here.</p>
            <Button onClick={() => useView.getState().show("trade")}>Place an order</Button>
          </div>
        ) : (
          <Empty>Loading</Empty>
        )}
      </div>
    );
  }
  return (
    <div data-testid="portfolio" className="flex min-h-full flex-col">
      {error !== null && (
        <div role="alert" className="px-2.5 py-1 text-data text-ask">
          Out of date: {describeError(error).message}
        </div>
      )}
      <Totals portfolio={portfolio} />
      <table className="w-full border-collapse text-data whitespace-nowrap" aria-label="Positions">
        <thead>
          <tr className="border-b border-line">
            <th scope="col" className={`${TH} pl-2.5 text-left`}>
              Market
            </th>
            <th scope="col" className={`${TH} text-right`} title="Shares held; below zero: short">
              Pos
            </th>
            <th scope="col" className={`${TH} text-right`} title="Average price per share">
              Avg
            </th>
            <th
              scope="col"
              className={`${TH} hidden text-right @min-[28rem]:table-cell`}
              title="The price positions are valued at"
            >
              Mark
            </th>
            <th
              scope="col"
              className={`${TH} text-right`}
              title="Unrealized: what closing now would bring at the mark"
            >
              Unrealized
            </th>
            <th
              scope="col"
              className={`${TH} hidden text-right @min-[28rem]:table-cell`}
              title="Profit or loss already locked in"
            >
              Realized
            </th>
            <th scope="col">
              <span className="sr-only">Flatten</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {portfolio.positions.map((position) => (
            <Position
              key={position.symbol}
              position={position}
              selected={position.symbol === selected}
              closed={closed}
            />
          ))}
        </tbody>
      </table>
      <h3 className="mt-2 flex h-6 shrink-0 items-center justify-between border-y border-line bg-raised px-2.5 font-medium">
        Your fills
        <span className="num text-2xs font-normal text-muted">
          {fills.length > FILLS_SHOWN ? `last ${FILLS_SHOWN}` : fills.length}
        </span>
      </h3>
      <table className="w-full border-collapse text-data whitespace-nowrap" aria-label="Your fills">
        <thead className="sr-only">
          <tr>
            {["Time", "Market", "Side", "Quantity", "Price", "Role"].map((name) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fills.slice(0, FILLS_SHOWN).map((fill) => (
            <Fill key={`${fill.trade_id}/${fill.order_id}`} fill={fill} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
