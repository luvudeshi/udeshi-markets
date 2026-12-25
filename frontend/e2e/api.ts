/** Direct calls to the backend, to set up the state a test needs quickly and exactly. */
import type { APIRequestContext, Page } from "@playwright/test";

import type { SimulationCreate, SimulationOut } from "../src/lib/types";
import { API_URL } from "../playwright.config";

/** A speed at which the live runner never moves the clock: the market changes only when a
 * test steps it, so what the page shows is reproducible. */
export const FROZEN = 1e-9;

/** Long enough that stepping it by the default 20,000 events (about 1,000 simulated seconds)
 * leaves it paused mid-run, still accepting orders. */
export const SMALL_MARKET: SimulationCreate = {
  seed: 7,
  speed: FROZEN,
  duration_seconds: 3_600,
  agents: {
    random_traders: 4,
    market_makers: 2,
    momentum_traders: 2,
    fundamental_traders: 2,
    pairs_traders: 1,
  },
};

async function ok<T>(response: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  if (!response.ok()) {
    throw new Error(`${response.status()} ${response.url()}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

let latest: string | null = null;

export async function createSimulation(
  request: APIRequestContext,
  body: SimulationCreate = SMALL_MARKET,
): Promise<SimulationOut> {
  const created = await ok<SimulationOut>(
    await request.post(`${API_URL}/api/simulations`, { data: body }),
  );
  latest = created.id;
  return created;
}

/** The address of the market created last. (`/` alone opens a visitor's own market, and a test's
 * browser has none: it would show the start screen.) */
export function latestMarket(): string {
  if (latest === null) throw new Error("no market was created");
  return `/?sim=${latest}`;
}

/** An exchange with no markets at all. */
export async function deleteAll(request: APIRequestContext): Promise<void> {
  for (const { id } of await getJson<SimulationOut[]>(request, "/api/simulations")) {
    const response = await request.delete(`${API_URL}/api/simulations/${id}`);
    if (response.status() !== 204) throw new Error(`could not delete ${id}`);
  }
}

export async function lifecycle(
  request: APIRequestContext,
  id: string,
  action: "start" | "pause" | "resume" | "stop" | "reset",
): Promise<SimulationOut> {
  return ok(await request.post(`${API_URL}/api/simulations/${id}/${action}`));
}

export async function step(
  request: APIRequestContext,
  id: string,
  events: number,
): Promise<SimulationOut> {
  return ok(await request.post(`${API_URL}/api/simulations/${id}/step`, { data: { events } }));
}

/** A small market, started, paused and advanced by ``events`` events: deterministic. */
export async function steppedMarket(
  request: APIRequestContext,
  events = 20_000,
  body: SimulationCreate = SMALL_MARKET,
): Promise<SimulationOut> {
  const simulation = await createSimulation(request, body);
  await lifecycle(request, simulation.id, "start");
  await lifecycle(request, simulation.id, "pause");
  return step(request, simulation.id, events);
}

export async function getJson<T>(request: APIRequestContext, path: string): Promise<T> {
  return ok(await request.get(`${API_URL}${path}`));
}

/** Opens the top bar's simulation menu: the picker, stop, reset (while paused) and delete. */
export async function openMenu(page: Page): Promise<void> {
  await page.getByTestId("sim-menu").click();
  await page.getByTestId("sim-picker").waitFor();
}
