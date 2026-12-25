"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useCommands } from "@/components/commands/commands-store";
import { KeyOf } from "@/components/commands/Keys";
import { moveMarket } from "@/components/news/news-view";
import { NAV } from "@/components/shell/TopBar";
import { PHONE } from "@/components/shell/view-store";
import { useTour } from "@/components/tour/tour-store";
import { useMediaQuery } from "@/components/ui/motion";
import { Select } from "@/components/ui/controls";
import { useApi } from "@/lib/api-context";
import type { Shortcut } from "@/lib/commands/keys";
import { usePoll } from "@/lib/hooks";
import { deleteMarket, goToStart, nameOf, useMarkets } from "@/lib/markets";
import { useOwned } from "@/lib/ownership";
import { loadSimulations, useSimulations } from "@/lib/simulations";
import { useTerminal } from "@/lib/stream/store";
import type { SimulationOut, SimulationState } from "@/lib/types";

import { ACTION_TITLES, type Action, type Run } from "./actions";
import { useControls } from "./controls-store";
import { fmtCreatedAt } from "./format";
import { share } from "./share";

const MENU_ID = "simulation-menu";
const CONFIRM_MS = 4_000;

/** A market in the picker: what it is called, what it is doing, and when it was opened. */
function describe(simulation: SimulationOut): string {
  const doing = simulation.idle ? "resting" : simulation.state;
  return `${nameOf(simulation)} · ${doing} · ${fmtCreatedAt(simulation.created_at)}`;
}

function Item({
  children,
  hint,
  shortcut,
  danger = false,
  className = "",
  ...props
}: {
  children: ReactNode;
  hint?: string;
  shortcut?: Shortcut;
  className?: string;
  danger?: boolean;
  disabled?: boolean;
  "aria-disabled"?: boolean;
  onClick: () => void;
  "data-testid"?: string;
}) {
  return (
    <button
      type="button"
      className={`flex min-h-8 w-full items-baseline gap-3 px-3 py-1.5 text-left hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40 touch:min-h-11 touch:items-center touch:text-figure ${
        danger ? "text-ask" : "text-text"
      } ${className}`}
      {...props}
    >
      <span className="shrink-0 font-medium">{children}</span>
      {hint !== undefined && <span className="text-2xs text-muted">{hint}</span>}
      {shortcut !== undefined && (
        <span className="ml-auto">
          <KeyOf shortcut={shortcut} />
        </span>
      )}
    </button>
  );
}

/**
 * Everything about the simulation that is not the next thing to do: which one is on screen,
 * stopping, resetting and deleting it, and, where the bar has no room for them, its speed, a
 * step and the way to the other page. A native popover: a click outside or Escape closes it.
 */
