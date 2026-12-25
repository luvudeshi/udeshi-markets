/**
 * Trading by hand: from the book to the ticket to the exchange, and what the visitor then sees of
 * their orders, fills and positions. What is on screen is compared with the REST API.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { API_URL } from "../playwright.config";
import { fmtNumber, fmtSigned } from "../src/lib/format";
import type {
  AccountFillOut,
  OpenOrderOut,
  OrderBookOut,
  OrderIn,
  PortfolioOut,
  SimulationOut,
} from "../src/lib/types";
import { getJson, latestMarket, lifecycle, SMALL_MARKET, step, steppedMarket } from "./api";

const EVENTS = 8_000;

/** Many quotes, so that both sides of the book have levels to press. */
const QUOTED = { ...SMALL_MARKET, agents: { market_makers: 15, random_traders: 10 } };

async function openTerminal(page: Page) {
  await page.goto(latestMarket());
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await expect(page.getByTestId("book-ask-row").first()).toBeVisible();
}

const query = (simulation: SimulationOut) => `simulation_id=${simulation.id}`;
const account = {
  orders: (request: APIRequestContext, simulation: SimulationOut) =>
    getJson<OpenOrderOut[]>(request, `/api/orders?${query(simulation)}`),
  fills: (request: APIRequestContext, simulation: SimulationOut) =>
    getJson<AccountFillOut[]>(request, `/api/fills?${query(simulation)}`),
  portfolio: (request: APIRequestContext, simulation: SimulationOut) =>
    getJson<PortfolioOut>(request, `/api/portfolio?${query(simulation)}`),
};
const bookOf = (request: APIRequestContext, simulation: SimulationOut) =>
  getJson<OrderBookOut>(request, `/api/markets/ACME/orderbook?${query(simulation)}&depth=15`);

async function place(
  request: APIRequestContext,
  simulation: SimulationOut,
  symbol: string,
  order: OrderIn,
) {
  const url = `${API_URL}/api/markets/${symbol}/orders?${query(simulation)}`;
  expect((await request.post(url, { data: order })).status()).toBe(201);
}

/** Counts the orders the page sends, each answered only after ``delay`` ms. */
async function countOrders(page: Page, delay = 0) {
  const sent: OrderIn[] = [];
  await page.route("**/api/markets/*/orders?*", async (route) => {
    if (route.request().method() === "POST") {
      sent.push(route.request().postDataJSON() as OrderIn);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    await route.continue();
  });
  return sent;
}

test("a level pressed in the book is one Enter away from a trade", async ({ page, request }) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  const book = await bookOf(request, simulation);
  await openTerminal(page);
  const sent = await countOrders(page);
  const ticket = page.getByTestId("order-ticket");

  await page.getByTestId("book-ask-row").nth(1).click();
  const price = book.asks[1]!.price;
  await expect(ticket).toBeVisible(); // It was behind the tape.
  await expect(ticket.getByRole("radio", { name: "Buy" })).toBeChecked();
  await expect(ticket.getByLabel("Price")).toHaveValue(price.toFixed(2));
  await expect(page.locator("[data-loaded]")).toHaveAttribute("data-price", String(price));
  expect(sent).toEqual([]); // Pressing a level sends nothing.

  await expect(ticket.getByLabel("Quantity")).toBeFocused();
  await page.keyboard.type("7"); // Over the selected quantity.
  await page.keyboard.press("Enter");
  await expect(ticket.getByTestId("ticket-result")).toHaveAttribute("data-status", "filled");
  await expect(ticket.getByTestId("ticket-result")).toContainText("Bought 7 ACME at");
  expect(sent).toMatchObject([{ side: "buy", type: "limit", price, quantity: 7 }]);

  // The position is there within a second, as the API has it.
  const strip = ticket.getByTestId("position-strip");
  await expect(strip).toHaveAttribute("data-quantity", "7", { timeout: 1_000 });
  const portfolio = await account.portfolio(request, simulation);
  await expect(strip).toContainText(fmtNumber(portfolio.positions[0]!.average_price, 2));
  await expect(strip).toContainText(fmtSigned(portfolio.total_pnl, 2));

  // The best price is followed until a level is picked, or a price typed.
  await ticket.getByRole("radio", { name: "Sell" }).click();
  await ticket.getByRole("button", { name: "Best bid" }).click();
  const [bid] = (await bookOf(request, simulation)).bids;
  await expect(ticket.getByTestId("ticket-submit")).toHaveText(
    `Sell 7 ACME @ ${fmtNumber(bid!.price, 2)}`,
  );
});

