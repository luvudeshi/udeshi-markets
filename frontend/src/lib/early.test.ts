import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApi } from "./api";
import { earlyScript, takeEarlySimulations, takeEarlySocket } from "./early";
import { DEFAULT_INTERVAL } from "./stream/intervals";
import type { SimulationOut } from "./types";

class FakeWebSocket {
  static readonly OPEN = 1;
  static opened: FakeWebSocket[] = [];
  readyState = 1;
  onmessage: ((event: { data: string }) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeWebSocket.opened.push(this);
  }
  close() {
    this.closed = true;
  }
}

const API = "https://api.test/";
const LIST = [
  { id: "old", active: false },
  { id: "new", active: true },
] as SimulationOut[];
const wanted = (id: string) =>
  createApi(API).streamUrl(id, { symbol: null, intervalSeconds: DEFAULT_INTERVAL });

const OWNED = JSON.stringify([{ id: "mine", key: "k", request: {} }]);
const landing: { dataset: { landing?: string } } = { dataset: {} };

async function run({ pathname = "/", search = "", owned = null as string | null } = {}) {
  const list = LIST;
  const fetched = vi.fn((_url: string) =>
    Promise.resolve({ ok: true, json: () => Promise.resolve(list) }),
  );
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("location", { pathname, search });
  vi.stubGlobal("localStorage", { getItem: () => owned });
  landing.dataset = {};
  vi.stubGlobal("document", { documentElement: landing });
  new Function(earlyScript(API))();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return fetched.mock.calls.map(([url]) => url.replace(API, "/"));
}

describe("the early requests", () => {
  beforeEach(() => {
    FakeWebSocket.opened = [];
    vi.stubGlobal("window", {});
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("open the addressed market's stream where the application will look for it", async () => {
    await run({ search: "?sim=new", owned: OWNED });
    expect(landing.dataset.landing).toBe("market");
    const [socket] = FakeWebSocket.opened;
    expect(socket?.url).toBe(wanted("new"));
    socket?.onmessage?.({ data: "first" });
    expect(await takeEarlySimulations()).toEqual(LIST);
    expect(takeEarlySimulations()).toBeUndefined(); // Once.

    const taken = takeEarlySocket(wanted("new"));
    expect(taken).toBe(socket);
    const received: unknown[] = [];
    taken!.onmessage = (event) => received.push(event.data);
    await Promise.resolve();
    socket?.onmessage?.({ data: "second" });
    expect(received).toEqual(["first", "second"]);
    expect(takeEarlySocket(wanted("new"))).toBeNull();
  });

  it("open the symbol in the address, too", async () => {
    await run({ search: "?sim=new&symbol=A%26B" });
    const focus = { symbol: "A&B", intervalSeconds: DEFAULT_INTERVAL };
    expect(FakeWebSocket.opened[0]?.url).toBe(createApi(API).streamUrl("new", focus));
  });

  it("open the visitor's own market where the address names none", async () => {
    await run({ owned: OWNED });
    expect(FakeWebSocket.opened[0]?.url).toBe(wanted("mine"));
    expect(landing.dataset.landing).toBe("market");
  });

  it("open nobody else's market, but ask for the presets", async () => {
    for (const owned of [null, "[]", "{", '"text"', "null"]) {
      const urls = await run({ owned, search: "?sim=../../etc" });
      expect(urls).toEqual(["/api/simulations", "/api/presets"]);
      expect(landing.dataset.landing).toBe("start");
    }
    expect(FakeWebSocket.opened).toEqual([]);
  });

  it("close a stream nobody wants, and hand over none that has ended", async () => {
    await run({ search: "?sim=new" });
    expect(takeEarlySocket(wanted("old"))).toBeNull();
    expect(FakeWebSocket.opened[0]?.closed).toBe(true);
    await run({ search: "?sim=new" });
    FakeWebSocket.opened[1]!.readyState = 3;
    expect(takeEarlySocket(wanted("new"))).toBeNull();
  });

  it("ask for nothing on other pages", async () => {
    expect(await run({ pathname: "/experiments", owned: OWNED })).toEqual([]);
    expect(FakeWebSocket.opened).toEqual([]);
    expect(takeEarlySocket(wanted("mine"))).toBeNull();
  });
});
