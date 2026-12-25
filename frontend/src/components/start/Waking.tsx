"use client";

/** A server still silent after this long is not just waking up. */
export const WAKING_SECONDS = 90;

/** Says that the server is on its way, and since when: it sleeps when nobody uses it. There is
 * no telling how far along it is, so only the time is shown. */
export function Waking({ seconds, next }: { seconds: number; next?: string }) {
  const lost = seconds >= WAKING_SECONDS;
  return (
    <div data-testid="waking" className="flex flex-col gap-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 role="status" className="text-figure font-medium">
          {lost ? "The exchange is not answering" : "Waking the exchange"}
        </h3>
        <span className="num text-figure text-muted" aria-hidden="true">
          {seconds} s
        </span>
      </div>
      <div className="h-0.5 overflow-hidden bg-line-strong" aria-hidden="true">
        <div className="animate-sweep h-full w-1/3 bg-accent" />
      </div>
      <p className="text-muted">
        {lost
          ? "It should have woken by now. This page keeps trying, so you can leave it open."
          : "Its server sleeps when nobody is here. Waking up usually takes less than a minute."}
        {next !== undefined && <span className="text-text"> {next}</span>}
      </p>
    </div>
  );
}
