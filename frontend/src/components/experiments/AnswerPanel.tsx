"use client";

import { Button } from "@/components/ui/controls";
import { Panel } from "@/components/ui/Panel";
import { jitter, niceAxis } from "@/components/ui/scale";
import { useElementSize } from "@/components/ui/useElementSize";
import { fmtNumber } from "@/lib/format";
import type { ExperimentOut, ExperimentPointOut, RunOut } from "@/lib/types";

import {
  fmtMetric,
  isActive,
  metricLabel,
  settingName,
  settingShort,
  settingValue,
} from "./format";
import { ErrorNote } from "./parts";
import { useAsk } from "./QuestionBand";
import {
  VERDICTS,
  askedAgain,
  chanceSentence,
  findingSentence,
  metricValue,
  onlySetting,
  questionOf,
  verdictOf,
  type Varied,
} from "./questions";
import { useFinding } from "./useFinding";

/**
 * What an experiment that varies one setting found: in words, and as the average of every
 * value tried. Its first value is compared with its last.
 */
export function AnswerPanel({
  experiment,
  points,
  runs,
  metric,
  onAsked,
}: {
  experiment: ExperimentOut;
  points: ExperimentPointOut[];
  runs: RunOut[];
  metric: string;
  onAsked: (experiment: ExperimentOut) => void;
}) {
  const question = questionOf(experiment);
  const { finding, loading, error } = useFinding(experiment, metric);
  const { ask, asking } = useAsk(onAsked);
  const setting = onlySetting(experiment.request);
  if (setting === null) return null;
  const supposed = question?.metric === metric ? question.supposed : null;
  const verdict = finding === undefined ? null : verdictOf(supposed ?? "rises", finding);
  const headline =
    verdict === null
      ? isActive(experiment.status)
        ? "Running…"
        : experiment.status === "completed"
          ? loading
            ? "Reading the results…"
            : error === null
              ? "Nothing to compare"
              : "The answer did not load"
          : `The experiment was ${experiment.status}`
      : supposed !== null
        ? VERDICTS[verdict]
        : { yes: "It rises", opposite: "It falls", unclear: "No clear effect" }[verdict];

  return (
    <Panel
      title={question === undefined ? `What it shows · ${metricLabel(metric)}` : "Answer"}
      className="2xl:col-span-2"
      testId="answer"
      actions={
        question !== undefined && !isActive(experiment.status) ? (
          <Button
            tone="ghost"
            aria-disabled={asking}
            onClick={() => void ask(askedAgain(question, experiment))}
            title="The same question put to 30 other markets"
          >
            Ask again with new seeds
          </Button>
        ) : undefined
      }
    >
      <div className="grid gap-x-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="flex flex-col gap-2 px-3 py-3">
          {question !== undefined && <p className="text-muted">{question.title}</p>}
          <p className="text-price font-medium" data-testid="answer-verdict" aria-live="polite">
            {headline}
          </p>
          {finding !== undefined ? (
            <>
              <p className="text-figure" data-testid="answer-finding">
                {findingSentence(metric, setting, finding)}
              </p>
              <p className="text-muted">{chanceSentence(finding.p_value)}</p>
            </>
          ) : (
            isActive(experiment.status) && (
              <p className="text-muted">
                {experiment.runs_done} of {experiment.runs_total} markets have been run. The chart
                fills in as they finish.
              </p>
            )
          )}
          <ErrorNote error={error} />
        </div>
        <MeansChart points={points} runs={runs} metric={metric} setting={setting} />
      </div>
    </Panel>
  );
}

const MARGIN = { top: 24, right: 12, bottom: 24, left: 52 };
const NAME_LINE = 14;

