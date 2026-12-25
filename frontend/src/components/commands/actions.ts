/** What the commands do, and the defaults of those that other parts of the page may take over. */
import type { useRouter } from "next/navigation";

import { STEP_EVENTS } from "@/components/controls/actions";
import { useControls } from "@/components/controls/controls-store";
import { moveMarket } from "@/components/news/news-view";
import { useView, type View } from "@/components/shell/view-store";
import { toast } from "@/components/ui/toast";
import type { Api } from "@/lib/api";
import type { CommandActions, CommandState } from "@/lib/commands/registry";
import { chartInterval, intervalOptions } from "@/lib/stream/intervals";
import { useTerminal } from "@/lib/stream/store";

import { providedCommands, useCommands } from "./commands-store";

/** Where the keyboard goes in each panel. */
const PANEL_TEST_IDS: Record<View, string> = {
  book: "orderbook",
  tape: "executions",
  trade: "order-ticket",
  agents: "leaderboard",
  news: "news",
  markets: "markets",
};

/** How long after the server's answer the stream has surely said the same. */
const ECHO_MS = 1_000;

/** The speed asked for last. It counts until the stream has had time to say so, not just until
 * the speed changes: pressed twice, the key goes two places up, and the first of the two comes
 * back in between. */
let asked: { simulationId: string; speed: number } | null = null;

export function commandState(): CommandState {
  const { status, simulationId, connection, symbols, selectedSymbol, barInterval, chosenInterval } =
    useTerminal.getState();
  // As in the top bar: nothing can be done to one whose stream has ended, or that is not here.
  const current = status !== null && status.id === simulationId && connection !== "closed";
  const pending = asked?.simulationId === simulationId ? asked?.speed : undefined;
  return {
    state: current ? status.state : undefined,
    speed: pending ?? status?.speed ?? 1,
    symbols,
    selectedSymbol,
    interval: chartInterval(barInterval, chosenInterval),
    intervals: barInterval === null ? [] : intervalOptions(barInterval),
  };
}

/** Calls ``focus`` once what was just shown is on the page: React shows a hidden panel within
 * a frame or two. */
function onceShown(find: () => HTMLElement | null, focus: (element: HTMLElement) => void): void {
  let frames = 20;
  const look = () => {
    const element = find();
    if (element?.checkVisibility() === true) focus(element);
    else if ((frames -= 1) > 0) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

async function copy(text: string, title: string, detail?: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast({ title, tone: "success", ...(detail !== undefined && { detail }) });
  } catch {
    // Refused, or the page is not on a secure address: it can still be copied by hand.
    toast({ title: "Could not reach the clipboard. Here it is:", tone: "warning", detail: text });
  }
}

export function commandActions(api: Api, router: ReturnType<typeof useRouter>): CommandActions {
  let busy = false;
  let paced: Promise<unknown> = Promise.resolve(); // Speeds are set in the order asked for.
  /** One request at a time, like the buttons, on the simulation on screen. */
  const request = (work: (simulationId: string) => Promise<unknown>) => {
    const { simulationId } = useTerminal.getState();
    if (simulationId === null || busy) return;
    busy = true;
    work(simulationId)
      .catch((error: unknown) => useControls.getState().notify(error))
      .finally(() => (busy = false));
  };
  const showPanel = (view: View) => {
    useView.getState().show(view);
    onceShown(
      () =>
        document.querySelector<HTMLElement>(
          `[data-testid="${PANEL_TEST_IDS[view]}"] [tabindex="0"]`,
        ),
      (element) => element.focus(),
    );
  };

  const defaults: Required<ReturnType<typeof providedCommands>> = {
    focusTicket: (side) => {
      useView.getState().show("trade");
      const ticket = '[data-testid="order-ticket"]';
      onceShown(
        () => document.querySelector<HTMLElement>(`${ticket} input[inputmode="numeric"]`),
        (quantity) => {
          document
            .querySelectorAll<HTMLElement>(`${ticket} [aria-label="Side"] [role="radio"]`)
            [side === "buy" ? 0 : 1]?.click();
          quantity.focus();
          (quantity as HTMLInputElement).select();
        },
      );
    },
    cancelAll: () =>
      request(async (id) => {
        const { symbols } = useTerminal.getState();
        const orders = (
          await Promise.all(symbols.map((symbol) => api.myOrders(id, symbol)))
        ).flat();
        // One that fills meanwhile cannot be cancelled any more, which is no failure.
        const results = await Promise.allSettled(
          orders.map((order) => api.cancelOrder(id, order.symbol, order.order_id)),
        );
        const done = results.filter((result) => result.status === "fulfilled").length;
        const title =
          orders.length === 0
            ? "You have no resting orders"
            : `${done} ${done === 1 ? "order" : "orders"} cancelled`;
        toast({ title, tone: orders.length === 0 ? "info" : "success" });
      }),
    flatten: (symbol) =>
      request(async (id) => {
        const order = await api.flatten(id, symbol);
        const left = order.cancelled_quantity;
        toast(
          left === 0
            ? { title: `Your ${symbol} position is closed`, tone: "success" }
            : {
                title: `Your ${symbol} position is only partly closed`,
                tone: "warning",
                detail: `${order.filled_quantity} filled; the book had nothing for the other ${left}.`,
              },
        );
      }),
    newMarket: () => useControls.getState().openDialog(),
    share: () => void copy(window.location.href, "Link copied"),
  };
  const handler = <K extends keyof typeof defaults>(name: K) =>
    providedCommands()[name] ?? defaults[name];

  return {
    act: (action) =>
      request((id) => (action === "step" ? api.step(id, STEP_EVENTS) : api.lifecycle(id, action))),
    setSpeed: (speed) => {
      const { simulationId } = useTerminal.getState();
      if (simulationId === null) return;
      const mine = { simulationId, speed };
      asked = mine;
      const forget = () => {
        if (asked === mine) asked = null;
      };
      paced = paced
        .then(() => api.setSpeed(simulationId, speed))
        .then(
          () => void setTimeout(forget, ECHO_MS),
          (error: unknown) => {
            forget();
            useControls.getState().notify(error);
          },
        );
    },
    selectSymbol: (symbol) => useTerminal.getState().selectSymbol(symbol),
    chooseInterval: (seconds) => useTerminal.getState().chooseInterval(seconds),
    moveMarket,
    showPanel,
    focusTicket: (side) => handler("focusTicket")(side),
    cancelAll: () => handler("cancelAll")(),
    flatten: (symbol) => handler("flatten")(symbol),
    newMarket: () => handler("newMarket")(),
    share: () => handler("share")(),
    copyReplay: () => {
      const { simulationId } = useTerminal.getState();
      if (simulationId !== null) void copyReplay(api, simulationId);
    },
    openInputs: () => {
      const { simulationId } = useTerminal.getState();
      if (simulationId !== null) window.open(api.inputsUrl(simulationId), "_blank", "noopener");
    },
    openExperiments: () => router.push("/experiments"),
    openPalette: () => useCommands.getState().show("palette"),
    openShortcuts: () => useCommands.getState().show("shortcuts"),
  };
}

/** The command that runs a simulation again from its input log and compares the digests. */
export function replayCommand(api: Api, simulationId: string): string {
  return `curl -s ${api.inputsUrl(simulationId)} | uv run python -m udeshi_api.replay`;
}

export function copyReplay(api: Api, simulationId: string): Promise<void> {
  return copy(
    replayCommand(api, simulationId),
    "Replay command copied",
    "Run it in the project's repository: it replays this run, your orders and events included, and compares the digests.",
  );
}
