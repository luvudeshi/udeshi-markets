"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/controls";
import { keyName } from "@/lib/commands/keys";
import {
  buildCommands,
  SECTIONS,
  type Command,
  type CommandActions,
} from "@/lib/commands/registry";
import { search } from "@/lib/commands/search";
import { useTerminal } from "@/lib/stream/store";

import { commandState } from "./actions";
import { Key } from "./Keys";
import { useDialog } from "./useDialog";

/** The palette: every command, found by typing a few letters of it. */
export function CommandPalette({ actions }: { actions: CommandActions }) {
  const dialog = useDialog("palette");
  return (
    <dialog
      {...dialog.props}
      aria-label="Commands"
      data-testid="command-palette"
      className="mx-auto mt-[12dvh] mb-auto w-[min(560px,calc(100vw-24px))] overflow-hidden border border-line-strong bg-panel p-0 text-data text-text shadow-[0_16px_48px_rgb(0_0_0/0.6)] backdrop:bg-black/50 max-md:mt-3"
    >
      {/* Mounted afresh each time: it opens with nothing typed. */}
      {dialog.open && <Finder actions={actions} close={dialog.close} />}
    </dialog>
  );
}

function Finder({ actions, close }: { actions: CommandActions; close: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  // Again when what can be done changes, not with every tick.
  useTerminal((state) => `${state.simulationId}|${state.status?.state}|${state.status?.speed}|${state.connection}`); // prettier-ignore

  const all = buildCommands(commandState(), actions);
  const searching = query.trim() !== "";
  const found = searching ? search(all, query) : all.filter((command) => command.quiet !== true);
  // Those that cannot run now go last, where they still say why.
  const shown = searching
    ? [...found.filter((c) => c.blocked === null), ...found.filter((c) => c.blocked !== null)]
    : found;
  const at = Math.min(active, shown.length - 1);

  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [at, query]);

  const run = (command: Command | undefined) => {
    if (command === undefined || command.blocked !== null) return;
    close(); // First: closing gives the focus back, and the command may want it elsewhere.
    command.run();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const last = shown.length - 1;
    const next = {
      ArrowDown: at >= last ? 0 : at + 1,
      ArrowUp: at <= 0 ? last : at - 1,
      PageDown: Math.min(last, at + 8),
      PageUp: Math.max(0, at - 8),
    }[event.key];
    if (next !== undefined) setActive(next);
    else if (event.key === "Enter") run(shown[at]);
    else if (keyName(event) === "mod+k") close();
    else return;
    event.preventDefault();
  };

  const option = (command: Command) => {
    const index = shown.indexOf(command);
    const blocked = command.blocked !== null;
    return (
      <div
        key={command.id}
        id={`${listId}-${command.id}`}
        role="option"
        aria-selected={index === at}
        aria-disabled={blocked}
        data-testid="command"
        data-command={command.id}
        onPointerMove={() => setActive(index)}
        onClick={() => run(command)}
        className={`flex min-h-7 scroll-my-1 items-center gap-3 px-3.5 touch:min-h-11 touch:text-figure ${
          index === at ? "bg-accent-soft shadow-[inset_2px_0_0_var(--color-accent)]" : ""
        } ${blocked ? "" : "cursor-pointer"}`}
      >
        <span className={`truncate ${blocked ? "text-faint" : "text-text"}`}>{command.title}</span>
        <span className="ml-auto truncate text-2xs text-muted">
          {command.blocked ?? (searching ? command.section : "")}
        </span>
        {command.keys?.[0] !== undefined && <Key name={command.keys[0]} />}
      </div>
    );
  };

  return (
    <div className="flex max-h-[min(520px,76dvh)] flex-col">
      <div className="flex shrink-0 items-center border-b border-line pr-1">
        <input
          autoFocus
          type="text"
          role="combobox"
          aria-label="Find a command"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={shown[at] && `${listId}-${shown[at].id}`}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="What do you want to do?"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          className="h-11 min-w-0 flex-1 bg-transparent px-3.5 text-figure placeholder:text-faint focus:outline-none touch:h-12 touch:text-base"
        />
        <span className="hidden touch:block">
          <Button tone="ghost" aria-label="Close" onClick={close}>
            ✕
          </Button>
        </span>
      </div>
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label="Commands"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1"
      >
        {shown.length === 0 ? (
          <p className="px-3.5 py-3 text-muted" role="status">
            Nothing is called “{query.trim()}”. Try “buy”, “news” or a market’s name.
          </p>
        ) : searching ? (
          shown.map(option)
        ) : (
          SECTIONS.map((section) => (
            <div key={section} role="group" aria-label={section}>
              <div aria-hidden="true" className="label-caps px-3.5 pt-2 pb-1">
                {section}
              </div>
              {shown.filter((command) => command.section === section).map(option)}
            </div>
          ))
        )}
      </div>
      <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line px-3.5 text-2xs text-muted touch:hidden">
        <span>↑ ↓ to choose</span>
        <span>Enter to run</span>
        <span>Esc to close</span>
      </footer>
    </div>
  );
}
