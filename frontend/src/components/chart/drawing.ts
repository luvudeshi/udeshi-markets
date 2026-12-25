/**
 * Puts bars on the chart's two series while changing as little as possible: a bar that changed
 * or closed is an update of the last few points, and only another series, or older bars in
 * front, set the data anew. The visible range never moves unless the caller frames it.
 */
import type { IChartApi, ISeriesApi, UTCTimestamp } from "lightweight-charts";

import type { BarOut } from "@/lib/types";

import { VOLUME_DOWN, VOLUME_UP } from "./theme";

/** More new points than this at once are set in one go. */
const MAX_UPDATES = 50;

interface Target {
  chart: IChartApi;
  candles: ISeriesApi<"Candlestick">;
  volume: ISeriesApi<"Histogram">;
}

const NO_BARS: readonly BarOut[] = [];

function candle(bar: BarOut) {
  const { open, high, low, close } = bar;
  return { time: bar.start_seconds as UTCTimestamp, open, high, low, close };
}

function volumeBar(bar: BarOut) {
  const time = bar.start_seconds as UTCTimestamp;
  // No volume: a gap rather than a one-pixel bar.
  if (bar.volume === 0) return { time };
  return { time, value: bar.volume, color: bar.close >= bar.open ? VOLUME_UP : VOLUME_DOWN };
}

/**
 * The index from which ``next`` differs from ``drawn``, if everything before it is unchanged and
 * only the last point drawn (or none) is among the changed: then updates can express it. Bars
 * that did not change keep their identity (see candles.ts), so this looks at the end only.
 */
export function firstChange(drawn: readonly BarOut[], next: readonly BarOut[]): number | null {
  const last = drawn.length - 1;
  if (last < 0 || next.length < drawn.length) return null;
  if (next[0]?.start_seconds !== drawn[0]?.start_seconds) return null;
  if (next[last]?.start_seconds !== drawn[last]?.start_seconds) return null;
  if (last > 0 && next[last - 1] !== drawn[last - 1]) return null;
  return next[last] === drawn[last] ? last + 1 : last;
}

export class BarDrawing {
  private drawn: readonly BarOut[] = NO_BARS;
  private key: string | null = null;

  /** Draws ``bars`` of the series ``key``; returns whether it is another series than before. */
  draw(target: Target, key: string | null, bars: readonly BarOut[]): boolean {
    const { chart, candles, volume } = target;
    const switched = key !== this.key;
    const from = switched ? null : firstChange(this.drawn, bars);
    if (from !== null && bars.length - from <= MAX_UPDATES) {
      for (const bar of bars.slice(from)) {
        candles.update(candle(bar));
        volume.update(volumeBar(bar));
      }
    } else {
      // The library measures the view from the newest bar, so older bars in front do not move
      // it. A user who has scrolled away from the newest bar looks at certain bars, though:
      // any added after it at the same time must not move those.
      const timeScale = chart.timeScale();
      const position = timeScale.scrollPosition(); // Slots from the newest bar to the right edge.
      const last = this.drawn.at(-1)?.start_seconds;
      candles.setData(bars.map(candle));
      volume.setData(bars.map(volumeBar));
      if (!switched && last !== undefined && position < 0) {
        const added = bars.length - 1 - bars.findLastIndex((bar) => bar.start_seconds === last);
        if (added > 0 && added < bars.length && timeScale.scrollPosition() !== position - added) {
          timeScale.scrollToPosition(position - added, false);
        }
      }
    }
    this.drawn = bars;
    this.key = key;
    return switched;
  }
}
