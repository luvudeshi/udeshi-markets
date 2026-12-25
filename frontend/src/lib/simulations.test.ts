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
    expect(await loadSimulation(asApi(api), "a", 0)).toEqual(simulation("a", "paused"));
    expect(useSimulations.getState().details.a?.state).toBe("paused");
    await loadSimulations(asApi(api)); // Later: a new request.
    expect(api.listSimulations).toHaveBeenCalledTimes(2);
  });

  it("does not answer a change with a request made before it", async () => {
    const answers: ((list: SimulationOut[]) => void)[] = [];
    const api = fakeApi(() => new Promise((resolve) => answers.push(resolve)));
    const before = loadSimulations(asApi(api));
    const after = loadSimulations(asApi(api), 1); // "b" was created meanwhile.
    expect(loadSimulations(asApi(api), 1)).toBe(after);
    expect(api.listSimulations).toHaveBeenCalledTimes(2);
    answers[1]?.([simulation("a", "stopped"), simulation("b")]);
    await after;
    answers[0]?.([simulation("a")]); // The older answer comes last, and is not kept.
    await before;
    const { list, details } = useSimulations.getState();
    expect(list?.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(details.a?.state).toBe("stopped");
  });

  it("asks again for details when something happened during a request", async () => {
    const answers: ((simulation: SimulationOut) => void)[] = [];
    const api = fakeApi(() => Promise.resolve([]));
    api.getSimulation.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const first = loadSimulation(asApi(api), "a", 0, "trade 1");
    const second = loadSimulation(asApi(api), "a", 0, "trade 2");
    expect(answers).toHaveLength(2);
    answers[1]?.(simulation("a", "paused"));
    answers[0]?.(simulation("a", "created"));
    expect((await second).state).toBe("paused");
    await first;
    expect(useSimulations.getState().details.a?.state).toBe("paused");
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
