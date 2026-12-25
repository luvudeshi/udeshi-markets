/**
 * The shell on every size of screen: nothing cut off or unreachable, a keyboard that can work
 * it, focus that returns, and no accessibility violations axe can find.
 */
import { expect, test, type Page } from "@playwright/test";

import { createSimulation, lifecycle, SMALL_MARKET, step, steppedMarket } from "./api";

const AXE = "node_modules/axe-core/axe.min.js";

async function openTerminal(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
}

/** Elements that are visible and can be pressed, but are smaller than ``size`` px either way. */
function smallTargets(page: Page, size: number) {
  return page.evaluate((least) => {
    const found: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(
      "button, a[href], select, input, [data-roving]",
    )) {
      if (!element.checkVisibility({ visibilityProperty: true })) continue;
      const { width, height } = element.getBoundingClientRect();
      // The chart library's own attribution link is not ours to size.
      if (element.closest("[data-testid=chart]") !== null) continue;
      if (Math.min(width, height) < least - 0.5) {
        found.push(`${element.textContent?.slice(0, 20)} ${width}x${height}`);
      }
    }
    return found;
  }, size);
}

async function violations(page: Page) {
  await page.addScriptTag({ path: AXE });
  return page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: {
        run(options: object): Promise<{
          violations: { id: string; nodes: { target: unknown; failureSummary?: string }[] }[];
        }>;
      };
    };
    const result = await axe.run({ runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return result.violations.map(
      ({ id, nodes }) => `${id} x${nodes.length}: ${nodes[0]?.target} ${nodes[0]?.failureSummary}`,
    );
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("everything is on one screen, one panel at a time", async ({ page, request }) => {
    await steppedMarket(request, 8_000);
    await openTerminal(page);
    const tabs = page.getByTestId("page-tabs");
    const panels = {
      Book: page.getByTestId("orderbook"),
      Tape: page.getByTestId("trade-tape"),
      Trade: page.getByTestId("order-ticket"),
      Agents: page.getByTestId("leaderboard"),
      News: page.getByTestId("news"),
    };
    await expect(page.getByTestId("sim-resume")).toBeInViewport();
    await expect(page.getByTestId("sim-clock")).toBeInViewport();
    await expect(page.getByTestId("chart")).toBeInViewport();
    for (const [name, panel] of Object.entries(panels)) {
      await tabs.getByRole("tab", { name }).tap();
      await expect(panel).toBeInViewport();
      for (const [other, hidden] of Object.entries(panels)) {
        if (other !== name) await expect(hidden).toBeHidden();
      }
      expect(await smallTargets(page, 44), name).toEqual([]);
    }
    // Neither the page nor its main area scrolls, in either direction.
    expect(
      await page.evaluate(() =>
        [document.documentElement, document.querySelector("main")!].map((element) => [
          element.scrollWidth - element.clientWidth,
          element.scrollHeight - element.clientHeight,
        ]),
      ),
    ).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });

  test("a chip selects a market, and the menu holds the rest", async ({ page, request }) => {
    const simulation = await steppedMarket(request, 8_000);
    await openTerminal(page);
    await page.locator('[data-testid="symbol-chip"][data-symbol="QUANT"]').tap();
    await expect(page.getByTestId("chart")).toHaveAttribute("data-symbol", "QUANT");

    await page.getByTestId("sim-menu").tap();
    await expect(page.getByTestId("sim-picker")).toHaveValue(simulation.id);
    await expect(page.getByTestId("sim-speed")).toBeInViewport();
    for (const id of ["sim-step", "sim-reset", "sim-stop", "sim-delete"]) {
      await expect(page.getByTestId(id)).toBeInViewport();
    }
    expect(await smallTargets(page, 44)).toEqual([]);
    await page.getByTestId("new-simulation").tap();
    await expect(page.getByTestId("new-simulation-dialog")).toBeVisible();
    await expect(page.getByTestId("sim-picker")).toBeHidden();
  });
});

for (const [width, height] of [
  [768, 1024],
  [1024, 768],
  [1280, 720],
  [1920, 1080],
] as const) {
  test(`the bar and the panels fit at ${width} px`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    await steppedMarket(request, 8_000);
    await openTerminal(page);
    for (const id of ["sim-resume", "sim-step", "sim-clock", "new-simulation", "sim-menu"]) {
      await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
    }
    for (const id of ["chart", "orderbook", "trade-tape", "leaderboard"]) {
      await expect(page.getByTestId(id)).toBeInViewport({ ratio: 0.99 });
    }
    // No panel's table is wider than the panel.
    const cut = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("main table")]
        .filter((table) => table.checkVisibility())
        .filter((table) => table.offsetWidth > table.parentElement!.clientWidth)
        .map((table) => table.getAttribute("aria-label")),
    );
    expect(cut).toEqual([]);
  });
}

test("the top bar does not move while the page loads", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  let release: () => void = () => {};
  const answered = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\//, async (route) => {
    await answered;
    await route.continue();
  });
  await page.goto("/");
  const places = () =>
    page.evaluate(() =>
      ["sim-step", "sim-clock", "sim-state", "sim-speed", "new-simulation", "sim-menu"].map((id) =>
        Math.round(
          document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().left ?? -1,
        ),
      ),
    );
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("skeleton").first()).toBeVisible();
  const before = await places();
  expect(before.every((left) => left > 0)).toBe(true);
  release();
  await expect(page.getByTestId("sim-state")).toHaveText("paused");
  await expect(page.getByTestId("skeleton")).toHaveCount(0);
  expect(await places()).toEqual(before);
});

