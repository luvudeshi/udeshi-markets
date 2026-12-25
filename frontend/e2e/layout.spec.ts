/**
 * The shell on every size of screen: nothing cut off or unreachable, a keyboard that can work
 * it, focus that returns, and no accessibility violations axe can find.
 */
import { expect, test, type Page } from "@playwright/test";

import { API_URL } from "../playwright.config";
import {
  createSimulation,
  lifecycle,
  openMenu,
  SMALL_MARKET,
  step,
  steppedMarket,
  latestMarket,
} from "./api";

const AXE = "node_modules/axe-core/axe.min.js";

async function openTerminal(page: Page) {
  await page.goto(latestMarket());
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

/** One finger, moved step by step: on Linux, Chromium's own synthetic scroll gesture (CDP's
 * synthesizeScrollGesture) goes down and up without ever moving. */
async function touch(page: Page) {
  const session = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y }],
    });
  return {
    async swipeUp(x: number, y: number) {
      await send("touchStart", x, y);
      for (let moved = 10; moved <= 90; moved += 10) await send("touchMove", x, y - moved);
      await send("touchEnd");
    },
    async hold(x: number, y: number) {
      await send("touchStart", x, y);
      await page.waitForTimeout(400);
      await send("touchEnd");
    },
  };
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
      Portfolio: page.getByTestId("portfolio"),
      Agents: page.getByTestId("leaderboard"),
      Analytics: page.getByTestId("analytics-charts"),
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

  test("a short screen scrolls from wherever the finger is", async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 553 }); // An iPhone SE, in Safari.
    await steppedMarket(request, 8_000);
    await openTerminal(page);
    await expect(page.getByTestId("book-bid-row").first()).toBeAttached();
    const main = page.locator("main");
    const finger = await touch(page);
    for (const id of ["chart", "orderbook"]) {
      await main.evaluate((element) => (element.scrollTop = 0));
      const box = (await page.getByTestId(id).boundingBox())!;
      await finger.swipeUp(150, box.y + (id === "chart" ? box.height / 2 : 30));
      await expect.poll(() => main.evaluate((element) => element.scrollTop), id).toBeGreaterThan(0);
    }
  });

  test("a finger that rested on the chart can still scroll the page", async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 553 });
    await steppedMarket(request, 8_000);
    await openTerminal(page);
    await expect(page.getByTestId("book-bid-row").first()).toBeAttached();
    const finger = await touch(page);
    const box = (await page.getByTestId("chart").boundingBox())!;
    const y = box.y + box.height / 2;
    await finger.hold(150, y); // Long enough for the chart's crosshair to follow it.
    await finger.swipeUp(150, y);
    await expect
      .poll(() => page.locator("main").evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
  });

  test("the start screen fits, with finger-sized ways in", async ({ page, request }) => {
    await createSimulation(request, { ...SMALL_MARKET, speed: 1 });
    await lifecycle(request, new URL(latestMarket(), API_URL).searchParams.get("sim")!, "start");
    await page.goto("/");
    await expect(page.getByTestId("quick-start")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("preset").first()).toBeVisible();
    await expect(page.getByTestId("running-market").first()).toBeVisible();
    expect(await smallTargets(page, 44)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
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

test.describe("on a tablet", () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true });

  test("the bar fits with finger-sized controls", async ({ page, request }) => {
    await steppedMarket(request, 8_000);
    await openTerminal(page);
    expect(await smallTargets(page, 44)).toEqual([]);
    // A phone or tablet widens the page to hold what sticks out, and then pans it.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(768);
    await expect(page.getByTestId("sim-menu")).toBeInViewport({ ratio: 1 });
    // With the stream lost, the bar has a warning to hold as well.
    await page.evaluate(() => {
      document.querySelector("[data-testid=connection]")!.className =
        "flex shrink-0 items-center gap-1.5";
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(768);
  });
});

test.describe("on a tablet held sideways", () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });

  test("the bar fits, with the speed in the menu", async ({ page, request }) => {
    await steppedMarket(request, 8_000);
    await openTerminal(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
    await expect(page.getByTestId("sim-menu")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("sim-speed")).toBeHidden();
    await openMenu(page);
    await expect(page.getByTestId("sim-speed")).toBeInViewport({ ratio: 1 });
  });
});

