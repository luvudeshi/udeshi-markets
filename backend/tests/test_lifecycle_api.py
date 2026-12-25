"""Living on a shared, slow host: warm-up, sliced steps, idle pauses, eviction, ownership and
stream limits, through the API."""

from __future__ import annotations

import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from typing import Any

import pytest
from apiclient import FROZEN, ONE_MARKET, action, create, error_code, get, manager
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from wsclient import receive_json, receive_snapshot, receive_until

from udeshi_api import sessions as sessions_module
from udeshi_api.main import create_app
from udeshi_api.settings import Settings
from udeshi_markets.simulation import SECOND

WARMED: dict[str, Any] = {"agents": {}, "speed": FROZEN, "warmup_seconds": 60, "seed": 5}
HEAVY: dict[str, Any] = {  # A burst of events: a long step takes seconds.
    "agents": {"random_traders": 200, "pairs_traders": 0, "order_frequency": 20},
    "speed": FROZEN,
    "duration_seconds": 3600,
}


def simulation(client: TestClient, simulation_id: str) -> dict[str, Any]:
    payload: dict[str, Any] = get(client, f"/api/simulations/{simulation_id}")
    return payload


def wait_until(
    client: TestClient, simulation_id: str, condition: Callable[[dict[str, Any]], bool]
) -> dict[str, Any]:
    deadline = time.monotonic() + 20
    while not condition(state := simulation(client, simulation_id)):
        assert time.monotonic() < deadline, state
        time.sleep(0.005)
    return state


def started(client: TestClient, **body: Any) -> str:
    simulation_id: str = create(client, **{**ONE_MARKET, "speed": FROZEN, **body})["id"]
    action(client, simulation_id, "start")
    return simulation_id


# ---- Warm-up -----------------------------------------------------------------------------------


def test_a_warm_up_ends_exactly_where_an_ordinary_run_would_be(client: TestClient) -> None:
    simulation_id = create(client, **WARMED)["id"]
    before = simulation(client, simulation_id)
    assert (before["warming"], before["warmup_seconds"]) == (False, 60.0)  # Not started yet.
    begun = action(client, simulation_id, "start")
    assert (begun["state"], begun["warming"], begun["effective_speed"]) == ("running", True, None)
    warmed = wait_until(client, simulation_id, lambda s: not s["warming"])
    assert (warmed["state"], warmed["time_seconds"]) == ("running", 60.0)

    plain_id = create(client, **{**WARMED, "warmup_seconds": 0})["id"]
    plain = manager(client).get(plain_id).simulation
    portal = client.portal
    assert portal is not None
    portal.call(plain.start)
    portal.call(plain.run_until, 60 * SECOND)
    assert warmed["summary"]["digest"] == plain.digest


def test_a_warm_up_streams_its_status_then_one_snapshot() -> None:
    settings = Settings(tick_budget_seconds=0.002)  # Several slices, however fast the host is.
    with TestClient(create_app(settings)) as client:
        simulation_id = create(client, **WARMED)["id"]
        with client.websocket_connect(f"/api/simulations/{simulation_id}/stream") as ws:
            assert receive_snapshot(ws)["simulation"]["viewers"] == 1
            action(client, simulation_id, "start")
            messages = receive_until(ws, "snapshot")
    *progress, snapshot = messages
    assert {m["type"] for m in progress} == {"simulation"}  # No trades, books or bars.
    assert all(m["warming"] for m in progress)
    times = [m["time_seconds"] for m in progress]
    assert times == sorted(times)
    assert len(times) > 1  # It advances in slices, with progress in between.
    assert snapshot["simulation"]["warming"] is False
    assert snapshot["simulation"]["time_seconds"] == 60.0
    assert all(market["trades"] and market["bars"] for market in snapshot["markets"])


def test_a_warm_up_can_be_paused_stopped_and_repeated() -> None:
    settings = Settings(tick_seconds=0.01, tick_budget_seconds=0.001)  # A slow warm-up.
    with TestClient(create_app(settings)) as client:
        simulation_id = create(client, **{**WARMED, "warmup_seconds": 1_000})["id"]
        with client.websocket_connect(f"/api/simulations/{simulation_id}/stream") as ws:
            receive_snapshot(ws)
            action(client, simulation_id, "start")
            assert receive_until(ws, "simulation")[-1]["warming"] is True
            paused = action(client, simulation_id, "pause")
            assert (paused["state"], paused["warming"]) == ("paused", False)
            shown = receive_until(ws, "snapshot")[-1]  # What was withheld so far.
            assert shown["simulation"]["state"] == "paused"
            time.sleep(0.05)
            assert simulation(client, simulation_id)["time_seconds"] == paused["time_seconds"]
            assert action(client, simulation_id, "resume")["warming"] is True
            stopped = action(client, simulation_id, "stop")
            assert stopped["time_seconds"] < 1_000
            assert receive_until(ws, "snapshot")[-1]["simulation"]["state"] == "stopped"
            assert action(client, simulation_id, "reset")["time_seconds"] == 0.0
            assert action(client, simulation_id, "start")["warming"] is True


