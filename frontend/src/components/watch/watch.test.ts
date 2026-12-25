import { afterEach, describe, expect, it } from "vitest";

import { useTerminal } from "@/lib/stream/store";
import type { TradeOut } from "@/lib/types";

import { isParty, useWatch, withStreamedTrades } from "./watch-store";

const trade = (trade_id: number, buyer: number | null, seller: number | null) =>
  ({ trade_id, buyer, seller }) as TradeOut;

describe("watching an agent", () => {
  afterEach(() => useWatch.getState().stop());

  it("joins its fetched trades with those streamed since, each once", () => {
    const fetched = [trade(1, 7, 2), trade(4, 3, 7)];
    const streamed = [trade(4, 3, 7), trade(5, 1, 2), trade(6, 7, 2)];
    expect(withStreamedTrades(fetched, streamed, 7).map((t) => t.trade_id)).toEqual([1, 4, 6]);
    expect(withStreamedTrades([], streamed, 7).map((t) => t.trade_id)).toEqual([4, 6]);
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
