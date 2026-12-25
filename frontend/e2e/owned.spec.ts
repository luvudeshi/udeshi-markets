/** A server where a market belongs to whoever opened it (UDESHI_OWNED_SIMULATIONS=true). */
import { expect, test } from "@playwright/test";

import type { SimulationOut } from "../src/lib/types";
import { OWNED_API_URL, OWNED_WEB_URL } from "../playwright.config";

test("the visitor who opened a market runs it; everybody else watches", async ({
  browser,
  page,
  request,
}) => {
  await page.goto(OWNED_WEB_URL);
  await page.getByTestId("quick-start").click();
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  await expect(page.getByTestId("stage")).toHaveCount(0);
  const url = page.url();
  const id = new URL(url).searchParams.get("sim")!;
  const state = async () =>
    (await (await request.get(`${OWNED_API_URL}/api/simulations/${id}`)).json()) as SimulationOut;
  expect((await state()).controlled).toBe(true);

  // Every kind of change is accepted from the visitor whose market it is.
  await page.getByTestId("sim-pause").click();
  await expect(page.getByTestId("sim-state")).toHaveText("paused");
  await page.getByTestId("sim-step").click();
  await expect(page.getByTestId("sim-step")).toHaveAttribute("aria-disabled", "false"); // Done.
  await page.getByTestId("sim-speed").getByRole("radio", { name: "5×", exact: true }).click();
  await expect.poll(async () => (await state()).speed).toBe(5);
  await page.getByRole("tab", { name: "Order entry" }).click();
  const ticket = page.getByTestId("order-ticket");
  await ticket.getByRole("radio", { name: "Market" }).click();
  await ticket.getByTestId("ticket-submit").click();
  await expect(ticket.getByTestId("ticket-result")).toBeVisible();
  await page.getByTestId("flatten").click();
  await expect(page.getByTestId("position-strip")).toHaveAttribute("data-quantity", "0");
  await ticket.getByRole("radio", { name: "Limit" }).click();
  await ticket.getByLabel("Price", { exact: true }).fill("1");
  await ticket.getByTestId("ticket-submit").click();
  await expect(page.getByTestId("open-order-row")).toHaveCount(1);
  await page.getByTestId("cancel-all").click();
  await expect(page.getByTestId("open-order-row")).toHaveCount(0);
  await page.getByTestId("open-move").click();
  await page.getByTestId("event-submit").click();
  await expect(page.getByTestId("event-card")).toBeVisible();
  await expect(page.getByTestId("watching-banner")).toHaveCount(0);

  const context = await browser.newContext({ viewport: { width: 1600, height: 960 } });
  const other = await context.newPage();
  await other.goto(url);
  const banner = other.getByTestId("watching-banner");
  await expect(banner).toContainText("You are watching");
  await expect(other.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await expect(other.getByTestId("viewers")).toContainText("2");
  for (const control of ["sim-resume", "sim-step", "sim-speed", "new-simulation"]) {
    await expect(other.getByTestId(control)).toHaveCount(0);
  }
  await other.getByTestId("sim-menu").click();
  await expect(other.getByTestId("share-item")).toBeVisible();
  await expect(other.getByTestId("sim-delete")).toHaveCount(0);
  await other.keyboard.press("Escape");
  await other.getByRole("tab", { name: "Order entry" }).click();
  await expect(other.getByTestId("order-ticket")).toHaveCount(0);
  await expect(other.getByTestId("executions")).toContainText("Only its owner trades");
  await expect(other.getByRole("tab", { name: "Portfolio" })).toHaveCount(0);

  // What the owner did is there to be seen, under the owner's name, and nothing invites to more.
  await expect(other.getByTestId("leaderboard")).toContainText("OWNER");
  await expect(other.getByTestId("leaderboard")).not.toContainText("YOU");
  const level = other.getByTestId("book-bid-row").first();
  await expect(level).not.toHaveRole("button");
  await level.click();
  await expect(other.getByTestId("order-ticket")).toHaveCount(0);
  for (const control of ["one-click", "open-move"]) {
    await expect(other.getByTestId(control)).toHaveCount(0);
  }
  await other.getByRole("tab", { name: "Events" }).click();
  await expect(other.getByTestId("event-card")).toBeVisible();
  await expect(other.getByTestId("event-submit")).toHaveCount(0);
  await other.keyboard.press("b");
  await expect(other.getByTestId("toast").last()).toContainText("Only its owner can");

  // One click further it has one of its own, and the first is as it was.
  await other.getByTestId("open-own").click();
  await expect(banner).toHaveCount(0);
  await expect(other.getByTestId("sim-pause")).toBeEnabled();
  expect(new URL(other.url()).searchParams.get("sim")).not.toBe(id);
  expect((await state()).state).toBe("paused");
  await context.close();

  // The key outlives the page.
  await page.reload();
  await page.getByTestId("sim-resume").click();
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  await page.getByTestId("sim-menu").click();
  await page.getByTestId("sim-delete").click();
  await page.getByTestId("sim-delete").click();
  await expect(page.getByTestId("start")).toBeVisible();
});
