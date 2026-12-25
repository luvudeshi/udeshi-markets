/**
 * The chart's colours and options. The canvas cannot read CSS variables, so the palette
 * repeats the tokens in src/app/globals.css (keep the two in step).
 */
import {
  ColorType,
  CrosshairMode,
  LineStyle,
  type ChartOptions,
  type DeepPartial,
  type Time,
  TrackingModeExitMode,
} from "lightweight-charts";

import { fmtSimTime } from "@/lib/format";

export const PALETTE = {
  bg: "#07090c",
  panel: "#0b0e12",
  line: "#1a2028",
  lineStrong: "#262e38",
  text: "#dde2e8",
  muted: "#9aa5b3",
  rule: "#4a5562",
  bid: "#2fb98a",
  ask: "#ef5260",
  info: "#5aa2e0",
  accent: "#e2a640",
} as const;

/** Volume bars: the candle colours, quieter. */
export const VOLUME_UP = "rgba(47, 185, 138, 0.45)";
export const VOLUME_DOWN = "rgba(239, 82, 96, 0.45)";

/** Room above and below the candles, as shares of their pane. */
export const SCALE_MARGINS = { top: 0.08, bottom: 0.06 } as const;

/** Times on the chart are simulated seconds since the start of the run. */
export function simTime(time: Time): string {
  return typeof time === "number" ? fmtSimTime(time) : String(time);
}

/** The number font, by the name next/font gave it (layout.tsx). */
export function monoFamily(): string {
  const plex = getComputedStyle(document.documentElement).getPropertyValue("--font-plex-mono");
  return [plex.trim(), "ui-monospace", "Menlo", "monospace"].filter((name) => name).join(", ");
}

export function chartOptions(): DeepPartial<ChartOptions> {
  return {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: PALETTE.panel },
      textColor: PALETTE.muted,
      fontFamily: monoFamily(),
      fontSize: 11,
      panes: {
        separatorColor: PALETTE.line,
        separatorHoverColor: PALETTE.lineStrong,
        enableResize: false,
      },
    },
    grid: {
      vertLines: { color: "rgba(26, 32, 40, 0.55)" },
      horzLines: { color: "rgba(26, 32, 40, 0.55)" },
    },
    rightPriceScale: {
      borderColor: PALETTE.line,
      scaleMargins: SCALE_MARGINS,
      // Room for the longest usual price from the start, so the plot is not resized by one.
      minimumWidth: 64,
    },
    timeScale: {
      borderColor: PALETTE.line,
      timeVisible: true,
      secondsVisible: true,
      rightOffset: 5,
      barSpacing: 7,
      minBarSpacing: 1,
      tickMarkFormatter: simTime,
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: {
        color: PALETTE.rule,
        width: 1,
        style: LineStyle.Dotted,
        labelBackgroundColor: PALETTE.lineStrong,
      },
      horzLine: {
        color: PALETTE.rule,
        width: 1,
        style: LineStyle.Dotted,
        labelBackgroundColor: PALETTE.lineStrong,
      },
    },
    // A finger moving up or down scrolls the page, where it can; sideways pans the chart.
    handleScroll: { vertTouchDrag: false },
    // A finger held still moves the crosshair, until it lifts. (By default the crosshair stays
    // with the chart until the next tap, and until then no swipe on it scrolls the page.)
    trackingMode: { exitMode: TrackingModeExitMode.OnTouchEnd },
    localization: { locale: "en-US", timeFormatter: simTime },
  };
}
