"use client";

import { useMemo, useState, type ReactNode } from "react";

import { Empty } from "@/components/ui/Panel";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { ApiError } from "@/lib/api";
import {
  DASH,
  STRATEGY_COLORS,
  STRATEGY_LABELS,
  decimalsOf,
  fmtDuration,
  fmtInt,
  fmtNumber,
  fmtPercent,
  fmtSigned,
  fmtSimTime,
  strategyCode,
} from "@/lib/format";
import { useTerminal } from "@/lib/stream/store";
import type { Strategy, TimeseriesOut } from "@/lib/types";

import { spreadLabels } from "./series";
import { TimeChart, type ChartLine, type Plot } from "./TimeChart";
import { useTimeseries } from "./useTimeseries";
import {
  imbalanceSentence,
  pnlSentence,
  premiumSentence,
  spreadSentence,
  volatilitySentence,
} from "./words";

/** Whose profit the curves show: one average agent's of each strategy, or all of them together. */
export type PnlBasis = "agent" | "total";

const TRADING: readonly Strategy[] = [
  "market_maker",
  "random",
  "momentum",
  "fundamental",
  "pairs",
  "manual",
];
const SERIES = "var(--color-text)";
const LABEL_GAP = 15;

interface Curve {
  strategy: Strategy;
  agents: number;
  values: readonly number[];
}

/** The strategies that take part: those with agents, and you once you have traded. */
function curvesOf(series: TimeseriesOut, basis: PnlBasis): Curve[] {
  return TRADING.flatMap((strategy) => {
    const found = series.strategies.find((entry) => entry.strategy === strategy);
    if (found === undefined) return [];
    if (strategy === "manual" && found.total_pnl.every((value) => value === 0)) return [];
    const values = basis === "agent" ? found.average_pnl : found.total_pnl;
    return [{ strategy, agents: found.agents, values }];
  });
}

/** What the market is doing and who profits from it, over the whole run so far. */
export function Analytics({ basis }: { basis: PnlBasis }) {
  const { data, error } = useTimeseries();
  const simulationId = useTerminal((state) => state.simulationId);

  if (data === undefined || data.times.length < 2) {
    if (error instanceof ApiError && error.code === "no_analytics") {
      return (
        <Empty>
          This market has no agents and no hidden value, so there is nothing to analyse.
        </Empty>
      );
    }
    if (error !== null) return <Empty>The analytics did not load: {error.message}</Empty>;
    if (simulationId === null || data !== undefined) {
      return <Empty>The curves begin with the first two simulated seconds.</Empty>;
    }
    return <SkeletonRows rows={10} columns={["30%", "50%"]} />;
  }
  return <Charts series={data} basis={basis} />;
}

