import { afterEach, describe, expect, it } from "vitest";

import { useTerminal } from "@/lib/stream/store";
import type { TradeOut } from "@/lib/types";

import { WATCHED_KEPT, isParty, useWatch, withTrades } from "./watch-store";

const trade = (trade_id: number, buyer: number | null, seller: number | null) =>
  ({ trade_id, buyer, seller }) as TradeOut;

describe("watching an agent", () => {
  afterEach(() => useWatch.getState().stop());

  it("joins its trades, each once and in order, however they arrive", () => {
    const streamed = withTrades([], [trade(4, 3, 7), trade(5, 1, 2), trade(6, 7, 2)], 7);
    expect(streamed.map((t) => t.trade_id)).toEqual([4, 6]);
    const both = withTrades(streamed, [trade(1, 7, 2), trade(4, 3, 7)], 7);
    expect(both.map((t) => t.trade_id)).toEqual([1, 4, 6]);
    expect(withTrades(both, [trade(6, 7, 2), trade(8, 1, 2)], 7)).toBe(both); // Nothing to draw.
    const many = Array.from({ length: WATCHED_KEPT + 5 }, (_, i) => trade(10 + i, 7, 1));
    expect(withTrades(both, many, 7)).toHaveLength(WATCHED_KEPT);
    expect(withTrades(both, many, 7).at(-1)?.trade_id).toBe(WATCHED_KEPT + 14);
  });

  it("keeps trades after the stream's short tape has lost them", () => {
    const { watch, follow, gather } = useWatch.getState();
    watch("s", { id: 7, symbols: ["ACME"] });
    follow("ACME");
    gather("ACME", [trade(1, 7, 2)]);
    gather("ACME", [trade(300, 1, 2), trade(301, 2, 7)]);
    gather("NOVA", [trade(302, 7, 2)]);
    expect(useWatch.getState().held?.trades.map((t) => t.trade_id)).toEqual([1, 301]);
    follow("ACME"); // Another run: its ids start over.
    expect(useWatch.getState().held?.trades).toEqual([]);
  });

  it("has nobody as a party when nobody is watched", () => {
    expect(isParty(trade(1, null, 3), null)).toBe(false);
    expect(isParty(trade(1, null, 3), 3)).toBe(true);
  });

  it("goes to a market the agent trades in, unless it is on one already", () => {
    useTerminal.setState({ selectedSymbol: "ACME" });
    useWatch.getState().watch("s", { id: 9, symbols: ["ORBIT", "NOVA"] });
    expect(useTerminal.getState().selectedSymbol).toBe("ORBIT");
    useTerminal.setState({ selectedSymbol: "NOVA" });
    useWatch.getState().watch("s", { id: 9, symbols: ["ORBIT", "NOVA"] });
    expect(useTerminal.getState().selectedSymbol).toBe("NOVA");
  });
});
