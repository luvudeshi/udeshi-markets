/** Which of the two command dialogs is open, and whether single keys do anything. */
import { create } from "zustand";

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
