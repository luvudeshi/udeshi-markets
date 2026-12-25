/**
 * Everything the terminal can be told to do, once: the key handler, the command palette and the
 * shortcut sheet all work from this list, so what one of them offers the others do too.
 *
 * `buildCommands` is a pure function of what is on screen, called when a key is pressed or the
 * palette opens, never on a tick. What a command does is in `CommandActions` (see
 * components/commands/actions.ts).
 */
import { MAIN_ACTION, SPEEDS, type Action } from "@/components/controls/actions";
import type { View } from "@/components/shell/view-store";
import { intervalLabel } from "@/lib/stream/intervals";
import type { EventKind, OrderIn, SimulationState } from "@/lib/types";

import { KEYS, symbolKey, type Shortcut } from "./keys";

export const SECTIONS = ["Run", "Markets", "Trade", "Move the market", "Panels", "More"] as const;
export type Section = (typeof SECTIONS)[number];

export interface Command {
  id: string;
  /** What it does now, as an instruction: "Pause". */
  title: string;
  /** What its key does in general, for the shortcut sheet: "Start, pause or resume". */
  about?: string;
  section: Section;
  keys?: readonly string[];
  /** Other words to find it by. */
  keywords?: string;
  /** Listed in the palette only when searched for: one of many alike. */
  quiet?: boolean;
  /** Why it cannot run now (null: it can). */
  blocked: string | null;
  /** Its key must be pressed twice, and this says so after the first time. */
  confirm?: string;
  run(): void;
}

/** What is on screen, as far as it decides what can be done. */
export interface CommandState {
  /** The simulation's state; undefined without one, or once the server ended its stream. */
  state: SimulationState | undefined;
  /** It is somebody else's: it can be looked at, not changed. */
  watching: boolean;
  speed: number;
  symbols: readonly string[];
  selectedSymbol: string | null;
  interval: number | null;
  intervals: readonly number[];
}

export interface CommandActions {
  act(action: Action): void;
  setSpeed(speed: number): void;
  selectSymbol(symbol: string): void;
  chooseInterval(seconds: number): void;
  /** Opens the form that causes an event, on this kind of event if given. */
  moveMarket(kind?: EventKind): void;
  /** Brings a panel to the front and puts the keyboard in it. */
  showPanel(view: View): void;
  /** Opens the ticket on this side, ready to type a quantity. */
  focusTicket(side: OrderIn["side"]): void;
  /** Cancels every order the visitor has resting, in every market. */
  cancelAll(): void;
  /** Closes the visitor's position in ``symbol`` at the market. */
  flatten(symbol: string): void;
  newMarket(): void;
  /** Copies a link to what is on screen. */
  share(): void;
  copyReplay(): void;
  openInputs(): void;
  /** The start screen, with every market there is to open. */
  goToStart(): void;
  takeTour(): void;
  openExperiments(): void;
  openPalette(): void;
  openShortcuts(): void;
}

const EVENTS: readonly { kind: EventKind; title: string; keywords: string; key?: Shortcut }[] = [
  { kind: "news", title: "Publish a headline", keywords: "news event announce", key: "news" },
  { kind: "shock", title: "Cause a hidden shock", keywords: "event surprise value jump" },
  { kind: "liquidity", title: "Send a big order", keywords: "event dump lift liquidity sell buy" },
  { kind: "volatility", title: "Start a volatile spell", keywords: "event volatility storm" },
];

const PANELS: readonly { view: View; title: string; keywords: string; key?: Shortcut }[] = [
  { view: "book", title: "Order book", keywords: "depth bids asks", key: "panel-book" },
  { view: "tape", title: "Trade tape", keywords: "executions trades", key: "panel-tape" },
  {
    view: "portfolio",
    title: "Your portfolio",
    keywords: "positions fills cash equity",
    key: "panel-portfolio",
  },
  {
    view: "agents",
    title: "Leaderboard",
    keywords: "agents p&l profit traders",
    key: "panel-agents",
  },
  {
    view: "analytics",
    title: "Analytics",
    keywords: "graphs curves p&l spread volatility",
    key: "panel-analytics",
  },
  { view: "news", title: "Headlines", keywords: "news feed", key: "panel-headlines" },
];

