"use client";

import { useMemo } from "react";

import { Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { useRoving } from "@/components/ui/roving";
import { useFlash } from "@/components/ui/useFlash";
import { ApiError } from "@/lib/api";
import { useApi } from "@/lib/api-context";
import { symbolKey } from "@/lib/commands/keys";
import {
  DASH,
  decimalsOf,
  fmtCompact,
  fmtInt,
  fmtNumber,
  fmtPercent,
  signClass,
} from "@/lib/format";
import { useMoment, usePoll } from "@/lib/hooks";
import { loadSimulation } from "@/lib/simulations";
import { useTerminal } from "@/lib/stream/store";
import type { AnalyticsOut, MarketOut } from "@/lib/types";

// The analytics are recomputed over the whole run on every request (about 35 ms at 30
// simulated minutes, growing with the run), so they are polled less often than the rest.
const ANALYTICS_MS = 5_000;
const SUMMARY_MS = 1_500;

const TH =
  "sticky top-0 z-10 h-6 bg-panel px-1 label-caps shadow-[inset_0_-1px_0_var(--color-line)]";

/**
 * The watchlist: every instrument's last price, change, volume and realized volatility, as
 * the backend computes them. Selecting a row points the chart, the book and the ticket at it.
 */
export function MarketOverview({ className = "" }: { className?: string }) {
  const api = useApi();
  const simulationId = useTerminal((state) => state.simulationId);
  const symbols = useTerminal((state) => state.symbols);
  const markets = useTerminal((state) => state.markets);
  const agents = useTerminal((state) => state.agents);
  const selected = useTerminal((state) => state.selectedSymbol);
  const selectSymbol = useTerminal((state) => state.selectSymbol);
  // While running, poll on a timer; otherwise fetch again when something happened.
  const moment = useMoment();
  const running = moment === "live";
  // Analytics exist only for markets with an environment (it is listed as a participant).
  const hasMarket = agents.some((agent) => agent.strategy === "environment");
  const analytics = usePoll<AnalyticsOut>(
    hasMarket ? simulationId : null,
    () => api.analytics(simulationId ?? ""),
    running ? ANALYTICS_MS : null,
    moment,
  );
  // The totals. While running, details another panel has just received will do.
  const connected = useTerminal((state) => state.status !== null);
  const simulation = usePoll(
    connected ? simulationId : null,
    () => loadSimulation(api, simulationId ?? "", running ? SUMMARY_MS / 2 : 0, moment),
    running ? SUMMARY_MS : null,
    moment,
  );

  const volatility = useMemo(() => {
    const bySymbol = new Map<string, number | null>();
    for (const metrics of analytics.data?.market ?? []) {
      bySymbol.set(metrics.symbol, metrics.volatility_per_hour);
    }
    return bySymbol;
  }, [analytics.data]);
  // A market without an environment has no analytics (409 no_analytics): shown as dashes.
  const analyticsFailure =
    analytics.error !== null &&
    !(analytics.error instanceof ApiError && analytics.error.code === "no_analytics")
      ? analytics.error.message
      : null;

  const activeAgents = agents.filter(
    (agent) => agent.strategy !== "manual" && agent.strategy !== "environment",
  ).length;
  const summary = simulation.data?.summary;

  const roving = useRoving({ keys: symbols, current: selected, orientation: "vertical" });

  return (
    <Panel title="Markets" className={className} testId="markets" bodyClassName="flex flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        {symbols.length === 0 ? (
          <SkeletonRows rows={6} columns={["18%", "18%", "18%", "14%"]} height="h-(--row-tap)" />
        ) : (
          <table className="w-full border-collapse text-data" aria-label="Markets">
            <thead>
              <tr>
                <th scope="col" className={`${TH} pl-2.5 text-left`}>
                  Symbol
                </th>
                <th scope="col" className={`${TH} text-right`}>
                  Last
                </th>
                <th
                  scope="col"
                  className={`${TH} text-right`}
                  title="Change from the reference price"
                >
                  Chg
                </th>
                <th scope="col" className={`${TH} text-right`} title="Shares traded">
                  Vol
                </th>
                <th
                  scope="col"
                  className={`${TH} pr-2.5 text-right`}
                  title="Realized volatility of the midprice, per hour"
                >
                  <span className="normal-case">σ</span>/h
                </th>
              </tr>
            </thead>
            <tbody {...roving.group}>
              {symbols.map((symbol, index) => {
                const market = markets[symbol]?.market;
                if (market === undefined) return null;
                return (
                  <MarketRow
                    key={symbol}
                    market={market}
                    selected={symbol === selected}
                    sigma={volatility.get(symbol)}
                    onSelect={() => selectSymbol(symbol)}
                    shortcut={symbolKey(index)}
                    focus={roving.item(symbol)}
                  />
                );
              })}
            </tbody>
          </table>
        )}
        {selected !== null && markets[selected] !== undefined && (
          <Quote market={markets[selected].market} />
        )}
      </div>
      <footer
        className="grid shrink-0 grid-cols-3 border-t border-line text-data"
        aria-label="Market totals"
      >
        <Stat
          label="Agents"
          value={fmtInt(symbols.length === 0 ? null : activeAgents)}
          testId="stat-agents"
        />
        <Stat label="Trades" value={fmtCompact(summary?.trades)} testId="stat-trades" />
        <Stat label="Volume" value={fmtCompact(summary?.volume)} testId="stat-volume" />
      </footer>
      {analyticsFailure !== null && (
        <p className="shrink-0 border-t border-line px-2.5 py-1 text-2xs text-ask" role="status">
          Analytics unavailable: {analyticsFailure}
        </p>
      )}
      {simulation.error !== null && (
        <p
          className="shrink-0 border-t border-line px-2.5 py-1 text-2xs text-ask"
          role="status"
          data-testid="totals-error"
        >
          Totals unavailable: {simulation.error.message}
        </p>
      )}
    </Panel>
  );
}