function Charts({ series, basis }: { series: TimeseriesOut; basis: PnlBasis }) {
  const [pointed, setPointed] = useState<number | null>(null);
  // The points can thin out under a crosshair that is held still.
  const cursor = pointed === null ? null : Math.min(pointed, series.times.length - 1);
  const index = cursor ?? series.times.length - 1;
  const time = series.times[index] ?? 0;
  const { times } = series;
  const market = series.markets[0];
  const symbol = market?.symbol ?? "";
  const tick = useTerminal((state) => state.markets[symbol]?.market.tick_size ?? 0.01);

  const curves = useMemo(() => curvesOf(series, basis), [series, basis]);
  const pnlLines = useMemo<ChartLine[]>(
    () =>
      curves.map(({ strategy, values }) => ({
        id: strategy,
        values,
        color: STRATEGY_COLORS[strategy],
        width: 2,
      })),
    [curves],
  );
  const lines = useMemo(() => {
    const single = (id: string, values: ChartLine["values"]): ChartLine[] => [
      { id, values, color: SERIES },
    ];
    return {
      price: [
        {
          id: "fundamental",
          values: market?.fundamental ?? [],
          color: "var(--color-info)",
          dashed: true,
        },
        { id: "mid", values: market?.mid ?? [], color: SERIES },
      ] satisfies ChartLine[],
      spread: single("spread", market?.spread_bps ?? []),
      imbalance: single("imbalance", market?.imbalance ?? []),
      volatility: single("volatility", market?.volatility_per_hour ?? []),
    };
  }, [market]);

  const now = <T,>(values: readonly (T | null)[] | undefined): T | null => values?.[index] ?? null;
  const latest = <T,>(values: readonly (T | null)[] | undefined): T | null =>
    values?.at(-1) ?? null;
  const premium = now(market?.premium_percent);
  const imbalance = now(market?.imbalance);
  const volatility = now(market?.volatility_per_hour);
  const decimals = decimalsOf(tick);
  const chart = { times, cursor, onCursor: setPointed };

  return (
    <div
      className="grid min-h-full gap-px bg-line @min-[42rem]:h-full @min-[42rem]:min-h-[17rem] @min-[42rem]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1fr)] @min-[42rem]:grid-rows-2"
      data-testid="analytics-charts"
      data-symbol={symbol}
      data-points={times.length}
    >
      <Cell
        title={basis === "agent" ? "Profit and loss per agent" : "Profit and loss by strategy"}
        value={cursor === null ? `after ${fmtDuration(Math.floor(time))}` : fmtSimTime(time)}
        sentence={pnlSentence(
          curves.map(({ strategy, values }) => ({ strategy, pnl: values.at(-1) ?? 0 })),
        )}
        className="h-72 @min-[42rem]:row-span-2 @min-[42rem]:h-auto"
        testId="analytics-pnl"
      >
        <PnlChart {...chart} curves={curves} lines={pnlLines} index={index} />
      </Cell>
      <Cell
        title={
          <>
            {symbol} price <Key color={SERIES} />, value <Key color="var(--color-info)" dashed />
          </>
        }
        value={premium === null ? DASH : `${fmtPercent(premium)}`}
        detail="vs value"
        sentence={premiumSentence(
          latest(market?.premium_percent),
          curves.some(({ strategy }) => strategy === "fundamental"),
        )}
        testId="analytics-price"
      >
        <TimeChart
          {...chart}
          label={`${symbol}: price and hidden value`}
          reading={`price ${fmtNumber(now(market?.mid), decimals)}, hidden value ${fmtNumber(now(market?.fundamental), decimals)}`}
          lines={lines.price}
          format={fmtNumber}
        />
      </Cell>
      <Cell
        title={`${symbol} spread`}
        value={fmtNumber(now(market?.spread_bps), 2)}
        detail="bps"
        sentence={spreadSentence(latest(market?.spread_bps))}
        testId="analytics-spread"
      >
        <TimeChart
          {...chart}
          label={`${symbol}: spread`}
          reading={`spread ${fmtNumber(now(market?.spread_bps), 2)} basis points`}
          lines={lines.spread}
          base={0}
          fill="one"
          format={fmtNumber}
        />
      </Cell>
      <Cell
        title={`${symbol} book balance`}
        value={
          <>
            <span className="text-bid">{fmtInt(now(market?.bid_depth))}</span>
            <span className="text-faint"> : </span>
            <span className="text-ask">{fmtInt(now(market?.ask_depth))}</span>
          </>
        }
        detail="bid : ask"
        sentence={imbalanceSentence(latest(market?.imbalance))}
        testId="analytics-imbalance"
      >
        <TimeChart
          {...chart}
          label={`${symbol}: balance of the book`}
          reading={`order imbalance ${fmtSigned(imbalance, 2)}, from −1 (all sellers) to +1 (all buyers)`}
          lines={lines.imbalance}
          base={0}
          fill={BALANCE_FILL}
          format={fmtSigned}
        />
      </Cell>
      <Cell
        title={`${symbol} volatility`}
        value={volatility === null ? DASH : `${fmtNumber(volatility * 100, 2)}%`}
        detail="an hour"
        sentence={volatilitySentence(latest(market?.volatility_per_hour))}
        testId="analytics-volatility"
      >
        <TimeChart
          {...chart}
          label={`${symbol}: volatility`}
          reading={`volatility ${volatility === null ? "unknown" : `${fmtNumber(volatility * 100, 2)} percent an hour`}`}
          lines={lines.volatility}
          base={0}
          fill="one"
          format={percent}
        />
      </Cell>
    </div>
  );
}

const percent = (value: number, places: number) =>
  `${fmtNumber(value * 100, Math.max(0, places - 2))}%`;