for (const width of [1024, 1280]) {
  test(`the bar fits at ${width} px while the stream is not live`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 768 });
    await steppedMarket(request, 8_000);
    await page.routeWebSocket(/\/stream/, (socket) => socket.close({ code: 1011 }));
    await page.goto(latestMarket());
    await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "reconnecting");
    await expect(page.getByTestId("sim-menu")).toBeInViewport({ ratio: 1 });
  });
}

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
  await page.routeWebSocket(/\/stream/, async (socket) => {
    await answered;
    socket.connectToServer();
  });
  await page.goto(latestMarket());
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
  await expect(page.locator("[data-testid=skeleton]:visible")).toHaveCount(0);
  expect(await places()).toEqual(before);
});

test("arrow keys move inside a group, and Enter acts", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  const intervals = page.getByRole("radiogroup", { name: "Chart interval" });
  await intervals.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowRight");
  const next = intervals.getByRole("radio", { name: "15s" }); // After the default, 5 s.
  await expect(next).toBeFocused();
  await expect(next).toHaveAttribute("aria-checked", "false"); // Moving is not choosing.
  await page.keyboard.press("Enter");
  await expect(next).toHaveAttribute("aria-checked", "true");

  // Tabs switch as the focus moves.
  await page.getByRole("tab", { name: "Trade tape" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("order-ticket")).toBeVisible();

  // Every table is one Tab stop.
  await expect(page.locator('[data-testid="leaderboard-row"][tabindex="0"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="market-row"][tabindex="0"]')).toHaveCount(1);
});

test("a row reached with the arrow keys is not under the table's header", async ({
  page,
  request,
}) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  await page.setViewportSize({ width: 1280, height: 600 });
  const rows = page.getByTestId("leaderboard-row");
  await rows.first().focus();
  await page.keyboard.press("End");
  await expect(rows.last()).toBeFocused();
  for (let i = 0; i < 8; i += 1) await page.keyboard.press("ArrowUp");
  const [row, header] = await page.evaluate(() => [
    document.activeElement!.getBoundingClientRect().top,
    document.querySelector("[data-testid=leaderboard] th")!.getBoundingClientRect().bottom,
  ]);
  expect(row).toBeGreaterThanOrEqual(header! - 1);
});

