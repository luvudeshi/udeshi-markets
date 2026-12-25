"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { useControls } from "@/components/controls/controls-store";
import { Button } from "@/components/ui/controls";
import { useApi } from "@/lib/api-context";
import { describeError, type ErrorDescription } from "@/lib/errors";
import { fmtSimTime } from "@/lib/format";
import { usePoll } from "@/lib/hooks";
import { nameOf, openMarket, openPreset, useMarkets } from "@/lib/markets";
import { useOwned } from "@/lib/ownership";
import { loadPresets, loadSimulations } from "@/lib/simulations";
import { useTerminal } from "@/lib/stream/store";
import type { PresetOut, SimulationOut } from "@/lib/types";

import { DepthArt } from "./DepthArt";
import { useElapsed } from "./useElapsed";
import { PATIENCE_MS } from "./useStage";
import { Waking } from "./Waking";

const SOURCE = "https://github.com/luvudeshi/udeshi-markets";
const POLL_MS = 3_000;
/** Running markets offered at once: more is a list to read, not a choice to make. */
const OFFERED = 3;
/** The big button: the first preset, whichever it is. */
const FIRST = "first";

/** The markets one can step into: the visitor's own that are not over, then other people's that
 * are open, the most watched first. */
function openMarkets(list: readonly SimulationOut[], owned: ReadonlySet<string>) {
  const going = list.filter((item) => item.state === "running" || item.state === "paused");
  const mine = going.filter((item) => owned.has(item.id)).reverse();
  const others = going
    .filter((item) => !owned.has(item.id) && item.state === "running" && !item.warming)
    .sort((a, b) => b.viewers - a.viewers);
  return { mine: mine.slice(0, OFFERED), others: others.slice(0, OFFERED) };
}

function audience(item: SimulationOut): string {
  if (item.state === "paused") return "paused";
  if (item.viewers === 0) return "resting until somebody looks";
  return item.viewers === 1 ? "1 person watching" : `${item.viewers} people watching`;
}

