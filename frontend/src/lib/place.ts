/**
 * The place in the address bar: which market is on screen, and which of its symbols
 * (`/?sim=…&symbol=…`), so that a reload, the Back button and a shared link lead to it.
 */

export interface Place {
  simulation: string | null;
  symbol: string | null;
}

/** What an id can look like. Anything else in a link is ignored: ids become part of paths. */
export const ID_PATTERN = /^[\w-]{1,64}$/;

export function readPlace(search: string): Place {
  const params = new URLSearchParams(search);
  const simulation = params.get("sim");
  return {
    simulation: simulation !== null && ID_PATTERN.test(simulation) ? simulation : null,
    symbol: params.get("symbol") || null,
  };
}

/** The address of a place, within the site. */
export function placeUrl({ simulation, symbol }: Place): string {
  if (simulation === null) return "/";
  const params = new URLSearchParams({ sim: simulation });
  if (symbol !== null) params.set("symbol", symbol);
  return `/?${params.toString()}`;
}
