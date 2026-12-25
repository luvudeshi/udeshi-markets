import { useApi } from "@/lib/api-context";
import { usePoll } from "@/lib/hooks";
import { loadSimulation } from "@/lib/simulations";
import { useTerminal } from "@/lib/stream/store";
import { MANUAL_TRADER_ID, type AgentOut } from "@/lib/types";

/** The best P&L among the trading agents, as the backend values them. */
function leader(agents: readonly AgentOut[]): AgentOut | undefined {
  return agents
    .filter((agent) => agent.strategy !== "manual" && agent.strategy !== "environment")
    .reduce<AgentOut | undefined>(
      (best, agent) => (best === undefined || agent.total_pnl > best.total_pnl ? agent : best),
      undefined,
    );
}

/** How the run on screen, which has ended, went. */
export function useResult() {
  const api = useApi();
  const id = useTerminal((state) => state.simulationId);
  const run = useTerminal((state) => state.run);
  const agents = useTerminal((state) => state.agents);
  const time = useTerminal((state) => state.status?.time_seconds ?? 0);
  const { data } = usePoll(
    id === null ? null : `result:${api.baseUrl}/${id}:${run}`,
    () => loadSimulation(api, id ?? "", 0, `ended:${run}`),
    null,
  );
  return {
    time,
    trades: data?.summary.trades ?? null,
    best: leader(agents),
    you: agents.find((agent) => agent.id === MANUAL_TRADER_ID && agent.trades > 0),
  };
}
