/** The keyboard: shortcuts, the palette and the sheet that lists them, all from one list. */
import { expect, test, type Page } from "@playwright/test";

import { API_URL } from "../playwright.config";
import type { OpenOrderOut, SimulationOut } from "../src/lib/types";
import { getJson, latestMarket, lifecycle, openMenu, steppedMarket } from "./api";

async function openTerminal(page: Page) {
  await page.goto(latestMarket());
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await expect(page.getByTestId("sim-state")).toHaveText("paused");
}

test("keys run, pace and step the market", async ({ page, request }) => {
  const { id } = await steppedMarket(request, 8_000);
  await openTerminal(page);
  const clock = await page.getByTestId("sim-clock").textContent();
  await page.keyboard.press(".");
  await expect(page.getByTestId("sim-clock")).not.toHaveText(clock ?? "");
  await page.keyboard.press("Space");
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  await page.keyboard.press(".");
  await expect(page.getByTestId("toast")).toContainText("Pause to go step by step");
  await page.keyboard.press("Space");
  await expect(page.getByTestId("sim-state")).toHaveText("paused");
  await page.keyboard.press("+"); // From almost nothing to the lowest speed offered.
  const speed = async () => (await getJson<SimulationOut>(request, `/api/simulations/${id}`)).speed;
  await expect.poll(speed).toBe(0.5);
  await page.keyboard.press("="); // Two places, without waiting for the server in between.
  await page.keyboard.press("=");
  await expect.poll(speed).toBe(5);
  await page.keyboard.press("-");
  await expect.poll(speed).toBe(1);
});

test("keys choose the market, the candles and the panels", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  const chart = page.getByTestId("chart");
  await page.keyboard.press("3");
  await expect(chart).toHaveAttribute("data-symbol", "QUANT");
  await page.keyboard.press("]");
  await expect(chart).toHaveAttribute("data-interval", "15");
  await page.keyboard.press("[");
  await page.keyboard.press("[");
  await expect(chart).toHaveAttribute("data-interval", "1");

  await page.keyboard.press("s");
  const ticket = page.getByTestId("order-ticket");
  await expect(ticket.getByRole("radio", { name: "Sell" })).toHaveAttribute("aria-checked", "true");
  await expect(ticket.getByLabel("Quantity")).toBeFocused();
  // Typing now fills in the quantity, and is not a command.
  await page.keyboard.type("3b1");
  await expect(ticket.getByLabel("Quantity")).toHaveValue("3b1");
  await expect(chart).toHaveAttribute("data-symbol", "QUANT");
  await ticket.getByRole("radio", { name: "Sell" }).focus();
  await page.keyboard.press("a");
  await expect(page.locator('[data-testid="leaderboard"] :focus')).toHaveCount(1);
  await page.keyboard.press("t");
  await expect(page.getByTestId("trade-tape")).toBeVisible();
  await page.keyboard.press("n");
  await expect(page.getByTestId("event-headline")).toBeVisible();
});

test("space presses the button the keyboard is on, and pauses anywhere else", async ({
  page,
  request,
}) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  const wider = page.getByRole("radio", { name: "15s" });
  await wider.focus();
  await page.keyboard.press("Space");
  await expect(wider).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("sim-state")).toHaveText("paused");
  // After a click of the mouse, Space is for the market, and does not repeat the click.
  await page.getByRole("radio", { name: "1m" }).click();
  await page.keyboard.press("[");
  await expect(wider).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Space");
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  await expect(wider).toHaveAttribute("aria-checked", "true");
});

test("a key that trades must be pressed twice", async ({ page, request }) => {
  const { id } = await steppedMarket(request, 8_000);
  const orders = () =>
    getJson<OpenOrderOut[]>(request, `/api/markets/ACME/orders?simulation_id=${id}`);
  for (const price of [1, 2]) {
    await request.post(`${API_URL}/api/markets/ACME/orders?simulation_id=${id}`, {
      data: { side: "buy", price, quantity: 1 },
    });
  }
  await openTerminal(page);
  await page.keyboard.press("x");
  await expect(page.getByTestId("toast")).toContainText("Press X again");
  expect(await orders()).toHaveLength(2);
  await page.keyboard.press("1"); // Anything else in between calls it off.
  await page.keyboard.press("x");
  await page.waitForTimeout(300);
  expect(await orders()).toHaveLength(2);
  await page.keyboard.press("x");
  await expect(page.getByTestId("toast").last()).toContainText("2 orders cancelled");
  expect(await orders()).toHaveLength(0);

  await request.post(`${API_URL}/api/markets/ACME/orders?simulation_id=${id}`, {
    data: { side: "buy", type: "market", quantity: 1 },
  });
  await page.keyboard.press("f");
  await page.keyboard.press("f");
  await expect(page.getByTestId("toast").last()).toContainText("Position closed");
});

