import type { View } from "@/components/shell/view-store";

export interface Step {
  /** The panel it is about (`data-testid`), and how to bring that to the front. */
  panel: string;
  view: View | null;
  title: string;
  text: string;
  /** Said if the panel holds something that matches ``selector``, to a visitor who may use it. */
  hands?: { selector: string; text: string };
}

export const STEPS: readonly Step[] = [
  {
    panel: "orderbook",
    view: "book",
    title: "Everything happens in this book",
    text: "Each row is a price somebody is willing to pay (green) or to take (red), and for how many shares. When two sides agree on a price, they trade and the row shrinks.",
    hands: {
      selector: "[role=button], button",
      text: "Press a price to put it in an order of your own.",
    },
  },
  {
    panel: "chart",
    view: null,
    title: "The dashed line is a secret",
    text: "The blue line (FV) is what a share is really worth. No trader is shown it: a few get rough hints, the rest go by prices and news, or by nothing at all. When the line is off the chart, the price has strayed far from it.",
  },
  {
    panel: "news",
    view: "news",
    title: "News moves the secret line",
    text: "Each item changes what a company is worth, and every trader hears it at once. The price follows as they act on it.",
    hands: {
      selector: "button",
      text: "You can publish some yourself, under Move the market. Try +3% and watch the chart.",
    },
  },
  {
    panel: "executions",
    view: "trade",
    title: "You can trade too",
    text: "In a market you opened, your orders wait in the same book as everybody else's, under the same rules. Buy ten shares and see who sells them to you.",
  },
  {
    panel: "leaderboard",
    view: "agents",
    title: "Somebody is winning",
    text: "Every trader's profit and loss, updated as prices move. It always adds up to zero, so whatever one makes, others lost. Select a row to see how that trader works.",
  },
];
