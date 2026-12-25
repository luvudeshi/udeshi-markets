/**
 * The decoder against the real server: `recording.json` is one short run as each stream format
 * sent it (made by backend/tests/test_stream_compact.py, which also fails when it is out of
 * date). Format 1's messages are the REST models themselves, so they are the expected state.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { AgentOut, BarOut, MarketOut, NewsOut, OrderBookOut, TradeOut } from "../types";
import { candleKey } from "./candles";
import { parseFrame, type SimulationStatus, type VisitorEvent } from "./messages";
import { EMPTY_STREAM, reduceAll } from "./reducer";

type Plain =
  | {
      type: "snapshot";
      simulation: SimulationStatus;
      markets: {
        symbol: string;
        book: OrderBookOut;
        market: MarketOut;
        trades: TradeOut[];
        bars: BarOut[];
      }[];
      agents: AgentOut[];
      news: NewsOut[];
      events: VisitorEvent[];
    }
  | ({ type: "simulation" } & SimulationStatus)
  | ({ type: "book" } & OrderBookOut)
  | ({ type: "market" } & MarketOut)
  | { type: "trades"; symbol: string; trades: TradeOut[] }
  | { type: "bars"; symbol: string; bars: BarOut[] }
  | ({ type: "news" } & NewsOut)
  | ({ type: "event" } & VisitorEvent)
  | { type: "agents"; agents: AgentOut[] };

const recording = JSON.parse(
  readFileSync(new URL("./recording.json", import.meta.url), "utf8"),
) as { focus: string; format1: Plain[]; format2: unknown[] };

describe("the compact stream", () => {
  it("decodes to the state format 1 describes", () => {
    const last = <T extends Plain["type"]>(type: T, symbol?: string) => {
      const found = recording.format1.findLast(
        (m) =>
          m.type === type && (symbol === undefined || (m as { symbol?: string }).symbol === symbol),
      );
      if (found === undefined) throw new Error(`no ${type} message for ${symbol}`);
      const { type: _, ...rest } = found;
      return rest as unknown as Omit<Extract<Plain, { type: T }>, "type">;
    };
    const first = recording.format1[0];
    if (first?.type !== "snapshot") throw new Error("the recording starts with a snapshot");

    const invalid: unknown[] = [];
    const messages = recording.format2.flatMap((frame) =>
      parseFrame(JSON.stringify(frame), (data) => invalid.push(data)),
    );
    const state = reduceAll(EMPTY_STREAM, messages);

    expect(invalid).toEqual([]);
    expect(state.status).toEqual(last("simulation"));
    expect(state.agents).toEqual(last("agents").agents);
    expect(state.symbols).toEqual(first.markets.map((entry) => entry.symbol));
    for (const { symbol, trades } of first.markets) {
      expect(state.markets[symbol]?.market).toEqual(last("market", symbol));
      const later = recording.format1.flatMap((m) =>
        m.type === "trades" && m.symbol === symbol ? m.trades : [],
      );
      expect(later.length).toBeGreaterThan(0);
      expect(state.markets[symbol]?.trades).toEqual([...trades, ...later].slice(-200));
    }
    const news = recording.format1.flatMap((m) => {
      if (m.type !== "news") return [];
      const { type, ...item } = m;
      return [item];
    });
    expect(news.length).toBeGreaterThan(0);
    expect(state.news).toEqual([...first.news, ...news]);
    expect(state.events).toEqual([last("event")]);

    const { focus } = recording;
    expect(state.markets[focus]?.book).toEqual(last("book", focus));
    const closed = [
      ...(first.markets.find((entry) => entry.symbol === focus)?.bars ?? []),
      ...recording.format1.flatMap((m) => (m.type === "bars" && m.symbol === focus ? m.bars : [])),
    ];
    const held = state.candles[candleKey(focus, state.barInterval ?? 0)]?.bars ?? [];
    expect(held.slice(0, -1)).toEqual(closed);
    expect(held.at(-1)?.start_seconds).toBe(closed.at(-1)?.end_seconds); // Still forming.
  });

  it("reports what it does not know without losing the rest of the frame", () => {
    const invalid: unknown[] = [];
    const report = (data: unknown) => invalid.push(data);
    expect(parseFrame("not json", report)).toEqual([]);
    expect(parseFrame('{"type":"closed"}', report)).toEqual([]); // Not a frame.
    expect(parseFrame(new ArrayBuffer(1), report)).toEqual([]);
    expect(invalid).toHaveLength(3);
    const frame = '[{"type":"mystery"},null,{"type":"toString"},{"type":"closed"}]';
    expect(parseFrame(frame, report)).toEqual([{ type: "closed" }]);
    expect(invalid).toHaveLength(6);
  });
});
