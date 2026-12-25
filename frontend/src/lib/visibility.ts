/**
 * Whether anyone can be watching: false once the tab has been hidden for HIDDEN_MS, true again
 * the moment it is shown. The stream and every poll stop while it is false, so a forgotten tab
 * costs neither the server nor the visitor anything. A glance at another tab changes nothing.
 */
import { useSyncExternalStore } from "react";

export const HIDDEN_MS = 30_000;

let awake = true;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(value: boolean): void {
  if (awake === value) return;
  awake = value;
  for (const listener of listeners) listener();
}

function onVisibilityChange(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (document.hidden) timer = setTimeout(() => set(false), HIDDEN_MS);
  else set(true);
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    onVisibilityChange();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (timer !== null) clearTimeout(timer);
    timer = null;
    awake = true;
  };
}

export function useAwake(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => awake,
    () => true,
  );
}
