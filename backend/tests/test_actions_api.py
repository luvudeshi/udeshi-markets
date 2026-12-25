"""Visitor events, the input log, the user's orders, fills and portfolio, and presets."""

from __future__ import annotations

import io
import json
import math
import statistics
from typing import Any

import pytest
from apiclient import (
    FROZEN,
    TWO_MARKETS,
    action,
    create,
    error_code,
    get,
    manager,
    order,
    started_paused,
    wait_until,
)
from fastapi.testclient import TestClient
from wsclient import receive_snapshot, receive_until

from udeshi_api import events, replay
from udeshi_api.main import create_app
from udeshi_api.manual import MANUAL_TRADER_ID
from udeshi_api.presets import PRESETS, WARMUP_SECONDS
from udeshi_api.schemas import InputsOut, SimulationCreate
from udeshi_api.settings import Settings
from udeshi_markets import Side
from udeshi_markets.simulation import ENVIRONMENT_ID, SECOND, OrderIntent, Simulation
from udeshi_markets.simulation import replay as run_again

QUIET = {
    "volatility": 0,
    "news_per_hour": 0,
    "shocks_per_hour": 0,
    "liquidity_shocks_per_hour": 0,
}
NEWS = {"type": "news", "symbol": "ACME", "change_percent": 3}


def cause(client: TestClient, simulation_id: str, **body: Any) -> dict[str, Any]:
    response = client.post(f"/api/simulations/{simulation_id}/events", json=body)
    assert response.status_code == 201, response.text
    payload: dict[str, Any] = response.json()
    return payload


def quiet_market(client: TestClient, **body: Any) -> str:
    """Two markets whose values stand still, paused at time zero, with only the user trading."""
    return started_paused(client, **{**TWO_MARKETS, "market": QUIET, "speed": FROZEN, **body})


# ---- Events ------------------------------------------------------------------------------------


def test_each_event_does_what_it_says(client: TestClient) -> None:
    simulation_id = quiet_market(client, market={**QUIET, "pairs": []})
    order(client, "ACME", side="buy", price=0.99, quantity=30)
    order(client, "ACME", side="buy", price=0.98, quantity=30)
    news = cause(client, simulation_id, **NEWS)
    assert news == {
        "id": 1,
        "type": "news",
        "time_seconds": 0.0,
        "symbol": "ACME",
        "description": "ACME beats expectations: ACME's fundamental value moved +3%",
        "change_percent": 3.0,
        "side": None,
        "quantity": None,
        "filled_quantity": None,
        "average_price": None,
        "seconds": None,
        "price_before": 1.0,
        "reactions": [],
        "activity": None,
    }
    shock = cause(client, simulation_id, type="shock", symbol="NOVA", change_percent=-10)
    assert shock["description"] == "Unannounced: NOVA's fundamental value moved -10%"
    values = {m["symbol"]: m["fundamental_value"] for m in get(client, "/api/markets")}
    assert values == {"ACME": 1.03, "NOVA": 1.8}
    [item] = get(client, "/api/news")  # The shock is not news.
    assert {
        k: item[k] for k in ("symbol", "change_percent", "sentiment", "headline", "source")
    } == {
        "symbol": "ACME",
        "change_percent": 3.0,
        "sentiment": "positive",
        "headline": "ACME beats expectations",
        "source": "visitor",
    }
    sale = cause(client, simulation_id, type="liquidity", symbol="ACME", side="sell", quantity=40)
    assert sale["description"] == "Forced sale of 40 ACME: 40 filled at 0.9875 on average"
    fields = ("side", "quantity", "filled_quantity", "average_price")
    assert [sale[field] for field in fields] == ["sell", 40, 40, 0.9875]
    rest = cause(client, simulation_id, type="liquidity", symbol="ACME", side="sell", quantity=40)
    assert rest["description"] == "Forced sale of 40 ACME: 20 filled at 0.9800 on average"
    none = cause(client, simulation_id, type="liquidity", symbol="ACME", side="buy", quantity=5)
    assert none["description"] == "Forced purchase of 5 ACME: nothing was offered"
    assert [none[field] for field in fields] == ["buy", 5, 0, None]
    calm = cause(client, simulation_id, type="volatility", seconds=60)
    assert (calm["id"], calm["symbol"], calm["seconds"]) == (6, None, 60)
    assert calm["price_before"] is None
    assert calm["description"].startswith("High volatility for 60 s: fundamental values move 3x")
    listed = get(client, f"/api/simulations/{simulation_id}/events")
    assert listed == [news, shock, sale, rest, none, calm]
    # A reset is a new run.
    action(client, simulation_id, "reset")
    assert get(client, f"/api/simulations/{simulation_id}/events") == []


