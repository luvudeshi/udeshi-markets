/**
 * State the controls share: the new-simulation dialog (opened from the top bar and from the
 * no-simulation overlay) and a counter that tells simulation lists to refresh.
 */
import { create } from "zustand";

import { toast } from "@/components/ui/toast";
import { describeError } from "@/lib/errors";

interface ControlsStore {
  dialogOpen: boolean;
  /** The dialog has been opened: it stays mounted from then on, to keep what was entered. */
  dialogUsed: boolean;
  /** Incremented after a simulation is created or deleted. */
  listVersion: number;

  openDialog(): void;
  closeDialog(): void;
  simulationsChanged(): void;
  /** Reports ``error`` in the console and in a toast. */
  notify(error: unknown): void;
}

export const useControls = create<ControlsStore>()((set) => ({
  dialogOpen: false,
  dialogUsed: false,
  listVersion: 0,

  openDialog: () => set({ dialogOpen: true, dialogUsed: true }),
  closeDialog: () => set({ dialogOpen: false }),
  simulationsChanged: () => set((state) => ({ listVersion: state.listVersion + 1 })),
  notify: (error) => {
    console.error(error);
    const { title, lines } = describeError(error);
    toast({ title, tone: "error", detail: lines });
  },
}));
