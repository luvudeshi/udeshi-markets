import { describe, expect, it } from "vitest";

import type { BarOut } from "@/lib/types";

import { BarDrawing, firstChange } from "./drawing";
import { barStartOf, countPlaced, slotOf, stackLabels, withStreamedNews } from "./placement";

describe("placement", () => {
  const starts = [10, 15, 20, 25]; // 5-second bars; the last one is still open-ended.

  it("finds the bar containing a time, and how far into it", () => {
    expect(slotOf(starts, 5, 10)).toEqual({ index: 0, fraction: 0 });
    expect(slotOf(starts, 5, 17.5)).toEqual({ index: 1, fraction: 0.5 });
    expect(slotOf(starts, 5, 24.999)?.index).toBe(2);
  });

  it("continues past the last loaded bar, and has no place before the first", () => {
    expect(slotOf(starts, 5, 26)).toEqual({ index: 3, fraction: 0.2 });
    const later = slotOf(starts, 5, 36);
    expect(later?.index).toBe(5);
    expect(later?.fraction).toBeCloseTo(0.2);
    expect(slotOf(starts, 5, 9.99)).toBeNull();
    expect(slotOf([], 5, 12)).toBeNull();
  });

  it("puts news on the loaded bar that contains it, and nowhere else", () => {
    expect(barStartOf(starts, 5, 21)).toBe(20);
    expect(barStartOf(starts, 5, 29.9)).toBe(25);
    expect(barStartOf(starts, 5, 30)).toBeNull(); // Its bar has not closed yet.
    expect(barStartOf(starts, 5, 3)).toBeNull();
    expect(countPlaced(starts, 5, [3, 10, 22, 40])).toBe(3);
  });
});

function bar(start: number, trades = 1): BarOut {
  return {
    start_seconds: start,
    end_seconds: start + 5,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: trades,
    trade_count: trades,
    vwap: null,
  };
}

/** A chart that records what is asked of it, its right edge ``position`` slots past the newest
 * bar. */
function fakeChart(position: number) {
  const calls: string[] = [];
  const timeScale = {
    scrollPosition: () => position,
    scrollToPosition: (to: number) => calls.push(`scroll ${to}`),
  };
  const series = (name: string) => ({
    update: (point: { time: number }) => calls.push(`${name} update ${point.time}`),
    setData: (points: unknown[]) => calls.push(`${name} set ${points.length}`),
  });
  const target = {
    chart: { timeScale: () => timeScale },
    candles: series("candles"),
    volume: series("volume"),
  } as unknown as Parameters<BarDrawing["draw"]>[0];
  return { target, taken: () => calls.splice(0) };
}

describe("withStreamedNews", () => {
  const news = (time_seconds: number, symbol = "ACME", headline = "up") => ({
    time_seconds,
    symbol,
    headline,
  });

  it("adds only what the list does not have", () => {
    const fetched = [news(1), news(2)];
    expect(withStreamedNews(fetched, [news(1), news(2)])).toBe(fetched);
    expect(withStreamedNews(fetched, [news(2), news(2, "NOVA"), news(3)])).toEqual([
      news(1),
      news(2),
      news(2, "NOVA"),
      news(3),
    ]);
    expect(withStreamedNews([], [news(3)])).toEqual([news(3)]);
  });
});

describe("BarDrawing", () => {
  const drawn = [bar(0), bar(5), bar(10)];
  const NEWEST_IN_VIEW = 5;

  it("finds the first point an update can express", () => {
    expect(firstChange(drawn, [...drawn])).toBe(3); // Nothing changed.
    expect(firstChange(drawn, [bar(0), bar(5), bar(10, 2)])).toBeNull(); // Not the same bars.
    expect(firstChange(drawn, [...drawn.slice(0, 2), bar(10, 2)])).toBe(2);
    expect(firstChange(drawn, [...drawn, bar(15)])).toBe(3);
    expect(firstChange(drawn, [bar(-5), ...drawn])).toBeNull();
    expect(firstChange(drawn, drawn.slice(0, 2))).toBeNull();
    expect(firstChange([], drawn)).toBeNull();
  });

  it("updates the forming bar and appends without setting the data again", () => {
    const { target, taken } = fakeChart(NEWEST_IN_VIEW);
    const drawing = new BarDrawing();
    expect(drawing.draw(target, "ACME|5", drawn)).toBe(true);
    expect(taken()).toEqual(["candles set 3", "volume set 3"]);
    expect(drawing.draw(target, "ACME|5", [...drawn.slice(0, 2), bar(10, 2), bar(15)])).toBe(false);
    expect(taken()).toEqual([
      "candles update 10",
      "volume update 10",
      "candles update 15",
      "volume update 15",
    ]);
    expect(drawing.draw(target, "NOVA|5", drawn)).toBe(true); // Another series.
    expect(taken()).toEqual(["candles set 3", "volume set 3"]);
  });

  it("keeps a view of older bars in place when bars arrive on both sides", () => {
    const { target, taken } = fakeChart(-1);
    const drawing = new BarDrawing();
    drawing.draw(target, "ACME|5", drawn);
    taken();
    drawing.draw(target, "ACME|5", [bar(-10), bar(-5), ...drawn, bar(15)]);
    expect(taken()).toEqual(["candles set 6", "volume set 6", "scroll -2"]);
    drawing.draw(target, "ACME|5", [bar(-15), bar(-10), bar(-5), ...drawn, bar(15)]);
    expect(taken()).toEqual(["candles set 7", "volume set 7"]); // Older ones only.
  });
});

describe("stackLabels", () => {
  const box = (x: number) => ({ x, width: 60 });

  it("puts a label in the first row with room for it", () => {
    const placed = stackLabels([box(10), box(40), box(100), box(101)], 400);
    expect(placed.map((label) => label?.row)).toEqual([0, 1, 0, 2]);
    expect(placed.map((label) => label?.left)).toEqual([10, 40, 100, 101]);
  });

  it("keeps labels inside the chart, and drops those out of view", () => {
    expect(stackLabels([box(-5), box(390), box(401)], 400)).toEqual([
      null,
      { left: 340, width: 60, row: 0 },
      null,
    ]);
  });

  it("uses three rows at most", () => {
    const rows = stackLabels(
      Array.from({ length: 6 }, (_, index) => box(index)),
      400,
    );
    expect(Math.max(...rows.map((label) => label?.row ?? 0))).toBe(2);
  });
});
