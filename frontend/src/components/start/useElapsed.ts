import { useEffect, useState } from "react";

/** Whole seconds since ``active`` became true (since the page was opened, if it was then), and
 * 0 while it is not. */
export function useElapsed(active: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) return;
    // What the page was opened with has been waited for since then.
    const began = performance.now() < 5_000 ? 0 : performance.now();
    const update = () => setSeconds(Math.floor((performance.now() - began) / 1_000));
    update();
    const timer = setInterval(update, 1_000);
    return () => {
      clearInterval(timer);
      setSeconds(0);
    };
  }, [active]);
  return seconds;
}
