"use client";

import { useMemo, useState } from "react";

import { Empty } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Segmented } from "@/components/ui/controls";
import { DASH, decimalsOf, fmtInt, fmtNumber, fmtSimTime } from "@/lib/format";
import { isParty, useWatchedAgent, useWatchedTrades } from "@/components/watch/watch-store";
import { useNames } from "@/lib/role";
import { useTerminal } from "@/lib/stream/store";
import { MANUAL_TRADER_ID, type AgentOut, type TradeOut } from "@/lib/types";

/** Rows shown: the most recent executions across the markets in view. */
export const TAPE_ROWS = 100;

type Scope = "all" | "selected" | "watched";

const TH =
  "sticky top-0 z-10 h-6 bg-panel px-1 label-caps shadow-[inset_0_-1px_0_var(--color-line)]";

interface Execution {
  symbol: string;
  decimals: number;
  trade: TradeOut;
}

/**
 * Recent executions, newest first, with both counterparties: the observer's view of the tape
 * (agents themselves only ever see an anonymous one).
 */
export function TradeTape() {
  const symbols = useTerminal((state) => state.symbols);
  const markets = useTerminal((state) => state.markets);
  const agents = useTerminal((state) => state.agents);
  const selected = useTerminal((state) => state.selectedSymbol);
  const watched = useWatchedAgent();
  const watchedId = watched?.id ?? null;
  const watchedTrades = useWatchedTrades(selected);
  const [chosen, setChosen] = useState<Scope>("all");
  const scope = chosen === "watched" && watched === undefined ? "all" : chosen;

  const participants = useMemo(
    () => new Map<number, AgentOut>(agents.map((agent) => [agent.id, agent])),
    [agents],
  );

  const executions = useMemo(() => {
    const shown = scope === "all" || selected === null ? symbols : [selected];
    const rows: Execution[] = [];
    for (const symbol of shown) {
      const market = markets[symbol];
      if (market === undefined) continue;
      const decimals = decimalsOf(market.market.tick_size);
      // Each market keeps its most recent trades, so their union holds the overall most recent.
      const trades = scope === "watched" ? (watchedTrades ?? []) : market.trades;
      for (const trade of trades.slice(-TAPE_ROWS)) rows.push({ symbol, decimals, trade });
    }
    // Trade ids are exchange-wide and increase with time: newest first.
    rows.sort((a, b) => b.trade.trade_id - a.trade.trade_id);
    return rows.slice(0, TAPE_ROWS);
  }, [markets, symbols, scope, selected, watchedTrades]);

  const names = useNames();
  const party = (id: number | null) => {
    if (id === null) return { tag: DASH, you: false };
    const agent = participants.get(id);
    return {
      tag: agent === undefined ? `#${id}` : names.tag(agent),
      you: id === MANUAL_TRADER_ID,
    };
  };

  return (
    <div className="flex h-full flex-col" data-testid="trade-tape">
      <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-line px-2.5 touch:h-12">
        <Segmented<Scope>
          label="Tape filter"
          options={watched === undefined ? ["all", "selected"] : ["all", "selected", "watched"]}
          value={scope}
          onChange={setChosen}
          format={(value) =>
            value === "all"
              ? "All"
              : value === "selected"
                ? (selected ?? "Selected")
                : watched === undefined
                  ? ""
                  : names.tag(watched)
          }
          disabled={selected === null}
        />
        <span className="text-2xs text-muted" data-testid="tape-count">
          {symbols.length === 0
            ? ""
            : executions.length === 0
              ? "No trades"
              : `Last ${executions.length}`}
        </span>
      </div>
      {/* Focusable, so that the keyboard can scroll it. */}
      <div
        className="min-h-0 flex-1 overflow-auto lg:overscroll-contain"
        tabIndex={0}
        role="region"
        aria-label="Executions"
      >
        {symbols.length === 0 ? (
          <SkeletonRows rows={16} columns={["24%", "12%", "14%", "8%", "12%", "12%"]} />
        ) : executions.length === 0 ? (
          <Empty>
            {scope === "watched" && watched !== undefined
              ? `${names.tag(watched)} has not traded ${selected ?? "here"} yet`
              : "No executions yet"}
          </Empty>
        ) : (
          <table
            className="w-full border-collapse text-data whitespace-nowrap"
            aria-label="Trade tape"
          >
            <thead>
              <tr>
                <th scope="col" className={`${TH} pl-2.5 text-left`}>
                  Time
                </th>
                <th scope="col" className={`${TH} text-left`}>
                  Asset
                </th>
                <th scope="col" className={`${TH} text-right`}>
                  Price
                </th>
                <th scope="col" className={`${TH} text-right`}>
                  Qty
                </th>
                <th scope="col" className={`${TH} text-left`}>
                  Buyer
                </th>
                <th scope="col" className={`${TH} pr-2.5 text-left`}>
                  Seller
                </th>
              </tr>
            </thead>
            <tbody>
              {executions.map(({ symbol, decimals, trade }) => {
                const buyer = party(trade.buyer);
                const seller = party(trade.seller);
                const time = fmtSimTime(trade.time_seconds, true);
                const aggressorBuys = trade.aggressor_side === "buy";
                return (
                  <tr
                    key={trade.trade_id}
                    data-testid="tape-row"
                    data-trade-id={trade.trade_id}
                    data-symbol={symbol}
                    data-mine={buyer.you || seller.you || undefined}
                    data-watched={isParty(trade, watchedId) || undefined}
                    className={`animate-enter h-(--row) border-b border-line/40 ${
                      buyer.you || seller.you
                        ? "bg-accent-soft shadow-[inset_2px_0_0_var(--color-accent)]"
                        : isParty(trade, watchedId)
                          ? "bg-info-soft"
                          : "hover:bg-hover"
                    }`}
                  >
                    <td className="num pr-1 pl-2.5 text-muted">
                      {time.slice(0, 8)}
                      {/* A narrow panel shows whole seconds, and keeps the seller in view. */}
                      <span className="hidden @min-[21.5rem]:inline">{time.slice(8)}</span>
                    </td>
                    <td className="px-1 text-text">{symbol}</td>
                    <td
                      className={`num px-1 text-right ${aggressorBuys ? "text-bid" : "text-ask"}`}
                      title={aggressorBuys ? "Buyer initiated" : "Seller initiated"}
                    >
                      {fmtNumber(trade.price, decimals)}
                    </td>
                    <td className="num px-1 text-right text-text">{fmtInt(trade.quantity)}</td>
                    <td
                      className={`num px-1 ${buyer.you ? "font-medium text-accent" : "text-text"}`}
                      data-col="buyer"
                    >
                      {buyer.tag}
                    </td>
                    <td
                      className={`num pr-2.5 pl-1 ${seller.you ? "font-medium text-accent" : "text-text"}`}
                      data-col="seller"
                    >
                      {seller.tag}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
