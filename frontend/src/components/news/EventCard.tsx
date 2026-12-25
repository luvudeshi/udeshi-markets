"use client";

import { useEffect } from "react";

import { prefersReducedMotion } from "@/components/ui/motion";
import { useArrival } from "@/components/ui/useFlash";
import { decimalsOf, fmtInt, fmtNumber, fmtPercent, fmtSimTime, signClass } from "@/lib/format";
import type { VisitorEvent } from "@/lib/stream/messages";
import { useTerminal } from "@/lib/stream/store";

import { eventLabel, fmtAfter } from "./events";

/** The times the backend reads the price at after an event (docs/api.md, "Events"). */
const HORIZONS = [1, 10, 30, 60, 120] as const;

/** One event and what the market did after it, as the backend measured it. It fills in as
 * simulated time passes. */
export function EventCard({
  event,
  arrived,
  reveal,
}: {
  event: VisitorEvent;
  arrived: boolean;
  /** Scroll the panel as far as it takes to show this one. */
  reveal: boolean;
}) {
  const element = useArrival<HTMLLIElement>(arrived);
  useEffect(() => {
    const card = element.current;
    const panel = card?.closest("#news-panel")?.parentElement;
    if (!reveal || !card || !panel) return;
    // Not scrollIntoView, which would move the page around the panel too.
    const hidden = card.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom;
    if (hidden > 0) {
      panel.scrollBy({ top: hidden, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
  }, [element, reveal]);
  return (
    <li
      ref={element}
      data-testid="event-card"
      data-event={event.id}
      className="border-b border-line/60 px-2.5 py-2"
    >
      <div className="flex items-baseline gap-2 text-2xs text-muted">
        <span className="num">{fmtSimTime(event.time_seconds)}</span>
        <span className="font-medium text-text">{event.symbol ?? "All markets"}</span>
        <span className="ml-auto text-accent">{eventLabel(event)}</span>
      </div>
      <p className="mt-0.5 leading-snug text-muted">{event.description}</p>
      {event.symbol === null ? <Activity event={event} /> : <Reactions event={event} />}
    </li>
  );
}

function Reactions({ event }: { event: VisitorEvent }) {
  const tick = useTerminal((state) => state.markets[event.symbol ?? ""]?.market.tick_size);
  const ended = useEnded();
  const decimals = tick === undefined ? 2 : decimalsOf(tick) + 1;
  return (
    <>
      <p className="mt-1.5 text-2xs text-muted">
        Price since, from{" "}
        <span className="num text-text">{fmtNumber(event.price_before, decimals)}</span>
      </p>
      <dl className="mt-0.5 grid grid-cols-5 gap-1">
        {HORIZONS.map((seconds) => {
          const reaction = event.reactions.find((one) => one.after_seconds === seconds);
          return (
            <div key={seconds} className="flex flex-col" data-after={seconds}>
              <dt className="text-2xs whitespace-nowrap text-muted">{fmtAfter(seconds)}</dt>
              <dd
                className={`num text-2xs ${signClass(reaction?.change_percent)}`}
                title={reaction && fmtNumber(reaction.price, decimals)}
              >
                {reaction === undefined ? (
                  <Pending over={ended} />
                ) : (
                  fmtPercent(reaction.change_percent)
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </>
  );
}

function Activity({ event }: { event: VisitorEvent }) {
  const ended = useEnded();
  const over = useTerminal(
    (state) => (state.status?.time_seconds ?? 0) > event.time_seconds + (event.seconds ?? 0) + 1,
  );
  const activity = event.activity;
  const rows = [
    ["Trades", fmtInt(activity?.trades_before), fmtInt(activity?.trades_during)],
    [
      "High-low range",
      `${fmtNumber(activity?.range_percent_before)}%`,
      `${fmtNumber(activity?.range_percent_during)}%`,
    ],
  ] as const;
  return (
    <table className="mt-1.5 w-full text-2xs">
      <thead>
        <tr className="text-muted">
          <th scope="col" className="text-left font-normal">
            <span className="sr-only">Measure</span>
          </th>
          <th scope="col" className="text-right font-normal">
            Before
          </th>
          <th scope="col" className="text-right font-normal">
            During
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, before, during]) => (
          <tr key={name}>
            <th scope="row" className="text-left font-normal text-muted">
              {name}
            </th>
            <td className="num text-right text-muted">
              {activity === null ? <Pending over={ended || over} /> : before}
            </td>
            <td className="num text-right text-text">
              {activity === null ? <Pending over={ended || over} /> : during}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A figure that is not there yet, or, when the run is over, never will be. */
function Pending({ over }: { over: boolean }) {
  return (
    <span className="text-muted">
      <span aria-hidden="true">{over ? "—" : "…"}</span>
      <span className="sr-only">{over ? "not measured" : "not yet"}</span>
    </span>
  );
}

function useEnded(): boolean {
  return useTerminal((state) =>
    ["stopped", "completed", "failed"].includes(state.status?.state ?? ""),
  );
}
