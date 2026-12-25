/** What the commands do: the same as the buttons they stand for. */
import type { useRouter } from "next/navigation";

import { useAccount } from "@/components/account/account-store";
import { STEP_EVENTS } from "@/components/controls/actions";
import { useControls } from "@/components/controls/controls-store";
import { share } from "@/components/controls/share";
import { moveMarket } from "@/components/news/news-view";
import { useView, type View } from "@/components/shell/view-store";
import { draftKey, useTicket } from "@/components/ticket/ticket-store";
import { cancelAll, flatten } from "@/components/ticket/trading";
import { useTour } from "@/components/tour/tour-store";
import { toast } from "@/components/ui/toast";
import type { Api } from "@/lib/api";
import type { CommandActions, CommandState } from "@/lib/commands/registry";
import { goToStart } from "@/lib/markets";
import { isWatching } from "@/lib/role";
import { chartInterval, intervalOptions } from "@/lib/stream/intervals";
import { useTerminal } from "@/lib/stream/store";

import { useCommands } from "./commands-store";

/** Where the keyboard goes in each panel. */
const PANEL_TEST_IDS: Record<View, string> = {
  book: "orderbook",
  tape: "executions",
  trade: "order-ticket",
  portfolio: "portfolio",
  agents: "leaderboard",
  analytics: "analytics-charts",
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
    watching: isWatching(),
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
    focusTicket: (side) => {
      const { simulationId, selectedSymbol } = useTerminal.getState();
      if (simulationId === null || selectedSymbol === null) return;
      useTicket.getState().edit(draftKey(simulationId, selectedSymbol), { side });
      useView.getState().show("trade");
      onceShown(
        () =>
          document.querySelector<HTMLElement>(
            '[data-testid="order-ticket"] input[inputmode="numeric"]',
          ),
        (quantity) => {
          quantity.focus();
          (quantity as HTMLInputElement).select();
        },
      );
    },
    cancelAll: () => {
      const { simulationId } = useTerminal.getState();
      if (simulationId === null) return;
      if (useAccount.getState().orders.length === 0) {
        toast({ title: "You have no resting orders", tone: "info" });
        return;
      }
      void cancelAll(api, simulationId).then((count) => {
        if (count === 0) return; // It failed, which was said.
        toast({ title: `${count} ${count === 1 ? "order" : "orders"} cancelled`, tone: "success" });
      });
    },
    flatten: (symbol) => {
      const { simulationId } = useTerminal.getState();
      if (simulationId !== null) void flatten(api, simulationId, symbol);
    },
    newMarket: () => useControls.getState().openDialog(),
    share: () => void share(),
    copyReplay: () => {
      const { simulationId } = useTerminal.getState();
      if (simulationId !== null) void copyReplay(api, simulationId);
    },
    openInputs: () => {
      const { simulationId } = useTerminal.getState();
      if (simulationId !== null) window.open(api.inputsUrl(simulationId), "_blank", "noopener");
    },
    goToStart,
    takeTour: () => useTour.getState().begin(),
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
