/** What can be done to a simulation in each state, and how the controls present it. */
import type { Lifecycle } from "@/lib/api";
import type { SimulationState } from "@/lib/types";

/** Events processed by one Step while paused. */
export const STEP_EVENTS = 1_000;

/** The speeds offered, in simulated seconds per second. */
export const SPEEDS: readonly number[] = [0.5, 1, 5, 10, 50, 100];

export type Action = Lifecycle | "step";

/** Runs one request at a time, reporting its failure. */
export type Run = (work: () => Promise<unknown>) => Promise<void>;

/** The next thing to do in each state: the bar's one main button. (The server checks every
 * action again: 409 invalid_state otherwise.) */
export const MAIN_ACTION: Record<SimulationState, { action: Action; label: string }> = {
  created: { action: "start", label: "Start" },
  running: { action: "pause", label: "Pause" },
  paused: { action: "resume", label: "Resume" },
  stopped: { action: "reset", label: "Reset" },
  completed: { action: "reset", label: "Reset" },
  failed: { action: "reset", label: "Reset" },
};

export const ACTION_TITLES = {
  step: `Process the next ${STEP_EVENTS.toLocaleString("en-US")} events`,
  reset: "Rebuild it from its seed, back to time zero",
  stop: "End the run here",
};
