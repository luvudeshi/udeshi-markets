import { describe, expect, it } from "vitest";

import { placeUrl, readPlace } from "./place";

describe("the place in the address", () => {
  it("survives the round trip", () => {
    const place = { simulation: "a1b2", symbol: "A&B" };
    expect(readPlace(placeUrl(place).slice(1))).toEqual(place);
    expect(placeUrl({ simulation: "a1b2", symbol: null })).toBe("/?sim=a1b2");
    expect(placeUrl({ simulation: null, symbol: "ACME" })).toBe("/");
  });

  it("ignores what cannot be an id", () => {
    for (const id of ["", "../experiments", "a b", "x".repeat(65)]) {
      expect(readPlace(`?sim=${encodeURIComponent(id)}`).simulation).toBeNull();
    }
    expect(readPlace("?symbol=")).toEqual({ simulation: null, symbol: null });
  });
});
