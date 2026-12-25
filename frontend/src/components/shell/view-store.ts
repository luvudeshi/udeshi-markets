/**
 * Which panels are in front where they do not all fit. A phone shows one at a time under the
 * chart; a tablet shows one of agents, analytics, news and markets, and one of tape, ticket and
 * portfolio; a desktop shows everything, with the leaderboard and the analytics sharing a panel, and
 * those three another until there is room for a fourth column, which takes the tape.
 */
import { create } from "zustand";

export type View =
  "book" | "tape" | "trade" | "portfolio" | "agents" | "analytics" | "news" | "markets";
export type ExecutionView = Extract<View, "tape" | "trade" | "portfolio">;
export type SideView = Extract<View, "agents" | "analytics" | "news" | "markets">;
export type StandingView = Extract<View, "agents" | "analytics">;

interface ViewStore {
  /** The panel a phone shows. */
  view: View;
  /** The tape, the ticket or the portfolio, where they share a panel. */
  execution: ExecutionView;
  /** The leaderboard or the analytics, where they share a panel. */
  standing: StandingView;
  /** The panel a tablet shows beside the tape. */
  side: SideView;
  /** Brings a panel to the front, whatever the screen: the one call other code needs. */
  show(view: View): void;
}

export const useView = create<ViewStore>()((set) => ({
  view: "book",
  execution: "tape",
  standing: "agents",
  side: "agents",
  show: (view) => {
    if (view === "tape" || view === "trade" || view === "portfolio") set({ view, execution: view });
    else if (view === "book") set({ view });
    else if (view === "agents" || view === "analytics") set({ view, side: view, standing: view });
    else set({ view, side: view });
  },
}));

/** The widths at which the layout changes, as in the grid's classes (page.tsx). */
export const PHONE = "(width < 48rem)";
export const TABLET = "(width >= 48rem) and (width < 64rem)";
/** Where the speed is in the menu and not in the bar (the `narrow:` variant, globals.css). */
export const NARROW = "(width < 64rem), (pointer: coarse) and (width < 80rem)";
export const WIDE = "(width >= 110rem)";
