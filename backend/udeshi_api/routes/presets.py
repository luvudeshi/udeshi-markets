"""Ready-made markets."""

from fastapi import APIRouter

from udeshi_api.presets import PRESETS
from udeshi_api.schemas import PresetOut

router = APIRouter(prefix="/api/presets", tags=["presets"])


@router.get("")
async def list_presets() -> list[PresetOut]:
    """Ready-made markets. Post a preset's ``request`` to /api/simulations to create it."""
    return list(PRESETS)
