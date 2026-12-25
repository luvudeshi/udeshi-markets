/**
 * The curves of the analytics view between the API and the screen: following a series that
 * grows, and turning it into pixels. Every value plotted or shown is the backend's.
 */
import type { MarketSeriesOut, StrategySeriesOut, TimeseriesOut } from "@/lib/types";

export type Values = readonly (number | null)[];

/** What to ask for next, given what is held: everything, or only what follows. */
export function nextAfter(held: TimeseriesOut | undefined): number | undefined {
  return held?.kept_seconds ?? undefined;
}

/** Whether ``next``, asked for with ``nextAfter(held)``, continues ``held``. If not (a reset, or
 * the points now stand further apart), the whole series has to be asked for again. */
export function continues(held: TimeseriesOut, next: TimeseriesOut): boolean {
  return (
    held.run === next.run &&
    held.interval_seconds === next.interval_seconds &&
    held.markets[0]?.symbol === next.markets[0]?.symbol &&
    held.strategies.length === next.strategies.length
  );
}

/** ``held`` with the later points of ``next``, which replace any it had after the last one that
 * stays. */
export function extended(held: TimeseriesOut, next: TimeseriesOut): TimeseriesOut {
  const kept = held.kept_seconds ?? -1;
  let count = held.times.length;
  while (count > 0 && (held.times[count - 1] ?? 0) > kept) count -= 1;
  if (count === held.times.length && next.times.length === 0) return held;
  const join = <T>(before: readonly T[], after: readonly T[]) => [
    ...before.slice(0, count),
    ...after,
  ];
  return {
    ...next,
    times: join(held.times, next.times),
    markets: held.markets.map((market, index) => {
      const later = next.markets[index] as MarketSeriesOut;
      return {
        symbol: market.symbol,
        mid: join(market.mid, later.mid),
        fundamental: join(market.fundamental, later.fundamental),
        premium_percent: join(market.premium_percent, later.premium_percent),
        spread_bps: join(market.spread_bps, later.spread_bps),
        bid_depth: join(market.bid_depth, later.bid_depth),
        ask_depth: join(market.ask_depth, later.ask_depth),
        imbalance: join(market.imbalance, later.imbalance),
        volatility_per_hour: join(market.volatility_per_hour, later.volatility_per_hour),
      };
    }),
    strategies: held.strategies.map((strategy, index) => {
      const later = next.strategies[index] as StrategySeriesOut;
      return {
        ...later,
        average_pnl: join(strategy.average_pnl, later.average_pnl),
        total_pnl: join(strategy.total_pnl, later.total_pnl),
      };
    }),
  };
}

// ---- Pixels ------------------------------------------------------------------------------------

export interface Scale {
  x: (time: number) => number;
  y: (value: number) => number;
}

/** An SVG path through the points, broken where a value is missing. A point between two gaps is
 * a dot (a line of no length, which round caps make visible). */
export function linePath(times: readonly number[], values: Values, { x, y }: Scale): string {
  let path = "";
  let drawing = false;
  for (let i = 0; i < times.length; i++) {
    const value = values[i];
    if (value === null || value === undefined) {
      drawing = false;
      continue;
    }
    const at = `${x(times[i] as number).toFixed(1)},${y(value).toFixed(1)}`;
    if (drawing) path += `L${at}`;
    else {
      const next = values[i + 1];
      path += `M${at}${next === null || next === undefined ? `L${at}` : ""}`;
    }
    drawing = true;
  }
  return path;
}

/** The area between the points and ``base``, one closed shape per unbroken stretch. */
export function areaPath(
  times: readonly number[],
  values: Values,
  { x, y }: Scale,
  base: number,
): string {
  let path = "";
  let start: number | null = null;
  const floor = y(base).toFixed(1);
  for (let i = 0; i <= times.length; i++) {
    const value = i < times.length ? values[i] : null;
    if (value === null || value === undefined) {
      if (start !== null) {
        path += `L${x(times[i - 1] as number).toFixed(1)},${floor}Z`;
        start = null;
      }
      continue;
    }
    const at = x(times[i] as number);
    if (start === null) {
      start = at;
      path += `M${at.toFixed(1)},${floor}`;
    }
    path += `L${at.toFixed(1)},${y(value).toFixed(1)}`;
  }
  return path;
}

/** Index of the time nearest to ``time`` (ascending ``times``; -1 if there are none). */
export function nearest(times: readonly number[], time: number): number {
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((times[middle] as number) < time) low = middle + 1;
    else high = middle;
  }
  const before = times[low - 1];
  const at = times[low];
  if (at === undefined) return -1;
  return before !== undefined && time - before < at - time ? low - 1 : low;
}

const STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400];

/** Round times inside [first, last], at most ``count`` of them. */
export function timeTicks(first: number, last: number, count: number): number[] {
  const span = last - first;
  const step = STEPS.find((candidate) => span / candidate <= count) ?? Math.ceil(span / count);
  const ticks: number[] = [];
  for (let t = Math.ceil(first / step) * step; t <= last; t += step) ticks.push(t);
  return ticks;
}

/**
 * Where to put labels that would like to sit at ``wanted`` (their lines' ends) so that none
 * overlaps: at least ``gap`` apart, in the same order, inside [top, bottom], and moved as little
 * as that takes.
 */
export function spreadLabels(
  wanted: readonly number[],
  gap: number,
  top: number,
  bottom: number,
): number[] {
  const order = wanted.map((_, index) => index).sort((a, b) => wanted[a]! - wanted[b]!);
  // Labels that touch move as one block, centred on where its members wanted to be.
  const blocks: { members: number[]; at: number }[] = [];
  const place = (members: number[]) => {
    const height = (members.length - 1) * gap;
    const centre = members.reduce((sum, m, i) => sum + wanted[m]! - i * gap, 0) / members.length;
    return Math.max(top, Math.min(bottom - height, centre));
  };
  for (const index of order) {
    let block = { members: [index], at: place([index]) };
    for (let last = blocks.at(-1); last !== undefined; last = blocks.at(-1)) {
      if (last.at + last.members.length * gap <= block.at) break;
      blocks.pop();
      const members = [...last.members, ...block.members];
      block = { members, at: place(members) };
    }
    blocks.push(block);
  }
  const placed = new Array<number>(wanted.length).fill(0);
  for (const { members, at } of blocks) {
    members.forEach((member, i) => (placed[member] = at + i * gap));
  }
  return placed;
}