test("stepping with the keyboard keeps the focus on the button", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  // Slow enough for the browser to take the focus from a button disabled meanwhile.
  let steps = 0;
  await page.route("**/step", async (route) => {
    steps += 1;
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  const button = page.getByTestId("sim-step");
  await expect(button).toBeEnabled();
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Enter"); // Ignored: one at a time.
  await expect(button).toHaveAttribute("aria-disabled", "false");
  await expect(button).toBeFocused();
  expect(steps).toBe(1);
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
  // Nor does a window dragged to a large monitor, where the tape has its own column, lose it.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(page.getByTestId("trade-tape")).toBeVisible();
  await expect(page.getByTestId("order-ticket").getByLabel("Price")).toHaveValue("98.5");
});

test("the book shows whole rows only", async ({ page, request }) => {
  await steppedMarket(request, 8_000, { ...SMALL_MARKET, agents: { market_makers: 15 } });
  await openTerminal(page);
  await expect(page.getByTestId("book-ask-row").first()).toBeAttached();
  await expect(page.getByTestId("book-bid-row").first()).toBeAttached();
  for (const height of [700, 733, 761]) {
    await page.setViewportSize({ width: 1280, height });
    const shown = await page.evaluate(() =>
      ["Asks", "Bids"].map((side) => {
        const box = document.querySelector(`[aria-label="${side}"]`)!;
        const visible = box.firstElementChild!.getBoundingClientRect().height;
        const row = box.querySelector("[data-price]")!.getBoundingClientRect().height;
        return { cut: Math.abs(visible / row - Math.round(visible / row)) > 0.05, visible };
      }),
    );
    for (const side of shown) {
      expect(side.cut).toBe(false);
      expect(side.visible).toBeGreaterThan(0);
    }
  }
});

test("a flash never contradicts the arrow beside it", async ({ page, request }) => {
  await page.addInitScript(() => {
    const seen = window as unknown as { colors: string[] };
    seen.colors = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if ((this as HTMLElement).dataset.testid === "book-mid") {
        seen.colors.push(String((frames as Keyframe[])[0]!.backgroundColor));
      }
      return animate.call(this, frames, options);
    };
  });
  const simulation = await steppedMarket(request, 8_000);
  await openTerminal(page);
  const mid = page.getByTestId("book-mid");
  await expect(mid).toBeVisible();
  for (let burst = 0; burst < 6; burst += 1) {
    // Several moves within one flash's quarter of a second.
    for (let i = 0; i < 4; i += 1) await step(request, simulation.id, 60);
    await page.waitForTimeout(600);
    const [flash, arrow] = await page.evaluate(() => [
      (window as unknown as { colors: string[] }).colors.at(-1),
      document.querySelector("[data-testid=book-mid] + svg")!.getAttribute("class"),
    ]);
    if (flash === undefined) continue; // The mid has not moved yet.
    expect(arrow, `burst ${burst}`).toContain(flash.includes("47 185 138") ? "text-bid" : "ask");
  }
  expect(
    await page.evaluate(() => (window as unknown as { colors: string[] }).colors.length),
  ).toBeGreaterThan(2);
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

test("news is marked as it arrives, once", async ({ page, request }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.addInitScript(() => {
    const counted = window as unknown as { arrivals: number };
    counted.arrivals = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if ((this as HTMLElement).dataset.testid === "news-item") counted.arrivals += 1;
      return animate.apply(this, args);
    };
  });
  const arrivals = () => page.evaluate(() => (window as unknown as { arrivals: number }).arrivals);
  const simulation = await steppedMarket(request, 4_000, {
    ...SMALL_MARKET,
    market: { news_per_hour: 120 },
  });
  await openTerminal(page);
  await page.getByRole("tab", { name: "News" }).click();
  await expect(page.getByTestId("news-item").first()).toBeVisible();
  const before = await page.getByTestId("news-item").count();
  expect(await arrivals()).toBe(0); // It was there already.
  await step(request, simulation.id, 4_000);
  await expect.poll(arrivals).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  const marked = await arrivals();
  expect(marked).toBe((await page.getByTestId("news-item").count()) - before);

  await page.getByRole("tab", { name: "Markets" }).click();
  await expect(page.getByTestId("news")).toBeHidden();
  await page.getByRole("tab", { name: "News" }).click();
  await expect(page.getByTestId("news-item").first()).toBeVisible();
  expect(await arrivals()).toBe(marked);
  // Nothing in CSS replays either.
  expect(
    await page
      .getByTestId("news-item")
      .evaluateAll((items) =>
        items.filter((item) => getComputedStyle(item).animationName !== "none"),
      )
      .then((animated) => animated.length),
  ).toBe(0);
});

test("a finished run says so, with its result", async ({ page, request }) => {
  const simulation = await createSimulation(request, { ...SMALL_MARKET, duration_seconds: 30 });
  await lifecycle(request, simulation.id, "start");
  await lifecycle(request, simulation.id, "pause");
  await step(request, simulation.id, 20_000);
  await openTerminal(page);
  const card = page.getByTestId("ended");
  await expect(card).toContainText("The market has closed");
  await expect(card).toContainText("Best trader:");
  await page.keyboard.press("Escape"); // Put away, the panels are there to be read.
  await expect(card).toBeHidden();
  const banner = page.getByTestId("session-banner");
  await expect(banner).toContainText("Closed at 00:00:30");
  await expect(banner).toContainText("trades");
  await expect(banner).toContainText("Best:");
  await expect(page.getByTestId("sim-reset")).toBeVisible(); // The bar's main action now.
});

test("a viewer the server refuses is told why, and can try again", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  const reason = "too many viewers of this simulation";
  let full = true;
  await page.routeWebSocket(/\/stream/, (socket) => {
    if (full) void socket.close({ code: 4429, reason });
    else socket.connectToServer();
  });
  await page.goto(latestMarket());
  const banner = page.getByTestId("closed-banner");
  await expect(banner).toContainText(reason);
  full = false;
  await banner.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await expect(banner).toBeHidden();
});

