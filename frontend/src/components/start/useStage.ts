import { useEffect, useState } from "react";

import { runKey, useMarkets } from "@/lib/markets";
import { useTerminal, type TerminalStore } from "@/lib/stream/store";

import { heard } from "./silence";

/** What stands in front of the panels: a market that is opening, one the server is taking its
 * time over (asleep, usually), one that is gone, and one that has finished. */
export type StageKind = "opening" | "waking" | "gone" | "ended";

/** An answer later than this deserves an explanation. */
export const PATIENCE_MS = 1_200;

function current(state: TerminalStore) {
  return state.status?.id === state.simulationId ? state.status : null;
}

/** Null when the panels have the screen to themselves. */
export function useStage(): StageKind | null {
  const { opening, read, deleting } = useMarkets();
  const kind = useTerminal((state): StageKind | null => {
    const id = state.simulationId;
    if (id === null || deleting === id) return null;
    const status = current(state);
    if (state.gone) return "gone";
    if (status?.state === "completed" && read !== runKey(id, state.run)) return "ended";
    if (status?.warming || opening?.id === id) return "opening";
    return status === null && state.connection !== "closed" ? "waking" : null;
  });

  // It is open once it runs, warmed up, or has been paused or ended meanwhile.
  const opened = useTerminal(
    (state) =>
      opening !== null &&
      state.run >= opening.run &&
      current(state) !== null &&
      current(state)?.state !== "created" &&
      !current(state)?.warming,
  );
  useEffect(() => {
    if (opened) useMarkets.setState({ opening: null });
  }, [opened]);

  const answered = useTerminal((state) => current(state) !== null);
  useEffect(() => {
    if (answered) heard();
  }, [answered]);

  const [late, setLate] = useState(false);
  const waiting = kind === "waking";
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLate(true), PATIENCE_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [waiting]);
  return waiting && !late ? null : kind;
}