def test_the_markets_own_news_is_marked_as_such(client: TestClient) -> None:
    simulation_id = quiet_market(client, market={**QUIET, "news_per_hour": 360})
    action(client, simulation_id, "step", events=500)
    items = get(client, "/api/news")
    assert len(items) > 3
    assert {item["source"] for item in items} == {"market"}


def test_a_followers_event_says_that_it_fades(client: TestClient) -> None:
    simulation_id = quiet_market(client)  # ACME leads NOVA by default.
    out = cause(client, simulation_id, type="shock", symbol="NOVA", change_percent=5)
    assert out["description"].endswith("moved +5%; it tracks ACME, so this fades")


def test_events_while_running_reach_the_stream_in_order(client: TestClient) -> None:
    simulation_id = create(client, **TWO_MARKETS, market=QUIET, speed=FROZEN)["id"]
    action(client, simulation_id, "start")
    path = f"/api/simulations/{simulation_id}/stream"
    with (
        client.websocket_connect(path) as ws,
        client.websocket_connect(f"{path}?symbols=NOVA") as nova,
    ):
        assert receive_snapshot(ws)["events"] == receive_snapshot(nova)["events"] == []
        event = cause(client, simulation_id, **NEWS, headline="  ACME wins a contract ")
        received = [m for m in receive_until(ws, "news") if m["type"] in ("event", "news")]
        fields = {k: v for k, v in event.items() if k != "type"}
        assert received[0] == {"type": "event", "kind": "news", **fields}
        assert received[1]["headline"] == "ACME wins a contract"
        assert (received[1]["type"], received[1]["source"]) == ("news", "visitor")
        cause(client, simulation_id, type="volatility", seconds=5)
        # A market-wide event reaches everyone; ACME's did not reach a NOVA-only client.
        assert receive_until(nova, "event")[-1]["kind"] == "volatility"
    with client.websocket_connect(path) as late:
        assert [e["kind"] for e in receive_snapshot(late)["events"]] == ["news", "volatility"]
    with client.websocket_connect(f"{path}?symbols=NOVA") as late:
        assert [e["kind"] for e in receive_snapshot(late)["events"]] == ["volatility"]


def test_the_price_is_read_at_fixed_times_after_an_event(client: TestClient) -> None:
    """At exactly those times, although a tick of this market is longer than most of them: as
    in the same run made offline and stopped there. A follower's price, a second event and a
    pause in between change nothing."""
    simulation_id = create(client, agents={}, seed=5, speed=400)["id"]
    path = f"/api/simulations/{simulation_id}"
    action(client, simulation_id, "start")
    first = cause(client, simulation_id, **NEWS)
    action(client, simulation_id, "pause")
    second = cause(client, simulation_id, type="liquidity", symbol="NOVA", side="buy", quantity=90)
    action(client, simulation_id, "resume")
    wait_until(client, simulation_id, lambda s: s["time_seconds"] > second["time_seconds"] + 120.5)
    action(client, simulation_id, "pause")
    log = InputsOut.model_validate(get(client, f"{path}/inputs"))
    twin = replay.offline_session(log.request)
    inputs = [replay.recorded_input(item, twin.config.symbols) for item in log.inputs]
    for index, (event, instrument) in enumerate(((first, 0), (second, 1))):
        listed = get(client, f"{path}/events")[index]
        reactions = listed.pop("reactions")
        assert listed == {k: v for k, v in event.items() if k != "reactions"}
        assert [r["after_seconds"] for r in reactions] == [1, 10, 30, 60, 120]
        for reaction in reactions:
            time = inputs[index].time + reaction["after_seconds"] * SECOND
            past = [item for item in inputs if item.time <= time]
            simulation = replay.offline_session(log.request).simulation
            position = past[-1]
            run_again(simulation, past, events_processed=position.events_processed,
                      time=position.time)  # fmt: skip
            simulation.run_until(time)
            price = round(simulation.mark_float(instrument) * 0.01, 4)
            assert reaction["price"] == price
            change = (price / event["price_before"] - 1) * 100
            assert reaction["change_percent"] == pytest.approx(change, abs=1e-4)
    assert replay.reproduce(log) == log.digest  # Looking changes nothing.


