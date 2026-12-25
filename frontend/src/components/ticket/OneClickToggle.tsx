"use client";

import { useTicket } from "./ticket-store";

/** Turns one-click trading on and off: with it on, pressing a price in the book sends an order. */
export function OneClickToggle({ className = "" }: { className?: string }) {
  const on = useTicket((state) => state.oneClick);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => useTicket.getState().setOneClick(!on)}
      title={
        on
          ? "On: pressing a price in the book sends an order at once"
          : "Off: pressing a price in the book only fills in the ticket"
      }
      data-testid="one-click"
      className={`inline-flex h-5.5 items-center gap-1.5 rounded-[2px] border px-1.5 text-2xs whitespace-nowrap transition-colors touch:h-11 touch:px-3 touch:text-data ${
        on
          ? "border-accent bg-accent font-medium text-bg"
          : "border-line-strong text-muted hover:bg-hover hover:text-text"
      } ${className}`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-full ${on ? "bg-bg" : "border border-control"}`}
      />
      One-click
    </button>
  );
}
