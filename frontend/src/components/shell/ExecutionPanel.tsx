"use client";

import { Activity } from "react";

import { OrderTicket } from "@/components/ticket/OrderTicket";
import { TradeTape } from "@/components/tape/TradeTape";
import { useMediaQuery } from "@/components/ui/motion";
import { Panel } from "@/components/ui/Panel";
import { Tabs } from "@/components/ui/controls";

import { useView, WIDE, type ExecutionView } from "./view-store";

const TABS: readonly { id: ExecutionView; label: string }[] = [
  { id: "tape", label: "Trade tape" },
  { id: "trade", label: "Order entry" },
];

/** The tape and the order ticket: the tape has a column of its own on a wide screen,
 * else they share a panel.
 * The hidden one keeps what was typed into it, and stops fetching. */
export function ExecutionPanel({ className = "" }: { className?: string }) {
  const wide = useMediaQuery(WIDE);
  const execution = useView((state) => state.execution);
  const show = useView((state) => state.show);
  if (wide) {
    return (
      <>
        <Panel title="Order entry" className={className}>
          <OrderTicket />
        </Panel>
        <Panel title="Trade tape" className="col-start-4 row-span-2 row-start-1">
          <TradeTape />
        </Panel>
      </>
    );
  }
  return (
    <Panel
      title={
        <Tabs
          tabs={TABS}
          value={execution}
          onChange={show}
          label="Executions"
          controls="executions"
        />
      }
      // On a phone the page's own tabs choose between the two.
      headerClassName="max-md:hidden"
      className={className}
      testId="executions"
    >
      <div id="executions" className="h-full">
        <Activity mode={execution === "tape" ? "visible" : "hidden"}>
          <TradeTape />
        </Activity>
        <Activity mode={execution === "trade" ? "visible" : "hidden"}>
          <OrderTicket />
        </Activity>
      </div>
    </Panel>
  );
}