def test_a_volatile_spell_is_compared_with_the_time_before_it(client: TestClient) -> None:
    simulation_id = started_paused(client, instruments=None, agents={}, seed=3, speed=FROZEN)
    action(client, simulation_id, "step", events=3_000)
    spell = cause(client, simulation_id, type="volatility", seconds=20)
    assert spell["activity"] is None
    events = f"/api/simulations/{simulation_id}/events"
    began = spell["time_seconds"]
    assert began > 20
    while get(client, f"/api/simulations/{simulation_id}")["time_seconds"] < began + 21:
        action(client, simulation_id, "step", events=64)
    [listed] = get(client, events)
    activity = listed["activity"]
    assert (activity["seconds"], listed["reactions"]) == (19, [])  # Whole bars of one second.
    for key, first in (("before", math.floor(began) - 19), ("during", math.ceil(began))):
        trades, ranges = 0, []
        for market in get(client, "/api/markets"):
            history = f"/api/markets/{market['symbol']}/history"
            bars = [
                bar
                for bar in get(client, history, interval_seconds=1, current=False)
                if first <= bar["start_seconds"] < first + 19
            ]
            assert len(bars) == 19
            trades += sum(bar["trade_count"] for bar in bars)
            traded = [bar for bar in bars if bar["trade_count"]]
            low = min(bar["low"] for bar in traded)
            ranges.append((max(bar["high"] for bar in traded) / low - 1) * 100)
        assert activity[f"trades_{key}"] == trades > 0
        assert activity[f"range_percent_{key}"] == pytest.approx(statistics.fmean(ranges), abs=1e-3)
    # Nothing to compare with at the very start, or once the run has ended.
    action(client, simulation_id, "reset")
    action(client, simulation_id, "start")
    action(client, simulation_id, "pause")
    cause(client, simulation_id, type="volatility", seconds=1)
    action(client, simulation_id, "step", events=2_000)
    assert get(client, events)[0]["activity"] is None


def test_an_event_is_sent_again_with_each_reaction(client: TestClient) -> None:
    simulation_id = started_paused(client, instruments=None, agents={}, seed=3, speed=FROZEN)
    with client.websocket_connect(f"/api/simulations/{simulation_id}/stream") as ws:
        receive_snapshot(ws)
        cause(client, simulation_id, **NEWS)
        assert receive_until(ws, "event")[-1]["reactions"] == []
        while not get(client, f"/api/simulations/{simulation_id}/events")[0]["reactions"]:
            action(client, simulation_id, "step", events=64)
        again = receive_until(ws, "event")[-1]
        assert (again["id"], len(again["reactions"])) == (1, 1)


def test_an_event_in_a_warm_up_arrives_with_the_snapshot_that_ends_it() -> None:
    settings = Settings(tick_budget_seconds=0.001)  # A slow warm-up.
    with TestClient(create_app(settings)) as client:
        simulation_id = create(client, agents={}, speed=FROZEN, warmup_seconds=600)["id"]
        with client.websocket_connect(f"/api/simulations/{simulation_id}/stream") as ws:
            receive_snapshot(ws)
            action(client, simulation_id, "start")
            event = cause(client, simulation_id, **NEWS)
            assert event["time_seconds"] < 600
            action(client, simulation_id, "pause")
            *progress, snapshot = receive_until(ws, "snapshot")
            assert {message["type"] for message in progress} <= {"simulation"}
            assert [e["id"] for e in snapshot["events"]] == [event["id"]]


