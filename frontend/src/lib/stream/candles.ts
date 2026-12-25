/**
 * The bars held for one symbol at one interval, put together from the stream (the most recent
 * bars on a connection or a change of focus, then every bar as it changes) and the history
 * endpoint (older ones, and any missed in between). Pure functions; no bar is ever computed
 * here, only placed.
 *
 * What is held never has a hole and never shrinks to what one message brought, which is what
 * keeps the chart still across reconnections and changes of symbol or interval: newer bars that
 * do not connect to it wait in ``ahead`` until the history has filled the gap.
 */
import type { BarOut } from "../types";

/** Most bars held per series; the oldest go in one cut, not one at a time. */
export const BARS_KEPT = 2_000;
const BARS_AFTER_CUT = 1_500;

export interface Candles {
  /** Contiguous, oldest first; the last one is still forming while the simulation runs. */
  bars: BarOut[];
  /** Newer bars from the stream that do not connect to ``bars`` yet. */
  ahead: BarOut[];
  /** Whether ``bars`` already reaches back as far as the history endpoint would. */
  complete: boolean;
}

export function candleKey(symbol: string, intervalSeconds: number): string {
  return `${symbol}|${intervalSeconds}`;
}

/** Whether ``next`` starts no later than right after ``bars`` end. Starts are multiples of the
 * interval in binary floating point: half an interval of slack absorbs the rounding. */
function connects(bars: readonly BarOut[], next: readonly BarOut[], interval: number): boolean {
  const last = bars.at(-1);
  const first = next[0];
  if (last === undefined || first === undefined) return true;
  return first.start_seconds < last.start_seconds + 1.5 * interval;
}

function capped(bars: BarOut[]): BarOut[] {
  return bars.length > BARS_KEPT ? bars.slice(bars.length - BARS_AFTER_CUT) : bars;
}

/** Two overlapping or adjacent runs of bars as one. An answer of the history endpoint and what
 * the stream delivers cross on the way, so either can be the later one: of a bar both have, the
 * one with more trades in it is (``b``'s if they are equal), and no bar only one has is lost. */
function union(a: readonly BarOut[], b: readonly BarOut[]): BarOut[] {
  const first = b[0];
  if (first === undefined) return a as BarOut[];
  let i = a.length;
  while (i > 0 && (a[i - 1] as BarOut).start_seconds >= first.start_seconds) i -= 1;
  const merged = a.slice(0, i);
  let j = 0;
  while (i < a.length || j < b.length) {
    const left = a[i];
    const right = b[j];
    if (right === undefined || (left && left.start_seconds < right.start_seconds)) {
      merged.push(left as BarOut);
      i += 1;
    } else if (left === undefined || right.start_seconds < left.start_seconds) {
      merged.push(right);
      j += 1;
    } else {
      merged.push(left.trade_count > right.trade_count ? left : right);
      i += 1;
      j += 1;
    }
  }
  return merged;
}

/** Adds bars from the stream. */
export function withStreamed(
  held: Candles | undefined,
  streamed: BarOut[],
  interval: number,
): Candles {
  if (held === undefined || held.bars.length === 0) {
    // A run's first bar starts at zero: with it, there is nothing older to ask for.
    return { bars: streamed, ahead: [], complete: (streamed[0]?.start_seconds ?? 0) === 0 };
  }
  if (streamed.length === 0) return held;
  if (held.ahead.length > 0) {
    const ahead = connects(held.ahead, streamed, interval) ? union(held.ahead, streamed) : streamed;
    return joined({ ...held, ahead }, interval);
  }
  return joined({ ...held, ahead: streamed }, interval);
}

/** Adds an answer of the history endpoint. */
export function withHistory(
  held: Candles | undefined,
  history: BarOut[],
  interval: number,
): Candles {
  if (held === undefined || held.bars.length === 0) {
    return joined({ bars: history, ahead: held?.ahead ?? [], complete: true }, interval);
  }
  const { bars, ahead } = held;
  let merged = bars;
  if (!connects(bars, history, interval)) {
    // More was missed than one answer holds: what a fresh page would show.
    merged = history;
  } else if (connects(history, bars, interval)) {
    merged = union(history, bars);
  }
  return joined({ bars: capped(merged), ahead, complete: true }, interval);
}

function joined(candles: Candles, interval: number): Candles {
  const { bars, ahead } = candles;
  if (ahead.length === 0 || !connects(bars, ahead, interval)) return candles;
  // The history can have overtaken the stream by more than it now brings: then that is old.
  if (!connects(ahead, bars, interval)) return { ...candles, ahead: [] };
  return { ...candles, bars: capped(union(bars, ahead)), ahead: [] };
}

/** What to ask the history endpoint for: null for nothing, "all" for the older bars, else the
 * start of the last bar held, for those from there on. */
export function missingHistory(candles: Candles | undefined): "all" | number | null {
  if (candles === undefined) return null;
  const { bars, ahead, complete } = candles;
  if (!complete) return "all";
  return ahead.length === 0 ? null : (bars.at(-1)?.start_seconds ?? null);
}
