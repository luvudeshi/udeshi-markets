import { expect, test, type Page } from "@playwright/test";

import { decimalsOf, fmtInt, fmtNumber } from "../src/lib/format";
import type { BarOut, MarketOut, NewsOut, SimulationOut, TradeOut } from "../src/lib/types";
import { getJson, lifecycle, SMALL_MARKET, step, steppedMarket, latestMarket } from "./api";
import { API_URL } from "../playwright.config";

function history(simulation: SimulationOut, symbol: string, interval: number) {
  // With the bar still forming, which the chart draws too.
  return `/api/markets/${symbol}/history?simulation_id=${simulation.id}&interval_seconds=${interval}&limit=500&current=true`;
}

async function chooseInterval(page: Page, label: string) {
  await page
    .getByRole("radiogroup", { name: "Chart interval" })
    .getByRole("radio", { name: label, exact: true })
    .click();
}

/** Records every state of the chart from now on: which series it draws and how many bars. */
async function recordChart(page: Page) {
  await page.getByTestId("chart").evaluate((chart) => {
    const states: string[] = [];
    const take = () => {
      const { symbol, interval, bars } = chart.dataset;
      const state = `${symbol}|${interval}|${bars}`;
      if (states.at(-1) !== state) states.push(state);
    };
    take();
    new MutationObserver(take).observe(chart, { attributes: true });
    (window as unknown as { chartStates: string[] }).chartStates = states;
  });
  return async () => {
    const states = await page.evaluate(
      () => (window as unknown as { chartStates: string[] }).chartStates,
    );
    return states.map((state) => {
      const [symbol, interval, bars] = state.split("|");
      return { series: `${symbol}|${interval}`, bars: Number(bars) };
    });
  };
}

function isHistoryRequest(url: string, symbol: string, interval: number): boolean {
  const parsed = new URL(url);
  return (
    parsed.pathname === `/api/markets/${symbol}/history` &&
    parsed.searchParams.get("interval_seconds") === String(interval)
  );
}

async function expectLegend(page: Page, bar: BarOut, decimals: number) {
  const legend = page.getByTestId("chart-legend");
  await expect(legend.locator('[data-field="open"]')).toHaveText(fmtNumber(bar.open, decimals));
  await expect(legend.locator('[data-field="high"]')).toHaveText(fmtNumber(bar.high, decimals));
  await expect(legend.locator('[data-field="low"]')).toHaveText(fmtNumber(bar.low, decimals));
  await expect(legend.locator('[data-field="close"]')).toHaveText(fmtNumber(bar.close, decimals));
  await expect(legend.locator('[data-field="volume"]')).toHaveText(fmtInt(bar.volume));
}

test("the chart shows the backend's history, at the interval chosen", async ({ page, request }) => {
  const simulation = await steppedMarket(request);
  const symbol = simulation.symbols[0]!;
  const [market] = await getJson<MarketOut[]>(
    request,
    `/api/markets?simulation_id=${simulation.id}`,
  );
  const decimals = decimalsOf(market!.tick_size);
  const fiveSeconds = await getJson<BarOut[]>(request, history(simulation, symbol, 5));
  expect(fiveSeconds.length).toBeGreaterThan(150); // More than the stream brings.

  await page.goto(latestMarket());
  const chart = page.getByTestId("chart");
  await expect(chart).toHaveAttribute("data-symbol", symbol);
  await expect(chart).toHaveAttribute("data-interval", "5"); // The default.
  await expect(chart).toHaveAttribute("data-bars", String(fiveSeconds.length));
  await expect(chart.locator("canvas").first()).toBeVisible();
  await expectLegend(page, fiveSeconds.at(-1)!, decimals);

  const oneSecondRequest = page.waitForRequest((r) => isHistoryRequest(r.url(), symbol, 1));
  await chooseInterval(page, "1s");
  await oneSecondRequest;
  const oneSecond = await getJson<BarOut[]>(request, history(simulation, symbol, 1));
  await expect(chart).toHaveAttribute("data-interval", "1");
  await expect(chart).toHaveAttribute("data-bars", String(oneSecond.length));
  await expectLegend(page, oneSecond.at(-1)!, decimals);
});

