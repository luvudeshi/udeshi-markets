/**
 * Where things go on the chart's time axis. lightweight-charts spaces bars evenly by index, so
 * anything timed between bar starts (a trade, a news item) is placed relative to the bar that
 * contains it. Rendering only: no prices are computed here.
 */

export interface BarSlot {
  /** Index of the bar containing the time (it may lie past the last loaded bar). */
  index: number;
  /** How far into that bar the time falls, in [0, 1). */
  fraction: number;
}

/**
 * The bar containing ``time``, given the loaded bars' start times (ascending, ``interval``
 * apart, as the backend produces them). Times after the last bar continue at the same spacing
 * (the bar still forming); times before the first bar have no slot.
 */
export function slotOf(starts: readonly number[], interval: number, time: number): BarSlot | null {
  const first = starts[0];
  if (first === undefined || interval <= 0 || time < first) return null;
  // The last bar whose start is at or before the time.
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((starts[middle] as number) <= time) low = middle;
    else high = middle - 1;
  }
  const start = starts[low] as number;
  const offset = (time - start) / interval;
  const whole = Math.floor(offset);
  // A time inside a bar (or past the last one): beyond the loaded bars, count on.
  const index = low === starts.length - 1 ? low + whole : low;
  const fraction = low === starts.length - 1 ? offset - whole : Math.min(offset, 1 - 1e-9);
  return { index, fraction };
}

/** The start time of the loaded bar containing ``time``, or null if no loaded bar does. */
export function barStartOf(
  starts: readonly number[],
  interval: number,
  time: number,
): number | null {
  const slot = slotOf(starts, interval, time);
  if (slot === null || slot.index >= starts.length) return null;
  return starts[slot.index] ?? null;
}

/** The fetched news, then the streamed items it does not have yet. Both are in order of time. */
export function withStreamedNews<
  T extends { time_seconds: number; symbol: string; headline: string },
>(fetched: readonly T[], streamed: readonly T[]): readonly T[] {
  const last = fetched.at(-1);
  if (last === undefined) return streamed;
  const same = (a: T, b: T) =>
    a.time_seconds === b.time_seconds && a.symbol === b.symbol && a.headline === b.headline;
  const newer = streamed.filter(
    (item) =>
      item.time_seconds > last.time_seconds ||
      (item.time_seconds === last.time_seconds && !fetched.some((known) => same(known, item))),
  );
  return newer.length === 0 ? fetched : [...fetched, ...newer];
}

/** How many of ``times`` fall on or after the first loaded bar, and so have a place on the
 * chart. */
export function countPlaced(starts: readonly number[], interval: number, times: readonly number[]) {
  let count = 0;
  for (const time of times) if (slotOf(starts, interval, time) !== null) count += 1;
  return count;
}

/** Most rows of labels: more would cover the candles. */
const LABEL_ROWS = 3;

/**
 * Where labels go along the top edge: each beside its own ``x`` and inside the chart, in the
 * first row that has room for it. ``boxes`` are in order of time. Null for one that is out of
 * view.
 */
export function stackLabels(
  boxes: readonly { x: number; width: number }[],
  chartWidth: number,
): ({ left: number; width: number; row: number } | null)[] {
  const ends: number[] = [];
  return boxes.map(({ x, width }) => {
    if (x < 0 || x > chartWidth) return null;
    const left = Math.max(0, Math.min(x, chartWidth - width));
    const free = ends.findIndex((end) => end <= left);
    const row = free === -1 ? Math.min(ends.length, LABEL_ROWS - 1) : free;
    ends[row] = left + width + 2;
    return { left, width, row };
  });
}
