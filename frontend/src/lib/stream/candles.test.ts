import { describe, expect, it } from "vitest";

import type { BarOut } from "../types";
import { BARS_KEPT, missingHistory, withHistory, withStreamed, type Candles } from "./candles";

const WIDTH = 5;

function bar(start: number, trades = 1): BarOut {
  return {
    start_seconds: start,
    end_seconds: start + WIDTH,
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    volume: trades,
    trade_count: trades,
    vwap: null,
  };
}
const bars = (from: number, to: number, trades = 1) => {
  const made: BarOut[] = [];
  for (let start = from; start <= to; start += WIDTH) made.push(bar(start, trades));
  return made;
};
const starts = (candles: Candles) => candles.bars.map((b) => b.start_seconds);
const range = (from: number, to: number) => bars(from, to).map((b) => b.start_seconds);

describe("candles", () => {
  it("knows when the stream's first bars are all there is", () => {
    const young = withStreamed(undefined, bars(0, 20), WIDTH);
    expect(missingHistory(young)).toBeNull();
    const older = withStreamed(undefined, bars(100, 120), WIDTH);
    expect(missingHistory(older)).toBe("all");
    expect(missingHistory(undefined)).toBeNull();
    expect(missingHistory(withStreamed(undefined, [], WIDTH))).toBeNull(); // Not started.
  });

  it("replaces the forming bar and appends the next, leaving the others as they are", () => {
    const held = withStreamed(undefined, bars(0, 20), WIDTH);
    const next = withStreamed(held, [bar(20, 7), bar(25, 0)], WIDTH);
    expect(starts(next)).toEqual(range(0, 25));
    expect(next.bars[4]?.trade_count).toBe(7);
    expect(next.bars[3]).toBe(held.bars[3]); // The same object: nothing to redraw.
    expect(withStreamed(next, [], WIDTH)).toBe(next);
  });

  it("puts older history in front without losing newer bars", () => {
    const held = withStreamed(undefined, bars(100, 120), WIDTH);
    // The answer was taken before the stream's last update: it has less in bar 115.
    const full = withHistory(held, [...bars(50, 110), bar(115, 0)], WIDTH);
    expect(starts(full)).toEqual(range(50, 120));
    expect(full.bars.at(-2)?.trade_count).toBe(1);
    expect(missingHistory(full)).toBeNull();
    // And one taken after it: more in bar 120.
    const later = withHistory(held, [...bars(50, 115), bar(120, 4), bar(125, 0)], WIDTH);
    expect(starts(later)).toEqual(range(50, 125));
    expect(later.bars.at(-2)?.trade_count).toBe(4);
  });

  it("holds what it has over a gap until the history fills it", () => {
    const held = withStreamed(undefined, bars(0, 20), WIDTH);
    const gap = withStreamed(held, bars(100, 110), WIDTH);
    expect(starts(gap)).toEqual(range(0, 20)); // Never a hole, never fewer bars.
    expect(missingHistory(gap)).toBe(20);
    const waiting = withStreamed(gap, [bar(110, 3), bar(115)], WIDTH);
    expect(waiting.ahead.map((b) => b.start_seconds)).toEqual(range(100, 115));
    expect(missingHistory(waiting)).toBe(20);
    const filled = withHistory(waiting, [bar(20, 5), ...bars(25, 105)], WIDTH);
    expect(starts(filled)).toEqual(range(0, 115));
    expect(filled.bars[4]?.trade_count).toBe(5); // It was forming when the connection dropped.
    expect(filled.ahead).toEqual([]);
    expect(missingHistory(filled)).toBeNull();
  });

  it("loses nothing when the history is ahead of what the stream still delivers", () => {
    // The answer was taken after ticks whose messages arrive only now.
    const held = withHistory(withStreamed(undefined, bars(100, 120), WIDTH), bars(50, 140), WIDTH);
    expect(starts(held)).toEqual(range(50, 140));
    const late = withStreamed(held, [bar(120, 1), bar(125, 0)], WIDTH);
    expect(starts(late)).toEqual(range(50, 140));
    expect(late.bars.at(-4)?.trade_count).toBe(1);
    expect(starts(withStreamed(late, [bar(140, 2), bar(145)], WIDTH))).toEqual(range(50, 145));

    // The same after a gap: the answer reaches further than the stream's bars that waited for
    // it, or even leaves them behind altogether.
    const gap = withStreamed(withStreamed(undefined, bars(0, 20), WIDTH), bars(100, 110), WIDTH);
    expect(starts(withHistory(gap, bars(20, 130), WIDTH))).toEqual(range(0, 130));
    const behind = withHistory(gap, bars(300, 400), WIDTH);
    expect(starts(behind)).toEqual(range(300, 400));
    expect(behind.ahead).toEqual([]);
    expect(starts(withStreamed(behind, bars(115, 120), WIDTH))).toEqual(range(300, 400));
  });

  it("starts over from the answer when more was missed than one answer holds", () => {
    const gap = withStreamed(withStreamed(undefined, bars(0, 20), WIDTH), bars(500, 510), WIDTH);
    const filled = withHistory(gap, bars(300, 505), WIDTH);
    expect(starts(filled)).toEqual(range(300, 510));
  });

  it("does not take rounding in the start times for a gap", () => {
    const tenth = (index: number) => ({ ...bar(index * 0.1), end_seconds: (index + 1) * 0.1 });
    let candles = withStreamed(undefined, [tenth(0)], 0.1);
    for (let index = 1; index < 50; index += 1) {
      candles = withStreamed(candles, [tenth(index)], 0.1);
    }
    expect(candles.bars).toHaveLength(50);
    expect(candles.ahead).toEqual([]);
  });

  it("caps what it holds", () => {
    let candles = withStreamed(undefined, bars(0, (BARS_KEPT - 1) * WIDTH), WIDTH);
    expect(candles.bars).toHaveLength(BARS_KEPT);
    candles = withStreamed(candles, [bar(BARS_KEPT * WIDTH)], WIDTH);
    expect(candles.bars.length).toBeLessThan(BARS_KEPT);
    expect(candles.bars.at(-1)?.start_seconds).toBe(BARS_KEPT * WIDTH);
    expect(missingHistory(candles)).toBeNull(); // Cut on purpose: not to be fetched again.
  });
});
