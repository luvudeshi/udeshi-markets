"use client";

import { useApi } from "@/lib/api-context";
import { fmtCompact, fmtSigned, fmtSimTime, participantTag, signClass } from "@/lib/format";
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

function Result({ label, agent }: { label: string; agent: AgentOut }) {
  return (
    <span className="whitespace-nowrap">
      <span className="text-muted">{label}</span>{" "}
      <span className={`num ${signClass(agent.total_pnl)}`}>{fmtSigned(agent.total_pnl, 2)}</span>
    </span>
  );
}

/** Says that a run has finished, and how it went: a completed market is otherwise
 * indistinguishable from a quiet one. */
export function SessionBanner() {
  const api = useApi();
  const completed = useTerminal((state) => state.status?.state === "completed");
  const simulationId = useTerminal((state) => state.simulationId);
  if (!completed || simulationId === null) return null;
  return <Banner key={`${api.baseUrl}/${simulationId}`} simulationId={simulationId} />;
}

function Banner({ simulationId }: { simulationId: string }) {
  const api = useApi();
  const agents = useTerminal((state) => state.agents);
  const time = useTerminal((state) => state.status?.time_seconds ?? 0);
  const simulation = usePoll(
    `closed:${simulationId}`,
    () => loadSimulation(api, simulationId, 0, "completed"),
    null,
  );
  const best = leader(agents);
  const you = agents.find((agent) => agent.id === MANUAL_TRADER_ID && agent.trades > 0);
  return (
    <div
      role="status"
      data-testid="session-banner"
      className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-5 gap-y-0.5 border-b border-line bg-raised px-3 py-1"
    >
      <span className="font-medium">
        Session closed at <span className="num">{fmtSimTime(time)}</span>
      </span>
      {simulation.data !== undefined && (
        <span className="text-muted">
          <span className="num text-text">{fmtCompact(simulation.data.summary.trades)}</span> trades
        </span>
      )}
      {best !== undefined && <Result label={`Best: ${participantTag(best)}`} agent={best} />}
      {you !== undefined && <Result label="You" agent={you} />}
    </div>
  );
}