test("news and executed trades are placed on the bars that contain them", async ({
  page,
  request,
}) => {
  // Frequent news (about one every 10 simulated seconds per symbol), so there is some to show.
  const simulation = await steppedMarket(request, 20_000, {
    ...SMALL_MARKET,
    market: { news_per_hour: 360 },
  });
  const symbol = simulation.symbols[0]!;
  const bars = await getJson<BarOut[]>(request, history(simulation, symbol, 5));
  const first = bars[0]!.start_seconds;
  const last = bars.at(-1)!.end_seconds;
  const news = await getJson<NewsOut[]>(
    request,
    `/api/news?simulation_id=${simulation.id}&limit=1000`,
  );
  // A news item is drawn on the bar that contains it.
  const expectedNews = news.filter(
    (item) => item.symbol === symbol && item.time_seconds >= first && item.time_seconds < last,
  );
  expect(expectedNews.length).toBeGreaterThan(0);
  // The stream's snapshot carries the 100 most recent trades; each is drawn from its bar on.
  const trades = await getJson<TradeOut[]>(
    request,
    `/api/markets/${symbol}/trades?simulation_id=${simulation.id}&limit=100`,
  );
  const expectedPrints = trades.filter((trade) => trade.time_seconds >= first).length;
  expect(expectedPrints).toBeGreaterThan(0);

  await page.goto(latestMarket());
  const chart = page.getByTestId("chart");
  await expect(chart).toHaveAttribute("data-bars", String(bars.length));
  await expect(chart).toHaveAttribute("data-news", String(expectedNews.length));
  await expect(chart).toHaveAttribute("data-prints", String(expectedPrints));
});

test("the newest candle is the one still forming, and moves with a trade", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, 8_000);
  const symbol = simulation.symbols[0]!;
  await page.goto(latestMarket());
  const chart = page.getByTestId("chart");
  const before = await getJson<BarOut[]>(request, history(simulation, symbol, 5));
  await expect(chart).toHaveAttribute("data-bars", String(before.length));
  await expectLegend(page, before.at(-1)!, 2);

  // A trade while paused: the clock stands still, and only the forming bar can show it.
  const response = await request.post(
    `${API_URL}/api/markets/${symbol}/orders?simulation_id=${simulation.id}`,
    { data: { side: "buy", type: "market", quantity: 37 } },
  );
  const { filled_quantity } = (await response.json()) as { filled_quantity: number };
  expect(filled_quantity).toBeGreaterThan(0);
  const after = await getJson<BarOut[]>(request, history(simulation, symbol, 5));
  expect(after).toHaveLength(before.length);
  expect(after.at(-1)!.volume).toBe(before.at(-1)!.volume + filled_quantity);
  await expectLegend(page, after.at(-1)!, 2);
});

test("changing symbol or interval never blanks the chart or drops bars", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request);
  await page.goto(latestMarket());
  const chart = page.getByTestId("chart");
  const count = async (symbol: string, interval: number) =>
    String((await getJson<BarOut[]>(request, history(simulation, symbol, interval))).length);
  await expect(chart).toHaveAttribute("data-bars", await count("ACME", 5));
  const recorded = await recordChart(page);

  const nova = page.locator('[data-testid="market-row"][data-symbol="NOVA"]');
  const acme = page.locator('[data-testid="market-row"][data-symbol="ACME"]');
  await nova.click();
  await expect(chart).toHaveAttribute("data-symbol", "NOVA");
  await expect(chart).toHaveAttribute("data-bars", await count("NOVA", 5));
  await chooseInterval(page, "15s");
  await expect(chart).toHaveAttribute("data-interval", "15");
  await expect(chart).toHaveAttribute("data-bars", await count("NOVA", 15));
  // Back to what was held, after the market has moved on without it.
  await step(request, simulation.id, 20_000);
  await chooseInterval(page, "5s");
  await acme.click();
  await expect(chart).toHaveAttribute("data-symbol", "ACME");
  await expect(chart).toHaveAttribute("data-interval", "5");
  await expect(chart).toHaveAttribute("data-bars", await count("ACME", 5), { timeout: 5_000 });

  const most: Record<string, number> = {};
  for (const { series, bars } of await recorded()) {
    expect(bars).toBeGreaterThanOrEqual(Math.max(1, most[series] ?? 0));
    most[series] = bars;
  }
  expect(Object.keys(most)).toEqual(expect.arrayContaining(["ACME|5", "NOVA|5", "NOVA|15"]));
});

