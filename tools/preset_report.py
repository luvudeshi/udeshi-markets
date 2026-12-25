#!/usr/bin/env python3
"""Measures how each market preset behaves, over several seeds, as a Markdown table.

    uv run python tools/preset_report.py [--seeds 10] [--minutes 10] [--jobs N] [--json PATH]
    uv run python tools/preset_report.py --reaction [--seeds 10]

Every preset runs headless for two simulated minutes (discarded) and then for ``--minutes``,
sampled once per simulated second in every instrument. A cell is the mean over the seeds, with
the smallest and largest seed in brackets. The texts in backend/udeshi_api/presets.py and the
table in docs/simulation-engine.md come from this.

With ``--reaction`` it instead measures what a visitor's event does in the ``liquid`` preset:
each seed runs twice, with and without the event, and the table gives the difference between the
two midprices (median over seeds and instruments) some seconds later. A second table counts the
trades, and measures the range of prices, in and before a minute of high volatility.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import statistics
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ProcessPoolExecutor
from typing import Any

from udeshi_api.participants import strategy_name
from udeshi_api.presets import PRESETS
from udeshi_api.replay import offline_session
from udeshi_markets import Side
from udeshi_markets.simulation import (
    SECOND,
    ExternalEvent,
    LiquidityEvent,
    NewsEvent,
    ShockEvent,
    Simulation,
    VolatilityEvent,
    deterministic_log,
)

WARMUP_SECONDS = 120
REQUESTS = {preset.id: preset.request for preset in PRESETS}

COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("levels", "Levels per side (median)", "{:.0f}"),
    ("shares", "Shares per side (median)", "{:.0f}"),
    ("one_sided", "A side empty, % of samples", "{:.1f}"),
    ("spread_bps", "Spread, bps (median)", "{:.1f}"),
    ("trades_per_second", "Trades per simulated second", "{:.1f}"),
    ("range", "High-low range of the mid, %", "{:.1f}"),
    ("error_bps", "Distance from fundamental, bps (mean)", "{:.0f}"),
    ("news", "News items", "{:.0f}"),
    ("forced", "Forced orders", "{:.0f}"),
    ("pnl_market_maker", "P&L of the market makers", "{:,.0f}"),
    ("pnl_random", "P&L of the random traders", "{:,.0f}"),
    ("pnl_momentum", "P&L of the momentum traders", "{:,.0f}"),
    ("pnl_fundamental", "P&L of the fundamental traders", "{:,.0f}"),
    ("cpu_ms", "CPU per simulated second, ms", "{:.2f}"),
)


def simulation_of(preset: str, seed: int) -> Simulation:
    request = REQUESTS[preset].model_copy(update={"seed": seed})
    simulation = offline_session(request).simulation
    simulation.start()
    return simulation


def measure(job: tuple[str, int, int]) -> dict[str, float]:
    preset, seed, minutes = job
    simulation = simulation_of(preset, seed)
    simulation.run_until(WARMUP_SECONDS * SECOND)
    exchange, environment = simulation.exchange, simulation.environment
    assert environment is not None
    instruments = range(exchange.instrument_count)
    ticks = [exchange.instrument(i).tick_size for i in instruments]
    trades = simulation.summary().trades
    news, forced = environment.news_published, environment.liquidity_shocks
    levels: list[int] = []
    shares: list[int] = []
    spreads: list[float] = []
    errors: list[float] = []
    mids: list[list[float]] = [[] for _ in instruments]
    cpu = 0.0
    seconds = minutes * 60
    for second in range(1, seconds + 1):
        started = time.process_time()
        simulation.run_until((WARMUP_SECONDS + second) * SECOND)
        cpu += time.process_time() - started
        for i in instruments:
            book = exchange.book_snapshot(i, 200)
            for side in (book.bids, book.asks):
                levels.append(len(side))
                shares.append(sum(level.quantity for level in side))
            mid = exchange.midprice(i)
            if mid is None:
                continue
            spreads.append((exchange.spread(i) or 0) / mid * 10_000)
            errors.append(abs(mid * ticks[i] / environment.fundamental(i) - 1.0) * 10_000)
            mids[i].append(mid)
    samples = seconds * len(instruments)
    marks = simulation.marks()
    result = {
        "levels": statistics.median(levels),
        "shares": statistics.median(shares),
        "one_sided": (1.0 - len(spreads) / samples) * 100,
        "spread_bps": statistics.median(spreads),
        "trades_per_second": (simulation.summary().trades - trades) / seconds,
        "range": statistics.fmean((max(m) - min(m)) / m[0] * 100 for m in mids if m),
        "error_bps": statistics.fmean(errors),
        "news": environment.news_published - news,
        "forced": environment.liquidity_shocks - forced,
        "cpu_ms": cpu / seconds * 1_000,
    }
    for pid, participant in simulation.participants.items():
        key = f"pnl_{strategy_name(participant)}"
        result[key] = result.get(key, 0.0) + float(simulation.portfolio(pid).total_pnl(marks))
    return result


def report(seeds: Sequence[int], minutes: int, jobs: int) -> tuple[str, dict[str, Any]]:
    work = [(preset, seed, minutes) for preset in REQUESTS for seed in seeds]
    with ProcessPoolExecutor(jobs) as pool:
        runs = list(pool.map(measure, work))
    by_preset = {
        preset: [run for (name, _, _), run in zip(work, runs, strict=True) if name == preset]
        for preset in REQUESTS
    }
    lines = [
        "| | " + " | ".join(f"`{preset}`" for preset in by_preset) + " |",
        "| --- |" + " ---: |" * len(by_preset),
    ]
    for key, title, form in COLUMNS:
        cells = []
        for results in by_preset.values():
            values = [run[key] for run in results if key in run]
            if not values:
                cells.append("—")
                continue
            mean, low, high = (
                form.format(v) for v in (statistics.fmean(values), min(values), max(values))
            )
            cells.append(f"{mean} [{low}, {high}]")
        lines.append(f"| {title} | " + " | ".join(cells) + " |")
    return "\n".join(lines), {"seeds": list(seeds), "minutes": minutes, "runs": by_preset}


# ---- What an event does ------------------------------------------------------------------------

EVENT_AT = 300  # Simulated seconds.
HORIZONS = (1, 10, 30, 60, 120)
EVENTS: dict[str, Callable[[int], ExternalEvent]] = {
    "News, +3%": lambda i: NewsEvent(i, deterministic_log(1.03), "good news"),
    "Unannounced shock, +3%": lambda i: ShockEvent(i, deterministic_log(1.03)),
    "Forced sale of 200": lambda i: LiquidityEvent(i, Side.SELL, 200),
    "Forced purchase of 200": lambda i: LiquidityEvent(i, Side.BUY, 200),
    "High volatility for 120 s": lambda _: VolatilityEvent(120 * SECOND),
}


def reaction(job: tuple[str, int, int]) -> list[float | None]:
    """The midprice with the event relative to the same run without it, in bps."""
    name, seed, instrument = job
    twins = [simulation_of("liquid", seed) for _ in range(2)]
    for twin in twins:
        twin.run_until(EVENT_AT * SECOND)
    twins[1].apply_event(EVENTS[name](instrument))
    moves: list[float | None] = []
    for horizon in HORIZONS:
        mids = []
        for twin in twins:
            twin.run_until((EVENT_AT + horizon) * SECOND)
            mids.append(twin.exchange.midprice(instrument))
        without, with_event = mids
        moves.append(
            None if without is None or with_event is None else (with_event / without - 1) * 10_000
        )
    return moves


SPELL_SECONDS = 60


def spell(seed: int) -> tuple[tuple[int, float], ...]:
    """Trades in all markets and mean high-low range in percent, over the minute before a
    volatile spell, over the spell, and over the same minute without it."""
    windows = []
    for volatile in (True, False):
        simulation = simulation_of("liquid", seed)
        simulation.run_until(EVENT_AT * SECOND)
        if volatile:
            simulation.apply_event(VolatilityEvent(SPELL_SECONDS * SECOND))
        simulation.run_until((EVENT_AT + SPELL_SECONDS) * SECOND)
        for start in (EVENT_AT - SPELL_SECONDS, EVENT_AT):
            trades, ranges = 0, []
            for i in range(simulation.exchange.instrument_count):
                bars = simulation.recorder.bars(i)[start : start + SPELL_SECONDS]
                trades += sum(bar.trade_count for bar in bars)
                traded = [bar for bar in bars if bar.trade_count]
                low = min(bar.low for bar in traded)
                ranges.append((max(bar.high for bar in traded) / low - 1) * 100)
            windows.append((trades, statistics.fmean(ranges)))
    before, during, _, without = windows
    return before, during, without


def spell_report(seeds: Sequence[int], jobs: int) -> str:
    with ProcessPoolExecutor(jobs) as pool:
        spells = list(pool.map(spell, seeds))
    more = sum(during[0] > before[0] for before, during, _ in spells)
    wider = sum(during[1] > before[1] for before, during, _ in spells)
    names = ("The minute before", "The volatile minute", "The same minute without it")
    lines = ["| | Trades | High-low range, % |", "| --- | ---: | ---: |"]
    for name, column in zip(names, zip(*spells, strict=True), strict=True):
        trades = statistics.median(trades for trades, _ in column)
        lines.append(f"| {name} | {trades:.0f} | {statistics.median(r for _, r in column):.2f} |")
    runs = len(spells)
    return "\n".join([*lines, "", f"More trades than before in {more} of {runs} runs, "
                      f"a wider range in {wider}."])  # fmt: skip


def reaction_report(seeds: Sequence[int], jobs: int) -> str:
    # ACME, QUANT, ORBIT and VECTOR; NOVA follows ACME, so a jump there fades by design.
    work = [(name, seed, i) for name in EVENTS for seed in seeds for i in (0, 2, 3, 4)]
    with ProcessPoolExecutor(jobs) as pool:
        moves = list(pool.map(reaction, work))
    lines = [
        "| Difference in midprice, bps, after | " + " | ".join(f"{h} s" for h in HORIZONS) + " |",
        "| --- |" + " ---: |" * len(HORIZONS),
    ]
    for name in EVENTS:
        rows = [move for (job, _, _), move in zip(work, moves, strict=True) if job == name]
        cells = []
        for column in range(len(HORIZONS)):
            values = [row[column] for row in rows if row[column] is not None]
            size = name.startswith("High")  # No direction: how far apart the paths are.
            measured = [abs(v) if size else v for v in values if v is not None]
            cells.append(f"{statistics.median(measured):.0f}")
        lines.append(f"| {name}{' (absolute)' if size else ''} | " + " | ".join(cells) + " |")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("--seeds", type=int, default=10, help="seeds 1..N")
    parser.add_argument("--minutes", type=int, default=10)
    parser.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) // 2))
    parser.add_argument("--reaction", action="store_true")
    parser.add_argument("--json", type=pathlib.Path)
    args = parser.parse_args()
    seeds = range(1, args.seeds + 1)
    if args.reaction:
        print(reaction_report(seeds, args.jobs))
        print()
        print(spell_report(seeds, args.jobs))
        return
    table, results = report(seeds, args.minutes, args.jobs)
    print(table)
    if args.json is not None:
        args.json.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
