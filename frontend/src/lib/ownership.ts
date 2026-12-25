/**
 * The markets this visitor opened, newest first, kept in the browser: which are theirs, the
 * control key of each (docs/api.md, "Control keys") and what they were made from, so that one
 * the server has lost can be opened again. Storage can be unavailable, full or hold anything;
 * then the markets are remembered until the page is left.
 */
import { create } from "zustand";

import type { SimulationCreate } from "./types";

export interface OwnedMarket {
  id: string;
  key: string;
  request: SimulationCreate;
}

/** Also read by the inline script in the page's head (early.ts), which wants the first `id`. */
export const OWNED_KEY = "udeshi:markets";
/** More than any server holds for one visitor. */
export const OWNED_KEPT = 12;

function isOwned(value: unknown): value is OwnedMarket {
  if (typeof value !== "object" || value === null) return false;
  const { id, key, request } = value as Partial<Record<keyof OwnedMarket, unknown>>;
  return (
    typeof id === "string" &&
    typeof key === "string" &&
    typeof request === "object" &&
    request !== null
  );
}

export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private browsing, or full: it is remembered for as long as the page is open.
  }
}

function stored(): OwnedMarket[] {
  try {
    const value: unknown = JSON.parse(readStored(OWNED_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter(isOwned) : [];
  } catch {
    return [];
  }
}

/** Empty until `loadOwned`: the server, which renders first, cannot know. */
export const useOwned = create<{ markets: OwnedMarket[] }>()(() => ({ markets: [] }));

/** Those in storage (another tab may have added some) and those only held here. */
export function loadOwned(): OwnedMarket[] {
  const kept = stored();
  const known = new Set(kept.map((market) => market.id));
  const held = useOwned.getState().markets.filter((market) => !known.has(market.id));
  const markets = [...held, ...kept].slice(0, OWNED_KEPT);
  useOwned.setState({ markets });
  return markets;
}

function save(markets: OwnedMarket[]): void {
  useOwned.setState({ markets });
  writeStored(OWNED_KEY, JSON.stringify(markets));
}

export function keepOwned(market: OwnedMarket): void {
  const others = loadOwned().filter((held) => held.id !== market.id);
  save([market, ...others].slice(0, OWNED_KEPT));
}

/** Forgets a market that is gone, and returns what was known of it. */
export function forgetOwned(id: string): OwnedMarket | undefined {
  const markets = loadOwned();
  const forgotten = markets.find((market) => market.id === id);
  if (forgotten !== undefined) save(markets.filter((market) => market.id !== id));
  return forgotten;
}

/** The key to change a market with, if this visitor opened it. */
export function controlKey(id: string): string | undefined {
  const find = (markets: OwnedMarket[]) => markets.find((market) => market.id === id)?.key;
  return find(useOwned.getState().markets) ?? find(stored());
}
