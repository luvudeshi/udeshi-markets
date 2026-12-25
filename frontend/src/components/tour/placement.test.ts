import { describe, expect, it } from "vitest";

import { place, type Box } from "./placement";

const CARD = { width: 320, height: 200 };
const overlaps = (panel: Box, { left, top }: { left: number; top: number }, card = CARD) =>
  left < panel.left + panel.width &&
  left + card.width > panel.left &&
  top < panel.top + panel.height &&
  top + card.height > panel.top;

describe("the tour's card", () => {
  it("stands beside the panel on a desktop, whichever side has room", () => {
    const screen = { width: 1440, height: 900 };
    for (const panel of [
      { left: 0, top: 44, width: 272, height: 480 },
      { left: 1120, top: 44, width: 320, height: 480 },
      { left: 272, top: 570, width: 848, height: 330 },
    ]) {
      expect(overlaps(panel, place(panel, CARD, screen).card)).toBe(false);
    }
  });

  it("stays on the screen, and off the panel's middle, on a phone", () => {
    const screen = { width: 375, height: 667 };
    const card = { width: 351, height: 190 };
    for (const panel of [
      { left: 0, top: 108, width: 375, height: 270 },
      { left: 0, top: 420, width: 375, height: 247 },
      { left: 0, top: 52, width: 375, height: 615 },
    ]) {
      const { left, top } = place(panel, card, screen).card;
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + card.width).toBeLessThanOrEqual(375);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top + card.height).toBeLessThanOrEqual(667);
      const middle = panel.top + panel.height / 2;
      expect(top > middle || top + card.height < middle).toBe(true);
    }
  });
});
