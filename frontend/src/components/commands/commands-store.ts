/** Which of the two command dialogs is open, and what other parts of the page do for a command. */
import { create } from "zustand";

import type { CommandActions } from "@/lib/commands/registry";

export type CommandDialog = "palette" | "shortcuts";

interface CommandsStore {
  open: CommandDialog | null;
  /** The dialogs that have been opened: their code is loaded the first time. */
  used: Record<CommandDialog, boolean>;
  /** Whether the keys without Cmd or Ctrl do anything: software that types what is said, for
   * one, presses them by accident. */
  singleKeys: boolean;
  setSingleKeys(on: boolean): void;
  show(dialog: CommandDialog): void;
  close(): void;
}

const SINGLE_KEYS = "udeshi-single-keys";

export const useCommands = create<CommandsStore>()((set) => ({
  open: null,
  used: { palette: false, shortcuts: false },
  singleKeys: true,
  setSingleKeys: (on) => {
    set({ singleKeys: on });
    try {
      if (on) localStorage.removeItem(SINGLE_KEYS);
      else localStorage.setItem(SINGLE_KEYS, "off");
    } catch {
      // Storage is blocked: it holds until the page is left.
    }
  },
  show: (dialog) => set((state) => ({ open: dialog, used: { ...state.used, [dialog]: true } })),
  close: () => set({ open: null }),
}));

/** Takes up what was chosen on an earlier visit. */
export function restoreSingleKeys(): void {
  try {
    if (localStorage.getItem(SINGLE_KEYS) === "off") useCommands.setState({ singleKeys: false });
  } catch {
    // Storage is blocked: the default holds.
  }
}

/** The commands whose work belongs to another part of the page. */
export type CommandHandlers = Pick<
  CommandActions,
  "focusTicket" | "cancelAll" | "flatten" | "newMarket" | "share"
>;

const provided: Partial<CommandHandlers>[] = [];

/**
 * Takes over some of those commands from their defaults (actions.ts), for as long as the part
 * that does is mounted. Returns the way to give them back, so it fits an effect:
 *
 *     useEffect(() => provideCommands({ focusTicket }), [focusTicket]);
 */
export function provideCommands(handlers: Partial<CommandHandlers>): () => void {
  provided.push(handlers);
  return () => {
    provided.splice(provided.indexOf(handlers), 1);
  };
}

/** What was provided, the latest first in line. */
export function providedCommands(): Partial<CommandHandlers> {
  return Object.assign({}, ...provided) as Partial<CommandHandlers>;
}
