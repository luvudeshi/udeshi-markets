"""Events a visitor causes in a live market: news, hidden shocks, forced orders, volatility.

The kernel applies each one immediately at the current simulated time (also while paused),
digests it and records it for replay (``udeshi_markets.simulation.inputs``). This module turns
requests into the kernel's events and keeps the list the API shows.
"""

from __future__ import annotations

from collections.abc import Sequence

from fastapi import status

from udeshi_api.errors import ApiError
from udeshi_api.schemas import (
    EventIn,
    EventOut,
    InputOut,
    LiquidityEventIn,
    NewsEventIn,
    ShockEventIn,
)
from udeshi_api.serialization import Fields, PriceFormat, side_name
from udeshi_markets import OrderType, SelfTradePrevention, Side, TimeInForce
from udeshi_markets.simulation import (
    CancelArrival,
    ExternalEvent,
    ExternalJumpError,
    LiquidityEvent,
    MarketEnvironment,
    NewsEvent,
    OrderArrival,
    RecordedInput,
    ShockEvent,
    Simulation,
    SimulationObserver,
    SimulationState,
    SimulationStateError,
    VolatilityEvent,
    deterministic_log,
    news_headline,
    seconds,
    to_seconds,
)

MAX_VISITOR_EVENTS = 200
"""Most events visitors can cause in one run (a reset starts the count again)."""

_ACTIVE = frozenset({SimulationState.RUNNING, SimulationState.PAUSED})


class VisitorEvents(SimulationObserver):
    """The events visitors caused in the current run of one simulation."""

    def __init__(self, simulation: Simulation, formats: Sequence[PriceFormat]) -> None:
        self._simulation = simulation
        self._formats = tuple(formats)
        self._events: list[EventOut] = []
        self._published = 0
        simulation.add_observer(self)  # The kernel calls on_reset when it is reset.

    def on_reset(self) -> None:
        self._events.clear()
        self._published = 0

    def all(self) -> list[EventOut]:
        """Every event so far, oldest first."""
        return list(self._events)

    def drain(self) -> list[EventOut]:
        """Events since the previous call (for the live stream)."""
        new = self._events[self._published :]
        self._published = len(self._events)
        return new

    def apply(self, body: EventIn, instrument: int) -> EventOut:
        """Applies the event. ``instrument`` is the one it names (ignored for volatility)."""
        simulation = self._simulation
        environment = simulation.environment
        if environment is None:
            raise _conflict(
                "no_environment",
                "events need a market: create the simulation with agents or a market",
            )
        if simulation.state not in _ACTIVE:
            raise SimulationStateError(
                f"cannot cause an event while {simulation.state.value}: start the simulation first"
            )
        if len(self._events) >= MAX_VISITOR_EVENTS:
            raise _conflict(
                "too_many_events", f"at most {MAX_VISITOR_EVENTS} events in one simulation"
            )
        try:
            if isinstance(body, LiquidityEventIn):
                side = Side.BUY if body.side == "buy" else Side.SELL
                description = self._force_order(instrument, side, body.quantity)
            else:
                event, description = self._market_event(body, instrument, environment)
                simulation.apply_event(event)
        except ExternalJumpError as error:
            raise _conflict("change_too_large", str(error)) from error
        out = EventOut(
            id=len(self._events) + 1,
            type=body.type,
            time_seconds=to_seconds(simulation.now),
            symbol=getattr(body, "symbol", None),
            description=description,
        )
        self._events.append(out)
        return out

    def _market_event(
        self, body: EventIn, instrument: int, environment: MarketEnvironment
    ) -> tuple[ExternalEvent, str]:
        if isinstance(body, NewsEventIn | ShockEventIn):
            # The library's own logarithm: the same impact, and so digest, on every platform.
            impact = deterministic_log(1.0 + body.change_percent / 100.0)
            moved = f"{body.symbol}'s fundamental value moved {body.change_percent:+g}%"
            leader = environment.follows(instrument)
            if leader is not None:
                moved += f"; it tracks {self._simulation.config.symbols[leader]}, so this fades"
            if isinstance(body, NewsEventIn):
                headline = body.headline or news_headline(body.symbol, impact)
                return NewsEvent(instrument, impact, headline), f"{headline}: {moved}"
            return ShockEvent(instrument, impact), f"Unannounced: {moved}"
        assert not isinstance(body, LiquidityEventIn)
        config = environment.config
        return VolatilityEvent(seconds(body.seconds)), (
            f"High volatility for {body.seconds:g} s: fundamental values move "
            f"{config.volatile_multiplier:g}x as much and agents act "
            f"{config.volatile_activity:g}x as often"
        )

    def _force_order(self, instrument: int, side: Side, quantity: int) -> str:
        simulation = self._simulation
        portfolio = simulation.portfolio(simulation.environment.participant_id)  # type: ignore[union-attr]
        before = portfolio.details(instrument)
        report = simulation.apply_event(LiquidityEvent(instrument, side, quantity))
        assert report is not None  # Every forced order has one.
        after = portfolio.details(instrument)
        symbol = simulation.config.symbols[instrument]
        text = f"Forced {'purchase' if side is Side.BUY else 'sale'} of {quantity} {symbol}"
        filled = report.filled_quantity
        if not filled:
            return f"{text}: nothing was {'offered' if side is Side.BUY else 'bid for'}"
        notional = (
            after.buy_notional - before.buy_notional
            if side is Side.BUY
            else after.sell_notional - before.sell_notional
        )
        fmt = self._formats[instrument]
        average = round(float(notional / filled), fmt.places + 2)
        return f"{text}: {filled} filled at {average:.{fmt.places + 2}f} on average"


