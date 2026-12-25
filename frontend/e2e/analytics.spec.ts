/** The analytics view, and watching an agent. Every value is checked against the REST API. */
import { expect, test, type Page } from "@playwright/test";

import { fmtNumber, fmtSigned } from "../src/lib/format";
import type { AgentOut, TimeseriesOut, TradeOut } from "../src/lib/types";
import { API_URL } from "../playwright.config";
import { getJson, latestMarket, step, steppedMarket } from "./api";

async function openAnalytics(page: Page) {
  await page.goto(latestMarket());
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
  await page.locator("[role=tab]:visible", { hasText: "Analytics" }).click();
  await expect(page.getByTestId("analytics-charts")).toBeVisible();
}

const value = (page: Page, chart: string) =>
  page.getByTestId(`analytics-${chart}`).locator('[data-field="value"]');

test("the curves show what the backend measured, and follow the run", async ({ page, request }) => {
  const simulation = await steppedMarket(request, 6_000);
  await openAnalytics(page);
  const path = `/api/simulations/${simulation.id}/timeseries?symbol=ACME`;
  const check = async () => {
    const series = await getJson<TimeseriesOut>(request, path);
    const charts = page.getByTestId("analytics-charts");
    await expect(charts).toHaveAttribute("data-points", String(series.times.length));
    const market = series.markets[0];
    await expect(value(page, "spread")).toContainText(fmtNumber(market?.spread_bps.at(-1), 2));
    await expect(value(page, "volatility")).toContainText(
      `${fmtNumber((market?.volatility_per_hour.at(-1) ?? 0) * 100, 2)}%`,
    );
    for (const { strategy, average_pnl, total_pnl } of series.strategies) {
      const label = page.locator(`[data-testid="pnl-label"][data-strategy="${strategy}"]`);
      if (strategy === "environment" || strategy === "manual") {
        await expect(label).toHaveCount(0); // You have not traded, and nobody runs the other.
        continue;
      }
      const pnl = label.locator('[data-field="pnl"]');
      await expect(pnl).toHaveText(fmtSigned(average_pnl.at(-1), 0));
      await page.getByRole("radio", { name: "Total" }).click();
      await expect(pnl).toHaveText(fmtSigned(total_pnl.at(-1), 0));
      await page.getByRole("radio", { name: "Per agent" }).click();
    }
  };
  await check();
  await step(request, simulation.id, 6_000);
  await check();

  // Another market's curves replace this one's, under its name; the profits are everyone's.
  await page.locator('[data-testid="market-row"][data-symbol="QUANT"]').click();
  await expect(page.getByTestId("analytics-charts")).toHaveAttribute("data-symbol", "QUANT");
  await expect(page.getByTestId("analytics-spread")).toContainText("QUANT spread");
});

test("a crosshair reads every chart at the same time", async ({ page, request }) => {
  const simulation = await steppedMarket(request, 6_000);
  const series = await getJson<TimeseriesOut>(
    request,
    `/api/simulations/${simulation.id}/timeseries?symbol=ACME`,
  );
  await openAnalytics(page);
  const spreads = series.markets[0]?.spread_bps ?? [];
  const last = `${fmtNumber(spreads.at(-1), 2)} bps`;
  const chart = page.getByTestId("pnl-chart");
  await chart.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(value(page, "spread")).toHaveText(`${fmtNumber(spreads[11], 2)} bps`);
  await expect(chart).toHaveAttribute("aria-valuenow", String(series.times[11]));
  await expect(chart).toHaveAttribute("aria-valuetext", /Fundamental .*into the run/);
  await page.keyboard.press("Escape");
  await expect(value(page, "spread")).toHaveText(last);

  const box = (await chart.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
  await expect(value(page, "pnl")).toHaveText(/^\d\d:\d\d:\d\d$/);
  await page.mouse.move(0, 0);
  await expect(value(page, "pnl")).toHaveText(/^after /);
});

test("a hidden view asks for nothing, and an open one only for what is new", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, 6_000);
  const asked: URL[] = [];
  page.on("request", (sent) => {
    const url = new URL(sent.url());
    if (url.pathname.endsWith("/timeseries")) asked.push(url);
  });
  await page.goto(latestMarket());
  await expect(page.getByTestId("leaderboard-row").first()).toBeVisible();
  expect(asked).toHaveLength(0);
  await page.getByRole("tab", { name: "Analytics" }).click();
  await expect(page.getByTestId("analytics-charts")).toBeVisible();
  expect(asked.some((url) => !url.searchParams.has("after_seconds"))).toBe(true);
  asked.length = 0;
  await step(request, simulation.id, 500);
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(asked.every((url) => url.searchParams.has("after_seconds"))).toBe(true);
});

