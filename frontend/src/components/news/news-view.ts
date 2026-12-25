/** What the news panel shows: the headlines, or the form that moves the market. */
import { create } from "zustand";

import { useView } from "@/components/shell/view-store";
import type { EventKind } from "@/lib/types";

export type NewsTab = "headlines" | "move";

interface NewsView {
  tab: NewsTab;
  /** The kind of event the form is on. */
  kind: EventKind;
  /** The form was asked for from elsewhere, and should take the keyboard when it appears. */
  wantsFocus: boolean;
  show(tab: NewsTab): void;
  choose(kind: EventKind): void;
  focused(): void;
}

export const useNewsView = create<NewsView>()((set) => ({
  tab: "headlines",
  kind: "news",
  wantsFocus: false,
  show: (tab) => set({ tab }),
  choose: (kind) => set({ kind }),
  focused: () => set({ wantsFocus: false }),
}));

/** Brings the form to the front on any layout, on ``kind`` if given: the one call other code
 * needs. */
export function moveMarket(kind?: EventKind): void {
  useView.getState().show("news");
  useNewsView.setState({
    tab: "move",
    wantsFocus: true,
    ...(kind !== undefined && { kind }),
  });
}
