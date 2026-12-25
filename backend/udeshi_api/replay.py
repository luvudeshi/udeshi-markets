"""Reproducing a live run from its input log.

``GET /api/simulations/{id}/inputs`` gives a run's configuration, every external input with its
exact position, and the digest so far. This module rebuilds the simulation from that alone and
checks that it reaches the same digest:

    curl -s localhost:8000/api/simulations/ID/inputs | uv run python -m udeshi_api.replay
"""

from __future__ import annotations

import sys

from pydantic import ValidationError

from udeshi_api.configs import market_configs, simulation_config
from udeshi_api.manual import MANUAL_TRADER_ID
from udeshi_api.schemas import InputOut, InputsOut, MarketIn, SimulationCreate
from udeshi_api.sessions import LiveSession
from udeshi_api.settings import Settings
from udeshi_markets import OrderType, SelfTradePrevention, Side, TimeInForce
from udeshi_markets.simulation import (
    CancelArrival,
    LiquidityEvent,
    NewsEvent,
    OrderArrival,
    OrderIntent,
    RecordedInput,
    ShockEvent,
    VolatilityEvent,
    replay,
)

_SIDES = {"buy": Side.BUY, "sell": Side.SELL}
_TIME_IN_FORCE = {"gtc": TimeInForce.GOOD_TILL_CANCEL, "ioc": TimeInForce.IMMEDIATE_OR_CANCEL}
_STP = {
    "allow": SelfTradePrevention.ALLOW,
    "cancel_resting": SelfTradePrevention.CANCEL_RESTING,
    "cancel_incoming": SelfTradePrevention.CANCEL_INCOMING,
}


def offline_session(request: SimulationCreate, settings: Settings | None = None) -> LiveSession:
    """The session the API would create for ``request``, to be driven directly: nothing paces
    it and no event loop is needed."""
    settings = settings or Settings()
    config = simulation_config(request, settings)
    population, environment = (
        (None, None)
        if request.agents is None and request.market is None
        else market_configs(request.agents, request.market or MarketIn(), set(config.symbols))
    )
    return LiveSession(
        "offline",
        config,
        request.speed,
        settings,
        population=population,
        environment=environment,
    )


def recorded_input(item: InputOut, symbols: tuple[str, ...]) -> RecordedInput:
    """The inverse of ``events.input_out``."""
    instrument = 0 if item.symbol is None else symbols.index(item.symbol)
    action: OrderArrival | CancelArrival | NewsEvent | ShockEvent | LiquidityEvent | VolatilityEvent
    match item:
        case InputOut(type="order", side=str(side), quantity=int(quantity)):
            action = OrderArrival(
                MANUAL_TRADER_ID,
                OrderIntent(
                    instrument,
                    _SIDES[side],
                    quantity,
                    OrderType.LIMIT if item.order_type == "limit" else OrderType.MARKET,
                    item.price_ticks or 0,
                    _TIME_IN_FORCE[item.time_in_force or "gtc"],
                    _STP[item.self_trade_prevention or "allow"],
                ),
            )
        case InputOut(type="cancel", order_id=int(order_id)):
            action = CancelArrival(MANUAL_TRADER_ID, instrument, order_id)
        case InputOut(type="news", impact=float(impact), headline=str(headline)):
            action = NewsEvent(instrument, impact, headline)
        case InputOut(type="shock", impact=float(impact)):
            action = ShockEvent(instrument, impact)
        case InputOut(type="liquidity", side=str(side), quantity=int(quantity)):
            action = LiquidityEvent(instrument, _SIDES[side], quantity)
        case InputOut(type="volatility", duration_ns=int(duration)):
            action = VolatilityEvent(duration)
        case _:
            raise ValueError(f"a {item.type} input lacks some of its fields")
    return RecordedInput(item.time_ns, item.events_processed, action)


def reproduce(log: InputsOut) -> str:
    """Runs the logged simulation again and returns its digest."""
    if not log.complete:
        raise ValueError("the input log is incomplete: this run had more inputs than are recorded")
    if log.state in ("created", "failed"):
        raise ValueError(f"nothing to reproduce: the simulation is {log.state}")
    simulation = offline_session(log.request).simulation
    symbols = simulation.config.symbols
    replay(
        simulation,
        [recorded_input(item, symbols) for item in log.inputs],
        events_processed=log.events_processed,
        time=log.time_ns,
    )
    if log.state == "stopped":
        simulation.stop()
    return simulation.digest


def main() -> int:
    try:
        log = InputsOut.model_validate_json(sys.stdin.read())
    except ValidationError as error:
        print(f"not an input log: {error}")
        return 1
    try:
        digest = reproduce(log)
    except ValueError as error:  # Incomplete, or its inputs do not fit the run.
        print(f"not reproducible: {error}")
        return 1
    same = digest == log.digest
    print(f"recorded  {log.digest}  ({len(log.inputs)} inputs, {log.events_processed} events)")
    print(f"replayed  {digest}  {'identical' if same else 'DIFFERENT'}")
    return 0 if same else 1


if __name__ == "__main__":
    sys.exit(main())
