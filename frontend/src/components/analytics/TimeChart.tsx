"use client";

import { useId, useMemo, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

import { closeAxis, niceAxis } from "@/components/ui/scale";
import { useElementSize } from "@/components/ui/useElementSize";
import { fmtDuration } from "@/lib/format";

import { areaPath, linePath, nearest, timeTicks, type Scale, type Values } from "./series";

export interface ChartLine {
  id: string;
  values: Values;
  color: string;
  width?: number;
  dashed?: boolean;
}

/** What a chart hands to whatever is drawn beside its lines. */
export interface Plot extends Scale {
  width: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const plain = () => 4;
const TOP = 6;
const AXIS = 16;
/** Width of a digit of the axis labels, and what they keep clear of the lines. */
const DIGIT = 7.2;
const LABEL_SPACE = 6;
/** Below this height, the times under the chart cost more than they tell. */
const AXIS_FROM = 76;

/**
 * Lines over the run's time, with a crosshair shared by every chart beside it: ``cursor`` is the
 * index of the time pointed at (null: none, and the newest counts). A pointer, a finger moved
 * sideways or the arrow keys move it.
 */
export function TimeChart({
  label,
  reading,
  times,
  lines,
  cursor,
  onCursor,
  format,
  base,
  fill,
  gutter = plain,
  children,
  testId,
}: {
  /** For a screen reader: what is drawn, and what it says at the crosshair. */
  label: string;
  reading: string;
  times: readonly number[];
  lines: readonly ChartLine[];
  cursor: number | null;
  /** Takes the time pointed at. */
  onCursor: (time: number | null) => void;
  /** Axis labels. */
  format: (value: number, decimals: number) => string;
  /** A value the axis includes, marked with a stronger line. */
  base?: number;
  /** Shades the first line's area down to ``base``: in its colour, or in one above and another
   * below. */
  fill?: "one" | readonly [above: string, below: string];
  /** Room kept free right of the lines, given the chart's width, in pixels. */
  gutter?: (width: number) => number;
  /** Drawn on top, right of the lines. */
  children?: (plot: Plot) => ReactNode;
  testId?: string;
}) {
  const { ref, size } = useElementSize();
  const clip = useId();
  const width = size?.width ?? 0;
  const height = size?.height ?? 0;
  const first = times[0] ?? 0;
  const last = times.at(-1) ?? 0;

  const drawn = useMemo(() => {
    if (width <= 0 || height <= 0) return null;
    let low = base ?? Number.POSITIVE_INFINITY;
    let high = base ?? Number.NEGATIVE_INFINITY;
    for (const { values } of lines) {
      for (const value of values) {
        if (value === null) continue;
        if (value < low) low = value;
        if (value > high) high = value;
      }
    }
    const bottom = height - (height >= AXIS_FROM ? AXIS : 3);
    const count = Math.max(2, Math.min(5, Math.floor((bottom - TOP) / 34)));
    const axis = base === undefined ? closeAxis(low, high, count) : niceAxis(low, high, count);
    const right = width - gutter(width);
    const labels = axis.ticks.map((tick) => format(tick, axis.decimals));
    const left = Math.max(...labels.map((text) => text.length)) * DIGIT + LABEL_SPACE;
    const span = Math.max(last - first, 1);
    const plot: Plot = {
      width,
      left,
      right,
      top: TOP,
      bottom,
      x: (time) => left + ((time - first) / span) * (right - left),
      y: (value) => bottom - ((value - axis.low) / (axis.high - axis.low)) * (bottom - TOP),
    };
    const paths = lines.map(({ values }) => linePath(times, values, plot));
    const area =
      fill === undefined || lines[0] === undefined
        ? null
        : areaPath(times, lines[0].values, plot, base ?? axis.low);
    return {
      plot,
      axis,
      labels,
      paths,
      area,
      ticks: timeTicks(first, last, Math.max(2, (right - left) / 64)),
    };
  }, [width, height, times, lines, base, fill, gutter, format, first, last]);

  const at = cursor === null ? null : times[cursor];

  function point(event: PointerEvent<HTMLDivElement>) {
    if (drawn === null) return;
    const { left } = event.currentTarget.getBoundingClientRect();
    const share = Math.max(
      0,
      Math.min(1, (event.clientX - left - drawn.plot.left) / (drawn.plot.right - drawn.plot.left)),
    );
    onCursor(times[nearest(times, first + share * (last - first))] ?? null);
  }

  function onKey(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const from = cursor ?? times.length - 1;
    const stride = event.shiftKey ? 10 : 1;
    const moves: Record<string, number> = {
      ArrowLeft: from - stride,
      ArrowRight: from + stride,
      Home: 0,
      End: times.length - 1,
    };
    const next = moves[event.key];
    if (event.key === "Escape" && cursor !== null) onCursor(null);
    else if (next !== undefined)
      onCursor(times[Math.max(0, Math.min(times.length - 1, next))] ?? null);
    else return;
    event.preventDefault();
  }

  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={first}
      aria-valuemax={last}
      aria-valuenow={at ?? last}
      aria-valuetext={`${reading}, ${fmtDuration(at ?? last)} into the run`}
      data-testid={testId}
      onPointerDown={point}
      onPointerMove={point}
      onPointerLeave={() => onCursor(null)}
      onBlur={() => onCursor(null)}
      onKeyDown={onKey}
      // A finger moving up or down scrolls the panel; sideways moves the crosshair.
      className="relative min-h-0 flex-1 cursor-crosshair touch-pan-y overflow-hidden select-none"
    >
      {drawn !== null && (
        <svg width={width} height={height} className="absolute inset-0" aria-hidden="true">
          {drawn.ticks.map((tick) => (
            <line
              key={`t${tick}`}
              x1={drawn.plot.x(tick)}
              x2={drawn.plot.x(tick)}
              y1={TOP}
              y2={drawn.plot.bottom}
              stroke="var(--color-line)"
              strokeOpacity={0.6}
            />
          ))}
          {drawn.axis.ticks.map((tick) => (
            <line
              key={tick}
              x1={drawn.plot.left}
              x2={drawn.plot.right}
              y1={drawn.plot.y(tick)}
              y2={drawn.plot.y(tick)}
              stroke={tick === base ? "var(--color-rule)" : "var(--color-line)"}
            />
          ))}
          {drawn.area !== null &&
            (fill === "one" ? (
              <path d={drawn.area} fill={lines[0]?.color} fillOpacity={0.1} />
            ) : (
              fill !== undefined &&
              ([0, 1] as const).map((side) => {
                const middle = drawn.plot.y(base ?? 0);
                return (
                  <g key={side}>
                    <clipPath id={`${clip}${side}`}>
                      <rect
                        x={0}
                        width={width}
                        y={side === 0 ? 0 : middle}
                        height={Math.max(0, side === 0 ? middle : height - middle)}
                      />
                    </clipPath>
                    <path
                      d={drawn.area ?? ""}
                      fill={fill[side]}
                      fillOpacity={0.4}
                      clipPath={`url(#${clip}${side})`}
                    />
                  </g>
                );
              })
            ))}
          {lines.map((line, index) => (
            <path
              key={line.id}
              data-line={line.id}
              d={drawn.paths[index]}
              fill="none"
              stroke={line.color}
              strokeWidth={line.width ?? 1.5}
              strokeLinejoin="round"
              strokeLinecap="round"
              strokeDasharray={line.dashed ? "4 4" : undefined}
            />
          ))}
          {drawn.axis.ticks.map((tick, index) => (
            <text
              key={tick}
              x={drawn.plot.left - LABEL_SPACE}
              y={drawn.plot.y(tick)}
              dy="0.33em"
              textAnchor="end"
              className="num text-2xs"
              fill="var(--color-faint)"
            >
              {drawn.labels[index]}
            </text>
          ))}
          {drawn.plot.bottom < height - 4 &&
            drawn.ticks.map((tick) => {
              const x = drawn.plot.x(tick);
              return (
                <text
                  key={`l${tick}`}
                  x={x}
                  y={height - 3}
                  textAnchor={
                    x < drawn.plot.left + 22
                      ? "start"
                      : x > drawn.plot.right - 22
                        ? "end"
                        : "middle"
                  }
                  className="num text-2xs"
                  fill="var(--color-faint)"
                >
                  {tick === 0 ? "0" : fmtDuration(tick)}
                </text>
              );
            })}
          {at !== undefined && at !== null && (
            <line
              x1={drawn.plot.x(at)}
              x2={drawn.plot.x(at)}
              y1={TOP}
              y2={drawn.plot.bottom}
              stroke="var(--color-muted)"
            />
          )}
          {lines.map((line) => {
            const index = cursor ?? times.length - 1;
            const [time, value] = [times[index], line.values[index]];
            if (time === undefined || value === null || value === undefined) return null;
            return (
              <circle
                key={line.id}
                cx={drawn.plot.x(time)}
                cy={drawn.plot.y(value)}
                r={3}
                fill={line.color}
                stroke="var(--color-panel)"
                strokeWidth={1.5}
              />
            );
          })}
          {children?.(drawn.plot)}
        </svg>
      )}
    </div>
  );
}
