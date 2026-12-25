"use client";

import { useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { useCommands } from "@/components/commands/commands-store";
import { KeyOf } from "@/components/commands/Keys";
import { moveMarket } from "@/components/news/news-view";
import { ConnectionStatus } from "@/components/shell/ConnectionStatus";
import { NARROW, PHONE } from "@/components/shell/view-store";
import { useMediaQuery } from "@/components/ui/motion";
import { Button, Segmented } from "@/components/ui/controls";
import { useApi } from "@/lib/api-context";
import { withKey } from "@/lib/commands/keys";
import { fmtSimTime } from "@/lib/format";
import { useWatching } from "@/lib/role";
import { useSimulation } from "@/lib/simulations";
import { useTerminal, type TerminalStore } from "@/lib/stream/store";
import type { SimulationState } from "@/lib/types";

import { ACTION_TITLES, MAIN_ACTION, SPEEDS, STEP_EVENTS, type Action, type Run } from "./actions";
import { useControls } from "./controls-store";
import { fmtSpeed } from "./format";
import { share } from "./share";
import { SimulationMenu } from "./SimulationMenu";

const PHONE_BUTTON = "touch:w-11 touch:px-0 md:touch:w-auto md:touch:px-3.5";

const STATE_LOOK: Record<SimulationState, string> = {
  created: "bg-info",
  running: "bg-bid",
  paused: "bg-accent",
  stopped: "bg-rule",
  completed: "bg-text",
  failed: "bg-ask",
};

const ICONS: Partial<Record<Action, string>> = {
  start: "M2.5 1v10l8-5z",
  resume: "M2.5 1v10l8-5z",
  pause: "M2.5 1.5h2.5v9H2.5zM7 1.5h2.5v9H7z",
  step: "M1.5 1v10l6-5zM8.5 1h2v10h-2z",
  reset: "M6 1.2a4.8 4.8 0 1 0 4.8 4.8H9.1A3.1 3.1 0 1 1 6 2.9v1.9l3.4-2.7L6 0z",
};

function Icon({ action }: { action: Action }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      aria-hidden="true"
      className="shrink-0 touch:size-4"
    >
      <path d={ICONS[action]} fill="currentColor" />
    </svg>
  );
}

/** The selected simulation's status: one from another can linger until the new stream's snapshot
 * arrives. */
function currentStatus(state: TerminalStore) {
  return state.status !== null && state.status.id === state.simulationId ? state.status : null;
}

/** Runs one request at a time (another meanwhile is ignored); failures go to a toast. Controls
 * are marked aria-disabled while it runs, not disabled: that would take the keyboard's focus. */
function useAction(): [boolean, Run] {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run: Run = async (work) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      useControls.getState().notify(error);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return [busy, run];
}

/** The simulated clock. It follows the stream by itself, and once a second at that: the
 * controls around it do not render when only the time has moved. */
function Clock({
  duration,
  durationError,
}: {
  duration: number | undefined;
  durationError: Error | null;
}) {
  const time = useTerminal((state) => fmtSimTime(currentStatus(state)?.time_seconds ?? 0));
  const known = useTerminal((state) => currentStatus(state) !== null);
  return (
    <div className="num flex shrink-0 items-baseline gap-1.5 text-figure" title="Simulated time">
      <span data-testid="sim-clock" className={known ? "text-text" : "text-faint"}>
        {time}
      </span>
      <span
        data-testid="sim-duration"
        className={`hidden text-2xs lg:inline xl:max-[90rem]:hidden ${durationError === null ? "text-muted" : "text-ask"}`}
        title={
          durationError === null ? undefined : `Duration unavailable: ${durationError.message}`
        }
      >
        /{" "}
        {duration === undefined
          ? durationError === null
            ? "--:--:--"
            : "?"
          : fmtSimTime(duration)}
      </span>
    </div>
  );
}

/** Below this share of the speed asked for, the difference is worth a word. */
const SLOWED = 0.85;

