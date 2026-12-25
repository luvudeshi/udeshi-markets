"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { useControls } from "@/components/controls/controls-store";
import { Button } from "@/components/ui/controls";
import { useApi } from "@/lib/api-context";
import { fmtCompact, fmtSigned, fmtSimTime, participantTag, signClass } from "@/lib/format";
import {
  goToStart,
  newSeed,
  openDefault,
  openLike,
  openMarket,
  runAgain,
  runKey,
  useMarkets,
} from "@/lib/markets";
import { useWatching } from "@/lib/role";
import { useSimulations } from "@/lib/simulations";
import { useTerminal } from "@/lib/stream/store";
import type { AgentOut } from "@/lib/types";

import { useElapsed } from "./useElapsed";
import type { StageKind } from "./useStage";
import { useResult } from "./useResult";
import { Waking } from "./Waking";

/** Runs one request at a time, and says which. What fails is reported in a toast. */
export function useBusy(): [string | null, (name: string, work: () => Promise<unknown>) => void] {
  const [busy, setBusy] = useState<string | null>(null);
  const run = (name: string, work: () => Promise<unknown>) => {
    if (busy !== null) return;
    setBusy(name);
    work()
      .catch((error: unknown) => useControls.getState().notify(error))
      .finally(() => setBusy(null));
  };
  return [busy, run];
}

/** A card over the dimmed panels. One with something to decide takes the focus the panels lose. */
function Card({
  children,
  title,
  onEscape,
  testId,
}: {
  children: ReactNode;
  title: string;
  onEscape?: () => void;
  testId: string;
}) {
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    // Not from a dialog or the menu, which stay usable.
    if (document.activeElement === document.body) card.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section
      ref={card}
      tabIndex={-1}
      role="dialog"
      aria-label={title}
      data-testid={testId}
      onKeyDown={(event) => {
        if (event.key === "Escape") onEscape?.();
      }}
      className="animate-rise flex w-full max-w-md flex-col gap-3 border border-line-strong bg-panel p-5 shadow-[0_16px_48px_rgb(0_0_0/0.6)] outline-none max-md:p-4"
    >
      {children}
    </section>
  );
}

const TITLE = "text-price font-medium";

/** What stands in front of the panels, if anything does (see useStage). */
export function Stage({ kind }: { kind: StageKind | null }) {
  if (kind === null) return null;
  return (
    <div
      data-testid="stage"
      data-kind={kind}
      className="absolute inset-0 z-20 grid place-items-center overflow-y-auto p-4"
    >
      {kind === "opening" && <Opening />}
      {kind === "waking" && <Late />}
      {kind === "gone" && <Gone />}
      {kind === "ended" && <Ended />}
    </div>
  );
}

/** Said in a sentence: 2 minutes, 90 seconds. */
function minutes(seconds: number): string {
  if (seconds % 60 !== 0) return `${seconds} seconds`;
  return seconds === 60 ? "a minute" : `${seconds / 60} minutes`;
}

/** The warm-up: the market runs its first minutes at full speed, and then opens. */
function Opening() {
  const watch = useMarkets((state) => state.opening?.watch ?? null);
  const name = useTerminal((state) => state.status?.name ?? null);
  const goal = useTerminal((state) => state.status?.warmup_seconds ?? 0);
  const time = useTerminal((state) =>
    state.status?.warming ? Math.floor(state.status.time_seconds) : 0,
  );
  const waiting = useTerminal((state) => state.status === null);
  const seconds = useElapsed(true);
  return (
    <Card title="Opening the market" testId="opening">
      <div className="flex items-baseline justify-between gap-3">
        <h2 role="status" className={TITLE}>
          Opening the market
        </h2>
        {name !== null && <span className="text-muted">{name}</span>}
      </div>
      <div
        role="progressbar"
        aria-label="Warm-up"
        aria-valuemin={0}
        aria-valuemax={goal}
        aria-valuenow={time}
        className="h-0.5 overflow-hidden bg-line-strong"
      >
        <div
          className="h-full origin-left bg-accent transition-transform duration-200 ease-linear"
          style={{ transform: `scaleX(${goal > 0 ? time / goal : 0})` }}
        />
      </div>
      <p className="text-muted">
        {goal > 0 ? (
          <>
            The traders get {minutes(goal)} of simulated time first, so that you arrive to full
            books and a chart with a history.{" "}
            <span className="num whitespace-nowrap text-text">
              {fmtSimTime(time)} / {fmtSimTime(goal)}
            </span>
          </>
        ) : waiting && seconds >= 3 ? (
          "The server is busy. It will be a moment."
        ) : (
          "The traders are taking their places."
        )}
      </p>
      {watch !== null && (
        <p className="border-l-2 border-accent pl-3 leading-relaxed">
          <span className="font-medium">What to look at.</span> {watch}
        </p>
      )}
    </Card>
  );
}

