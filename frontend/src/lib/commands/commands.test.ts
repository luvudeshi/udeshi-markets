import { describe, expect, it, vi } from "vitest";

import { KEYS, keyLabel, keyName, withKey } from "./keys";
import { buildCommands, type Command, type CommandActions, type CommandState } from "./registry";
import { search } from "./search";

const press = (key: string, modifiers: Partial<Parameters<typeof keyName>[0]> = {}) =>
  keyName({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...modifiers });

const STATE: CommandState = {
  state: "running",
  watching: false,
  speed: 10,
  symbols: ["ACME", "NOVA"],
  selectedSymbol: "ACME",
  interval: 5,
  intervals: [1, 5, 15],
};

/** Actions that record what was asked of them. */
function recorder() {
  const calls: [string, ...unknown[]][] = [];
  const actions = new Proxy({} as CommandActions, {
    get:
      (_, name: string) =>
      (...args: unknown[]) =>
        calls.push([name, ...args]),
  });
  return { calls, actions };
}

function commands(state: Partial<CommandState> = {}, actions = recorder().actions) {
  const list = buildCommands({ ...STATE, ...state }, actions);
  return {
    list,
    get: (id: string) => list.find((command) => command.id === id) as Command,
  };
}

describe("keys", () => {
  it("are named by what they type, not by how", () => {
    expect(press(" ")).toBe("space");
    expect(press("?", { shiftKey: true })).toBe("?");
    expect(press("+", { shiftKey: true })).toBe("+");
    expect(press("B")).toBe("b"); // Caps Lock.
    expect(press("N", { shiftKey: true })).toBe("shift+n");
    expect(press("k", { metaKey: true })).toBe("mod+k");
    expect(press("k", { ctrlKey: true })).toBe("mod+k");
  });

  it("leave the browser's own combinations alone", () => {
    expect(press("b", { altKey: true })).toBeNull();
    expect(press("K", { ctrlKey: true, shiftKey: true })).toBeNull();
    const all = Object.values(KEYS).flat() as string[];
    expect(all).not.toContain(press("n", { metaKey: true })); // A new window.
    expect(all).not.toContain(press("f", { ctrlKey: true })); // Find in the page.
  });

  it("are written as on the keyboard", () => {
    expect(keyLabel("mod+k", true)).toBe("⌘K");
    expect(keyLabel("mod+k", false)).toBe("Ctrl K");
    expect(keyLabel("shift+n", false)).toBe("Shift N");
    expect(keyLabel("+", false)).toBe("+");
    expect(withKey("Pause", "toggle")).toBe("Pause (Space)");
  });
});

