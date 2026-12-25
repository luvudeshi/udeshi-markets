import { describe, expect, it } from "vitest";

import type { LevelOut } from "@/lib/types";

import { holdLevels, neighbour, type Place } from "./holding";

const level = (price_ticks: number, quantity: number): LevelOut => ({
  price: price_ticks / 100,
  price_ticks,
  quantity,
  orders: 1,
  cumulative_quantity: quantity,
});

describe("holdLevels", () => {
  it("keeps every row's price, with what is there now", () => {
    const held = [level(101, 5), level(102, 6), level(103, 7)];
    const now = [level(100, 1), level(101, 9), level(103, 7)]; // A better one; 102 is gone.
    const rows = holdLevels(held, now);
    expect(rows.map((row) => row.price_ticks)).toEqual([101, 102, 103]);
    expect(rows.map((row) => (row.gone ? null : row.quantity))).toEqual([9, null, 7]);
  });
});

describe("neighbour", () => {
  const at = (x: number, y: number, seen = true): Place => ({ x, y, seen });

  it("walks through stacked sides in the order they are seen", () => {
    // Asks, best first (nearest the middle), then bids.
    const places = [at(0, 30), at(0, 20), at(0, 10, false), at(0, 60), at(0, 70)];
    expect(neighbour("ArrowUp", places, 0)).toBe(1);
    expect(neighbour("ArrowUp", places, 1)).toBeNull(); // The next is cut off.
    expect(neighbour("ArrowDown", places, 0)).toBe(3);
    expect(neighbour("ArrowDown", places, 4)).toBeNull();
    expect(neighbour("ArrowRight", places, 0)).toBeNull();
  });

  it("walks along each of two sides next to each other, and across", () => {
    const places = [at(100, 10), at(100, 50), at(0, 10), at(0, 50)];
    expect(neighbour("ArrowDown", places, 0)).toBe(1);
    expect(neighbour("ArrowLeft", places, 1)).toBe(3);
    expect(neighbour("ArrowRight", places, 2)).toBe(0);
    expect(neighbour("ArrowUp", places, 0)).toBeNull();
    expect(neighbour("a", places, 0)).toBeNull();
  });
});
