"use client";

import { useState, type FocusEvent, type KeyboardEvent } from "react";

type Key = string | number;

/** The index a key press moves to from ``index`` among ``count`` items, or null when the key
 * does not move. Moving past an end wraps in a row of options, and stops in a list of rows. */
export function nextIndex(
  key: string,
  index: number,
  count: number,
  orientation: "horizontal" | "vertical",
): number | null {
  if (count === 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const [back, forward] =
    orientation === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  const step = key === forward ? 1 : key === back ? -1 : 0;
  if (step === 0) return null;
  const next = index + step;
  if (orientation === "horizontal") return (next + count) % count;
  return Math.min(count - 1, Math.max(0, next));
}

/**
 * Roving focus: a group of items is one Tab stop, and the arrow keys (with Home and End) move
 * inside it. Spread ``group`` on the container and ``item(key)`` on each item.
 *
 * Moving only moves the focus; Enter or Space acts on the item, so walking across the speeds
 * does not send a request for each. Pass ``onMove`` where moving should also select (tabs).
 * ``current`` is the item Tab lands on until focus has been elsewhere in the group.
 */
export function useRoving<K extends Key>({
  keys,
  current,
  orientation = "horizontal",
  onMove,
}: {
  keys: readonly K[];
  current?: K | null;
  orientation?: "horizontal" | "vertical";
  onMove?: (key: K) => void;
}) {
  const [focused, setFocused] = useState<K | null>(null);
  const stop =
    [focused, current].find((key) => key !== null && key !== undefined && keys.includes(key)) ??
    keys[0];

  return {
    group: {
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const from = (event.target as HTMLElement).closest<HTMLElement>("[data-roving]");
        if (from === null || !event.currentTarget.contains(from)) return;
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-roving]")];
        const next = nextIndex(event.key, items.indexOf(from), items.length, orientation);
        if (next === null) return;
        event.preventDefault();
        items[next]?.focus();
        const key = keys[next];
        if (key !== undefined) onMove?.(key);
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        // Leaving a group of options: Tab comes back to the selected one.
        if (current !== undefined && !event.currentTarget.contains(event.relatedTarget)) {
          setFocused(null);
        }
      },
    },
    item: (key: K) => ({
      "data-roving": "",
      tabIndex: key === stop ? 0 : -1,
      onFocus: () => setFocused(key),
    }),
  };
}
