"use client";

import { Tabs } from "@/components/ui/controls";
import { useMediaQuery } from "@/components/ui/motion";

import { PHONE, useView, type View } from "./view-store";

const PHONE_TABS: readonly { id: View; label: string }[] = [
  { id: "book", label: "Book" },
  { id: "tape", label: "Tape" },
  { id: "trade", label: "Trade" },
  { id: "portfolio", label: "Portfolio" },
  { id: "agents", label: "Agents" },
  { id: "analytics", label: "Analytics" },
  { id: "news", label: "News" },
];
const TABLET_TABS: readonly { id: View; label: string }[] = [
  { id: "agents", label: "Agents" },
  { id: "analytics", label: "Analytics" },
  { id: "news", label: "News" },
  { id: "markets", label: "Markets" },
];

/** The page's own tabs, where its panels do not fit side by side (see view-store.ts). */
export function PageTabs({ className = "" }: { className?: string }) {
  const phone = useMediaQuery(PHONE, true);
  const view = useView((state) => state.view);
  const side = useView((state) => state.side);
  const show = useView((state) => state.show);
  return (
    <div
      className={`h-11 shrink-0 items-stretch bg-panel px-2.5 shadow-[0_0_0_1px_var(--color-line)] ${className}`}
      data-testid="page-tabs"
    >
      <Tabs
        tabs={phone ? PHONE_TABS : TABLET_TABS}
        // The markets have no tab on a phone: its symbol chips stand in for them.
        value={phone ? (view === "markets" ? "book" : view) : side}
        onChange={show}
        label="Panels"
        controls="panels"
        className="max-md:w-full max-md:justify-between max-md:*:flex-1 md:gap-5"
      />
    </div>
  );
}
