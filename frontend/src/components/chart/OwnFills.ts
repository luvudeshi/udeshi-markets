/**
 * The visitor's own trades on the candles: an amber-edged triangle whose tip is at the trade's
 * time and price, pointing up from below for a purchase and down from above for a sale. The
 * market's other trades are dots (TradePrints.ts, which also says why this is a primitive).
 */
import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  Logical,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";

import type { AccountFillOut } from "@/lib/types";

import { slotOf } from "./placement";
import { PALETTE } from "./theme";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface Mark {
  x: number;
  y: number;
  buy: boolean;
}

const HALF_WIDTH = 5;
const HEIGHT = 9;

export class OwnFills implements ISeriesPrimitive<Time> {
  private host: SeriesAttachedParameter<Time> | null = null;
  private fills: readonly AccountFillOut[] = [];
  private starts: readonly number[] = [];
  private interval = 1;
  private marks: Mark[] = [];
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    this.views = [{ zOrder: () => "top", renderer: () => renderer }];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
  }

  detached(): void {
    this.host = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {
    this.marks = this.layout();
  }

  setData(fills: readonly AccountFillOut[], starts: readonly number[], interval: number): void {
    this.fills = fills;
    this.starts = starts;
    this.interval = interval;
    this.host?.requestUpdate();
  }

  private layout(): Mark[] {
    const host = this.host;
    if (host === null) return [];
    const timeScale = host.chart.timeScale();
    const marks: Mark[] = [];
    for (const { time_seconds, price, side } of this.fills) {
      const slot = slotOf(this.starts, this.interval, time_seconds);
      if (slot === null) continue;
      // The library only converts whole indices: interpolate between this slot and the next.
      const left = timeScale.logicalToCoordinate(slot.index as Logical);
      const right = timeScale.logicalToCoordinate((slot.index + 1) as Logical);
      const y = host.series.priceToCoordinate(price);
      if (left === null || right === null || y === null) continue;
      marks.push({ x: left + (slot.fraction - 0.5) * (right - left), y, buy: side === "buy" });
    }
    return marks;
  }

  private draw(target: Target): void {
    const marks = this.marks;
    if (marks.length === 0) return;
    target.useMediaCoordinateSpace(({ context }) => {
      context.save();
      context.lineJoin = "round";
      for (const { x, y, buy } of marks) {
        const base = y + (buy ? HEIGHT : -HEIGHT);
        context.beginPath();
        context.moveTo(x, y);
        context.lineTo(x - HALF_WIDTH, base);
        context.lineTo(x + HALF_WIDTH, base);
        context.closePath();
        // A dark edge first, so that it stands out on a candle of its own colour.
        context.lineWidth = 4;
        context.strokeStyle = PALETTE.bg;
        context.stroke();
        context.fillStyle = buy ? PALETTE.bid : PALETTE.ask;
        context.fill();
        context.lineWidth = 1.5;
        context.strokeStyle = PALETTE.accent;
        context.stroke();
      }
      context.restore();
    });
  }
}
