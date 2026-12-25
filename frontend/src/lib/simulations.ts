/**
 * The simulations the server holds, shared by every component that shows one: the list, which
 * carries each simulation's full details, and the latest details of each. Requests for the same
 * thing made at the same time are one request, so a page load asks for the list once however
 * many components need it.
 *
 * A caller that asks because something changed names the ``change``. It then never shares a
 * request made before that change, whose answer may not have it yet, and an answer that arrives
 * after a later request's is not kept.
 */
import { create } from "zustand";

import type { Api } from "./api";
import { takeEarlyPresets, takeEarlySimulations } from "./early";
import { usePoll, type Polled } from "./hooks";
import type { PresetOut, SimulationOut } from "./types";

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

/** Requests are numbered in the order they were made, and the newest one answered is held here
 * per simulation, and for the list. */
let requests = 0;
const answered = new Map<string, number>();

function isNewest(subject: string, request: number): boolean {
  if (request < (answered.get(subject) ?? 0)) return false;
  answered.set(subject, request);
  return true;
}

/** One request at a time per ``key``: callers that arrive meanwhile share it. */
function shared<T>(key: string, request: () => Promise<T>): Promise<T> {
  const current = inFlight.get(key) as Promise<T> | undefined;
  if (current !== undefined) return current;
  const started = request().finally(() => inFlight.delete(key));
  inFlight.set(key, started);
  return started;
}

function remember(simulations: readonly SimulationOut[], request: number) {
  const { details, received } = useSimulations.getState();
  const now = Date.now();
  const newest = simulations.filter((simulation) => isNewest(simulation.id, request));
  return {
    details: { ...details, ...Object.fromEntries(newest.map((s) => [s.id, s])) },
    received: { ...received, ...Object.fromEntries(newest.map((s) => [s.id, now])) },
  };
}

/** The list asked for while the application was loading, the first time; if that failed, a
 * request of its own, whose failure is then the caller's to handle. */
function requestList(api: Api): Promise<SimulationOut[]> {
  const early = takeEarlySimulations();
  return early === undefined ? api.listSimulations() : early.catch(() => api.listSimulations());
}

export function loadSimulations(api: Api, change: string | number = 0): Promise<SimulationOut[]> {
  return shared(`${api.baseUrl}|list|${change}`, async () => {
    const request = ++requests;
    try {
      const list = await requestList(api);
      const details = remember(list, request);
      useSimulations.setState(
        isNewest("list", request) ? { list, listError: null, ...details } : details,
      );
      return list;
    } catch (caught) {
      const error = caught instanceof Error ? caught : new Error(String(caught));
      if (isNewest("list", request)) useSimulations.setState({ listError: error });
      throw error;
    }
  });
}

/** One simulation's details: those held if they are less than ``maxAgeMs`` old. */
export function loadSimulation(
  api: Api,
  id: string,
  maxAgeMs = 0,
  change: string | number = 0,
): Promise<SimulationOut> {
  const { details, received } = useSimulations.getState();
  const held = details[id];
  if (held !== undefined && Date.now() - (received[id] ?? 0) < maxAgeMs) {
    return Promise.resolve(held);
  }
  return shared(`${api.baseUrl}|${id}|${change}`, async () => {
    const request = ++requests;
    const simulation = await api.getSimulation(id);
    useSimulations.setState(remember([simulation], request));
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

let presets: Promise<PresetOut[]> | null = null;

/** The ready-made markets, which only a new version of the server changes: asked for once. */
export function loadPresets(api: Api): Promise<PresetOut[]> {
  presets ??= (takeEarlyPresets()?.catch(() => api.presets()) ?? api.presets()).catch(
    (error: unknown) => {
      presets = null;
      throw error;
    },
  );
  return presets;
}
