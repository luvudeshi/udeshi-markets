/**
 * The way in: the start screen, the market in the address, and what is said when the server is
 * asleep, the market is warming up, or it is gone or finished.
 */
import { spawn } from "node:child_process";

import { expect, test, type Page } from "@playwright/test";

import type { PresetOut, SimulationOut } from "../src/lib/types";
import { API_URL } from "../playwright.config";
import {
  createSimulation,
  deleteAll,
  getJson,
  latestMarket,
  lifecycle,
  openMenu,
  SMALL_MARKET,
  step,
  steppedMarket,
} from "./api";

const simulations = (request: Parameters<typeof getJson>[0]) =>
  getJson<SimulationOut[]>(request, "/api/simulations");
const shown = (page: Page) => new URL(page.url()).searchParams.get("sim");

async function live(page: Page) {
  await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "live");
}

test("one button opens a warmed-up market, which a reload returns to", async ({
  page,
  request,
}) => {
  await deleteAll(request);
  await page.goto("/");
  const start = page.getByTestId("start");
  await expect(start).toContainText("A stock market run entirely by programs");
  await expect(page.getByTestId("sim-controls")).toBeHidden();
  const [liquid, ...others] = await getJson<PresetOut[]>(request, "/api/presets");
  await expect(page.getByTestId("preset")).toHaveCount(others.length);
  for (const preset of others) await expect(start).toContainText(preset.summary);

  await page.getByTestId("quick-start").click();
  await expect(start).toBeHidden();
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  await expect(page.getByTestId("stage")).toHaveCount(0);
  // Open, it is full: it has already traded for the length of the warm-up.
  await expect(page.getByTestId("book-bid-row").first()).toBeVisible();
  await expect(page.getByTestId("tape-row").first()).toBeVisible();
  expect(Number(await page.getByTestId("chart").getAttribute("data-bars"))).toBeGreaterThan(20);
  const [created, ...rest] = await simulations(request);
  expect(rest).toEqual([]);
  expect(created).toMatchObject({
    name: liquid!.name,
    speed: liquid!.request.speed,
    warmup_seconds: liquid!.request.warmup_seconds,
    state: "running",
  });
  expect(shown(page)).toBe(created!.id);

  // Another visitor's newer market changes nothing: neither here, nor at the bare address.
  await steppedMarket(request, 1_000);
  await page.reload();
  await live(page);
  expect(shown(page)).toBe(created!.id);
  await page.goto("/");
  await live(page);
  expect(shown(page)).toBe(created!.id);

  // Deleting it (a second click confirms) leads to the start screen, not to somebody else's.
  await openMenu(page);
  await page.getByTestId("sim-delete").click();
  await expect(page.getByTestId("sim-delete")).toHaveText("Confirm delete");
  await page.getByTestId("sim-delete").click();
  await expect(start).toBeVisible();
  await expect(page.getByTestId("lost-notice")).toHaveCount(0);
  expect((await simulations(request)).map((item) => item.id)).not.toContain(created!.id);
  await page.reload();
  await expect(start).toBeVisible();
});

test("on a slow device too, the chart opens on the newest bars", async ({ page }) => {
  // Bars that come between the first and the frame that shows it: they were left out of sight.
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      window.setTimeout(() => request(callback), 400) as unknown as number;
    window.cancelAnimationFrame = (handle) => window.clearTimeout(handle);
  });
  await page.goto("/?new");
  await page.getByTestId("quick-start").click();
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  await expect(page.getByTestId("stage")).toHaveCount(0);
  const box = (await page.getByTestId("chart").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 3);
  const seconds = (text: string) => text.split(":").reduce((sum, part) => sum * 60 + +part, 0);
  const pointedAt = page.getByTestId("chart-legend").locator("span").first();
  const clock = page.getByTestId("sim-clock");
  await expect
    .poll(async () => {
      const [bar, now] = await Promise.all([pointedAt.innerText(), clock.innerText()]);
      return seconds(now.slice(0, 8)) - seconds(bar.slice(0, 8));
    })
    .toBeGreaterThan(20); // The crosshair is on a bar, not on the newest by default.
  const [bar, now] = await Promise.all([pointedAt.innerText(), clock.innerText()]);
  expect(seconds(now.slice(0, 8)) - seconds(bar.slice(0, 8))).toBeLessThan(110);
});

