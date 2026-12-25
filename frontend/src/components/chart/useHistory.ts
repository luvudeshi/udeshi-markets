"use client";

import { useEffect, useState } from "react";

import { useApi } from "@/lib/api-context";
import { candleKey, missingHistory } from "@/lib/stream/candles";
import { useTerminal } from "@/lib/stream/store";
import { useAwake } from "@/lib/visibility";

/** Most bars per request: the endpoint aggregates only the tail it returns. */
export const HISTORY_LIMIT = 500;
const RETRY_MS = 5_000;

/**
 * Fetches the bars of one symbol at one interval that the stream does not bring into the store: the older ones,
 * once, and those missed while disconnected. The stream does the rest, so a chart that is being
 * watched asks for nothing. A failure is retried; the error is returned until one succeeds.
 */
export function useHistory(symbol: string | null, interval: number | null): Error | null {
  const api = useApi();
  const awake = useAwake();
  const simulationId = useTerminal((state) => state.simulationId);
  const run = useTerminal((state) => state.run);
  const missing = useTerminal((state) =>
    symbol === null || interval === null
      ? null
      : missingHistory(state.candles[candleKey(symbol, interval)]),
  );
  const [failure, setFailure] = useState<{ key: string; error: Error } | null>(null);
  const key = `${simulationId}|${run}|${symbol}|${interval}|${missing}`;

  useEffect(() => {
    if (simulationId === null || symbol === null || interval === null) return;
    if (missing === null || !awake) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const after = missing.startsWith("after|") ? Number(missing.split("|")[1]) : undefined;
    const load = async () => {
      try {
        const bars = await api.history(simulationId, symbol, interval, {
          limit: HISTORY_LIMIT,
          after,
        });
        if (cancelled) return;
        setFailure(null);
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
  }, [api, awake, simulationId, run, symbol, interval, missing, key]);

  return failure?.key === key ? failure.error : null;
}