def test_a_warm_up_must_be_shorter_than_the_run(client: TestClient) -> None:
    for body in ({"duration_seconds": 60, "warmup_seconds": 60}, {"warmup_seconds": -1}):
        response = client.post("/api/simulations", json=body)
        assert (response.status_code, error_code(response)) == (422, "validation_error")


# ---- Long steps --------------------------------------------------------------------------------


def test_a_long_step_lets_other_requests_through(client: TestClient) -> None:
    simulation_id = started(client, **HEAVY)
    action(client, simulation_id, "pause")
    with ThreadPoolExecutor(1) as pool:
        step = pool.submit(action, client, simulation_id, "step", events=20_000)
        waits = []
        seen = set()
        while not step.done():
            began = time.perf_counter()
            seen.add(simulation(client, simulation_id)["summary"]["events_processed"])
            waits.append(time.perf_counter() - began)
        assert step.result()["summary"]["events_processed"] == 20_000
    assert len(seen) > 3  # Answered during the step, which had got further each time.
    assert max(waits) < sum(waits) / 2


def test_one_step_at_a_time_and_a_stop_ends_it(client: TestClient) -> None:
    simulation_id = started(client, **HEAVY)
    action(client, simulation_id, "pause")
    with ThreadPoolExecutor(1) as pool:
        step = pool.submit(action, client, simulation_id, "step", events=1_000_000)
        wait_until(client, simulation_id, lambda s: s["summary"]["events_processed"] > 0)
        second = client.post(f"/api/simulations/{simulation_id}/step", json={"events": 1})
        assert (second.status_code, error_code(second)) == (409, "busy")
        action(client, simulation_id, "stop")
        ended = step.result(timeout=10)
    assert ended["state"] == "stopped"
    assert ended["summary"]["events_processed"] < 1_000_000


def test_a_step_cannot_carry_over_into_the_next_run(client: TestClient) -> None:
    simulation_id = started(client, **HEAVY)
    action(client, simulation_id, "pause")
    with ThreadPoolExecutor(1) as pool:
        step = pool.submit(action, client, simulation_id, "step", events=1_000_000)
        wait_until(client, simulation_id, lambda s: s["summary"]["events_processed"] > 0)
        for name in ("reset", "start", "pause"):
            action(client, simulation_id, name)
        step.result(timeout=10)
    assert simulation(client, simulation_id)["summary"]["events_processed"] == 0


# ---- Idle pause --------------------------------------------------------------------------------


def test_nobody_watching_stops_the_clock_until_somebody_does() -> None:
    settings = Settings(tick_seconds=0.01, idle_pause_seconds=0.1)
    with TestClient(create_app(settings)) as client:
        simulation_id = started(client, speed=1.0)
        idle = wait_until(client, simulation_id, lambda s: s["idle"])
        assert (idle["state"], idle["viewers"], idle["effective_speed"]) == ("running", 0, None)
        time.sleep(0.5)
        assert simulation(client, simulation_id)["time_seconds"] == idle["time_seconds"]
        with client.websocket_connect(f"/api/simulations/{simulation_id}/stream") as ws:
            snapshot = receive_snapshot(ws)["simulation"]
            assert (snapshot["idle"], snapshot["viewers"]) == (False, 1)
            update = receive_until(ws, "simulation")[-1]
            assert 0 < update["time_seconds"] - idle["time_seconds"] < 0.3  # No jump of 0.5 s.
            time.sleep(0.3)
            assert simulation(client, simulation_id)["idle"] is False
        wait_until(client, simulation_id, lambda s: s["idle"])
        # Asking for it to run counts as interest too: it gets the same time again.
        action(client, simulation_id, "pause")
        assert simulation(client, simulation_id)["idle"] is False
        assert action(client, simulation_id, "resume")["idle"] is False
        wait_until(client, simulation_id, lambda s: s["time_seconds"] > update["time_seconds"])


def test_idling_is_off_by_default(client: TestClient) -> None:
    simulation_id = started(client, speed=1.0)
    time.sleep(0.2)
    assert simulation(client, simulation_id)["idle"] is False
    assert Settings().idle_pause_seconds == 0