describe("the command list", () => {
  it("has a command for every key in the table, and no key twice", () => {
    const { list } = commands();
    const keys = list.flatMap((command) => command.keys ?? []);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(keys)).toEqual(new Set([...Object.values(KEYS).flat(), "1", "2"]));
    expect(new Set(list.map((command) => command.id)).size).toBe(list.length);
  });

  it("does the next thing to do with Space, but never resets", () => {
    const { calls, actions } = recorder();
    for (const state of ["created", "running", "paused"] as const) {
      const toggle = commands({ state }, actions).get("toggle");
      expect(toggle.blocked).toBeNull();
      toggle.run();
    }
    expect(calls).toEqual([
      ["act", "start"],
      ["act", "pause"],
      ["act", "resume"],
    ]);
    expect(commands({ state: "completed" }).get("toggle").blocked).toMatch(/ended/);
  });

  it("moves the speed and the candles one place, and stops at the ends", () => {
    const { calls, actions } = recorder();
    const { get } = commands({}, actions);
    for (const id of ["faster", "slower", "finer", "wider"]) get(id).run();
    expect(calls).toEqual([
      ["setSpeed", 50],
      ["setSpeed", 5],
      ["chooseInterval", 1],
      ["chooseInterval", 15],
    ]);
    expect(commands({ speed: 100 }).get("faster").blocked).not.toBeNull();
    expect(commands({ speed: 0.5 }).get("slower").blocked).not.toBeNull();
    expect(commands({ interval: 15 }).get("wider").blocked).not.toBeNull();
    expect(commands({ interval: 1 }).get("finer").blocked).not.toBeNull();
    // One set through the API, between two of the bar's.
    commands({ speed: 7 }, actions).get("faster").run();
    expect(calls.at(-1)).toEqual(["setSpeed", 10]);
  });

  it("says why something cannot be done", () => {
    expect(commands().get("step").blocked).toBe("Pause to go step by step");
    expect(commands({ state: "paused" }).get("step").blocked).toBeNull();
    const none = commands({ state: undefined, symbols: [], selectedSymbol: null });
    for (const id of ["toggle", "step", "buy", "event-news", "flatten", "share"]) {
      expect(none.get(id).blocked, id).not.toBeNull();
    }
    for (const id of ["new-market", "shortcuts", "experiments"]) {
      expect(none.get(id).blocked, id).toBeNull();
    }
  });

  it("changes nothing in somebody else's market, and still shows all of it", () => {
    const { list, get } = commands({ watching: true, state: "paused" });
    const changing = /^(toggle|step|faster|slower|speed-.*|reset|stop|buy|sell|cancel-all|flatten|event-.*|panel-portfolio)$/; // prettier-ignore
    for (const { id, blocked } of list) {
      if (changing.test(id)) expect(blocked, id).toMatch(/you are watching/);
      else expect(blocked ?? "", id).not.toMatch(/watching/);
    }
    for (const id of ["share", "move", "panel-book", "symbol-NOVA", "new-market"]) {
      expect(get(id).blocked, id).toBeNull();
    }
  });

  it("asks twice before a key trades, and trades with no other", () => {
    const trading = ["cancel-all", "flatten"];
    const { calls, actions } = recorder();
    const { list } = commands({ state: "paused" }, actions);
    for (const command of list) {
      expect(command.confirm !== undefined, command.id).toBe(trading.includes(command.id));
      if (command.keys !== undefined && !trading.includes(command.id)) command.run();
    }
    expect(calls.map(([name]) => name)).not.toContain("flatten");
    expect(calls.map(([name]) => name)).not.toContain("cancelAll");
  });

  it("gives the first nine markets a digit", () => {
    const symbols = Array.from({ length: 11 }, (_, index) => `S${index + 1}`);
    const run = vi.fn();
    const { list } = commands({ symbols }, { ...recorder().actions, selectSymbol: run });
    const shown = list.filter((command) => command.id.startsWith("symbol-"));
    expect(shown.map((command) => command.keys?.[0])).toEqual([
      ..."123456789".split(""),
      undefined,
      undefined,
    ]);
    shown[8]?.run();
    expect(run).toHaveBeenCalledWith("S9");
  });
});

describe("search", () => {
  const find = (query: string) => search(commands().list, query).map((command) => command.id);

  it("finds a command by its title, its section or another word for it", () => {
    expect(find("nova")[0]).toBe("symbol-NOVA");
    expect(find("50x")).toEqual(["speed-50"]);
    expect(find("leaderboard")).toEqual(["panel-agents"]);
    expect(find("dump")).toEqual(["event-liquidity"]);
    expect(find("trade sell")[0]).toBe("sell");
    expect(find("p&l")).toEqual(["panel-agents", "panel-analytics"]);
  });

  it("puts what starts with the words first, and needs every word", () => {
    expect(find("pause")[0]).toBe("toggle");
    expect(find("candles")[0]).toMatch(/^interval-/);
    expect(find("buy nova")).toEqual([]);
    expect(find("xyz")).toEqual([]);
  });

  it("lists everything, in order, for nothing", () => {
    expect(find("  ")).toEqual(commands().list.map((command) => command.id));
  });
});
