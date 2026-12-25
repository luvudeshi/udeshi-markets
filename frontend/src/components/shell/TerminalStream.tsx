"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef } from "react";

import { useApi } from "@/lib/api-context";
import { goToStart, lose, useMarkets } from "@/lib/markets";
import { loadOwned } from "@/lib/ownership";
import { placeUrl, readPlace, type Place } from "@/lib/place";
import { StreamConnection, type StreamFocus } from "@/lib/stream/connection";
import { chartInterval, DEFAULT_INTERVAL } from "@/lib/stream/intervals";
import { useTerminal, type TerminalStore } from "@/lib/stream/store";
import { useAwake } from "@/lib/visibility";

/** What the panels show, and so what the stream should send books and bars for. */
function focusOf(state: TerminalStore): StreamFocus {
  const { selectedSymbol, barInterval, chosenInterval } = state;
  // Before the simulation's own interval is known: the preference, which the server falls back
  // from exactly as chartInterval does.
  const interval = chartInterval(barInterval, chosenInterval) ?? chosenInterval;
  return { symbol: selectedSymbol, intervalSeconds: interval ?? DEFAULT_INTERVAL };
}

/**
 * Where the visitor lands: the market in the address, else the one they were just at (coming
 * back from another page), else the last one they opened, else the start screen. Somebody else's
 * market is never opened unasked. The inline script (lib/early.ts) follows the same rule.
 */
function land(): void {
  const { simulation, symbol } = readPlace(window.location.search);
  const { simulationId, selectSymbol, setSimulation } = useTerminal.getState();
  const owned = loadOwned();
  if (simulation !== null && symbol !== null) selectSymbol(symbol);
  setSimulation(simulation ?? simulationId ?? owned[0]?.id ?? null);
}

/** What the address says: the market, and its symbol unless that is the first. */
function placeOf({ simulationId, selectedSymbol, symbols }: TerminalStore): Place {
  const symbol = symbols.length === 0 || selectedSymbol === symbols[0] ? null : selectedSymbol;
  return { simulation: simulationId, symbol };
}

/** Keeps the address and the store on the same place, whichever moves first. Another market is
 * a new entry in the browser's history, so Back returns to the one before, or to the start. */
function usePlace(): void {
  useLayoutEffect(() => {
    const mark = () => {
      const at = useTerminal.getState().simulationId === null ? "start" : "market";
      document.documentElement.dataset.landing = at;
    };
    land();
    mark();

    const write = (state: TerminalStore, push: boolean) => {
      const url = placeUrl(placeOf(state));
      if (url === window.location.pathname + window.location.search) return;
      if (push) window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    };
    // After Next.js has started following the history, which it does once it has hydrated.
    const timer = setTimeout(() => {
      // Until the snapshot arrives the symbol asked for is not known to exist: left as it is.
      const state = useTerminal.getState();
      if (readPlace(window.location.search).simulation !== state.simulationId) write(state, false);
    }, 0);
    const unsubscribe = useTerminal.subscribe((state, previous) => {
      if (state.simulationId !== previous.simulationId) {
        mark();
        if (readPlace(window.location.search).simulation === state.simulationId) return;
        // A market that is gone is no place to come back to.
        write(state, useMarkets.getState().lost === null);
      } else if (state.symbols.length > 0) {
        const moved =
          state.selectedSymbol !== previous.selectedSymbol || state.symbols !== previous.symbols;
        if (moved) write(state, false);
      }
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  // Back, Forward, or a link to the start screen.
  const search = useSearchParams().toString();
  const settled = useRef(false);
  useEffect(() => {
    if (!settled.current) {
      settled.current = true;
      return;
    }
    const { simulation, symbol } = readPlace(window.location.search);
    const { simulationId, selectSymbol, setSimulation } = useTerminal.getState();
    if (simulation === simulationId) return;
    if (simulation !== null && symbol !== null) selectSymbol(symbol);
    useMarkets.setState({ lost: null, opening: null });
    setSimulation(simulation);
  }, [search]);
}

/**
 * Keeps the store connected to the selected simulation's stream, pointed at the symbol and
 * chart interval on screen, and disconnected while the tab is hidden. It also decides which one
 * that is when the page opens, and says so when the server no longer has it.
 */
export function TerminalStream() {
  const api = useApi();
  const simulationId = useTerminal((state) => state.simulationId);
  const awake = useAwake();
  const current = useRef<StreamConnection | null>(null);
  usePlace();

  useEffect(() => {
    if (simulationId === null) return;
    const { apply, setConnection } = useTerminal.getState();
    const connection = new StreamConnection(
      (focus) => api.streamUrl(simulationId, focus),
      {
        onMessages: apply,
        onState: (state, detail, code) => {
          // The visitor has just left it (or deleted it): what becomes of it is no news.
          if (useTerminal.getState().simulationId !== simulationId) return;
          setConnection(state, detail, code);
          if (!useTerminal.getState().gone) return;
          if (useMarkets.getState().deleting === simulationId) return;
          const lost = lose(simulationId);
          // With nothing to show of it, the start screen says it; else a card over what there is.
          if (useTerminal.getState().snapshots === 0) goToStart(lost);
          else useMarkets.setState({ lost });
        },
        onInvalid: (data) => console.error("unrecognised stream message", data),
      },
      focusOf(useTerminal.getState()),
    );
    connection.start();
    current.current = connection;
    const unsubscribe = useTerminal.subscribe((state, previous) => {
      const same =
        state.selectedSymbol === previous.selectedSymbol &&
        state.chosenInterval === previous.chosenInterval &&
        state.barInterval === previous.barInterval;
      if (!same) connection.setFocus(focusOf(state));
    });
    return () => {
      unsubscribe();
      current.current = null;
      connection.stop();
      setConnection("idle", null);
    };
  }, [api, simulationId]);

  useEffect(() => {
    if (awake) current.current?.resume();
    else current.current?.pause();
  }, [awake, simulationId]);

  return null;
}
