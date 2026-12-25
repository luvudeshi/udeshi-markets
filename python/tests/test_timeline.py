"""The timeline of a live run: true samples, a bounded number of them, and no effect on the run."""

from __future__ import annotations

import math

import pytest

from udeshi_markets.agents import market_simulation
from udeshi_markets.analytics import MarketObserver, Timeline, run_observed, strategy_of
from udeshi_markets.analytics.observer import InstrumentSample
from udeshi_markets.analytics.stats import log_returns, mean, sample_stdev
from udeshi_markets.simulation import MINUTE, SECOND, Simulation, SimulationConfig


def observed(minutes: int, capacity: int = 512) -> tuple[Simulation, MarketObserver, Timeline]:
    simulation = market_simulation(SimulationConfig(duration_ns=minutes * MINUTE, seed=5))
    timeline = Timeline(simulation, strategy_of, capacity=capacity)
    return simulation, MarketObserver(simulation, sink=timeline), timeline


def test_every_point_is_a_recorded_sample() -> None:
    simulation, observer, timeline = observed(5, capacity=128)
    run_observed(simulation, observer)
    view = timeline.view()
    assert observer.samples == 301  # 0 s to 300 s.
    # Full before the samples 128 and 256: every fourth is left.
    assert view.interval_ns == 4 * SECOND
    assert view.times == [k * SECOND for k in range(0, 301, 4)]
    index = [observer.times.index(time) for time in view.times]
    for i, curve in enumerate(view.markets):
        series = observer.series[i]
        tick = simulation.exchange.instrument(i).tick_size
        mids = [series.mids[k] for k in index]
        assert curve.mid == [None if mid is None else mid * tick for mid in mids]
        assert curve.fundamental == [series.fundamentals[k] for k in index]
        for k, premium in zip(index, curve.premium_percent, strict=True):
            mid, value = series.mids[k], series.fundamentals[k]
            assert (premium is None) == (mid is None)
            if mid is not None and value is not None:
                assert premium == pytest.approx((mid * tick - value) / value * 100)


def test_the_book_is_averaged_over_the_last_minute() -> None:
    simulation, observer, timeline = observed(4, capacity=128)
    run_observed(simulation, observer)
    view = timeline.view()
    for i, curve in enumerate(view.markets):
        series = observer.series[i]
        for point, time in enumerate(view.times):
            k = observer.times.index(time)
            window = range(max(0, k - 59), k + 1)
            quoted = [(series.mids[n], series.spreads[n]) for n in window]
            spreads = [wide / mid * 10_000 for mid, wide in quoted if mid and wide is not None]
            depths = [(series.bid_depth[n], series.ask_depth[n]) for n in window]
            assert curve.spread_bps[point] == (pytest.approx(mean(spreads)) if spreads else None)
            assert curve.bid_depth[point] == pytest.approx(mean([float(b) for b, _ in depths]))
            assert curve.ask_depth[point] == pytest.approx(mean([float(a) for _, a in depths]))
            balance = [(b - a) / (b + a) for b, a in depths if b + a]
            assert curve.imbalance[point] == (pytest.approx(mean(balance)) if balance else None)


def test_volatility_is_the_metrics_definition_over_the_last_minute() -> None:
    simulation, observer, timeline = observed(5, capacity=128)
    run_observed(simulation, observer)
    view = timeline.view()
    assert view.markets[0].volatility_per_hour[0] is None  # Nothing to measure yet.
    checked = 0
    for i, curve in enumerate(view.markets):
        for time, measured in zip(view.times, curve.volatility_per_hour, strict=True):
            k = observer.times.index(time)
            if k < 60:
                continue
            returns = log_returns(observer.series[i].mids[k - 60 : k + 1])
            if len(returns) < 10:
                assert measured is None
                continue
            deviation = sample_stdev(returns)
            assert deviation is not None
            assert measured == pytest.approx(deviation * math.sqrt(3600), rel=1e-9)
            checked += 1
    assert checked > 200


def test_profits_per_strategy_are_the_portfolios_and_add_up_to_zero() -> None:
    simulation, observer, timeline = observed(5)
    run_observed(simulation, observer)
    view = timeline.view()
    marks = simulation.marks()
    for group in view.groups:
        members = [p for p in simulation.participants.values() if strategy_of(p) == group.name]
        assert group.participants == len(members)
        exact = sum(float(simulation.portfolio(p.participant_id).total_pnl(marks)) for p in members)
        assert group.total[-1] == pytest.approx(exact, abs=1e-3)
        assert group.average[-1] == pytest.approx(exact / len(members), abs=1e-3)
    for point in zip(*(group.total for group in view.groups), strict=True):
        assert sum(point) == pytest.approx(0, abs=1e-3)


def test_the_memory_is_bounded_and_the_newest_sample_is_always_there() -> None:
    simulation = market_simulation(SimulationConfig(duration_ns=MINUTE, seed=1))
    timeline = Timeline(simulation, strategy_of, capacity=16)
    equity = [1e6] * len(simulation.participants)
    for k in range(1_000):
        markets = [InstrumentSample(100.0 + k, 2, 5, 5, 1.0, 0.001)] * 5
        timeline.add(k * SECOND, markets, equity)
        assert timeline.points <= 16
        view = timeline.view()
        assert view.times[-1] == k * SECOND
        assert view.times[:-1] == [i * view.interval_ns for i in range(len(view.times) - 1)]
    assert timeline.points >= 8


def test_asking_again_after_the_last_kept_point_gives_the_rest() -> None:
    simulation = market_simulation(SimulationConfig(duration_ns=MINUTE, seed=1))
    timeline = Timeline(simulation, strategy_of, capacity=16)
    equity = [1e6] * len(simulation.participants)
    markets = [InstrumentSample(100.0, 2, 5, 5, 1.0, 0.0)] * 5
    held: list[int] = []
    after: int | None = None
    interval = SECOND
    for k in range(200):
        timeline.add(k * SECOND, markets, equity)
        if k % 3:
            continue
        view = timeline.view([1], after)
        if view.interval_ns != interval:
            view = timeline.view([1])
            held, after, interval = [], None, view.interval_ns
        held = [time for time in held if after is not None and time <= after] + view.times
        after = view.kept_until
        assert held == timeline.view().times
        assert len(view.markets) == 1


def test_watching_changes_nothing() -> None:
    plain = market_simulation(SimulationConfig(duration_ns=2 * MINUTE, seed=5))
    plain.start()
    plain.run_until(2 * MINUTE)
    simulation, observer, _ = observed(2)
    run_observed(simulation, observer)
    assert simulation.digest == plain.digest


def test_a_reset_starts_the_timeline_afresh() -> None:
    simulation, observer, timeline = observed(1)
    run_observed(simulation, observer)
    first = timeline.view()
    simulation.reset()
    assert timeline.points == 0
    assert timeline.view().times == []
    assert timeline.view().kept_until is None
    run_observed(simulation, observer)
    assert timeline.view() == first


@pytest.mark.parametrize("bad", [{"capacity": 0}, {"capacity": 7}, {"window": 1}])
def test_settings_are_checked(bad: dict[str, int]) -> None:
    simulation = market_simulation(SimulationConfig(duration_ns=MINUTE))
    with pytest.raises(ValueError, match="capacity"):
        Timeline(simulation, strategy_of, **bad)
