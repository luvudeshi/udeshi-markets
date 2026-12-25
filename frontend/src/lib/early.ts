/**
 * What the terminal asks the API for while the application is still loading. An inline script in
 * the page's head decides where the visitor lands, by the same rule as the application
 * (TerminalStream): the market in the address, else the last one they opened, else the start
 * screen; never somebody else's. It says so on the root element (`data-landing`), so that the
 * first paint is the right one. It requests the list of simulations and opens that market's
 * stream, or requests the presets, and the application takes them over once it runs. That saves
 * about the time the scripts take to load and start, and a sleeping server starts waking that
 * much earlier.
 */
import { OWNED_KEY } from "./ownership";
import { ID_PATTERN } from "./place";
import type { SocketLike } from "./stream/connection";
import { DEFAULT_INTERVAL } from "./stream/intervals";
import type { PresetOut, SimulationOut } from "./types";

declare global {
  interface Window {
    __early?: {
      simulations?: Promise<SimulationOut[]>;
      presets?: Promise<PresetOut[]>;
      /** The stream's socket, and what it has received so far. */
      stream?: { url: string; socket: WebSocket; events: MessageEvent[] };
    };
  }
}

/** The inline script. The addresses it uses are those of `createApi` (api.ts); a stream opened
 * at any other than the one the application then wants is closed unused. */
export function earlyScript(apiUrl: string): string {
  const root = JSON.stringify(apiUrl.replace(/\/+$/, "")).replaceAll("<", "\\u003c");
  return `(function(){
if(location.pathname!=="/")return;
var root=${root},early=window.__early={},place=new URLSearchParams(location.search),id=place.get("sim");
if(!${ID_PATTERN}.test(id||"")){id=null;try{id=JSON.parse(localStorage.getItem("${OWNED_KEY}"))[0].id}catch(e){}}
document.documentElement.dataset.landing=id?"market":"start";
var get=function(path){var answer=fetch(root+path,{cache:"no-store"}).then(function(r){
if(!r.ok)throw new Error(r.status);return r.json()});answer.catch(function(){});return answer};
early.simulations=get("/api/simulations");
if(!id){early.presets=get("/api/presets");return}
var query=new URLSearchParams({format:2}),symbol=place.get("symbol");
if(symbol)query.set("focus",symbol);
query.set("interval_seconds",${DEFAULT_INTERVAL});
var url=root.replace(/^http/,"ws")+"/api/simulations/"+id+"/stream?"+query;
var stream=early.stream={url:url,socket:new WebSocket(url),events:[]};
stream.socket.onmessage=function(e){stream.events.push(e)}
})()`;
}

/** The list of simulations requested early, the first time this is called. */
export function takeEarlySimulations(): Promise<SimulationOut[]> | undefined {
  const early = window.__early;
  const simulations = early?.simulations;
  delete early?.simulations;
  return simulations;
}

/** The presets requested early, the first time this is called. */
export function takeEarlyPresets(): Promise<PresetOut[]> | undefined {
  const early = window.__early;
  const presets = early?.presets;
  delete early?.presets;
  return presets;
}

/**
 * The stream opened early, if it is at ``url`` and still open, the first time this is called.
 * What it has received is delivered as soon as the caller has set its handlers.
 */
export function takeEarlySocket(url: string): SocketLike | null {
  const stream = window.__early?.stream;
  delete window.__early?.stream;
  if (stream === undefined) return null;
  const { socket, events } = stream;
  if (stream.url !== url || socket.readyState > WebSocket.OPEN) {
    socket.close();
    return null;
  }
  queueMicrotask(() => {
    for (const event of events) socket.onmessage?.(event);
  });
  return socket as unknown as SocketLike;
}
