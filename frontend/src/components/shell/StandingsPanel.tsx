"use client";

import { Activity, useState } from "react";

import { Analytics, type PnlBasis } from "@/components/analytics/Analytics";
import {
  Leaderboard,
  LeaderboardFilter,
  type StrategyFilter,
} from "@/components/leaderboard/Leaderboard";
import { Panel } from "@/components/ui/Panel";
import { Segmented, Tabs } from "@/components/ui/controls";

import { useView, type StandingView } from "./view-store";

const TABS: readonly { id: StandingView; label: string }[] = [
  { id: "agents", label: "Leaderboard" },
  { id: "analytics", label: "Analytics" },
];
const BASES: readonly PnlBasis[] = ["agent", "total"];

/** Who is winning, as a table now and as curves over the run. The hidden one stops fetching. */
export function StandingsPanel({ className = "" }: { className?: string }) {
  const standing = useView((state) => state.standing);
  const show = useView((state) => state.show);
  const [filter, setFilter] = useState<StrategyFilter>("all");
  const [basis, setBasis] = useState<PnlBasis>("agent");
  const analytics = standing === "analytics";
  return (
    <Panel
      title={
        <>
          <div className="h-full max-lg:hidden">
            <Tabs
              tabs={TABS}
              value={standing}
              onChange={show}
              label="Standings"
              controls="standings"
            />
          </div>
          {/* Narrower, the page's own tabs choose between the two. */}
          <h2 className="panel-title truncate lg:hidden">
            {analytics ? "Analytics" : "Leaderboard"}
          </h2>
        </>
      }
      actions={
        analytics ? (
          <Segmented<PnlBasis>
            label="Profit shown"
            options={BASES}
            value={basis}
            onChange={setBasis}
            format={(value) => (value === "agent" ? "Per agent" : "Total")}
          />
        ) : (
          <LeaderboardFilter value={filter} onChange={setFilter} />
        )
      }
      className={className}
      testId="standings"
    >
      <div id="standings" className="h-full">
        <Activity mode={analytics ? "hidden" : "visible"}>
          <Leaderboard filter={filter} />
        </Activity>
        <Activity mode={analytics ? "visible" : "hidden"}>
          <Analytics basis={basis} />
        </Activity>
      </div>
    </Panel>
  );
}