test("a simulation deleted by somebody else says so, and cannot be controlled", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, 8_000);
  await openTerminal(page);
  await expect(page.getByTestId("sim-resume")).toBeEnabled();
  await request.delete(`${API_URL}/api/simulations/${simulation.id}`);
  await expect(page.getByTestId("gone")).toContainText("This market is gone");
  await expect(page.getByTestId("sim-resume")).toHaveCount(0);
  await expect(page.getByTestId("sim-start")).toBeDisabled();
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

test("a toast shows above the open menu", async ({ page, request }) => {
  const simulation = await steppedMarket(request, 8_000);
  await openTerminal(page);
  await page.route(`**/api/simulations/${simulation.id}`, (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "invalid_state", message: "not now" } }),
        })
      : route.continue(),
  );
  await openMenu(page);
  await page.getByTestId("sim-delete").click();
  await page.getByTestId("sim-delete").click();
  const toast = page.getByTestId("toast");
  await expect(toast).toBeVisible();
  await expect(page.getByTestId("sim-picker")).toBeVisible(); // The menu is still open.
  expect(
    await toast.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }),
  ).toBe(true);
});

test("the pages pass axe's WCAG A and AA rules", async ({ page, request }) => {
  await steppedMarket(request, 8_000, { ...SMALL_MARKET, market: { news_per_hour: 120 } });
  await openTerminal(page);
  await expect(page.getByTestId("news-item").first()).toBeVisible();
  await page.waitForTimeout(500); // Rows fade in: measure them at full strength.
  expect(await violations(page)).toEqual([]);
  await page.getByRole("tab", { name: "Order entry" }).click();
  expect(await violations(page)).toEqual([]);
  await page.getByRole("radio", { name: "Sell" }).click(); // There are bids, and no asks.
  await page.getByTestId("ticket-submit").click();
  await expect(page.getByTestId("ticket-result")).toBeVisible();
  await page.getByTestId("ticket-submit").hover();
  await page.waitForTimeout(500);
  expect(await violations(page)).toEqual([]);
  await page.getByTestId("one-click").first().click();
  await page.waitForTimeout(500);
  expect(await violations(page)).toEqual([]);
  await page.getByRole("tab", { name: "Portfolio" }).click();
  await expect(page.getByTestId("portfolio-fill").first()).toBeVisible();
  await page.waitForTimeout(500);
  expect(await violations(page)).toEqual([]);
  await page.getByRole("tab", { name: "Move the market" }).click();
  await page.getByTestId("event-submit").click();
  await expect(page.getByTestId("event-card")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await violations(page)).toEqual([]);
  for (const [key, id] of [
    ["ControlOrMeta+k", "command-palette"],
    ["?", "shortcut-sheet"],
  ] as const) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(key);
    await expect(page.getByTestId(id)).toBeVisible();
    expect(await violations(page), id).toEqual([]);
    await page.keyboard.press("Escape");
  }
  await page.getByRole("tab", { name: "Analytics" }).click();
  await expect(page.getByTestId("pnl-label").first()).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await page.goto("/experiments");
  await expect(page.getByTestId("question").first()).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await page.getByRole("tab", { name: "Design your own" }).click();
  await expect(page.getByTestId("experiment-form")).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await page.goto("/");
  await expect(page.getByTestId("preset").first()).toBeVisible();
  await page.waitForTimeout(1_000); // The drawing grows in.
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
