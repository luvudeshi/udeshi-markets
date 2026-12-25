"use client";

import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";

import { SkeletonRows } from "@/components/ui/Skeleton";
import { useRoving } from "@/components/ui/roving";
import { Segmented } from "@/components/ui/controls";
import {
  DASH,
  STRATEGY_COLORS,
  fmtInt,
  fmtNumber,
  fmtPercent,
  fmtSigned,
  signClass,
  strategyCode,
} from "@/lib/format";
import { useWatch, useWatchedId } from "@/components/watch/watch-store";
import { useNames } from "@/lib/role";
import { useTerminal } from "@/lib/stream/store";
import type { AgentOut, Strategy } from "@/lib/types";

import { AgentDrawer } from "./AgentDrawer";
import {
  DEFAULT_ORDER,
  nextOrder,
  pinned,
  ranks,
  sortAgents,
  type SortKey,
  type SortOrder,
} from "./sort";

const TRADING: readonly Strategy[] = ["market_maker", "random", "momentum", "fundamental", "pairs"];
export type StrategyFilter = "all" | Strategy;

const TH =
  "sticky top-0 z-10 h-6 bg-panel px-2 label-caps shadow-[inset_0_-1px_0_var(--color-line)]";

/** Columns a narrow panel (a phone's) leaves out; the detail has them. */
const WIDER = "hidden @md:table-cell";

/** Non-zero positions in instrument order: "ACME +12 · NOVA −3". */
function inventory(agent: AgentOut, symbols: readonly string[]): string {
  const held = symbols
    .filter((symbol) => (agent.positions[symbol] ?? 0) !== 0)
    .map((symbol) => `${symbol} ${fmtSigned(agent.positions[symbol], 0)}`);
  return held.length === 0 ? DASH : held.join(" · ");
}

/** The strategies that have agents in this market. */
function usePresent(): Strategy[] {
  const agents = useTerminal((state) => state.agents);
  return useMemo(
    () => TRADING.filter((strategy) => agents.some((agent) => agent.strategy === strategy)),
    [agents],
  );
}

/** Chooses the strategy the leaderboard lists. */
export function LeaderboardFilter({
  value,
  onChange,
}: {
  value: StrategyFilter;
  onChange: (value: StrategyFilter) => void;
}) {
  const present = usePresent();
  if (present.length < 2) return null;
  return (
    <Segmented<StrategyFilter>
      label="Strategy filter"
      options={["all", ...present]}
      value={value !== "all" && present.includes(value) ? value : "all"}
      onChange={onChange}
      format={(option) => (option === "all" ? "All" : strategyCode(option))}
    />
  );
}

/**
 * Every participant's standing, as the backend values it at the current marks, sortable by
 * performance. The visitor's own row stays on top, with its rank. Selecting a row opens the
 * participant's detail.
 */