test("a preset opens under its name, and Back leads out of it", async ({ page }) => {
  await page.goto("/");
  await page.locator('[data-testid="preset"][data-preset="thin"]').click();
  await live(page);
  await expect(page.getByTestId("stage")).toHaveCount(0);
  await openMenu(page);
  await expect(page.getByTestId("sim-picker").locator("option:checked")).toContainText(
    "Thin market",
  );
  await page.keyboard.press("Escape");
  const id = shown(page);
  await page.goBack();
  await expect(page.getByTestId("start")).toBeVisible();
  await expect(page.getByTestId("own-market").first()).toContainText("Thin market");
  await page.goForward();
  await live(page);
  expect(shown(page)).toBe(id);
  await page.getByRole("link", { name: "Terminal" }).click(); // Home, from here.
  await expect(page.getByTestId("start")).toBeVisible();
});

test("a visitor meets nobody else's market unasked, but may watch one", async ({
  page,
  request,
}) => {
  await deleteAll(request);
  const { id } = await createSimulation(request, { ...SMALL_MARKET, speed: 1, name: "Theirs" });
  await lifecycle(request, id, "start");
  await page.goto("/");
  await expect(page.getByTestId("start")).toBeVisible();
  const row = page.getByTestId("running-market");
  await expect(row).toContainText("Theirs");
  await expect(row).toContainText("nobody watching"); // It runs on: this server rests nothing.
  await row.click();
  await live(page);
  expect(shown(page)).toBe(id);
});

