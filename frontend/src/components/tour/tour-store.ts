/** Whether the tour is under way, and whether this visitor has been offered it. */
import { create } from "zustand";

import { readStored, writeStored } from "@/lib/ownership";

const OFFERED_KEY = "udeshi:tour";

interface TourStore {
  /** The step on screen; null while there is no tour. */
  step: number | null;
  /** The offer is on screen. */
  offering: boolean;
  begin(): void;
  go(step: number): void;
  end(): void;
  /** Offers the tour, once per visitor. */
  offer(): void;
  decline(): void;
}

export const useTour = create<TourStore>()((set) => ({
  step: null,
  offering: false,
  begin: () => {
    writeStored(OFFERED_KEY, "yes");
    set({ step: 0, offering: false });
  },
  go: (step) => set({ step }),
  end: () => set({ step: null }),
  offer: () => {
    if (readStored(OFFERED_KEY) !== null) return;
    writeStored(OFFERED_KEY, "yes");
    set({ offering: true });
  },
  decline: () => set({ offering: false }),
}));
