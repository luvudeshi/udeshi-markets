/**
 * The simulations the server holds, shared by every component that shows one: the list, which
 * carries each simulation's full details, and the latest details of each. Requests for the same
 * thing made at the same time are one request, so a page load asks for the list once however
 * many components need it.
 */
import { create } from "zustand";

import type { Api } from "./api";
import { usePoll, type Polled } from "./hooks";
import type { SimulationOut } from "./types";

declare global {
  interface Window {
    /** The list, requested by an inline script before the application loaded (layout.tsx). */
    __simulations?: Promise<SimulationOut[]>;
  }
}

interface SimulationsStore {
  /** The latest list (undefined until the first one arrives). */
  list: SimulationOut[] | undefined;
  /** Why the latest attempt to refresh the list failed (null: it did not). */
  listError: Error | null;
  details: Record<string, SimulationOut>;
  /** When each one's details were received (`Date.now()`). */
  received: Record<string, number>;
}

export const useSimulations = create<SimulationsStore>()(() => ({
  list: undefined,
  listError: null,
  details: {},
  received: {},
}));

const inFlight = new Map<string, Promise<unknown>>();

/** One request at a time per ``key``: callers that arrive meanwhile share it. */
function shared<T>(key: string, request: () => Promise<T>): Promise<T> {
  const current = inFlight.get(key) as Promise<T> | undefined;
  if (current !== undefined) return current;
  const started = request().finally(() => inFlight.delete(key));
  inFlight.set(key, started);
  return started;
}

function remember(simulations: readonly SimulationOut[]) {
  const { details, received } = useSimulations.getState();
  const now = Date.now();
  return {
    details: { ...details, ...Object.fromEntries(simulations.map((s) => [s.id, s])) },
    received: { ...received, ...Object.fromEntries(simulations.map((s) => [s.id, now])) },
  };
}

/** The list the inline script asked for, the first time; if that failed, a request of its own,
 * whose failure is then the caller's to handle. */
function requestList(api: Api): Promise<SimulationOut[]> {
  const early = window.__simulations;
  delete window.__simulations;
  return early === undefined ? api.listSimulations() : early.catch(() => api.listSimulations());
}

export function loadSimulations(api: Api): Promise<SimulationOut[]> {
  return shared(`${api.baseUrl}|list`, async () => {
    try {
      const list = await requestList(api);
      useSimulations.setState({ list, listError: null, ...remember(list) });
      return list;
    } catch (caught) {
      const error = caught instanceof Error ? caught : new Error(String(caught));
      useSimulations.setState({ listError: error });
      throw error;
    }
  });
}

/** One simulation's details: those held if they are at most ``maxAgeMs`` old. */
export function loadSimulation(api: Api, id: string, maxAgeMs = 0): Promise<SimulationOut> {
  const { details, received } = useSimulations.getState();
  const held = details[id];
  if (held !== undefined && Date.now() - (received[id] ?? 0) <= maxAgeMs) {
    return Promise.resolve(held);
  }
  return shared(`${api.baseUrl}|${id}`, async () => {
    const simulation = await api.getSimulation(id);
    useSimulations.setState(remember([simulation]));
    return simulation;
  });
}

/** What never changes about a simulation (its duration, symbols, configuration): held after
 * the first answer about it, whoever asked. */
export function useSimulation(api: Api, id: string | null): Polled<SimulationOut> {
  const held = useSimulations((state) => (id === null ? undefined : state.details[id]));
  const polled = usePoll(
    id,
    () =>
      id === null ? Promise.reject(new Error("no simulation")) : loadSimulation(api, id, Infinity),
    null,
  );
  return { ...polled, data: held ?? polled.data };
}
