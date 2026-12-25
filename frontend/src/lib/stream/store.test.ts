import { beforeEach, describe, expect, it } from "vitest";

import type { BarOut, MarketOut, OrderBookOut } from "../types";
import type { SnapshotMessage } from "./messages";
import { useTerminal } from "./store";

function bars(from: number, to: number, width = 5): BarOut[] {
  const made: BarOut[] = [];
  for (let start = from; start <= to; start += width) {
    made.push({
      start_seconds: start,
      end_seconds: start + width,
      open: 1,
      high: 1,
      low: 1,
      close: 1,
      volume: 0,
      trade_count: 0,
      vwap: null,
    });
  }
  return made;
}
const book = (symbol: string) => ({ symbol, bids: [], asks: [] }) as unknown as OrderBookOut;

function snapshot(run: number, symbol: string, focusBars: BarOut[], interval = 5): SnapshotMessage {
  return {
    type: "snapshot",
    run,
    bar_interval_seconds: 1,
    simulation: {
      id: "s1",
      state: "running",
      time_seconds: 0,
      progress: 0,
      speed: 1,
      error: null,
      name: null,
      warmup_seconds: 0,
      warming: false,
      effective_speed: null,
      idle: false,
      viewers: 1,
      controlled: false,
    },
    markets: ["ACME", "NOVA"].map((name) => ({
      symbol: name,
      market: { symbol: name } as MarketOut,
      trades: [],
    })),
    focus: { symbol, interval_seconds: interval, book: book(symbol), bars: focusBars },
    agents: [],
    news: [],
    events: [],
  };
}
const state = () => useTerminal.getState();
const drawn = () => {
  const { charted, candles } = state();
  if (charted === null) return null;
  const held = candles[`${charted.symbol}|${charted.interval}`]?.bars ?? [];
  return [charted.symbol, charted.interval, held.length];
};

describe("what the chart draws", () => {
  beforeEach(() => {
    state().setSimulation(null);
    useTerminal.setState({ selectedSymbol: null, chosenInterval: null });
    state().setSimulation("s1");
    state().apply([snapshot(0, "ACME", bars(0, 45))]);
  });

  it("changes to another symbol or interval only once its bars are there", () => {
    expect(drawn()).toEqual(["ACME", 5, 10]);
    state().selectSymbol("NOVA");
    expect(drawn()).toEqual(["ACME", 5, 10]);
    const focus = { symbol: "NOVA", interval_seconds: 5, book: book("NOVA"), bars: bars(0, 50) };
    state().apply([{ type: "focus", ...focus }]);
    expect(drawn()).toEqual(["NOVA", 5, 11]);

    state().chooseInterval(60);
    expect(drawn()).toEqual(["NOVA", 5, 11]);
    state().apply([{ type: "focus", ...focus, interval_seconds: 60, bars: bars(0, 60, 60) }]);
    expect(drawn()).toEqual(["NOVA", 60, 2]);
  });

  it("does not show bars from an earlier look until they are up to date", () => {
    state().selectSymbol("NOVA");
    const nova = { symbol: "NOVA", interval_seconds: 5, book: book("NOVA"), bars: bars(0, 50) };
    state().apply([{ type: "focus", ...nova }]);
    state().selectSymbol("ACME"); // Held, but the stream has been elsewhere since.
    expect(drawn()).toEqual(["NOVA", 5, 11]);
    const acme = { ...nova, symbol: "ACME", book: book("ACME"), bars: bars(100, 110) };
    state().apply([{ type: "focus", ...acme }]);
    expect(drawn()).toEqual(["NOVA", 5, 11]); // Bars 50 to 95 are still missing.
    state().addHistory(0, { symbol: "ACME", interval: 5 }, bars(45, 105));
    expect(drawn()).toEqual(["ACME", 5, 23]);
  });

  it("keeps every bar across a reconnection, and none across a reset", () => {
    state().apply([snapshot(0, "ACME", bars(40, 60))]);
    expect(drawn()).toEqual(["ACME", 5, 13]);
    state().apply([snapshot(0, "ACME", bars(100, 110))]); // Away for longer.
    expect(drawn()).toEqual(["ACME", 5, 13]);
    state().addHistory(1, { symbol: "ACME", interval: 5 }, bars(60, 110)); // Another run's.
    expect(drawn()).toEqual(["ACME", 5, 13]);
    state().addHistory(0, { symbol: "ACME", interval: 5 }, bars(60, 110));
    expect(drawn()).toEqual(["ACME", 5, 23]);
    state().apply([snapshot(1, "ACME", bars(0, 0))]);
    expect(drawn()).toEqual(["ACME", 5, 1]);
  });

  it("changes over even when the market outruns the stream", () => {
    state().selectSymbol("NOVA");
    const nova = { symbol: "NOVA", interval_seconds: 5, book: book("NOVA"), bars: bars(0, 50) };
    state().apply([{ type: "focus", ...nova }]);
    state().selectSymbol("ACME");
    const acme = { ...nova, symbol: "ACME", book: book("ACME"), bars: bars(500, 510) };
    state().apply([{ type: "focus", ...acme }]);
    expect(drawn()).toEqual(["NOVA", 5, 11]);
    // By the time the answer is here, there is another gap after it.
    state().addHistory(0, { symbol: "ACME", interval: 5 }, bars(45, 400));
    expect(drawn()).toEqual(["ACME", 5, 81]);
  });

  it("shows what is held once the simulation is gone", () => {
    state().selectSymbol("NOVA");
    const focus = { symbol: "NOVA", interval_seconds: 5, book: book("NOVA"), bars: bars(0, 50) };
    state().apply([{ type: "focus", ...focus }]);
    state().selectSymbol("ACME");
    state().setConnection("closed", "deleted");
    expect(drawn()).toEqual(["ACME", 5, 10]);
  });
});
