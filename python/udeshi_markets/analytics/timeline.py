"""How a live market got where it is: a bounded history of the observer's samples, to draw.

The metrics (metrics.py) say what a run amounts to so far; a ``Timeline`` keeps its course. It
takes every sample the observer measures (each simulated second, by default) and keeps a
regular selection of them: all of them at first and then, each time the ``capacity`` is used up,
every other one, so the points stand twice as far apart from there on. The memory is
therefore the same for a minute and for a day, and there are always between ``capacity`` / 2 and
``capacity`` points once a run has had that many samples.

Every point is one sample as it was measured, never an average of several, so a point says
exactly what the market was at its time. Volatility needs a stretch of time: it is taken over
the ``window`` samples that end at the point, whatever the points' distance.

It only reads what the observer hands it: a run is the same with or without one.
"""

from __future__ import annotations

import math
from array import array
from bisect import bisect_right
from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from udeshi_markets.analytics.observer import BPS, InstrumentSample
from udeshi_markets.analytics.stats import sample_variance
from udeshi_markets.simulation import SECOND, Participant, Simulation

CAPACITY = 512
"""Most points kept: about one per pixel or two of a chart."""
VOLATILITY_WINDOW = 60
"""Samples a point's volatility is measured over."""
MIN_RETURNS = 10
"""Fewer returns than this in the window say too little to call it a volatility."""

NAN = math.nan


@dataclass(frozen=True, slots=True)
class MarketCurve:
    """One instrument's points, None where the book was one-sided (or nothing is defined)."""

    mid: list[float | None]  # Currency.
    fundamental: list[float | None]  # Currency.
    premium_percent: list[float | None]  # The midprice over the fundamental value.
    spread_bps: list[float | None]
    bid_depth: list[int]
    ask_depth: list[int]
    imbalance: list[float | None]  # (bid - ask) / (bid + ask) depth.
    volatility_per_hour: list[float | None]


@dataclass(frozen=True, slots=True)
class GroupCurve:
    """The profit or loss of one group of participants (a strategy), marked to the market."""

    name: str
    participants: int
    average: list[float]  # Per participant.
    total: list[float]


@dataclass(frozen=True, slots=True)
class TimelineView:
    times: list[int]
    interval_ns: int  # Between the points kept.
    kept_until: int | None  # The last point that stays: later ones are only the newest sample.
    markets: list[MarketCurve]
    groups: list[GroupCurve]


