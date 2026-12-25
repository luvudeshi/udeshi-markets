import { describe, expect, it } from "vitest";

import { closeAxis } from "@/components/ui/scale";
import type { TimeseriesOut } from "@/lib/types";

import {
  areaPath,
  continues,
  extended,
  linePath,
  nearest,
  nextAfter,
  spreadLabels,
  timeTicks,
} from "./series";
import { imbalanceSentence, pnlSentence, premiumSentence, spreadSentence } from "./words";

function series(times: number[], kept: number | null, over: Partial<TimeseriesOut> = {}) {
  return {
    run: 0,
    interval_seconds: 2,
    kept_seconds: kept,
    times,
    markets: [
      {
        symbol: "ACME",
        mid: times,
        fundamental: times,
        premium_percent: times,
        spread_bps: times,
        bid_depth: times,
        ask_depth: times,
        imbalance: times,
        volatility_per_hour: times,
      },
    ],
    strategies: [{ strategy: "random", agents: 2, average_pnl: times, total_pnl: times }],
    ...over,
  } satisfies TimeseriesOut;
}

describe("following a series", () => {
  it("adds the later points in place of the newest sample, which did not stay", () => {
    const held = series([0, 2, 4, 5], 4);
    expect(nextAfter(held)).toBe(4);
    const next = extended(held, series([6, 8, 9], 8));
    expect(next.times).toEqual([0, 2, 4, 6, 8, 9]);
    expect(next.markets[0]?.volatility_per_hour).toEqual(next.times);
    expect(next.strategies[0]?.total_pnl).toEqual(next.times);
    expect(nextAfter(next)).toBe(8);
  });

  it("keeps what it holds, and its identity, when nothing is new", () => {
    const held = series([0, 2, 4], 4);
    expect(extended(held, series([], 4))).toBe(held);
  });

  it("starts over after a reset, or when the points stand further apart", () => {
    const held = series([0, 2], 2);
    expect(continues(held, series([4], 4))).toBe(true);
    expect(continues(held, series([4], 4, { run: 1 }))).toBe(false);
    expect(continues(held, series([4], 4, { interval_seconds: 4 }))).toBe(false);
  });
});

describe("chart geometry", () => {
  const scale = { x: (t: number) => t * 10, y: (v: number) => 100 - v };

  it("breaks a line where there is no value, and shows a lone point", () => {
    expect(linePath([0, 1, 2, 3, 4], [1, 2, null, 5, null], scale)).toBe(
      "M0.0,99.0L10.0,98.0M30.0,95.0L30.0,95.0",
    );
  });

  it("closes the area of each unbroken stretch on the base", () => {
    expect(areaPath([0, 1, 2, 3], [1, 2, null, 5], scale, 0)).toBe(
      "M0.0,100.0L0.0,99.0L10.0,98.0L10.0,100.0ZM30.0,100.0L30.0,95.0L30.0,100.0Z",
    );
  });

  it("finds the nearest time", () => {
    const times = [0, 10, 20];
    expect([-5, 4, 6, 14, 99].map((t) => nearest(times, t))).toEqual([0, 0, 1, 1, 2]);
    expect(nearest([], 3)).toBe(-1);
  });

  it("puts round times on the axis, no more than fit", () => {
    expect(timeTicks(0, 1800, 4)).toEqual([0, 600, 1200, 1800]);
    expect(timeTicks(3, 47, 5)).toEqual([10, 20, 30, 40]);
  });

  it("moves labels apart as little as needed, in order and inside the chart", () => {
    expect(spreadLabels([10, 60, 30], 15, 0, 100)).toEqual([10, 60, 30]);
    expect(spreadLabels([50, 50, 50], 10, 0, 100)).toEqual([40, 50, 60]);
    const placed = spreadLabels([98, 97, 99, 20], 12, 0, 100);
    expect(placed).toEqual([88, 76, 100, 20]);
    expect(spreadLabels([], 10, 0, 100)).toEqual([]);
  });
});

describe("an axis that fits closely", () => {
  it("leaves little room around the line, and keeps two round ticks inside", () => {
    for (const [min, max] of [
      [95.1, 105.7],
      [99.98, 100.03],
      [18.24, 18.96],
      [0.4, 260],
    ] as const) {
      const { low, high, ticks } = closeAxis(min, max, 2);
      expect(high - low).toBeLessThan((max - min) * 1.2);
      expect(low).toBeLessThan(min);
      expect(high).toBeGreaterThan(max);
      expect(ticks.length).toBeGreaterThanOrEqual(2);
      expect(ticks.length).toBeLessThanOrEqual(5);
      expect(ticks.every((tick) => tick >= low && tick <= high)).toBe(true);
    }
    expect(closeAxis(5, 5).ticks.length).toBeGreaterThan(1);
    expect(closeAxis(Infinity, -Infinity).ticks).toEqual([0, 0.5, 1]);
  });
});

describe("the sentences", () => {
  it("say who wins and who pays", () => {
    const text = pnlSentence([
      { strategy: "market_maker", pnl: -50 },
      { strategy: "fundamental", pnl: 80 },
      { strategy: "random", pnl: -10 },
    ]);
    expect(text).toContain("Fundamental traders lead, market makers trail.");
    expect(pnlSentence([{ strategy: "random", pnl: 0 }])).toContain("Nobody");
    const hand = [
      { strategy: "manual", pnl: 2 },
      { strategy: "random", pnl: -2 },
    ] as const;
    expect(pnlSentence(hand)).toMatch(/^You lead, random traders trail/);
    expect(pnlSentence(hand, true)).toMatch(/^The owner's own trades lead/);
    expect(
      pnlSentence([
        { strategy: "random", pnl: -5 },
        { strategy: "pairs", pnl: -1 },
      ]),
    ).toContain("Every group is behind, random traders the most.");
    // Someone who has not lost anything is not behind.
    expect(
      pnlSentence([
        { strategy: "random", pnl: -5 },
        { strategy: "pairs", pnl: 0 },
      ]),
    ).toContain("Random traders trail, and nobody here is ahead.");
  });

  it("follow the sign, and say when there is nothing to say", () => {
    expect(premiumSentence(0.8)).toContain("above");
    expect(premiumSentence(-0.8)).toContain("below");
    expect(premiumSentence(3, false)).toContain("no trader here estimates");
    expect(premiumSentence(0.1)).toContain("close");
    expect(premiumSentence(null)).toContain("no midprice");
    expect(imbalanceSentence(0.5)).toContain("bought than sold");
    expect(imbalanceSentence(-0.5)).toContain("sold than bought");
    expect(imbalanceSentence(0)).toContain("about as many");
    expect(spreadSentence(null)).toContain("no spread");
  });
});
