import { describe, expect, it } from "vitest";

import { chartInterval, defaultInterval, intervalLabel, intervalOptions } from "./intervals";

describe("intervals", () => {
  it("offers the bar interval and the standard intervals that are whole multiples of it", () => {
    expect(intervalOptions(1)).toEqual([1, 5, 15, 60, 300]);
    expect(intervalOptions(5)).toEqual([5, 15, 60, 300]);
    expect(intervalOptions(0.25)).toEqual([0.25, 1, 5, 15, 60, 300]);
    expect(intervalOptions(0.1)).toEqual([0.1, 1, 5, 15, 60, 300]); // 0.1 is not exact in binary.
    expect(intervalOptions(7)).toEqual([7]); // Nothing standard divides by 7 s.
    expect(intervalOptions(120)).toEqual([120]);
    expect(intervalOptions(0)).toEqual([]);
  });

  it("starts at five seconds when it can, else at the simulation's own interval", () => {
    expect(defaultInterval([0.25, 1, 5])).toBe(5);
    expect(defaultInterval([10, 60, 300])).toBe(10);
    expect(defaultInterval([])).toBeNull();
  });

  it("shows the chosen interval only where the simulation offers it", () => {
    expect(chartInterval(null, 15)).toBeNull();
    expect(chartInterval(1, null)).toBe(5);
    expect(chartInterval(1, 15)).toBe(15);
    expect(chartInterval(1, 0.25)).toBe(5);
    expect(chartInterval(10, 15)).toBe(10);
  });

  it("labels intervals", () => {
    expect([0.25, 1, 15, 60, 300, 7200].map(intervalLabel)).toEqual([
      "250ms",
      "1s",
      "15s",
      "1m",
      "5m",
      "2h",
    ]);
  });
});
