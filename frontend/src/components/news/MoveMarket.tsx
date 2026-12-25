"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import { copyReplay } from "@/components/commands/actions";
import { useControls } from "@/components/controls/controls-store";
import { Button, Segmented, Select, TextInput } from "@/components/ui/controls";
import { useApi } from "@/lib/api-context";
import { fmtInt } from "@/lib/format";
import { useWatching } from "@/lib/role";
import { useSimulation } from "@/lib/simulations";
import { useTerminal } from "@/lib/stream/store";
import type { EventKind, SimulationOut } from "@/lib/types";

import { EventCard } from "./EventCard";
import {
  CHANGES,
  DEFAULT_EVENT,
  fmtAfter,
  fmtChange,
  headlineOf,
  KINDS,
  QUANTITIES,
  SPELLS,
  toEvent,
  watchFor,
  type EventForm,
} from "./events";
import { useNewsView } from "./news-view";

const KIND_IDS = KINDS.map(({ kind }) => kind);
/** Makes a row of options fill the panel. */
const WIDE = "[&_[role=radio]]:flex-auto [&_[role=radiogroup]]:flex";

const SUBMIT: Record<EventKind, string> = {
  news: "Publish",
  shock: "Cause the shock",
  liquidity: "Send",
  volatility: "Start the spell",
};

/** Why nothing can be done to the market now, or a note on what will happen (null: neither). */
function useReadiness(simulation: SimulationOut | undefined): {
  ready: boolean;
  note: string | null;
} {
  const state = useTerminal((store) =>
    store.connection === "closed" ? undefined : store.status?.state,
  );
  const warming = useTerminal((store) => store.status?.warming === true);
  if (state === undefined) return { ready: false, note: null };
  if (simulation?.market === null) {
    return { ready: false, note: "This one has no agents and no market around it to move." };
  }
  if (state === "created") return { ready: false, note: "Start the market first." };
  if (warming) return { ready: false, note: "The market is about to open." };
  if (state === "running") return { ready: true, note: null };
  if (state === "paused") return { ready: true, note: "Paused: the market reacts once it runs." };
  return { ready: false, note: "This run has ended." };
}

/**
 * Causes an event in the market on screen: a headline, a hidden change of value, a forced order
 * or a volatile spell. Below it, every event of this run with what the market did after it.
 */
export function MoveMarket() {
  const symbol = useTerminal((state) => state.selectedSymbol);
  const [sent, setSent] = useState<number | null>(null);
  const watching = useWatching();
  return (
    <div data-testid="move-market">
      {watching ? (
        <p className="border-b border-line p-2.5 leading-snug text-muted">
          Whoever opened this market can publish news, shock a price or send a big order. What they
          do shows here, with what the market did after it.
        </p>
      ) : (
        symbol !== null && <Composer symbol={symbol} onSent={setSent} />
      )}
      <Results sent={sent} />
    </div>
  );
}

