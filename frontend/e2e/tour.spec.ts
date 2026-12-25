import { expect, test, type Page } from "@playwright/test";

import { latestMarket, openMenu, steppedMarket } from "./api";

const PANELS = ["orderbook", "chart", "news", "executions", "leaderboard"];

/** The card is wholly on screen, and the spot is on the step's panel. */
async function expectStep(page: Page, index: number) {
  const card = page.getByTestId("tour");
  await expect(card).toHaveAttribute("aria-label", `Tour, step ${index + 1} of 5`);
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId(PANELS[index]!)).toBeInViewport();
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const box = (selector: string) =>
          document.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect;
        const panel = document.querySelector(`[data-testid=${id}]`)!.closest("section")!;
        const [spot, target] = [box("[data-testid=tour-spot]"), panel.getBoundingClientRect()];
        return Math.abs(spot.top - target.top) + Math.abs(spot.height - target.height);
      }, PANELS[index]!),
    )
    .toBeLessThan(2);
}

test("the tour is offered once, and can be walked with the keyboard", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("quick-start").click();
  const offer = page.getByTestId("tour-offer");
  await expect(offer).toBeVisible();
  await page.getByTestId("tour-begin").click();
  await expect(offer).toBeHidden();
  await expect(page.getByTestId("tour-next")).toBeFocused();
  for (let index = 0; index < 5; index += 1) {
    await expectStep(page, index);
    // What can be done by hand is pointed out where it is.
    if (index === 0) await expect(page.getByTestId("tour")).toContainText("Press a price");
    if (index === 2) await expect(page.getByTestId("tour")).toContainText("Move the market");
    await page.keyboard.press("Enter");
  }
  await expect(page.getByTestId("tour")).toBeHidden();

  await page.reload();
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await page.waitForTimeout(7_000);
  await expect(offer).toHaveCount(0);

  await openMenu(page);
  await page.getByTestId("start-tour").click();
  await page.keyboard.press("ArrowRight");
  await expectStep(page, 1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("tour")).toBeHidden();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });

  test("each step brings its panel forward and stands clear of it", async ({ page, request }) => {
    await steppedMarket(request, 8_000);
    await page.goto(latestMarket());
    await openMenu(page);
    await page.getByTestId("start-tour").tap();
    for (let index = 0; index < 5; index += 1) {
      await expectStep(page, index);
      const button = (await page.getByTestId("tour-next").boundingBox())!;
      expect(button.height).toBeGreaterThanOrEqual(44);
      await page.getByTestId("tour-next").tap();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  });
});

test("the tour is not offered to somebody in the middle of something", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("quick-start").click();
  await expect(page.getByTestId("stage")).toHaveCount(0);
  for (let second = 0; second < 8; second += 1) {
    await page.keyboard.press(second % 2 === 0 ? "2" : "1");
    await page.waitForTimeout(1_000);
  }
  await expect(page.getByTestId("tour-offer")).toHaveCount(0);
  await expect(page.getByTestId("tour-offer")).toBeVisible();
  // A market that stands still is no time for it.
  await page.getByTestId("sim-pause").click();
  await expect(page.getByTestId("tour-offer")).toHaveCount(0);
});
