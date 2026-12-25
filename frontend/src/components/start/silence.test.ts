import { afterEach, expect, it, vi } from "vitest";

import { heard, silentSince } from "./silence";

afterEach(() => vi.restoreAllMocks());

it("counts one silence once, wherever it is shown, and the next one afresh", () => {
  const now = vi.spyOn(performance, "now");
  now.mockReturnValue(1_300);
  expect(silentSince()).toBe(0); // The page asked when it was opened.
  now.mockReturnValue(20_000);
  expect(silentSince()).toBe(0);
  heard();
  now.mockReturnValue(60_000);
  expect(silentSince()).toBe(60_000);
  now.mockReturnValue(70_000);
  expect(silentSince()).toBe(60_000);
});
