"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

import { useTerminal } from "@/lib/stream/store";

import { CALM_ABOVE_SPEED, prefersReducedMotion } from "./motion";

type Shown = number | null | undefined;
type Tone = "direction" | "neutral";

/** A cell flashes at most this often, however fast its value changes. */
const MIN_GAP_MS = 250;
const FLASH_MS: Record<Tone, number> = { direction: 450, neutral: 250 };
const ARRIVAL_MS = 4_000;

/** Whether to animate now: not at speeds where everything changes at once, nor for a reader who
 * asks for less motion. */
function mayMove(): boolean {
  return !prefersReducedMotion() && (useTerminal.getState().status?.speed ?? 0) <= CALM_ABOVE_SPEED;
}

/** The colour a change flashes in: up, down, or neither. Null when there is nothing to show
 * (no change, or a value that appeared or went away). */
export function flashColor(previous: Shown, value: Shown, tone: Tone): string | null {
  if (previous === null || previous === undefined || value === null || value === undefined) {
    return null;
  }
  if (previous === value) return null;
  if (tone === "neutral") return "rgb(221 226 232 / 0.14)";
  return value > previous ? "rgb(47 185 138 / 0.28)" : "rgb(239 82 96 / 0.28)";
}

/**
 * Flashes an element's background when the value it shows changes: green up, red down, or grey
 * with ``tone`` "neutral" (a size, which is not good or bad). Put the returned ref on the
 * element, and give the element a key when it can come to show something else (another symbol),
 * so that a switch is not taken for a move. Runs outside React: a flash renders nothing.
 */
export function useFlash<T extends HTMLElement>(
  value: Shown,
  tone: Tone = "direction",
): RefObject<T | null> {
  const element = useRef<T>(null);
  const previous = useRef<Shown>(value);
  const flashedAt = useRef(-Infinity);
  const color = useRef<string | null>(null);
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const changed = flashColor(previous.current, value, tone);
    // Through an empty side (null) the last price is remembered, as useDirection does.
    if (value !== null && value !== undefined) previous.current = value;
    if (changed === null) return;
    color.current = changed;
    if (waiting.current !== undefined) return;
    const flash = () => {
      waiting.current = undefined;
      if (color.current === null || element.current === null || !mayMove()) return;
      flashedAt.current = performance.now();
      element.current.animate(
        [{ backgroundColor: color.current }, { backgroundColor: "transparent" }],
        { duration: FLASH_MS[tone], easing: "ease-out" },
      );
    };
    // A change too soon after a flash waits its turn, and the last one wins: dropping it would
    // leave the colour of an older move on a price that has since gone the other way.
    const wait = flashedAt.current + MIN_GAP_MS - performance.now();
    if (wait <= 0) flash();
    else waiting.current = setTimeout(flash, wait);
  }, [value, tone]);

  useEffect(
    () => () => {
      clearTimeout(waiting.current);
      waiting.current = undefined;
    },
    [],
  );

  return element;
}

/**
 * Marks an element that has just arrived (a news item) with an amber edge that fades over four
 * seconds: once, when it is first on screen. A CSS animation would play again each time the
 * panel around it comes back to the front.
 */
export function useArrival<T extends HTMLElement>(arrived: boolean): RefObject<T | null> {
  const element = useRef<T>(null);
  const seen = useRef(false);
  useEffect(() => {
    if (seen.current) return;
    seen.current = true;
    if (!arrived || !mayMove()) return;
    element.current?.animate(
      [
        {
          backgroundColor: "rgb(226 166 64 / 0.14)",
          boxShadow: "inset 2px 0 0 rgb(226 166 64)",
        },
        {},
      ],
      { duration: ARRIVAL_MS, easing: "ease-out" },
    );
  }, [arrived]);
  return element;
}

interface Move {
  /** The last value there was: an empty side (null) does not forget it. */
  value: Shown;
  direction: -1 | 0 | 1;
}

/** ``last``, updated with the value now shown; the same object when nothing moved. */
export function nextMove(last: Move, value: Shown): Move {
  if (value === null || value === undefined || value === last.value) return last;
  if (last.value === null || last.value === undefined) return { value, direction: 0 };
  return { value, direction: value > last.value ? 1 : -1 };
}

/** Which way a displayed value last moved: 1 up, -1 down, 0 before it has. */
export function useDirection(value: Shown): -1 | 0 | 1 {
  const [last, setLast] = useState<Move>({ value, direction: 0 });
  const move = nextMove(last, value);
  if (move !== last) setLast(move);
  return move.direction;
}
