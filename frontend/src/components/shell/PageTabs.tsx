"use client";

import { Tabs } from "@/components/ui/controls";
import { useMediaQuery } from "@/components/ui/motion";
import { useWatching } from "@/lib/role";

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
  // A visitor who only watches holds nothing: the portfolio is the owner's.
  const watching = useWatching();
  const phoneTabs = watching ? PHONE_TABS.filter(({ id }) => id !== "portfolio") : PHONE_TABS;
  // The markets have no tab on a phone: its symbol chips stand in for them.
  const shown = view === "markets" ? "book" : watching && view === "portfolio" ? "trade" : view;
  return (
    <div
      className={`h-11 shrink-0 items-stretch bg-panel px-2.5 shadow-[0_0_0_1px_var(--color-line)] ${className}`}
      data-testid="page-tabs"
    >
      <Tabs
        tabs={phone ? phoneTabs : TABLET_TABS}
        value={phone ? shown : side}
        onChange={show}
        label="Panels"
        controls="panels"
        className="*:mb-0 max-md:w-full max-md:gap-0 max-md:*:min-w-11 max-md:*:flex-auto md:gap-5"
      />
    </div>
  );
}