const whole = (value: number) => fmtSigned(value, 0);
const BALANCE_FILL = ["var(--color-bid)", "var(--color-ask)"] as const;

/** A short piece of a line, to say which is which. */
function Key({ color, dashed = false }: { color: string; dashed?: boolean }) {
  return (
    <svg width="12" height="8" className="inline-block align-middle" aria-hidden="true">
      <line
        x1="0"
        x2="12"
        y1="4"
        y2="4"
        stroke={color}
        strokeWidth="2"
        strokeDasharray={dashed ? "3 2" : undefined}
      />
    </svg>
  );
}

function Cell({
  title,
  value,
  detail,
  sentence,
  children,
  className = "h-44 @min-[42rem]:h-auto",
  testId,
}: {
  title: ReactNode;
  value: ReactNode;
  detail?: string;
  sentence: string;
  children: ReactNode;
  className?: string;
  testId: string;
}) {
  return (
    <section
      className={`@container/cell flex min-h-0 min-w-0 flex-col bg-panel px-2.5 pt-1.5 pb-1 ${className}`}
      data-testid={testId}
    >
      <div className="flex items-baseline justify-between gap-2 whitespace-nowrap">
        <h3 className="panel-title truncate">{title}</h3>
        <span className="num shrink-0 text-data" data-field="value">
          {value}
          {detail !== undefined && <span className="font-sans text-2xs text-muted"> {detail}</span>}
        </span>
      </div>
      <p className="mb-1 line-clamp-2 min-h-7 text-2xs text-muted">{sentence}</p>
      {children}
    </section>
  );
}

/** From this width, the labels are the strategies' names; else their codes, as in the agents' tags. */
const NAMES_FROM = 380;
const pnlGutter = (width: number) => (width >= NAMES_FROM ? 152 : 102);

/** One line per strategy, each named and valued at its end. */
function PnlChart({
  curves,
  lines,
  index,
  times,
  cursor,
  onCursor,
}: {
  curves: readonly Curve[];
  lines: readonly ChartLine[];
  index: number;
  times: readonly number[];
  cursor: number | null;
  onCursor: (index: number | null) => void;
}) {
  const summary = curves
    .map(({ strategy, values }) => `${STRATEGY_LABELS[strategy]} ${fmtSigned(values[index], 0)}`)
    .join(", ");
  return (
    <TimeChart
      label="Profit and loss by strategy"
      reading={summary}
      times={times}
      lines={lines}
      cursor={cursor}
      onCursor={onCursor}
      base={0}
      gutter={pnlGutter}
      format={whole}
      testId="pnl-chart"
    >
      {(plot) => <EndLabels plot={plot} curves={curves} index={index} times={times} />}
    </TimeChart>
  );
}

/** Which strategy each line is, at its end. The names stay put while the crosshair moves; the
 * values are the ones it points at. */
function EndLabels({
  plot,
  curves,
  index,
  times,
}: {
  plot: Plot;
  curves: readonly Curve[];
  index: number;
  times: readonly number[];
}) {
  const wide = plot.width >= NAMES_FROM;
  const ends = curves.map(({ values }) => plot.y(values.at(-1) ?? 0));
  const at = spreadLabels(ends, LABEL_GAP, plot.top + 5, plot.bottom - 3);
  const from = plot.x(times.at(-1) ?? 0) + 5;
  return (
    <>
      {curves.map(({ strategy, values }, i) => {
        const y = at[i] ?? 0;
        return (
          <g key={strategy} data-testid="pnl-label" data-strategy={strategy}>
            <path
              d={`M${from},${ends[i]}L${from + 10},${y}h4`}
              fill="none"
              stroke={STRATEGY_COLORS[strategy]}
              strokeOpacity={0.8}
            />
            <text x={from + 18} y={y} dy="0.33em" fill="var(--color-muted)" className="text-2xs">
              {wide ? STRATEGY_LABELS[strategy] : strategyCode(strategy)}
            </text>
            <text
              x={plot.width}
              y={y}
              dy="0.33em"
              textAnchor="end"
              fill="var(--color-text)"
              className="num text-2xs"
              data-field="pnl"
            >
              {fmtSigned(values[index], 0)}
            </text>
          </g>
        );
      })}
    </>
  );
}