test("on a slow link no candles stand under another name, and no bar is taken back", async ({
  page,
  request,
}) => {
  const { id } = await steppedMarket(request, 8_000);
  // The stream arrives half a second late, so the history endpoint's answers overtake it.
  await page.routeWebSocket(/\/stream/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      setTimeout(() => socket.send(message), 500);
    });
  });
  await page.goto(latestMarket());
  const chart = page.getByTestId("chart");
  const title = page.locator("section").filter({ has: chart }).locator("header");
  const book = page.getByTestId("orderbook");
  await expect(chart).toHaveAttribute("data-symbol", "ACME");
  await page.locator('[data-testid="market-row"][data-symbol="NOVA"]').click();
  await expect(book).toContainText("NOVA");
  const waiting = {
    title: await title.innerText(),
    book: await book.innerText(),
    drawn: await chart.getAttribute("data-symbol"),
  };
  expect(waiting.drawn).toBe("ACME"); // NOVA's bars and book are still on their way.
  expect(waiting.title).toContain("ACME");
  expect(waiting.book).not.toMatch(/No (asks|bids|depth)/); // Unknown is not empty.
  await expect(chart).toHaveAttribute("data-symbol", "NOVA");
  await expect(title).toContainText("NOVA");

  await request.post(`${API_URL}/api/simulations/${id}/speed`, { data: { speed: 100 } });
  await lifecycle(request, id, "resume");
  const recorded = await recordChart(page);
  await chooseInterval(page, "1s");
  await expect(chart).toHaveAttribute("data-interval", "1");
  const bars = Number(await chart.getAttribute("data-bars"));
  await expect
    .poll(async () => Number(await chart.getAttribute("data-bars")))
    .toBeGreaterThan(bars + 200);
  await lifecycle(request, id, "pause");
  const counts = (await recorded())
    .filter((state) => state.series === "NOVA|1")
    .map((state) => state.bars);
  expect(counts).toEqual([...counts].sort((a, b) => a - b));
});

test("older bars, a reconnection and a round trip leave the view exactly where it was", async ({
  page,
  request,
}) => {
  await steppedMarket(request);
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/history\?/, async (route) => {
    await released;
    await route.continue();
  });
  let drop: () => void = () => {};
  await page.routeWebSocket(/\/stream/, (socket) => {
    const server = socket.connectToServer();
    drop = () => {
      void server.close();
      void socket.close({ code: 1012 });
    };
  });
  await page.goto(latestMarket());
  const chart = page.getByTestId("chart");
  const plot = chart.locator("canvas").first();
  /** Where the candles are: the columns and rows of every pixel in a candle's colour. (The
   * library moves its time labels, and their grid lines, when older bars arrive.) */
  const picture = async () => {
    await page.waitForTimeout(300); // The library paints on the next frames.
    return plot.evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      const pixels: string[] = [];
      for (let i = 0; i < data.length; i += 4) {
        const colour = `${data[i]},${data[i + 1]},${data[i + 2]}`;
        if (colour === "47,185,138" || colour === "239,82,96") pixels.push(`${i}`);
      }
      return pixels.join(" ");
    });
  };
  await expect(chart).toHaveAttribute("data-bars", "150"); // What the stream brings.
  await expect(chart).toHaveAttribute("data-news", /\d/);
  const first = await picture();
  expect(first.length).toBeGreaterThan(1_000);
  release();
  await expect.poll(async () => Number(await chart.getAttribute("data-bars"))).toBeGreaterThan(150);
  expect(await picture()).toBe(first);

  // The same for a view the user has scrolled back.
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + 100, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 400, box.y + 100, { steps: 5 });
  await page.mouse.up();
  await page.mouse.move(box.x + 100, box.y - 60); // Off the chart: no crosshair.
  const scrolled = await picture();
  expect(scrolled).not.toBe(first);
  drop();
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "reconnecting");
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  expect(await picture()).toBe(scrolled);
  await page.locator('[data-testid="market-row"][data-symbol="NOVA"]').click();
  await expect(chart).toHaveAttribute("data-symbol", "NOVA");
  expect(await picture()).not.toBe(scrolled);
  await page.locator('[data-testid="market-row"][data-symbol="ACME"]').click();
  await expect(chart).toHaveAttribute("data-symbol", "ACME");
  expect(await picture()).toBe(scrolled);
});

