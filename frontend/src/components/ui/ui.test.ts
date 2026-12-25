import { beforeEach, describe, expect, it } from "vitest";

import { useView } from "@/components/shell/view-store";

import { nextIndex } from "./roving";
import { dismissToast, toast, TOASTS_KEPT, useToasts } from "./toast";
import { flashColor, nextMove } from "./useFlash";

describe("nextIndex", () => {
  it("wraps around a row of options", () => {
    expect(nextIndex("ArrowRight", 2, 3, "horizontal")).toBe(0);
    expect(nextIndex("ArrowLeft", 0, 3, "horizontal")).toBe(2);
  });

  it("stops at the ends of a list", () => {
    expect(nextIndex("ArrowDown", 2, 3, "vertical")).toBe(2);
    expect(nextIndex("ArrowUp", 0, 3, "vertical")).toBe(0);
    expect(nextIndex("ArrowDown", 0, 3, "vertical")).toBe(1);
  });

  it("jumps with Home and End, and leaves other keys alone", () => {
    expect(nextIndex("Home", 2, 5, "horizontal")).toBe(0);
    expect(nextIndex("End", 0, 5, "vertical")).toBe(4);
    expect(nextIndex("ArrowDown", 0, 3, "horizontal")).toBeNull();
    expect(nextIndex("Enter", 0, 3, "vertical")).toBeNull();
    expect(nextIndex("Home", 0, 0, "vertical")).toBeNull();
  });
});

describe("flashColor", () => {
  it("tells a rise from a fall", () => {
    const up = flashColor(100, 100.5, "direction");
    const down = flashColor(100.5, 100, "direction");
    expect(up).not.toBeNull();
    expect(down).not.toBeNull();
    expect(up).not.toBe(down);
    expect(flashColor(5, 6, "neutral")).toBe(flashColor(6, 5, "neutral"));
  });

  it("ignores no change, and a value that appears or goes away", () => {
    expect(flashColor(100, 100, "direction")).toBeNull();
    expect(flashColor(null, 100, "direction")).toBeNull();
    expect(flashColor(100, null, "direction")).toBeNull();
    expect(flashColor(undefined, 100, "neutral")).toBeNull();
  });
});

describe("nextMove", () => {
  it("remembers the last value through an empty side, and settles", () => {
    const start = nextMove({ value: null, direction: 0 }, 100);
    expect(start).toEqual({ value: 100, direction: 0 });
    // The same object: a component that sets it while rendering must not render forever.
    expect(nextMove(start, null)).toBe(start);
    expect(nextMove(start, 100)).toBe(start);
    expect(nextMove(nextMove(start, null), 99)).toEqual({ value: 99, direction: -1 });
    expect(nextMove(start, 101).direction).toBe(1);
  });
});

describe("toast", () => {
  beforeEach(() => useToasts.setState({ items: [] }));

  it("keeps the newest, oldest first", () => {
    for (let i = 0; i <= TOASTS_KEPT; i += 1) toast({ title: `t${i}`, tone: "info" });
    expect(useToasts.getState().items.map((item) => item.title)).toEqual(["t1", "t2", "t3"]);
  });

  it("dismisses one by its id", () => {
    const first = toast({ title: "first", tone: "error", detail: ["a", "b"] });
    toast({ title: "second", tone: "success" });
    dismissToast(first);
    expect(useToasts.getState().items.map((item) => item.title)).toEqual(["second"]);
  });
});

describe("show", () => {
  it("brings a panel forward on every layout that has it", () => {
    const { show } = useView.getState();
    show("trade");
    expect(useView.getState()).toMatchObject({ view: "trade", execution: "trade", side: "agents" });
    show("news");
    expect(useView.getState()).toMatchObject({ view: "news", execution: "trade", side: "news" });
    show("book");
    expect(useView.getState()).toMatchObject({ view: "book", execution: "trade", side: "news" });
  });
});