test("the rows hold their prices while the pointer aims at one", async ({ page, request }) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  await openTerminal(page);
  const prices = () =>
    page
      .getByTestId("book-ask-row")
      .evaluateAll((rows) => rows.map((row) => row.dataset.price).join());
  const asksNow = async () =>
    (await bookOf(request, simulation)).asks.map((level) => String(level.price)).join();
  const row = page.getByTestId("book-ask-row").nth(2);
  const pressed = (await row.getAttribute("data-price"))!;
  const before = await prices();
  await row.hover();
  await page.mouse.down();
  const clock = await page.getByTestId("sim-clock").textContent();
  while (await prices().then(async (now) => now === (await asksNow()))) {
    await step(request, simulation.id, 100);
  }
  await expect(page.getByTestId("sim-clock")).not.toHaveText(clock!);
  const after = await bookOf(request, simulation);
  await expect(page.getByTestId("best-ask")).toHaveText(fmtNumber(after.best_ask, 2));
  expect(await prices()).toBe(before);
  await page.mouse.up();
  await expect(page.getByTestId("order-ticket").getByLabel("Price")).toHaveValue(
    Number(pressed).toFixed(2),
  );
  // Then, with the pointer still, the book is live again.
  await expect.poll(prices).toBe(await asksNow());
});

test("a row keeps its price for as long as it is pressed, and a press dragged away is no press", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  await openTerminal(page);
  const row = page.getByTestId("book-bid-row").first();
  const pressed = (await row.getAttribute("data-price"))!;
  const move = async () => {
    const { best_bid } = await bookOf(request, simulation);
    for (let i = 0; (await bookOf(request, simulation)).best_bid === best_bid; i += 1) {
      expect(i).toBeLessThan(40);
      await step(request, simulation.id, 100);
    }
  };
  await row.hover();
  await page.mouse.down();
  await page.waitForTimeout(1_000); // Longer than the rows hold for a pointer that only rests.
  await move();
  const { best_bid } = await bookOf(request, simulation);
  await expect(page.getByTestId("best-bid")).toHaveText(fmtNumber(best_bid, 2));
  await expect(row).toHaveAttribute("data-price", pressed);
  await page.mouse.up();
  const ticket = page.getByTestId("order-ticket");
  await expect(ticket.getByLabel("Price")).toHaveValue(Number(pressed).toFixed(2));
  await expect(ticket.getByRole("radio", { name: "Sell" })).toBeChecked();
  await expect(row).toHaveAttribute("data-price", String(best_bid)); // Live again.

  await ticket.getByRole("button", { name: "Best bid" }).click();
  await row.hover();
  await page.mouse.down();
  await page.getByTestId("chart").hover();
  await move();
  await row.hover();
  await page.mouse.up();
  await expect(ticket.getByLabel("Price")).toHaveValue("");
});

test("one-click trading is off until asked for, says so, and does not outlive the visit", async ({
  page,
  request,
}) => {
  await steppedMarket(request, EVENTS, QUOTED);
  await openTerminal(page);
  const sent = await countOrders(page, 300);
  const banner = page.getByTestId("one-click-banner");
  const toggle = page.getByTestId("orderbook").getByTestId("one-click");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(banner).toBeHidden();
  await toggle.click();
  await expect(banner).toContainText("a press sends 10");

  const row = page.getByTestId("book-ask-row").first();
  const price = Number(await row.getAttribute("data-price"));
  await row.dblclick(); // One order, however nervous the finger.
  await expect(row.getByTestId("book-mine")).toHaveText("10", { timeout: 250 }); // On its way.
  await expect(page.getByTestId("toast")).toContainText("ACME at"); // No ticket is in view.
  await page.waitForTimeout(500);
  expect(sent).toMatchObject([{ side: "buy", type: "limit", price, quantity: 10 }]);

  await banner.getByRole("button", { name: "Turn off" }).click();
  await page.getByTestId("book-ask-row").first().click();
  await expect(page.getByTestId("order-ticket")).toBeVisible();
  expect(sent).toHaveLength(1);
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
});