export function Leaderboard({ filter }: { filter: StrategyFilter }) {
  const simulationId = useTerminal((state) => state.simulationId);
  const agents = useTerminal((state) => state.agents);
  const symbols = useTerminal((state) => state.symbols);
  const [order, setOrder] = useState<SortOrder>(DEFAULT_ORDER);
  const [open, setOpen] = useState<{ simulationId: string; agentId: number } | null>(null);

  const watchedId = useWatchedId();
  const names = useNames();
  const present = usePresent();
  const activeFilter: StrategyFilter =
    filter !== "all" && present.includes(filter) ? filter : "all";
  const [rows, rankOf] = useMemo(() => {
    const sorted = sortAgents(
      activeFilter === "all" ? agents : agents.filter((a) => a.strategy === activeFilter),
      order,
    );
    return [pinned(sorted), ranks(sorted)];
  }, [agents, activeFilter, order]);

  // One Tab stop, then the arrows: 28 rows are not 28 stops.
  const roving = useRoving({ keys: rows.map((agent) => agent.id), orientation: "vertical" });

  const header = (
    key: SortKey,
    label: ReactNode,
    align: "left" | "right",
    title?: string,
    className = "",
  ) => {
    const sorted = order.key === key;
    return (
      <th
        scope="col"
        className={`${TH} ${align === "right" ? "text-right" : "text-left"} ${className}`}
        aria-sort={sorted ? (order.direction === "asc" ? "ascending" : "descending") : "none"}
        title={title}
      >
        <button
          type="button"
          onClick={() => setOrder((current) => nextOrder(current, key))}
          className={`inline-flex items-center gap-1 ${align === "right" ? "justify-end" : ""} tracking-[inherit] uppercase hover:text-text touch:h-11 touch:min-w-11 ${
            sorted ? "text-text" : ""
          }`}
          data-testid={`sort-${key}`}
        >
          {label}
          <span aria-hidden="true" className={sorted ? "text-accent" : "text-faint"}>
            {sorted ? (order.direction === "asc" ? "▴" : "▾") : "▿"}
          </span>
        </button>
      </th>
    );
  };

  const onKey = (event: KeyboardEvent, agentId: number) => {
    if (simulationId !== null && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      setOpen({ simulationId, agentId });
    }
  };

  return (
    <div className="h-full overflow-auto lg:overscroll-contain" data-testid="leaderboard">
      {agents.length === 0 ? (
        <SkeletonRows
          rows={14}
          columns={["6%", "10%", "14%", "12%", "20%", "8%"]}
          height="h-(--row-tap)"
        />
      ) : (
        <table
          className="w-full border-collapse text-data whitespace-nowrap"
          aria-label="Leaderboard"
        >
          <thead>
            <tr>
              <th scope="col" className={`${TH} w-8 pl-2.5 text-right`}>
                #
              </th>
              {header("id", "Agent", "left")}
              <th scope="col" className={`${TH} hidden text-left @xl:table-cell`}>
                Strategy
              </th>
              {header("pnl", "P&L", "right", "Total P&L at the current marks")}
              {header("return", "Return", "right", "P&L over initial cash")}
              <th
                scope="col"
                className={`${TH} hidden text-left @lg:table-cell`}
                title="Shares held per symbol"
              >
                Inventory
              </th>
              {header("trades", "Trades", "right")}
              {header("sharpe", "Sharpe", "right", "Sharpe ratio per hour (live analytics)", WIDER)}
            </tr>
          </thead>
          <tbody {...roving.group}>
            {rows.map((agent) => {
              const you = agent.strategy === "manual";
              const watched = agent.id === watchedId;
              return (
                <tr
                  key={agent.id}
                  data-testid="leaderboard-row"
                  data-agent-id={agent.id}
                  {...roving.item(agent.id)}
                  onClick={() =>
                    simulationId !== null && setOpen({ simulationId, agentId: agent.id })
                  }
                  onKeyDown={(event) => onKey(event, agent.id)}
                  // Clear of the sticky header when the arrow keys scroll it into view,
                  // and of the visitor's own, which stays under it.
                  className={`group h-(--row-tap) cursor-pointer border-b border-line/40 hover:bg-hover ${
                    you
                      ? "sticky top-6 z-10 bg-raised shadow-[inset_2px_0_0_var(--color-accent),0_1px_0_var(--color-line-strong)] touch:top-11"
                      : "scroll-mt-[calc(1.5rem+var(--row-tap))] touch:scroll-mt-22"
                  }`}
                >
                  <td className="num pr-2 pl-2.5 text-right text-faint">
                    {rankOf.get(agent.id) ?? ""}
                  </td>
                  <td className={`num px-2 font-medium ${you ? "text-accent" : "text-text"}`}>
                    <span className="flex items-center gap-1.5">
                      <span
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ background: STRATEGY_COLORS[agent.strategy] }}
                        aria-hidden="true"
                      />
                      {names.tag(agent)}
                      {/* With a mouse. The keyboard and a finger find the same in the detail. */}
                      <button
                        type="button"
                        tabIndex={-1}
                        title={watched ? "Stop watching" : "Mark its trades on the chart and tape"}
                        aria-label={`${watched ? "Stop watching" : "Watch"} ${names.tag(agent)}`}
                        aria-pressed={watched}
                        data-testid="row-watch"
                        onClick={(event) => {
                          event.stopPropagation();
                          if (watched) useWatch.getState().stop();
                          else if (simulationId !== null) {
                            useWatch.getState().watch(simulationId, agent);
                          }
                        }}
                        className={`ml-auto rounded-[2px] px-1 font-sans text-2xs font-normal touch:hidden ${
                          watched
                            ? "bg-info-soft text-info"
                            : "text-muted opacity-0 group-hover:opacity-100 hover:bg-line-strong hover:text-text"
                        }`}
                      >
                        {watched ? "Watching" : "Watch"}
                      </button>
                    </span>
                  </td>
                  <td className="hidden px-2 text-muted @xl:table-cell">
                    {names.label(agent.strategy)}
                  </td>
                  <td
                    className={`num px-2 text-right ${signClass(agent.total_pnl)}`}
                    data-testid="leaderboard-pnl"
                  >
                    {fmtSigned(agent.total_pnl, 2)}
                  </td>
                  <td className={`num px-2 text-right ${signClass(agent.return_pct)}`}>
                    {fmtPercent(agent.return_pct, 3)}
                  </td>
                  <td className="num hidden max-w-64 truncate @lg:table-cell px-2 text-text">
                    {inventory(agent, symbols)}
                  </td>
                  <td className="num px-2 text-right text-text">{fmtInt(agent.trades)}</td>
                  <td
                    className={`num pr-2.5 pl-2 text-right ${WIDER} ${signClass(agent.sharpe_ratio)}`}
                  >
                    {fmtNumber(agent.sharpe_ratio, 2)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {open !== null && open.simulationId === simulationId && (
        <AgentDrawer
          simulationId={open.simulationId}
          agentId={open.agentId}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
