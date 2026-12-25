"""Whole runs pinned to recorded results: the digest (every event and its outcome) and every
analytics figure to the last bit. A performance change must leave them alone; a change that is
meant to alter behaviour must record them again, and say so."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from fractions import Fraction

import pytest

from udeshi_markets.agents import PopulationConfig, default_environment, market_simulation
from udeshi_markets.analytics import MarketObserver, analyze, run_observed
from udeshi_markets.simulation import (
    MILLISECOND,
    MINUTE,
    EnvironmentConfig,
    InstrumentConfig,
    PairConfig,
    SimulationConfig,
)

# News, shocks and regime changes often enough to matter in a few simulated minutes.
EVENTFUL = EnvironmentConfig(
    volatility=0.06,
    news_per_hour=120.0,
    news_impact=0.02,
    shocks_per_hour=60.0,
    shock_impact=0.01,
    liquidity_shocks_per_hour=120.0,
    calm_seconds=30.0,
    volatile_seconds=30.0,
    pairs=(PairConfig("ACME", "NOVA"),),
)


@dataclass(frozen=True)
class Golden:
    config: SimulationConfig
    digest: str
    analytics: str
    population: PopulationConfig = field(default_factory=PopulationConfig)
    environment: EnvironmentConfig | None = None  # None: the default one.


GOLDEN = {
    "default": Golden(
        SimulationConfig(duration_ns=5 * MINUTE),
        "8b5311c834f2f7cb2faef81583dc6e6e",
        "5782670f5bd5aa80de9be6602d97e901",
    ),
    "latency and events": Golden(
        SimulationConfig(duration_ns=4 * MINUTE, seed=9, order_latency_ns=250 * MILLISECOND),
        "4b9c2cf86c2835ff8bbd9bdcdbfb8cbf",
        "a45c5e2b862b79923f73fbdc0455825c",
        environment=EVENTFUL,
    ),
    "uneven ticks, no pair": Golden(
        SimulationConfig(
            instruments=(
                InstrumentConfig("AAA", 0.35, 0.0001),
                InstrumentConfig("BBB", 1200.0, 0.25),
            ),
            duration_ns=4 * MINUTE,
            seed=5,
            initial_cash=12345.6789,
        ),
        "7c85f96b7d3ded310b34e035e60803b7",
        "2bbc14ba3547c5d70b9b0e640c5c2ccb",
        population=PopulationConfig(pairs_traders=0),
    ),
    "busy": Golden(
        SimulationConfig(duration_ns=2 * MINUTE, seed=3),
        "a9498273d7d5c5c91fdb23cb5c78bce7",
        "3a154f0189025a952a8261294bf07ce5",
        population=PopulationConfig(6, 6, 6, 6, 6, order_frequency=4.0),
        environment=EVENTFUL,
    ),
}


@pytest.mark.parametrize("name", GOLDEN)
def test_runs_equal_their_recorded_results(name: str) -> None:
    golden = GOLDEN[name]
    environment = golden.environment or default_environment(golden.config)
    simulation = market_simulation(golden.config, golden.population, environment)
    observer = MarketObserver(simulation)
    run_observed(simulation, observer)
    figures = hashlib.blake2b(repr(analyze(observer)).encode(), digest_size=16).hexdigest()
    assert (simulation.digest, figures) == (golden.digest, golden.analytics)
    for instrument in range(len(golden.config.instruments)):
        assert simulation.mark_float(instrument) == float(simulation.mark(instrument))
    # Shares and cash are conserved exactly (nobody but the participants trades).
    books = [simulation.portfolio(pid) for pid in simulation.participants]
    initial = sum((book.initial_cash for book in books), Fraction(0))
    assert sum((book.cash for book in books), Fraction(0)) == initial