export function buildCommands(state: CommandState, actions: CommandActions): Command[] {
  const run = state.state;
  const nothing = run === undefined ? "No market on screen" : null;
  const created = run === "created";
  const ended = run === "stopped" || run === "completed" || run === "failed";
  // What changes the market is for its owner; what only shows something is for everybody.
  const locked = nothing ?? (state.watching ? "Only its owner can: you are watching" : null);
  const inactive =
    locked ?? (ended ? "This run has ended" : created ? "Start the market first" : null);
  const main = MAIN_ACTION[run ?? "created"];
  const faster = SPEEDS.find((speed) => speed > state.speed);
  const slower = SPEEDS.findLast((speed) => speed < state.speed);
  const at = state.interval === null ? -1 : state.intervals.indexOf(state.interval);
  const finer = state.intervals[at - 1];
  const wider = at < 0 ? undefined : state.intervals[at + 1];
  const symbol = state.selectedSymbol;

  return [
    {
      id: "toggle",
      title: ended ? "Resume" : main.label,
      about: "Start, pause or resume",
      section: "Run",
      keys: KEYS.toggle,
      keywords: "play stop",
      blocked: locked ?? (ended ? "This run has ended: reset it" : null),
      run: () => actions.act(main.action),
    },
    {
      id: "step",
      title: "Take one step",
      section: "Run",
      keys: KEYS.step,
      keywords: "next events",
      blocked: locked ?? (run === "paused" ? null : "Pause to go step by step"),
      run: () => actions.act("step"),
    },
    {
      id: "faster",
      title: "Speed up",
      section: "Run",
      keys: KEYS.faster,
      blocked: locked ?? (faster === undefined ? "This is the top speed" : null),
      run: () => faster !== undefined && actions.setSpeed(faster),
    },
    {
      id: "slower",
      title: "Slow down",
      section: "Run",
      keys: KEYS.slower,
      blocked: locked ?? (slower === undefined ? "This is the lowest speed" : null),
      run: () => slower !== undefined && actions.setSpeed(slower),
    },
    ...SPEEDS.map((speed) => ({
      id: `speed-${speed}`,
      title: `Run at ${speed}×`,
      section: "Run" as const,
      keywords: `speed ${speed}x`,
      quiet: true,
      blocked: locked ?? (speed === state.speed ? "Already so" : null),
      run: () => actions.setSpeed(speed),
    })),
    {
      id: "reset",
      title: "Reset to the beginning",
      section: "Run",
      keywords: "restart again seed",
      blocked:
        locked ?? (run === "running" ? "Pause first" : created ? "It has not started yet" : null),
      run: () => actions.act("reset"),
    },
    {
      id: "stop",
      title: "End the run here",
      section: "Run",
      keywords: "stop finish",
      blocked: inactive,
      run: () => actions.act("stop"),
    },
    ...state.symbols.map((name, index) => {
      const key = symbolKey(index);
      return {
        id: `symbol-${name}`,
        title: `Show ${name}`,
        section: "Markets" as const,
        keywords: "symbol chart switch",
        ...(key !== undefined && { keys: [key] }),
        blocked: name === symbol ? "On screen" : null,
        run: () => actions.selectSymbol(name),
      };
    }),
    {
      id: "finer",
      title: "Finer candles",
      section: "Markets",
      keys: KEYS.finer,
      keywords: "chart interval zoom shorter",
      blocked: nothing ?? (finer === undefined ? "These are the finest" : null),
      run: () => finer !== undefined && actions.chooseInterval(finer),
    },
    {
      id: "wider",
      title: "Wider candles",
      section: "Markets",
      keys: KEYS.wider,
      keywords: "chart interval zoom longer",
      blocked: nothing ?? (wider === undefined ? "These are the widest" : null),
      run: () => wider !== undefined && actions.chooseInterval(wider),
    },
    ...state.intervals.map((seconds) => ({
      id: `interval-${seconds}`,
      title: `Candles of ${intervalLabel(seconds)}`,
      section: "Markets" as const,
      keywords: "chart interval",
      quiet: true,
      blocked: seconds === state.interval ? "On screen" : null,
      run: () => actions.chooseInterval(seconds),
    })),
    ...(["buy", "sell"] as const).map((side) => ({
      id: side,
      title: `${side === "buy" ? "Buy" : "Sell"} ${symbol ?? ""}`.trim(),
      about: `Open the order ticket to ${side}`,
      section: "Trade" as const,
      keys: KEYS[side],
      keywords: "order ticket trade",
      blocked: locked,
      run: () => actions.focusTicket(side),
    })),
    {
      id: "cancel-all",
      title: "Cancel all your orders",
      section: "Trade",
      keys: KEYS["cancel-all"],
      blocked: inactive,
      confirm: "cancel every order you have resting",
      run: () => actions.cancelAll(),
    },
    {
      id: "flatten",
      title: `Close your ${symbol ?? ""} position`.replace("  ", " "),
      about: "Close your position in this market",
      section: "Trade",
      keys: KEYS.flatten,
      keywords: "flatten exit flat",
      blocked: inactive,
      confirm: `close your ${symbol ?? ""} position at the market price`,
      run: () => symbol !== null && actions.flatten(symbol),
    },
    ...EVENTS.map(({ kind, title, keywords, key }) => ({
      id: `event-${kind}`,
      title,
      section: "Move the market" as const,
      keywords,
      ...(key !== undefined && { keys: KEYS[key] }),
      blocked: locked,
      run: () => actions.moveMarket(kind),
    })),
    {
      id: "move",
      title: "See what events did",
      about: "Move the market, and see what events did",
      section: "Move the market",
      keys: KEYS.move,
      keywords: "reaction result effect move",
      blocked: nothing,
      run: () => actions.moveMarket(),
    },
    ...PANELS.map(({ view, title, keywords, key }) => ({
      id: `panel-${view}`,
      title,
      about: `Go to the ${title.toLowerCase()}`,
      section: "Panels" as const,
      keywords: `panel show go ${keywords}`,
      ...(key !== undefined && { keys: KEYS[key] }),
      blocked: view === "portfolio" ? locked : nothing,
      run: () => actions.showPanel(view),
    })),
    {
      id: "new-market",
      title: "New market",
      section: "More",
      keys: KEYS["new-market"],
      keywords: "simulation create start seed agents",
      blocked: null,
      run: () => actions.newMarket(),
    },
    {
      id: "share",
      title: "Copy a link to this market",
      section: "More",
      keys: KEYS.share,
      keywords: "share url",
      blocked: nothing,
      run: () => actions.share(),
    },
    {
      id: "copy-replay",
      title: "Copy the command that replays this run",
      section: "More",
      keywords: "deterministic reproduce digest inputs",
      blocked: nothing,
      run: () => actions.copyReplay(),
    },
    {
      id: "open-inputs",
      title: "Open this run's input log",
      section: "More",
      keywords: "deterministic replay json orders events",
      blocked: nothing,
      run: () => actions.openInputs(),
    },
    {
      id: "all-markets",
      title: "All markets",
      section: "More",
      keywords: "start screen open presets leave home",
      blocked: nothing,
      run: () => actions.goToStart(),
    },
    {
      id: "tour",
      title: "Take the tour",
      section: "More",
      keywords: "help learn guide explain",
      blocked: nothing,
      run: () => actions.takeTour(),
    },
    {
      id: "experiments",
      title: "Go to the experiments",
      section: "More",
      keywords: "statistics sweep compare page",
      blocked: null,
      run: () => actions.openExperiments(),
    },
    {
      id: "palette",
      title: "Find a command",
      section: "More",
      keys: KEYS.palette,
      quiet: true,
      blocked: null,
      run: () => actions.openPalette(),
    },
    {
      id: "shortcuts",
      title: "Keyboard shortcuts",
      about: "This list",
      section: "More",
      keys: KEYS.shortcuts,
      keywords: "help keys",
      blocked: null,
      run: () => actions.openShortcuts(),
    },
  ];
}
