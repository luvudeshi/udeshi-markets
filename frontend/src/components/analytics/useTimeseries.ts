"use client";

import { useRef } from "react";

import { ApiError } from "@/lib/api";
import { useApi } from "@/lib/api-context";
import { useMoment, usePoll, type Polled } from "@/lib/hooks";
import { useTerminal } from "@/lib/stream/store";
import type { TimeseriesOut } from "@/lib/types";

import { continues, extended, nextAfter } from "./series";

const REFRESH_MS = 2_000;

/**
 * The selected market's curves and every strategy's P&L, followed as the run goes: the first
 * request for a symbol brings the whole series, the later ones what has been added. While
 * another symbol is on its way the previous one stays, under its own name. Null: this market has
 * no analytics, and will not be asked again.
 */
export function useTimeseries(): Polled<TimeseriesOut | null> {
  const api = useApi();
  const simulationId = useTerminal((state) => (state.snapshots === 0 ? null : state.simulationId));
  const run = useTerminal((state) => state.run);
  const symbol = useTerminal((state) => state.selectedSymbol);
  const moment = useMoment();
  const held = useRef<{ key: string; bySymbol: Map<string, TimeseriesOut> } | null>(null);
  const key = simulationId === null || symbol === null ? null : `timeseries:${simulationId}|${run}`;

  return usePoll<TimeseriesOut | null>(
    key,
    async () => {
      const [id, wanted] = [simulationId ?? "", symbol ?? ""];
      if (held.current?.key !== key) held.current = { key: key ?? "", bySymbol: new Map() };
      const { bySymbol } = held.current;
      const before = bySymbol.get(wanted);
      let next: TimeseriesOut;
      try {
        next = await api.timeseries(id, wanted, nextAfter(before));
      } catch (error) {
        if (error instanceof ApiError && error.code === "no_analytics") return null;
        throw error;
      }
      if (before !== undefined) {
        next = continues(before, next) ? extended(before, next) : await api.timeseries(id, wanted);
      }
      bySymbol.set(wanted, next);
      return next;
    },
    (data) => (data !== null && moment === "live" ? REFRESH_MS : null),
    `${moment}|${symbol}`,
  );
}
