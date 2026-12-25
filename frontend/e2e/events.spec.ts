/** Moving the market: what a visitor causes is in the feed, on the chart, in a toast, and then
 * measured. */
import { expect, test, type Page } from "@playwright/test";

import type { EventOut } from "../src/lib/types";
import { fmtPercent } from "../src/lib/format";
import { API_URL } from "../playwright.config";
import { createSimulation, getJson, latestMarket, lifecycle, step, steppedMarket } from "./api";

async function openTerminal(page: Page) {
  await page.goto(latestMarket());
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
}

/** A paused market a few simulated minutes in, with the form open. */
async function openForm(page: Page, request: Parameters<typeof steppedMarket>[0]) {
  const simulation = await steppedMarket(request, 8_000);
  await openTerminal(page);
  await page.getByTestId("news").getByRole("tab", { name: "Move the market" }).click();
  await expect(page.getByTestId("move-market")).toBeVisible();
  return simulation;
}

function kind(page: Page, name: string) {
  return page.getByRole("radiogroup", { name: "Kind of event" }).getByRole("radio", { name });
}

test("a published headline is everywhere at once, then the price is measured", async ({
  page,
  request,
}) => {
  const { id } = await openForm(page, request);
  const events = () => getJson<EventOut[]>(request, `/api/simulations/${id}/events`);
  const form = page.getByRole("form", { name: "Move the market" });
  await expect(page.getByTestId("event-watch")).toContainText("Paused");
  await form.getByRole("radio", { name: "+8%" }).click();
  await page.getByTestId("event-headline").fill("Everybody loves ACME");
  await page.getByTestId("event-submit").click();

  await expect(page.getByTestId("toast")).toContainText("Headline published");
  await expect(page.getByTestId("chart")).toHaveAttribute("data-events", "1");
  await expect(page.getByTestId("legend-event")).toContainText("Everybody loves ACME");
  const card = page.getByTestId("event-card");
  await expect(card).toContainText("+8% news");
  await expect(card.locator('[data-after="60"]')).toContainText("not yet");
  // The next suggestion is another one.
  await expect(page.getByTestId("event-headline")).toHaveValue(/ACME wins/);
  await page.getByRole("tab", { name: "Headlines" }).click();
  await expect(page.getByTestId("news-item").first()).toContainText("Everybody loves ACME");
  await expect(page.getByTestId("news-item").first()).toContainText("Visitor");
  await page.getByTestId("news").getByRole("tab", { name: "Move the market" }).click();

  while ((await events())[0]!.reactions.length < 4) await step(request, id, 500);
  await expect(page.getByTestId("toast").last()).toContainText("a minute after the headline");
  while ((await events())[0]!.reactions.length < 5) await step(request, id, 500);
  const [event] = await events();
  for (const { after_seconds, change_percent } of event!.reactions) {
    await expect(card.locator(`[data-after="${after_seconds}"]`)).toContainText(
      fmtPercent(change_percent),
    );
  }
  // They survive a reload, which announces nothing again.
  await page.reload();
  await expect(page.getByTestId("chart")).toHaveAttribute("data-events", "1");
  await page.getByTestId("news").getByRole("tab", { name: "Move the market" }).click();
  await expect(card.locator('[data-after="120"]')).toContainText(
    fmtPercent(event!.reactions[4]!.change_percent),
  );
  await expect(page.getByTestId("toast")).toHaveCount(0);
});

