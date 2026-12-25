"""Market data and manual order entry for a simulation (the active one by default)."""

from typing import Annotated

from fastapi import APIRouter, Path, Query, status

from udeshi_api.deps import ControlledMarket, Sessions, SimulationId
from udeshi_api.errors import ApiError
from udeshi_api.schemas import (
    MAX_DURATION_SECONDS,
    BarOut,
    CancelOut,
    MarketDetailOut,
    MarketOut,
    OpenOrderOut,
    OrderBookOut,
    OrderIn,
    OrderOut,
    TradeOut,
)
from udeshi_api.serialization import (
    bar_out,
    book_out,
    market_detail_out,
    market_out,
)
from udeshi_api.settings import MAX_BOOK_DEPTH
from udeshi_markets.simulation import seconds

router = APIRouter(prefix="/api/markets", tags=["markets"])


@router.get("")
async def list_markets(sessions: Sessions, simulation_id: SimulationId = None) -> list[MarketOut]:
    session = sessions.resolve(simulation_id)
    exchange = session.simulation.exchange
    return [
        market_out(exchange, i, session.formats[i], session.fundamental(i))
        for i in range(exchange.instrument_count)
    ]


@router.get("/{symbol}")
async def get_market(
    symbol: str, sessions: Sessions, simulation_id: SimulationId = None
) -> MarketDetailOut:
    session = sessions.resolve(simulation_id)
    instrument = session.instrument(symbol)
    return market_detail_out(
        session.simulation.exchange,
        instrument,
        session.formats[instrument],
        session.fundamental(instrument),
    )


@router.get("/{symbol}/orderbook")
async def get_order_book(
    symbol: str,
    sessions: Sessions,
    depth: Annotated[int, Query(ge=1, le=MAX_BOOK_DEPTH)] = 10,
    simulation_id: SimulationId = None,
) -> OrderBookOut:
    session = sessions.resolve(simulation_id)
    instrument = session.instrument(symbol)
    simulation = session.simulation
    return book_out(
        simulation.exchange, instrument, depth, session.formats[instrument], simulation.now
    )


@router.get("/{symbol}/trades")
async def get_trades(
    symbol: str,
    sessions: Sessions,
    limit: Annotated[int, Query(ge=1, le=1_000)] = 50,
    participant_id: Annotated[
        int | None, Query(description="Only trades this participant bought or sold in.")
    ] = None,
    simulation_id: SimulationId = None,
) -> list[TradeOut]:
    """The tape, oldest first, with each trade's buyer and seller: the observer's view (agents
    see an anonymous tape). No order ids."""
    session = sessions.resolve(simulation_id)
    return session.trades(session.instrument(symbol), limit, participant_id)


@router.get("/{symbol}/history")
async def get_history(
    symbol: str,
    sessions: Sessions,
    interval_seconds: Annotated[
        float | None, Query(gt=0, le=MAX_DURATION_SECONDS, allow_inf_nan=False)
    ] = None,
    limit: Annotated[int, Query(ge=1, le=10_000)] = 500,
    after_seconds: Annotated[
        float | None,
        Query(
            ge=0,
            le=MAX_DURATION_SECONDS,
            allow_inf_nan=False,
            description="Only bars from the one that starts at (or contains) this time on.",
        ),
    ] = None,
    current: Annotated[
        bool | None,
        Query(description="End with the bar still forming. Default: only with after_seconds."),
    ] = None,
    simulation_id: SimulationId = None,
) -> list[BarOut]:
    """OHLCV bars, oldest first, at most the ``limit`` most recent. ``interval_seconds`` must be
    a whole multiple of the simulation's bar interval (the default). To keep a chart up to date,
    ask with ``after_seconds`` set to the start of the last bar you hold: the answer replaces
    that bar and adds the later ones."""
    session = sessions.resolve(simulation_id)
    instrument = session.instrument(symbol)
    factor = 1 if interval_seconds is None else session.factor(interval_seconds)
    if factor is None:
        base = session.simulation.config.bar_interval_ns
        raise ApiError(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "invalid_interval",
            f"interval must be a whole multiple of the bar interval ({base / 1e9:g} s)",
        )
    since = None if after_seconds is None else seconds(after_seconds)
    forming = since is not None if current is None else current
    bars = session.bars(instrument, factor, limit, since=since, forming=forming)
    fmt = session.formats[instrument]
    return [bar_out(bar, fmt) for bar in bars]


@router.get("/{symbol}/orders")
async def list_open_orders(
    symbol: str, sessions: Sessions, simulation_id: SimulationId = None
) -> list[OpenOrderOut]:
    """Your (the API user's) resting orders in this market."""
    return sessions.resolve(simulation_id).open_orders(symbol)


@router.post("/{symbol}/orders", status_code=status.HTTP_201_CREATED)
async def submit_order(symbol: str, order: OrderIn, session: ControlledMarket) -> OrderOut:
    """Submits an order as the API user, processed immediately at the current simulated time."""
    return session.submit(symbol, order)


@router.post("/{symbol}/flatten", status_code=status.HTTP_201_CREATED)
async def flatten(symbol: str, session: ControlledMarket) -> OrderOut:
    """Closes your position with a market order for the whole of it. On a thin book it can fill
    in part (``cancelled_quantity`` is what is left). 409 ``flat`` without a position."""
    return session.flatten(symbol)


@router.delete("/{symbol}/orders/{order_id}")
async def cancel_order(
    symbol: str,
    order_id: Annotated[int, Path(ge=1, le=(1 << 64) - 1)],
    session: ControlledMarket,
) -> CancelOut:
    """Cancels one of your resting orders."""
    return session.cancel(symbol, order_id)