def _conflict(code: str, message: str) -> ApiError:
    return ApiError(status.HTTP_409_CONFLICT, code, message)


# ---- The input log -----------------------------------------------------------------------------

_TIME_IN_FORCE = {TimeInForce.GOOD_TILL_CANCEL: "gtc", TimeInForce.IMMEDIATE_OR_CANCEL: "ioc"}
_STP = {
    SelfTradePrevention.ALLOW: "allow",
    SelfTradePrevention.CANCEL_RESTING: "cancel_resting",
    SelfTradePrevention.CANCEL_INCOMING: "cancel_incoming",
}


def input_out(item: RecordedInput, symbols: Sequence[str]) -> InputOut:
    """One recorded input. ``replay.py`` reads it back."""
    action = item.action
    fields: dict[str, object] = {"time_ns": item.time, "events_processed": item.events_processed}
    if isinstance(action, OrderArrival):
        intent = action.intent
        limit = intent.order_type is OrderType.LIMIT
        fields.update(
            type="order",
            symbol=symbols[intent.instrument],
            side=side_name(intent.side),
            quantity=intent.quantity,
            order_type="limit" if limit else "market",
            price_ticks=intent.price if limit else None,
            time_in_force=_TIME_IN_FORCE[intent.time_in_force],
            self_trade_prevention=_STP[intent.self_trade_prevention],
        )
    elif isinstance(action, CancelArrival):
        fields.update(type="cancel", symbol=symbols[action.instrument], order_id=action.order_id)
    elif isinstance(action, VolatilityEvent):
        fields.update(type="volatility", duration_ns=action.duration_ns)
    elif isinstance(action, LiquidityEvent):
        fields.update(
            type="liquidity",
            symbol=symbols[action.instrument],
            side=side_name(action.side),
            quantity=action.quantity,
        )
    else:
        fields.update(symbol=symbols[action.instrument], impact=action.impact)
        if isinstance(action, NewsEvent):
            fields.update(type="news", headline=action.headline)
        else:
            fields.update(type="shock")
    return InputOut.model_validate(fields)


def event_fields(event: EventOut) -> Fields:
    """An event as the stream sends it. ``type`` names the message there, so the event's own
    type goes under ``kind``."""
    fields = event.model_dump()
    return {"kind": fields.pop("type"), **fields}
