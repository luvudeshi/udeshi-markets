/**
 * Since when the server has not answered: one time for the start screen and for the card over a
 * market, so that going from one to the other does not start the count again.
 */
let since: number | null = null;

/** When the present silence began. The first is counted from when the page was opened: that is
 * when it asked. */
export function silentSince(): number {
  since ??= performance.now() < 5_000 ? 0 : performance.now();
  return since;
}

/** The server has answered. */
export function heard(): void {
  since = null;
}
