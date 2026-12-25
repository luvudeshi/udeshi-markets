"use client";

import { useState, type ReactNode } from "react";

import { Empty, Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/controls";
import { useApi } from "@/lib/api-context";
import { usePoll } from "@/lib/hooks";
import type { ExperimentOut } from "@/lib/types";

import { AnswerPanel } from "./AnswerPanel";
import { DistributionChart } from "./DistributionChart";
import { fmtClock, isActive, metricLabel, pointName } from "./format";
import { COMPACT_SELECT, ErrorNote, Progress, StatusBadge } from "./parts";
import { questionOf } from "./questions";
import { PointsTable, SummaryTable } from "./tables";

const DEFAULT_METRIC = "spread_bps";
const LINK =
  "inline-flex h-6 items-center touch:h-11 touch:px-3 rounded-[2px] border border-line-strong bg-raised px-2 text-data font-medium text-text hover:bg-hover";

/** The answer and a header across, then two columns of panels where there is room for them. */
const DETAIL_GRID =
  "grid auto-rows-max grid-cols-1 content-start gap-px 2xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]";

/**
 * One experiment: progress and actions, the distribution of a chosen metric across its points,
 * the points, and every metric of the selected point. ``compare`` fills the last cell.
 */
export function ExperimentDetail({
  experiment,
  compare,
  onAsked,
  onChanged,
  onDeleted,
}: {
  experiment: ExperimentOut;
  compare: ReactNode;
  onAsked: (experiment: ExperimentOut) => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const api = useApi();
  const id = experiment.id;
  const detail = usePoll(
    `detail:${id}`,
    () => api.getExperiment(id),
    (data) => (isActive(data.status) ? 1000 : null),
    // The list notices cancellations and completions too; the detail then refreshes at once.
    experiment.status,
  );
  const current = detail.data ?? experiment;
  const runs = usePoll(
    `runs:${id}`,
    () => api.experimentRuns(id),
    null,
    `${current.status}:${current.runs_done}`,
  );

  // A question is about one metric; anything else starts with the spread.
  const preferred = questionOf(experiment)?.metric ?? DEFAULT_METRIC;
  const [chosenMetric, setChosenMetric] = useState<string | null>(null);
  const [selectedPoint, setSelectedPoint] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  const points = detail.data?.results ?? [];
  const metrics = [...new Set(points.flatMap((point) => point.summary.map((s) => s.metric)))];
  const metric =
    chosenMetric !== null && metrics.includes(chosenMetric)
      ? chosenMetric
      : metrics.includes(preferred)
        ? preferred
        : (metrics[0] ?? preferred);
  const point = points.find((p) => p.point === selectedPoint) ?? points[0];

  async function act(action: () => Promise<unknown>, after: () => void) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      after();
    } catch (caught) {
      setActionError(caught);
    } finally {
      setBusy(false);
    }
  }

  const actions = (
    <>
      <a className={LINK} href={api.runsCsvUrl(id)} download>
        Runs CSV
      </a>
      <a className={LINK} href={api.summaryCsvUrl(id)} download>
        Summary CSV
      </a>
      {isActive(current.status) && (
        <Button
          disabled={busy}
          onClick={() =>
            act(
              () => api.cancelExperiment(id),
              () => {
                detail.refresh();
                onChanged();
              },
            )
          }
        >
          Cancel runs
        </Button>
      )}
      {confirmDelete ? (
        <>
          <Button
            tone="ask"
            disabled={busy}
            onClick={() => act(() => api.deleteExperiment(id), onDeleted)}
          >
            Confirm delete
          </Button>
          <Button tone="ghost" onClick={() => setConfirmDelete(false)}>
            Keep
          </Button>
        </>
      ) : (
        <Button tone="ghost" onClick={() => setConfirmDelete(true)}>
          Delete
        </Button>
      )}
    </>
  );

  return (
    <div className={DETAIL_GRID} data-testid="experiment-detail" data-id={id}>
      <AnswerPanel
        experiment={current}
        points={points}
        runs={runs.data ?? []}
        metric={metric}
        onAsked={onAsked}
      />
      <Panel
        title="Experiment"
        actions={actions}
        className="2xl:col-span-2"
        bodyClassName="overflow-visible"
      >
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-2.5 py-2">
          <div className="flex min-w-0 items-baseline gap-2">
            <span
              className="truncate text-figure font-medium text-text"
              data-testid="experiment-name"
            >
              {current.name}
            </span>
            <span className="num text-2xs text-muted">{id}</span>
          </div>
          <StatusBadge status={current.status} />
          <Progress
            done={current.runs_done}
            total={current.runs_total}
            status={current.status}
            className="w-52"
          />
          <Stat label="Settings tried" value={String(current.points)} />
          <Stat label="Runs each" value={String(current.request.runs ?? "—")} />
          <Stat label="Duration" value={`${current.request.duration_seconds ?? "—"} s`} />
          <Stat label="First seed" value={String(current.request.base_seed ?? 1)} />
          <Stat label="Created" value={fmtClock(current.created_at)} />
          <Stat label="Finished" value={fmtClock(current.finished_at)} />
        </div>
        {(current.error !== null || actionError !== null || detail.error !== null) && (
          <div className="flex flex-col gap-1 px-2.5 pb-2">
            {current.error !== null && <ErrorNote error={new Error(current.error)} />}
            <ErrorNote error={actionError} />
            <ErrorNote error={detail.error} />
          </div>
        )}
      </Panel>
      <Panel
        title="Distribution"
        testId="distribution-panel"
        className="h-[400px]"
        actions={
          <select
            aria-label="Metric"
            className={`${COMPACT_SELECT} h-6 w-56 text-2xs touch:h-10`}
            value={metric}
            disabled={metrics.length === 0}
            onChange={(event) => setChosenMetric(event.target.value)}
          >
            {metrics.length === 0 && <option value={metric}>{metricLabel(metric)}</option>}
            {metrics.map((name) => (
              <option key={name} value={name}>
                {metricLabel(name)}
              </option>
            ))}
          </select>
        }
        bodyClassName="overflow-hidden"
      >
        {points.length === 0 ? (
          <Empty>{detail.data === undefined ? "Loading…" : "No runs stored yet"}</Empty>
        ) : (
          <DistributionChart
            points={points}
            runs={runs.data ?? []}
            metric={metric}
            selectedPoint={point?.point ?? 0}
            onSelectPoint={setSelectedPoint}
          />
        )}
      </Panel>
      <Panel title="Settings tried" className="md:max-h-[400px]">
        <PointsTable
          points={points}
          metric={metric}
          selectedPoint={point?.point ?? 0}
          onSelectPoint={setSelectedPoint}
        />
      </Panel>
      <Panel
        title={point === undefined ? "Summary" : `Summary · ${pointName(point)}`}
        className="md:max-h-[600px]"
      >
        <SummaryTable point={point} metric={metric} onSelectMetric={setChosenMetric} />
      </Panel>
      {current.points > 1 && compare}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <span className="label-caps">{label}</span>
      <span className="num text-data text-text">{value}</span>
    </div>
  );
}
