"""External inputs: events applied from outside, their record, and replaying a run from it."""

from __future__ import annotations

import contextlib
import dataclasses
import itertools
import math
from collections.abc import Callable
from typing import Any

import pytest

from udeshi_markets import OrderType, Side
from udeshi_markets.agents import PopulationConfig, market_simulation
from udeshi_markets.simulation import (
    ENVIRONMENT_ID,
    MINUTE,
    SECOND,
    EnvironmentConfig,
    ExternalEvent,
    ExternalJumpError,
    InstrumentConfig,
    LiquidityEvent,
    MarketEnvironment,
    News,
    NewsEvent,
    OrderIntent,
    PairConfig,
    Participant,
    ScriptedOrder,
    ScriptedParticipant,
    ShockEvent,
    Simulation,
    SimulationConfig,
    SimulationContext,
    SimulationState,
    SimulationStateError,
    VolatilityEvent,
    deterministic_log,
    kernel,
    replay,
)

TWO = (InstrumentConfig("AAA", 100.0), InstrumentConfig("BBB", 50.0))
QUIET = EnvironmentConfig(
    volatility=0.0, news_per_hour=0.0, shocks_per_hour=0.0, liquidity_shocks_per_hour=0.0
)
USER = 1_000_000


def market(seed: int = 9, duration: int = 5 * MINUTE) -> Simulation:
    return market_simulation(
        SimulationConfig(duration_ns=duration, seed=seed),
        PopulationConfig(),
        EnvironmentConfig(pairs=(PairConfig("ACME", "NOVA"),), news_per_hour=60.0),
        extra=lambda: [Participant(USER, "user")],
    )


def quiet(env: EnvironmentConfig = QUIET, *participants: Participant) -> Simulation:
    simulation = Simulation(
        SimulationConfig(instruments=TWO, duration_ns=10 * MINUTE, seed=4),
        lambda: participants,
        environment=lambda: MarketEnvironment(env),
    )
    simulation.start()
    return simulation


def environment_of(simulation: Simulation) -> MarketEnvironment:
    assert simulation.environment is not None
    return simulation.environment


def interfere(simulation: Simulation) -> None:
    """Every kind of input, running and paused, between events and among events at one instant."""
    simulation.start()
    simulation.run_until(20 * SECOND)
    simulation.apply_event(NewsEvent(0, 0.03, "AAA wins a contract"))
    # The news woke agents at this very instant: these inputs come before they act.
    bid = simulation.submit_now(USER, OrderIntent(0, Side.BUY, 5, price=9_000))
    simulation.step(1)
    simulation.apply_event(ShockEvent(2, -0.02))
    simulation.pause()
    simulation.cancel_now(USER, 0, bid.order_id)
    simulation.cancel_now(USER, 0, 999_999_999)
    simulation.step(500)
    simulation.apply_event(LiquidityEvent(0, Side.SELL, 200))
    simulation.apply_event(VolatilityEvent(30 * SECOND))
    simulation.resume()
    simulation.run_until(61 * SECOND + 7)
    simulation.submit_now(USER, OrderIntent(1, Side.BUY, 50, order_type=OrderType.MARKET))
    simulation.submit_now(USER, OrderIntent(1, Side.BUY, 0, price=1))  # Rejected, still an input.
    simulation.apply_event(NewsEvent(1, -0.01, "BBB: a follower"))
    simulation.run_until(100 * SECOND)


def replayed(original: Simulation, fresh: Simulation) -> str:
    replay(fresh, original.inputs, events_processed=original.events_processed, time=original.now)
    return fresh.digest


INTERFERED_DIGEST = "e4b3b480e450c54b32a8c2168e83ce6f"


