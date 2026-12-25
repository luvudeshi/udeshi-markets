/** One plain sentence per chart, chosen by the values the backend reports. */
import type { Strategy } from "@/lib/types";

export const STRATEGY_PLURALS: Record<Strategy, string> = {
  market_maker: "market makers",
  random: "random traders",
  momentum: "momentum traders",
  fundamental: "fundamental traders",
  pairs: "pairs traders",
  environment: "forced orders",
  manual: "you",
};

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface Standing {
  strategy: Strategy;
  pnl: number;
}

/** ``watching``: the orders sent by hand are not the reader's own. */
export function pnlSentence(standings: readonly Standing[], watching = false): string {
  const name = (strategy: Strategy) =>
    watching && strategy === "manual" ? "the owner's own trades" : STRATEGY_PLURALS[strategy];
  const sorted = [...standings].sort((a, b) => b.pnl - a.pnl);
  const [best, worst] = [sorted[0], sorted.at(-1)];
  if (best === undefined || worst === undefined || (best.pnl === 0 && worst.pnl === 0)) {
    return "Nobody has won or lost anything yet.";
  }
  const zeroSum = "Every gain is somebody else's loss.";
  if (best.pnl < 0) {
    return `Every group is behind, ${name(worst.strategy)} the most. ${zeroSum}`;
  }
  if (best.pnl === 0) {
    return `${capitalised(name(worst.strategy))} trail, and nobody here is ahead. ${zeroSum}`;
  }
  const ahead = `${capitalised(name(best.strategy))} lead`;
  if (worst.pnl >= 0) return `${ahead}. ${zeroSum}`;
  return `${ahead}, ${name(worst.strategy)} trail. ${zeroSum}`;
}

/** Fundamental traders act on a gap of about this many percent (their default threshold). */
const ACTED_ON_PERCENT = 0.3;

/** ``corrected``: whether this market has fundamental traders to act on a gap. */
export function premiumSentence(premium: number | null, corrected = true): string {
  if (premium === null) return "One side of the book is empty, so there is no midprice.";
  if (Math.abs(premium) < ACTED_ON_PERCENT) {
    return "The price is close to what the asset is worth, a value the traders can only estimate.";
  }
  if (!corrected) {
    const side = premium > 0 ? "above" : "below";
    return `The price is ${side} what the asset is worth, and no trader here estimates that value.`;
  }
  return premium > 0
    ? "The price is above what the asset is worth. Fundamental traders who notice will sell."
    : "The price is below what the asset is worth. Fundamental traders who notice will buy.";
}

export function spreadSentence(spread: number | null): string {
  return spread === null
    ? "One side of the book has been empty for a minute, so there is no spread."
    : "The cost of buying and selling straight back, over the last minute. 1 bp is 0.01%.";
}

const LOPSIDED = 0.2;

export function imbalanceSentence(imbalance: number | null): string {
  if (imbalance === null) return "Nothing has waited in the book for a minute.";
  if (imbalance > LOPSIDED)
    return "Over the last minute, more shares waited to be bought than sold.";
  if (imbalance < -LOPSIDED) {
    return "Over the last minute, more shares waited to be sold than bought.";
  }
  return "Over the last minute, about as many shares waited to be bought as sold.";
}

export function volatilitySentence(volatility: number | null): string {
  return volatility === null
    ? "Too few prices in the last minute to measure."
    : "How far the price would typically move in an hour, at the last minute's pace.";
}
