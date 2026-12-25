"use client";

import { useEffect, useState, type ReactNode } from "react";

import { useBusy, useNext } from "@/components/start/Stage";
import { useResult } from "@/components/start/useResult";
import { Button } from "@/components/ui/controls";
import { useApi } from "@/lib/api-context";
import { fmtCompact, fmtSigned, fmtSimTime, participantTag, signClass } from "@/lib/format";
import { goToStart, openDefault, runKey, useMarkets } from "@/lib/markets";
import { useNames, useWatching } from "@/lib/role";
import { useTerminal } from "@/lib/stream/store";
import type { AgentOut } from "@/lib/types";

/** A connection down for less than this is back before anyone has read that it was. */
const LOST_MS = 4_000;

function Banner({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <div
      role="status"
      data-testid={testId}
      className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-5 gap-y-0.5 border-b border-line bg-raised px-3 py-1 starting:hidden max-md:gap-x-3"
    >
      {children}
    </div>
  );
}

/** Says under the top bar what is not obvious from the panels: that this is somebody else's
 * market, how a finished run went, that the connection is lost, or why the server refused it. */
export function SessionBanner() {
  const watching = useWatching();
  const kind = useTerminal((state) => {
    if (state.simulationId === null || state.gone) return null;
    if (state.connection === "closed") return "refused";
    if (state.connection === "reconnecting" && state.snapshots > 0) return "lost";
    const status = state.status?.id === state.simulationId ? state.status.state : undefined;
    return status === "completed" || status === "stopped" ? "ended" : null;
  });
  const gone = useTerminal((state) => state.gone);
  // A finished run is announced by a card first; the banner takes over when that is put away.
  const read = useMarkets((state) => state.read);
  const run = useTerminal((state) =>
    state.status?.state === "completed" ? runKey(state.simulationId ?? "", state.run) : null,
  );
  if (kind === "refused") return <Refused />;
  if (kind === "lost") return <Lost />;
  if (kind === "ended") return run === null || run === read ? <Ended /> : null;
  if (gone) return null;
  return watching ? <Watching /> : <Hint />;
}

/** What there is to see in a preset. Its opening takes a second or two, too short to read it
 * there. On a phone it starts as two lines. */
function Hint() {
  const text = useMarkets((state) => state.hint?.text ?? null);
  const shown =
    useTerminal((state) => state.simulationId) === useMarkets((state) => state.hint?.id);
  const [whole, setWhole] = useState(false);
  if (text === null || !shown) return null;
  return (
    <div
      data-testid="hint"
      className="flex min-h-8 shrink-0 items-center gap-2 border-b border-line bg-raised py-1 pl-3 starting:hidden"
    >
      <p className={`min-w-0 flex-1 leading-relaxed ${whole ? "" : "max-md:line-clamp-2"}`}>
        <span className="font-medium">What to look at.</span>{" "}
        <span className="text-muted">{text}</span>
      </p>
      {!whole && (
        <Button tone="ghost" className="md:hidden" onClick={() => setWhole(true)}>
          More
        </Button>
      )}
      <button
        type="button"
        aria-label="Put away what to look at"
        onClick={() => useMarkets.setState({ hint: null })}
        className="flex h-6 w-8 shrink-0 items-center justify-center text-muted hover:text-text touch:size-11"
      >
        ✕
      </button>
    </div>
  );
}

function Refused() {
  const api = useApi();
  const reason = useTerminal((state) => state.connectionDetail);
  const [busy, run] = useBusy();
  return (
    <Banner testId="closed-banner">
      <span>
        <span className="font-medium">Not live</span>
        <span className="text-muted">: {reason}</span>
      </span>
      <span className="flex gap-2">
        <Button onClick={() => window.location.reload()}>Try again</Button>
        <Button aria-disabled={busy !== null} onClick={() => run("own", () => openDefault(api))}>
          {busy === null ? "Open your own" : "Opening…"}
        </Button>
      </span>
    </Banner>
  );
}

function Lost() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), LOST_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!late) return null;
  return (
    <Banner testId="lost-banner">
      <span>
        <span className="font-medium">Connection lost.</span>{" "}
        <span className="text-muted">
          What you see has stopped. It catches up by itself as soon as the server answers.
        </span>
      </span>
    </Banner>
  );
}

function Watching() {
  const api = useApi();
  const [busy, run] = useBusy();
  return (
    <Banner testId="watching-banner">
      <span className="min-w-0 max-md:flex-1">
        <span className="font-medium">You are watching.</span>{" "}
        <span className="text-muted">Somebody else opened this market and runs it.</span>
      </span>
      <Button
        tone="primary"
        data-testid="open-own"
        aria-disabled={busy !== null}
        onClick={() => run("own", () => openDefault(api))}
      >
        {busy === null ? "Open your own" : "Opening…"}
      </Button>
    </Banner>
  );
}

function Result({ label, agent }: { label: string; agent: AgentOut }) {
  return (
    <span className="whitespace-nowrap">
      <span className="text-muted">{label}</span>{" "}
      <span className={`num ${signClass(agent.total_pnl)}`}>{fmtSigned(agent.total_pnl, 2)}</span>
    </span>
  );
}

function Ended() {
  const names = useNames();
  const { time, trades, best, you } = useResult();
  const { busy, again, fresh } = useNext();
  return (
    <Banner testId="session-banner">
      <span className="font-medium">
        Closed at <span className="num">{fmtSimTime(time)}</span>
      </span>
      {trades !== null && (
        <span className="text-muted">
          <span className="num text-text">{fmtCompact(trades)}</span> trades
        </span>
      )}
      {best !== undefined && <Result label={`Best: ${participantTag(best)}`} agent={best} />}
      {you !== undefined && <Result label={names.label("manual")} agent={you} />}
      <span className="flex flex-wrap gap-2 md:ml-auto">
        <Button aria-disabled={busy !== null} onClick={again}>
          {busy === "again" ? "Starting…" : "Run it again"}
        </Button>
        <Button aria-disabled={busy !== null} onClick={fresh}>
          {busy === "fresh" ? "Opening…" : "New seed"}
        </Button>
        <Button onClick={() => goToStart()}>Other markets</Button>
      </span>
    </Banner>
  );
}
