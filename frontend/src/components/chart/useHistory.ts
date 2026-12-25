"use client";

import { useEffect, useState } from "react";

import { useApi } from "@/lib/api-context";
import { candleKey, missingHistory } from "@/lib/stream/candles";
import { useTerminal } from "@/lib/stream/store";
import { useAwake } from "@/lib/visibility";

/** Most bars per request: the endpoint aggregates only the tail it returns. */
export const HISTORY_LIMIT = 500;
const RETRY_MS = 5_000;
/** Least time between two requests, when the market moves on by more than the stream carries
 * during each. */
const REPEAT_MS = 500;

/**
 * Fetches the bars of one symbol at one interval that the stream does not bring into the store:
 * the older ones, once, and those missed while disconnected. The stream does the rest, so a
 * chart that is being watched asks for nothing. A failure is retried; the error is returned
 * until one succeeds.
 */
export function useHistory(symbol: string | null, interval: number | null): Error | null {
  const api = useApi();
  const awake = useAwake();
  const simulationId = useTerminal((state) => state.simulationId);
  const run = useTerminal((state) => state.run);
  // Only whether there is something to ask for: what it is can change with every tick, and that
  // must not cancel a request under way.
  const needed = useTerminal(
    (state) =>
      symbol !== null &&
      interval !== null &&
      missingHistory(state.candles[candleKey(symbol, interval)]) !== null,
  );
  const [failure, setFailure] = useState<{ key: string; error: Error } | null>(null);
  const key = `${simulationId}|${run}|${symbol}|${interval}`;

  useEffect(() => {
    if (simulationId === null || symbol === null || interval === null) return;
    if (!needed || !awake) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const missing = missingHistory(useTerminal.getState().candles[candleKey(symbol, interval)]);
      if (missing === null) return; // The stream has filled the gap itself.
      try {
        const bars = await api.history(simulationId, symbol, interval, {
          limit: HISTORY_LIMIT,
          after: missing === "all" ? undefined : missing,
        });
        if (cancelled) return;
        setFailure(null);
        timer = setTimeout(load, REPEAT_MS); // Cancelled if this answer had all there was.
        useTerminal.getState().addHistory(run, { symbol, interval }, bars);
      } catch (caught) {
        if (cancelled) return;
        const error = caught instanceof Error ? caught : new Error(String(caught));
        console.error(`history of ${symbol} at ${interval}s failed`, error);
        setFailure({ key, error });
        timer = setTimeout(load, RETRY_MS);
      }
    };
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, awake, simulationId, run, symbol, interval, needed, key]);

  return failure?.key === key ? failure.error : null;
}
