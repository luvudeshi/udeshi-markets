/**
 * The terminal's state: what the stream delivered (see reducer.ts), the connection's state,
 * and which simulation, symbol and chart interval the user is looking at.
 */
import { create } from "zustand";

import type { BarOut } from "../types";
import { candleKey } from "./candles";
import { GONE, type ConnectionState } from "./connection";
import { chartInterval } from "./intervals";
import type { StreamMessage } from "./messages";
import { EMPTY_STREAM, addHistory, reduceAll, type MarketState, type StreamState } from "./reducer";

/** One series of bars: a symbol at an interval. */
export interface Series {
  symbol: string;
  interval: number;
}

export interface TerminalStore extends StreamState {
  simulationId: string | null;
  connection: ConnectionState;
  connectionDetail: string | null;
  /** The server no longer has the simulation: what is held is the last there will be of it. */
  gone: boolean;
  selectedSymbol: string | null;
  /** The chart interval the user picked, in seconds (null: the default). */
  chosenInterval: number | null;
  /** What the chart draws: the selected symbol and interval once its bars are there and up to
   * date, and until then what it drew before, so that it changes once and never goes blank. */
  charted: Series | null;

  /** Switches to another simulation (or none): its stream state starts empty. */
  setSimulation(id: string | null): void;
  selectSymbol(symbol: string): void;
  chooseInterval(seconds: number): void;
  apply(messages: StreamMessage[]): void;
  addHistory(run: number, series: Series, bars: BarOut[]): void;
  setConnection(state: ConnectionState, detail: string | null, code?: number): void;
}

type Selection = Pick<
  TerminalStore,
  "selectedSymbol" | "chosenInterval" | "charted" | "connection"
>;

/** The series the user asked for, once the simulation's bar interval is known. */
export function selectedSeries(
  state: Pick<TerminalStore, "barInterval" | "selectedSymbol" | "chosenInterval">,
): Series | null {
  const interval = chartInterval(state.barInterval, state.chosenInterval);
  if (state.selectedSymbol === null || interval === null) return null;
  return { symbol: state.selectedSymbol, interval };
}

function charted(state: StreamState & Selection): Series | null {
  const wanted = selectedSeries(state);
  const held = state.charted;
  if (wanted === null || (held?.symbol === wanted.symbol && held.interval === wanted.interval)) {
    return held;
  }
  const key = candleKey(wanted.symbol, wanted.interval);
  const candles = state.candles[key];
  // Bars held from an earlier look are out of date until the stream is back on them (or for
  // good, once the simulation is gone), and incomplete while the history fills a gap.
  const current = state.focused === key && candles?.ahead.length === 0;
  if (current || (candles !== undefined && state.connection === "closed")) return wanted;
  // Not yet. What was drawn stays, unless its bars are gone (another run).
  const kept = held !== null && state.candles[candleKey(held.symbol, held.interval)] !== undefined;
  return kept ? held : null;
}

export const useTerminal = create<TerminalStore>()((set) => ({
  ...EMPTY_STREAM,
  simulationId: null,
  connection: "idle",
  connectionDetail: null,
  gone: false,
  selectedSymbol: null,
  chosenInterval: null,
  charted: null,

  setSimulation: (id) =>
    set((state) =>
      state.simulationId === id
        ? state
        : {
            ...EMPTY_STREAM,
            simulationId: id,
            connection: "idle",
            connectionDetail: null,
            gone: false,
            charted: null,
          },
    ),
  selectSymbol: (selectedSymbol) =>
    set((state) => ({ selectedSymbol, charted: charted({ ...state, selectedSymbol }) })),
  chooseInterval: (chosenInterval) =>
    set((state) => ({ chosenInterval, charted: charted({ ...state, chosenInterval }) })),
  apply: (messages) =>
    set((state) => {
      const next = reduceAll(state, messages);
      const keep = state.selectedSymbol !== null && next.symbols.includes(state.selectedSymbol);
      const selectedSymbol = keep ? state.selectedSymbol : (next.symbols[0] ?? null);
      return { ...next, selectedSymbol, charted: charted({ ...state, ...next, selectedSymbol }) };
    }),
  addHistory: (run, series, bars) =>
    set((state) => {
      const { symbol, interval } = series;
      const next = addHistory(state, run, symbol, interval, bars);
      if (next === state) return state;
      // In a market that outruns the stream there can be a gap again already: this answer is
      // as up to date as it gets.
      const wanted = selectedSeries(state);
      const current =
        wanted?.symbol === symbol &&
        wanted.interval === interval &&
        next.focused === candleKey(symbol, interval);
      return { ...next, charted: current ? wanted : charted({ ...state, ...next }) };
    }),
  setConnection: (connection, detail, code) =>
    set((state) => ({
      connection,
      connectionDetail: detail,
      gone: connection === "closed" && code === GONE,
      charted: charted({ ...state, connection }),
    })),
}));

/** The selected symbol's market state (undefined before the first snapshot). */
export function useSelectedMarket(): MarketState | undefined {
  return useTerminal((state) =>
    state.selectedSymbol === null ? undefined : state.markets[state.selectedSymbol],
  );
}
