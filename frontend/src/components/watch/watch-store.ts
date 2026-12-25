/** The agent whose trades stand out on the chart and the tape. */
import { create } from "zustand";

import { useTerminal } from "@/lib/stream/store";
import type { AgentOut, TradeOut } from "@/lib/types";

/** The most trades of the watched agent that are kept, and the endpoint's limit. */
export const WATCHED_KEPT = 1_000;

interface WatchStore {
  simulationId: string | null;
  agentId: number | null;
  /** Its trades in one market, oldest first, gathered by useFollowWatched (null: none yet). */
  held: { symbol: string; trades: readonly TradeOut[] } | null;
  /** Starts watching, on a market the agent trades in. */
  watch(simulationId: string, agent: Pick<AgentOut, "id" | "symbols">): void;
  stop(): void;
  /** Starts gathering afresh: another agent, market or run. */
  follow(symbol: string): void;
  /** Adds the watched agent's among ``trades`` that are not held yet. */
  gather(symbol: string, trades: readonly TradeOut[]): void;
}

export const useWatch = create<WatchStore>()((set) => ({
  simulationId: null,
  agentId: null,
  held: null,
  watch: (simulationId, agent) => {
    const { selectedSymbol, selectSymbol } = useTerminal.getState();
    const [first] = agent.symbols;
    if (first !== undefined && !agent.symbols.includes(selectedSymbol ?? "")) selectSymbol(first);
    set({ simulationId, agentId: agent.id, held: null });
  },
  stop: () => set({ simulationId: null, agentId: null, held: null }),
  follow: (symbol) => set({ held: { symbol, trades: [] } }),
  gather: (symbol, trades) =>
    set((state) => {
      const { held, agentId } = state;
      if (held?.symbol !== symbol || agentId === null) return state;
      const joined = withTrades(held.trades, trades, agentId);
      return joined === held.trades ? state : { held: { symbol, trades: joined } };
    }),
}));

/** The watched agent's id, in the simulation on screen (null: nobody is watched there). */
export function useWatchedId(): number | null {
  const simulationId = useTerminal((state) => state.simulationId);
  return useWatch((state) => (state.simulationId === simulationId ? state.agentId : null));
}

/** The watched agent as the leaderboard has it. */
export function useWatchedAgent(): AgentOut | undefined {
  const id = useWatchedId();
  return useTerminal((state) =>
    id === null ? undefined : state.agents.find((agent) => agent.id === id),
  );
}

export function isParty(trade: Pick<TradeOut, "buyer" | "seller">, id: number | null): boolean {
  return id !== null && (trade.buyer === id || trade.seller === id);
}

const NONE: readonly TradeOut[] = [];

/** The watched agent's trades in ``symbol``, as far as they are known (null: nobody is watched). */
export function useWatchedTrades(symbol: string | null): readonly TradeOut[] | null {
  const id = useWatchedId();
  return useWatch((state) =>
    id === null ? null : state.held?.symbol === symbol ? state.held.trades : NONE,
  );
}

/** ``held`` with those of ``trades`` that agent ``id`` was a side of, each once and in order
 * (trade ids increase with time); ``held`` itself if none is new. */
export function withTrades(
  held: readonly TradeOut[],
  trades: readonly TradeOut[],
  id: number,
): readonly TradeOut[] {
  const known = new Set(held.map((trade) => trade.trade_id));
  const added = trades.filter((trade) => isParty(trade, id) && !known.has(trade.trade_id));
  if (added.length === 0) return held;
  return [...held, ...added].sort((a, b) => a.trade_id - b.trade_id).slice(-WATCHED_KEPT);
}
