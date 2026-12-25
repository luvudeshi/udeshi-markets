"use client";

import { useAccount } from "@/components/account/account-store";
import { fmtInt, fmtNumber } from "@/lib/format";

import {
  describeOrder,
  describeRefusal,
  followOrder,
  type Outcome,
  type OutcomeTone,
} from "./outcome";

const TONES: Record<OutcomeTone, string> = {
  good: "text-bid border-bid/50 bg-bid-soft",
  waiting: "text-accent border-accent/50 bg-accent-soft",
  none: "text-muted border-line-strong bg-raised",
  bad: "text-ask border-ask/50 bg-ask-soft",
};

/** What became of the last order, up to now: in words, then each fill if there were several. */
export function TicketResult({ outcome, tick }: { outcome: Outcome; tick: string }) {
  const { ready, orders, fills } = useAccount();
  if (outcome.kind === "error") {
    const { code } = outcome.problem;
    const { label, title, detail } = describeRefusal(outcome.problem, tick);
    return (
      <div
        data-testid="ticket-result"
        data-status="error"
        role="alert"
        className="border border-ask/40 bg-ask-soft px-2 py-1.5 text-data"
      >
        <div className="flex items-start gap-2">
          <span className={`label-caps border px-1 ${TONES.bad}`}>{label}</span>
          <span className="min-w-0 flex-1 font-medium text-text">{title}</span>
        </div>
        <div className="mt-0.5 flex items-baseline justify-between gap-2 text-muted">
          <span>{detail}</span>
          <span className="num text-2xs">{code}</span>
        </div>
      </div>
    );
  }
  const { request, decimals } = outcome;
  const order = ready ? followOrder(outcome.order, orders, fills) : outcome.order;
  const { label, tone, title, detail } = describeOrder(request, order, decimals);
  return (
    <div
      data-testid="ticket-result"
      data-status={order.status}
      role="status"
      className="flex flex-col gap-0.5 border border-line bg-raised px-2 py-1.5 text-data"
    >
      <div className="flex items-start gap-2">
        <span className={`label-caps border px-1 whitespace-nowrap ${TONES[tone]}`}>{label}</span>
        <span className="min-w-0 flex-1 font-medium text-text">{title}</span>
      </div>
      {detail !== null && <div className="text-muted">{detail}</div>}
      {order.fills.length > 1 && (
        <ul
          className="mt-0.5 flex max-h-24 flex-col overflow-y-auto border-t border-line pt-0.5"
          aria-label="Fills"
        >
          {order.fills.map((fill) => (
            <li
              key={fill.trade_id}
              data-testid="ticket-fill"
              data-trade-id={fill.trade_id}
              className="num flex justify-between gap-2"
            >
              <span>
                {fmtInt(fill.quantity)} @ {fmtNumber(fill.price, decimals)}
              </span>
              <span className="text-faint">trade {fill.trade_id}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
