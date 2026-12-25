import { describe, expect, it } from "vitest";

import type { ExperimentOut } from "@/lib/types";

import {
  QUESTIONS,
  askedAgain,
  chanceSentence,
  findingSentence,
  latestFor,
  onlySetting,
  questionOf,
  verdictOf,
} from "./questions";

const [makers] = QUESTIONS;
if (makers === undefined) throw new Error("no questions");

function asked(id: string, over: Partial<ExperimentOut> = {}): ExperimentOut {
  return {
    id,
    name: makers!.title,
    status: "completed",
    request: { ...makers!.request, base_seed: 1 },
    ...over,
  } as ExperimentOut;
}

describe("questions", () => {
  it("find their latest answer among the experiments", () => {
    const experiments = [asked("a"), asked("b"), asked("c", { name: "something else" })];
    expect(latestFor(makers, experiments)?.id).toBe("b");
    expect(latestFor(QUESTIONS[1]!, experiments)).toBeUndefined();
  });

  it("are not answered by an experiment that only shares their name", () => {
    const other = asked("a", { request: { sweep: { "population.market_makers": [1, 2] } } });
    expect(questionOf(other)).toBeUndefined();
    expect(questionOf(undefined)).toBeUndefined();
  });

  it("are asked again with seeds that have not been used", () => {
    const again = askedAgain(makers, asked("a", { request: { ...makers.request, base_seed: 11 } }));
    expect(again.base_seed).toBe(21);
    expect(again.sweep).toEqual(makers.request.sweep);
  });

  it("run what the page says they run: 30 markets, ten for each of three settings", () => {
    for (const question of QUESTIONS) {
      expect(question.request.runs).toBe(10);
      expect(onlySetting(question.request)?.values).toHaveLength(3);
    }
  });
});

describe("answers", () => {
  it("need a difference that chance rarely gives", () => {
    expect(verdictOf("falls", { difference: -3, p_value: 0.001 })).toBe("yes");
    expect(verdictOf("rises", { difference: -3, p_value: 0.001 })).toBe("opposite");
    expect(verdictOf("falls", { difference: -3, p_value: 0.05 })).toBe("unclear");
    expect(verdictOf("falls", { difference: null, p_value: null })).toBe("unclear");
  });

  it("name both ends of the setting, with units", () => {
    const setting = { path: "population.market_makers", values: [2, 5, 15] };
    expect(findingSentence("spread_bps", setting, { mean_a: 10.232, mean_b: 7.067 })).toBe(
      "The spread averaged 7.07 bps with 15 market makers, against 10.23 bps with 2 market makers.",
    );
    const delay = { path: "order_latency_ns", values: [0, 500_000_000] };
    expect(findingSentence("market_maker.pnl", delay, { mean_a: -30.48, mean_b: -218.2 })).toBe(
      "A market maker's profit averaged −218 with 500 ms of delay, against −30.5 with no delay.",
    );
  });

  it("say how often chance does the same", () => {
    expect(chanceSentence(0.00002)).toContain("less than 0.1% of the time");
    expect(chanceSentence(0.012)).toContain("1.2% of the time");
    expect(chanceSentence(0.538)).toContain("54% of the time, so these runs do not settle it");
    expect(chanceSentence(null)).toContain("too few runs");
  });

  it("are given for one varied setting only", () => {
    expect(onlySetting({ sweep: null })).toBeNull();
    expect(onlySetting({ sweep: { a: [1] } })).toBeNull();
    expect(onlySetting({ sweep: { a: [1, 2], b: [1, 2] } })).toBeNull();
  });
});