test("an order shows while it is on its way, and is sent once", async ({ page, request }) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  const book = await bookOf(request, simulation);
  await openTerminal(page);
  const sent = await countOrders(page, 800);
  await page.getByRole("tab", { name: "Order entry" }).click();
  const ticket = page.getByTestId("order-ticket");
  const level = book.bids[1]!;
  await ticket.getByLabel("Price").fill(String(level.price));
  await ticket.getByTestId("ticket-submit").dblclick();
  await page.keyboard.press("Enter");

  // At once: in the list, and in the book at its price.
  const mark = page.locator(`[data-testid=book-bid-row][data-price="${level.price}"]`);
  await expect(ticket.getByTestId("pending-order-row")).toHaveCount(1, { timeout: 500 });
  await expect(mark.getByTestId("book-mine")).toHaveText("10", { timeout: 500 });
  await expect(ticket.getByTestId("ticket-result")).toHaveAttribute("data-status", "resting");
  await expect(ticket.getByTestId("pending-order-row")).toHaveCount(0);
  await expect(ticket.getByTestId("open-order-row")).toHaveCount(1);
  await expect(mark.getByTestId("book-mine")).toHaveText("10");
  expect(sent).toHaveLength(1);
  expect(await account.orders(request, simulation)).toHaveLength(1);
});

test("resting orders of every market are listed, marked in the book and cancelled together", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  const [best, second] = (await bookOf(request, simulation)).bids;
  for (const quantity of [3, 4]) {
    await place(request, simulation, "ACME", { side: "buy", price: best!.price, quantity });
  }
  await place(request, simulation, "ACME", { side: "buy", price: second!.price, quantity: 5 });
  await place(request, simulation, "NOVA", { side: "sell", price: 90, quantity: 6 });
  await openTerminal(page);
  const mine = page.getByTestId("book-mine");
  await expect(mine).toHaveText(["7", "5"]); // Two orders at one price are one mark.
  await page.getByRole("tab", { name: "Order entry" }).click();
  const rows = page.getByTestId("open-order-row");
  await expect(rows).toHaveCount(4);

  await rows
    .last()
    .getByRole("button", { name: /Cancel order/ })
    .click();
  await expect(rows).toHaveCount(3);
  await expect(mine).toHaveText(["4", "5"]);
  // By keyboard: the focus goes on to the next order, not to the top of the page.
  await rows.first().getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByRole("button")).toBeFocused();
  await page.getByTestId("cancel-all").click();
  await expect(rows).toHaveCount(0);
  await expect(mine).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Your orders" })).toBeFocused();
  expect(await account.orders(request, simulation)).toEqual([]);
});

test("a resting order that trades is announced, and shows everywhere", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  const [bid] = (await bookOf(request, simulation)).bids;
  await openTerminal(page);
  await expect(page.getByTestId("chart")).toHaveAttribute("data-fills", "0");
  // Behind everyone else at the best bid; then somebody sells enough to reach it.
  await place(request, simulation, "ACME", { side: "buy", price: bid!.price, quantity: 40 });
  await expect(page.getByTestId("book-mine")).toHaveText("40");
  await request.post(`${API_URL}/api/simulations/${simulation.id}/events`, {
    data: { type: "liquidity", symbol: "ACME", side: "sell", quantity: bid!.quantity + 15 },
  });
  // Beside the toast about the forced sale itself.
  const announced = page.getByTestId("toast").filter({ hasText: "Bought 15 ACME at" });
  await expect(announced).toContainText("25 left");
  await expect(page.getByTestId("book-mine")).toHaveText("25");
  await expect(page.locator("[data-testid=tape-row][data-mine]")).toHaveCount(1);
  await expect(page.getByTestId("chart")).toHaveAttribute("data-fills", "1");
  const top = page.getByTestId("leaderboard-row").first();
  await expect(top).toContainText("YOU");
  await expect(top).toContainText("ACME +15");

  await page.getByRole("tab", { name: "Portfolio" }).click();
  const portfolio = await account.portfolio(request, simulation);
  const panel = page.getByTestId("portfolio");
  const position = panel.getByTestId("portfolio-position");
  await expect(position).toHaveCount(1);
  await expect(position).toContainText("+15");
  await expect(position).toContainText(fmtNumber(portfolio.positions[0]!.average_price, 2));
  for (const value of [portfolio.equity, portfolio.cash]) {
    await expect(panel.getByTestId("portfolio-totals")).toContainText(fmtNumber(value, 2));
  }
  await expect(panel.getByTestId("portfolio-totals")).toContainText(
    fmtSigned(portfolio.total_pnl, 2),
  );
  const fills = await account.fills(request, simulation);
  await expect(panel.getByTestId("portfolio-fill")).toHaveCount(fills.length);
  await expect(panel.getByTestId("portfolio-fill").first()).toContainText("maker");
});

