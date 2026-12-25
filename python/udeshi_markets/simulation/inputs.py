"""External inputs: what someone outside the simulation did to it, recorded so it can be replayed.

A run is a pure function of its configuration, its participants and its external inputs. The
first two are configuration; this module covers the third. An input is an order or cancel
processed immediately (``Simulation.submit_now`` and ``cancel_now``) or an external event applied
to the market (``Simulation.apply_event``). Each one is recorded with its exact position in the
run: how many queued events had been processed, and the simulated time. ``replay`` drives a fresh
simulation to each position and applies the input there, which reproduces the run's digest.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from udeshi_markets._engine import MAX_ORDER_QUANTITY, Side
from udeshi_markets.simulation.events import (
    INT64_MAX,
    UINT32_MAX,
    CancelArrival,
    OrderArrival,
    require_int,
)

if TYPE_CHECKING:
    from udeshi_markets.simulation.kernel import Simulation

MAX_RECORDED_INPUTS = 5_000
"""Inputs kept per run. Later ones still happen (and are digested), but the record is then
incomplete: ``Simulation.inputs_complete`` turns False and the run cannot be replayed."""


def _require_jump(impact: object) -> None:
    if not (isinstance(impact, float) and math.isfinite(impact) and impact != 0.0):
        raise ValueError("impact must be a finite, non-zero float")


@dataclass(frozen=True, slots=True)
class NewsEvent:
    """Moves an instrument's log fundamental value by ``impact`` and announces it to everyone."""

    instrument: int
    impact: float
    headline: str

    def __post_init__(self) -> None:
        require_int("instrument", self.instrument, 0, UINT32_MAX)
        _require_jump(self.impact)
        if not isinstance(self.headline, str):
            raise TypeError("headline must be a str")
        self.headline.encode()


@dataclass(frozen=True, slots=True)
class ShockEvent:
    """Moves an instrument's log fundamental value by ``impact`` without telling anyone."""

    instrument: int
    impact: float

    def __post_init__(self) -> None:
        require_int("instrument", self.instrument, 0, UINT32_MAX)
        _require_jump(self.impact)


@dataclass(frozen=True, slots=True)
class LiquidityEvent:
    """A forced market order sent by the environment."""

    instrument: int
    side: Side
    quantity: int

    def __post_init__(self) -> None:
        require_int("instrument", self.instrument, 0, UINT32_MAX)
        require_int("quantity", self.quantity, 1, MAX_ORDER_QUANTITY)
        if not isinstance(self.side, Side):
            raise TypeError(f"side must be a Side, not {type(self.side).__name__}")


@dataclass(frozen=True, slots=True)
class VolatilityEvent:
    """Holds the market in its volatile regime for ``duration_ns``."""

    duration_ns: int

    def __post_init__(self) -> None:
        require_int("duration_ns", self.duration_ns, 1, INT64_MAX)


ExternalEvent = NewsEvent | ShockEvent | LiquidityEvent | VolatilityEvent


@dataclass(frozen=True, slots=True)
class RecordedInput:
    """One external input and its position: it happened at ``time``, after exactly
    ``events_processed`` queued events (and after every earlier input)."""

    time: int
    events_processed: int
    action: OrderArrival | CancelArrival | ExternalEvent


def replay(
    simulation: Simulation, inputs: Iterable[RecordedInput], *, events_processed: int, time: int
) -> None:
    """Starts ``simulation`` (freshly built from the original's configuration), applies
    ``inputs`` at their recorded positions and advances to the position given: normally where the
    original run is now. Raises ValueError if the inputs do not fit this run."""
    simulation.start()
    for item in inputs:
        _advance(simulation, item.events_processed, item.time)
        action = item.action
        if isinstance(action, OrderArrival):
            simulation.submit_now(action.participant_id, action.intent)
        elif isinstance(action, CancelArrival):
            simulation.cancel_now(action.participant_id, action.instrument, action.order_id)
        else:
            simulation.apply_event(action)
    _advance(simulation, events_processed, time)


def _advance(simulation: Simulation, events_processed: int, time: int) -> None:
    """Counting events, not only reading the clock, puts an input at the right place among
    several events at the same instant."""
    remaining = events_processed - simulation.events_processed
    if remaining > 0:
        simulation.step(remaining)
    if simulation.now < time:  # The clock moved on without an event (a runner tick).
        simulation.run_until(time)
    if (simulation.events_processed, simulation.now) != (events_processed, time):
        raise ValueError(
            f"the run cannot be at event {events_processed}, time {time}: it is at event "
            f"{simulation.events_processed}, time {simulation.now}"
        )
