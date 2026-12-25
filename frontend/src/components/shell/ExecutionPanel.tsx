"use client";

import { Activity } from "react";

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
];

/** The tape and the order ticket: the tape has a column of its own on a wide screen, else they
 * share a panel. The hidden one keeps what was typed into it, and stops fetching. */
export function ExecutionPanel({ className = "" }: { className?: string }) {
  const wide = useMediaQuery(WIDE);
  const watching = useWatching();
  const execution = useView((state) => state.execution);
  const show = useView((state) => state.show);
  return (
    <>
      <Panel
        title={
          wide ? (
            "Order entry"
          ) : (
            <Tabs
              tabs={TABS}
              value={execution}
              onChange={show}
              label="Executions"
              controls="executions"
            />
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
          <Activity mode={wide || execution === "trade" ? "visible" : "hidden"}>
            {watching ? (
              <Empty>
                Orders go into markets of your own. Open one above, and trade against everyone in
                it.
              </Empty>
            ) : (
              <OrderTicket />
            )}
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
