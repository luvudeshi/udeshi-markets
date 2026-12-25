"use client";

import { useEffect } from "react";

import { describePassive } from "@/components/ticket/outcome";
import { toast } from "@/components/ui/toast";
import { useApi } from "@/lib/api-context";
import { decimalsOf } from "@/lib/format";
import { useWatching } from "@/lib/role";
import { useTerminal } from "@/lib/stream/store";
import type { AccountFillOut } from "@/lib/types";

import { followAccount, useAccount } from "./account-store";

/** Trades of resting orders are announced together, at most this often. */
const ANNOUNCE_MS = 2_000;

/** Says that somebody traded with the visitor's resting orders: unlike the answer to an order
 * just sent, that can happen while they look elsewhere. */
function announcer() {
  let waiting: AccountFillOut[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = Number.NEGATIVE_INFINITY;
  const announce = () => {
    timer = undefined;
    last = Date.now();
    const { markets } = useTerminal.getState();
    const text = describePassive(waiting, useAccount.getState().orders, (symbol) =>
      decimalsOf(markets[symbol]?.market.tick_size ?? 0.01),
    );
    waiting = [];
    if (text !== null) toast({ ...text, tone: "success" });
  };
  return {
    add(fills: readonly AccountFillOut[]) {
      const passive = fills.filter((fill) => !fill.is_aggressor);
      if (passive.length === 0) return;
      waiting = [...passive, ...waiting];
      timer ??= setTimeout(announce, Math.max(0, last + ANNOUNCE_MS - Date.now()));
    },
    stop: () => clearTimeout(timer),
  };
}

/** Keeps the visitor's account (account-store.ts) for the simulation on screen. In one they only
 * watch they have none: its orders and fills are the owner's. */
export function AccountSync() {
  const api = useApi();
  const simulationId = useTerminal((state) => state.simulationId);
  const watching = useWatching();
  useEffect(() => {
    if (simulationId === null || watching) return;
    const { add, stop } = announcer();
    const unfollow = followAccount(api, simulationId, add);
    return () => {
      stop();
      unfollow();
    };
  }, [api, simulationId, watching]);
  return null;
}
