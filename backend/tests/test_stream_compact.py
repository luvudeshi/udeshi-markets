"""The compact stream (``?format=2``): the same state as format 1, for what the client looks at."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest
from apiclient import FROZEN, ONE_MARKET, TWO_MARKETS, action, create, cross, get, manager, order
from compact_client import BAR, Client, rows
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect
from wsclient import receive_close, receive_json, receive_message

from udeshi_api.compact import FOCUS_BARS, Focus
from udeshi_api.configs import market_configs
from udeshi_api.hub import FRAME_BACKLOG
from udeshi_api.main import create_app
from udeshi_api.schemas import AgentsIn, MarketIn, NewsEventIn
from udeshi_api.sessions import LiveSession
from udeshi_api.settings import Settings
from udeshi_markets.simulation import (
    InstrumentConfig,
    SimulationConfig,
    SimulationState,
    seconds,
)

AGENTS = {
    "random_traders": 4,
    "market_makers": 2,
    "momentum_traders": 2,
    "fundamental_traders": 2,
    "pairs_traders": 1,
}
MARKET: dict[str, Any] = {
    **TWO_MARKETS, "agents": AGENTS, "market": {"news_per_hour": 600}, "speed": FROZEN,
    "seed": 5,
}  # fmt: skip
RECORDING = Path(__file__).parents[2] / "frontend/src/lib/stream/recording.json"


def frame(ws: WebSocketTestSession) -> list[dict[str, Any]]:
    messages: list[dict[str, Any]] = json.loads(receive_message(ws)["text"])
    return messages


def focus_answer(ws: WebSocketTestSession) -> dict[str, Any]:
    """The next ``focus`` message (the live runner's leaderboard may come first)."""
    while True:
        for message in frame(ws):
            if message["type"] == "focus":
                return message


def drained(ws: WebSocketTestSession) -> list[Any]:
    """Everything sent so far (each request's updates are queued before it is answered)."""
    received = []
    while True:
        try:
            received.append(receive_json(ws, timeout=0.1))
        except TimeoutError:
            return received


def paused(client: TestClient, **body: Any) -> str:
    simulation_id: str = create(client, **{**MARKET, **body})["id"]
    action(client, simulation_id, "start")
    action(client, simulation_id, "pause")
    return simulation_id


def path(simulation_id: str, query: str = "format=2") -> str:
    return f"/api/simulations/{simulation_id}/stream?{query}"


def test_both_formats_decode_to_the_same_state(client: TestClient) -> None:
    simulation_id = paused(client)
    now = [100.0]
    manager(client).get(simulation_id).clock = lambda: now[0]  # Paces the leaderboard.
    action(client, simulation_id, "step", events=2_000)
    plain, compact = Client(), Client()
    with (
        client.websocket_connect(path(simulation_id, "format=1")) as first,
        client.websocket_connect(path(simulation_id, "format=2&focus=ACME")) as second,
    ):

        def compare(symbol: str) -> None:
            for message in drained(first):
                plain.apply(message)
            for messages in drained(second):
                compact.apply_frame(messages)
            assert compact.focus == symbol
            assert compact.status == plain.status
            assert compact.markets == plain.markets
            assert compact.trades == plain.trades
            assert compact.agents == plain.agents
            assert compact.news == plain.news
            assert compact.events == plain.events
            assert compact.books[symbol] == plain.books[symbol]
            # Format 2 sends more bars at once and ends with the one still forming.
            held = compact.bars[symbol]
            oldest, forming = min(held), max(held)
            assert {start: bar for start, bar in held.items() if start < forming} == {
                start: bar for start, bar in plain.bars[symbol].items() if start >= oldest
            } | {start: held[start] for start in held if start < min(plain.bars[symbol])}
            assert forming == max(plain.bars[symbol]) + 1.0

        compare("ACME")
        for events in (1, 50, 400, 3_000):
            now[0] += 1.0
            action(client, simulation_id, "step", events=events)
            compare("ACME")
        cross(client, "ACME", 1.0, 3, aggressor="buy")
        order(client, "NOVA", side="buy", price=1.9, quantity=7)
        compare("ACME")
        for event in (
            {"type": "news", "symbol": "NOVA", "change_percent": 3},
            {"type": "volatility", "seconds": 60},
        ):
            caused = client.post(f"/api/simulations/{simulation_id}/events", json=event)
            assert caused.status_code == 201, caused.text
        compare("ACME")
        assert [event["kind"] for event in compact.events] == ["news", "volatility"]
        assert compact.news[-1]["source"] == "visitor"
        second.send_json({"type": "focus", "symbol": "NOVA"})
        action(client, simulation_id, "step", events=1_000)
        compare("NOVA")
        assert plain.news
        assert all(plain.trades.values())
        action(client, simulation_id, "speed", speed=3)
        action(client, simulation_id, "stop")
        compact.apply_frame([m for messages in drained(second) for m in messages])
        assert (compact.status["speed"], compact.status["state"]) == (3, "stopped")


def test_the_focus_gets_bars_at_its_interval_as_the_history_endpoint_has_them(
    client: TestClient,
) -> None:
    simulation_id = paused(client)
    action(client, simulation_id, "step", events=3_000)
    state = Client()
    with client.websocket_connect(
        path(simulation_id, "format=2&focus=NOVA&interval_seconds=5")
    ) as ws:
        [snapshot] = frame(ws)
        assert snapshot["focus"]["interval_seconds"] == 5.0
        assert snapshot["bar_interval_seconds"] == 1.0
        assert snapshot["run"] == 0
        assert len(snapshot["focus"]["bars"]) <= FOCUS_BARS
        state.apply_frame([snapshot])
        for events in (1, 7, 60, 900):
            action(client, simulation_id, "step", events=events)
            for messages in drained(ws):
                for message in messages:
                    assert message.get("interval_seconds", 5.0) == 5.0
                    if message["type"] in ("book", "bars"):
                        assert message["symbol"] == "NOVA"
                state.apply_frame(messages)
            history = get(
                client, "/api/markets/NOVA/history", interval_seconds=5, limit=10_000, current=True
            )
            held = [state.bars["NOVA"][start] for start in sorted(state.bars["NOVA"])]
            assert held == history[-len(held) :]


def test_an_idle_symbol_costs_nothing_and_a_trade_moves_the_forming_bar(
    client: TestClient,
) -> None:
    simulation_id = create(client, **TWO_MARKETS, speed=FROZEN)["id"]
    with client.websocket_connect(path(simulation_id)) as ws:
        [snapshot] = frame(ws)
        assert snapshot["focus"]["symbol"] == "ACME"  # The first, when none is asked for.
        assert snapshot["focus"]["bars"] == []  # Not started: no bar is forming.
        action(client, simulation_id, "start")
        action(client, simulation_id, "pause")
        drained(ws)
        order(client, "NOVA", side="buy", price=1.9, quantity=7)
        [message] = frame(ws)  # NOVA's book is not looked at; its summary is.
        assert message == {"type": "market", "symbol": "NOVA", "tick_size": 0.01,
                           "reference_price": 2.0, "last_price": None, "change": None,
                           "change_percent": None, "open": None, "high": None, "low": None,
                           "volume": 0, "trade_count": 0, "vwap": None, "best_bid": 1.9,
                           "best_ask": None, "midprice": None, "spread": None,
                           "fundamental_value": None}  # fmt: skip
        order(client, "NOVA", side="buy", price=1.95, quantity=1)
        assert frame(ws) == [{"type": "market", "symbol": "NOVA", "best_bid": 1.95}]
        order(client, "NOVA", side="buy", price=1.8, quantity=1)  # Deeper: nothing changed.
        cross(client, "ACME", 1.02, 4, aggressor="buy")
        frames = drained(ws)
        assert [[m["type"] for m in messages] for messages in frames] == [
            ["market", "book"],
            ["market", "trades", "book", "bars"],
        ]
        bars = rows(BAR, frames[-1][-1]["bars"])
        flat = dict.fromkeys(("open", "high", "low", "close"), 1.02)
        assert bars == [
            {"start_seconds": 0.0, "end_seconds": 1.0, **flat, "volume": 4, "trade_count": 1,
             "vwap": 1.02}
        ]  # fmt: skip


def test_a_change_of_focus_answers_with_the_book_and_bars(client: TestClient) -> None:
    simulation_id = paused(client)
    action(client, simulation_id, "step", events=2_000)
    with client.websocket_connect(path(simulation_id)) as ws:
        frame(ws)
        ignored = (
            "text", "[]", "[" * 100_000, "null", '{"type":"focus"}', '{"type":"other"}',
            '{"type":"focus","symbol":"ZZZ"}', '{"type":"focus","symbol":7}',
        )  # fmt: skip
        for text in ignored:
            ws.send_text(text)
        ws.send_bytes(b"\x00")
        ws.send_json({"type": "focus", "symbol": "NOVA", "interval_seconds": 60})
        answer = focus_answer(ws)
        assert (answer["symbol"], answer["interval_seconds"]) == ("NOVA", 60.0)
        book = get(client, "/api/markets/NOVA/orderbook", depth=15)
        state = Client()
        state._apply_compact(answer)
        assert state.books["NOVA"] == book
        assert list(state.bars["NOVA"].values()) == get(
            client, "/api/markets/NOVA/history", interval_seconds=60, current=True
        )
        # An interval the bars cannot be aggregated to falls back to the simulation's own.
        for interval in (1.5, 0, -3, "x", None, True, 1e300):
            ws.send_json({"type": "focus", "symbol": "ACME", "interval_seconds": interval})
            answer = focus_answer(ws)
            assert (answer["symbol"], answer["interval_seconds"]) == ("ACME", 1.0)


def test_changes_after_someone_elses_snapshot_are_complete(client: TestClient) -> None:
    """Changes are relative to what was last sent, which a new client never received: what
    follows a snapshot must not rely on it."""
    simulation_id = paused(client)
    session = manager(client).get(simulation_id)
    now = [100.0]
    session.clock = lambda: now[0]
    with client.websocket_connect(path(simulation_id)) as early:
        early_state = Client()
        early_state.apply_frame(frame(early))
        for step in range(6):
            now[0] += 10
            action(client, simulation_id, "step", events=300)
            order(client, "NOVA", side="buy", price=1.5, quantity=step + 1)
            with client.websocket_connect(path(simulation_id)) as late:
                late_state = Client()
                late_state.apply_frame(frame(late))
                now[0] += 10
                action(client, simulation_id, "step", events=300)
                for ws, state in ((early, early_state), (late, late_state)):
                    for messages in drained(ws):
                        state.apply_frame(messages)
                assert late_state.agents == early_state.agents
                assert late_state.markets == early_state.markets
                assert late_state.status == early_state.status
        now[0] += 10  # The leaderboard is due once more.
        for messages in drained(early):
            early_state.apply_frame(messages)
        assert list(early_state.agents.values()) == get(client, "/api/agents")


def test_a_warm_up_sends_only_the_status_and_then_a_snapshot() -> None:
    settings = Settings(tick_budget_seconds=0.002)  # Several slices, however fast the host is.
    with TestClient(create_app(settings)) as client:
        simulation_id = create(client, **{**MARKET, "warmup_seconds": 60})["id"]
        with client.websocket_connect(path(simulation_id)) as ws:
            state = Client()
            state.apply_frame(frame(ws))
            assert state.status["viewers"] == 1
            action(client, simulation_id, "start")
            progress = []
            while (messages := frame(ws))[0]["type"] != "snapshot":
                assert [message["type"] for message in messages] == ["simulation"]
                state.apply_frame(messages)
                progress.append((state.status["warming"], state.status["time_seconds"]))
            assert len(progress) > 1
            assert all(warming for warming, _ in progress)
            assert progress == sorted(progress)
            state.apply_frame(messages)
            assert (state.status["warming"], state.status["time_seconds"]) == (False, 60.0)
            assert max(state.bars["ACME"]) == 60.0  # The one still forming.


def test_viewers_who_come_and_go_are_counted_in_both_formats(client: TestClient) -> None:
    simulation_id = create(client, **MARKET)["id"]  # Never started: nothing else is sent.
    plain, compact = Client(), Client()
    with (
        client.websocket_connect(path(simulation_id, "format=1")) as first,
        client.websocket_connect(path(simulation_id)) as second,
    ):

        def viewers() -> tuple[int, int]:
            for message in drained(first):
                plain.apply(message)
            for messages in drained(second):
                compact.apply_frame(messages)
            return plain.status["viewers"], compact.status["viewers"]

        with client.websocket_connect(path(simulation_id)) as third:
            assert frame(third)[0]["simulation"]["viewers"] == 3
            assert viewers() == (3, 3)
        assert viewers() == (2, 2)


def test_a_reset_starts_another_run_and_deletion_closes(client: TestClient) -> None:
    simulation_id = paused(client)
    action(client, simulation_id, "step", events=500)
    with client.websocket_connect(path(simulation_id)) as ws:
        frame(ws)
        action(client, simulation_id, "reset")
        [snapshot] = drained(ws)[-1]
        assert (snapshot["type"], snapshot["run"]) == ("snapshot", 1)
        assert snapshot["simulation"]["state"] == "created"
        assert snapshot["focus"]["bars"] == []
        assert client.delete(f"/api/simulations/{simulation_id}").status_code == 204
        assert frame(ws) == [{"type": "closed"}]
        assert receive_close(ws) == 1000


def test_an_unknown_format_is_refused(client: TestClient) -> None:
    simulation_id = paused(client)
    with client.websocket_connect("/api/simulations/nope/stream?format=2") as ws:
        [refusal] = frame(ws)
        assert (refusal["type"], refusal["code"]) == ("closed", 4404)
        assert receive_close(ws) == 4404
    with client.websocket_connect(path(simulation_id, "format=3")) as ws:
        assert receive_json(ws)["type"] == "closed"
        with pytest.raises(WebSocketDisconnect) as refused:
            receive_json(ws)
        assert (refused.value.code, refused.value.reason) == (4400, "unknown stream format: 3")


def test_a_compact_client_that_falls_behind_is_resynced(client: TestClient) -> None:
    simulation_id = paused(client)
    session = manager(client).get(simulation_id)
    portal = client.portal
    assert portal is not None
    subscriber = portal.call(lambda: session.hub.subscribe(None, focus=Focus(0)))
    for quantity in range(1, FRAME_BACKLOG):
        order(client, "ACME", side="buy", price=0.5, quantity=quantity)
    assert subscriber.queue.qsize() == FRAME_BACKLOG  # The snapshot and one frame per order.
    order(client, "ACME", side="buy", price=0.51, quantity=9)
    assert (subscriber.queue.qsize(), subscriber.resyncs) == (1, 1)
    [snapshot] = json.loads(portal.call(subscriber.queue.get_nowait))
    assert snapshot["type"] == "snapshot"
    state = Client()
    state.apply_frame([snapshot])
    assert state.books["ACME"] == get(client, "/api/markets/ACME/orderbook", depth=15)


def test_history_after_a_time_ends_with_the_forming_bar(client: TestClient) -> None:
    simulation_id = create(client, **ONE_MARKET, duration_seconds=12, speed=1e-9)["id"]
    path = "/api/markets/ACME/history"
    assert get(client, path, current=True) == []  # Not started: nothing is forming.
    action(client, simulation_id, "start")
    action(client, simulation_id, "pause")
    session = manager(client).get(simulation_id)
    portal = client.portal
    assert portal is not None
    portal.call(session.simulation.resume)
    portal.call(session.simulation.run_until, 7_500_000_000)
    portal.call(session.simulation.pause)
    cross(client, "ACME", 1.03, 5, aggressor="buy")

    assert [bar["start_seconds"] for bar in get(client, path)] == [0, 1, 2, 3, 4, 5, 6]
    flat = dict.fromkeys(("open", "high", "low", "close"), 1.03)
    forming = {"start_seconds": 7.0, "end_seconds": 8.0, **flat, "volume": 5, "trade_count": 1,
               "vwap": 1.03}  # fmt: skip
    assert get(client, path, current=True)[-1] == forming
    after = get(client, path, after_seconds=6)
    assert [bar["start_seconds"] for bar in after] == [6.0, 7.0]
    assert after[-1] == forming
    assert get(client, path, after_seconds=6, current=False) == after[:1]
    # The wider bar that contains the time, whole, with the forming bar aggregated into it.
    wide = get(client, path, after_seconds=6, interval_seconds=5)
    assert [(b["start_seconds"], b["open"], b["close"], b["volume"]) for b in wide] == [
        (5.0, 1.0, 1.03, 5)
    ]
    assert get(client, path, after_seconds=8) == []
    assert get(client, path, after_seconds=0, limit=2) == after
    assert client.get(path, params={"after_seconds": -1}).status_code == 422


def _record() -> dict[str, Any]:
    """The same short, deterministic run as each format sends it, for the terminal's own test
    that both decode to the same state (frontend/src/lib/stream/recording.test.ts)."""
    instruments = (InstrumentConfig("ACME", 1.0, 0.01), InstrumentConfig("NOVA", 2.0, 0.01))
    config = SimulationConfig(instruments=instruments, duration_ns=seconds(600), seed=5)
    population, environment = market_configs(
        AgentsIn(**AGENTS), MarketIn(news_per_hour=600), {"ACME", "NOVA"}
    )
    session = LiveSession(
        "recording", config, 1.0, Settings(), population=population, environment=environment
    )
    now = [0.0]
    session.clock = lambda: now[0]
    simulation = session.simulation
    simulation.start()
    simulation.run_until(seconds(90))
    session.publish_changes()
    plain = session.hub.subscribe(None)
    compact = session.hub.subscribe(None, focus=Focus(1))
    for tick in range(12):
        now[0] += 0.5
        simulation.run_until(seconds(92 + 2 * tick))
        if tick == 6:
            session.cause(NewsEventIn(type="news", symbol="NOVA", change_percent=2))
        session.publish_changes()
    simulation.pause()
    session.publish_changes()
    assert simulation.state is SimulationState.PAUSED

    def queued(subscriber: Any) -> list[Any]:
        return [json.loads(subscriber.queue.get_nowait()) for _ in range(subscriber.queue.qsize())]

    return {"focus": "NOVA", "format1": queued(plain), "format2": queued(compact)}


@pytest.mark.anyio
async def test_the_terminals_recording_of_both_formats_is_current() -> None:
    """Fails when the stream changed: check the terminal follows, then record it again with
    ``RECORD=1 uv run pytest backend/tests/test_stream_compact.py -k recording``."""
    recorded = _record()
    if os.environ.get("RECORD"):
        RECORDING.write_text(json.dumps(recorded, separators=(",", ":")) + "\n")
    assert json.loads(RECORDING.read_text()) == recorded
