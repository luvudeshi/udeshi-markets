import { expect, test } from "@playwright/test";

import { API_URL } from "../playwright.config";
import { fmtDf, fmtDifference, fmtMetric, fmtP, fmtT } from "../src/components/experiments/format";
import type { ComparisonResultOut, ExperimentDetailOut, ExperimentOut } from "../src/lib/types";
import { getJson } from "./api";

test("a sweep runs in the background, then is summarised, plotted and compared", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const name = `e2e sweep ${Date.now()}`;
  await page.goto("/experiments");
  await page.getByRole("tab", { name: "Design your own" }).click();

  const form = page.getByTestId("experiment-form");
  const fill = (label: string, value: string) =>
    form.getByLabel(label, { exact: true }).fill(value);
  await fill("Name", name);
  await fill("Runs", "2");
  await fill("Duration (s)", "20");
  await fill("Random", "2");
  await fill("Market makers", "1");
  await fill("Momentum", "1");
  await fill("Fundamental", "1");
  await fill("Pairs", "0");
  await form.getByRole("button", { name: "+ Add a setting" }).click();
  await expect(form.getByLabel("Sweep setting 1")).toHaveValue("population.market_makers");
  await form.getByLabel("Sweep values 1").fill("1, 3");
  await page.getByTestId("experiment-create").click();

  // The new experiment is listed and selected, and its status follows the backend's.
  const row = page.getByTestId("experiment-row").filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("data-status", "completed", { timeout: 150_000 });
  const id = await row.getAttribute("data-id");
  if (id === null) throw new Error("the experiment row has no id");

  const detail = page.getByTestId("experiment-detail");
  await expect(detail).toHaveAttribute("data-id", id);
  await expect(detail.getByTestId("experiment-status")).toHaveText("completed");
  await expect(detail.getByTestId("points-row")).toHaveCount(2);
  await expect(detail.getByTestId("distribution-point")).toHaveCount(2);

  // Everything shown is the backend's summary, formatted.
  const rest = await getJson<ExperimentDetailOut>(request, `/api/experiments/${id}`);
  expect(rest.status).toBe("completed");
  expect(rest.results.map((point) => point.parameters)).toEqual([
    { "population.market_makers": 1 },
    { "population.market_makers": 3 },
  ]);
  const spread = (point: number) => {
    const found = rest.results[point]?.summary.find((s) => s.metric === "spread_bps");
    if (found === undefined) throw new Error(`no spread_bps summary for point ${point}`);
    return found;
  };
  await expect(page.getByTestId("distribution-chart")).toHaveAttribute("data-metric", "spread_bps");
  for (const point of [0, 1]) {
    await expect(
      detail.locator(`[data-testid="distribution-point"][data-point="${point}"]`),
    ).toHaveAttribute("data-count", String(spread(point).count));
  }
  const summaryRow = detail.getByTestId("summary-table").locator('[data-metric="spread_bps"]');
  for (const point of [0, 1]) {
    await detail.getByTestId("points-row").nth(point).click();
    await expect(summaryRow.locator('[data-column="mean"]')).toHaveText(
      fmtMetric(spread(point).mean),
    );
    await expect(summaryRow.locator('[data-column="median"]')).toHaveText(
      fmtMetric(spread(point).median),
    );
    await expect(summaryRow.locator('[data-column="stdev"]')).toHaveText(
      fmtMetric(spread(point).stdev),
    );
  }

  await expect(detail.getByRole("link", { name: "Runs CSV" })).toHaveAttribute(
    "href",
    `${API_URL}/api/experiments/${id}/runs.csv`,
  );
  await expect(detail.getByRole("link", { name: "Summary CSV" })).toHaveAttribute(
    "href",
    `${API_URL}/api/experiments/${id}/summary.csv`,
  );

  // Point 0 against point 1: the backend's Welch tests, row by row.
  const compare = page.getByTestId("compare-panel");
  await compare.getByLabel("Experiment A").selectOption(id);
  await compare.getByLabel("Point A").selectOption("0");
  await compare.getByLabel("Experiment B").selectOption(id);
  await compare.getByLabel("Point B").selectOption("1");
  await compare.getByTestId("compare-run").click();
  const expected = await getJson<ComparisonResultOut>(
    request,
    `/api/experiments/compare?a=${id}&b=${id}&point_a=0&point_b=1`,
  );
  const rows = compare.getByTestId("compare-row");
  await expect(rows).toHaveCount(expected.metrics.length);
  for (const [index, metric] of expected.metrics.entries()) {
    const cells = rows.nth(index);
    await expect(cells).toHaveAttribute("data-metric", metric.metric);
    await expect(cells.locator('[data-column="mean_a"]')).toHaveText(fmtMetric(metric.mean_a));
    await expect(cells.locator('[data-column="mean_b"]')).toHaveText(fmtMetric(metric.mean_b));
    await expect(cells.locator('[data-column="difference"]')).toHaveText(
      fmtDifference(metric.difference),
    );
    await expect(cells.locator('[data-column="t"]')).toHaveText(fmtT(metric.t));
    await expect(cells.locator('[data-column="df"]')).toHaveText(fmtDf(metric.df));
    await expect(cells.locator('[data-column="p"]')).toHaveText(fmtP(metric.p_value));
    await expect(cells).toHaveAttribute(
      "data-significant",
      String(metric.p_value !== null && metric.p_value < 0.05),
    );
  }
  await expect(compare.getByRole("link", { name: "CSV", exact: true })).toHaveAttribute(
    "href",
    `${API_URL}/api/experiments/compare.csv?a=${id}&b=${id}&point_a=0&point_b=1`,
  );
});