function Composer({ symbol, onSent }: { symbol: string; onSent: (id: number) => void }) {
  const api = useApi();
  const simulationId = useTerminal((state) => state.simulationId);
  const symbols = useTerminal((state) => state.symbols);
  const { data: simulation } = useSimulation(api, simulationId);
  const kind = useNewsView((state) => state.kind);
  const wantsFocus = useNewsView((state) => state.wantsFocus);
  const [form, setForm] = useState<EventForm>(DEFAULT_EVENT);
  const [sending, setSending] = useState(false);
  const { ready, note } = useReadiness(simulation);
  const element = useRef<HTMLFormElement>(null);
  const change = (changes: Partial<EventForm>) => setForm((held) => ({ ...held, ...changes }));

  useEffect(() => {
    if (!wantsFocus) return;
    // The kind that was asked for: the arrow keys and Tab go on from there.
    element.current
      ?.querySelector<HTMLElement>("[role=radio][aria-checked=true]")
      ?.focus({ preventScroll: true });
    element.current?.closest("#news-panel")?.parentElement?.scrollTo({ top: 0 });
    useNewsView.getState().focused();
  }, [wantsFocus]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || sending || simulationId === null) return;
    setSending(true);
    try {
      const { id } = await api.causeEvent(simulationId, toEvent(kind, form, symbol));
      onSent(id);
      // The next one of ours: publishing twice should not say the same thing twice.
      setForm((held) => ({ ...held, headline: null, suggestion: held.suggestion + 1 }));
    } catch (error) {
      useControls.getState().notify(error);
    } finally {
      setSending(false);
    }
  }

  const market = kind !== "volatility" && (
    <div className="w-22 shrink-0 touch:w-28">
      <Select
        aria-label="Market"
        value={symbol}
        onChange={(event) => useTerminal.getState().selectSymbol(event.target.value)}
        data-testid="event-symbol"
      >
        {symbols.map((name) => (
          <option key={name}>{name}</option>
        ))}
      </Select>
    </div>
  );

  return (
    <form
      ref={element}
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        // Enter on what is chosen already has nothing to choose: it sends, as in a text field.
        const chosen = (event.target as Element).closest("[role=radio][aria-checked=true]");
        if (event.key !== "Enter" || event.repeat || chosen === null) return;
        event.preventDefault();
        event.currentTarget.requestSubmit();
      }}
      noValidate
      aria-label="Move the market"
      className={`flex flex-col gap-2 border-b border-line p-2.5 ${WIDE}`}
    >
      <Segmented
        options={KIND_IDS}
        value={kind}
        onChange={useNewsView.getState().choose}
        label="Kind of event"
        format={(value) => KINDS.find((one) => one.kind === value)?.label}
      />
      {(kind === "news" || kind === "shock") && (
        <div className="flex gap-2">
          {market}
          <div className="flex-1" title="Change of what the market is worth, not of its price">
            <Segmented
              options={CHANGES}
              value={form.change}
              onChange={(value) => change({ change: value })}
              label="Change of its value"
              format={fmtChange}
            />
          </div>
        </div>
      )}
      {kind === "news" && (
        <div className="flex gap-1">
          <TextInput
            aria-label="Headline"
            maxLength={120}
            autoComplete="off"
            placeholder="Leave empty and one is written for you"
            value={headlineOf(form, symbol)}
            onChange={(event) => change({ headline: event.target.value })}
            className="font-sans"
            data-testid="event-headline"
          />
          <Button
            onClick={() => change({ headline: null, suggestion: form.suggestion + 1 })}
            className="h-7 shrink-0 touch:min-w-11"
            aria-label="Another headline"
            title="Another headline"
          >
            ↻
          </Button>
        </div>
      )}
      {kind === "liquidity" && (
        <>
          <div className="flex gap-2">
            {market}
            <div className="flex-1">
              <Segmented
                options={["sell", "buy"] as const}
                value={form.side}
                onChange={(side) => change({ side })}
                label="Direction"
                format={(side) => (side === "sell" ? "Sell" : "Buy")}
              />
            </div>
          </div>
          <Segmented
            options={QUANTITIES}
            value={form.quantity}
            onChange={(quantity) => change({ quantity })}
            label="Shares"
            format={(quantity) => `${fmtInt(quantity)}${quantity === 50 ? " shares" : ""}`}
          />
        </>
      )}
      {kind === "volatility" && (
        <Segmented
          options={SPELLS}
          value={form.seconds}
          onChange={(seconds) => change({ seconds })}
          label="Length, in simulated time"
          format={fmtAfter}
        />
      )}
      <Button
        type="submit"
        tone="primary"
        className="h-7"
        disabled={!ready}
        aria-disabled={sending}
        data-testid="event-submit"
      >
        {SUBMIT[kind]}
        {kind === "news" && `: ${symbol} ${fmtChange(form.change)}`}
        {kind === "liquidity" && `: ${form.side} ${fmtInt(form.quantity)} ${symbol}`}
      </Button>
      <p className="leading-snug text-muted" data-testid="event-watch">
        {note !== null && <span className="text-text">{note} </span>}
        {watchFor(kind, form, symbol, simulation)}
      </p>
    </form>
  );
}

/** What the visitors of this run did to it, newest first. */
function Results({ sent }: { sent: number | null }) {
  const api = useApi();
  const events = useTerminal((state) => state.events);
  const simulationId = useTerminal((state) => state.simulationId);
  // Those that were there when this list was first shown have not just arrived.
  const [known] = useState(() => events.at(-1)?.id ?? 0);
  if (events.length === 0) return null;
  return (
    <section aria-label="What the market did">
      <h3 className="px-2.5 pt-2 pb-0.5 font-medium">What the market did</h3>
      <ol>
        {[...events].reverse().map((event) => (
          <EventCard
            key={event.id}
            event={event}
            arrived={event.id > known}
            reveal={event.id === sent}
          />
        ))}
      </ol>
      <p className="px-2.5 py-2 text-muted">
        This run can be replayed exactly, events included.
        <button
          type="button"
          onClick={() => simulationId !== null && void copyReplay(api, simulationId)}
          className="ml-1 text-accent underline-offset-2 hover:underline touch:block touch:min-h-11"
        >
          Copy the command
        </button>
      </p>
    </section>
  );
}