class Timeline:
    """An observer's ``sink``."""

    def __init__(
        self,
        simulation: Simulation,
        group: Callable[[Participant], str],
        *,
        interval_ns: int = SECOND,
        capacity: int = CAPACITY,
        window: int = VOLATILITY_WINDOW,
    ) -> None:
        """``interval_ns`` is the observer's, and ``group`` names the group each participant's
        profit is added to."""
        if capacity < 2 or capacity % 2 or window < 2:
            raise ValueError("capacity must be an even number and window at least 2")
        self._simulation = simulation
        self._group = group
        self._interval = interval_ns
        self._capacity = capacity
        self._window = window
        exchange = simulation.exchange
        self._ticks = [exchange.instrument(i).tick_size for i in range(exchange.instrument_count)]
        self.reset()

    def reset(self) -> None:
        names: dict[str, int] = {}
        self._group_of: list[int] = []
        self._initial: list[float] = []
        for participant in self._simulation.participants.values():
            number = names.setdefault(self._group(participant), len(names))
            self._group_of.append(number)
            portfolio = self._simulation.portfolio(participant.participant_id)
            self._initial.append(float(portfolio.initial_cash))
        self._names = list(names)
        self._sizes = [self._group_of.count(number) for number in range(len(names))]
        self._stride = 1  # In samples.
        self._count = 0
        self._times = array("q")
        self._fields = len(InstrumentSample._fields)  # The last holds the volatility.
        self._markets = [[array("d") for _ in range(self._fields)] for _ in self._ticks]
        self._pnl = [array("d") for _ in names]
        self._returns: list[deque[float | None]] = [deque(maxlen=self._window) for _ in self._ticks]
        self._last: tuple[int, list[InstrumentSample], list[float]] | None = None

    @property
    def points(self) -> int:
        return len(self._times)

    @property
    def interval_ns(self) -> int:
        """Simulated time between two kept points."""
        return self._stride * self._interval

    def add(self, now: int, markets: list[InstrumentSample], equity: list[float]) -> None:
        for returns, sample in zip(self._returns, markets, strict=True):
            returns.append(sample.log_return)
        kept = self._count % self._stride == 0  # (Still so with a doubled stride, if full.)
        self._count += 1
        if not kept:
            self._last = (now, markets, equity)  # Only until the next sample.
            return
        self._last = None
        if len(self._times) == self._capacity:
            self._stride *= 2
            self._times = self._times[::2]
            self._markets = [[column[::2] for column in columns] for columns in self._markets]
            self._pnl = [curve[::2] for curve in self._pnl]
        self._times.append(now)
        for columns, values in zip(self._markets, self._rows(markets), strict=True):
            for column, value in zip(columns, values, strict=True):
                column.append(value)
        for curve, value in zip(self._pnl, self._totals(equity), strict=True):
            curve.append(value)

    def _rows(self, markets: list[InstrumentSample]) -> list[list[float]]:
        """Each instrument's numbers as they are kept (NaN: none)."""
        return [
            [
                *(NAN if value is None else float(value) for value in sample[:-1]),
                self._volatility(returns),
            ]
            for sample, returns in zip(markets, self._returns, strict=True)
        ]

    def _volatility(self, window: Sequence[float | None]) -> float:
        """Per hour, of the midprice over the window: the same definition as the metrics'."""
        returns = [value for value in window if value is not None]
        variance = sample_variance(returns) if len(returns) >= MIN_RETURNS else None
        return NAN if variance is None else math.sqrt(variance * 3600 * SECOND / self._interval)

    def _totals(self, equity: list[float]) -> list[float]:
        totals = [0.0] * len(self._names)
        for number, value, initial in zip(self._group_of, equity, self._initial, strict=True):
            totals[number] += value - initial
        return totals

    def view(
        self, instruments: Sequence[int] | None = None, after: int | None = None
    ) -> TimelineView:
        """The points later than ``after`` (all, if None) for ``instruments`` (all, if None),
        oldest first. The newest sample is always the last, even if it will not be kept."""
        start = 0 if after is None else bisect_right(self._times, after)
        times = list(self._times[start:])
        shown = range(len(self._ticks)) if instruments is None else instruments
        columns = [[list(column[start:]) for column in self._markets[i]] for i in shown]
        pnl = [list(curve[start:]) for curve in self._pnl]
        if self._last is not None and (after is None or self._last[0] > after):
            now, markets, equity = self._last
            times.append(now)
            rows = self._rows(markets)
            for instrument, held in zip(shown, columns, strict=True):
                for column, value in zip(held, rows[instrument], strict=True):
                    column.append(value)
            for curve, value in zip(pnl, self._totals(equity), strict=True):
                curve.append(value)
        return TimelineView(
            times=times,
            interval_ns=self.interval_ns,
            kept_until=self._times[-1] if self._times else None,
            markets=[
                _curve(held, self._ticks[instrument])
                for instrument, held in zip(shown, columns, strict=True)
            ],
            groups=[
                GroupCurve(name, size, [value / size for value in curve], curve)
                for name, size, curve in zip(self._names, self._sizes, pnl, strict=True)
            ],
        )


def _curve(columns: list[list[float]], tick: float) -> MarketCurve:
    mids, spreads, bids, asks, fundamentals, volatility = columns
    return MarketCurve(
        mid=[_known(mid * tick) for mid in mids],
        fundamental=[_known(value) for value in fundamentals],
        premium_percent=[
            _known((mid * tick / value - 1) * 100) if value > 0 else None
            for mid, value in zip(mids, fundamentals, strict=True)
        ],
        spread_bps=[
            _known(spread / mid * BPS) if mid > 0 else None
            for spread, mid in zip(spreads, mids, strict=True)
        ],
        bid_depth=[int(depth) for depth in bids],
        ask_depth=[int(depth) for depth in asks],
        imbalance=[
            (bid - ask) / (bid + ask) if bid + ask > 0 else None
            for bid, ask in zip(bids, asks, strict=True)
        ],
        volatility_per_hour=[_known(value) for value in volatility],
    )


def _known(value: float) -> float | None:
    return None if math.isnan(value) else value
