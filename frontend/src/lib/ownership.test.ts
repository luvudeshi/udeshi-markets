import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApi } from "./api";
import {
  controlKey,
  forgetOwned,
  keepOwned,
  loadOwned,
  OWNED_KEPT,
  OWNED_KEY,
  useOwned,
} from "./ownership";

function storage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}
const market = (id: string) => ({ id, key: `key-${id}`, request: { seed: 1 } });

beforeEach(() => useOwned.setState({ markets: [] }));
afterEach(() => vi.unstubAllGlobals());

describe("the visitor's markets", () => {
  it("are kept newest first, up to a limit, and shared between tabs", () => {
    vi.stubGlobal("window", { localStorage: storage() });
    for (let i = 0; i <= OWNED_KEPT; i += 1) keepOwned(market(`m${i}`));
    useOwned.setState({ markets: [] }); // Another tab.
    const markets = loadOwned();
    expect(markets).toHaveLength(OWNED_KEPT);
    expect(markets[0]).toEqual(market(`m${OWNED_KEPT}`));
    expect(forgetOwned("m3")).toEqual(market("m3"));
    expect(controlKey("m3")).toBeUndefined();
    expect(forgetOwned("m3")).toBeUndefined();
  });

  it("survive storage that is missing, broken or full of something else", () => {
    const refuse = () => {
      throw new Error("denied");
    };
    vi.stubGlobal("window", { localStorage: { getItem: refuse, setItem: refuse } });
    keepOwned(market("held"));
    expect(controlKey("held")).toBe("key-held"); // For as long as the page is open.
    useOwned.setState({ markets: [] });
    for (const value of ["{", "null", '{"id":1}', '[{"id":"x"},null,3]']) {
      vi.stubGlobal("window", { localStorage: storage({ [OWNED_KEY]: value }) });
      expect(loadOwned()).toEqual([]);
    }
  });
});

describe("the API client's control keys", () => {
  it("go with everything that changes the visitor's market, and with nothing else", async () => {
    vi.stubGlobal("window", { localStorage: storage() });
    const sent: { url: string; method: string; key: string | undefined }[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      sent.push({ url, method: init.method ?? "GET", key: headers["x-control-key"] });
      const body = url.endsWith("/api/simulations") ? { id: "mine", control_key: "secret" } : {};
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    });
    const api = createApi("http://api.test");
    const created = await api.createSimulation({ seed: 9 });
    expect(created).toEqual({ id: "mine" }); // The key stays here.
    expect(loadOwned()).toEqual([{ id: "mine", key: "secret", request: { seed: 9 } }]);

    sent.length = 0;
    await api.lifecycle("mine", "start");
    await api.setSpeed("mine", 5);
    await api.step("mine", 10);
    await api.submitOrder("mine", "ACME", { side: "buy", type: "market", quantity: 1 });
    await api.cancelOrder("mine", "ACME", 1);
    await api.deleteSimulation("mine");
    expect(sent.map((request) => request.key)).toEqual(Array(6).fill("secret"));

    sent.length = 0;
    await api.getSimulation("mine");
    await api.lifecycle("theirs", "pause");
    await api.submitOrder("theirs", "ACME", { side: "buy", type: "market", quantity: 1 });
    await api.cancelExperiment("mine");
    expect(sent.map((request) => request.key)).toEqual(Array(4).fill(undefined));
  });
});
