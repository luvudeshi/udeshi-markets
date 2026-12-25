"""How a live market got where it is: a bounded history of the observer's samples, to draw.

The metrics (metrics.py) say what a run amounts to so far; a ``Timeline`` keeps its course. It
takes every sample the observer measures (each simulated second, by default) and keeps a
regular selection of them: all of them at first and then, each time the ``capacity`` is used up,
every other one, so the points stand twice as far apart from there on. The memory is
therefore the same for a minute and for a day, and there are always between ``capacity`` / 2 and
``capacity`` points once a run has had that many samples.

Prices, values and profits are what they were at a point's time. The spread and the depth of a
book jump from one second to the next, and a volatility needs a stretch of time anyway: those are
taken over the ``window`` samples that end at the point (a minute of them, by default), whatever
the points' distance. So thinning out never changes a point that stays.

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
from udeshi_markets.simulation import SECOND, Participant, Simulation

CAPACITY = 512
"""Most points kept: about one per pixel or two of a chart."""
WINDOW = 60
"""Samples a point's spread, depth, imbalance and volatility are taken over."""
MIN_RETURNS = 10
"""Fewer returns than this in the window say too little to call it a volatility."""

NAN = math.nan
COLUMNS = 7  # Of an instrument: what _rows gives.


@dataclass(frozen=True, slots=True)
class MarketCurve:
    """One instrument's points, None where nothing is defined (a midprice needs both sides of the
    book). The last five are over the window up to the point: means, as the metrics define them."""

    mid: list[float | None]  # Currency.
    fundamental: list[float | None]  # Currency.
    premium_percent: list[float | None]  # The midprice over the fundamental value.
    spread_bps: list[float | None]
    bid_depth: list[float]
    ask_depth: list[float]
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


class _Recent:
    """The mean and spread of a quantity over the last ``size`` samples, some of which may not
    have it: its sums, kept up to date in constant time. (Adding and later subtracting a value
    leaves a rounding error of order 1e-16 of it, far below what is ever shown.)"""

    __slots__ = ("_count", "_squares", "_sum", "_values")

    def __init__(self, size: int) -> None:
        self._values: deque[float | None] = deque([None] * size)
        self._count = 0
        self._sum = 0.0
        self._squares = 0.0

    def add(self, value: float | None) -> None:
        self._values.append(value)
        old = self._values.popleft()
        if value is not None:
            self._count += 1
            self._sum += value
            self._squares += value * value
        if old is not None:
            self._count -= 1
            self._sum -= old
            self._squares -= old * old

    @property
    def mean(self) -> float:
        return self._sum / self._count if self._count else NAN

    @property
    def stdev(self) -> float:
        count = self._count
        if count < MIN_RETURNS:
            return NAN
        return math.sqrt(max(0.0, self._squares - self._sum * self._sum / count) / (count - 1))


class _Window:
    """What the last samples of one instrument amount to."""

    __slots__ = ("ask", "bid", "imbalance", "returns", "spread")

    def __init__(self, size: int) -> None:
        self.spread = _Recent(size)
        self.bid = _Recent(size)
        self.ask = _Recent(size)
        self.imbalance = _Recent(size)
        self.returns = _Recent(size)

    def add(self, sample: InstrumentSample) -> None:
        mid, spread, bid, ask, _, log_return = sample
        self.spread.add(None if spread is None or not mid else spread / mid * BPS)
        self.bid.add(bid)
        self.ask.add(ask)
        self.imbalance.add((bid - ask) / (bid + ask) if bid + ask else None)
        self.returns.add(log_return)


class Timeline:
    """An observer's ``sink``."""

    def __init__(
        self,
        simulation: Simulation,
        group: Callable[[Participant], str],
        *,
        interval_ns: int = SECOND,
        capacity: int = CAPACITY,
        window: int = WINDOW,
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
        self._markets = [[array("d") for _ in range(COLUMNS)] for _ in self._ticks]
        self._pnl = [array("d") for _ in names]
        self._recent = [_Window(self._window) for _ in self._ticks]
        self._now: list[InstrumentSample] = []
        self._last: tuple[int, list[float]] | None = None

    @property
    def points(self) -> int:
        return len(self._times)

    @property
    def interval_ns(self) -> int:
        """Simulated time between two kept points."""
        return self._stride * self._interval

    def add(self, now: int, markets: list[InstrumentSample], equity: list[float]) -> None:
        for recent, sample in zip(self._recent, markets, strict=True):
            recent.add(sample)
        self._now = markets
        kept = self._count % self._stride == 0  # (Still so with a doubled stride, if full.)
        self._count += 1
        if not kept:
            self._last = (now, equity)  # Only until the next sample.
            return
        self._last = None
        if len(self._times) == self._capacity:
            self._stride *= 2
            self._times = self._times[::2]
            self._markets = [[column[::2] for column in columns] for columns in self._markets]
            self._pnl = [curve[::2] for curve in self._pnl]
        self._times.append(now)
        for columns, values in zip(self._markets, self._rows(), strict=True):
            for column, value in zip(columns, values, strict=True):
                column.append(value)
        for curve, value in zip(self._pnl, self._totals(equity), strict=True):
            curve.append(value)

    def _rows(self) -> list[list[float]]:
        """Each instrument's numbers now, as they are kept (NaN: none)."""
        return [
            [
                NAN if sample.mid is None else sample.mid * tick,
                NAN if sample.fundamental is None else sample.fundamental,
                recent.spread.mean,
                recent.bid.mean,
                recent.ask.mean,
                recent.imbalance.mean,
                # Per hour: the same definition as the metrics', of this stretch alone.
                recent.returns.stdev * math.sqrt(3600 * SECOND / self._interval),
            ]
            for sample, tick, recent in zip(self._now, self._ticks, self._recent, strict=True)
        ]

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
            now, equity = self._last
            times.append(now)
            rows = self._rows()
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
                MarketCurve(
                    mid=[_known(value) for value in mids],
                    fundamental=[_known(value) for value in values],
                    premium_percent=[
                        _known((mid / value - 1) * 100) if value > 0 else None
                        for mid, value in zip(mids, values, strict=True)
                    ],
                    spread_bps=[_known(value) for value in spreads],
                    bid_depth=bids,
                    ask_depth=asks,
                    imbalance=[_known(value) for value in imbalances],
                    volatility_per_hour=[_known(value) for value in volatilities],
                )
                for mids, values, spreads, bids, asks, imbalances, volatilities in columns
            ],
            groups=[
                GroupCurve(name, size, [value / size for value in curve], curve)
                for name, size, curve in zip(self._names, self._sizes, pnl, strict=True)
            ],
        )


def _known(value: float) -> float | None:
    return None if math.isnan(value) else value
