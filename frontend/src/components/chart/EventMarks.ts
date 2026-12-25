/**
 * What visitors did to the market, drawn over the candles: a dashed line at the event's exact
 * time with a label at the top, and a tint over a volatile spell for as long as it lasts. Placed
 * like the trades (see TradePrints.ts).
 */
import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  Logical,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";

import { slotOf, stackLabels } from "./placement";
import { monoFamily, PALETTE } from "./theme";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface EventMark {
  time: number;
  /** When it ends, for one that lasts. */
  until: number | null;
  label: string;
}

interface Placed extends EventMark {
  x: number;
  end: number | null;
}

const ROW = 16;
const TOP = 6;
const PADDING = 5;

export class EventMarks implements ISeriesPrimitive<Time> {
  private host: SeriesAttachedParameter<Time> | null = null;
  private marks: readonly EventMark[] = [];
  private starts: readonly number[] = [];
  private interval = 1;
  private placed: Placed[] = [];
  private font = "";
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    const view: IPrimitivePaneView = { zOrder: () => "top", renderer: () => renderer };
    this.views = [view];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.host = param;
    this.font = `11px ${monoFamily()}`;
  }

  detached(): void {
    this.host = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  updateAllViews(): void {
    this.placed = this.marks.flatMap((mark) => {
      const x = this.xOf(mark.time);
      return x === null
        ? []
        : [{ ...mark, x, end: mark.until === null ? null : this.xOf(mark.until) }];
    });
  }

  /** The events to draw, oldest first, and the loaded bars' start times. */
  setData(marks: readonly EventMark[], starts: readonly number[], interval: number): void {
    if (marks.length === 0 && this.marks.length === 0) return;
    this.marks = marks;
    this.starts = starts;
    this.interval = interval;
    this.host?.requestUpdate();
  }

  private xOf(time: number): number | null {
    const scale = this.host?.chart.timeScale();
    const slot = slotOf(this.starts, this.interval, time);
    if (scale === undefined || slot === null) return null;
    const left = scale.logicalToCoordinate(slot.index as Logical);
    const right = scale.logicalToCoordinate((slot.index + 1) as Logical);
    if (left === null || right === null) return null;
    return left + (slot.fraction - 0.5) * (right - left);
  }

  private draw(target: Target): void {
    if (this.placed.length === 0) return;
    target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
      context.save();
      context.font = this.font;
      context.textBaseline = "middle";
      const boxes = this.placed.map((mark) => ({
        x: mark.x,
        width: context.measureText(mark.label).width + 2 * PADDING,
      }));
      const labels = stackLabels(boxes, width);
      this.placed.forEach(({ x, end }) => {
        if (end !== null && end > 0 && x < width) {
          context.fillStyle = "rgba(226, 166, 64, 0.07)";
          context.fillRect(x, 0, end - x, height);
        }
      });
      this.placed.forEach(({ x, label }, index) => {
        const box = labels[index];
        if (box === undefined || box === null) return;
        const top = TOP + box.row * ROW;
        context.strokeStyle = PALETTE.accent;
        context.globalAlpha = 0.55;
        context.lineWidth = 1;
        context.setLineDash([2, 3]);
        context.beginPath();
        context.moveTo(Math.round(x) + 0.5, top);
        context.lineTo(Math.round(x) + 0.5, height);
        context.stroke();
        context.globalAlpha = 1;
        context.setLineDash([]);
        context.fillStyle = PALETTE.panel;
        context.fillRect(box.left, top, box.width, ROW - 2);
        context.strokeRect(box.left + 0.5, top + 0.5, box.width - 1, ROW - 3);
        context.fillStyle = PALETTE.accent;
        context.fillText(label, box.left + PADDING, top + ROW / 2 - 0.5);
      });
      context.restore();
    });
  }
}
