/**
 * What the terminal asks the API for while the application is still loading: an inline script in
 * the page's head requests the list of simulations and opens the active one's stream, and the
 * application takes both over once it runs. That saves about the time the scripts take to load
 * and start, and a sleeping server starts waking that much earlier.
 */
import type { SocketLike } from "./stream/connection";
import { DEFAULT_INTERVAL } from "./stream/intervals";
import type { SimulationOut } from "./types";

declare global {
  interface Window {
    __early?: {
      simulations?: Promise<SimulationOut[]>;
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
var root=${root},early=window.__early={};
early.simulations=fetch(root+"/api/simulations",{cache:"no-store"}).then(function(r){
if(!r.ok)throw new Error(r.status);return r.json()});
early.simulations.then(function(list){
var active=list.find(function(s){return s.active});
if(!active||!window.__early)return;
var url=root.replace(/^http/,"ws")+"/api/simulations/"+active.id+"/stream?format=2&interval_seconds=${DEFAULT_INTERVAL}";
var stream=early.stream={url:url,socket:new WebSocket(url),events:[]};
stream.socket.onmessage=function(e){stream.events.push(e)}
}).catch(function(){})})()`;
}

/** The list of simulations requested early, the first time this is called. */
export function takeEarlySimulations(): Promise<SimulationOut[]> | undefined {
  const early = window.__early;
  const simulations = early?.simulations;
  delete early?.simulations;
  return simulations;
}

/**
 * The stream opened early, if it is at ``url`` and still open, the first time this is called.
 * What it has received is delivered as soon as the caller has set its handlers.
 */
export function takeEarlySocket(url: string): SocketLike | null {
  const stream = window.__early?.stream;
  delete window.__early; // From here on the script opens nothing more.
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