def test_events_without_a_viewer_are_not_streamed_twice(client: TestClient) -> None:
    """What happened before a client connected is in its snapshot, and only there."""
    simulation_id = quiet_market(client)
    cause(client, simulation_id, **NEWS)
    with client.websocket_connect(f"/api/simulations/{simulation_id}/stream") as ws:
        assert [e["id"] for e in receive_snapshot(ws)["events"]] == [1]
        cause(client, simulation_id, **NEWS)
        assert [m["id"] for m in receive_until(ws, "news") if m["type"] == "event"] == [2]


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"type": "earthquake"},
        {**NEWS, "change_percent": 0},
        {**NEWS, "change_percent": 1e-20},  # Not zero, but 1 + 1e-22 is 1.
        {"type": "shock", "symbol": "ACME", "change_percent": -0.009},
        {**NEWS, "change_percent": 20.5},
        {**NEWS, "change_percent": -21},
        {**NEWS, "headline": "x" * 121},
        {**NEWS, "headline": "   "},
        {**NEWS, "headline": "two\nlines"},
        {**NEWS, "headline": "\u202eright to left"},
        {**NEWS, "seconds": 3},
        {"type": "shock", "symbol": "ACME", "change_percent": 1, "headline": "silent"},
        {"type": "shock", "symbol": "acme!", "change_percent": 1},
        {"type": "liquidity", "symbol": "ACME", "side": "sell", "quantity": 0},
        {"type": "liquidity", "symbol": "ACME", "quantity": 5},
        {"type": "volatility", "seconds": 0},
        {"type": "volatility", "seconds": 3601},
    ],
)
def test_events_are_validated(client: TestClient, body: dict[str, Any]) -> None:
    simulation_id = quiet_market(client)
    response = client.post(f"/api/simulations/{simulation_id}/events", json=body)
    assert response.status_code == 422, response.text
    assert error_code(response) == "validation_error"
    assert get(client, f"/api/simulations/{simulation_id}/events") == []


