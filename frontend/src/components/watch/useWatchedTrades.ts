"use client";

import { useMemo } from "react";

import { useApi } from "@/lib/api-context";
import { useMoment, usePoll } from "@/lib/hooks";
import { useTerminal } from "@/lib/stream/store";
import type { TradeOut } from "@/lib/types";

import { useWatchedId, withStreamedTrades } from "./watch-store";

/** The endpoint's limit. */
const LIMIT = 1_000;
/** The stream's trades cover what happens between two requests, except in a very fast market. */
const REFRESH_MS = 10_000;

/** Every trade of the watched agent in ``symbol`` that the server still has (null: nobody is
 * watched). */
export function useWatchedTrades(symbol: string | null): readonly TradeOut[] | null {
  const api = useApi();
  const id = useWatchedId();
  const simulationId = useTerminal((state) => state.simulationId);
  const run = useTerminal((state) => state.run);
  const snapshots = useTerminal((state) => state.snapshots);
  const moment = useMoment();
  const streamed = useTerminal((state) =>
    id === null || symbol === null ? undefined : state.markets[symbol]?.trades,
  );
  const active = id !== null && symbol !== null && simulationId !== null;
  const fetched = usePoll(
    active ? `watched:${simulationId}|${run}|${symbol}|${id}` : null,
    () => api.tradesOf(simulationId ?? "", symbol ?? "", id ?? 0, LIMIT),
    moment === "live" ? REFRESH_MS : null,
    `${snapshots}|${moment}`,
  );
  return useMemo(
    () => (id === null ? null : withStreamedTrades(fetched.data ?? [], streamed ?? [], id)),
    [id, fetched.data, streamed],
  );
}