# ---- Eviction ----------------------------------------------------------------------------------


@pytest.fixture
def full(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(sessions_module, "STARTING_SECONDS", 0.0)
    return TestClient(create_app(Settings(tick_seconds=0.01, max_sessions=5)))


def test_eviction_spares_what_people_are_watching(full: TestClient) -> None:
    with full as client, ExitStack() as streams:

        def watch(simulation_id: str) -> None:
            url = f"/api/simulations/{simulation_id}/stream"
            receive_snapshot(streams.enter_context(client.websocket_connect(url)))

        watched = started(client)
        watch(watched)
        finished_watched = started(client)
        watch(finished_watched)
        action(client, finished_watched, "stop")
        running = started(client)
        never_started = create(client, **ONE_MARKET)["id"]
        finished = started(client)
        action(client, finished, "stop")

        def evicted() -> list[str]:
            """What disappears when one more market, watched from the start, is created."""
            before = [s["id"] for s in get(client, "/api/simulations")]
            created = started(client)
            watch(created)
            after = [s["id"] for s in get(client, "/api/simulations")]
            assert created in after
            return [i for i in before if i not in after]

        assert [evicted() for _ in range(4)] == [
            [finished],
            [never_started],
            [running],
            [finished_watched],
        ]
        held = [s["id"] for s in get(client, "/api/simulations")]
        response = client.post("/api/simulations", json=ONE_MARKET)
        assert (response.status_code, error_code(response)) == (503, "server_full")
        assert "watch one of them" in response.json()["error"]["message"]
        assert [s["id"] for s in get(client, "/api/simulations")] == held
        assert watched in held


def test_a_market_left_a_moment_ago_outlives_one_left_long_ago(full: TestClient) -> None:
    """A reload closes the stream for a moment, and the oldest market is not the least wanted."""
    with full as client:
        ids = [started(client) for _ in range(5)]
        with client.websocket_connect(f"/api/simulations/{ids[0]}/stream") as ws:
            receive_snapshot(ws)
        wait_until(client, ids[0], lambda s: s["viewers"] == 0)
        create(client, **ONE_MARKET)
        held = [s["id"] for s in get(client, "/api/simulations")]
        assert ids[0] in held
        assert ids[1] not in held


# ---- Ownership ---------------------------------------------------------------------------------


MUTATIONS: list[tuple[str, str, dict[str, Any] | None]] = [
    ("POST", "/api/simulations/{id}/start", None),
    ("POST", "/api/simulations/{id}/pause", None),
    ("POST", "/api/simulations/{id}/step", {"events": 1}),
    ("POST", "/api/simulations/{id}/resume", None),
    ("POST", "/api/simulations/{id}/speed", {"speed": 2}),
    (
        "POST",
        "/api/markets/ACME/orders?simulation_id={id}",
        {"side": "buy", "price": 1, "quantity": 1},
    ),
    ("DELETE", "/api/markets/ACME/orders/1?simulation_id={id}", None),
    ("POST", "/api/simulations/{id}/stop", None),
    ("POST", "/api/simulations/{id}/reset", None),
    ("DELETE", "/api/simulations/{id}", None),
]


def test_owned_simulations_obey_only_their_creator() -> None:
    with TestClient(create_app(Settings(owned_simulations=True))) as client:
        created = create(client, **{**ONE_MARKET, "speed": FROZEN, "duration_seconds": 60})
        simulation_id, key = created["id"], created["control_key"]
        assert created["controlled"] is True
        other = create(client, **ONE_MARKET)["control_key"]
        wrong: list[dict[str, str]] = [{}, {"X-Control-Key": other}, {"X-Control-Key": "é"}]
        for method, path, body in MUTATIONS:
            url = path.format(id=simulation_id)
            for headers in wrong:
                raw = [(name.encode(), value.encode()) for name, value in headers.items()]
                refused = client.request(method, url, json=body, headers=raw)
                assert (refused.status_code, error_code(refused)) == (403, "not_yours"), url
            accepted = client.request(method, url, json=body, headers={"X-Control-Key": key})
            assert accepted.status_code in (200, 201, 204, 409), accepted.text


def test_reads_and_streams_of_owned_simulations_are_open_and_never_show_the_key() -> None:
    with TestClient(create_app(Settings(owned_simulations=True))) as client:
        created = create(client, **ONE_MARKET)
        simulation_id = created["id"]
        for path in (
            "/api/simulations",
            f"/api/simulations/{simulation_id}",
            f"/api/markets?simulation_id={simulation_id}",
            f"/api/markets/ACME/orders?simulation_id={simulation_id}",
        ):
            response = client.get(path)
            assert response.status_code == 200
            assert created["control_key"] not in response.text
        with client.websocket_connect(f"/api/simulations/{simulation_id}/stream") as ws:
            snapshot = receive_snapshot(ws)
            assert snapshot["simulation"]["controlled"] is True
            assert created["control_key"] not in str(snapshot)


def test_every_changing_route_checks_the_control_key(client: TestClient) -> None:
    """A new route that changes a simulation must not forget the check. (The header parameter
    in the OpenAPI schema comes from the dependency that makes it.)"""
    schema = client.get("/openapi.json").json()
    unchecked = {
        f"{method.upper()} {path}"
        for path, operations in schema["paths"].items()
        for method, operation in operations.items()
        if method != "get"
        and "X-Control-Key" not in [p["name"] for p in operation.get("parameters", [])]
    }
    assert {route for route in unchecked if "/experiments" not in route} == {
        "POST /api/simulations"
    }


def test_control_keys_are_not_needed_by_default(client: TestClient) -> None:
    created = create(client, **ONE_MARKET)
    assert created["controlled"] is False
    assert created["control_key"]
    assert action(client, created["id"], "start")["state"] == "running"


def test_browsers_may_send_the_control_key(client: TestClient) -> None:
    response = client.options(
        "/api/simulations/x/start",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "x-control-key",
        },
    )
    assert response.status_code == 200
    assert "x-control-key" in response.headers["access-control-allow-headers"].lower()


