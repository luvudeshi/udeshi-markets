"use client";

import {
  CandlestickSeries,
  createChart,
  createSeriesMarkers,
  HistogramSeries,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";

import { useAccount } from "@/components/account/account-store";
import { eventLabel } from "@/components/news/events";
import { Panel } from "@/components/ui/Panel";
import { Segmented } from "@/components/ui/controls";
import { useFlash } from "@/components/ui/useFlash";
import { useFollowWatched } from "@/components/watch/useFollowWatched";
import { WatchChip } from "@/components/watch/WatchChip";
import { useWatchedId, useWatchedTrades } from "@/components/watch/watch-store";
import { useApi } from "@/lib/api-context";
import {
  DASH,
  decimalsOf,
  fmtInt,
  fmtNumber,
  fmtPercent,
  fmtSigned,
  fmtSimTime,
  signClass,
} from "@/lib/format";
import { usePoll } from "@/lib/hooks";
import { candleKey } from "@/lib/stream/candles";
import { chartInterval, intervalLabel, intervalOptions } from "@/lib/stream/intervals";
import { useSelectedMarket, useTerminal } from "@/lib/stream/store";
import { withKey } from "@/lib/commands/keys";
import type { BarOut, NewsOut } from "@/lib/types";

import { BarDrawing } from "./drawing";
import { EventMarks, type EventMark } from "./EventMarks";
import { barStartOf, countPlaced, withStreamedNews } from "./placement";
import { OwnFills } from "./OwnFills";
import { chartOptions, PALETTE, SCALE_MARGINS } from "./theme";
import { TradePrints } from "./TradePrints";
import { useHistory } from "./useHistory";

/** When a symbol or interval is first shown, the newest bars are framed: as many as there are,
 * but at least MIN_FRAMED_BARS wide (so a young market's candles are not huge) and at most
 * MAX_FRAMED_BARS. The user can zoom from there. */
const MIN_FRAMED_BARS = 40;
const MAX_FRAMED_BARS = 150;
/** Empty bar slots kept right of the newest bar. */
const RIGHT_SLOTS = 5;
/** Widest bars, in seconds, on which single trades are drawn: on wider ones they pile up. */
const MAX_PRINT_INTERVAL = 5;
/** Most news items fetched for markers (the endpoint's limit). */
const NEWS_LIMIT = 1_000;
/** The store keeps the last 200 items. A busy market at full speed takes longer than this to
 * publish as many, so none goes missing between the list and the stream. */
const NEWS_REFRESH_MS = 60_000;

interface ChartParts {
  chart: IChartApi;
  candles: ISeriesApi<"Candlestick">;
  volume: ISeriesApi<"Histogram">;
  prints: TradePrints;
  own: OwnFills;
  events: EventMarks;
  bars: BarDrawing;
  markers: ISeriesMarkersPluginApi<Time>;
  fundamental: IPriceLine | null;
  average: IPriceLine | null;
}

interface PlacedNews {
  /** Start of the bar the item is drawn on. */
  time: number;
  item: NewsOut;
}

const SENTIMENT_COLOR: Record<NewsOut["sentiment"], string> = {
  positive: PALETTE.bid,
  negative: PALETTE.ask,
  neutral: PALETTE.info,
};

function newsMarker({ time, item }: PlacedNews, index: number): SeriesMarker<Time> {
  return {
    id: `news-${index}`,
    time: time as UTCTimestamp,
    position: item.sentiment === "negative" ? "aboveBar" : "belowBar",
    shape:
      item.sentiment === "positive"
        ? "arrowUp"
        : item.sentiment === "negative"
          ? "arrowDown"
          : "circle",
    color: SENTIMENT_COLOR[item.sentiment],
    size: 1,
  };
}

const NO_BARS: BarOut[] = [];

/** Candles (the last one still forming), volume, executed trades and news for the selected
 * symbol, all from the backend: the stream keeps them current and the history endpoint has the
 * older ones. */
export function PriceChart({ className = "" }: { className?: string }) {
  const api = useApi();
  const simulationId = useTerminal((state) => state.simulationId);
  const snapshots = useTerminal((state) => state.snapshots);
  const run = useTerminal((state) => state.run);
  const streamedNews = useTerminal((state) => state.news);
  const events = useTerminal((state) => state.events);
  const barInterval = useTerminal((state) => state.barInterval);
  const chosenInterval = useTerminal((state) => state.chosenInterval);
  const selected = useSelectedMarket();

  // The simulation's bar interval decides which intervals the backend can serve.
  const options = useMemo(
    () => (barInterval === null ? [] : intervalOptions(barInterval)),
    [barInterval],
  );
  const selectedInterval = chartInterval(barInterval, chosenInterval);

  // What is drawn: what is selected, or, until its first bars arrive, what was drawn before.
  const series = useTerminal((state) => state.charted);
  const symbol = series?.symbol ?? null;
  const interval = series?.interval ?? null;
  const market = useTerminal((state) => (symbol === null ? undefined : state.markets[symbol]));
  const seriesKey = symbol === null || interval === null ? null : candleKey(symbol, interval);
  const bars = useTerminal((state) =>
    seriesKey === null ? NO_BARS : (state.candles[seriesKey]?.bars ?? NO_BARS),
  );
  const historyError = useHistory(selected?.symbol ?? null, selectedInterval);
  const pending =
    selected !== undefined &&
    series !== null &&
    (selected.symbol !== symbol || selectedInterval !== interval);
  const starts = useMemo(() => bars.map((bar) => bar.start_seconds), [bars]);

  // News for markers: the full list from the API once per connection (a snapshot carries only
  // recent items), and what the stream has brought since.
  const newsPoll = usePoll(
    simulationId === null || snapshots === 0 ? null : `news:${simulationId}|${run}`,
    () => api.news(simulationId ?? "", NEWS_LIMIT),
    NEWS_REFRESH_MS,
    snapshots,
  );
  const allNews = useMemo(
    () => withStreamedNews(newsPoll.data ?? [], streamedNews),
    [newsPoll.data, streamedNews],
  );
  const firstEvent = events[0]?.time_seconds ?? Infinity;
  const placedNews = useMemo<PlacedNews[]>(() => {
    if (interval === null) return [];
    const placed: PlacedNews[] = [];
    for (const item of allNews) {
      // A visitor's has its own, labelled mark (below), unless it is older than the events held.
      if (item.symbol !== symbol) continue;
      if (item.source === "visitor" && item.time_seconds >= firstEvent) continue;
      const time = barStartOf(starts, interval, item.time_seconds);
      if (time !== null) placed.push({ time, item });
    }
    return placed;
  }, [allNews, symbol, starts, interval, firstEvent]);

  const placedEvents = useMemo<(EventMark & { description: string })[]>(
    () =>
      events
        .filter((event) => event.symbol === null || event.symbol === symbol)
        .map((event) => ({
          time: event.time_seconds,
          until: event.seconds === null ? null : event.time_seconds + event.seconds,
          label: eventLabel(event),
          description: event.description,
        })),
    [events, symbol],
  );

  const trades = interval !== null && interval > MAX_PRINT_INTERVAL ? undefined : market?.trades;
  const placedTrades = useMemo(
    () =>
      interval === null || trades === undefined
        ? 0
        : countPlaced(
            starts,
            interval,
            trades.map((trade) => trade.time_seconds),
          ),
    [starts, interval, trades],
  );

  const watchedId = useWatchedId();
  useFollowWatched(symbol);
  const watchedTrades = useWatchedTrades(symbol);

  // ---- The chart: created once, fed by the effects below ---------------------------------
  const container = useRef<HTMLDivElement>(null);
  const parts = useRef<ChartParts | null>(null);
  /** The simulation, run and interval the visible range was last framed for. */
  const framed = useRef<string | null>(null);
  /** The animation frame that shows that range, while it is still to come. */
  const framing = useRef<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);

  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    const chart = createChart(element, chartOptions());
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: PALETTE.bid,
      downColor: PALETTE.ask,
      wickUpColor: PALETTE.bid,
      wickDownColor: PALETTE.ask,
      borderVisible: false,
      priceLineColor: PALETTE.rule,
      priceLineStyle: LineStyle.Dashed,
    });
    const volume = chart.addSeries(
      HistogramSeries,
      { priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false },
      1,
    );
    const [pricePane, volumePane] = chart.panes();
    pricePane?.setStretchFactor(4);
    volumePane?.setStretchFactor(1);
    const prints = new TradePrints();
    candles.attachPrimitive(prints);
    const own = new OwnFills();
    candles.attachPrimitive(own);
    const events = new EventMarks();
    candles.attachPrimitive(events);
    const markers = createSeriesMarkers(candles, []);
    const onMove = (param: MouseEventParams<Time>) =>
      setHovered(typeof param.time === "number" ? param.time : null);
    chart.subscribeCrosshairMove(onMove);
    const drawing = new BarDrawing();
    parts.current = {
      chart,
      candles,
      volume,
      prints,
      own,
      events,
      bars: drawing,
      markers,
      fundamental: null,
      average: null,
    };
    framed.current = null;
    return () => {
      if (framing.current !== null) cancelAnimationFrame(framing.current);
      framing.current = null;
      chart.unsubscribeCrosshairMove(onMove);
      parts.current = null;
      chart.remove();
    };
  }, []);

  const frame = interval === null ? null : `${simulationId}|${run}|${interval}`;
  useEffect(() => {
    const current = parts.current;
    if (current === null) return;
    const switched = current.bars.draw(current, seriesKey, bars);
    if (switched) current.candles.priceScale().applyOptions({ autoScale: true });
    // Frame the newest bars when an interval is first shown. After that the view is the
    // user's: another symbol has bars at the same times, so it keeps their zoom.
    // The library takes up a range with its next frame. Bars that come before that, as they do
    // while a market warms up, would leave the newest outside it, and the chart follows only a
    // newest bar it shows: so they are framed again.
    if (bars.length > 0 && (framed.current !== frame || framing.current !== null)) {
      framed.current = frame;
      const span = Math.min(Math.max(bars.length, MIN_FRAMED_BARS), MAX_FRAMED_BARS);
      current.chart
        .timeScale()
        .setVisibleLogicalRange({ from: bars.length - span, to: bars.length - 1 + RIGHT_SLOTS });
      framing.current ??= requestAnimationFrame(() => (framing.current = null));
    }
  }, [bars, seriesKey, frame]);

  const tickSize = market?.market.tick_size ?? null;
  useEffect(() => {
    const current = parts.current;
    if (current === null || tickSize === null) return;
    current.candles.applyOptions({
      priceFormat: { type: "price", precision: decimalsOf(tickSize), minMove: tickSize },
    });
  }, [tickSize]);

  const fundamental = market?.market.fundamental_value ?? null;
  useEffect(() => {
    const current = parts.current;
    if (current === null) return;
    if (fundamental === null) {
      if (current.fundamental !== null) current.candles.removePriceLine(current.fundamental);
      current.fundamental = null;
    } else if (current.fundamental === null) {
      current.fundamental = current.candles.createPriceLine({
        price: fundamental,
        color: PALETTE.info,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "FV",
      });
    } else {
      current.fundamental.applyOptions({ price: fundamental });
    }
  }, [fundamental]);

  useEffect(() => {
    parts.current?.markers.setMarkers(placedNews.map(newsMarker));
  }, [placedNews]);

  useEffect(() => {
    parts.current?.prints.setData(trades ?? [], starts, interval ?? 1);
  }, [trades, starts, interval]);

  // The visitor's own trades, at every interval, and the average price of what they hold.
  const fills = useAccount((state) => state.fills);
  const ownFills = useMemo(() => fills.filter((fill) => fill.symbol === symbol), [fills, symbol]);
  const placedFills = useMemo(
    () =>
      interval === null
        ? 0
        : countPlaced(
            starts,
            interval,
            ownFills.map((fill) => fill.time_seconds),
          ),
    [starts, interval, ownFills],
  );
  useEffect(() => {
    parts.current?.own.setData(ownFills, starts, interval ?? 1);
  }, [ownFills, starts, interval]);
  const average = useAccount(
    (state) =>
      state.portfolio?.positions.find((entry) => entry.symbol === symbol)?.average_price ?? null,
  );
  useEffect(() => {
    const current = parts.current;
    if (current === null) return;
    if (current.average !== null) current.candles.removePriceLine(current.average);
    current.average =
      average === null
        ? null
        : current.candles.createPriceLine({
            price: average,
            color: PALETTE.accent,
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: "Your avg",
          });
  }, [average]);
  useEffect(() => {
    parts.current?.events.setData(placedEvents, starts, interval ?? 1);
  }, [placedEvents, starts, interval]);

  // Their labels get room above the candles.
  const labelled = placedEvents.length > 0;
  useEffect(() => {
    const top = labelled ? 0.2 : SCALE_MARGINS.top;
    parts.current?.candles.priceScale().applyOptions({ scaleMargins: { ...SCALE_MARGINS, top } });
  }, [labelled]);
  useEffect(() => {
    parts.current?.prints.setWatched(
      watchedId === null || watchedTrades === null
        ? null
        : { id: watchedId, trades: watchedTrades },
    );
  }, [watchedId, watchedTrades]);

  // ---- Legend: the bar under the crosshair, else the newest ------------------------------
  const legendBar =
    (hovered === null ? undefined : bars.find((bar) => bar.start_seconds === hovered)) ??
    bars.at(-1);
  const legendNews =
    legendBar === undefined
      ? []
      : placedNews.filter((placed) => placed.time === legendBar.start_seconds);
  const legendEvents =
    legendBar === undefined || interval === null
      ? []
      : placedEvents.filter(
          ({ time }) =>
            time >= legendBar.start_seconds && time < legendBar.start_seconds + interval,
        );
  const decimals = tickSize === null ? 2 : decimalsOf(tickSize);
  // The title names what is drawn, so candles never stand under another symbol's name.
  const summary = (market ?? selected)?.market;
  const summaryDecimals = summary === undefined ? 2 : decimalsOf(summary.tick_size);

  let overlay: string | null = null;
  if (simulationId === null) overlay = null;
  else if (selected === undefined) overlay = "Waiting for market data";
  else if (bars.length === 0) overlay = "No bars yet";

  return (
    <Panel
      className={className}
      // On a phone the intervals are all the header holds: they fill it.
      headerClassName="max-md:px-0 max-md:[&_[role=radio]]:flex-1 max-md:[&_[role=radiogroup]]:w-full max-md:[&_[role=radiogroup]]:border-0 max-md:[&>div:last-child]:flex-1"
      title={
        <div className="flex min-w-0 items-baseline gap-2.5 whitespace-nowrap max-md:*:not-first:hidden">
          {/* A phone names the market and its price in the chips above. */}
          <h2 className="sr-only">Chart</h2>
          {summary !== undefined && (
            <>
              <span className="text-figure font-medium">{summary.symbol}</span>
              <LastPrice
                key={summary.symbol}
                price={summary.last_price}
                decimals={summaryDecimals}
              />
              <span className={`num text-data ${signClass(summary.change)}`}>
                {fmtSigned(summary.change, summaryDecimals)} ({fmtPercent(summary.change_percent)})
              </span>
            </>
          )}
        </div>
      }
      actions={
        selectedInterval !== null && (
          <div title={`Candle length: ${withKey("finer", "finer")}, ${withKey("wider", "wider")}`}>
            <Segmented
              options={options}
              value={selectedInterval}
              onChange={useTerminal.getState().chooseInterval}
              label="Chart interval"
              format={intervalLabel}
            />
          </div>
        )
      }
      bodyClassName="flex flex-col overflow-hidden"
    >
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-testid="chart"
        data-symbol={symbol ?? ""}
        data-interval={interval ?? ""}
        data-bars={bars.length}
        data-news={placedNews.length}
        data-events={placedEvents.length}
        data-prints={placedTrades}
        data-fills={placedFills}
      >
        <div
          className="num flex h-6 shrink-0 items-center gap-3 overflow-hidden border-b border-line/60 px-2.5 text-2xs whitespace-nowrap text-muted"
          data-testid="chart-legend"
        >
          {legendBar === undefined ? (
            <span>{DASH}</span>
          ) : (
            <>
              <span className="text-faint">{fmtSimTime(legendBar.start_seconds)}</span>
              <LegendValue field="open" label="O" value={fmtNumber(legendBar.open, decimals)} />
              <LegendValue field="high" label="H" value={fmtNumber(legendBar.high, decimals)} />
              <LegendValue field="low" label="L" value={fmtNumber(legendBar.low, decimals)} />
              <LegendValue field="close" label="C" value={fmtNumber(legendBar.close, decimals)} />
              <LegendValue field="volume" label="V" value={fmtInt(legendBar.volume)} />
              <LegendValue field="trades" label="N" value={fmtInt(legendBar.trade_count)} />
            </>
          )}
          {fundamental !== null && (
            <span className="text-info">
              FV <span data-field="fundamental">{fmtNumber(fundamental, decimals + 2)}</span>
            </span>
          )}
          {legendNews.map(({ item }, index) => (
            <span
              key={`${item.time_seconds}-${index}`}
              className="truncate"
              style={{ color: SENTIMENT_COLOR[item.sentiment] }}
              title={item.headline}
            >
              {item.headline}
            </span>
          ))}
          {legendEvents.map(({ time, description }, index) => (
            <span
              key={`${time}-${index}`}
              className="truncate text-accent"
              title={description}
              data-testid="legend-event"
            >
              {description}
            </span>
          ))}
          {historyError !== null && (
            <span className="truncate text-ask" title={historyError.message}>
              Older bars unavailable: {historyError.message}
            </span>
          )}
        </div>
        <div className="relative min-h-0 flex-1">
          <div ref={container} className="absolute inset-0" />
          <WatchChip symbol={symbol} trades={watchedTrades?.length ?? 0} />
          {overlay !== null && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-4 text-center text-muted">
              {overlay}
            </div>
          )}
          {pending && (
            // Only if it takes noticeably long: normally the bars are there within a frame or two.
            <div
              className="appear-late pointer-events-none absolute inset-x-0 top-2 text-center text-data text-muted"
              role="status"
            >
              Loading {selected.symbol} at {intervalLabel(selectedInterval ?? 0)}
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}

/** The last price, flashing the way it moved. */
function LastPrice({ price, decimals }: { price: number | null; decimals: number }) {
  const element = useFlash<HTMLSpanElement>(price);
  return (
    <span ref={element} className="num text-figure">
      {fmtNumber(price, decimals)}
    </span>
  );
}

function LegendValue({ field, label, value }: { field: string; label: string; value: string }) {
  return (
    <span>
      {label}{" "}
      <span className="text-text" data-field={field}>
        {value}
      </span>
    </span>
  );
}
