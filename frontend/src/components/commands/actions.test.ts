import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Api } from "@/lib/api";
import { useTerminal } from "@/lib/stream/store";
import type { SimulationOut } from "@/lib/types";

import { commandActions, commandState } from "./actions";

const streamed = (speed: number) =>
  useTerminal.setState({ status: { id: "a", state: "running", speed } as SimulationOut });

describe("the speed the keys go on from", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    useTerminal.setState({ simulationId: "a", connection: "live" });
    streamed(1);
  });
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const start = (setSpeed: (id: string, speed: number) => Promise<unknown>) =>
    commandActions({ setSpeed } as unknown as Api, { push: () => undefined } as never);

  it("is the one asked for last, while the stream still catches up", async () => {
    const setSpeed = vi.fn(() => Promise.resolve());
    const actions = start(setSpeed);
    actions.setSpeed(5);
    actions.setSpeed(10);
    expect(commandState().speed).toBe(10);
    await vi.advanceTimersByTimeAsync(50);
    expect(setSpeed.mock.calls).toEqual([
      ["a", 5],
      ["a", 10],
    ]);
    streamed(5); // The first of the two comes back.
    expect(commandState().speed).toBe(10);
    streamed(10);
    await vi.advanceTimersByTimeAsync(1_000);
    streamed(50); // Somebody else's.
    expect(commandState().speed).toBe(50);
  });

  it("is the stream's again after a refusal, and in another simulation", async () => {
    start(() => Promise.reject(new Error("no"))).setSpeed(5);
    await vi.advanceTimersByTimeAsync(0);
    expect(commandState().speed).toBe(1);
    start(() => new Promise(() => undefined)).setSpeed(5);
    useTerminal.setState({ simulationId: "b" });
    expect(commandState().speed).toBe(1);
  });
});