test("the address carries the market and the symbol, and Share copies it", async ({
  page,
  request,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { id } = await steppedMarket(request, 8_000);
  await page.goto(`/?sim=${id}&symbol=QUANT`);
  const chart = page.getByTestId("chart");
  await expect(chart).toHaveAttribute("data-symbol", "QUANT");
  await page.locator('[data-testid="market-row"]').filter({ hasText: "ORBIT" }).click();
  await expect(page).toHaveURL(`/?sim=${id}&symbol=ORBIT`);
  await page.getByTestId("share").click();
  await expect(page.getByTestId("toast")).toContainText("Link copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());

  // It survives a look at the other page, and a symbol that does not exist is let go.
  await page.getByRole("link", { name: "Experiments" }).click();
  await expect(page).toHaveURL(/experiments/);
  await page.getByRole("link", { name: "Terminal" }).click();
  await expect(page).toHaveURL(`/?sim=${id}&symbol=ORBIT`);
  await page.goto(`/?sim=${id}&symbol=NOPE`);
  await expect(chart).toHaveAttribute("data-symbol", "ACME");
  await expect(page).toHaveURL(`/?sim=${id}`);
});

test("while the server wakes, a market can be asked for, and then opens", async ({
  page,
  request,
}) => {
  await deleteAll(request);
  let wake: () => void = () => {};
  const awake = new Promise<void>((resolve) => (wake = resolve));
  let down = true;
  await page.route(/\/api\//, async (route) => {
    // The first requests hang, as they do at a host that is starting the server.
    await awake;
    if (down) await route.abort("connectionrefused");
    else await route.continue();
  });
  await page.goto("/");
  const waking = page.getByTestId("waking");
  await expect(waking).toContainText("Waking the exchange");
  await expect(waking).toContainText(/[2-9] s/);
  await page.getByTestId("quick-start").click();
  await expect(waking).toContainText("Your market opens as soon as it answers");
  wake();
  await page.waitForTimeout(1_500);
  await expect(waking).toBeVisible(); // Refused, it is still waking.
  down = false;
  await live(page);
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  expect(await simulations(request)).toHaveLength(1);
});

test("a market asked for from a sleeping server is waited for, or left", async ({ page }) => {
  await page.route(/\/api\//, () => {}); // Never answered.
  await page.routeWebSocket(/\/stream/, () => {});
  await page.goto("/?sim=0123456789ab");
  const card = page.getByTestId("stage-waking");
  await expect(card).toContainText("This market opens by itself, if the server still has it");
  await expect(card).toContainText(/[4-9] s/);
  await card.getByRole("button", { name: "Go to the start screen" }).click();
  // The same wait, not another one.
  await expect(page.getByTestId("start").getByTestId("waking")).toContainText(/([4-9]|1\d) s/, {
    timeout: 3_000,
  });
});

test("one press opens one market, even if the server falls silent meanwhile", async ({ page }) => {
  let created = 0;
  let silent = false;
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`${API_URL}/api/simulations`, async (route) => {
    if (route.request().method() === "POST") {
      created += 1;
      silent = true;
      await answered;
      await route.continue();
    } else if (silent) await route.abort("connectionrefused");
    else await route.continue();
  });
  await page.goto("/");
  await expect(page.getByTestId("preset").first()).toBeVisible();
  await page.getByTestId("quick-start").click();
  await expect(page.getByTestId("waking")).toBeVisible(); // Its lists are refused.
  silent = false;
  await expect(page.getByTestId("waking")).toBeHidden();
  await page.waitForTimeout(500);
  expect(created).toBe(1);
  answer();
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  expect(created).toBe(1);
});

test("what to look at in a preset stays until it is put away", async ({ page, request }) => {
  const [liquid] = await getJson<PresetOut[]>(request, "/api/presets");
  await page.goto("/");
  await page.getByTestId("quick-start").click();
  await expect(page.getByTestId("stage")).toHaveCount(0);
  const hint = page.getByTestId("hint");
  await expect(hint).toContainText(liquid!.watch);
  await page.setViewportSize({ width: 375, height: 667 });
  const text = hint.locator("p");
  const folded = (await text.boundingBox())!.height;
  await hint.getByRole("button", { name: "More" }).click();
  expect((await text.boundingBox())!.height).toBeGreaterThan(folded);
  await hint.getByRole("button", { name: "Put away" }).click();
  await expect(hint).toHaveCount(0);

  // A market that was only set up is listed on the start screen too.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId("new-simulation").click();
  await page.getByLabel("Start from").selectOption("Thin market");
  await page.getByLabel("Name", { exact: true }).fill("For later");
  await expect(page.getByLabel("Start from")).toHaveValue("thin"); // Renamed, but still that.
  await page.locator("[name=startNow]").uncheck();
  await page.getByTestId("sim-create").click();
  await expect(page.getByTestId("sim-start")).toBeEnabled();
  await page.getByRole("link", { name: "Terminal" }).click();
  const later = page.getByTestId("own-market").filter({ hasText: "For later" });
  await expect(later).toContainText("not started yet");
});

test("a warm-up shows its progress, and then the whole market", async ({ page, request }) => {
  await createSimulation(request, { ...SMALL_MARKET, speed: 1, warmup_seconds: 120 });
  // The stream says it is warming up, until it is let go.
  let release: () => void = () => {};
  await page.routeWebSocket(/\/stream/, (socket) => {
    const server = socket.connectToServer();
    let open = false;
    const held: (string | Buffer)[] = [];
    server.onMessage((message) => {
      if (open) return socket.send(message);
      const [first] = JSON.parse(String(message)) as { type: string; simulation?: object }[];
      if (first?.type !== "snapshot" || held.length > 0) return void held.push(message);
      const warming = { state: "running", warming: true, time_seconds: 60 };
      Object.assign(first.simulation!, warming);
      socket.send(JSON.stringify([first]));
      held.push(message);
    });
    release = () => {
      open = true;
      for (const message of held.slice(1)) socket.send(message);
    };
  });
  await page.goto(latestMarket());
  const card = page.getByTestId("opening");
  await expect(card).toContainText("00:01:00 / 00:02:00");
  await expect(card.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "60");
  await expect(page.locator("main")).toHaveAttribute("inert", "");
  await lifecycle(request, shown(page)!, "start");
  await page.waitForTimeout(1_500);
  release();
  await expect(card).toBeHidden();
  await expect(page.locator("main")).not.toHaveAttribute("inert");
  await expect(page.getByTestId("book-bid-row").first()).toBeVisible();
});

test("a market that disappears says so, stops asking, and can be replayed", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await page.locator('[data-testid="preset"][data-preset="thin"]').click();
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  await expect(page.getByTestId("stage")).toHaveCount(0);
  const id = shown(page)!;
  await request.delete(`${API_URL}/api/simulations/${id}`);
  const card = page.getByTestId("gone");
  await expect(card).toContainText("This market is gone");
  await expect(page.locator("main")).toHaveAttribute("inert", "");
  await expect(page.getByTestId("tape-row").first()).toBeVisible(); // The last there was.
  await page.waitForTimeout(1_000);
  let asked = 0;
  page.on("request", (sent) => (asked += sent.url().includes(id) ? 1 : 0));
  await page.waitForTimeout(7_000);
  expect(asked).toBe(0);

  await card.getByRole("button", { name: "Replay this one" }).click();
  await live(page);
  await expect(card).toBeHidden();
  const replay = (await simulations(request)).find((item) => item.id === shown(page));
  expect(replay).toMatchObject({ name: "Thin market", seed: 1, warmup_seconds: 120 });

  // Lost while the visitor was away: the start screen says it, and offers the same.
  await page.goto("about:blank");
  await request.delete(`${API_URL}/api/simulations/${replay!.id}`);
  await page.goto("/");
  await expect(page.getByTestId("lost-notice")).toContainText("Your last market is gone");
  await expect(page).toHaveURL("/");
  await page.getByTestId("replay-lost").click();
  await live(page);
  await expect(page.getByTestId("sim-state")).toHaveText("running");
});