test("an agent is watched from its row or its detail", async ({ page, request }) => {
  const simulation = await steppedMarket(request, 6_000);
  const agents = await getJson<AgentOut[]>(request, `/api/agents?simulation_id=${simulation.id}`);
  const maker = agents.find((agent) => agent.strategy === "market_maker");
  if (maker === undefined) throw new Error("no market maker");
  const symbol = maker.symbols[0] ?? "";
  const own = await getJson<TradeOut[]>(
    request,
    `/api/markets/${symbol}/trades?simulation_id=${simulation.id}&participant_id=${maker.id}&limit=1000`,
  );
  expect(own.length).toBeGreaterThan(5);
  await page.goto(latestMarket());
  const row = page.locator(`[data-testid="leaderboard-row"][data-agent-id="${maker.id}"]`);
  await row.hover();
  await row.getByTestId("row-watch").click();

  // The chart turns to its market and has every trade of its, not only the streamed ones.
  const chip = page.getByTestId("watch-chip");
  await expect(page.getByTestId("chart")).toHaveAttribute("data-symbol", symbol);
  await expect(chip).toContainText(`MM-${maker.id}`);
  await expect(chip).toHaveAttribute("data-trades", String(own.length));
  await page.getByRole("radio", { name: `MM-${maker.id}` }).click();
  const rows = page.getByTestId("tape-row");
  await expect(rows.first()).toContainText(`MM-${maker.id}`);
  expect(await rows.count()).toBe(
    await page.locator("[data-testid=tape-row][data-watched]").count(),
  );

  await chip.getByRole("button", { name: `Stop watching MM-${maker.id}` }).click();
  await expect(chip).toBeHidden();
  await expect(page.locator("[data-watched]")).toHaveCount(0);

  await row.focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("agent-watch").click();
  await expect(page.getByTestId("agent-drawer")).toBeHidden();
  await expect(chip).toBeVisible();
});

test("a watched agent's trades stay on the chart and the tape at full speed", async ({
  page,
  request,
}) => {
  const simulation = await steppedMarket(request, 6_000);
  const agents = await getJson<AgentOut[]>(request, `/api/agents?simulation_id=${simulation.id}`);
  const maker = agents.find((agent) => agent.strategy === "market_maker")!;
  const symbol = maker.symbols[0]!;
  // Only the first answer has any: from there on, the stream alone has to be enough.
  let answers = 0;
  await page.route(/participant_id=/, (route) =>
    answers++ === 0 ? route.fallback() : route.fulfill({ json: [] }),
  );
  await page.goto(latestMarket());
  const row = page.locator(`[data-testid="leaderboard-row"][data-agent-id="${maker.id}"]`);
  await row.hover();
  await row.getByTestId("row-watch").click();
  await page.getByRole("radio", { name: `MM-${maker.id}` }).click();
  const url = `${API_URL}/api/simulations/${simulation.id}`;
  await request.post(`${url}/speed`, { data: { speed: 100 } });
  await request.post(`${url}/resume`);
  await page.waitForTimeout(4_000); // Many times what the stream's own tape spans.
  await request.post(`${url}/pause`);
  const own = await getJson<TradeOut[]>(
    request,
    `/api/markets/${symbol}/trades?simulation_id=${simulation.id}&participant_id=${maker.id}&limit=1000`,
  );
  await expect(page.getByTestId("watch-chip")).toHaveAttribute("data-trades", String(own.length));
  await expect(page.getByTestId("tape-row")).toHaveCount(Math.min(100, own.length));
});

test("a market without analytics says so, and is not asked again", async ({ page, request }) => {
  await request.post(`${API_URL}/api/simulations`, {
    data: {
      instruments: [{ symbol: "SOLO", tick_size: 0.01, reference_price: 100 }],
      duration_seconds: 600,
    },
  });
  let asked = 0;
  page.on("request", (sent) => {
    if (sent.url().includes("/timeseries")) asked += 1;
  });
  await page.goto(latestMarket());
  await page.getByRole("tab", { name: "Analytics" }).click();
  await expect(page.getByTestId("standings")).toContainText("nothing to analyse");
  const before = asked;
  await page.waitForTimeout(6_000);
  expect(asked).toBe(before);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("the charts are readable, and a finger scrolls past them", async ({ page, request }) => {
    await steppedMarket(request, 6_000);
    await openAnalytics(page);
    const pnl = page.getByTestId("analytics-pnl");
    expect((await pnl.boundingBox())!.width).toBeGreaterThan(360);
    const chart = (await page.getByTestId("pnl-chart").boundingBox())!;
    const session = await page.context().newCDPSession(page);
    await session.send("Input.synthesizeScrollGesture", {
      x: 150,
      y: chart.y + 60,
      yDistance: -250,
      gestureSourceType: "touch",
    });
    await expect(page.getByTestId("analytics-spread")).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);
  });
});
