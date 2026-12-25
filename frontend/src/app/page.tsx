"use client";

import dynamic from "next/dynamic";
import { Activity, type ReactNode } from "react";

import { AccountSync } from "@/components/account/AccountSync";
import { OrderBook } from "@/components/book/OrderBook";
import { Commands } from "@/components/commands/Commands";
import { useControls } from "@/components/controls/controls-store";
import { SimulationControls } from "@/components/controls/SimulationControls";
import { EventAnnouncer } from "@/components/news/EventAnnouncer";
import { NewsFeed } from "@/components/news/NewsFeed";
import { MarketOverview } from "@/components/overview/MarketOverview";
import { ExecutionPanel } from "@/components/shell/ExecutionPanel";
import { LiveTitle } from "@/components/shell/LiveTitle";
import { PageTabs } from "@/components/shell/PageTabs";
import { SessionBanner } from "@/components/shell/SessionBanner";
import { StandingsPanel } from "@/components/shell/StandingsPanel";
import { SymbolChips } from "@/components/shell/SymbolChips";
import { TerminalStream } from "@/components/shell/TerminalStream";
import { TopBar } from "@/components/shell/TopBar";
import { PHONE, TABLET, useView, type SideView } from "@/components/shell/view-store";
import { Stage } from "@/components/start/Stage";
import { StartScreen } from "@/components/start/StartScreen";
import { useStage } from "@/components/start/useStage";
import { Tour } from "@/components/tour/Tour";
import { CALM_ABOVE_SPEED, useMediaQuery } from "@/components/ui/motion";
import { useTerminal } from "@/lib/stream/store";

// The chart library is a third of the page's JavaScript: a chunk of its own lets everything
// else become interactive first. It is still rendered on the server, so its place is held.
const PriceChart = dynamic(() =>
  import("@/components/chart/PriceChart").then((module) => module.PriceChart),
);
// Loaded when first opened, and kept from then on: it promises to remember what was entered.
const NewSimulationDialog = dynamic(() =>
  import("@/components/controls/NewSimulationDialog").then((module) => module.NewSimulationDialog),
);

/** A panel that is not always in front. What hides it is CSS, so the first paint is right; it
 * then also stops working behind the scenes (React renders and fetches nothing for it). */
function Pane({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  return <Activity mode={hidden ? "hidden" : "visible"}>{children}</Activity>;
}

/**
 * The terminal. From 1024 px the panels tile the window in three columns (from 1760 px a
 * fourth holds the tape): markets and news | chart and leaderboard (or analytics) | book and executions. From 768 px: chart and book
 * over one tabbed panel and the executions. Narrower, a phone: symbols, chart, then one panel
 * at a time. A visitor without a market gets the start screen instead, and cards in front of the
 * dimmed panels say what a market that is opening, gone or finished is doing. Every panel scrolls by itself, and the page only where a window is too short.
 */
export default function TerminalPage() {
  const phone = useMediaQuery(PHONE);
  const tablet = useMediaQuery(TABLET);
  const view = useView((state) => state.view);
  const side = useView((state) => state.side);
  const calm = useTerminal((state) => (state.status?.speed ?? 0) > CALM_ABOVE_SPEED);
  const starting = useTerminal((state) => state.simulationId === null);
  const stage = useStage();
  const dialogUsed = useControls((state) => state.dialogUsed);

  const inFront = (...panes: SideView[]) =>
    `${panes.some((pane) => pane === view) ? "" : "max-md:hidden"} ${panes.includes(side) ? "" : "md:max-lg:hidden"} max-md:min-h-64 max-md:flex-1 md:max-lg:col-start-1 md:max-lg:row-start-4`;
  const behind = (...panes: SideView[]) =>
    (phone && !panes.some((pane) => pane === view)) || (tablet && !panes.includes(side));
  const executing = view === "tape" || view === "trade" || view === "portfolio";

  return (
    <div className="flex h-dvh flex-col" data-calm={calm || undefined}>
      <h1 className="sr-only">Trading terminal</h1>
      <TopBar>
        <SimulationControls />
      </TopBar>
      <SessionBanner />
      <TerminalStream />
      <AccountSync />
      <EventAnnouncer />
      <Commands />
      <LiveTitle />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <main
          id="panels"
          // Behind a card there is nothing to press, and the reveal is one fade.
          inert={stage !== null}
          // Under the start screen it is laid out but not drawn: the chart must know its size.
          className="relative min-h-0 flex-1 gap-px starting:invisible transition-opacity duration-300 inert:opacity-25 overflow-y-auto overscroll-contain max-md:flex max-md:flex-col md:grid md:grid-cols-[minmax(0,1fr)_320px] md:grid-rows-[auto_minmax(280px,1.2fr)_auto_minmax(200px,1fr)] lg:grid-cols-[272px_minmax(0,1fr)_320px] lg:grid-rows-[minmax(0,1fr)_minmax(0,38%)] lg:overflow-hidden 2xl:grid-cols-[288px_minmax(0,1fr)_372px] min-[110rem]:grid-cols-[312px_minmax(0,1fr)_352px_400px]"
        >
          <SymbolChips className="flex md:col-span-2 lg:hidden" />
          {/* On a phone the chart makes room for the ticket, which is taller than the other panels. */}
          <PriceChart
            className={`${view === "trade" ? "max-md:h-[28dvh] max-md:min-h-44" : "max-md:h-[40dvh] max-md:min-h-56"} max-md:shrink-0 lg:col-start-2 lg:row-start-1`}
          />
          <PageTabs className="flex md:col-start-1 md:row-start-3 lg:hidden" />
          <Pane hidden={phone && view !== "book"}>
            <OrderBook
              className={`${view === "book" ? "" : "max-md:hidden"} max-md:min-h-64 max-md:flex-1 md:col-start-2 md:row-start-2 lg:col-start-3 lg:row-start-1`}
            />
          </Pane>
          <Pane hidden={phone && !executing}>
            <ExecutionPanel
              className={`${executing ? "" : "max-md:hidden"} max-md:min-h-64 max-md:flex-1 md:col-start-2 md:row-span-2 md:row-start-3 lg:col-start-3 lg:row-span-1 lg:row-start-2`}
            />
          </Pane>
          <Pane hidden={behind("agents", "analytics")}>
            <StandingsPanel
              className={`${inFront("agents", "analytics")} lg:col-start-2 lg:row-start-2`}
            />
          </Pane>
          <Pane hidden={behind("news")}>
            <NewsFeed className={`${inFront("news")} lg:col-start-1 lg:row-start-2`} />
          </Pane>
          <Pane hidden={behind("markets")}>
            <MarketOverview className={`${inFront("markets")} lg:col-start-1 lg:row-start-1`} />
          </Pane>
        </main>
        <Stage kind={stage} />
        {starting && <StartScreen />}
      </div>
      <Tour ready={!starting && stage === null} />
      {dialogUsed && <NewSimulationDialog />}
    </div>
  );
}
