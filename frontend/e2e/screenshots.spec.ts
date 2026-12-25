/**
 * Regenerates the documentation's screenshots (docs/images/), and the site's link preview and
 * touch icon (src/app/). Skipped unless SCREENSHOTS=1:
 *   SCREENSHOTS=1 npx playwright test e2e/screenshots.spec.ts
 */
import { readFileSync } from "node:fs";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import type { ExperimentDetailOut, ExperimentOut } from "../src/lib/types";
import { API_URL } from "../playwright.config";
import { SMALL_MARKET, createSimulation, getJson, lifecycle, latestMarket } from "./api";

test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to regenerate the screenshots");

/** A market of 26 agents with frequent news, run live to about 15 simulated minutes (not
 * stepped, so the analytics are sampled every simulated second and the volatility and Sharpe
 * columns have values), then paused. */
async function liveMarket(page: Page, request: APIRequestContext) {
  const simulation = await createSimulation(request, {
    ...SMALL_MARKET,
    speed: 60,
    agents: {
      random_traders: 10,
      market_makers: 5,
      momentum_traders: 5,
      fundamental_traders: 5,
      pairs_traders: 1,
    },
    market: { news_per_hour: 60 },
  });
  await lifecycle(request, simulation.id, "start");
  await page.goto(latestMarket());
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await page.waitForTimeout(15_000);
  await lifecycle(request, simulation.id, "pause");
  await page.waitForTimeout(6_000); // Let the polled panels catch up with the pause.
}

test("terminal", async ({ page, request }) => {
  await liveMarket(page, request);
  await page.screenshot({ path: "../docs/images/terminal.png" });
});

test.describe("link preview", () => {
  // Rendered at 1280 x 672, saved at the 1200 x 630 the preview tags ask for.
  test.use({ viewport: { width: 1280, height: 672 }, deviceScaleFactor: 0.9375 });

  test("preview image", async ({ page, request }) => {
    await liveMarket(page, request);
    await page.getByRole("radio", { name: "15s", exact: true }).click();
    await page.waitForTimeout(1_000);
    await page.screenshot({ path: "src/app/opengraph-image.png" });
  });
});

test("touch icon", async ({ page }) => {
  await page.setViewportSize({ width: 180, height: 180 });
  // iOS rounds the corners itself.
  const icon = readFileSync("src/app/icon.svg", "utf8").replace(' rx="5"', "");
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${icon}`);
  await page.screenshot({ path: "src/app/apple-icon.png" });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("terminal on a phone", async ({ page, request }) => {
    await liveMarket(page, request);
    await page.screenshot({ path: "../docs/images/terminal-phone.png" });
  });
});

test("experiments", async ({ page, request }) => {
  test.setTimeout(300_000);
  const response = await request.post(`${API_URL}/api/experiments`, {
    data: {
      name: "market makers vs spread",
      runs: 8,
      duration_seconds: 120,
      sweep: { "population.market_makers": [1, 3, 6, 10] },
    },
  });
  expect(response.ok()).toBe(true);
  const { id } = (await response.json()) as ExperimentOut;
  await expect
    .poll(
      async () => (await getJson<ExperimentDetailOut>(request, `/api/experiments/${id}`)).status,
      {
        timeout: 240_000,
      },
    )
    .toBe("completed");
  await page.goto("/experiments");
  await page
    .getByTestId("experiment-row")
    .filter({ hasText: "market makers vs spread" })
    .first()
    .click();
  await page.waitForTimeout(1_000);
  await page.screenshot({ path: "../docs/images/experiments.png" });
});
