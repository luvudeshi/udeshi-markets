/**
 * An inline script for the page's head that asks the API for the list of simulations while the
 * application is still loading, which also starts waking a sleeping server that much earlier.
 * `loadSimulations` (simulations.ts) picks the answer up. Only the terminal needs it.
 */
export function earlyRequestScript(apiUrl: string): string {
  const url = JSON.stringify(`${apiUrl.replace(/\/+$/, "")}/api/simulations`).replaceAll(
    "<",
    "\\u003c",
  );
  return (
    `if(location.pathname==="/"){window.__simulations=fetch(${url},{cache:"no-store"})` +
    `.then(function(r){if(!r.ok)throw new Error(r.status);return r.json()});` +
    `window.__simulations.catch(function(){})}`
  );
}
