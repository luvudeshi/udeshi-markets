"use client";

import type { ConnectionState } from "@/lib/stream/connection";
import { useTerminal } from "@/lib/stream/store";

const LOOK: Record<ConnectionState, { label: string; dot: string }> = {
  idle: { label: "Not connected", dot: "bg-rule" },
  connecting: { label: "Connecting", dot: "bg-accent animate-pulse" },
  live: { label: "Live", dot: "bg-bid" },
  reconnecting: { label: "Reconnecting", dot: "bg-accent animate-pulse" },
  paused: { label: "Paused", dot: "bg-rule" },
  closed: { label: "Closed", dot: "bg-ask" },
};

/** The stream's state. Live is what the moving clock already says, so only the exceptions are
 * drawn: (re)connecting, paused (the tab was hidden), or closed (SessionBanner says why). Where the
 * bar is full, only the dot is. */
export function ConnectionStatus() {
  const connection = useTerminal((state) => state.connection);
  const detail = useTerminal((state) => state.connectionDetail);
  const look = LOOK[connection];
  return (
    <div
      className={
        connection === "live" ? "sr-only" : "flex shrink-0 items-center gap-1.5 text-muted"
      }
      data-testid="connection"
      data-state={connection}
      title={detail ?? undefined}
      role="status"
    >
      <span className={`size-1.5 rounded-full ${look.dot}`} aria-hidden="true" />
      <span className="max-xl:sr-only touch:max-[85rem]:sr-only">{look.label}</span>
    </div>
  );
}