def test_a_run_with_inputs_replays_to_the_same_digest() -> None:
    original = market()
    interfere(original)
    assert [type(item.action).__name__ for item in original.inputs] == [
        "NewsEvent", "OrderArrival", "ShockEvent", "CancelArrival", "CancelArrival",
        "LiquidityEvent", "VolatilityEvent", "OrderArrival", "OrderArrival", "NewsEvent",
    ]  # fmt: skip
    assert replayed(original, market()) == original.digest
    # Pinned, like the golden digests of runs without inputs, for every platform.
    assert original.digest == INTERFERED_DIGEST
    untouched = market()
    untouched.start()
    untouched.run_until(original.now)
    assert untouched.digest != original.digest
    assert untouched.inputs == ()

    # To the very end, whichever way the run got there.
    summary = original.run()
    assert summary.state is SimulationState.COMPLETED
    fresh = market()
    assert replayed(original, fresh) == summary.digest
    assert fresh.state is SimulationState.COMPLETED


def test_the_position_among_events_at_one_instant_matters() -> None:
    """The clock alone could not tell where an input goes: replaying it one event later, at the
    same time, is a different run."""

    def one_event(before: int) -> Simulation:
        script = [ScriptedOrder(SECOND, OrderIntent(0, Side.SELL, 1, price=p)) for p in (101, 102)]
        simulation = quiet(QUIET, ScriptedParticipant(1, script), Participant(USER))
        simulation.run_until(SECOND - 1)
        while simulation.exchange.statistics(0).resting_orders < before:
            simulation.step()
        simulation.submit_now(USER, OrderIntent(0, Side.BUY, 1, order_type=OrderType.MARKET))
        simulation.run_until(SECOND)
        return simulation

    first, second = one_event(1), one_event(2)
    assert first.inputs[0].time == second.inputs[0].time == SECOND
    assert first.inputs[0].events_processed < second.inputs[0].events_processed
    assert first.digest != second.digest


def test_a_log_that_does_not_fit_the_run_is_refused() -> None:
    original = market()
    interfere(original)
    head, *tail = original.inputs
    moved = [dataclasses.replace(head, events_processed=head.events_processed + 1), *tail]
    with pytest.raises(ValueError, match="cannot be at event"):
        replay(market(), moved, events_processed=original.events_processed, time=original.now)
    changed = [dataclasses.replace(head, action=NewsEvent(0, 0.031, "AAA wins a contract")), *tail]
    fresh = market()
    with contextlib.suppress(ValueError):  # It may stop fitting; if not, the digest shows it.
        replay(fresh, changed, events_processed=original.events_processed, time=original.now)
    assert fresh.digest != original.digest


def test_the_record_is_bounded_and_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(kernel, "MAX_RECORDED_INPUTS", 2)
    simulation = quiet()
    for _ in range(2):
        simulation.apply_event(ShockEvent(0, 0.01))
    assert simulation.inputs_complete
    simulation.apply_event(ShockEvent(0, 0.01))  # Still happens.
    assert (len(simulation.inputs), simulation.inputs_complete) == (2, False)
    assert math.isclose(environment_of(simulation).fundamental(0), 100 * math.exp(0.03))
    simulation.reset()
    assert (simulation.inputs, simulation.inputs_complete) == ((), True)


def test_news_moves_the_value_and_reaches_everyone_at_once_even_paused() -> None:
    received: list[tuple[int, News]] = []

    class Reader(Participant):
        def on_news(self, ctx: SimulationContext, news: News) -> None:
            received.append((self.participant_id, news))

    simulation = quiet(QUIET, Reader(2), Reader(1))
    simulation.run_until(3 * SECOND)
    simulation.pause()
    assert simulation.apply_event(NewsEvent(0, deterministic_log(1.05), "up")) is None
    news = News(3 * SECOND, 0, deterministic_log(1.05), "up", external=True)
    assert received == [(1, news), (2, news)]
    assert simulation.recent_news() == [news]
    assert math.isclose(environment_of(simulation).fundamental(0), 105.0)
    assert environment_of(simulation).fundamental(1) == 50.0


def test_a_shock_is_silent() -> None:
    simulation = quiet()
    simulation.apply_event(ShockEvent(0, deterministic_log(0.9)))
    assert math.isclose(environment_of(simulation).fundamental(0), 90.0)
    assert simulation.recent_news() == []


