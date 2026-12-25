"""Bar aggregation and formatting, with data that tells every merged field apart."""

from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel

from udeshi_api.schemas import AgentOut, BarOut, MarketOut, OrderBookOut, TradeOut
from udeshi_api.serialization import PriceFormat, aggregate_bars, bar_out
from udeshi_api.sessions import LiveSession
from udeshi_api.settings import Settings
from udeshi_markets.agents import PopulationConfig, default_environment
from udeshi_markets.simulation import MINUTE, SECOND, Bar, SimulationConfig


def test_merged_bars_take_extremes_and_totals_from_every_member() -> None:
    # The extreme high and low sit in the middle bar, so first/last shortcuts are caught.
    bars = [
        Bar(0, 0, 10, open=5, high=6, low=4, close=5, volume=1, trade_count=1, notional=5),
        Bar(0, 10, 20, open=5, high=9, low=2, close=6, volume=3, trade_count=2, notional=17),
        Bar(0, 20, 30, open=6, high=7, low=5, close=7, volume=2, trade_count=2, notional=13),
    ]
    [merged] = aggregate_bars(bars, 10, 3)
    assert merged == Bar(0, 0, 30, open=5, high=9, low=2, close=7, volume=6, trade_count=5,
                         notional=35)  # fmt: skip
    assert merged.vwap == 35 / 6
    assert bar_out(merged, PriceFormat(0.5)).model_dump() == {
        "start_seconds": 0.0,
        "end_seconds": 3e-8,
        "open": 2.5,
        "high": 4.5,
        "low": 1.0,
        "close": 3.5,
        "volume": 6,
        "trade_count": 5,
        "vwap": 2.917,  # 35 / 6 ticks x 0.5, to one place plus two.
    }


def test_streamed_views_are_exactly_their_models_dumps() -> None:
    """The stream sends plain dicts, the REST endpoints validate the same dicts into models: a
    field that is missing, extra, out of order or of another type would tell the two apart."""
    config = SimulationConfig(duration_ns=3 * MINUTE, seed=4)
    session = LiveSession(
        "parity",
        config,
        1.0,
        Settings(),
        population=PopulationConfig(),
        environment=default_environment(config),
    )
    subscriber = session.hub.subscribe(None)
    session.simulation.start()
    messages: list[dict[str, Any]] = []
    while session.simulation.now < 2 * MINUTE:
        session.runner._advance(session.simulation, session.simulation.now + 5 * SECOND)
        session.publish_changes()
        while not subscriber.queue.empty():
            messages.append(json.loads(subscriber.queue.get_nowait()))
    messages.append(session.snapshot_message(None))

    checked: set[str] = set()

    def check(model: type[BaseModel], payload: dict[str, Any]) -> None:
        checked.add(model.__name__)
        # As JSON text, which also tells 1 from 1.0 and one order of fields from another.
        assert json.dumps(payload) == json.dumps(model.model_validate(payload).model_dump())

    def body(message: dict[str, Any]) -> dict[str, Any]:
        return {key: value for key, value in message.items() if key != "type"}

    for message in messages:
        if message["type"] == "book":
            check(OrderBookOut, body(message))
        elif message["type"] == "market":
            check(MarketOut, body(message))
        for trade in message.get("trades", ()):
            check(TradeOut, trade)
        for bar in message.get("bars", ()):
            check(BarOut, bar)
        for agent in message.get("agents", ()):
            check(AgentOut, agent)
        for market in message.get("markets", ()):  # The snapshot's.
            check(OrderBookOut, market["book"])
            check(MarketOut, market["market"])
            for trade in market["trades"]:
                check(TradeOut, trade)
            for bar in market["bars"]:
                check(BarOut, bar)
    assert checked == {"OrderBookOut", "MarketOut", "TradeOut", "BarOut", "AgentOut"}
    rest = [agent.model_dump() for agent in session.agents()]
    assert rest == session.views.leaderboard_fields()