test("the palette finds and runs a command, and gives the focus back", async ({
  page,
  request,
}) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  const palette = page.getByTestId("command-palette");
  const step = page.getByTestId("sim-step");
  await step.focus();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette.getByRole("combobox")).toBeFocused();
  // Shortcuts rest under it: this is typing.
  await page.keyboard.type("n");
  await expect(page.getByTestId("move-market")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await expect(step).toBeFocused();

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("vector");
  await expect(palette.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(palette).toBeHidden();
  await expect(page.getByTestId("chart")).toHaveAttribute("data-symbol", "VECTOR");

  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette.getByRole("combobox")).toHaveValue(""); // Afresh each time.
  await page.keyboard.press("ArrowUp"); // From the first to the last.
  await expect(palette.locator("[aria-selected=true]")).toBeInViewport();
  await expect(palette.locator("[aria-selected=true]")).toContainText("Keyboard shortcuts");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("shortcut-sheet")).toBeVisible();
});

test("the sheet lists every shortcut, and nothing fires under a dialog", async ({
  page,
  request,
}) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  await page.keyboard.press("?");
  const sheet = page.getByTestId("shortcut-sheet");
  await expect(sheet).toContainText("Start, pause or resume");
  await expect(sheet.locator('[data-command="symbol-VECTOR"]')).toContainText("5");
  await page.keyboard.press("5");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId("command-palette")).toHaveCount(0);
  await expect(page.getByTestId("chart")).toHaveAttribute("data-symbol", "ACME");

  await openMenu(page);
  await page.keyboard.press("5");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("chart")).toHaveAttribute("data-symbol", "ACME");
  await page.keyboard.press("Shift+N");
  await expect(page.getByTestId("new-simulation-dialog")).toBeVisible();
});

test("a finished run cannot be resumed from the keyboard", async ({ page, request }) => {
  const { id } = await steppedMarket(request, 2_000);
  await lifecycle(request, id, "stop");
  await page.goto(latestMarket());
  await expect(page.getByTestId("sim-state")).toHaveText("stopped");
  await page.keyboard.press("Space");
  await expect(page.getByTestId("toast")).toContainText("This run has ended");
  await expect(page.getByTestId("sim-state")).toHaveText("stopped");
});

test("single keys can be turned off, and stay off", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  const chart = page.getByTestId("chart");
  await page.keyboard.press("?");
  await page.getByTestId("single-keys").uncheck();
  await page.keyboard.press("Escape");
  await page.keyboard.press("3");
  await expect(page.getByTestId("open-move").locator("kbd")).toHaveCount(0);
  await expect(chart).toHaveAttribute("data-symbol", "ACME");
  await page.reload();
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await expect(page.getByTestId("open-move").locator("kbd")).toHaveCount(0);
  await page.keyboard.press("3");
  await expect(chart).toHaveAttribute("data-symbol", "ACME");
  // The palette still opens, and leads to the way back.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("combobox", { name: "Find a command" })).toBeFocused();
  await page.keyboard.type("shortcuts");
  await page.keyboard.press("Enter");
  await page.getByTestId("single-keys").check();
  await page.keyboard.press("Escape");
  await page.keyboard.press("3");
  await expect(chart).toHaveAttribute("data-symbol", "QUANT");
});

test("selecting what was typed does not close the palette", async ({ page, request }) => {
  await steppedMarket(request, 8_000);
  await openTerminal(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("volatile");
  const palette = page.getByTestId("command-palette");
  const box = (await palette.getByRole("combobox").boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x - 80, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(palette).toBeVisible();
  await page.mouse.click(box.x - 80, box.y); // A press on the backdrop does.
  await expect(palette).toBeHidden();
});