def test_when_events_are_refused(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def refused(simulation_id: str, body: dict[str, Any]) -> tuple[int, str]:
        response = client.post(f"/api/simulations/{simulation_id}/events", json=body)
        return response.status_code, error_code(response)

    assert refused("nope", NEWS) == (404, "unknown_simulation")
    assert refused(started_paused(client), NEWS) == (409, "no_environment")
    created = create(client, **TWO_MARKETS, market=QUIET)["id"]
    assert refused(created, NEWS) == (409, "invalid_state")
    simulation_id = quiet_market(client)
    assert refused(simulation_id, {**NEWS, "symbol": "ZZZ"}) == (404, "unknown_symbol")
    monkeypatch.setattr(events, "MAX_VISITOR_EVENTS", 14)
    for _ in range(12):
        cause(client, simulation_id, **{**NEWS, "change_percent": 20})
    assert refused(simulation_id, {**NEWS, "change_percent": 20}) == (409, "change_too_large")
    for _ in range(2):  # The refused one did not count.
        cause(client, simulation_id, type="volatility", seconds=1)
    assert refused(simulation_id, NEWS) == (409, "too_many_events")
    action(client, simulation_id, "stop")
    assert refused(simulation_id, NEWS) == (409, "invalid_state")


def test_extreme_events_do_not_break_a_market_of_agents(client: TestClient) -> None:
    """Values tenfold away from where they started, with agents trading on them."""
    simulation_id = started_paused(
        client,
        instruments=[
            {"symbol": "ACME", "reference_price": 0.05},
            {"symbol": "NOVA", "reference_price": 90_000},
        ],
        agents={},
        speed=FROZEN,
    )
    for symbol, change in (("ACME", -20), ("NOVA", 20)):
        for _ in range(9):
            cause(client, simulation_id, type="news", symbol=symbol, change_percent=change)
            action(client, simulation_id, "step", events=200)
    cause(client, simulation_id, type="liquidity", symbol="ACME", side="sell", quantity=1_000_000)
    body = action(client, simulation_id, "step", events=20_000)
    assert (body["state"], body["error"]) == ("paused", None)


# ---- The input log -----------------------------------------------------------------------------


def test_the_input_log_reproduces_the_run(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """From the JSON alone: the configuration, orders, cancels and events, applied while the
    live runner was pacing the market and while it was paused."""
    simulation_id = create(client, agents={}, seed=21, speed=200, order_latency_ms=3)["id"]
    path = f"/api/simulations/{simulation_id}/inputs"
    action(client, simulation_id, "start")
    resting = order(client, "ACME", side="buy", price=90, quantity=5)
    cause(client, simulation_id, **NEWS)
    cause(client, simulation_id, type="liquidity", symbol="NOVA", side="buy", quantity=80)
    order(client, "QUANT", side="sell", type="market", quantity=25)
    action(client, simulation_id, "pause")
    action(client, simulation_id, "step", events=700)
    cause(client, simulation_id, type="shock", symbol="ORBIT", change_percent=-4)
    cause(client, simulation_id, type="volatility", seconds=20)
    assert client.delete(f"/api/markets/ACME/orders/{resting['order_id']}").status_code == 200
    order(client, "ACME", side="buy", price=101, quantity=7, time_in_force="ioc",
          self_trade_prevention="cancel_resting")  # fmt: skip
    action(client, simulation_id, "step", events=2_000)

    log = get(client, path)
    assert [item["type"] for item in log["inputs"]] == [
        "order", "news", "liquidity", "order", "shock", "volatility", "cancel", "order",
    ]  # fmt: skip
    assert log["digest"] == get(client, f"/api/simulations/{simulation_id}")["summary"]["digest"]
    assert (log["complete"], log["state"]) == (True, "paused")
    assert "headline" not in log["inputs"][0]  # Only the fields of its type.
    assert replay.reproduce(InputsOut.model_validate(log)) == log["digest"]

    action(client, simulation_id, "stop")  # How a run ended is part of its digest.
    stopped = get(client, path)
    assert stopped["digest"] != log["digest"]
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(stopped)))
    assert replay.main() == 0
    assert "identical" in capsys.readouterr().out
    stopped["inputs"].pop()  # The last order was not made: a different run.
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(stopped)))
    assert replay.main() == 1
    assert "identical" not in capsys.readouterr().out
    # What curl passes on for a simulation that is gone.
    monkeypatch.setattr("sys.stdin", io.StringIO(client.get("/api/simulations/x/inputs").text))
    assert replay.main() == 1
    assert "not an input log" in capsys.readouterr().out


def test_a_run_without_inputs_or_agents_has_a_log_too(client: TestClient) -> None:
    simulation_id = started_paused(client, speed=FROZEN)
    log = InputsOut.model_validate(get(client, f"/api/simulations/{simulation_id}/inputs"))
    assert (log.inputs, log.request.agents, log.request.market) == ([], None, None)
    assert replay.reproduce(log) == log.digest
    with pytest.raises(ValueError, match="incomplete"):
        replay.reproduce(log.model_copy(update={"complete": False}))
    with pytest.raises(ValueError, match="created"):
        replay.reproduce(log.model_copy(update={"state": "created"}))


# ---- Fills, portfolio and flattening -------------------------------------------------------------


def others_quote(client: TestClient, simulation_id: str, *orders: tuple[str, float, int]) -> None:
    """Orders in ACME from someone else: the environment, the only other participant here."""
    simulation = manager(client).get(simulation_id).simulation
    for side, price, quantity in orders:
        intent = OrderIntent(
            0, Side.BUY if side == "buy" else Side.SELL, quantity, price=round(price * 100)
        )
        simulation.submit_now(ENVIRONMENT_ID, intent)


