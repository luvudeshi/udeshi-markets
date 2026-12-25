"use client";

import { useEffect } from "react";

import { toast } from "@/components/ui/toast";
import { useTerminal } from "@/lib/stream/store";

import { announcement } from "./events";

/** A toast for every event a visitor causes, whoever it was, and one a simulated minute later
 * with what came of it. Events that were there before this page was are not announced. */
export function EventAnnouncer() {
  useEffect(() => {
    const announced = new Set<number>();
    return useTerminal.subscribe((state, previous) => {
      if (state.snapshots !== previous.snapshots) {
        // Another simulation or another run; or the same one, whose events still count.
        if (state.run !== previous.run || state.status?.id !== previous.status?.id) {
          announced.clear();
        }
        return;
      }
      if (state.events === previous.events) return;
      for (const event of state.events) {
        const before = previous.events.find((other) => other.id === event.id);
        if (before === event || (before !== undefined && !announced.has(event.id))) continue;
        announced.add(event.id);
        const said = announcement(before, event);
        if (said !== null) toast({ ...said, tone: before === undefined ? "success" : "info" });
      }
    });
  }, []);
  return null;
}
