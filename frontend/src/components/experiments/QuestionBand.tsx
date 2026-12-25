"use client";

import { useState } from "react";

import { Button } from "@/components/ui/controls";
import { toast } from "@/components/ui/toast";
import { useApi } from "@/lib/api-context";
import { describeError } from "@/lib/errors";
import type { ExperimentIn, ExperimentOut } from "@/lib/types";

import { isActive } from "./format";
import { Progress } from "./parts";
import { QUESTIONS, VERDICTS, latestFor, metricValue, verdictOf, type Question } from "./questions";
import { useFinding } from "./useFinding";

/** Queues an experiment; a refusal is told in a toast. */
export function useAsk(onAsked: (experiment: ExperimentOut) => void) {
  const api = useApi();
  const [asking, setAsking] = useState(false);
  async function ask(request: ExperimentIn) {
    if (asking) return;
    setAsking(true);
    try {
      onAsked(await api.createExperiment(request));
    } catch (caught) {
      const { title, lines } = describeError(caught);
      toast({ title, tone: "error", detail: lines });
    } finally {
      setAsking(false);
    }
  }
  return { ask, asking };
}

/** What the page leads with: questions that one click puts to the market. */
export function QuestionBand({
  experiments,
  selectedId,
  onAsked,
  onSelect,
}: {
  experiments: ExperimentOut[];
  selectedId: string | null;
  onAsked: (experiment: ExperimentOut) => void;
  onSelect: (id: string) => void;
}) {
  return (
    <section aria-labelledby="questions-title" className="bg-panel">
      <div className="flex flex-wrap items-baseline gap-x-3 border-b border-line px-3 py-2">
        <h2 id="questions-title" className="text-figure font-medium">
          Ask the market
        </h2>
        <p className="text-muted">
          One click runs 30 short markets: three settings, each with the same ten random seeds. The
          answer says how often chance alone would do the same.
        </p>
      </div>
      <ul className="grid gap-px bg-line md:grid-cols-2 xl:grid-cols-4">
        {QUESTIONS.map((question) => (
          <li key={question.title} className="flex bg-panel">
            <QuestionCard
              question={question}
              experiment={latestFor(question, experiments)}
              selectedId={selectedId}
              onAsked={onAsked}
              onSelect={onSelect}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function QuestionCard({
  question,
  experiment,
  selectedId,
  onAsked,
  onSelect,
}: {
  question: Question;
  experiment: ExperimentOut | undefined;
  selectedId: string | null;
  onAsked: (experiment: ExperimentOut) => void;
  onSelect: (id: string) => void;
}) {
  const { ask, asking } = useAsk(onAsked);
  const { finding, loading } = useFinding(experiment, question.metric);
  const active = experiment !== undefined && isActive(experiment.status);
  const answered = experiment?.status === "completed";
  const selected = experiment !== undefined && experiment.id === selectedId;
  return (
    <div
      data-testid="question"
      data-status={experiment?.status ?? "unasked"}
      className={`relative flex flex-1 flex-col gap-1 border-l-2 px-3 py-2.5 ${
        selected ? "border-accent bg-raised" : "border-transparent"
      } ${experiment !== undefined ? "hover:bg-hover" : ""}`}
    >
      <h3 className="text-figure font-medium">
        {experiment === undefined ? (
          question.title
        ) : (
          // The whole card is the button's target.
          <button
            type="button"
            className="text-left after:absolute after:inset-0"
            aria-current={selected ? "true" : undefined}
            onClick={() => onSelect(experiment.id)}
          >
            {question.title}
          </button>
        )}
      </h3>
      <p className="flex-1 text-muted">{question.how}</p>
      <div className="flex min-h-6 items-center gap-2" aria-live={active ? "off" : "polite"}>
        {active ? (
          <Progress
            done={experiment.runs_done}
            total={experiment.runs_total}
            status={experiment.status}
            className="flex-1"
          />
        ) : answered ? (
          finding === undefined ? (
            <span className="text-muted">
              {loading ? "Reading the results…" : "The answer did not load."}
            </span>
          ) : (
            <p data-testid="question-answer">
              <span className="font-medium text-accent">
                {VERDICTS[verdictOf(question.supposed, finding)]}
              </span>{" "}
              <span className="num ml-1.5 text-text">
                {metricValue(question.metric, finding.mean_a)} →{" "}
                {metricValue(question.metric, finding.mean_b)}
              </span>
              {question.metric.endsWith("_bps") && <span className="text-muted"> bps</span>}
            </p>
          )
        ) : (
          <>
            <Button
              tone="primary"
              className="relative"
              aria-disabled={asking}
              onClick={() => void ask(question.request)}
              aria-label={`Run it: ${question.title}`}
            >
              {asking ? "Starting…" : experiment === undefined ? "Run it" : "Run it again"}
            </Button>
            {experiment !== undefined && (
              <span className="text-muted">The last try was {experiment.status}.</span>
            )}
          </>
        )}
      </div>
    </div>
  );
}
