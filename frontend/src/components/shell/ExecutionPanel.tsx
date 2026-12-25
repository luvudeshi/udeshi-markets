"use client";

import { Activity } from "react";

import { PortfolioPanel } from "@/components/account/PortfolioPanel";
import { KeyOf } from "@/components/commands/Keys";
import { OrderTicket } from "@/components/ticket/OrderTicket";
import { TradeTape } from "@/components/tape/TradeTape";
import { useMediaQuery } from "@/components/ui/motion";
import { Empty, Panel } from "@/components/ui/Panel";
import { useWatching } from "@/lib/role";
import { Tabs } from "@/components/ui/controls";

import { useView, WIDE, type ExecutionView } from "./view-store";

const TABS: readonly { id: ExecutionView; label: string }[] = [
  { id: "tape", label: "Trade tape" },
  { id: "trade", label: "Order entry" },
  { id: "portfolio", label: "Portfolio" },
];

/** The tape, the order ticket and the visitor's portfolio, one at a time; on a wide screen the
 * tape has a column of its own. Those behind keep their state, and stop working. */
export function ExecutionPanel({ className = "" }: { className?: string }) {
  const wide = useMediaQuery(WIDE);
  const watching = useWatching();
  const chosen = useView((state) => state.execution);
  // The portfolio of a market only watched is somebody else's.
  const possible = watching && chosen === "portfolio" ? "trade" : chosen;
  const execution = wide && possible === "tape" ? "trade" : possible;
  const show = useView((state) => state.show);
  return (
    <>
      <Panel
        title={
          <Tabs
            tabs={TABS.filter(
              ({ id }) => !(wide && id === "tape") && !(watching && id === "portfolio"),
            )}
            value={execution}
            onChange={show}
            label="Executions"
            controls="executions"
          />
        }
        actions={
          !watching && (
            <span className="flex gap-1" title="Buy or sell from the keyboard">
              <KeyOf shortcut="buy" />
              <KeyOf shortcut="sell" />
            </span>
          )
        }
        // On a phone the page's own tabs choose between the two.
        headerClassName="max-md:hidden"
        className={className}
        testId="executions"
      >
        <div id="executions" className="h-full">
          {!wide && (
            <Activity mode={execution === "tape" ? "visible" : "hidden"}>
              <TradeTape />
            </Activity>
          )}
          {/* In the same place on every width, so that resizing the window keeps the draft. */}
          <Activity mode={execution === "trade" ? "visible" : "hidden"}>
            {watching ? (
              <Empty>
                Only its owner trades in this market. Open one of your own above, and trade against
                everyone in it.
              </Empty>
            ) : (
              <OrderTicket />
            )}
          </Activity>
          <Activity mode={execution === "portfolio" ? "visible" : "hidden"}>
            <PortfolioPanel />
          </Activity>
        </div>
      </Panel>
      {/* The column is there from the first paint, before the width is known to the script. */}
      <Panel title="Trade tape" className="col-start-4 row-span-2 row-start-1 max-[110rem]:hidden">
        {wide && <TradeTape />}
      </Panel>
    </>
  );
}