test("the ticket keeps up with an order left in the book, and forgets the run before", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  const [bid] = (await bookOf(request, simulation)).bids;
  await openTerminal(page);
  await page.getByRole("tab", { name: "Order entry" }).click();
  const ticket = page.getByTestId("order-ticket");
  const result = ticket.getByTestId("ticket-result");
  await ticket.getByLabel("Price").fill(String(bid!.price));
  await ticket.getByLabel("Quantity").fill("40");
  await ticket.getByTestId("ticket-submit").click();
  await expect(result).toContainText("Your order to buy 40 ACME");
  await expect(ticket.getByTestId("cancel-all")).toBeInViewport({ ratio: 1 });
  await request.post(`${API_URL}/api/simulations/${simulation.id}/events`, {
    data: { type: "liquidity", symbol: "ACME", side: "sell", quantity: bid!.quantity + 15 },
  });
  await expect(result).toContainText("Bought 15 of 40 ACME");
  await expect(result).toContainText("25 waiting in the book");
  await ticket.getByRole("button", { name: /Cancel order/ }).click();
  await expect(result).toContainText("25 cancelled");

  await lifecycle(request, simulation.id, "reset");
  await expect(result).toHaveCount(0);
  await expect(ticket.getByLabel("Price")).toHaveValue("");
  await expect(ticket.getByLabel("Quantity")).toHaveValue("40");
});

test("flattening closes a position, or says what is left of it", async ({ page, request }) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  await place(request, simulation, "ACME", { side: "buy", type: "market", quantity: 5 });
  await openTerminal(page);
  await page.getByRole("tab", { name: "Order entry" }).click();
  const flatten = page.getByTestId("flatten");
  const result = page.getByTestId("ticket-result");
  await flatten.click();
  await expect(result).toContainText("Position closed: sold 5 ACME");
  await expect(page.getByTestId("position-strip")).toHaveAttribute("data-quantity", "0");
  await expect(flatten).toBeDisabled();

  // Everything on offer, against bids that cannot take it all.
  await place(request, simulation, "ACME", { side: "buy", type: "market", quantity: 100_000 });
  const held = (await account.portfolio(request, simulation)).positions[0]!.quantity;
  await request.post(`${API_URL}/api/simulations/${simulation.id}/events`, {
    data: { type: "liquidity", symbol: "ACME", side: "sell", quantity: 1_000_000 },
  });
  await place(request, simulation, "NOVA", { side: "buy", price: 1, quantity: 1 });
  await expect(page.getByTestId("position-strip")).toHaveAttribute("data-quantity", String(held));
  await flatten.click();
  await expect(result).toContainText("Nothing sold");
  await expect(result).toContainText("Nobody was buying ACME");
  await expect(page.getByTestId("position-strip")).toHaveAttribute("data-quantity", String(held));
});

test("the account is not polled: a market standing still costs no requests", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  await place(request, simulation, "ACME", { side: "buy", type: "market", quantity: 5 });
  let requests = 0;
  page.on("request", (sent) => {
    if (/\/api\/(portfolio|orders|fills)/.test(sent.url())) requests += 1;
  });
  await openTerminal(page);
  await page.getByRole("tab", { name: "Order entry" }).click();
  await expect(page.getByTestId("position-strip")).toHaveAttribute("data-quantity", "5");
  await page.waitForTimeout(500);
  const loaded = requests;
  expect(loaded).toBeLessThanOrEqual(6);
  await page.waitForTimeout(3_000);
  expect(requests).toBe(loaded);
});

