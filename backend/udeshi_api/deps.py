"""FastAPI dependencies.

They are ``async`` like the handlers: FastAPI runs a synchronous dependency in a worker thread,
and anything that reached the simulation from there would break its single-threaded model.
"""

from typing import Annotated

from fastapi import Depends, Header, HTTPException, Query, Request, WebSocket

from udeshi_api.sessions import LiveSession, SessionManager


def _manager(app_state: object) -> SessionManager:
    manager = getattr(app_state, "sessions", None)
    if not isinstance(manager, SessionManager):
        raise HTTPException(status_code=500, detail="session manager not configured")
    return manager


async def get_sessions(request: Request) -> SessionManager:
    return _manager(request.app.state)


async def get_sessions_ws(websocket: WebSocket) -> SessionManager:
    return _manager(websocket.app.state)


Sessions = Annotated[SessionManager, Depends(get_sessions)]

SimulationId = Annotated[
    str | None, Query(description="Defaults to the active (most recently created) simulation.")
]
ControlKey = Annotated[
    str | None,
    Header(
        alias="X-Control-Key",
        description="The simulation's control key, if it is ``controlled``.",
    ),
]


async def _controlled_simulation(
    simulation_id: str, sessions: Sessions, control_key: ControlKey = None
) -> LiveSession:
    return sessions.controlled(simulation_id, control_key)


async def _controlled_market(
    sessions: Sessions, simulation_id: SimulationId = None, control_key: ControlKey = None
) -> LiveSession:
    return sessions.controlled(simulation_id, control_key)


ControlledSimulation = Annotated[LiveSession, Depends(_controlled_simulation)]
"""The simulation in the path, for a request that changes it (needs its control key)."""
ControlledMarket = Annotated[LiveSession, Depends(_controlled_market)]
"""The simulation in the query (default: the active one), for a request that trades in it."""
