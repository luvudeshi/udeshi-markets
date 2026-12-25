"use client";

import { useSyncExternalStore } from "react";

import { KEYS, keyLabel, type Shortcut } from "@/lib/commands/keys";

import { useCommands } from "./commands-store";

const never = () => () => {};

/** Whether to write ⌘ or Ctrl. The server cannot know, and writes Ctrl. */
export function useIsMac(): boolean {
  return useSyncExternalStore(
    never,
    () => /Mac|iPhone|iPad/.test(navigator.platform),
    () => false,
  );
}

/** A key, drawn as one. Hidden from screen readers, which are told by the text around it, and
 * from touch screens, which have no keys (unless it is ``always`` what the reader came for). */
export function Key({ name, always = false }: { name: string; always?: boolean }) {
  const mac = useIsMac();
  const works = useCommands((state) => state.singleKeys) || name.startsWith("mod+");
  if (!works && !always) return null;
  return (
    <kbd
      aria-hidden="true"
      className={`inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-[2px] border border-line-strong bg-raised px-1 font-mono text-2xs font-normal text-muted ${always ? "" : "touch:hidden"}`}
    >
      {keyLabel(name, mac)}
    </kbd>
  );
}

/** The key of a command. */
export function KeyOf({ shortcut }: { shortcut: Shortcut }) {
  return <Key name={KEYS[shortcut][0]} />;
}
