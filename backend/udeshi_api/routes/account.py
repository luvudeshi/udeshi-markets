"""The API user's own account in a simulation: orders, fills and portfolio."""

from typing import Annotated

from fastapi import APIRouter, Query

from udeshi_api.deps import ControlledMarket, Sessions, SimulationId
from udeshi_api.manual import FILLS_KEPT
from udeshi_api.schemas import AccountFillOut, CancelOut, OpenOrderOut, PortfolioOut

router = APIRouter(prefix="/api", tags=["account"])

Symbol = Annotated[str | None, Query(description="Only this market. Default: all of them.")]


@router.get("/orders")
async def list_orders(
    sessions: Sessions, symbol: Symbol = None, simulation_id: SimulationId = None
) -> list[OpenOrderOut]:
    """Your resting orders in every market, oldest first."""
    return sessions.resolve(simulation_id).open_orders(symbol)


@router.delete("/orders")
async def cancel_all_orders(session: ControlledMarket, symbol: Symbol = None) -> list[CancelOut]:
    """Cancels your resting orders. The answer lists those it cancelled: none is not an error."""
    return session.cancel_all(symbol)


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
