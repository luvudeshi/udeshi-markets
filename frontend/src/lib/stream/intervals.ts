/**
 * Chart intervals. The backend aggregates bars, and only to whole multiples of the
 * simulation's bar interval, so those are the only choices offered.
 */

export const STANDARD_INTERVALS = [1, 5, 15, 60, 300] as const;

/** Nanoseconds, as the backend compares them: avoids 0.1 + 0.2 style surprises. */
function nanos(seconds: number): number {
  return Math.round(seconds * 1e9);
}

/** The simulation's own bar interval, then every standard interval that is a whole multiple of
 * it, ascending. */
export function intervalOptions(barIntervalSeconds: number): number[] {
  const base = nanos(barIntervalSeconds);
  if (base <= 0) return [];
  const options = new Set<number>([barIntervalSeconds]);
  for (const seconds of STANDARD_INTERVALS) {
    const candidate = nanos(seconds);
    if (candidate > base && candidate % base === 0) options.add(seconds);
  }
  return [...options].sort((a, b) => a - b);
}

/** The interval shown first: five seconds when offered (at one second most bars of a calm
 * market hold no trade or one, and read as scattered dashes), else the simulation's own. The
 * server falls back in the same way (docs/api.md, "Compact format"). */
export const DEFAULT_INTERVAL = 5;

export function defaultInterval(options: readonly number[]): number | null {
  return options.includes(DEFAULT_INTERVAL) ? DEFAULT_INTERVAL : (options[0] ?? null);
}

/** The interval to show: the one ``chosen`` if this simulation offers it, else the default;
 * null until its bar interval is known. */
export function chartInterval(barInterval: number | null, chosen: number | null): number | null {
  if (barInterval === null) return null;
  const options = intervalOptions(barInterval);
  return chosen !== null && options.includes(chosen) ? chosen : defaultInterval(options);
}

/** 250ms, 1s, 15s, 1m, 5m, 1h. */
export function intervalLabel(seconds: number): string {
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${seconds / 60}m`;
  return `${seconds / 3600}h`;
}
