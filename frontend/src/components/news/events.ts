/**
 * Moving the market: what the form offers and sends, what it says to watch for, and how an event
 * is named in the feed, on the chart and in a toast. The figures in the texts are measured
 * (docs/simulation-engine.md, "What an event does to the price"); what happened to the market at
 * hand always comes from the backend.
 */
import { fmtInt, fmtNumber, fmtPercent } from "@/lib/format";
import type { VisitorEvent } from "@/lib/stream/messages";
import type { EventIn, EventKind, SimulationOut } from "@/lib/types";

export const KINDS: readonly { kind: EventKind; label: string }[] = [
  { kind: "news", label: "News" },
  { kind: "shock", label: "Shock" },
  { kind: "liquidity", label: "Big order" },
  { kind: "volatility", label: "Volatility" },
];

/** Changes of a market's value, in percent. */
export const CHANGES = [-8, -3, 3, 8] as const;
export const QUANTITIES = [50, 200, 500, 1_000] as const;
export const SPELLS = [60, 120, 300] as const; // Half a minute is too short to show.

export type OrderSide = "buy" | "sell";

export interface EventForm {
  change: number;
  side: OrderSide;
  quantity: number;
  seconds: number;
  /** What was typed; null while the headline is one of ours. */
  headline: string | null;
  /** Which of ours. */
  suggestion: number;
}

export const DEFAULT_EVENT: EventForm = {
  change: 3,
  side: "sell",
  quantity: 200,
  seconds: 60,
  headline: null,
  suggestion: 0,
};

const GOOD = [
  (symbol: string) => `${symbol} raises its full-year forecast`,
  (symbol: string) => `${symbol} wins a ten-year supply contract`,
  (symbol: string) => `${symbol} said to be a takeover target`,
  (symbol: string) => `${symbol} doubles its dividend`,
];
const BAD = [
  (symbol: string) => `${symbol} cuts its full-year forecast`,
  (symbol: string) => `${symbol} loses its largest customer`,
  (symbol: string) => `Regulator opens an inquiry into ${symbol}`,
  (symbol: string) => `${symbol} recalls its best-selling product`,
];

/** The headline to publish: what was typed, or one of ours that fits the change. */
export function headlineOf(form: EventForm, symbol: string): string {
  if (form.headline !== null) return form.headline;
  const ours = form.change > 0 ? GOOD : BAD;
  return ours[form.suggestion % ours.length]?.(symbol) ?? "";
}

export function toEvent(kind: EventKind, form: EventForm, symbol: string): EventIn {
  switch (kind) {
    case "news": {
      const headline = headlineOf(form, symbol).trim();
      const event: EventIn = { type: "news", symbol, change_percent: form.change };
      // With nothing typed the server writes one, like the market's own.
      return headline === "" ? event : { ...event, headline };
    }
    case "shock":
      return { type: "shock", symbol, change_percent: form.change };
    case "liquidity":
      return { type: "liquidity", symbol, side: form.side, quantity: form.quantity };
    case "volatility":
      return { type: "volatility", seconds: form.seconds };
  }
}

/** +3%, −8%: a change somebody chose, without decimals it does not have. */
export function fmtChange(percent: number): string {
  return fmtPercent(percent, Number.isInteger(percent) ? 0 : 2);
}

/** Simulated time as words: 1 s, 30 s, 1 min, 2 min. */
export function fmtAfter(seconds: number): string {
  return seconds < 60 || seconds % 60 !== 0 ? `${seconds} s` : `${seconds / 60} min`;
}

/** What to look for after an event like this in the market at hand. */
export function watchFor(
  kind: EventKind,
  form: Pick<EventForm, "side">,
  symbol: string,
  simulation: Pick<SimulationOut, "agents" | "market"> | undefined,
): string {
  if (kind === "volatility") {
    return "No direction, just more of everything. In our tests a volatile minute typically had twice the trades of the minute before it, and a price range 1.7 times as wide.";
  }
  if (kind === "liquidity") {
    return form.side === "sell"
      ? "Sells at any price, for as long as somebody bids. In our tests an order for 200 typically moved the price −0.16% at once, and two minutes later that was gone."
      : "Buys at any price, for as long as somebody offers. In our tests an order for 200 typically moved the price +0.19% at once, and two minutes later that was gone.";
  }
  if (simulation?.agents?.fundamental_traders === 0) {
    return "Only fundamental traders act on what a market is worth, and this one has none: the dashed line moves, and nothing makes the price follow it.";
  }
  const pair = simulation?.market?.pairs?.find((one) => one.follower === symbol);
  if (pair !== undefined) {
    return `${symbol} tracks ${pair.leader}, so a change to ${symbol} alone fades: half of it is gone after ${fmtAfter(pair.half_life_seconds ?? 120)}.`;
  }
  return kind === "news"
    ? "Only the fundamental traders act on news. The price takes one to two simulated minutes to get there, and tends to overshoot."
    : "The value jumps and nobody is told. Fundamental traders sense it, and the price follows almost as fast as after news.";
}

/** An event in a few characters, for the chart: "+3% news", "Sold 200", "Volatile 1 min". */
export function eventLabel(event: VisitorEvent): string {
  switch (event.kind) {
    case "news":
      return `${fmtChange(event.change_percent ?? 0)} news`;
    case "shock":
      return `${fmtChange(event.change_percent ?? 0)} hidden`;
    case "liquidity":
      return `${event.side === "buy" ? "Bought" : "Sold"} ${fmtInt(event.filled_quantity)}`;
    case "volatility":
      return `Volatile ${fmtAfter(event.seconds ?? 0)}`;
  }
}

const HAPPENED: Record<EventKind, string> = {
  news: "Headline published",
  shock: "Hidden shock",
  liquidity: "Big order sent",
  volatility: "Volatile spell started",
};
const AFTER: Record<EventKind, string> = {
  news: "the headline",
  shock: "the hidden shock",
  liquidity: "the big order",
  volatility: "it started",
};

/** When the toast about what came of an event is due, in simulated seconds after it. */
export const FOLLOW_UP_SECONDS = 60;

export interface Announcement {
  title: string;
  detail: string;
}

/** A price with as many decimals as it or the ``other`` beside it needs. */
function alike(price: number, other: number): string {
  const places = (value: number) => String(value).split(".")[1]?.length ?? 0;
  return fmtNumber(price, Math.max(2, places(price), places(other)));
}

/** What to announce now that ``event`` replaces ``before`` (undefined: it is new). */
export function announcement(
  before: VisitorEvent | undefined,
  event: VisitorEvent,
): Announcement | null {
  if (before === undefined) return { title: HAPPENED[event.kind], detail: event.description };
  if (event.activity !== null && before.activity === null) {
    const { trades_before, trades_during, range_percent_before, range_percent_during } =
      event.activity;
    return {
      title: `Volatile spell over: ${fmtInt(trades_during)} trades, against ${fmtInt(trades_before)} before`,
      detail: `Prices ranged over ${range_percent_during.toFixed(2)}%, against ${range_percent_before.toFixed(2)}%.`,
    };
  }
  const due = (one: VisitorEvent) =>
    one.reactions.find((reaction) => reaction.after_seconds === FOLLOW_UP_SECONDS);
  const reaction = due(event);
  if (reaction === undefined || due(before) !== undefined) return null;
  return {
    title: `${event.symbol} ${fmtPercent(reaction.change_percent)} a minute after ${AFTER[event.kind]}`,
    detail: `From ${alike(event.price_before ?? 0, reaction.price)} to ${alike(reaction.price, event.price_before ?? 0)}.`,
  };
}