function MarketRow({ item, mine }: { item: SimulationOut; mine: boolean }) {
  return (
    <li>
      <button
        type="button"
        data-testid={mine ? "own-market" : "running-market"}
        onClick={() => useTerminal.getState().setSimulation(item.id)}
        className="group flex min-h-11 w-full items-center gap-3 px-3 py-1.5 text-left transition-colors hover:bg-hover"
      >
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full ${item.viewers > 0 && item.state === "running" ? "bg-bid" : "bg-rule"}`}
        />
        <span className="min-w-0 flex-1">
          <span className="font-medium">{nameOf(item)}</span>{" "}
          <span className="text-muted">
            <span className="num">{fmtSimTime(item.time_seconds)}</span> in · {audience(item)}
          </span>
        </span>
        <span className="shrink-0 font-medium text-accent">{mine ? "Go back" : "Watch"}</span>
      </button>
    </li>
  );
}

function Rows({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0 flex-1">
      <h3 className="label-caps mb-2">{title}</h3>
      <ul className="divide-y divide-line border border-line bg-panel">{children}</ul>
    </div>
  );
}

function PresetTile({
  preset,
  busy,
  chosen,
  onOpen,
}: {
  preset: PresetOut;
  busy: boolean;
  chosen: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-testid="preset"
      data-preset={preset.id}
      aria-disabled={busy}
      aria-describedby={`preset-${preset.id}`}
      aria-label={`Open: ${preset.name}`}
      onClick={onOpen}
      className={`group flex flex-col gap-1.5 bg-panel p-3.5 text-left transition-colors hover:bg-hover ${chosen ? "bg-hover" : ""}`}
    >
      <span className="flex w-full items-baseline justify-between gap-2">
        <span className="text-figure font-medium">{preset.name}</span>
        <span className="text-accent opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 touch:opacity-100">
          {chosen ? "Opening…" : "Open"}
        </span>
      </span>
      <span id={`preset-${preset.id}`} className="leading-relaxed text-muted">
        {preset.summary}
      </span>
    </button>
  );
}

function Problem({ problem }: { problem: ErrorDescription }) {
  return (
    <div role="alert" data-testid="start-error" className="border-l-2 border-ask pl-3">
      <p className="text-ask">
        {problem.code === "server_full"
          ? "Every place on this small server is taken by a market somebody is watching. Watch one of them below, or try again in a few minutes."
          : problem.title}
      </p>
      {problem.lines.map((line) => (
        <p key={line} className="num text-data text-ask">
          {line}
        </p>
      ))}
    </div>
  );
}

/**
 * Where a visitor without a market begins: what this is, one button that opens a good market,
 * and other ways in. It is on the server's first paint (the root element's `data-landing` hides
 * it from those who land in a market), and works while the API is still asleep: a market chosen
 * then opens when it wakes.
 */
export function StartScreen() {
  const api = useApi();
  const version = useMarkets((state) => state.listVersion);
  const lost = useMarkets((state) => state.lost);
  const owned = useOwned((state) => state.markets);
  /** What the visitor pressed: a preset's id, `FIRST`, or `lost`. Kept until it is open. */
  const [wanted, setWanted] = useState<string | null>(null);
  const [problem, setProblem] = useState<ErrorDescription | null>(null);

  const list = usePoll("start", () => loadSimulations(api, version), POLL_MS, version);
  const awake = list.data !== undefined && list.error === null;
  const presets = usePoll("presets", () => loadPresets(api), null, String(awake));
  const seconds = useElapsed(!awake);
  const waking = !awake && seconds * 1_000 >= PATIENCE_MS;

  const ready = awake && (wanted === "lost" || presets.data !== undefined);
  /** Resolves to what went wrong, if that is for this screen to say. */
  const open = useEffectEvent(async (what: string): Promise<ErrorDescription | null> => {
    const preset = presets.data?.find((item, index) =>
      what === FIRST ? index === 0 : item.id === what,
    );
    try {
      if (what === "lost" && lost?.request) await openMarket(api, lost.request);
      else if (preset !== undefined) await openPreset(api, preset);
    } catch (error) {
      console.error(error);
      // Once it is on screen the start screen is not: what failed then is its start.
      if (useTerminal.getState().simulationId === null) return describeError(error);
      useControls.getState().notify(error);
    }
    return null;
  });
  useEffect(() => {
    if (wanted === null || !ready) return;
    void open(wanted).then((failure) => {
      setProblem(failure);
      setWanted(null);
    });
  }, [wanted, ready]);

  const choose = (what: string) => {
    if (wanted !== null && ready) return; // It is being opened.
    setProblem(null);
    setWanted(what);
  };
  const ids = new Set(owned.map((market) => market.id));
  const { mine, others } = openMarkets(list.data ?? [], ids);
  const [, ...choices] = presets.data ?? [];

  return (
    <section
      aria-labelledby="start-title"
      data-testid="start"
      className="absolute inset-0 z-20 overflow-y-auto bg-bg landed:hidden"
    >
      {/* From the top, not centred: what appears below never moves the button. */}
      <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col gap-8 px-5 pt-[max(2rem,14dvh)] pb-8 max-md:gap-7 max-md:pt-6 lg:px-8">
        <div className="grid items-end gap-x-12 gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
          <div className="flex flex-col gap-4">
            <h2 id="start-title" className="text-title font-medium text-balance">
              A stock market run entirely by programs
            </h2>
            <p className="max-w-[54ch] text-figure leading-relaxed text-muted">
              Dozens of trading programs buy and sell five invented companies against each other,
              live. Watch them work, make news and see how they react, or trade against them
              yourself. None of the money is real.
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2 max-md:flex-col max-md:items-stretch">
              <Button
                tone="primary"
                data-testid="quick-start"
                aria-disabled={wanted !== null && ready}
                onClick={() => choose(FIRST)}
                className="h-11 px-7 text-figure touch:h-13"
              >
                {wanted === FIRST ? "Opening…" : "Open the market"}
              </Button>
              <span className="text-muted max-md:text-center">
                Free, and nothing to sign up for
              </span>
            </div>
            {problem !== null && <Problem problem={problem} />}
          </div>
          <DepthArt className="max-lg:hidden" />
        </div>

        {(waking || (wanted !== null && !awake)) && (
          <div className="border border-line-strong bg-panel p-4">
            <Waking
              seconds={seconds}
              next={wanted === null ? undefined : "Your market opens as soon as it answers."}
            />
          </div>
        )}

        {lost !== null && (
          <div
            data-testid="lost-notice"
            role="status"
            className="flex flex-wrap items-center gap-x-4 gap-y-2 border-l-2 border-accent bg-panel py-2.5 pr-3 pl-3.5"
          >
            <p className="min-w-0 flex-1 basis-64">
              <span className="font-medium">The market you were looking for is gone.</span>{" "}
              <span className="text-muted">
                The server keeps only a few, and none through a restart.
              </span>
            </p>
            {lost.request !== null && (
              <Button data-testid="replay-lost" onClick={() => choose("lost")}>
                {wanted === "lost" ? "Opening…" : "Replay it from the start"}
              </Button>
            )}
          </div>
        )}

        {(mine.length > 0 || others.length > 0) && (
          <div className="flex gap-5 max-md:flex-col">
            {mine.length > 0 && (
              <Rows title={mine.length === 1 ? "Your market" : "Your markets"}>
                {mine.map((item) => (
                  <MarketRow key={item.id} item={item} mine />
                ))}
              </Rows>
            )}
            {others.length > 0 && (
              <Rows title="Watch a running market">
                {others.map((item) => (
                  <MarketRow key={item.id} item={item} mine={false} />
                ))}
              </Rows>
            )}
          </div>
        )}

        <div>
          <h3 className="label-caps mb-2">Or pick one that behaves differently</h3>
          <div className="grid gap-px border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
            {choices.map((preset) => (
              <PresetTile
                key={preset.id}
                preset={preset}
                chosen={wanted === preset.id}
                busy={wanted !== null && ready}
                onOpen={() => choose(preset.id)}
              />
            ))}
            {choices.length === 0 &&
              [0, 1, 2, 3].map((tile) => (
                <div
                  key={tile}
                  aria-hidden="true"
                  className="flex min-h-32 flex-col gap-2.5 bg-panel p-3.5"
                >
                  <span className="h-2.5 w-24 bg-hover" />
                  <span className="h-2 w-full bg-raised" />
                  <span className="h-2 w-4/5 bg-raised" />
                </div>
              ))}
          </div>
        </div>

        <p className="flex flex-wrap items-center gap-x-6 text-muted *:inline-flex *:items-center *:underline-offset-4 *:hover:text-text *:hover:underline touch:*:min-h-11">
          <button
            type="button"
            data-testid="configure-simulation"
            onClick={() => useControls.getState().openDialog()}
          >
            Set up your own
          </button>
          <Link href="/experiments">Compare many runs in an experiment</Link>
          <a href={SOURCE} target="_blank" rel="noreferrer">
            How it is built
          </a>
        </p>
      </div>
    </section>
  );
}
