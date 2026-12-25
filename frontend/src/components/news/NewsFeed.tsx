"use client";

import { useState } from "react";

import { Empty, Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { fmtPercent, fmtSigned, fmtSimTime } from "@/lib/format";
import { useTerminal } from "@/lib/stream/store";
import type { NewsOut } from "@/lib/types";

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

/**
 * Published news, newest first, with the change each item made to the instrument's fundamental
 * value, as the backend reports it (unannounced shocks never appear here).
 */
export function NewsFeed({ className = "" }: { className?: string }) {
  const news = useTerminal((state) => state.news);
  const loading = useTerminal((state) => state.symbols.length === 0);
  const selected = useTerminal((state) => state.selectedSymbol);
  const known = useNewestAtSnapshot();
  const items = [...news].reverse();

  return (
    <Panel
      title="News"
      className={className}
      headerClassName="max-md:hidden"
      testId="news"
      scrollLabel="Published news"
      actions={
        news.length > 0 ? (
          <span className="num text-2xs text-muted" data-testid="news-count">
            {news.length}
          </span>
        ) : undefined
      }
    >
      {items.length === 0 ? (
        loading ? (
          <SkeletonRows rows={4} columns={["70%"]} height="h-11" />
        ) : (
          <Empty>No news published yet</Empty>
        )
      ) : (
        <ol aria-label="News">
          {items.map((item) => {
            const sentiment = SENTIMENT[item.sentiment];
            const emphasised = item.symbol === selected;
            return (
              <li
                key={`${item.time_seconds}-${item.symbol}-${item.headline}`}
                data-testid="news-item"
                data-symbol={item.symbol}
                data-emphasised={emphasised}
                className={`border-b border-line/60 px-2.5 py-1.5 ${
                  item.time_seconds > known ? "animate-arrive" : ""
                } ${emphasised ? "bg-raised" : ""}`}
              >
                <div className="flex items-baseline gap-2 text-2xs">
                  <span className="num text-muted">{fmtSimTime(item.time_seconds)}</span>
                  <span className={`font-medium ${emphasised ? "text-text" : "text-muted"}`}>
                    {item.symbol}
                  </span>
                  <span
                    className={sentiment.className}
                    title={sentiment.label}
                    aria-label={sentiment.label}
                  >
                    {sentiment.mark}
                  </span>
                  <span
                    className={`num ml-auto ${sentiment.className}`}
                    title={`Change in the fundamental value (log impact ${fmtSigned(item.impact, 4)})`}
                  >
                    {fmtPercent(item.change_percent)}
                  </span>
                </div>
                <p
                  className={`mt-0.5 text-data leading-snug ${
                    emphasised ? "text-text" : "text-muted"
                  }`}
                >
                  {item.headline}
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}