test("a market that takes no orders says why", async ({ page, request }) => {
  const simulation = await steppedMarket(request, EVENTS, QUOTED);
  await openTerminal(page);
  await page.getByRole("tab", { name: "Order entry" }).click();
  const submit = page.getByTestId("ticket-submit");
  await expect(submit).toBeEnabled(); // Paused, orders are matched all the same.
  await expect(page.getByTestId("ticket-note")).toContainText("Paused");
  await lifecycle(request, simulation.id, "stop");
  await expect(page.getByTestId("ticket-closed")).toContainText("finished");
  await expect(submit).toBeDisabled();
});

test("somebody else's market can be watched, and says how to get one's own", async ({
  page,
  request,
}) => {
  await steppedMarket(request, EVENTS, QUOTED);
  await openTerminal(page);
  await page.route("**/api/markets/*/orders?*", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "not_yours", message: "needs its control key" } }),
    }),
  );
  await page.getByRole("tab", { name: "Order entry" }).click();
  await page.getByTestId("ticket-submit").click();
  const ticket = page.getByTestId("order-ticket");
  await expect(ticket).toContainText("somebody else's");
  await expect(page.getByTestId("ticket-submit")).toBeDisabled();
  await expect(page.getByTestId("pending-order-row")).toHaveCount(0);
  await ticket.getByRole("button", { name: "Open my own" }).click();
  await expect(page.getByTestId("new-simulation-dialog")).toBeVisible();
});

test("the book works by keyboard", async ({ page, request }) => {
  await steppedMarket(request, EVENTS, QUOTED);
  await openTerminal(page);
  const asks = page.getByTestId("book-ask-row");
  await expect(page.locator("[data-testid=book-ladder] [tabindex='0']")).toHaveCount(1);
  await asks.first().focus();
  await page.keyboard.press("ArrowUp"); // Up, away from the middle, to a worse price.
  await expect(asks.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown"); // Over the middle.
  const bid = page.getByTestId("book-bid-row").first();
  await expect(bid).toBeFocused();
  const price = Number(await bid.getAttribute("data-price"));
  await page.keyboard.press("Enter");
  const ticket = page.getByTestId("order-ticket");
  await expect(ticket.getByLabel("Price")).toHaveValue(price.toFixed(2));

  // Arrow keys in the ticket: a step of the price grid, or ten with Shift.
  await ticket.getByLabel("Price").focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(ticket.getByLabel("Price")).toHaveValue((price - 0.09).toFixed(2));
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("a level tapped opens the ticket, and the outcome is in sight", async ({
    page,
    request,
  }) => {
    await steppedMarket(request, EVENTS, QUOTED);
    await openTerminal(page);
    // The sides stand next to each other, best prices on top, in rows for a finger.
    const [ask, bid] = await Promise.all(
      ["book-ask-row", "book-bid-row"].map((id) => page.getByTestId(id).first().boundingBox()),
    );
    expect(ask!.y).toBe(bid!.y);
    expect(bid!.x + bid!.width).toBeLessThanOrEqual(ask!.x + 1);
    expect(ask!.height).toBeGreaterThanOrEqual(44);

    const row = page.getByTestId("book-bid-row").nth(1);
    const price = Number(await row.getAttribute("data-price"));
    await row.tap();
    const submit = page.getByTestId("ticket-submit");
    await expect(submit).toBeInViewport({ ratio: 1 });
    await expect(submit).toHaveText(`Sell 10 ACME @ ${fmtNumber(price, 2)}`);
    await expect(page.getByLabel("Quantity")).not.toBeFocused(); // No keyboard over the page.
    await submit.tap();
    // Under the button, where there is room for it; otherwise in a toast. Not in both.
    await expect(page.getByTestId("ticket-result")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("ticket-result")).toContainText("ACME at");
    await expect(page.getByTestId("toast")).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 600 });
    await page.waitForTimeout(500); // Sooner, the same order again would be a double tap.
    await submit.tap();
    await expect(page.getByTestId("toast")).toContainText("ACME at");
    await page.getByRole("tab", { name: "Portfolio" }).tap();
    await expect(page.getByTestId("portfolio-position")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  });
});
