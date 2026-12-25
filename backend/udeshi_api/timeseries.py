"""The course of a live run as the API shows it: a ``Timeline``'s points, rounded for display."""

from __future__ import annotations

from collections.abc import Sequence
from typing import cast

from udeshi_api.experiment_schemas import MarketSeriesOut, StrategySeriesOut, TimeseriesOut
from udeshi_api.schemas import StrategyName
from udeshi_api.serialization import PriceFormat
from udeshi_markets.analytics import TimelineView
from udeshi_markets.simulation import to_seconds


def timeseries_out(
    view: TimelineView, run: int, markets: Sequence[tuple[str, PriceFormat]]
) -> TimeseriesOut:
    """``markets`` names the view's markets, in its order, with their price formats."""
    return TimeseriesOut(
        run=run,
        interval_seconds=to_seconds(view.interval_ns),
        kept_seconds=None if view.kept_until is None else to_seconds(view.kept_until),
        times=[to_seconds(time) for time in view.times],
        markets=[
            MarketSeriesOut(
                symbol=symbol,
                mid=_rounded(curve.mid, fmt.places + 1),  # A midprice can end on half a tick.
                fundamental=_rounded(curve.fundamental, fmt.places + 2),
                premium_percent=_rounded(curve.premium_percent, 4),
                spread_bps=_rounded(curve.spread_bps, 3),
                bid_depth=[round(depth, 1) for depth in curve.bid_depth],
                ask_depth=[round(depth, 1) for depth in curve.ask_depth],
                imbalance=_rounded(curve.imbalance, 4),
                volatility_per_hour=_rounded(curve.volatility_per_hour, 6),
            )
            for (symbol, fmt), curve in zip(markets, view.markets, strict=True)
        ],
        strategies=[
            StrategySeriesOut(
                strategy=cast(StrategyName, group.name),
                agents=group.participants,
                average_pnl=[round(value, 2) for value in group.average],
                total_pnl=[round(value, 2) for value in group.total],
            )
            for group in view.groups
        ],
    )


def _rounded(values: Sequence[float | None], places: int) -> list[float | None]:
    return [None if value is None else round(value, places) for value in values]
