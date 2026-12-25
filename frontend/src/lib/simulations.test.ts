import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Api } from "./api";
import { loadSimulation, loadSimulations, useSimulations } from "./simulations";
import type { SimulationOut } from "./types";

const simulation = (id: string, state = "running") => ({ id, state }) as SimulationOut;

function fakeApi(list: () => Promise<SimulationOut[]>) {
  return {
    baseUrl: "http://test",
    listSimulations: vi.fn(list),
    getSimulation: vi.fn((id: string) => Promise.resolve(simulation(id, "paused"))),
  };
}
const asApi = (api: ReturnType<typeof fakeApi>) => api as unknown as Api;

describe("the shared simulations", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {});
    useSimulations.setState({ list: undefined, listError: null, details: {}, received: {} });
  });

  it("asks for the list once, however many ask, and has the details from it", async () => {
    const api = fakeApi(() => Promise.resolve([simulation("a"), simulation("b")]));
    const [first, second] = await Promise.all([
      loadSimulations(asApi(api)),
      loadSimulations(asApi(api)),
    ]);
    expect(first).toBe(second);
    expect(api.listSimulations).toHaveBeenCalledTimes(1);
    expect(await loadSimulation(asApi(api), "a", 1_000)).toEqual(simulation("a"));
    expect(api.getSimulation).not.toHaveBeenCalled();
    expect(await loadSimulation(asApi(api), "a", -1)).toEqual(simulation("a", "paused"));
    expect(useSimulations.getState().details.a?.state).toBe("paused");
    await loadSimulations(asApi(api)); // Later: a new request.
    expect(api.listSimulations).toHaveBeenCalledTimes(2);
  });

  it("uses the request made before the application loaded, once", async () => {
    const api = fakeApi(() => Promise.resolve([simulation("later")]));
    window.__early = { simulations: Promise.resolve([simulation("early")]) };
    expect(await loadSimulations(asApi(api))).toEqual([simulation("early")]);
    expect(await loadSimulations(asApi(api))).toEqual([simulation("later")]);

    window.__early = { simulations: Promise.reject(new Error("asleep")) };
    expect(await loadSimulations(asApi(api))).toEqual([simulation("later")]);
  });

  it("keeps the last list and says why a refresh failed", async () => {
    const api = fakeApi(() => Promise.resolve([simulation("a")]));
    await loadSimulations(asApi(api));
    api.listSimulations.mockRejectedValueOnce(new Error("down"));
    await expect(loadSimulations(asApi(api))).rejects.toThrow("down");
    expect(useSimulations.getState().list).toEqual([simulation("a")]);
    expect(useSimulations.getState().listError?.message).toBe("down");
    await loadSimulations(asApi(api));
    expect(useSimulations.getState().listError).toBeNull();
  });
});
