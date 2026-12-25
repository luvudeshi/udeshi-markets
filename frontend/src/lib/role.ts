import { useOwned } from "./ownership";
import { useTerminal } from "./stream/store";

/**
 * Whether the visitor can only watch the market on screen: it takes a key to change it, and
 * somebody else has the key. Controls are then absent, or say so (the server answers 403
 * `not_yours` to everything else).
 */
export function useWatching(): boolean {
  const controlled = useTerminal((state) =>
    state.status?.id === state.simulationId && state.status?.controlled ? state.simulationId : null,
  );
  const mine = useOwned((state) => state.markets.some((market) => market.id === controlled));
  return controlled !== null && !mine;
}
