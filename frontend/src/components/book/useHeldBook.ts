"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { LevelOut, OrderBookOut } from "@/lib/types";

import { holdLevels, type BookSide, type HeldLevel } from "./holding";

/** How long the rows hold after the pointer last moved over them: long enough to aim and press,
 * short enough that a pointer left lying there does not freeze the book. */
const HOLD_MS = 800;

/**
 * Holds one side of the ladder to its prices while somebody aims at it: each row keeps its price
 * and shows what is there now. ``aim`` starts that, or prolongs it; it ends by itself (not while
 * ``pressed``, when another ``aim`` or a ``release`` is still to come), or with ``release``. The other side and the best prices in the middle stay live throughout.
 */
export function useHeldBook(book: OrderBookOut, onAim?: (holding: boolean) => void) {
  const [start, setStart] = useState<{ side: BookSide; levels: readonly LevelOut[] } | null>(null);
  const shown = useRef(book);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const holding = useRef<BookSide | null>(null);
  useEffect(() => {
    shown.current = book;
  }, [book]);

  const release = useCallback(() => {
    clearTimeout(timer.current);
    if (holding.current === null) return;
    holding.current = null;
    setStart(null);
    onAim?.(false);
  }, [onAim]);
  const aim = useCallback(
    (side: BookSide, pressed = false) => {
      clearTimeout(timer.current);
      if (!pressed) timer.current = setTimeout(release, HOLD_MS);
      if (holding.current === side) return;
      holding.current = side;
      setStart({ side, levels: sideOf(shown.current, side) });
      onAim?.(true);
    },
    [onAim, release],
  );
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (holding.current !== null) onAim?.(false);
      holding.current = null;
    },
    [onAim],
  );

  const levels = (side: BookSide): readonly HeldLevel[] =>
    start?.side === side ? holdLevels(start.levels, sideOf(book, side)) : sideOf(book, side);
  return { levels, holding: start !== null, aim, release };
}

function sideOf(book: OrderBookOut, side: BookSide): readonly LevelOut[] {
  return side === "ask" ? book.asks : book.bids;
}
