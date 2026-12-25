/**
 * The visitor's own account in the simulation on screen: portfolio, resting orders and fills, as
 * the API reports them, and what has been sent to it and not answered yet. One copy, shared by
 * the ticket, the book, the chart and the portfolio panel.
 *
 * Nothing here is polled. The stream says when something changed: a trade with the visitor's id
 * in it, or their row of the leaderboard (sent at most once a second). Only then is the account
 * fetched again.
 */
import { create } from "zustand";

import { useTicket } from "@/components/ticket/ticket-store";
import type { Api } from "@/lib/api";
import type { StreamState } from "@/lib/stream/reducer";
import { useTerminal } from "@/lib/stream/store";
import {
  MANUAL_TRADER_ID,
  type AccountFillOut,
  type OpenOrderOut,
  type OrderIn,
  type PortfolioOut,
} from "@/lib/types";

import { Follower } from "./follower";

/** An order on its way to the exchange. */
export interface PendingOrder {
  id: number;
  symbol: string;
  side: OrderIn["side"];
  /** Null for a market order. */
  price: number | null;
  quantity: number;
}

interface Account {
  /** Null until the visitor has traded in this run. */
  portfolio: PortfolioOut | null;
  /** Resting orders in every market, oldest first. */
  orders: readonly OpenOrderOut[];
  /** Newest first. */
  fills: readonly AccountFillOut[];
  /** The orders and fills are known, even if there are none. */
  ready: boolean;
  /** The last fetch failed; it is tried again on its own. */
  error: Error | null;
  pending: readonly PendingOrder[];
  /** Resting orders whose cancellation is under way. */
  cancelling: ReadonlySet<number>;
}

const EMPTY: Account = {
  portfolio: null,
  orders: [],
  fills: [],
  ready: false,
  error: null,
  pending: [],
  cancelling: new Set(),
};

export const useAccount = create<Account>()(() => EMPTY);

/** Fetches start at least this far apart, however often the visitor trades. */
const GAP_MS = 250;
const RETRY_MS = 2_000;
/** Fills asked for at first, and then after each change (more only if that leaves a gap). */
const FILLS_AT_FIRST = 200;
const FILLS_AFTER = 20;
const FILLS_KEPT = 1_000;

/** Bumped whenever the orders are changed here, by an answer: a list asked for before that is
 * out of date when it arrives. */
let epoch = 0;
let refresh: () => void = () => {};
let watchers = 0;
let revalue: () => void = () => {};

/** Changes the resting orders the way the exchange just said it did, ahead of the next fetch. */
export function changeOrders(
  change: (orders: readonly OpenOrderOut[]) => readonly OpenOrderOut[],
): void {
  epoch += 1;
  useAccount.setState(({ orders }) => ({ orders: change(orders) }));
}

/** Fetches the account again now. */
export function refreshAccount(): void {
  refresh();
}

/** Keeps P&L at the current marks until the returned function is called: without anybody
 * looking, only the visitor's own trades are followed. */
export function watchMarks(): () => void {
  watchers += 1;
  if (watchers === 1) revalue();
  return () => {
    watchers -= 1;
  };
}

/** ``held`` with the newer of ``latest`` in front (both newest first), or null when there may be
 * others between the two. */
export function mergeFills(
  held: readonly AccountFillOut[],
  latest: readonly AccountFillOut[],
  limit: number,
): readonly AccountFillOut[] | null {
  const same = (a: AccountFillOut, b: AccountFillOut) =>
    a.trade_id === b.trade_id && a.order_id === b.order_id;
  const newest = held[0];
  const from = newest === undefined ? -1 : latest.findIndex((fill) => same(fill, newest));
  if (from === 0) return held;
  if (from === -1) return latest.length < limit ? latest : null;
  return [...latest.slice(0, from), ...held].slice(0, FILLS_KEPT);
}

/** What the stream says about the visitor's account. */
interface Signals {
  /** Changes with every trade and order of theirs, and with every run. */
  activity: string;
  /** Changes when their positions are worth something else. */
  value: string;
  /** False: there has been no order in this run, so there is nothing to fetch. */
  active: boolean;
}

