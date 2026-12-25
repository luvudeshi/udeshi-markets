"use client";

import { useEffect } from "react";

import { useApi } from "@/lib/api-context";
import { useMoment, usePoll } from "@/lib/hooks";
import { useTerminal } from "@/lib/stream/store";

import { WATCHED_KEPT, useWatch, useWatchedId } from "./watch-store";

/** The stream brings every trade, but in a batch of thousands, where it leaves some out. */
const REFRESH_MS = 30_000;

/**
 * Gathers the watched agent's trades in ``symbol`` for the chart and the tape: those the server
 * still has, then each one the stream brings. (The store's own tape is too short to look them
 * up in: at a high speed it spans less than a second.)
 */
export function useFollowWatched(symbol: string | null): void {
  const api = useApi();
  const id = useWatchedId();
  const simulationId = useTerminal((state) => state.simulationId);
  const run = useTerminal((state) => state.run);
  const snapshots = useTerminal((state) => state.snapshots);
  const moment = useMoment();
  const key =
    id === null || symbol === null || simulationId === null
      ? null
      : `watched:${simulationId}|${run}|${symbol}|${id}`;

  useEffect(() => {
    if (key === null || symbol === null) return;
    const { follow, gather } = useWatch.getState();
    follow(symbol);
    const collect = () => {
      const state = useTerminal.getState();
      if (state.simulationId !== simulationId || state.run !== run) return;
      gather(symbol, state.markets[symbol]?.trades ?? []);
    };
    collect();
    return useTerminal.subscribe(collect);
  }, [key, simulationId, run, symbol]);

  const { data } = usePoll(
    key,
    () => api.tradesOf(simulationId ?? "", symbol ?? "", id ?? 0, WATCHED_KEPT),
    moment === "live" ? REFRESH_MS : null,
    `${snapshots}|${moment}`,
  );
  useEffect(() => {
    if (key !== null && symbol !== null && data !== undefined) {
      useWatch.getState().gather(symbol, data);
    }
  }, [key, symbol, data]);
}
