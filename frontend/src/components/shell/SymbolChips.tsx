"use client";

import { useEffect, useRef } from "react";

import { useRoving } from "@/components/ui/roving";
import { useFlash } from "@/components/ui/useFlash";
import { decimalsOf, fmtNumber, fmtPercent, signClass } from "@/lib/format";
import { useTerminal } from "@/lib/stream/store";

function Chip({
  symbol,
  selected,
  ...props
}: { symbol: string; selected: boolean } & ReturnType<
  ReturnType<typeof useRoving<string>>["item"]
>) {
  const market = useTerminal((state) => state.markets[symbol]?.market);
  const chip = useRef<HTMLButtonElement>(null);
  const price = useFlash<HTMLSpanElement>(market?.last_price);
  useEffect(() => {
    if (selected) chip.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);
  if (market === undefined) return null;
  return (
    <button
      ref={chip}
      type="button"
      aria-pressed={selected}
      data-testid="symbol-chip"
      data-symbol={symbol}
      onClick={() => useTerminal.getState().selectSymbol(symbol)}
      {...props}
      className={`flex min-w-26 flex-1 flex-col justify-center border-b-2 px-3 text-left ${
        selected ? "border-b-accent bg-raised" : "border-b-transparent"
      }`}
    >
      <span className="flex w-full items-baseline justify-between gap-2">
        <span className={`font-medium ${selected ? "text-text" : "text-muted"}`}>{symbol}</span>
        <span className={`num text-2xs ${signClass(market.change_percent)}`}>
          {fmtPercent(market.change_percent)}
        </span>
      </span>
      <span ref={price} className="num text-figure">
        {fmtNumber(market.last_price, decimalsOf(market.tick_size))}
      </span>
    </button>
  );
}

/** The markets as a strip of chips, where the watchlist does not fit: price, change, and a tap
 * selects. */
export function SymbolChips({ className = "" }: { className?: string }) {
  const symbols = useTerminal((state) => state.symbols);
  const selected = useTerminal((state) => state.selectedSymbol);
  const roving = useRoving({ keys: symbols, current: selected });
  return (
    <div
      role="group"
      aria-label="Symbols"
      {...roving.group}
      className={`h-14 shrink-0 divide-x divide-line overflow-x-auto bg-panel shadow-[0_0_0_1px_var(--color-line)] [scrollbar-width:none] ${className}`}
    >
      {symbols.map((symbol) => (
        <Chip
          key={symbol}
          symbol={symbol}
          selected={symbol === selected}
          {...roving.item(symbol)}
        />
      ))}
    </div>
  );
}
