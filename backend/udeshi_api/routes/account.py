"""The API user's own account in a simulation: fills and portfolio."""

from typing import Annotated

from fastapi import APIRouter, Query

from udeshi_api.deps import Sessions
from udeshi_api.manual import FILLS_KEPT
from udeshi_api.routes.markets import SimulationId
from udeshi_api.schemas import AccountFillOut, PortfolioOut

router = APIRouter(prefix="/api", tags=["account"])


@router.get("/fills")
async def list_fills(
    sessions: Sessions,
    limit: Annotated[int, Query(ge=1, le=FILLS_KEPT)] = 50,
    simulation_id: SimulationId = None,
) -> list[AccountFillOut]:
    """Your most recent fills, newest first."""
    return sessions.resolve(simulation_id).fills(limit)


@router.get("/portfolio")
async def get_portfolio(sessions: Sessions, simulation_id: SimulationId = None) -> PortfolioOut:
    """Your cash, P&L and positions, valued at the current marks."""
    return sessions.resolve(simulation_id).portfolio()