def test_portfolio_and_fills_follow_the_users_trades(client: TestClient) -> None:
    simulation_id = quiet_market(client)
    assert get(client, "/api/portfolio") == {
        "cash": 1_000_000.0, "equity": 1_000_000.0, "realized_pnl": 0.0, "unrealized_pnl": 0.0,
        "total_pnl": 0.0, "positions": [],
    }  # fmt: skip
    assert get(client, "/api/fills") == []
    others_quote(client, simulation_id, ("sell", 1.00, 10), ("sell", 1.02, 10), ("buy", 0.90, 5))
    bought = order(client, "ACME", side="buy", type="market", quantity=20)
    assert bought["filled_quantity"] == 20
    resting = order(client, "ACME", side="sell", price=1.10, quantity=4)
    others_quote(client, simulation_id, ("buy", 1.10, 4))
    fills = get(client, "/api/fills")
    assert [
        (f["order_id"], f["side"], f["price"], f["quantity"], f["is_aggressor"]) for f in fills
    ] == [
        (resting["order_id"], "sell", 1.1, 4, False),  # Newest first; a passive fill.
        (bought["order_id"], "buy", 1.02, 10, True),
        (bought["order_id"], "buy", 1.0, 10, True),
    ]
    assert {f["symbol"] for f in fills} == {"ACME"}
    tape = {t["trade_id"]: t for t in get(client, "/api/markets/ACME/trades")}
    assert all(tape[f["trade_id"]]["price"] == f["price"] for f in fills)
    assert get(client, "/api/fills", limit=1) == fills[:1]
    assert client.get("/api/fills", params={"limit": 0}).status_code == 422

    # 20 bought at 1.01 on average, 4 sold at 1.10; the ask is gone, so the mark is the last
    # trade, 1.10.
    portfolio = get(client, "/api/portfolio", simulation_id=simulation_id)
    assert portfolio == {
        "cash": 999_984.2, "equity": 1_000_001.8, "realized_pnl": 0.36, "unrealized_pnl": 1.44,
        "total_pnl": 1.8,
        "positions": [{
            "symbol": "ACME", "quantity": 16, "average_price": 1.01, "market_price": 1.1,
            "unrealized_pnl": 1.44, "realized_pnl": 0.36, "bought": 20, "sold": 4,
        }],
    }  # fmt: skip
    you = get(client, f"/api/agents/{MANUAL_TRADER_ID}")
    assert all(portfolio[k] == you[k] for k in portfolio if k != "positions")

    action(client, simulation_id, "reset")
    assert get(client, "/api/fills") == get(client, "/api/portfolio")["positions"] == []


def test_flatten_closes_a_position(client: TestClient) -> None:
    simulation_id = quiet_market(client)
    assert error_code(client.post("/api/markets/ACME/flatten")) == "flat"
    assert error_code(client.post("/api/markets/ZZZ/flatten")) == "unknown_symbol"
    others_quote(client, simulation_id, ("sell", 1.00, 10), ("buy", 0.95, 6))
    order(client, "ACME", side="buy", type="market", quantity=10)
    # Your own better bid must not catch the sale: trading with yourself closes nothing.
    own = order(client, "ACME", side="buy", price=0.99, quantity=50)
    response = client.post("/api/markets/ACME/flatten", params={"simulation_id": simulation_id})
    assert response.status_code == 201
    out = response.json()
    assert (out["filled_quantity"], out["cancelled_quantity"], out["resting_quantity"]) == (6, 4, 0)
    assert [f["price"] for f in out["fills"]] == [0.95]
    assert own["order_id"] not in [o["order_id"] for o in get(client, "/api/markets/ACME/orders")]
    others_quote(client, simulation_id, ("buy", 0.94, 50))
    assert client.post("/api/markets/ACME/flatten").json()["status"] == "filled"
    response = client.post("/api/markets/ACME/flatten")
    assert (response.status_code, error_code(response)) == (409, "flat")
    [position] = get(client, "/api/portfolio")["positions"]
    assert (position["quantity"], position["average_price"], position["realized_pnl"]) == (
        0, None, -0.54,
    )  # fmt: skip

    order(client, "ACME", side="sell", type="market", quantity=30)  # Short, and bought back.
    others_quote(client, simulation_id, ("sell", 1.0, 100))
    assert client.post("/api/markets/ACME/flatten").json()["filled_quantity"] == 30
    order(client, "ACME", side="sell", type="market", quantity=3)
    action(client, simulation_id, "stop")
    assert error_code(client.post("/api/markets/ACME/flatten")) == "invalid_state"