test("a link to a market that is gone leads to the start screen", async ({ page }) => {
  await page.goto("/?sim=0123456789ab");
  await expect(page.getByTestId("lost-notice")).toContainText("is gone");
  await expect(page.getByTestId("replay-lost")).toHaveCount(0); // Nothing is known of it.
  await expect(page.getByTestId("quick-start")).toBeVisible();
  await expect(page).toHaveURL("/");
});

test("a market that is gone is known to be, though no close comes through", async ({ page }) => {
  // Render's proxy passes on the server's messages, but not its close.
  await page.routeWebSocket(/\/stream/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => socket.send(message));
    server.onClose(() => {});
  });
  await page.goto("/?sim=0123456789ab");
  await expect(page.getByTestId("lost-notice")).toContainText("is gone");
  await expect(page.getByTestId("quick-start")).toBeVisible();
});

test("a finished market can be run again, or with another seed", async ({ page, request }) => {
  const { id } = await createSimulation(request, {
    ...SMALL_MARKET,
    speed: 1,
    duration_seconds: 130,
    warmup_seconds: 20,
    name: "Short",
  });
  await lifecycle(request, id, "start");
  await lifecycle(request, id, "pause");
  await step(request, id, 50_000);
  await page.goto("/"); // As its own visitor would, so that the tour could be offered.
  await page.evaluate((own) => {
    localStorage.setItem("udeshi:markets", JSON.stringify([{ id: own, key: "k", request: {} }]));
  }, id);
  await page.goto(latestMarket());
  const card = page.getByTestId("ended");
  await expect(card).toBeVisible();
  await page.getByTestId("read-result").click();
  await expect(page.getByTestId("session-banner")).toContainText("Closed at");
  await page.waitForTimeout(6_500);
  await expect(page.getByTestId("tour-offer")).toHaveCount(0); // Nothing moves in it.
  await page.reload();
  const digest = async (of: string) =>
    (await getJson<SimulationOut>(request, `/api/simulations/${of}`)).summary.digest;
  const first = await digest(id);

  await card.getByRole("button", { name: "Run it again" }).click();
  await expect(card).toBeHidden();
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  expect(shown(page)).toBe(id);
  await lifecycle(request, id, "pause");
  await step(request, id, 50_000);
  await expect(card).toBeVisible(); // Another run, another end.
  expect(await digest(id)).toBe(first);

  await card.getByRole("button", { name: "New seed" }).click();
  await expect(card).toBeHidden();
  await live(page);
  const fresh = (await simulations(request)).find((item) => item.id === shown(page));
  expect(fresh).toMatchObject({ name: "Short", duration_seconds: 130, warmup_seconds: 20 });
  expect(fresh!.id).not.toBe(id);
  expect(fresh!.seed).not.toBe(SMALL_MARKET.seed);
});

