import { STRATEGY_LABELS, participantTag, strategyCode } from "./format";
import { useOwned, type OwnedMarket } from "./ownership";
import { useTerminal, type TerminalStore } from "./stream/store";
import type { Strategy } from "./types";

/** The market on screen, if it takes a key to change it. */
function controlled({ status, simulationId }: TerminalStore): string | null {
  return status?.id === simulationId && status?.controlled ? simulationId : null;
}

const isMine = (markets: readonly OwnedMarket[], id: string) =>
  markets.some((market) => market.id === id);

/**
 * Whether the visitor can only watch the market on screen: it takes a key to change it, and
 * somebody else has the key. Controls are then absent, or say so (the server answers 403
 * `not_yours` to everything else).
 */
export function useWatching(): boolean {
  const id = useTerminal(controlled);
  const mine = useOwned((state) => id !== null && isMine(state.markets, id));
  return id !== null && !mine;
}

/** The same outside a component, at this moment. */
export function isWatching(): boolean {
  const id = controlled(useTerminal.getState());
  return id !== null && !isMine(useOwned.getState().markets, id);
}

const OWN = {
  /** One participant, briefly: MM-1, YOU. */
  tag: participantTag,
  label: (strategy: Strategy): string => STRATEGY_LABELS[strategy],
  code: strategyCode,
};
const THEIRS: typeof OWN = {
  tag: (agent) => (agent.strategy === "manual" ? "OWNER" : participantTag(agent)),
  label: (strategy) => (strategy === "manual" ? "Owner" : STRATEGY_LABELS[strategy]),
  code: (strategy) => (strategy === "manual" ? "OWNER" : strategyCode(strategy)),
};

/** What participants are called: orders sent by hand are the visitor's own ("YOU"), or, in a
 * market they only watch, those of whoever opened it. */
export function useNames(): typeof OWN {
  return useWatching() ? THEIRS : OWN;
}
