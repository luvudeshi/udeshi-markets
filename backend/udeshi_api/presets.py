"""Ready-made markets that behave visibly differently.

The numbers in ``summary`` and ``watch`` are measured with ``tools/preset_report.py`` (ten
seeds, ten simulated minutes each after a two-minute warm-up). Run it again after changing a
preset, a strategy or the environment. docs/simulation-engine.md has the full table.
"""

from __future__ import annotations

from udeshi_api.schemas import AgentsIn, MarketIn, PresetOut, SimulationCreate

WARMUP_SECONDS = 120
"""The market opens where the measured ten minutes begin."""

_LIQUID_AGENTS = AgentsIn(
    random_traders=20,
    market_makers=15,
    momentum_traders=5,
    fundamental_traders=5,
    pairs_traders=1,
)

PRESETS: tuple[PresetOut, ...] = (
    PresetOut(
        id="liquid",
        name="Liquid market",
        summary="Fifteen market makers and twenty random traders keep both sides of every "
        "book quoted, about 7 bps apart, with some 13 trades a simulated second.",
        watch="The book refilling after each trade. Then publish +3% news: the price takes one to "
        "two simulated minutes to absorb it, and tends to overshoot.",
        request=SimulationCreate(speed=10, warmup_seconds=WARMUP_SECONDS, agents=_LIQUID_AGENTS),
    ),
    PresetOut(
        id="news",
        name="News day",
        summary="An announcement about twice a simulated minute, each worth 2% of a market's "
        "hidden value on average.",
        watch="Fundamental traders chasing each headline: they profited in all ten measured runs, "
        "and the market makers they traded against lost. Prices range 7.9% in ten minutes, against "
        "2.9% in the liquid market.",
        request=SimulationCreate(
            speed=10,
            warmup_seconds=WARMUP_SECONDS,
            agents=_LIQUID_AGENTS.model_copy(update={"fundamental_traders": 10}),
            market=MarketIn(news_per_hour=30, news_impact=0.02, shocks_per_hour=0),
        ),
    ),
    PresetOut(
        id="thin",
        name="Thin market",
        summary="Only 26 agents. A typical side of the book has 3 price levels and about 30 "
        "shares.",
        watch="One side of a book is empty 13% of the time, and a market order for 200 shares "
        "usually takes everything on its side.",
        request=SimulationCreate(speed=10, warmup_seconds=WARMUP_SECONDS, agents=AgentsIn()),
    ),
    PresetOut(
        id="bubble",
        name="Momentum bubble",
        summary="Forty momentum traders, and nobody with any idea of what a market is worth.",
        watch="Prices drift about 8% from the hidden value on average, against 0.4% in the liquid "
        "market. Trend followers made money in all ten measured runs; everyone else paid.",
        request=SimulationCreate(
            speed=10,
            warmup_seconds=WARMUP_SECONDS,
            agents=AgentsIn(
                random_traders=20,
                market_makers=10,
                momentum_traders=40,
                fundamental_traders=0,
                pairs_traders=0,
            ),
            market=MarketIn(volatility=0.01),
        ),
    ),
    PresetOut(
        id="stress",
        name="Liquidity stress",
        summary="Three market makers face values that move three times as fast, and a forced "
        "200-share order about twice a simulated minute.",
        watch="Forced orders sweeping the book: one side is empty a third of the time, and the "
        "spread is about 40% wider than in the liquid market.",
        request=SimulationCreate(
            speed=10,
            warmup_seconds=WARMUP_SECONDS,
            agents=AgentsIn(
                random_traders=25,
                market_makers=3,
                momentum_traders=15,
                fundamental_traders=5,
                pairs_traders=1,
            ),
            market=MarketIn(volatility=0.06, liquidity_shocks_per_hour=120),
        ),
    ),
)
"""In the order a picker should show them; the first is the default quick start."""
