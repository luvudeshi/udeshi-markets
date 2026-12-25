import { useEffect, useState } from "react";

/** Whole seconds since ``active`` became true, and 0 while it is not. ``began`` says when that
 * was (`performance.now()`), if it was not just now. */
export function useElapsed(active: boolean, began: () => number = () => performance.now()): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) return;
    const start = began();
    const update = () => setSeconds(Math.floor((performance.now() - start) / 1_000));
    update();
    const timer = setInterval(update, 1_000);
    return () => {
      clearInterval(timer);
      setSeconds(0);
    };
    // ``began`` is asked once, when the wait begins.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  return seconds;
}
