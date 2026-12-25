/** The agent whose trades stand out on the chart and the tape. */
import { create } from "zustand";

import { useTerminal } from "@/lib/stream/store";
import type { AgentOut, TradeOut } from "@/lib/types";

interface WatchStore {
  simulationId: string | null;
  agentId: number | null;
  /** Starts watching, on a market the agent trades in. */
  watch(simulationId: string, agent: Pick<AgentOut, "id" | "symbols">): void;
  stop(): void;
}

export const useWatch = create<WatchStore>()((set) => ({
  simulationId: null,
  agentId: null,
  watch: (simulationId, agent) => {
    const { selectedSymbol, selectSymbol } = useTerminal.getState();
    const [first] = agent.symbols;
    if (first !== undefined && !agent.symbols.includes(selectedSymbol ?? "")) selectSymbol(first);
    set({ simulationId, agentId: agent.id });
  },
  stop: () => set({ simulationId: null, agentId: null }),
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

/** The fetched trades of one agent, then those the stream has brought since. Both are in order,
 * and trade ids increase with time. */
export function withStreamedTrades(
  fetched: readonly TradeOut[],
  streamed: readonly TradeOut[],
  id: number,
): TradeOut[] {
  const last = fetched.at(-1)?.trade_id ?? 0;
  return [...fetched, ...streamed.filter((t) => t.trade_id > last && isParty(t, id))];
}