/** Each value's average with its 95% interval, over the runs it is the average of. */
function MeansChart({
  points,
  runs,
  metric,
  setting,
}: {
  points: ExperimentPointOut[];
  runs: RunOut[];
  metric: string;
  setting: Varied;
}) {
  const { ref, size } = useElementSize();
  const width = size?.width ?? 0;
  const height = size?.height ?? 0;
  const band = (width - MARGIN.left - MARGIN.right) / Math.max(1, points.length);
  const columns = points.map((point, index) => ({
    point: point.point,
    x: MARGIN.left + band * (index + 0.5),
    summary: point.summary.find((summary) => summary.metric === metric),
    label: settingValue(setting.path, setting.values[index] ?? 0),
    runs: runs.flatMap((run) => {
      const value = run.metrics[metric];
      return run.point === point.point && value !== null && value !== undefined
        ? [{ seed: run.seed, value }]
        : [];
    }),
  }));
  const shown = columns.flatMap(({ summary, runs: values }) => [
    ...values.map(({ value }) => value),
    ...[summary?.mean].filter((value): value is number => typeof value === "number"),
  ]);
  const axis = niceAxis(Math.min(...shown), Math.max(...shown), 4);
  // Where the values do not fit with their unit, they stand alone and the setting is named below.
  const short = columns.some(({ label }) => band < 7 * label.length);
  const bottom = height - MARGIN.bottom - (short ? NAME_LINE : 0);
  const y = (value: number) =>
    bottom - ((value - axis.low) / (axis.high - axis.low)) * (bottom - MARGIN.top);
  const inside = (value: number) => Math.max(MARGIN.top, Math.min(bottom, y(value)));
  const means = columns.flatMap(({ x, summary }) =>
    summary?.mean === null || summary?.mean === undefined ? [] : [`${x},${y(summary.mean)}`],
  );
  return (
    <div ref={ref} className="relative h-56 min-w-0">
      {width > 0 && shown.length === 0 && (
        <p className="flex h-full items-center justify-center text-muted">
          The first runs are on their way
        </p>
      )}
      {width > 0 && shown.length > 0 && (
        <svg
          width={width}
          height={height}
          className="absolute inset-0"
          role="img"
          aria-label={`${metricLabel(metric)}: ${columns
            .map(({ label, summary }) => `${metricValue(metric, summary?.mean)} with ${label}`)
            .join(", ")}`}
          data-testid="answer-chart"
          data-metric={metric}
        >
          <text x={MARGIN.left - 6} y={12} fill="var(--color-muted)" className="text-2xs">
            {metricLabel(metric)}
          </text>
          {axis.ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={MARGIN.left}
                x2={width - MARGIN.right}
                y1={y(tick)}
                y2={y(tick)}
                stroke={tick === 0 ? "var(--color-rule)" : "var(--color-line)"}
              />
              <text
                x={MARGIN.left - 6}
                y={y(tick)}
                dy="0.33em"
                textAnchor="end"
                fill="var(--color-faint)"
                className="num text-2xs"
              >
                {fmtNumber(tick, axis.decimals).replace("-", "−")}
              </text>
            </g>
          ))}
          {short && (
            <text
              x={(MARGIN.left + width - MARGIN.right) / 2}
              y={height - 6}
              textAnchor="middle"
              fill="var(--color-faint)"
              className="text-2xs"
            >
              {settingName(setting.path)}
            </text>
          )}
          <polyline
            points={means.join(" ")}
            fill="none"
            stroke="var(--color-accent)"
            strokeOpacity={0.45}
            strokeWidth={2}
          />
          {columns.map(({ point, x, summary, label, runs: values }) => (
            <g key={point}>
              {values.map(({ seed, value }) => (
                <circle
                  key={seed}
                  cx={x + jitter(seed) * Math.min(48, band * 0.4)}
                  cy={y(value)}
                  r={2.5}
                  fill="var(--color-muted)"
                  fillOpacity={0.5}
                >
                  <title>{`seed ${seed}: ${fmtMetric(value)}`}</title>
                </circle>
              ))}
              {summary?.ci_low !== null &&
                summary?.ci_low !== undefined &&
                summary.ci_high !== null && (
                  <line
                    x1={x}
                    x2={x}
                    y1={inside(summary.ci_low)}
                    y2={inside(summary.ci_high)}
                    stroke="var(--color-accent)"
                    strokeWidth={2}
                  />
                )}
              {summary?.mean !== null && summary?.mean !== undefined && (
                <>
                  <circle
                    cx={x}
                    cy={y(summary.mean)}
                    r={4.5}
                    fill="var(--color-accent)"
                    stroke="var(--color-panel)"
                    strokeWidth={2}
                  />
                  <text
                    x={x + 8}
                    y={y(summary.mean) - 9}
                    fill="var(--color-text)"
                    stroke="var(--color-panel)"
                    strokeWidth={4}
                    paintOrder="stroke"
                    className="num text-data"
                  >
                    {metricValue(metric, summary.mean)}
                  </text>
                </>
              )}
              <text
                x={x}
                y={bottom + 17}
                textAnchor="middle"
                fill="var(--color-muted)"
                className="text-2xs"
              >
                {short ? settingShort(setting.path, setting.values[point] ?? 0) : label}
              </text>
            </g>
          ))}
          <g transform={`translate(${width - MARGIN.right - 190} 9)`} aria-hidden="true">
            <circle r={2.5} fill="var(--color-muted)" fillOpacity={0.5} />
            <text x={7} dy="0.33em" fill="var(--color-muted)" className="text-2xs">
              one run
            </text>
            <line x1={62} x2={62} y1={-6} y2={6} stroke="var(--color-accent)" strokeWidth={2} />
            <circle cx={62} r={3.5} fill="var(--color-accent)" />
            <text x={70} dy="0.33em" fill="var(--color-muted)" className="text-2xs">
              average, 95% interval
            </text>
          </g>
        </svg>
      )}
    </div>
  );
}
