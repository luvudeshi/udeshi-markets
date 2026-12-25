"use client";

import { useState } from "react";

import { KeyOf } from "@/components/commands/Keys";
import { Tabs } from "@/components/ui/controls";
import { Empty, Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { useArrival } from "@/components/ui/useFlash";
import { fmtPercent, fmtSigned, fmtSimTime } from "@/lib/format";
import { useWatching } from "@/lib/role";
import { useTerminal } from "@/lib/stream/store";
import type { NewsOut } from "@/lib/types";

import { MoveMarket } from "./MoveMarket";
import { moveMarket, useNewsView, type NewsTab } from "./news-view";

const TABS: readonly { id: NewsTab; label: string }[] = [
  { id: "headlines", label: "Headlines" },
  { id: "move", label: "Move the market" },
];
/** Where the visitor can only watch, the second tab shows what the owner did. */
const WATCHER_TABS: typeof TABS = [
  { id: "headlines", label: "Headlines" },
  { id: "move", label: "Events" },
];

const SENTIMENT: Record<NewsOut["sentiment"], { mark: string; className: string; label: string }> =
  {
    positive: { mark: "▲", className: "text-bid", label: "Positive" },
    negative: { mark: "▼", className: "text-ask", label: "Negative" },
    neutral: { mark: "•", className: "text-muted", label: "Neutral" },
  };

/** The time of the newest item the last snapshot brought: anything later arrived while the
 * reader was here, and is marked as it does. */
function useNewestAtSnapshot(): number {
  const snapshots = useTerminal((state) => state.snapshots);
  const newest = useTerminal((state) => state.news.at(-1)?.time_seconds ?? -1);
  const [seen, setSeen] = useState({ snapshots, newest });
  if (seen.snapshots !== snapshots) setSeen({ snapshots, newest });
  return seen.newest;
}

/** A key for each item. A visitor can publish the same headline twice while the clock stands. */
function keyed(news: readonly NewsOut[]): { key: string; item: NewsOut }[] {
  const seen = new Map<string, number>();
  return news.map((item) => {
    const name = `${item.time_seconds}-${item.symbol}-${item.headline}`;
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    return { key: `${name}-${count}`, item };
  });
}

/** The news panel: the headlines, and beside them the form that makes some. */
export function NewsFeed({ className = "" }: { className?: string }) {
  const tab = useNewsView((state) => state.tab);
  const count = useTerminal((state) => state.news.length);
  const watching = useWatching();
  return (
    <Panel
      title={
        <Tabs
          tabs={watching ? WATCHER_TABS : TABS}
          value={tab}
          onChange={useNewsView.getState().show}
          label="News"
          controls="news-panel"
        />
      }
      className={className}
      testId="news"
      scrollLabel={tab === "headlines" ? "Published news" : undefined}
      actions={
        tab === "move" ? (
          !watching && <KeyOf shortcut="move" />
        ) : count > 0 ? (
          <span className="num text-2xs text-muted" data-testid="news-count">
            {count}
          </span>
        ) : undefined
      }
    >
      {/* Positioned, so that text for screen readers only scrolls (and is cut off) with it. */}
      <div id="news-panel" className="relative h-full">
        {tab === "move" ? <MoveMarket /> : <Headlines />}
      </div>
    </Panel>
  );
}

/**
 * Published news, newest first, with the change each item made to the instrument's fundamental
 * value, as the backend reports it (unannounced shocks never appear here).
 */
function Headlines() {
  const news = useTerminal((state) => state.news);
  const loading = useTerminal((state) => state.symbols.length === 0);
  const selected = useTerminal((state) => state.selectedSymbol);
  const known = useNewestAtSnapshot();
  const watching = useWatching();
  if (news.length === 0) {
    return loading ? (
      <SkeletonRows rows={4} columns={["70%"]} height="h-11" />
    ) : watching ? (
      <Empty>No news yet. It shows here as it is published.</Empty>
    ) : (
      <Empty>
        <span>
          No news yet.{" "}
          <button
            type="button"
            onClick={() => moveMarket("news")}
            className="text-accent underline-offset-2 hover:underline touch:min-h-11"
          >
            Publish a headline
          </button>{" "}
          and watch the price.
        </span>
      </Empty>
    );
  }
  return (
    <ol aria-label="News">
      {keyed(news)
        .reverse()
        .map(({ key, item }) => (
          <Item
            key={key}
            item={item}
            emphasised={item.symbol === selected}
            arrived={item.time_seconds > known}
          />
        ))}
    </ol>
  );
}

/** One item. It is marked as it arrives. */
function Item({
  item,
  emphasised,
  arrived,
}: {
  item: NewsOut;
  emphasised: boolean;
  arrived: boolean;
}) {
  const sentiment = SENTIMENT[item.sentiment];
  const element = useArrival<HTMLLIElement>(arrived);
  return (
    <li
      ref={element}
      data-testid="news-item"
      data-symbol={item.symbol}
      data-emphasised={emphasised}
      className={`border-b border-line/60 px-2.5 py-1.5 ${emphasised ? "bg-raised" : ""}`}
    >
      <div className="flex items-baseline gap-2 text-2xs">
        <span className="num text-muted">{fmtSimTime(item.time_seconds)}</span>
        <span className={`font-medium ${emphasised ? "text-text" : "text-muted"}`}>
          {item.symbol}
        </span>
        <span className={sentiment.className} title={sentiment.label} aria-label={sentiment.label}>
          {sentiment.mark}
        </span>
        {item.source === "visitor" && (
          <span className="text-accent" title="Published by a visitor, not by the market">
            Visitor
          </span>
        )}
        <span
          className={`num ml-auto ${sentiment.className}`}
          title={`Change in the fundamental value (log impact ${fmtSigned(item.impact, 4)})`}
        >
          {fmtPercent(item.change_percent)}
        </span>
      </div>
      <p className={`mt-0.5 text-data leading-snug ${emphasised ? "text-text" : "text-muted"}`}>
        {item.headline}
      </p>
    </li>
  );
}