test("a shock, a big order and a volatile spell each do what they say", async ({
  page,
  request,
}) => {
  const { id } = await openForm(page, request);
  await kind(page, "Shock").click();
  await expect(page.getByTestId("event-headline")).toHaveCount(0);
  await page.getByTestId("event-symbol").selectOption("QUANT");
  await expect(page.getByTestId("chart")).toHaveAttribute("data-symbol", "QUANT");
  await page.getByTestId("event-submit").click();
  await expect(page.getByTestId("event-card").first()).toContainText("+3% hidden");

  await kind(page, "Big order").click();
  await page.getByRole("radio", { name: "50 shares" }).click();
  await page.getByTestId("event-submit").click();
  await expect(page.getByTestId("event-card").first()).toContainText("Forced sale of 50 QUANT");

  await kind(page, "Volatility").click();
  await page.getByRole("radio", { name: "1 min" }).click();
  await page.getByTestId("event-submit").click();
  await expect(page.getByTestId("event-card").first()).toContainText("Volatile 1 min");
  // Another market's chart has the spell, which is everybody's, and not the other two.
  await expect(page.getByTestId("chart")).toHaveAttribute("data-events", "3");
  await page.locator('[data-testid="market-row"][data-symbol="ACME"]').click();
  await expect(page.getByTestId("chart")).toHaveAttribute("data-events", "1");

  const spell = async () =>
    (await getJson<EventOut[]>(request, `/api/simulations/${id}/events`)).at(-1)!;
  while ((await spell()).activity === null) await step(request, id, 500);
  const { trades_during } = (await spell()).activity!;
  await expect(page.getByTestId("event-card").first()).toContainText(
    trades_during.toLocaleString("en-US"),
  );
});

test("a market that cannot be moved says why", async ({ page, request }) => {
  const simulation = await createSimulation(request);
  await openTerminal(page);
  await page.getByRole("button", { name: "Publish a headline" }).click();
  await expect(kind(page, "News")).toBeFocused();
  await expect(page.getByTestId("event-submit")).toBeDisabled();
  await expect(page.getByTestId("event-watch")).toContainText("Start the market first");
  await lifecycle(request, simulation.id, "start");
  await expect(page.getByTestId("event-submit")).toBeEnabled();
  // One the server refuses is reported.
  await page.route("**/events", (route) =>
    route.fulfill({
      status: 409,
      headers: { "access-control-allow-origin": "*" },
      json: { error: { code: "too_many_events", message: "at most 200 events" } },
    }),
  );
  await page.getByTestId("event-submit").click();
  await expect(page.getByTestId("toast")).toContainText("at most 200 events");
  await expect(page.getByTestId("event-card")).toHaveCount(0);
});

test("a simulation with nobody in it cannot be moved", async ({ page, request }) => {
  await steppedMarket(request, 1, { speed: 1e-9 });
  await openTerminal(page);
  await page.keyboard.press("m");
  await expect(page.getByTestId("event-watch")).toContainText("no agents and no market");
  await expect(page.getByTestId("event-submit")).toBeDisabled();
});

test("two keys publish a headline: N, and Enter on what is chosen", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  await page.keyboard.press("n");
  await expect(kind(page, "News")).toBeFocused();
  // On another option Enter chooses it.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(kind(page, "Shock")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("event-card")).toHaveCount(0);
  await page.keyboard.press("n");
  await expect(kind(page, "News")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("event-card")).toHaveCount(1);
  await expect(page.getByTestId("event-card")).toContainText("+3% news");
});

test("the replay command names this run", async ({ page, request, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { id } = await openForm(page, request);
  await page.getByTestId("event-submit").click();
  await page.getByRole("button", { name: "Copy the command" }).click();
  await expect(page.getByTestId("toast").last()).toContainText("Replay command copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `curl -s ${API_URL}/api/simulations/${id}/inputs | uv run python -m udeshi_api.replay`,
  );
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("the form is a tap away, fits, and shows the result", async ({ page, request }) => {
    await steppedMarket(request, 8_000);
    await openTerminal(page);
    await page.getByTestId("sim-menu").tap();
    await page.getByTestId("menu-move").tap();
    await expect(page.getByTestId("sim-picker")).toBeHidden();
    const submit = page.getByTestId("event-submit");
    for (const name of ["Shock", "Big order", "Volatility", "News"]) {
      await kind(page, name).tap();
      await expect(submit).toBeInViewport({ ratio: 1 });
      const small = await page.getByTestId("move-market").evaluate((element) =>
        [...element.querySelectorAll("button, input, select")]
          .map((control) => control.getBoundingClientRect())
          .filter(({ width, height }) => Math.min(width, height) < 43.5)
          .map(({ width, height }) => `${width}x${height}`),
      );
      expect(small, name).toEqual([]);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(wide, name).toBe(375);
    }
    await submit.tap();
    // The chart stays in view, and the panel scrolls to what happened.
    await expect(page.getByTestId("event-card").locator('[data-after="120"]')).toBeInViewport();
    await expect(page.getByTestId("chart")).toBeInViewport({ ratio: 1 });
  });
});
