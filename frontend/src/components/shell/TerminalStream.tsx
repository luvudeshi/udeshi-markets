"use client";

import { useEffect, useRef } from "react";

import { useApi } from "@/lib/api-context";
import { loadSimulations } from "@/lib/simulations";
import { StreamConnection, type StreamFocus } from "@/lib/stream/connection";
import { chartInterval, DEFAULT_INTERVAL } from "@/lib/stream/intervals";
import { useTerminal, type TerminalStore } from "@/lib/stream/store";
import { useAwake } from "@/lib/visibility";

const RETRY_MS = 3_000;

/** What the panels show, and so what the stream should send books and bars for. */
function focusOf(state: TerminalStore): StreamFocus {
  const { selectedSymbol, barInterval, chosenInterval } = state;
  // Before the simulation's own interval is known: the preference, which the server falls back
  // from exactly as chartInterval does.
  const interval = chartInterval(barInterval, chosenInterval) ?? chosenInterval;
  return { symbol: selectedSymbol, intervalSeconds: interval ?? DEFAULT_INTERVAL };
}

/**
 * Keeps the store connected to the selected simulation's stream, pointed at the symbol and
 * chart interval on screen, and disconnected while the tab is hidden. On first load it selects the
 * server's active simulation (the most recently created), if there is one, retrying until the
 * API answers.
 */
export function TerminalStream() {
  const api = useApi();
  const simulationId = useTerminal((state) => state.simulationId);
  const awake = useAwake();
  const current = useRef<StreamConnection | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async () => {
      if (useTerminal.getState().simulationId !== null) return;
      try {
        const simulations = await loadSimulations(api);
        if (cancelled) return;
        const store = useTerminal.getState();
        // The API answers (again): whatever said it was unreachable no longer applies.
        if (store.connection === "closed" && store.simulationId === null) {
          store.setConnection("idle", null);
        }
        const active = simulations.find((simulation) => simulation.active);
        if (active !== undefined && store.simulationId === null) store.setSimulation(active.id);
      } catch (error) {
        if (cancelled) return;
        console.error("could not list simulations", error);
        useTerminal.getState().setConnection("closed", `API unreachable at ${api.baseUrl}`);
        timer = setTimeout(attempt, RETRY_MS); // Until it answers.
      }
    };
    void attempt();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api]);

  useEffect(() => {
    if (simulationId === null) return;
    const { apply, setConnection } = useTerminal.getState();
    const connection = new StreamConnection(
      (focus) => api.streamUrl(simulationId, focus),
      {
        onMessages: apply,
        onState: setConnection,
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
