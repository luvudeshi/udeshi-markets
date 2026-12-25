import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Api } from "./api";
import { lose, openMarket, openPreset, requestOf, runAgain, useMarkets } from "./markets";
import { keepOwned, useOwned } from "./ownership";
import { useSimulations } from "./simulations";
import { useTerminal } from "./stream/store";
import type { PresetOut, SimulationOut } from "./types";

function fakeApi(overrides: Partial<Api> = {}) {
  const calls: unknown[] = [];
  const api = {
    createSimulation: vi.fn((body: unknown) => {
      calls.push(["create", body]);
      return Promise.resolve({ id: "new" } as SimulationOut);
    }),
    lifecycle: vi.fn((id: string, action: string) => {
      calls.push([action, id]);
      return Promise.resolve({ id } as SimulationOut);
    }),
    ...overrides,
  } as unknown as Api;
  return { api, calls };
}

const PRESET: PresetOut = {
  id: "liquid",
  name: "Liquid market",
  summary: "",
  watch: "The book",
  request: { speed: 10, warmup_seconds: 120 },
};

beforeEach(() => {
  useTerminal.getState().setSimulation(null);
  useMarkets.setState({
    opening: null,
    hint: null,
    lost: { request: null, mine: false },
    listVersion: 0,
  });
  useOwned.setState({ markets: [] });
  useSimulations.setState({ details: {} });
});

describe("opening a market", () => {
  it("creates a preset under its name, shows it as opening, and starts it", async () => {
    const { api, calls } = fakeApi();
    await openPreset(api, PRESET);
    expect(calls).toEqual([
      ["create", { speed: 10, warmup_seconds: 120, name: "Liquid market" }],
      ["start", "new"],
    ]);
    expect(useTerminal.getState().simulationId).toBe("new");
    expect(useMarkets.getState()).toMatchObject({
      opening: { id: "new" },
      hint: { id: "new", text: "The book" },
      lost: null,
      listVersion: 1,
    });
  });

  it("does not say that it is opening when it was not to be started, or failed to", async () => {
    const waiting = fakeApi();
    await openMarket(waiting.api, {}, { start: false });
    expect(waiting.calls).toHaveLength(1);
    expect(useMarkets.getState().opening).toBeNull();

    const refused = fakeApi({ lifecycle: () => Promise.reject(new Error("no")) });
    await expect(openMarket(refused.api, {})).rejects.toThrow("no");
    expect(useMarkets.getState().opening).toBeNull();
    expect(useTerminal.getState().simulationId).toBe("new"); // There to be started again.
  });

  it("leaves a visitor who has gone elsewhere meanwhile where they are", async () => {
    const deleted: string[] = [];
    const { api, calls } = fakeApi({
      createSimulation: () => {
        useTerminal.getState().setSimulation("elsewhere");
        return Promise.resolve({ id: "new" } as SimulationOut);
      },
      deleteSimulation: (id) => Promise.resolve(void deleted.push(id)),
    });
    await openPreset(api, PRESET);
    expect(useTerminal.getState().simulationId).toBe("elsewhere");
    expect(useMarkets.getState()).toMatchObject({ opening: null, hint: null });
    expect(calls).toEqual([]);
    expect(deleted).toEqual(["new"]);
  });

  it("is opening from the moment a reset is asked for, unless it is refused", async () => {
    useTerminal.setState({ simulationId: "old", run: 2 });
    const { api } = fakeApi({
      lifecycle: () => {
        expect(useMarkets.getState().opening).toMatchObject({ id: "old", run: 3 });
        return Promise.reject(new Error("no"));
      },
    });
    await expect(runAgain(api, "old")).rejects.toThrow("no");
    expect(useMarkets.getState().opening).toBeNull();
    expect.assertions(3);
  });

  it("runs a finished one again as another run", async () => {
    const { api, calls } = fakeApi();
    useTerminal.setState({ simulationId: "old", run: 2 });
    await runAgain(api, "old");
    expect(calls).toEqual([
      ["reset", "old"],
      ["start", "old"],
    ]);
    expect(useMarkets.getState().opening).toMatchObject({ id: "old", run: 3 });
  });
});

describe("a market that is gone", () => {
  const details = {
    id: "gone",
    symbols: ["ACME", "NOVA", "QUANT", "ORBIT", "VECTOR"],
    seed: 7,
    duration_seconds: 60,
    speed: 1,
    initial_cash: 5,
    order_latency_ms: 0,
    bar_interval_seconds: 1,
    warmup_seconds: 0,
    name: null,
    agents: null,
    market: null,
  } as SimulationOut;

  it("can be opened again from what the visitor made it from, or from its details", () => {
    keepOwned({ id: "gone", key: "k", request: { seed: 7, speed: 3 } });
    useSimulations.setState({ details: { gone: details } });
    expect(lose("gone")).toEqual({ request: { seed: 7, speed: 3 }, mine: true });
    expect(useOwned.getState().markets).toEqual([]); // Not landed in again.
    expect(lose("gone").request).toMatchObject({ seed: 7, duration_seconds: 60 });
    expect(lose("unheard-of")).toEqual({ request: null, mine: false });
  });

  it("is not guessed at when its instruments are not the usual ones", () => {
    expect(requestOf({ ...details, symbols: ["XYZ"] })).toBeNull();
  });
});