def test_events_leave_the_environments_own_randomness_alone() -> None:
    """Whatever a visitor does, the news, shocks and diffusion the run would have had anyway
    still happen, so the values differ by exactly the visitor's jump."""

    def run(events: list[ExternalEvent]) -> Simulation:
        env = EnvironmentConfig(news_per_hour=120.0, shocks_per_hour=60.0)
        simulation = quiet(env)
        simulation.run_until(MINUTE)
        for event in events:
            simulation.apply_event(event)
        simulation.run_until(8 * MINUTE)
        return simulation

    plain = run([])
    touched = run([ShockEvent(0, 0.05), LiquidityEvent(1, Side.BUY, 10), NewsEvent(1, 0.01, "x")])
    natural = [n for n in touched.recent_news(1_000) if not n.external]
    assert natural == plain.recent_news(1_000) != []
    for instrument, jump in ((0, 0.05), (1, 0.01)):
        ratio = environment_of(touched).fundamental(instrument) / environment_of(plain).fundamental(
            instrument
        )
        assert math.isclose(ratio, math.exp(jump), rel_tol=1e-9)


def test_a_jump_in_a_pair() -> None:
    """A leader takes its follower along; a jump in the follower alone fades with the pair's
    half-life, since only the deviation from the leader can hold it."""
    env = dataclasses.replace(
        QUIET, pairs=(PairConfig("AAA", "BBB", half_life_seconds=60, deviation_volatility=0.0),)
    )
    simulation = quiet(env)
    simulation.apply_event(ShockEvent(0, deterministic_log(1.1)))
    values = environment_of(simulation)
    assert math.isclose(values.fundamental(0), 110.0)
    assert math.isclose(values.fundamental(1), 55.0)
    simulation.apply_event(ShockEvent(1, 0.04))
    assert math.isclose(values.fundamental(1), 55.0 * math.exp(0.04))
    simulation.run_until(MINUTE)
    assert math.isclose(values.fundamental(1), 55.0 * math.exp(0.02), rel_tol=1e-9)
    assert math.isclose(values.fundamental(0), 110.0)


def test_a_liquidity_event_is_the_environments_market_order() -> None:
    script = [ScriptedOrder(0, OrderIntent(0, Side.BUY, 30, price=p)) for p in (9_990, 9_980)]
    simulation = quiet(QUIET, ScriptedParticipant(1, script))
    simulation.run_until(SECOND)
    report = simulation.apply_event(LiquidityEvent(0, Side.SELL, 40))
    assert report is not None
    assert (report.filled_quantity, report.cancelled_quantity) == (40, 0)
    assert simulation.portfolio(ENVIRONMENT_ID).position(0) == -40
    report = simulation.apply_event(LiquidityEvent(0, Side.SELL, 40))
    assert report is not None
    assert (report.filled_quantity, report.cancelled_quantity) == (20, 20)
    assert environment_of(simulation).liquidity_shocks == 2


def test_forced_volatility_lasts_exactly_as_long_as_asked() -> None:
    simulation = quiet(dataclasses.replace(QUIET, calm_seconds=1e9))
    environment = environment_of(simulation)
    assert (environment.volatile, environment.activity) == (False, 1.0)
    simulation.run_until(10 * SECOND)
    simulation.apply_event(VolatilityEvent(20 * SECOND))
    assert (environment.volatile, environment.activity) == (True, 2.0)
    simulation.apply_event(VolatilityEvent(5 * SECOND))  # Ends sooner: nothing to add.
    simulation.run_until(30 * SECOND - 1)
    assert environment.volatile
    simulation.apply_event(VolatilityEvent(10 * SECOND))  # Extends it past the first end.
    simulation.run_until(40 * SECOND - 2)
    assert environment.volatile
    simulation.run_until(40 * SECOND)
    assert not environment.volatile
    simulation.apply_event(VolatilityEvent(60 * MINUTE))  # Beyond the end of the run.
    simulation.run_until(9 * MINUTE)
    assert environment.volatile
    simulation.reset()
    simulation.start()
    assert not environment_of(simulation).volatile