# ---- Stream limits, names ----------------------------------------------------------------------


def _refusal(client: TestClient, simulation_id: str) -> tuple[int, str]:
    with (
        client.websocket_connect(f"/api/simulations/{simulation_id}/stream") as ws,
        pytest.raises(WebSocketDisconnect) as closed,
    ):
        receive_json(ws)
    return closed.value.code, closed.value.reason


def test_streams_are_limited_per_simulation_and_in_total() -> None:
    settings = Settings(tick_seconds=0.01, max_streams=3, max_streams_per_simulation=2)
    with TestClient(create_app(settings)) as client, ExitStack() as streams:
        first, second = (create(client, **ONE_MARKET)["id"] for _ in range(2))

        def watch(simulation_id: str) -> Any:
            url = f"/api/simulations/{simulation_id}/stream"
            ws = streams.enter_context(client.websocket_connect(url))
            receive_snapshot(ws)
            return ws

        watch(first)
        leaving = watch(first)
        assert _refusal(client, first) == (4429, "too many viewers of this simulation")
        watch(second)
        assert _refusal(client, second) == (4429, "too many viewers on this server")
        assert simulation(client, first)["viewers"] == 2
        leaving.close()
        wait_until(client, first, lambda s: s["viewers"] == 1)
        watch(second)


def test_viewers_are_told_how_many_they_are(client: TestClient) -> None:
    simulation_id = started(client)
    url = f"/api/simulations/{simulation_id}/stream"
    with client.websocket_connect(url) as first:
        assert receive_snapshot(first)["simulation"]["viewers"] == 1
        with client.websocket_connect(url) as second:
            assert receive_snapshot(second)["simulation"]["viewers"] == 2
            assert receive_until(first, "simulation")[-1]["viewers"] == 2
        assert receive_until(first, "simulation")[-1]["viewers"] == 1


@pytest.mark.parametrize("state", ["created", "stopped"])
def test_viewers_are_counted_where_nothing_ticks(client: TestClient, state: str) -> None:
    simulation_id = create(client, **ONE_MARKET)["id"]
    if state == "stopped":
        action(client, simulation_id, "start")
        action(client, simulation_id, "stop")
    url = f"/api/simulations/{simulation_id}/stream"
    with client.websocket_connect(url) as first:
        receive_snapshot(first)
        with client.websocket_connect(url) as second:
            receive_snapshot(second)
            assert receive_json(first)["viewers"] == 2
        assert receive_json(first)["viewers"] == 1


def test_simulations_can_be_named(client: TestClient) -> None:
    assert create(client, **ONE_MARKET, name="Thin market")["name"] == "Thin market"
    assert create(client, **ONE_MARKET)["name"] is None
    assert [s["name"] for s in get(client, "/api/simulations")] == ["Thin market", None]
    response = client.post("/api/simulations", json={"name": "x" * 61})
    assert (response.status_code, error_code(response)) == (422, "validation_error")
