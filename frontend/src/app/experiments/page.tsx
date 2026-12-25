import type { Metadata } from "next";

import { ExperimentDashboard } from "@/components/experiments/ExperimentDashboard";
import { TopBar } from "@/components/shell/TopBar";

export const metadata: Metadata = { title: "Experiments" };

export default function ExperimentsPage() {
  return (
    <div className="flex h-dvh flex-col">
      <TopBar />
      <main className="min-h-0 flex-1 overflow-y-auto">
        <h1 className="sr-only">Experiments</h1>
        <ExperimentDashboard />
      </main>
    </div>
  );
}