test("the backend's validation errors are shown with the form", async ({ page }) => {
  await page.goto("/experiments");
  await page.getByRole("tab", { name: "Design your own" }).click();
  const form = page.getByTestId("experiment-form");
  await form.getByLabel("Runs", { exact: true }).fill("0");
  await page.getByTestId("experiment-create").click();
  const error = page.getByTestId("experiment-form-error");
  await expect(error).toContainText("validation_error");
  await expect(error).toContainText("runs:");

  // A sweep value that is not a number is caught before anything is sent.
  await form.getByLabel("Runs", { exact: true }).fill("2");
  await form.getByRole("button", { name: "+ Add a setting" }).click();
  await form.getByLabel("Sweep values 1").fill("1, many");
  await page.getByTestId("experiment-create").click();
  await expect(error).toContainText("values must be numbers");
});

test("an experiment is deleted only after confirming", async ({ page, request }) => {
  const created = await request.post(`${API_URL}/api/experiments`, {
    data: { name: `e2e delete ${Date.now()}`, runs: 1, duration_seconds: 5 },
  });
  expect(created.status()).toBe(202);
  const experiment = (await created.json()) as ExperimentOut;

  await page.goto("/experiments");
  const row = page.locator(`[data-testid="experiment-row"][data-id="${experiment.id}"]`);
  await row.click();
  const detail = page.getByTestId("experiment-detail");
  await expect(detail).toHaveAttribute("data-id", experiment.id);
  await detail.getByRole("button", { name: "Delete", exact: true }).click();
  await detail.getByRole("button", { name: "Keep" }).click();
  await expect(row).toHaveCount(1); // Not deleted: the confirmation was declined.

  await detail.getByRole("button", { name: "Delete", exact: true }).click();
  await detail.getByRole("button", { name: "Confirm delete" }).click();
  await expect(row).toHaveCount(0);
  const gone = await request.get(`${API_URL}/api/experiments/${experiment.id}`);
  expect(gone.status()).toBe(404);
});

