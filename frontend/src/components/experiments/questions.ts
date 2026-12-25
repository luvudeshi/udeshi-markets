/**
 * Questions the page can put to the market in one click, and what the results say in words.
 * Every number, including the odds that a difference is chance, is the backend's.
 */
import { fmtPercent, fmtSigned } from "@/lib/format";
import type { ComparisonOut, ExperimentIn, ExperimentOut } from "@/lib/types";

import { fmtMetric, metricLabel, settingValue } from "./format";

export interface Question {
  /** Also the experiment's name, by which its answer is found again. */
  title: string;
  /** What is run, in one sentence. */
  how: string;
  metric: string;
  /** What the question supposes the metric does as the setting goes up. */
  supposed: "falls" | "rises";
  request: ExperimentIn;
}

const RUNS = 10;
/** Enough traders for two-sided books, few enough makers that one more matters. */
const AGENTS = {
  random_traders: 20,
  market_makers: 5,
  momentum_traders: 5,
  fundamental_traders: 5,
  pairs_traders: 1,
};

function question(
  title: string,
  how: string,
  metric: string,
  supposed: Question["supposed"],
  path: string,
  values: number[],
): Question {
  return {
    title,
    how,
    metric,
    supposed,
    request: {
      name: title,
      runs: RUNS,
      duration_seconds: 120,
      agents: AGENTS,
      sweep: { [path]: values },
    },
  };
}

export const QUESTIONS: readonly Question[] = [
  question(
    "Do more market makers tighten the spread?",
    "The same market with 2, 5 and 15 of them.",
    "spread_bps",
    "falls",
    "population.market_makers",
    [2, 5, 15],
  ),
  question(
    "Do fundamental traders keep prices honest?",
    "How far prices stray from the hidden value with 0, 5 and 20 traders who estimate it.",
    "pricing_error_bps",
    "falls",
    "population.fundamental_traders",
    [0, 5, 20],
  ),
  question(
    "Does news cost market makers money?",
    "Their profit with no news, and with 30 and 120 announcements an hour.",
    "market_maker.pnl",
    "falls",
    "environment.news_per_hour",
    [0, 30, 120],
  ),
  question(
    "Does a slower connection hurt market makers?",
    "Their profit when every order takes 0, 100 and 500 ms to arrive.",
    "market_maker.pnl",
    "falls",
    "order_latency_ns",
    [0, 100_000_000, 500_000_000],
  ),
];

function sameSweep(a: ExperimentIn["sweep"], b: ExperimentIn["sweep"]): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export function questionOf(experiment: ExperimentOut | undefined): Question | undefined {
  return QUESTIONS.find(
    (question) =>
      question.title === experiment?.name &&
      sameSweep(question.request.sweep, experiment.request.sweep),
  );
}

/** The latest experiment that asked ``question`` (``experiments`` are oldest first). */
export function latestFor(
  question: Question,
  experiments: readonly ExperimentOut[],
): ExperimentOut | undefined {
  return experiments.findLast((experiment) => questionOf(experiment) === question);
}

/** The same question with seeds no earlier run of ``experiment`` used. */
export function askedAgain(question: Question, experiment: ExperimentOut): ExperimentIn {
  const { base_seed = 1, runs = RUNS } = experiment.request;
  return { ...question.request, base_seed: base_seed + runs };
}

// ---- Answers -----------------------------------------------------------------------------------

/** Differences less likely than this to be chance count as found (as in the comparison table). */
export const SIGNIFICANCE = 0.05;

export type Verdict = "yes" | "opposite" | "unclear";

export function verdictOf(
  supposed: Question["supposed"],
  comparison: Pick<ComparisonOut, "difference" | "p_value">,
): Verdict {
  const { difference, p_value } = comparison;
  if (difference === null || p_value === null || p_value >= SIGNIFICANCE) return "unclear";
  return difference < 0 === (supposed === "falls") ? "yes" : "opposite";
}

export const VERDICTS: Record<Verdict, string> = {
  yes: "Yes",
  opposite: "No, the opposite",
  unclear: "No clear effect",
};

/** Metrics in a sentence, with their units; others go by their label. */
const NOUNS: Record<string, { noun: string; unit?: "bps" | "percent"; signed?: boolean }> = {
  spread_bps: { noun: "the spread", unit: "bps" },
  pricing_error_bps: { noun: "the gap between price and value", unit: "bps" },
  effective_spread_bps: { noun: "the effective spread", unit: "bps" },
  price_impact_bps: { noun: "the price impact", unit: "bps" },
  "market_maker.pnl": { noun: "a market maker's profit", signed: true },
  "fundamental.pnl": { noun: "a fundamental trader's profit", signed: true },
  "momentum.pnl": { noun: "a momentum trader's profit", signed: true },
  "random.pnl": { noun: "a random trader's profit", signed: true },
  "pairs.pnl": { noun: "a pairs trader's profit", signed: true },
};

export function metricValue(metric: string, value: number | null | undefined): string {
  const known = NOUNS[metric];
  if (known?.signed) return fmtSigned(value, Math.abs(value ?? 0) >= 100 ? 0 : 1);
  return fmtMetric(value);
}

function withUnit(metric: string, value: number | null): string {
  const text = metricValue(metric, value);
  return NOUNS[metric]?.unit === "bps" ? `${text} bps` : text;
}

export interface Varied {
  path: string;
  values: readonly number[];
}

/** The only setting an experiment varies, with the values tried; null if it varies none or
 * several. */
export function onlySetting(request: Pick<ExperimentIn, "sweep">): Varied | null {
  const [only, ...others] = Object.entries(request.sweep ?? {});
  if (only === undefined || others.length > 0 || only[1].length < 2) return null;
  return { path: only[0], values: only[1] };
}

/** "The spread averaged 7.07 bps with 15 market makers, against 10.23 bps with 2 …" */
export function findingSentence(
  metric: string,
  setting: Varied,
  comparison: Pick<ComparisonOut, "mean_a" | "mean_b">,
): string {
  const noun = NOUNS[metric]?.noun ?? metricLabel(metric).replace(/ \(bps\)$/, "");
  const subject = noun.charAt(0).toUpperCase() + noun.slice(1);
  const [first, last] = [setting.values[0] ?? 0, setting.values.at(-1) ?? 0];
  return (
    `${subject} averaged ${withUnit(metric, comparison.mean_b)} with ` +
    `${settingValue(setting.path, last)}, against ${withUnit(metric, comparison.mean_a)} with ` +
    `${settingValue(setting.path, first)}.`
  );
}

/** What the p-value means, without saying it. */
export function chanceSentence(p: number | null): string {
  if (p === null) return "There are too few runs to tell whether that is more than chance.";
  const odds =
    p < 0.001 ? "less than 0.1%" : fmtPercent(p * 100, p < 0.095 ? 1 : 0).replace("+", "");
  return p < SIGNIFICANCE
    ? `If the setting made no difference, chance alone would give a gap this wide ${odds} of the time.`
    : `Chance alone would give a gap this wide ${odds} of the time, so these runs do not settle it.`;
}
