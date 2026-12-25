/** The book's rows as targets: holding them still while somebody aims, and moving between them. */
import type { LevelOut } from "@/lib/types";

export type BookSide = "bid" | "ask";

/** A level in a row that holds its price. */
export interface HeldLevel extends LevelOut {
  /** Nothing is left at this price. */
  gone?: boolean;
}

/** The rows ``held``, each with what is at its price in the book ``now``. Levels that are new
 * since are left out: no row changes its price. */
export function holdLevels(
  held: readonly LevelOut[],
  now: readonly LevelOut[],
): readonly HeldLevel[] {
  const levels = new Map(now.map((level) => [level.price_ticks, level]));
  return held.map((level) => levels.get(level.price_ticks) ?? { ...level, gone: true });
}

/** Where a row is, and whether it is in view (rows past the panel's edge are cut off). */
export interface Place {
  x: number;
  y: number;
  seen: boolean;
}

export function placeOf(row: HTMLElement): Place {
  const { left, top, width, height } = row.getBoundingClientRect();
  const box = row.parentElement?.getBoundingClientRect();
  const seen = box !== undefined && top >= box.top - 1 && top + height <= box.bottom + 1;
  return { x: left + width / 2, y: top + height / 2, seen };
}

/** The row an arrow key goes to from ``from``, or null to stay. It goes by where the rows are,
 * because the two sides are above each other on one screen and side by side on another. */
export function neighbour(key: string, places: readonly Place[], from: number): number | null {
  const here = places[from];
  if (here === undefined) return null;
  const sideways = key === "ArrowLeft" || key === "ArrowRight";
  const sign = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
  if (!sideways && key !== "ArrowUp" && key !== "ArrowDown") return null;
  let best: number | null = null;
  let least = Infinity;
  places.forEach((place, index) => {
    if (index === from || !place.seen) return;
    const [along, across] = sideways
      ? [(place.x - here.x) * sign, Math.abs(place.y - here.y)]
      : [(place.y - here.y) * sign, Math.abs(place.x - here.x)];
    // Up and down stay in the column; sideways may land a little higher or lower.
    if (along < 1 || (!sideways && across > 1)) return;
    if (along + across < least) [best, least] = [index, along + across];
  });
  return best;
}
