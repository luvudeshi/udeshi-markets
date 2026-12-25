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

/** ``bars`` with ``newer`` in place of everything from its first start on. */
function replaceFrom(bars: readonly BarOut[], newer: readonly BarOut[]): BarOut[] {
  const first = newer[0];
  if (first === undefined) return bars as BarOut[];
  let end = bars.length;
  while (end > 0 && (bars[end - 1] as BarOut).start_seconds >= first.start_seconds) end -= 1;
  return [...bars.slice(0, end), ...newer];
}

/** Adds bars from the stream: always the newest there are, so they win over what is held. */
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
    const ahead = connects(held.ahead, streamed, interval)
      ? replaceFrom(held.ahead, streamed)
      : streamed;
    return joined({ ...held, ahead }, interval);
  }
  if (!connects(held.bars, streamed, interval)) return { ...held, ahead: streamed };
  return { ...held, bars: capped(replaceFrom(held.bars, streamed)) };
}

/** Adds an answer of the history endpoint. It can be older than what the stream delivered while
 * it was under way, so for a bar both have, the one with more trades in it is the later one. */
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
    merged = union(bars, history);
  }
  return joined({ bars: capped(merged), ahead, complete: true }, interval);
}

function union(bars: readonly BarOut[], history: readonly BarOut[]): BarOut[] {
  const merged: BarOut[] = [];
  let i = 0;
  let j = 0;
  while (i < bars.length || j < history.length) {
    const held = bars[i];
    const answer = history[j];
    if (held === undefined || (answer && answer.start_seconds < held.start_seconds)) {
      merged.push(answer as BarOut);
      j += 1;
    } else if (answer === undefined || held.start_seconds < answer.start_seconds) {
      merged.push(held);
      i += 1;
    } else {
      merged.push(answer.trade_count > held.trade_count ? answer : held);
      i += 1;
      j += 1;
    }
  }
  return merged;
}

function joined(candles: Candles, interval: number): Candles {
  const { bars, ahead } = candles;
  if (ahead.length === 0 || !connects(bars, ahead, interval)) return candles;
  return { ...candles, bars: capped(replaceFrom(bars, ahead)), ahead: [] };
}

/**
 * What to ask the history endpoint for, as one string that changes with the need: null for
 * nothing, "all" for the older bars, else "after|<start of the last bar held>|...".
 */
export function missingHistory(candles: Candles | undefined): string | null {
  if (candles === undefined) return null;
  const { bars, ahead, complete } = candles;
  if (!complete) return "all";
  const last = bars.at(-1);
  if (last === undefined || ahead.length === 0) return null;
  return `after|${last.start_seconds}|${ahead[0]?.start_seconds}`;
}
