"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useMemo } from "react";

import { toast } from "@/components/ui/toast";
import { useApi } from "@/lib/api-context";
import { keyLabel, keyName } from "@/lib/commands/keys";
import { buildCommands } from "@/lib/commands/registry";

import { commandActions, commandState } from "./actions";
import { restoreSingleKeys, useCommands } from "./commands-store";

const loadPalette = () => import("./CommandPalette").then((module) => module.CommandPalette);
const CommandPalette = dynamic(loadPalette);
const ShortcutSheet = dynamic(() =>
  import("./ShortcutSheet").then((module) => module.ShortcutSheet),
);

/** The palette is fetched once the page has settled: whoever opens it goes straight on typing. */
const PALETTE_AFTER_MS = 2_000;
/** How long a key that must be pressed twice waits for the second time. */
const CONFIRM_MS = 3_000;
/** What Space already presses, when the keyboard is on it. */
const PRESSABLE = "button, a[href], summary, label, input, [role=button], [data-roving]";

function isTyping(target: Element | null): boolean {
  if (target === null) return false;
  if (target.closest("textarea, select, [contenteditable]:not([contenteditable=false])"))
    return true;
  const input = target.closest("input");
  return input !== null && !["checkbox", "radio", "button", "submit"].includes(input.type);
}

/** A dialog or a menu is open: its keys are its own. (The toasts are a popover too, but a manual
 * one, and always open.) */
function isCovered(): boolean {
  const { open } = useCommands.getState();
  if (open !== null && document.querySelector(`[data-dialog=${open}]`) === null) {
    return true; // Its code is still on the way.
  }
  return document.querySelector("dialog[open], [popover=auto]:popover-open") !== null;
}

/**
 * The keyboard shortcuts, and the two dialogs that list them. Every key goes through the same
 * list of commands as the palette. Keys do nothing while something is being typed or a dialog is
 * open, or when they were turned off in the sheet. Space keeps its meaning on a control reached with the keyboard; on one that was last
 * clicked with the mouse it starts and pauses, as in a video player.
 */
export function Commands() {
  const api = useApi();
  const router = useRouter();
  const actions = useMemo(() => commandActions(api, router), [api, router]);
  const used = useCommands((state) => state.used);

  useEffect(restoreSingleKeys, []);
  useEffect(() => {
    const timer = setTimeout(() => void loadPalette().catch(() => {}), PALETTE_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    /** The control the pointer pressed last, until the keyboard moves the focus. */
    let pointed: Element | null = null;
    let armed: { key: string; until: number } | null = null;
    let swallow = false; // A Space handled here must not also press a button when it is let go.

    const onClick = (event: MouseEvent) => {
      // A click made by the keyboard has no pointer behind it.
      if (event.detail > 0) pointed = document.activeElement;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === " " && swallow) event.preventDefault();
      swallow = false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab" || event.key.startsWith("Arrow")) pointed = null;
      const key = keyName(event);
      if (key === null || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      const palette = key === "mod+k";
      if (isCovered()) {
        if (palette) event.preventDefault(); // In a browser it would leave the page for its bar.
        return;
      }
      if (isTyping(target) && !palette) return;
      if (!palette && !useCommands.getState().singleKeys) return;
      const pressable = key === "space" ? (target?.closest(PRESSABLE) ?? null) : null;
      if (pressable !== null && pressable !== pointed) return;

      const command = buildCommands(commandState(), actions).find((one) => one.keys?.includes(key));
      if (command === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      swallow = key === "space";
      if (event.repeat && command.id !== "step") return;
      const confirmed = armed?.key === key && Date.now() < armed.until;
      armed = null; // Any other command calls it off.
      if (command.blocked !== null) {
        toast({ title: command.blocked, tone: "info" });
        return;
      }
      if (command.confirm !== undefined && !confirmed) {
        armed = { key, until: Date.now() + CONFIRM_MS };
        const label = keyLabel(key, false);
        toast({ title: `Press ${label} again to ${command.confirm}`, tone: "warning" });
        return;
      }
      command.run();
    };
    // Before the controls' own handlers, so that Space reaches only one of the two.
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("click", onClick, true);
    };
  }, [actions]);

  return (
    <>
      {used.palette && <CommandPalette actions={actions} />}
      {used.shortcuts && <ShortcutSheet actions={actions} />}
    </>
  );
}