test("a question is asked in one click and answered in words", async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.goto("/experiments");
  const title = "Do more market makers tighten the spread?";
  const card = page.getByTestId("question").filter({ hasText: title });
  await card.getByRole("button", { name: `Run it: ${title}` }).click();
  await expect(card).toHaveAttribute("data-status", "completed", { timeout: 150_000 });

  const experiments = await getJson<ExperimentOut[]>(request, "/api/experiments");
  const asked = experiments.find((experiment) => experiment.name === title);
  if (asked === undefined) throw new Error("the question was not asked");
  expect(asked.runs_total).toBe(30);
  const result = await getJson<ComparisonResultOut>(
    request,
    `/api/experiments/compare?a=${asked.id}&b=${asked.id}&point_a=0&point_b=2`,
  );
  const spread = result.metrics.find((metric) => metric.metric === "spread_bps");
  await expect(card.getByTestId("question-answer")).toHaveText(
    `Yes ${fmtMetric(spread?.mean_a)} → ${fmtMetric(spread?.mean_b)} bps`,
  );
  const answer = page.getByTestId("answer");
  await expect(answer.getByTestId("answer-verdict")).toHaveText("Yes");
  await expect(answer.getByTestId("answer-finding")).toHaveText(
    `The spread averaged ${fmtMetric(spread?.mean_b)} bps with 15 market makers, against ` +
      `${fmtMetric(spread?.mean_a)} bps with 2 market makers.`,
  );
  await expect(answer.getByTestId("answer-chart")).toHaveAttribute("data-metric", "spread_bps");

  // The answer is there for whoever comes next.
  await page.reload();
  await expect(card.getByTestId("question-answer")).toContainText("Yes");
});

test("a question just asked cannot be asked twice, and stays in view", async ({
  page,
  request,
}) => {
  await page.goto("/experiments");
  const card = page.getByTestId("question").filter({ hasText: "Does a slower connection" });
  await expect(card).toHaveAttribute("data-status", "unasked");
  // The list is slow to notice: the card knows all the same.
  await page.route("**/api/experiments", async (route) => {
    if (route.request().method() === "GET") await new Promise((done) => setTimeout(done, 1_500));
    await route.fallback();
  });
  const answered = page.waitForResponse(
    (response) => response.request().method() === "POST" && response.ok(),
  );
  await card.getByRole("button", { name: /^Run it/ }).click();
  const { id } = (await (await answered).json()) as ExperimentOut;
  await expect(card.getByRole("button", { name: /^Run it/ })).toHaveCount(0, { timeout: 500 });
  await expect(page.getByTestId("experiment-detail")).toHaveAttribute("data-id", id);
  await request.delete(`${API_URL}/api/experiments/${id}`);
});

test("another visitor's experiment does not replace the one being read", async ({
  page,
  request,
}) => {
  const create = async (name: string) => {
    const response = await request.post(`${API_URL}/api/experiments`, {
      data: { name, runs: 1, duration_seconds: 5 },
    });
    return ((await response.json()) as ExperimentOut).id;
  };
  const mine = await create("mine");
  await page.goto("/experiments");
  const detail = page.getByTestId("experiment-detail");
  await expect(detail).toHaveAttribute("data-id", mine);
  const theirs = await create("theirs");
  await expect(page.getByTestId("experiment-list")).toContainText("theirs");
  await expect(detail).toHaveAttribute("data-id", mine);
  for (const id of [mine, theirs]) await request.delete(`${API_URL}/api/experiments/${id}`);
});

test("a refused question says why", async ({ page }) => {
  await page.route("**/api/experiments", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({
      status: 429,
      json: { error: { code: "queue_full", message: "4 experiments are already waiting" } },
    });
  });
  await page.goto("/experiments");
  await page
    .getByTestId("question")
    .getByRole("button", { name: /^Run it: Does news/ })
    .click();
  await expect(page.getByTestId("toast")).toContainText("4 experiments are already waiting");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("an answered question leads to its answer", async ({ page }) => {
    await page.goto("/experiments");
    const card = page.getByTestId("question").filter({ hasText: "tighten the spread" });
    await card.getByRole("button").tap(); // Asked by the test above.
    await expect(page.getByTestId("answer-verdict")).toBeInViewport();
    await page.waitForTimeout(600); // The scroll has ended.
    expect((await page.getByTestId("answer").boundingBox())!.y).toBeLessThan(120);
    expect(
      await page.evaluate(() => {
        const main = document.querySelector("main")!;
        return main.scrollWidth - main.clientWidth;
      }),
    ).toBe(0);
  });
});
