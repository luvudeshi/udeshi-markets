"use client";

import { useEffect, useRef } from "react";

import { decimalsOf, fmtNumber } from "@/lib/format";
import { useSelectedMarket } from "@/lib/stream/store";

const NAME = "Udeshi Markets";
const UPDATE_MS = 1_000;

/** The selected market's price in the browser tab, at most once a second. */
export function LiveTitle() {
  const market = useSelectedMarket()?.market;
  const text =
    market === undefined || market.last_price === null
      ? NAME
      : `${market.symbol} ${fmtNumber(market.last_price, decimalsOf(market.tick_size))} · ${NAME}`;
  const shown = useRef({ title: NAME, at: -Infinity });

  useEffect(() => {
    // Throttled, not debounced: a price that never rests still gets through.
    const wait = Math.max(0, UPDATE_MS - (performance.now() - shown.current.at));
    const timer = setTimeout(() => {
      document.title = text;
      shown.current = { title: text, at: performance.now() };
    }, wait);
    return () => clearTimeout(timer);
  }, [text]);

  useEffect(() => {
    // The stream can be faster than hydration, which then puts the page's own title back.
    const observer = new MutationObserver(() => {
      if (document.title === NAME && shown.current.title !== NAME) {
        document.title = shown.current.title;
      }
    });
    observer.observe(document.head, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      // Leaving the page: the next one may have set its own title already.
      if (document.title === shown.current.title) document.title = NAME;
    };
  }, []);
  return null;
}