export function readSignals(
  state: Pick<StreamState, "agents" | "markets" | "symbols" | "snapshots" | "run">,
): Signals {
  let trade = 0; // Trade ids are exchange-wide and increasing.
  for (const symbol of state.symbols) {
    const own = state.markets[symbol]?.trades.findLast(
      ({ buyer, seller }) => buyer === MANUAL_TRADER_ID || seller === MANUAL_TRADER_ID,
    );
    trade = Math.max(trade, own?.trade_id ?? 0);
  }
  const you = state.agents.find((agent) => agent.id === MANUAL_TRADER_ID);
  return {
    activity: `${state.run}|${state.snapshots}|${trade}|${you?.fills}|${you?.orders_submitted}`,
    value: `${you?.equity}`,
    active: trade > 0 || you === undefined || you.orders_submitted > 0,
  };
}

/** Keeps the account of one simulation until the returned function is called. ``onTraded`` gets
 * fills that came after the first look, newest first. */
export function followAccount(
  api: Api,
  simulationId: string,
  onTraded: (fills: readonly AccountFillOut[]) => void,
): () => void {
  let stopped = false;
  let signals: Signals | null = null;
  let run = -1;
  let everything = false; // Or only the values.
  let untold: readonly AccountFillOut[] = [];

  const follower = new Follower(
    async () => {
      const all = everything;
      everything = false;
      const [asked, askedRun] = [epoch, run];
      const { fills: held, ready } = useAccount.getState();
      const limit = ready ? FILLS_AFTER : FILLS_AT_FIRST;
      const outdated = () => stopped || run !== askedRun;
      try {
        // The fills last: with an order gone from the list, the trades that filled it are known.
        const [portfolio, orders, latest] = await Promise.all([
          api.portfolio(simulationId),
          all ? api.openOrders(simulationId) : null,
          all ? api.fills(simulationId, limit) : null,
        ]);
        if (outdated()) return;
        if (orders === null || latest === null) {
          useAccount.setState({ portfolio, error: null });
          return;
        }
        let fills = mergeFills(held, latest, limit);
        if (fills === null) {
          fills = await api.fills(simulationId, FILLS_AT_FIRST);
          if (outdated()) return;
        }
        const current = asked === epoch;
        useAccount.setState({
          portfolio,
          fills,
          ready: true,
          error: null,
          ...(current && { orders }),
        });
        const newest = held[0]?.trade_id ?? 0;
        if (ready) untold = [...fills.filter((fill) => fill.trade_id > newest), ...untold];
        if (!current) {
          request(); // And then tell of the trades: until then what is left of the orders is old.
        } else if (untold.length > 0) {
          onTraded(untold);
          untold = [];
        }
      } catch (caught) {
        if (outdated()) return;
        const error = caught instanceof Error ? caught : new Error(String(caught));
        console.error("could not load the account", error);
        useAccount.setState({ error });
        everything ||= all;
        throw error;
      }
    },
    GAP_MS,
    RETRY_MS,
  );
  const request = () => {
    everything = true;
    follower.request();
  };

  const look = () => {
    const state = useTerminal.getState();
    if (state.simulationId !== simulationId || state.snapshots === 0) return;
    const last = signals;
    signals = readSignals(state);
    if (state.run !== run) {
      if (run !== -1) useTicket.getState().startOver(simulationId);
      run = state.run;
      epoch += 1;
      untold = [];
      useAccount.setState({ ...EMPTY, ready: !signals.active });
    }
    if (!signals.active) return;
    if (last?.activity !== signals.activity) request();
    else if (last.value !== signals.value && watchers > 0) follower.request();
  };

  useAccount.setState(EMPTY);
  refresh = request;
  revalue = () => {
    if (signals?.active === true) follower.request();
  };
  look();
  const unsubscribe = useTerminal.subscribe((state, previous) => {
    if (state.markets !== previous.markets || state.agents !== previous.agents) look();
  });
  return () => {
    stopped = true;
    unsubscribe();
    follower.stop();
    refresh = revalue = () => {};
    useAccount.setState(EMPTY);
  };
}