export function SimulationMenu({
  simulationId,
  state,
  busy,
  run,
  act,
  watching,
  speed,
}: {
  simulationId: string | null;
  /** The selected simulation's state: the list is fetched again when it changes. */
  state: SimulationState | undefined;
  busy: boolean;
  run: Run;
  act: (action: Action) => void;
  /** It is somebody else's: what would change it is left out. */
  watching: boolean;
  /** The speed control, where it belongs in the menu. */
  speed: ReactNode;
}) {
  const api = useApi();
  const phone = useMediaQuery(PHONE);
  const version = useMarkets((store) => store.listVersion);
  const owned = useOwned((store) => store.markets);
  const viewers = useTerminal((store) => store.status?.viewers ?? 0);
  const menu = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  const { list: simulations, listError } = useSimulations();
  usePoll("simulations", () => loadSimulations(api, version), null, version);
  // The list held says something else about the selected simulation: it is out of date.
  const entry = simulations?.find((simulation) => simulation.id === simulationId);
  const outdated =
    simulations !== undefined && state !== undefined && entry?.state !== state
      ? `${simulationId}:${state}`
      : null;
  useEffect(() => {
    if (outdated !== null) loadSimulations(api, outdated).catch(console.error);
  }, [api, outdated]);

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  const close = () => menu.current?.hidePopover();
  const remove = (id: string) =>
    run(async () => {
      setConfirming(false);
      await deleteMarket(api, id);
      close();
    });

  const mine = new Set(owned.map((market) => market.id));
  const isMine = (simulation: SimulationOut) => mine.has(simulation.id);
  const groups = [
    ["Yours", simulations?.filter(isMine) ?? []],
    ["Opened by others", simulations?.filter((simulation) => !isMine(simulation)) ?? []],
  ] as const;

  return (
    <>
      <button
        type="button"
        popoverTarget={MENU_ID}
        aria-label="Simulation menu"
        data-testid="sim-menu"
        className="flex h-6 w-8 shrink-0 items-center justify-center gap-[3px] rounded-[2px] border border-line-strong bg-raised hover:bg-hover touch:size-11 touch:border-transparent touch:bg-transparent"
      >
        {[0, 1, 2].map((dot) => (
          <span key={dot} aria-hidden="true" className="size-[3px] rounded-full bg-text" />
        ))}
      </button>
      <div
        ref={menu}
        id={MENU_ID}
        popover="auto"
        role="dialog"
        aria-label="Simulation"
        className="fixed inset-auto top-12 right-2 md:touch:top-14 m-0 w-80 flex-col border border-line-strong bg-panel p-0 text-text shadow-[0_12px_32px_rgb(0_0_0/0.6)] backdrop:bg-transparent open:flex max-md:inset-x-0 max-md:top-auto max-md:bottom-0 max-md:w-full max-md:max-w-none max-md:pb-[env(safe-area-inset-bottom)] max-md:backdrop:bg-black/60"
      >
        <div className="flex flex-col gap-1 px-3 pt-2.5 pb-3">
          <label htmlFor="sim-picker" className="label-caps">
            On screen
          </label>
          <Select
            id="sim-picker"
            aria-label="Simulation"
            data-testid="sim-picker"
            value={simulationId ?? ""}
            onFocus={() => loadSimulations(api).catch(console.error)}
            onChange={(event) => useTerminal.getState().setSimulation(event.target.value || null)}
            className={listError === null ? "" : "border-ask/70"}
            title={simulationId ?? undefined}
          >
            {simulationId === null && <option value="">No simulation</option>}
            {simulationId !== null && entry === undefined && (
              <option value={simulationId}>{simulationId}</option>
            )}
            {groups.map(
              ([label, group]) =>
                group.length > 0 && (
                  <optgroup key={label} label={label}>
                    {group.map((simulation) => (
                      <option key={simulation.id} value={simulation.id}>
                        {describe(simulation)}
                      </option>
                    ))}
                  </optgroup>
                ),
            )}
          </Select>
          {listError !== null && (
            <p role="alert" className="text-ask">
              Could not refresh the list: {listError.message}
            </p>
          )}
          {viewers > 1 && (
            <p className="text-2xs text-muted">
              <span className="num">{viewers}</span> people have it open, you included
            </p>
          )}
          {speed}
        </div>
        <div className="flex flex-col border-t border-line py-1">
          {!watching && (
            <Item
              data-testid="menu-move"
              hint="News, a shock, a big order"
              onClick={() => {
                close();
                moveMarket();
              }}
            >
              Move the market
            </Item>
          )}
          <Item
            data-testid="menu-commands"
            onClick={() => {
              close();
              useCommands.getState().show("palette");
            }}
            shortcut="palette"
          >
            All commands
          </Item>
          <Item
            data-testid="menu-shortcuts"
            className="touch:hidden"
            onClick={() => {
              close();
              useCommands.getState().show("shortcuts");
            }}
            shortcut="shortcuts"
          >
            Keyboard shortcuts
          </Item>
        </div>
        <div className="flex flex-col border-t border-line py-1">
          <Item
            data-testid="go-to-start"
            onClick={() => {
              close();
              goToStart();
            }}
          >
            All markets
          </Item>
          <Item
            data-testid="share-item"
            disabled={simulationId === null}
            onClick={() => {
              close();
              void share();
            }}
          >
            Share this market
          </Item>
          <Item
            data-testid="start-tour"
            disabled={state === undefined}
            onClick={() => {
              close();
              useTour.getState().begin();
            }}
          >
            Take the tour
          </Item>
        </div>
        {!watching && (
          <div className="flex flex-col border-t border-line py-1">
            {phone && (
              <Item
                data-testid="new-simulation"
                onClick={() => {
                  close();
                  useControls.getState().openDialog();
                }}
              >
                New simulation
              </Item>
            )}
            {phone && state === "paused" && (
              <Item
                data-testid="sim-step"
                aria-disabled={busy}
                hint={ACTION_TITLES.step}
                onClick={() => act("step")}
              >
                Step
              </Item>
            )}
            {state === "paused" && (
              <Item
                data-testid="sim-reset"
                disabled={busy}
                hint={ACTION_TITLES.reset}
                onClick={() => {
                  close();
                  act("reset");
                }}
              >
                Reset
              </Item>
            )}
            <Item
              data-testid="sim-stop"
              disabled={busy || (state !== "running" && state !== "paused")}
              hint={ACTION_TITLES.stop}
              onClick={() => {
                close();
                act("stop");
              }}
            >
              Stop
            </Item>
            <Item
              danger
              data-testid="sim-delete"
              disabled={busy || simulationId === null}
              onClick={() => {
                if (simulationId === null) return;
                if (confirming) void remove(simulationId);
                else setConfirming(true);
              }}
            >
              {confirming ? "Confirm delete" : "Delete"}
            </Item>
          </div>
        )}
        {phone && (
          <nav aria-label="Main" className="flex border-t border-line">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={item.href === "/" ? "page" : undefined}
                onClick={close}
                className={`panel-title flex h-11 flex-1 items-center justify-center ${
                  item.href === "/" ? "text-text" : "text-muted"
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        )}
      </div>
    </>
  );
}