test("a server with no room says so, and keeps the start screen", async ({ page }) => {
  await page.route(`${API_URL}/api/simulations`, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "server_full", message: "all 4 markets" } }),
        })
      : route.continue(),
  );
  await page.goto("/");
  await page.getByTestId("quick-start").click();
  await expect(page.getByTestId("start-error")).toContainText("Every place on this small server");
  await expect(page.getByTestId("quick-start")).toHaveText("Open the market");
});

test("a slower speed than asked for, and other viewers, are shown", async ({ page, request }) => {
  await createSimulation(request, { ...SMALL_MARKET, speed: 100 });
  await page.routeWebSocket(/\/stream/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      const frame = JSON.parse(String(message)) as { type: string; simulation?: object }[];
      if (frame[0]?.type === "snapshot") {
        Object.assign(frame[0].simulation!, { state: "running", effective_speed: 38, viewers: 3 });
      }
      socket.send(JSON.stringify(frame));
    });
  });
  // Everywhere but on a Mac the keys are written "Ctrl K", which takes more room than "⌘K".
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "platform", { get: () => "Win32" }),
  );
  await page.goto(latestMarket());
  const speed = page.getByTestId("achieved-speed");
  const viewers = page.getByTestId("viewers");
  await expect(speed).toHaveText("38× of 100×");
  await expect(viewers).toContainText("3");
  // The bar has room for both on a laptop too.
  for (const width of [1280, 1360, 1440, 1536, 1600]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(speed).toBeInViewport({ ratio: 1 });
    const [left, right] = [(await speed.boundingBox())!, (await viewers.boundingBox())!];
    expect(left.x + left.width).toBeLessThan(right.x);
    // Clear of the edge, too: another system's fonts can be a little wider.
    const menu = (await page.getByTestId("sim-menu").boundingBox())!;
    expect(width - menu.x - menu.width, `at ${width}`).toBeGreaterThanOrEqual(12);
  }
});

test("storage that is refused costs nothing but the memory of it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
  });
  await page.goto("/");
  await page.getByTestId("quick-start").click();
  await expect(page.getByTestId("sim-state")).toHaveText("running");
  expect(errors).toEqual([]);
});

/** Starts a server of the test's own, answers once it does, and returns how to kill it. */
async function serve(command: string[], url: string, env: Record<string, string>, cwd = ".") {
  const [name, ...options] = command;
  const child = spawn(name!, options, {
    cwd,
    detached: true, // With whatever it starts, so that all of it can be killed.
    stdio: "ignore",
    env: { ...process.env, ...env },
  });
  const answers = () =>
    fetch(url).then(
      (response) => response.ok,
      () => false,
    );
  await expect.poll(answers, { timeout: 60_000 }).toBe(true);
  return () => {
    process.kill(-child.pid!, "SIGKILL");
  };
}

test("a restarted server is waited for, and has lost the market", async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const api = `http://127.0.0.1:${Number(new URL(API_URL).port) + 7}`;
  const web = `http://127.0.0.1:${Number(new URL(baseURL!).port) + 7}`;
  const startApi = () =>
    serve(
      ["uv", "run", "--no-sync", "python", "-m", "udeshi_api"],
      `${api}/api/health`,
      { UDESHI_PORT: new URL(api).port, UDESHI_CORS_ORIGINS: web },
      "..",
    );
  const port = new URL(web).port;
  const stopWeb = await serve(
    ["npm", "run", "start", "--", "--port", port, "--hostname", "127.0.0.1"],
    web,
    { UDESHI_API_URL: api },
  );
  let stopApi = await startApi();
  try {
    await page.goto(web);
    await page.getByTestId("quick-start").click();
    await expect(page.getByTestId("sim-state")).toHaveText("running");
    await expect(page.getByTestId("stage")).toHaveCount(0);
    stopApi();
    await expect(page.getByTestId("lost-banner")).toContainText("Connection lost");
    stopApi = await startApi();
    const card = page.getByTestId("gone");
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Open a new market" }).click();
    await live(page);
    await expect(page.getByTestId("sim-state")).toHaveText("running");
  } finally {
    stopApi();
    stopWeb();
  }
});
