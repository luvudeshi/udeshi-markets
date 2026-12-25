"use client";

import { STRATEGY_COLORS, fmtSigned, signClass } from "@/lib/format";
import { useNames } from "@/lib/role";

import { useWatch, useWatchedAgent } from "./watch-store";

/** Says, over the chart, whose trades are marked on it, how it stands, and how to stop. */
export function WatchChip({ symbol, trades }: { symbol: string | null; trades: number }) {
  const agent = useWatchedAgent();
  const stop = useWatch((state) => state.stop);
  const names = useNames();
  if (agent === undefined) return null;
  const { symbols } = agent;
  const here = symbol === null || symbols.includes(symbol);
  const position = symbol === null ? 0 : (agent.positions[symbol] ?? 0);
  return (
    <div
      className="absolute top-1.5 left-1.5 z-10 flex max-w-[calc(100%-5rem)] items-stretch rounded-[2px] border border-line-strong bg-raised/95 text-data"
      data-testid="watch-chip"
      data-agent-id={agent.id}
      data-trades={trades}
    >
      <p className="flex min-w-0 items-center gap-x-2 overflow-hidden px-2 py-0.5">
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ background: STRATEGY_COLORS[agent.strategy] }}
            aria-hidden="true"
          />
          <span className="sr-only">Watching</span>
          <span className="num font-medium">{names.tag(agent)}</span>
          <span className="text-muted max-md:hidden">{names.label(agent.strategy)}</span>
        </span>
        <span className={`num whitespace-nowrap ${signClass(agent.total_pnl)}`}>
          {fmtSigned(agent.total_pnl, 0)}
        </span>
        <span className="whitespace-nowrap text-muted">
          {here ? (
            <>
              holds <span className="num text-text">{fmtSigned(position, 0)}</span> {symbol}
            </>
          ) : (
            `trades only ${symbols.join(", ")}`
          )}
        </span>
        {here && (
          <span className="whitespace-nowrap text-2xs text-muted">
            <span className="text-bid">▲</span> <span className="max-md:sr-only">bought</span>{" "}
            <span className="text-ask">▼</span> <span className="max-md:sr-only">sold</span>
          </span>
        )}
      </p>
      <button
        type="button"
        onClick={stop}
        aria-label={`Stop watching ${names.tag(agent)}`}
        title="Stop watching"
        className="w-6 shrink-0 border-l border-line-strong text-muted hover:bg-hover hover:text-text touch:w-11 touch:min-h-11"
      >
        ×
      </button>
    </div>
  );
}
