"""Conversion of engine and simulation objects into API models.

All values are read from the engine and the recorder; nothing is recomputed here except unit
conversion (ticks to currency) and rounding for display.

Each view is built once, as a plain dict (``..._fields``). The REST endpoints validate it into
its schema (``..._out``); the stream sends the dict itself, because it builds these views many
times a second and running each through its model and back took longer than building it. The
tests check that every streamed dict is exactly its model's dump.
"""

from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from udeshi_api.schemas import (
    BarOut,
    MarketDetailOut,
    MarketOut,
    OpenOrderOut,
    OrderBookOut,
)
from udeshi_markets import Exchange, LevelView, MarketStatistics, Order, Side
from udeshi_markets.simulation import Bar, PublicTrade, to_seconds

Fields = dict[str, Any]


class PriceFormat:
    """Ticks to currency for one instrument, rounded so that binary floating point never shows
    artefacts such as 0.15000000000000002. Integer-tick prices get the tick's decimal places;
    fractional-tick values (midprice, VWAP) get two more."""

    __slots__ = ("places", "tick_size")

    def __init__(self, tick_size: float) -> None:
        exponent = Decimal(repr(tick_size)).normalize().as_tuple().exponent
        assert isinstance(exponent, int)  # Finite tick sizes only (validated upstream).
        self.tick_size = tick_size
        self.places = max(0, -exponent)

    def price(self, ticks: int) -> float:
        return round(ticks * self.tick_size, self.places)

    def maybe_price(self, ticks: int | None) -> float | None:
        return None if ticks is None else self.price(ticks)

    def fractional(self, ticks: float | None) -> float | None:
        return None if ticks is None else round(ticks * self.tick_size, self.places + 2)


def side_name(side: Side) -> str:
    return "buy" if side is Side.BUY else "sell"


def trade_fields(trade: PublicTrade, fmt: PriceFormat, parties: tuple[int, int] | None) -> Fields:
    """``parties`` is ``(buyer, seller)`` from the observer's ledger (see counterparties.py)."""
    buyer, seller = (None, None) if parties is None else parties
    return {
        "trade_id": trade.trade_id,
        "time_seconds": to_seconds(trade.time),
        "price": fmt.price(trade.price),
        "price_ticks": trade.price,
        "quantity": trade.quantity,
        "aggressor_side": side_name(trade.aggressor_side),
        "buyer": buyer,
        "seller": seller,
    }


def bar_fields(bar: Bar, fmt: PriceFormat) -> Fields:
    return {
        "start_seconds": to_seconds(bar.start),
        "end_seconds": to_seconds(bar.end),
        "open": fmt.price(bar.open),
        "high": fmt.price(bar.high),
        "low": fmt.price(bar.low),
        "close": fmt.price(bar.close),
        "volume": bar.volume,
        "trade_count": bar.trade_count,
        "vwap": fmt.fractional(bar.vwap),
    }


def bar_out(bar: Bar, fmt: PriceFormat) -> BarOut:
    return BarOut.model_validate(bar_fields(bar, fmt))


def _statistics_fields(
    symbol: str, stats: MarketStatistics, fmt: PriceFormat, fundamental: float | None
) -> Fields:
    reference = fmt.price(stats.reference_price)
    last = fmt.maybe_price(stats.last_price)
    change = None if last is None else round(last - reference, fmt.places)
    change_percent = (
        None
        if stats.last_price is None
        else round((stats.last_price / stats.reference_price - 1.0) * 100.0, 4)
    )
    return {
        "symbol": symbol,
        "tick_size": fmt.tick_size,
        "reference_price": reference,
        "last_price": last,
        "change": change,
        "change_percent": change_percent,
        "open": fmt.maybe_price(stats.open_price),
        "high": fmt.maybe_price(stats.high_price),
        "low": fmt.maybe_price(stats.low_price),
        "volume": stats.volume,
        "trade_count": stats.trade_count,
        "vwap": fmt.fractional(stats.vwap),
        "best_bid": fmt.maybe_price(stats.best_bid),
        "best_ask": fmt.maybe_price(stats.best_ask),
        "midprice": fmt.fractional(stats.midprice),
        "spread": fmt.maybe_price(stats.spread),
        "fundamental_value": None if fundamental is None else round(fundamental, fmt.places + 2),
    }


def market_fields(
    exchange: Exchange, instrument: int, fmt: PriceFormat, fundamental: float | None = None
) -> Fields:
    """``fundamental`` is the environment's hidden value, in currency (None: no environment)."""
    symbol = exchange.instrument(instrument).symbol
    return _statistics_fields(symbol, exchange.statistics(instrument), fmt, fundamental)


def market_out(
    exchange: Exchange, instrument: int, fmt: PriceFormat, fundamental: float | None = None
) -> MarketOut:
    return MarketOut.model_validate(market_fields(exchange, instrument, fmt, fundamental))


