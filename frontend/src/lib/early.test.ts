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

async function run(pathname = "/", list = LIST) {
  const fetched = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(list) }));
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("location", { pathname });
  new Function(earlyScript(API))();
  await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(pathname === "/" ? 1 : 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the early requests", () => {
  beforeEach(() => {
    FakeWebSocket.opened = [];
    vi.stubGlobal("window", {});
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("open the active simulation's stream where the application will look for it", async () => {
    await run();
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

  it("close a stream nobody wants, and hand over none that has ended", async () => {
    await run();
    expect(takeEarlySocket(wanted("old"))).toBeNull();
    expect(FakeWebSocket.opened[0]?.closed).toBe(true);
    await run();
    FakeWebSocket.opened[1]!.readyState = 3;
    expect(takeEarlySocket(wanted("new"))).toBeNull();
  });

  it("ask for nothing on other pages, and open nothing without an active simulation", async () => {
    await run("/experiments");
    await run("/", []);
    expect(FakeWebSocket.opened).toEqual([]);
    expect(takeEarlySocket(wanted("new"))).toBeNull();
  });
});
