/** When the interface may move. CSS follows the same two rules (globals.css). */
import { useSyncExternalStore } from "react";

/** Above this many simulated seconds per second, everything changes at once: flashing it all
 * says nothing. */
export const CALM_ABOVE_SPEED = 20;

/** True when the reader's system asks for less motion. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Whether a media query matches. The server, which cannot know, renders ``onServer``. */
export function useMediaQuery(query: string, onServer = false): boolean {
  return useSyncExternalStore(
    (notify) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", notify);
      return () => media.removeEventListener("change", notify);
    },
    () => window.matchMedia(query).matches,
    () => onServer,
  );
}
