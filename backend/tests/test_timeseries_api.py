"""GET /api/simulations/{id}/timeseries and the tape of one participant."""

from __future__ import annotations

from typing import Any

import pytest
from apiclient import FROZEN, ONE_MARKET, action, create, error_code, get, manager
from fastapi.testclient import TestClient

MARKET: dict[str, Any] = {"agents": {}, "speed": FROZEN, "seed": 7}


def stepped(client: TestClient, events: int = 4_000) -> str:
    simulation_id: str = create(client, **MARKET)["id"]
    action(client, simulation_id, "start")
    action(client, simulation_id, "pause")
    action(client, simulation_id, "step", events=events)
    return simulation_id


def test_the_course_of_a_run(client: TestClient) -> None:
    simulation_id = stepped(client)
    path = f"/api/simulations/{simulation_id}/timeseries"
    series = get(client, path)
    assert series["run"] == 0
    assert series["interval_seconds"] == 1.0
    points = len(series["times"])
    assert points > 60
    assert series["times"] == sorted(set(series["times"]))
    assert [m["symbol"] for m in series["markets"]] == ["ACME", "NOVA", "QUANT", "ORBIT", "VECTOR"]
    for market in series["markets"]:
        assert all(len(column) == points for name, column in market.items() if name != "symbol")
    names = [s["strategy"] for s in series["strategies"]]
    assert sorted(names) == sorted(
        ["random", "market_maker", "momentum", "fundamental", "pairs", "environment", "manual"]
    )
    assert all(len(s["average_pnl"]) == len(s["total_pnl"]) == points for s in series["strategies"])
    assert sum(s["total_pnl"][-1] for s in series["strategies"]) == pytest.approx(0, abs=0.05)

    # One market, and only what is new since the last kept point.
    one = get(client, path, symbol="QUANT", after_seconds=series["times"][-4])
    assert [m["symbol"] for m in one["markets"]] == ["QUANT"]
    assert one["times"] == series["times"][-3:]
    assert one["markets"][0]["mid"] == series["markets"][2]["mid"][-3:]
    assert one["strategies"][0]["total_pnl"] == series["strategies"][0]["total_pnl"][-3:]
    assert get(client, path, after_seconds=series["times"][-1])["times"] == []


def test_a_reset_empties_it_and_counts_the_run(client: TestClient) -> None:
    simulation_id = stepped(client, 200)
    action(client, simulation_id, "reset")
    series = get(client, f"/api/simulations/{simulation_id}/timeseries")
    assert (series["run"], series["times"], series["kept_seconds"]) == (1, [], None)


def test_what_cannot_be_asked(client: TestClient) -> None:
    simulation_id = stepped(client, 100)
    path = f"/api/simulations/{simulation_id}/timeseries"
    assert error_code(client.get(path, params={"symbol": "NOPE"})) == "unknown_symbol"
    assert client.get(path, params={"after_seconds": -1}).status_code == 422
    bare = create(client, **ONE_MARKET)["id"]
    response = client.get(f"/api/simulations/{bare}/timeseries")
    assert (response.status_code, error_code(response)) == (409, "no_analytics")


def test_the_trades_of_one_participant(client: TestClient) -> None:
    simulation_id = stepped(client)
    tape = get(client, "/api/markets/ACME/trades", limit=1_000)
    busiest = tape[-1]["buyer"]
    own = [t for t in tape if busiest in (t["buyer"], t["seller"])]
    assert 0 < len(own) < len(tape)
    path = "/api/markets/ACME/trades"
    assert get(client, path, limit=1_000, participant_id=busiest) == own
    assert get(client, path, limit=1, participant_id=busiest) == own[-1:]
    assert get(client, path, participant_id=424_242) == []
    assert manager(client).get(simulation_id).counterparties.trades_of(0, 424_242, 5) == set()