/** The market in the address, asked for from a server that is taking its time. */
function Late() {
  const seconds = useElapsed(true);
  return (
    <Card title="Waking the exchange" testId="stage-waking">
      <Waking seconds={seconds} next="Your market opens as soon as it answers." />
      <div>
        <Button onClick={() => goToStart()}>Go to the start screen</Button>
      </div>
    </Card>
  );
}

/** Deleted, replaced by a newer one, or lost when the server restarted. */
function Gone() {
  const api = useApi();
  const [busy, run] = useBusy();
  const lost = useMarkets((state) => state.lost);
  const others = useSimulations((state) => state.list?.some((item) => item.state === "running"));
  const request = lost?.request ?? null;
  return (
    <Card title="This market is gone" testId="gone">
      <h2 className={TITLE}>This market is gone</h2>
      <p className="text-muted">
        The server keeps only a few markets, and none through a restart. It was deleted, made room
        for a newer one, or the server went to sleep. Behind this is the last we saw of it.
      </p>
      <div className="flex flex-wrap gap-2 max-md:flex-col">
        <Button
          tone="primary"
          aria-disabled={busy !== null}
          onClick={() => run("new", () => openDefault(api))}
        >
          {busy === "new" ? "Opening…" : "Open a new market"}
        </Button>
        {request !== null && (
          <Button
            aria-disabled={busy !== null}
            title={`Seed ${request.seed ?? 1}, with the same traders: it unfolds the same way`}
            onClick={() => run("again", () => openMarket(api, request))}
          >
            {busy === "again" ? "Opening…" : "Replay this one"}
          </Button>
        )}
        <Button onClick={() => goToStart()}>
          {others ? "Watch another" : "See other markets"}
        </Button>
      </div>
    </Card>
  );
}

function Standing({ label, agent }: { label: string; agent: AgentOut }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-muted">{label}</dt>
      <dd className={`num text-figure ${signClass(agent.total_pnl)}`}>
        {fmtSigned(agent.total_pnl, 2)}
      </dd>
    </div>
  );
}

/** What can follow a finished run. A visitor who may not reset it gets a copy of their own. */
export function useNext() {
  const api = useApi();
  const watching = useWatching();
  const [busy, run] = useBusy();
  const id = useTerminal((state) => state.simulationId);
  return {
    busy,
    again: () =>
      id !== null && run("again", () => (watching ? openLike(api, id) : runAgain(api, id))),
    fresh: () => id !== null && run("fresh", () => openLike(api, id, { seed: newSeed() })),
  };
}

/** The end of a run, with its result. The panels behind it stay to be read. */
function Ended() {
  const { time, trades, best, you } = useResult();
  const { busy, again, fresh } = useNext();
  const read = () => {
    const { simulationId, run } = useTerminal.getState();
    if (simulationId !== null) useMarkets.setState({ read: runKey(simulationId, run) });
    document.querySelector<HTMLElement>("[data-testid=sim-reset]")?.focus();
  };
  return (
    <Card title="The market has closed" testId="ended" onEscape={read}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className={TITLE}>The market has closed</h2>
        <span className="num text-muted">{fmtSimTime(time)}</span>
      </div>
      <dl className="divide-y divide-line border-y border-line">
        {trades !== null && (
          <div className="flex items-baseline justify-between gap-3 py-1">
            <dt className="text-muted">Trades</dt>
            <dd className="num text-figure">{fmtCompact(trades)}</dd>
          </div>
        )}
        {best !== undefined && (
          <Standing label={`Best trader: ${participantTag(best)}`} agent={best} />
        )}
        {you !== undefined && <Standing label="You" agent={you} />}
      </dl>
      <div className="flex flex-wrap gap-2 max-md:flex-col">
        <Button
          tone="primary"
          aria-disabled={busy !== null}
          onClick={again}
          title="Same seed, same traders: it unfolds the same way, unless you change something"
        >
          {busy === "again" ? "Starting…" : "Run it again"}
        </Button>
        <Button
          aria-disabled={busy !== null}
          onClick={fresh}
          title="The same traders with another seed: other news, other prices"
        >
          {busy === "fresh" ? "Opening…" : "New seed"}
        </Button>
        <Button onClick={() => goToStart()}>Other markets</Button>
        <Button tone="ghost" data-testid="read-result" onClick={read}>
          Look around
        </Button>
      </div>
    </Card>
  );
}