/** One instrument. Its price flashes the way it moved. */
function MarketRow({
  market,
  selected,
  sigma,
  onSelect,
  shortcut,
  focus,
}: {
  market: MarketOut;
  selected: boolean;
  sigma: number | null | undefined;
  onSelect: () => void;
  /** The key that does the same. */
  shortcut: string | undefined;
  focus: ReturnType<ReturnType<typeof useRoving<string>>["item"]>;
}) {
  const last = useFlash<HTMLTableCellElement>(market.last_price);
  return (
    <tr
      data-testid="market-row"
      data-symbol={market.symbol}
      aria-selected={selected}
      title={shortcut && `Show ${market.symbol} (${shortcut})`}
      {...focus}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
      className={`h-(--row-tap) scroll-mt-6 cursor-pointer border-b border-line/60 transition-colors ${
        selected ? "bg-raised shadow-[inset_2px_0_0_var(--color-accent)]" : "hover:bg-hover"
      }`}
    >
      <td className="pr-1.5 pl-2.5 font-medium text-text">{market.symbol}</td>
      <td ref={last} className="num px-1 text-right text-text" data-testid="market-last">
        {fmtNumber(market.last_price, decimalsOf(market.tick_size))}
      </td>
      <td
        className={`num px-1 text-right ${signClass(market.change_percent)}`}
        data-testid="market-change"
      >
        {fmtPercent(market.change_percent)}
      </td>
      <td className="num px-1 text-right text-muted" data-testid="market-volume">
        {fmtCompact(market.volume)}
      </td>
      <td className="num pr-2.5 pl-1 text-right text-muted" data-testid="market-volatility">
        {sigma === undefined || sigma === null ? DASH : `${fmtNumber(sigma * 100, 2)}%`}
      </td>
    </tr>
  );
}

/** The selected market's quote and session, as the backend reports them. */
function Quote({ market }: { market: MarketOut }) {
  const places = decimalsOf(market.tick_size);
  // A midprice is at most half a tick off the grid: one more decimal shows it exactly.
  const fields: [label: string, value: string, testId: string, className?: string][] = [
    ["Bid", fmtNumber(market.best_bid, places), "quote-bid", "text-bid"],
    ["Ask", fmtNumber(market.best_ask, places), "quote-ask", "text-ask"],
    ["Mid", fmtNumber(market.midprice, places + 1), "quote-mid"],
    ["Spread", fmtNumber(market.spread, places), "quote-spread"],
    ["Open", fmtNumber(market.open, places), "quote-open"],
    ["High", fmtNumber(market.high, places), "quote-high"],
    ["Low", fmtNumber(market.low, places), "quote-low"],
    ["VWAP", fmtNumber(market.vwap, places + 2), "quote-vwap"],
    ["Reference", fmtNumber(market.reference_price, places), "quote-reference"],
    ["Fundamental", fmtNumber(market.fundamental_value, places + 2), "quote-fundamental"],
  ];
  return (
    <section
      className="border-t border-line"
      aria-label={`${market.symbol} quote`}
      data-testid="market-quote"
    >
      <h3 className="px-2.5 pt-2 pb-1 font-medium">
        {market.symbol} <span className="font-normal text-muted">quote and session</span>
      </h3>
      <dl className="px-2.5 pb-2 text-data">
        {fields.map(([label, value, testId, className]) => (
          <div
            key={label}
            className="flex h-5 items-baseline justify-between gap-2 border-b border-line/40"
            title={
              label === "Fundamental"
                ? "The hidden fundamental value: shown to observers, never to agents"
                : undefined
            }
          >
            <dt className="text-muted">{label}</dt>
            <dd className={`num ${className ?? "text-text"}`} data-testid={testId}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="flex flex-col gap-0.5 px-2.5 py-1.5 not-first:border-l not-first:border-line">
      <span className="label-caps">{label}</span>
      <span className="num text-figure text-text" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}
