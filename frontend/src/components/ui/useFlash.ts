"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

import { useTerminal } from "@/lib/stream/store";

import { CALM_ABOVE_SPEED, prefersReducedMotion } from "./motion";

type Shown = number | null | undefined;
type Tone = "direction" | "neutral";

/** A cell flashes at most this often, however fast its value changes. */
const MIN_GAP_MS = 250;
const FLASH_MS: Record<Tone, number> = { direction: 450, neutral: 250 };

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

  useEffect(() => {
    const color = flashColor(previous.current, value, tone);
    previous.current = value;
    if (color === null || element.current === null) return;
    const now = performance.now();
    if (now - flashedAt.current < MIN_GAP_MS || prefersReducedMotion()) return;
    if ((useTerminal.getState().status?.speed ?? 0) > CALM_ABOVE_SPEED) return;
    flashedAt.current = now;
    element.current.animate([{ backgroundColor: color }, { backgroundColor: "transparent" }], {
      duration: FLASH_MS[tone],
      easing: "ease-out",
    });
  }, [value, tone]);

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