test("arrow keys move inside a group, and Enter acts", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  const intervals = page.getByRole("radiogroup", { name: "Chart interval" });
  await intervals.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowRight");
  const second = intervals.getByRole("radio").nth(1);
  await expect(second).toBeFocused();
  await expect(second).toHaveAttribute("aria-checked", "false"); // Moving is not choosing.
  await page.keyboard.press("Enter");
  await expect(second).toHaveAttribute("aria-checked", "true");

  // Tabs switch as the focus moves.
  await page.getByRole("tab", { name: "Trade tape" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("order-ticket")).toBeVisible();

  // Every table is one Tab stop.
  await expect(page.locator('[data-testid="leaderboard-row"][tabindex="0"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="market-row"][tabindex="0"]')).toHaveCount(1);
});

test("closing an agent's detail returns the focus to its row", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  const row = page.getByTestId("leaderboard-row").nth(1);
  await page.getByTestId("leaderboard-row").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(row).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("agent-drawer")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("agent-drawer")).toBeHidden();
  await expect(row).toBeFocused();
});

test("the ticket keeps its draft behind the tape", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  await page.getByRole("tab", { name: "Order entry" }).click();
  await page.getByTestId("order-ticket").getByLabel("Price").fill("98.5");
  await page.getByRole("tab", { name: "Trade tape" }).click();
  await expect(page.getByTestId("order-ticket")).toBeHidden();
  await page.getByRole("tab", { name: "Order entry" }).click();
  await expect(page.getByTestId("order-ticket").getByLabel("Price")).toHaveValue("98.5");
});

test("a changed price flashes, unless less motion is asked for", async ({ page, request }) => {
  await page.addInitScript(() => {
    const counted = window as unknown as { flashes: number };
    counted.flashes = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      counted.flashes += 1;
      return animate.apply(this, args);
    };
  });
  const flashes = () => page.evaluate(() => (window as unknown as { flashes: number }).flashes);
  const simulation = await steppedMarket(request, 8_000);
  await openTerminal(page);
  await expect(page.getByTestId("market-row").first()).toBeVisible();
  expect(await flashes()).toBe(0); // Appearing is not changing.
  await step(request, simulation.id, 1_000);
  await expect.poll(flashes).toBeGreaterThan(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const clock = await page.getByTestId("sim-clock").textContent();
  const before = await flashes();
  await step(request, simulation.id, 1_000);
  await expect(page.getByTestId("sim-clock")).not.toHaveText(clock ?? "");
  await page.waitForTimeout(500);
  expect(await flashes()).toBe(before);
});

test("a finished run says so, with its result", async ({ page, request }) => {
  const simulation = await createSimulation(request, { ...SMALL_MARKET, duration_seconds: 30 });
  await lifecycle(request, simulation.id, "start");
  await lifecycle(request, simulation.id, "pause");
  await step(request, simulation.id, 20_000);
  await openTerminal(page);
  const banner = page.getByTestId("session-banner");
  await expect(banner).toContainText("Session closed at 00:00:30");
  await expect(banner).toContainText("trades");
  await expect(banner).toContainText("Best:");
  await expect(page.getByTestId("sim-reset")).toBeVisible(); // The bar's main action now.
});

test("a refused action is reported in a toast that can be dismissed", async ({ page, request }) => {
  const simulation = await steppedMarket(request, 8_000);
  await openTerminal(page);
  await page.route(`**/api/simulations/${simulation.id}/resume`, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "invalid_state", message: "not now" } }),
    }),
  );
  await page.getByTestId("sim-resume").click();
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("not now (invalid_state)");
  await expect(toast).toHaveAttribute("role", "alert");
  await toast.getByRole("button", { name: "Dismiss" }).click();
  await expect(toast).toHaveCount(0);
});

test("the pages pass axe's WCAG A and AA rules", async ({ page, request }) => {
  await steppedMarket(request, 8_000, { ...SMALL_MARKET, market: { news_per_hour: 120 } });
  await openTerminal(page);
  await expect(page.getByTestId("news-item").first()).toBeVisible();
  await page.waitForTimeout(500); // Rows fade in: measure them at full strength.
  expect(await violations(page)).toEqual([]);
  await page.getByRole("tab", { name: "Order entry" }).click();
  expect(await violations(page)).toEqual([]);
  await page.goto("/experiments");
  await expect(page.getByTestId("experiment-form")).toBeVisible();
  expect(await violations(page)).toEqual([]);
});

test("the site has an icon and a link preview", async ({ page, request }) => {
  await page.goto("/experiments");
  await expect(page).toHaveTitle("Experiments · Udeshi Markets");
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
    "content",
    "summary_large_image",
  );
  const paths = [
    await page.locator('link[rel="icon"]').getAttribute("href"),
    await page.locator('link[rel="apple-touch-icon"]').getAttribute("href"),
    await page.locator('meta[property="og:image"]').getAttribute("content"),
  ];
  for (const path of paths) {
    const url = new URL(path ?? "missing", page.url());
    const response = await request.get(`${new URL(page.url()).origin}${url.pathname}`);
    expect(response.status(), String(path)).toBe(200);
    expect(response.headers()["content-type"]).toContain("image/");
  }
});
