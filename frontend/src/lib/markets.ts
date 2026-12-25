/**
 * Opening a market: creating it, showing it and starting it, from wherever the visitor asked.
 * What is said meanwhile (that it is opening), and afterwards of one that is gone, is here too.
 */
import { create } from "zustand";

import type { Api } from "./api";
import { forgetOwned } from "./ownership";
import { loadPresets, useSimulations } from "./simulations";
import { useTerminal } from "./stream/store";
import type { PresetOut, SimulationCreate, SimulationOut } from "./types";

/** A market on its way to being live: shown as opening until it runs, warmed up. */
export interface Opening {
  id: string;
  /** The first run of it that counts (`run` in the stream): a replay starts another. */
  run: number;
}

/** A market the visitor asked for that the server no longer has. */
export interface Lost {
  /** What it was made from, if that is known: enough to open it again, the same. */
  request: SimulationCreate | null;
  /** It was this visitor's own. */
  mine: boolean;
}

/** What there is to see in a market, said beside it until it is put away. */
export interface Hint {
  id: string;
  text: string;
}

interface MarketsStore {
  opening: Opening | null;
  hint: Hint | null;
  lost: Lost | null;
  /** The market this visitor is deleting: its end is no news to them. */
  deleting: string | null;
  /** The finished run (`runKey`) whose result has been read and put away. */
  read: string | null;
  /** Changes when a market was created or deleted, so that lists are fetched again. */
  listVersion: number;
}

export const useMarkets = create<MarketsStore>()(() => ({
  opening: null,
  hint: null,
  lost: null,
  deleting: null,
  read: null,
  listVersion: 0,
}));

export function marketsChanged(): void {
  useMarkets.setState((state) => ({ listVersion: state.listVersion + 1 }));
}

/** Creates a market, shows it and, unless told not to, starts it. Throws the API's error; one
 * that was created but not started is on screen then, ready to be started again. A visitor who
 * went elsewhere while it was being created stays there, and the server is rid of it. */
export async function openMarket(
  api: Api,
  request: SimulationCreate,
  { start = true, watch = null }: { start?: boolean; watch?: string | null } = {},
): Promise<void> {
  const from = useTerminal.getState().simulationId;
  const { id } = await api.createSimulation(request);
  if (useTerminal.getState().simulationId !== from) {
    forgetOwned(await api.deleteSimulation(id).then(() => id));
    marketsChanged();
    return;
  }
  useMarkets.setState({
    lost: null,
    opening: start ? { id, run: 0 } : null,
    hint: watch === null ? null : { id, text: watch },
  });
  useTerminal.getState().setSimulation(id);
  marketsChanged();
  if (start) await startOpening(api, id);
}

async function startOpening(api: Api, id: string): Promise<void> {
  try {
    await api.lifecycle(id, "start");
  } catch (error) {
    useMarkets.setState({ opening: null });
    throw error;
  }
}

/** One run of one market. */
export function runKey(id: string, run: number): string {
  return `${id}:${run}`;
}

/** The preset as a request, under its own name. */
export function presetRequest(preset: PresetOut): SimulationCreate {
  return { ...preset.request, name: preset.name };
}

export function openPreset(api: Api, preset: PresetOut): Promise<void> {
  return openMarket(api, presetRequest(preset), { watch: preset.watch });
}

/** The market to open when nothing else was asked for: the first preset. */
export async function openDefault(api: Api): Promise<void> {
  const [preset] = await loadPresets(api);
  if (preset === undefined) throw new Error("the server offers no markets");
  await openPreset(api, preset);
}

/** Runs the market on screen again from its beginning: the same seed makes the same market. */
export async function runAgain(api: Api, id: string): Promise<void> {
  const { run } = useTerminal.getState();
  // Before the stream says that it has been reset: no moment of empty panels in between.
  useMarkets.setState({ opening: { id, run: run + 1 } });
  try {
    await api.lifecycle(id, "reset");
  } catch (error) {
    useMarkets.setState({ opening: null });
    throw error;
  }
  await startOpening(api, id);
}

/** Deletes a market and returns to the start screen. */
export async function deleteMarket(api: Api, id: string): Promise<void> {
  useMarkets.setState({ deleting: id });
  try {
    await api.deleteSimulation(id);
  } finally {
    useMarkets.setState({ deleting: null });
  }
  forgetOwned(id);
  marketsChanged();
  goToStart();
}

/** Opens a market like one the server still has, with ``changes`` (another seed). */
export async function openLike(
  api: Api,
  id: string,
  changes: Partial<SimulationCreate> = {},
): Promise<void> {
  const { request } = await api.inputs(id);
  await openMarket(api, { ...request, ...changes });
}

/** A seed for a market nobody has seen. */
export function newSeed(): number {
  return 1 + Math.floor(Math.random() * 999_999);
}

const DEFAULT_SYMBOLS = "ACME,NOVA,QUANT,ORBIT,VECTOR";

/** The request that makes ``simulation`` again; null when its details do not say (they name
 * instruments, but not the prices they started from). */
export function requestOf(simulation: SimulationOut): SimulationCreate | null {
  if (simulation.symbols.join() !== DEFAULT_SYMBOLS) return null;
  const { seed, duration_seconds, speed, initial_cash, order_latency_ms } = simulation;
  const { bar_interval_seconds, warmup_seconds, name, agents, market } = simulation;
  return {
    ...{ seed, duration_seconds, speed, initial_cash, order_latency_ms },
    ...{ bar_interval_seconds, warmup_seconds, name, agents, market },
  };
}

/** Forgets a market the server no longer has, and returns what could bring it back. */
export function lose(id: string): Lost {
  const owned = forgetOwned(id);
  const details = useSimulations.getState().details[id];
  const known = details === undefined ? null : requestOf(details);
  marketsChanged();
  return { request: owned?.request ?? known, mine: owned !== undefined };
}

/** To the start screen, leaving the market on screen running. */
export function goToStart(lost: Lost | null = null): void {
  useMarkets.setState({ lost, opening: null });
  useTerminal.getState().setSimulation(null);
}

/** What a market is called: its name, or else its seed. */
export function nameOf({ name, seed }: Pick<SimulationOut, "name" | "seed">): string {
  return name ?? `Seed ${seed}`;
}
