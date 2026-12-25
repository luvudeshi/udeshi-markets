import { describe, expect, it } from "vitest";

import type { VisitorEvent } from "@/lib/stream/messages";
import type { SimulationOut } from "@/lib/types";

import {
  announcement,
  CHANGES,
  DEFAULT_EVENT,
  eventLabel,
  fmtAfter,
  headlineOf,
  toEvent,
  watchFor,
} from "./events";

const EVENT: VisitorEvent = {
  kind: "news",
  id: 1,
  time_seconds: 300,
  symbol: "ACME",
  description: "ACME wins: ACME's fundamental value moved +3%",
  change_percent: 3,
  side: null,
  quantity: null,
  filled_quantity: null,
  average_price: null,
  seconds: null,
  price_before: 100,
  reactions: [],
  activity: null,
};
const SPELL: VisitorEvent = {
  ...EVENT,
  kind: "volatility",
  symbol: null,
  change_percent: null,
  price_before: null,
  seconds: 60,
};
const at = (after_seconds: number, change_percent: number) => ({
  after_seconds,
  change_percent,
  price: 100 + change_percent,
});

describe("the form", () => {
  it("sends only what belongs to the kind of event", () => {
    const form = { ...DEFAULT_EVENT, change: -8, side: "buy" as const, seconds: 120 };
    expect(toEvent("news", { ...form, headline: "  Fire at ACME " }, "ACME")).toEqual({
      type: "news",
      symbol: "ACME",
      change_percent: -8,
      headline: "Fire at ACME",
    });
    expect(toEvent("news", { ...form, headline: "  " }, "ACME")).not.toHaveProperty("headline");
    expect(toEvent("shock", form, "NOVA")).toEqual({
      type: "shock",
      symbol: "NOVA",
      change_percent: -8,
    });
    expect(toEvent("liquidity", form, "ACME")).toEqual({
      type: "liquidity",
      symbol: "ACME",
      side: "buy",
      quantity: 200,
    });
    expect(toEvent("volatility", form, "ACME")).toEqual({ type: "volatility", seconds: 120 });
  });

  it("suggests headlines that fit the change and the market, and keeps what was typed", () => {
    const suggestions = new Set<string>();
    for (const change of CHANGES) {
      for (let suggestion = 0; suggestion < 6; suggestion += 1) {
        suggestions.add(headlineOf({ ...DEFAULT_EVENT, change, suggestion }, "NOVA"));
      }
    }
    expect(suggestions.size).toBe(8);
    for (const headline of suggestions) {
      expect(headline).toContain("NOVA");
      expect(headline.length).toBeLessThanOrEqual(120 - 7); // Room for a longer symbol.
    }
    expect(headlineOf({ ...DEFAULT_EVENT, change: 3 }, "ACME")).toMatch(/raises/);
    expect(headlineOf({ ...DEFAULT_EVENT, change: -3 }, "ACME")).toMatch(/cuts/);
    expect(headlineOf({ ...DEFAULT_EVENT, headline: "Mine", change: -3 }, "ACME")).toBe("Mine");
  });

  it("says what to watch for in this market, not in general", () => {
    const market = {
      agents: { fundamental_traders: 5 },
      market: { pairs: [{ leader: "ACME", follower: "NOVA", half_life_seconds: 90 }] },
    } as unknown as SimulationOut;
    expect(watchFor("news", DEFAULT_EVENT, "ACME", market)).toMatch(/one to two simulated minutes/);
    expect(watchFor("news", DEFAULT_EVENT, "NOVA", market)).toMatch(/tracks ACME.*90 s/);
    const bubble = { ...market, agents: { fundamental_traders: 0 } } as unknown as SimulationOut;
    expect(watchFor("shock", DEFAULT_EVENT, "ACME", bubble)).toMatch(/has none/);
    expect(watchFor("liquidity", { side: "buy" }, "ACME", market)).toContain("+0.19%");
  });
});

describe("eventLabel", () => {
  it("names an event in a few characters", () => {
    expect(eventLabel(EVENT)).toBe("+3% news");
    expect(eventLabel({ ...EVENT, kind: "shock", change_percent: -2.5 })).toBe("−2.50% hidden");
    // What was sold, not what was asked for.
    const sale = { side: "sell", quantity: 200, filled_quantity: 118 } as const;
    expect(eventLabel({ ...EVENT, kind: "liquidity", ...sale })).toBe("Sold 118");
    expect(eventLabel(SPELL)).toBe("Volatile 1 min");
    expect([1, 30, 90, 120].map(fmtAfter)).toEqual(["1 s", "30 s", "90 s", "2 min"]);
  });
});

describe("announcement", () => {
  it("is made when an event happens and a minute later, not in between", () => {
    const early = { ...EVENT, reactions: [at(1, 0.1), at(10, 0.4), at(30, 1)] };
    const minute = { ...EVENT, reactions: [...early.reactions, at(60, 2.4)] };
    const later = { ...EVENT, reactions: [...minute.reactions, at(120, 3.5)] };
    expect(announcement(undefined, EVENT)).toEqual({
      title: "Headline published",
      detail: EVENT.description,
    });
    expect(announcement(EVENT, early)).toBeNull();
    expect(announcement(early, minute)).toEqual({
      title: "ACME +2.40% a minute after the headline",
      detail: "From 100 to 102.4.",
    });
    expect(announcement(minute, later)).toBeNull();
    // A fast market can bring them all at once.
    expect(announcement(EVENT, later)?.title).toMatch(/^ACME \+2\.40%/);
  });

  it("compares a volatile spell with the time before it", () => {
    const activity = {
      seconds: 59,
      trades_before: 682,
      trades_during: 1344,
      range_percent_before: 0.784,
      range_percent_during: 1.35,
    };
    expect(announcement(SPELL, { ...SPELL, activity })).toEqual({
      title: "The volatile spell is over: 1,344 trades, against 682 before it",
      detail: "Prices ranged over 1.35%, against 0.78%.",
    });
  });
});