/** What the server manages of the speed asked for, when that is clearly less. */
export function AchievedSpeed({ className = "" }: { className?: string }) {
  const text = useTerminal((state) => {
    const status = currentStatus(state);
    const achieved = status?.effective_speed ?? null;
    if (status === null || achieved === null || status.speed < 1) return null;
    if (achieved >= SLOWED * status.speed) return null;
    return `${achieved < 10 ? achieved.toFixed(1) : Math.round(achieved)}× of ${fmtSpeed(status.speed)}`;
  });
  if (text === null) return null;
  return (
    <span
      data-testid="achieved-speed"
      className={`num text-2xs whitespace-nowrap text-accent ${className}`}
      title="The server is too small to run this market at the speed asked for: this is what it manages"
    >
      {text}
    </span>
  );
}

/** How many people have this market open, when that is more than the visitor. */
export function Viewers({ className = "" }: { className?: string }) {
  const viewers = useTerminal((state) => currentStatus(state)?.viewers ?? 0);
  if (viewers < 2) return null;
  return (
    <span
      data-testid="viewers"
      className={`flex shrink-0 items-center gap-1.5 text-muted ${className}`}
      title={`${viewers} people have this market open, you included`}
    >
      <EyeIcon />
      <span className="num">{viewers}</span>
      <span className="sr-only">people watching</span>
    </span>
  );
}

function EyeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M1 8s2.5-4.5 7-4.5S15 8 15 8s-2.5 4.5-7 4.5S1 8 1 8z" stroke="currentColor" />
      <circle cx="8" cy="8" r="2" fill="currentColor" />
    </svg>
  );
}

/** How far the run is, drawn along the whole of the top bar's lower edge. */
function ProgressLine() {
  // In thousandths: finer steps than that move the line by less than two pixels.
  const thousandths = useTerminal((state) =>
    Math.round(1_000 * Math.min(1, Math.max(0, currentStatus(state)?.progress ?? 0))),
  );
  return (
    <div
      role="progressbar"
      aria-label="Progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(thousandths / 10)}
      className="absolute inset-x-0 -bottom-px z-10 h-0.5 bg-line-strong"
    >
      <div
        className="h-full origin-left bg-accent transition-transform duration-200 ease-linear"
        style={{ transform: `scaleX(${thousandths / 1_000})` }}
      />
    </div>
  );
}

/**
 * The top bar's simulation controls: the next thing to do, the clock and state, the speed, a
 * new simulation, and a menu for the rest. Every control has its place before the first status
 * arrives, so nothing in the bar moves.
 */