def test_orders_of_every_market_are_listed_and_cancelled_together(client: TestClient) -> None:
    simulation_id = quiet_market(client)
    first = order(client, "ACME", side="buy", price=0.90, quantity=5)["order_id"]
    second = order(client, "NOVA", side="sell", price=9.00, quantity=6)["order_id"]
    third = order(client, "ACME", side="buy", price=0.80, quantity=7)["order_id"]
    others_quote(client, simulation_id, ("sell", 0.90, 2), ("sell", 2.00, 9))
    orders = get(client, "/api/orders", simulation_id=simulation_id)
    assert [(o["order_id"], o["symbol"], o["remaining_quantity"]) for o in orders] == [
        (first, "ACME", 3), (second, "NOVA", 6), (third, "ACME", 7),
    ]  # fmt: skip
    assert get(client, "/api/orders", symbol="ACME") == get(client, "/api/markets/ACME/orders")
    assert error_code(client.get("/api/orders", params={"symbol": "ZZZ"})) == "unknown_symbol"

    path = f"/api/simulations/{simulation_id}/stream"
    with client.websocket_connect(path) as ws:
        assert len(receive_snapshot(ws)["markets"][0]["book"]["bids"]) == 2
        response = client.delete("/api/orders", params={"symbol": "ACME"})
        assert response.json() == [
            {"order_id": first, "symbol": "ACME", "cancelled_quantity": 3},
            {"order_id": third, "symbol": "ACME", "cancelled_quantity": 7},
        ]
        assert receive_until(ws, "book")[-1]["bids"] == []
    response = client.delete("/api/orders", params={"simulation_id": simulation_id})
    assert [cancelled["order_id"] for cancelled in response.json()] == [second]
    assert get(client, "/api/orders") == []
    assert client.delete("/api/orders").json() == []  # Nothing to cancel is no error.

    # Each is an input of the run, like a single cancel.
    log = InputsOut.model_validate(get(client, f"/api/simulations/{simulation_id}/inputs"))
    assert [item.type for item in log.inputs].count("cancel") == 3


# ---- Presets -------------------------------------------------------------------------------------


def test_presets_are_ready_to_post(client: TestClient) -> None:
    presets = get(client, "/api/presets")
    assert [p["id"] for p in presets] == ["liquid", "news", "thin", "bubble", "stress"]
    for preset in presets:
        assert preset["name"]
        assert preset["summary"].endswith(".")
        assert preset["watch"].endswith(".")
        created = create(client, **preset["request"])
        assert created["agents"] == preset["request"]["agents"]
        assert (created["speed"], created["warmup_seconds"]) == (10, 120)


def test_each_preset_shows_its_defining_behaviour() -> None:
    """One seed and wide margins: enough to notice that a change to a strategy made a preset's
    description false. tools/preset_report.py measures them properly."""

    def run(request: SimulationCreate) -> tuple[Simulation, float, float]:
        simulation = replay.offline_session(request).simulation
        simulation.start()
        simulation.run_until(WARMUP_SECONDS * SECOND)
        environment = simulation.environment
        assert environment is not None
        empty, errors = 0, []
        for second in range(121, 481):
            simulation.run_until(second * SECOND)
            for i, instrument in enumerate(simulation.config.instruments):
                mid = simulation.exchange.midprice(i)
                if mid is None:
                    empty += 1
                else:
                    price = mid * instrument.tick_size
                    errors.append(abs(price / environment.fundamental(i) - 1))
        return simulation, empty / (360 * 5), statistics.fmean(errors)

    runs = {preset.id: run(preset.request) for preset in PRESETS}
    empty = {name: share for name, (_, share, _) in runs.items()}
    error = {name: distance for name, (_, _, distance) in runs.items()}
    assert empty["liquid"] < 0.03
    assert empty["thin"] > 0.06
    assert empty["stress"] > 0.2
    assert error["bubble"] > 4 * error["liquid"]
    news = {name: simulation.recent_news(1_000) for name, (simulation, _, _) in runs.items()}
    assert len(news["news"]) > 2 * len(news["liquid"]) + 4
    stressed = runs["stress"][0].environment
    assert stressed is not None
    assert stressed.liquidity_shocks >= 8