def market_detail_out(
    exchange: Exchange, instrument: int, fmt: PriceFormat, fundamental: float | None = None
) -> MarketDetailOut:
    stats = exchange.statistics(instrument)
    fields = _statistics_fields(exchange.instrument(instrument).symbol, stats, fmt, fundamental)
    fields.update(
        bid_depth=stats.bid_depth,
        ask_depth=stats.ask_depth,
        resting_orders=stats.resting_orders,
        notional=round(stats.notional * fmt.tick_size, fmt.places),
    )
    return MarketDetailOut.model_validate(fields)


def book_fields(
    exchange: Exchange, instrument: int, depth: int, fmt: PriceFormat, now: int
) -> Fields:
    snapshot = exchange.book_snapshot(instrument, depth)

    def levels(side: Sequence[LevelView]) -> list[Fields]:
        out = []
        cumulative = 0
        for level in side:  # Best first.
            price, quantity = level.price, level.quantity
            cumulative += quantity
            out.append(
                {
                    "price": fmt.price(price),
                    "price_ticks": price,
                    "quantity": quantity,
                    "orders": level.order_count,
                    "cumulative_quantity": cumulative,
                }
            )
        return out

    return {
        "symbol": exchange.instrument(instrument).symbol,
        "time_seconds": to_seconds(now),
        "bids": levels(snapshot.bids),
        "asks": levels(snapshot.asks),
        "best_bid": fmt.maybe_price(exchange.best_bid(instrument)),
        "best_ask": fmt.maybe_price(exchange.best_ask(instrument)),
        "midprice": fmt.fractional(exchange.midprice(instrument)),
        "spread": fmt.maybe_price(exchange.spread(instrument)),
    }


def book_out(
    exchange: Exchange, instrument: int, depth: int, fmt: PriceFormat, now: int
) -> OrderBookOut:
    return OrderBookOut.model_validate(book_fields(exchange, instrument, depth, fmt, now))


def open_order_out(order: Order, symbol: str, fmt: PriceFormat) -> OpenOrderOut:
    return OpenOrderOut(
        order_id=order.id,
        symbol=symbol,
        side="buy" if order.side is Side.BUY else "sell",
        price=fmt.price(order.price),
        price_ticks=order.price,
        original_quantity=order.original_quantity,
        remaining_quantity=order.remaining_quantity,
        time_seconds=to_seconds(order.timestamp),
    )


def recent_bars(
    bars: Sequence[Bar],
    base_width: int,
    factor: int,
    limit: int,
    *,
    since: int | None = None,
    forming: Bar | None = None,
) -> list[Bar]:
    """The ``limit`` most recent bars ``factor`` times wider than the contiguous base bars; with
    ``since``, only from the one that contains that time on. ``forming`` is the base bar still
    open, which then counts as the newest base bar. Costs O(limit * factor), however long the
    history: only the needed tail is aggregated."""
    if limit < 1:
        raise ValueError("limit must be at least 1")
    width = base_width * factor
    earliest = 0 if since is None else since // width * width
    # Base bars are contiguous from time zero, so a bar's index is its start / its width.
    first = max(len(bars) - (limit + 1) * factor, earliest // base_width)
    tail = list(bars[first:])
    if forming is not None and forming.start >= earliest:
        tail.append(forming)
    merged = aggregate_bars(tail, base_width, factor)
    if merged and tail[0].start % width != 0:
        merged = merged[1:]  # Its earlier base bars were cut off by the slice.
    return merged[-limit:]


def aggregate_bars(bars: Sequence[Bar], base_width: int, factor: int) -> list[Bar]:
    """Merges consecutive base bars into bars ``factor`` times wider, aligned to multiples of
    the wider interval. The last group may be partial (the bar still forming)."""
    if factor < 1:
        raise ValueError("aggregation factor must be at least 1")
    if factor == 1 or not bars:
        return list(bars)
    width = base_width * factor
    merged: list[Bar] = []
    group: list[Bar] = []
    for bar in bars:
        if group and bar.start // width != group[0].start // width:
            merged.append(_merge(group, width))
            group = []
        group.append(bar)
    if group:
        merged.append(_merge(group, width))
    return merged


def _merge(group: Sequence[Bar], width: int) -> Bar:
    start = group[0].start // width * width
    return Bar(
        instrument=group[0].instrument,
        start=start,
        end=group[-1].end,
        open=group[0].open,
        high=max(bar.high for bar in group),
        low=min(bar.low for bar in group),
        close=group[-1].close,
        volume=sum(bar.volume for bar in group),
        trade_count=sum(bar.trade_count for bar in group),
        notional=sum(bar.notional for bar in group),
    )