export function SimulationControls() {
  const api = useApi();
  const simulationId = useTerminal((state) => state.simulationId);
  // Not the whole status: it changes on every tick with the time.
  const [state, speed, error] = useTerminal(
    useShallow((store) => {
      const status = currentStatus(store);
      // Once the server has ended the stream, the state is whatever it was then: not to act on.
      const state = store.connection === "closed" ? undefined : status?.state;
      return [state, status?.speed, status?.error ?? null] as const;
    }),
  );
  const watching = useWatching();
  const narrow = useMediaQuery(NARROW);
  const phone = useMediaQuery(PHONE);
  const [busy, run] = useAction();
  const { data: details, error: detailsError } = useSimulation(api, simulationId);

  const act = (action: Action) => {
    if (simulationId === null) return;
    void run(() =>
      action === "step" ? api.step(simulationId, STEP_EVENTS) : api.lifecycle(simulationId, action),
    );
  };
  const main = MAIN_ACTION[state ?? "created"];

  const speedControl = (
    <div
      data-testid="sim-speed"
      className="flex items-center gap-2 narrow:mt-2 narrow:flex-col narrow:items-stretch narrow:gap-1 narrow:[&_[role=radiogroup]>*]:flex-1"
      title={`Simulated seconds per second: ${withKey("slower", "slower")}, ${withKey("faster", "faster")}`}
    >
      <span className={`label-caps ${narrow ? "" : "lg:max-[104rem]:sr-only"}`}>Speed</span>
      <Segmented
        options={SPEEDS}
        value={speed ?? 1}
        onChange={(value) => {
          if (simulationId !== null) void run(() => api.setSpeed(simulationId, value));
        }}
        label="Speed"
        format={fmtSpeed}
        disabled={state === undefined}
      />
      <AchievedSpeed className={narrow ? "" : "max-xl:hidden"} />
    </div>
  );

  return (
    <div data-testid="sim-controls" className="contents starting:hidden">
      {watching ? (
        <span className="flex shrink-0 items-center gap-1.5 font-medium max-md:sr-only">
          <EyeIcon />
          Watching
        </span>
      ) : (
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            tone={state === undefined || state === "running" ? "default" : "primary"}
            data-testid={`sim-${main.action}`}
            disabled={state === undefined}
            aria-disabled={busy}
            title={main.action === "reset" ? ACTION_TITLES.reset : withKey(main.label, "toggle")}
            onClick={() => act(main.action)}
            className={`w-[84px] ${PHONE_BUTTON}`}
          >
            <Icon action={main.action} />
            <span className="max-md:sr-only">{main.label}</span>
          </Button>
          {!phone && (
            <Button
              data-testid="sim-step"
              disabled={state !== "paused"}
              aria-disabled={busy}
              title={
                state === "paused"
                  ? withKey(ACTION_TITLES.step, "step")
                  : "Pause to go step by step"
              }
              onClick={() => act("step")}
              className="max-md:hidden"
            >
              <Icon action="step" />
              Step
            </Button>
          )}
        </div>
      )}
      <Clock duration={details?.duration_seconds} durationError={detailsError} />
      <span
        data-testid="sim-state"
        className="flex w-[84px] shrink-0 items-center gap-1.5 text-muted max-md:w-auto"
      >
        {state !== undefined && (
          <>
            <span
              className={`size-1.5 shrink-0 rounded-full ${STATE_LOOK[state]}`}
              aria-hidden="true"
            />
            <span className="capitalize">{state}</span>
          </>
        )}
      </span>
      {!narrow && !watching && <div className="narrow:hidden">{speedControl}</div>}
      {watching && speed !== undefined && (
        <span className="flex items-center gap-2 text-muted max-md:hidden">
          <span className="num">{fmtSpeed(speed)}</span>
          <AchievedSpeed />
        </span>
      )}
      <ProgressLine />
      <div className="ml-auto flex min-w-0 items-center gap-2 max-md:gap-1">
        {error !== null && (
          <span
            data-testid="sim-runner-error"
            title={error}
            className="max-w-64 min-w-0 truncate text-ask"
          >
            Runner failed: {error}
          </span>
        )}
        <Viewers className="max-xl:hidden" />
        <ConnectionStatus />
        {!narrow && (
          <Button
            data-testid="share"
            title="Copy a link to this market"
            onClick={() => void share()}
            className="max-[85rem]:hidden narrow:hidden"
          >
            Share
          </Button>
        )}
        {!phone && !watching && (
          <Button
            data-testid="new-simulation"
            onClick={() => useControls.getState().openDialog()}
            title={withKey("New simulation", "new-market")}
            className="max-md:hidden"
          >
            <span>
              New<span className="max-2xl:sr-only"> simulation</span>
            </span>
          </Button>
        )}
        {/* From where the bar has room for them; before, both are in the menu. */}
        {!watching && (
          <Button
            data-testid="open-move"
            onClick={() => moveMarket()}
            tone="accent"
            className="max-xl:hidden narrow:hidden"
            title="Publish news, cause a shock, send a big order"
          >
            Move the market
            <span className="max-2xl:hidden">
              <KeyOf shortcut="move" />
            </span>
          </Button>
        )}
        <Button
          data-testid="open-palette"
          onClick={() => useCommands.getState().show("palette")}
          className="text-muted max-[90rem]:hidden narrow:hidden"
        >
          <span className="max-[100rem]:sr-only">Commands</span> <KeyOf shortcut="palette" />
        </Button>
        <SimulationMenu
          simulationId={simulationId}
          state={state}
          busy={busy}
          run={run}
          act={act}
          watching={watching}
          speed={narrow && !watching ? speedControl : null}
        />
      </div>
    </div>
  );
}