def test_forced_volatility_makes_values_move_more() -> None:
    def spread(force: bool) -> float:
        simulation = quiet(dataclasses.replace(QUIET, volatility=0.02, calm_seconds=1e9))
        if force:
            simulation.apply_event(VolatilityEvent(10 * MINUTE))
        values = []
        for second in range(1, 301):
            simulation.run_until(second * SECOND)
            values.append(deterministic_log(environment_of(simulation).fundamental(0)))
        steps = [b - a for a, b in itertools.pairwise(values)]
        return math.sqrt(sum(s * s for s in steps) / len(steps))

    # The same normal draws, three times as wide.
    assert spread(True) / spread(False) == pytest.approx(3.0, rel=0.01)


def test_jumps_cannot_push_values_out_of_range() -> None:
    env = dataclasses.replace(QUIET, pairs=(PairConfig("AAA", "BBB"),))
    simulation = quiet(env)
    jump = ShockEvent(0, deterministic_log(1.2))
    for _ in range(12):
        simulation.apply_event(jump)
    before = simulation.digest
    with pytest.raises(ExternalJumpError, match="10x"):
        simulation.apply_event(jump)  # 1.2 ** 12 = 8.9; one more would pass 10.
    assert (simulation.digest, len(simulation.inputs)) == (before, 12)  # Nothing happened.
    assert simulation.state is SimulationState.RUNNING
    simulation.apply_event(ShockEvent(0, -0.1))  # Back towards the start is always possible.


@pytest.mark.parametrize(
    ("build", "error"),
    [
        (lambda: NewsEvent(0, 0.0, "nothing"), ValueError),
        (lambda: NewsEvent(0, math.nan, "nan"), ValueError),
        (lambda: NewsEvent(-1, 0.1, "x"), ValueError),
        (lambda: NewsEvent(0, 0.1, b"bytes"), TypeError),  # type: ignore[arg-type]
        (lambda: NewsEvent(0, 0.1, "\ud800"), UnicodeEncodeError),
        (lambda: ShockEvent(0, 1), ValueError),
        (lambda: LiquidityEvent(0, Side.BUY, 0), ValueError),
        (lambda: LiquidityEvent(0, "buy", 1), TypeError),  # type: ignore[arg-type]
        (lambda: VolatilityEvent(0), ValueError),
        (lambda: VolatilityEvent(1.5), TypeError),  # type: ignore[arg-type]
    ],
)
def test_events_are_validated(build: Callable[[], Any], error: type[Exception]) -> None:
    with pytest.raises(error):
        build()


def test_events_need_an_active_market() -> None:
    event = ShockEvent(0, 0.01)
    bare = Simulation(SimulationConfig(instruments=TWO))
    bare.start()
    with pytest.raises(SimulationStateError, match="no market environment"):
        bare.apply_event(event)

    simulation = Simulation(
        SimulationConfig(instruments=TWO), environment=lambda: MarketEnvironment(QUIET)
    )
    with pytest.raises(SimulationStateError, match="while created"):
        simulation.apply_event(event)
    simulation.start()
    with pytest.raises(ValueError, match="instrument 2"):
        simulation.apply_event(ShockEvent(2, 0.01))
    with pytest.raises(TypeError, match="ExternalEvent"):
        simulation.apply_event("news")  # type: ignore[arg-type]
    simulation.stop()
    with pytest.raises(SimulationStateError, match="while stopped"):
        simulation.apply_event(event)
    assert simulation.inputs == ()


def test_no_callback_can_apply_an_event() -> None:
    class Meddler(Participant):
        def on_news(self, ctx: SimulationContext, news: News) -> None:
            simulation.apply_event(ShockEvent(0, 0.01))

    simulation = quiet(QUIET, Meddler(1))
    with pytest.raises(SimulationStateError, match="inside a participant callback"):
        simulation.apply_event(NewsEvent(0, 0.01, "x"))
    assert simulation.state is SimulationState.FAILED