test("bars missed while disconnected are filled in, without the chart losing any", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, 8_000);
  let connections = 0;
  let drop: () => void = () => {};
  let blocked = false;
  await page.routeWebSocket(/\/stream/, (socket) => {
    connections += 1;
    if (blocked) {
      void socket.close({ code: 1012 });
      return;
    }
    const server = socket.connectToServer();
    drop = () => {
      void server.close();
      void socket.close({ code: 1012 });
    };
  });
  await page.goto(latestMarket());
  const chart = page.getByTestId("chart");
  const before = await getJson<BarOut[]>(request, history(simulation, "ACME", 5));
  await expect(chart).toHaveAttribute("data-bars", String(before.length));
  const recorded = await recordChart(page);

  blocked = true;
  drop();
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "reconnecting");
  await step(request, simulation.id, 20_000); // Further than the stream's own bars reach.
  const after = await getJson<BarOut[]>(request, history(simulation, "ACME", 5));
  expect(after.length - before.length).toBeGreaterThan(150);
  blocked = false;
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await expect(chart).toHaveAttribute("data-bars", String(after.length));
  await expectLegend(page, after.at(-1)!, 2);
  expect(connections).toBeGreaterThan(1);
  const counts = (await recorded()).map((state) => state.bars);
  expect(counts).toEqual([...counts].sort((a, b) => a - b));
  expect(Math.min(...counts)).toBe(before.length);
});

test("a running market streams its bars: the page asks for each thing once", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, 8_000);
  await lifecycle(request, simulation.id, "resume");
  await request.post(`${API_URL}/api/simulations/${simulation.id}/speed`, {
    data: { speed: 10 },
  });
  const requests: string[] = [];
  page.on("request", (sent) => {
    const url = new URL(sent.url());
    if (url.pathname.startsWith("/api/")) requests.push(url.pathname);
  });
  const times = (path: string) => requests.filter((sent) => sent === path).length;
  await page.goto(latestMarket());
  const chart = page.getByTestId("chart");
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await expect(page.getByTestId("stat-trades")).not.toHaveText("—");
  expect(times("/api/simulations")).toBe(1);
  expect(times(`/api/simulations/${simulation.id}`)).toBeLessThanOrEqual(1);

  const bars = Number(await chart.getAttribute("data-bars"));
  await expect
    .poll(async () => Number(await chart.getAttribute("data-bars")))
    .toBeGreaterThan(bars + 6);
  expect(times("/api/markets/ACME/history")).toBeLessThanOrEqual(1);
  expect(times("/api/simulations")).toBe(1);
  await lifecycle(request, simulation.id, "pause");
});

test("a hidden tab stops asking and streaming, and catches up when shown", async ({
  page,
  request,
}) => {
  await page.clock.install();
  const simulation = await steppedMarket(request, 8_000);
  await lifecycle(request, simulation.id, "resume");
  let open = 0;
  page.on("websocket", (socket) => {
    if (!socket.url().includes("/stream")) return;
    open += 1;
    socket.on("close", () => (open -= 1));
  });
  let requests = 0;
  page.on("request", (sent) => (requests += sent.url().includes("/api/") ? 1 : 0));
  await page.goto(latestMarket());
  const connection = page.getByTestId("connection");
  const chart = page.getByTestId("chart");
  await expect(connection).toHaveAttribute("data-state", "live");
  await expect.poll(() => open).toBe(1);
  await expect(chart).not.toHaveAttribute("data-bars", "0");

  const show = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await show(true);
  await page.clock.runFor(20_000);
  await show(false); // A glance at another tab: nothing changes.
  await page.clock.runFor(20_000);
  await expect(connection).toHaveAttribute("data-state", "live");
  await show(true);
  await page.clock.runFor(31_000);
  await expect(connection).toHaveAttribute("data-state", "paused");
  await expect.poll(() => open).toBe(0);
  await page.waitForTimeout(500); // Whatever was already under way.
  requests = 0;
  await page.clock.runFor(60_000);
  expect(requests).toBe(0);

  await lifecycle(request, simulation.id, "pause");
  await step(request, simulation.id, 4_000);
  await show(false);
  await expect(connection).toHaveAttribute("data-state", "live");
  const bars = await getJson<BarOut[]>(request, history(simulation, "ACME", 5));
  await expect(chart).toHaveAttribute("data-bars", String(bars.length));
  await expectLegend(page, bars.at(-1)!, 2);
});
