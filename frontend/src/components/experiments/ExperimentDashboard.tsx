"use client";

import { Activity, useRef, useState } from "react";

import { Empty, Panel } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { Tabs } from "@/components/ui/controls";
import { prefersReducedMotion } from "@/components/ui/motion";
import { useApi } from "@/lib/api-context";
import { usePoll } from "@/lib/hooks";
import type { ExperimentOut } from "@/lib/types";

import { ComparePanel } from "./ComparePanel";
import { ExperimentDetail } from "./ExperimentDetail";
import { ExperimentForm } from "./ExperimentForm";
import { ExperimentList } from "./ExperimentList";
import { isActive } from "./format";
import { ErrorNote } from "./parts";
import { QuestionBand } from "./QuestionBand";

type Side = "list" | "form";
const NONE: readonly ExperimentOut[] = [];
const SIDES: readonly { id: Side; label: string }[] = [
  { id: "list", label: "Experiments" },
  { id: "form", label: "Design your own" },
];

/**
 * The research view: questions one click puts to the market, then the experiment selected (what
 * it found, the distributions behind it, any two points compared) beside the list of all of
 * them and the form for a new one. Experiments run in the backend's worker processes; this
 * page polls their progress.
 */
export function ExperimentDashboard() {
  const api = useApi();
  const list = usePoll(
    "experiments",
    () => api.listExperiments(),
    (experiments) => (experiments.some((e) => isActive(e.status)) ? 1000 : 5000),
  );
  // One queued here counts at once, before the list has it: its question cannot be asked twice.
  const [asked, setAsked] = useState<ExperimentOut | null>(null);
  // And one deleted here is gone at once.
  const [deleted, setDeleted] = useState<string | null>(null);
  const listed = (list.data ?? NONE).filter(({ id }) => id !== deleted);
  if (asked !== null && listed.some(({ id }) => id === asked.id)) setAsked(null);
  const experiments = asked === null ? listed : [...listed, asked];
  const [chosen, setChosen] = useState<string | null>(null);
  // At first the most recent one is shown, and it stays when another visitor adds one.
  const newest = experiments.at(-1);
  if (chosen === null && newest !== undefined) setChosen(newest.id);
  const [side, setSide] = useState<Side>("list");
  const detail = useRef<HTMLDivElement>(null);
  const selected = experiments.find((experiment) => experiment.id === chosen);

  function added(experiment: ExperimentOut) {
    setAsked(experiment);
    setChosen(experiment.id);
    setSide("list");
    list.refresh();
  }

  /** Shows an experiment, and brings it into view where the page is one column. */
  function select(id: string) {
    setChosen(id);
    if (window.matchMedia("(width < 64rem)").matches) {
      detail.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
  }

  return (
    <div className="flex min-h-full flex-col gap-px bg-line">
      <QuestionBand
        experiments={experiments}
        selectedId={selected?.id ?? null}
        onAsked={added}
        onSelect={select}
      />
      <div className="grid flex-1 grid-cols-1 gap-px bg-bg lg:grid-cols-[340px_minmax(0,1fr)] 2xl:grid-cols-[380px_minmax(0,1fr)]">
        <div ref={detail} className="min-w-0 scroll-mt-px lg:order-last">
          {selected === undefined ? (
            <Panel title="Results" className="h-full [&>div]:min-h-48" testId="experiment-empty">
              {list.data === undefined && list.error === null ? (
                <SkeletonRows rows={6} columns={["40%", "20%"]} height="h-8" />
              ) : (
                <Empty>
                  <p className="max-w-[46ch] text-figure">
                    {experiments.length === 0
                      ? "Nothing has been asked yet. Pick a question above, and its answer appears here with a chart, how often chance alone would do the same, and every run behind it."
                      : "This experiment no longer exists. Select another one."}
                  </p>
                </Empty>
              )}
            </Panel>
          ) : (
            <ExperimentDetail
              key={selected.id}
              experiment={selected}
              compare={<ComparePanel experiments={experiments} selected={selected} />}
              onAsked={added}
              onChanged={list.refresh}
              onDeleted={() => {
                setDeleted(selected.id);
                setChosen(null);
                list.refresh();
              }}
            />
          )}
        </div>
        <Panel
          title={
            <Tabs
              tabs={SIDES}
              value={side}
              onChange={setSide}
              label="Experiments"
              controls="experiment-side"
            />
          }
          actions={
            side === "list" && experiments.length > 0 ? (
              <span className="num text-2xs text-muted">{experiments.length}</span>
            ) : undefined
          }
          className="lg:sticky lg:top-0 lg:max-h-[calc(100dvh-2.75rem)] lg:self-start"
          testId="experiment-list"
        >
          <div id="experiment-side">
            <Activity mode={side === "list" ? "visible" : "hidden"}>
              {list.error !== null && (
                <div className="p-2">
                  <ErrorNote error={list.error} />
                </div>
              )}
              {list.data === undefined && list.error === null ? (
                <SkeletonRows rows={5} columns={["50%", "20%"]} height="h-14" />
              ) : (
                <ExperimentList
                  experiments={experiments}
                  selectedId={selected?.id ?? null}
                  onSelect={select}
                />
              )}
            </Activity>
            <Activity mode={side === "form" ? "visible" : "hidden"}>
              <ExperimentForm onCreated={added} />
            </Activity>
          </div>
        </Panel>
      </div>
    </div>
  );
}
