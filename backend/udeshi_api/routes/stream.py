"""WebSocket stream of live market data for one simulation.

Protocol (server to client, JSON text frames):
  {"type": "snapshot", "simulation": {...}, "markets": [...]}   full state; replaces the client's
  {"type": "simulation", ...}   lifecycle state, simulated time, progress, requested
                                and achieved speed, warm-up, idle pause, viewers
  {"type": "book", ...}         order book for a symbol (the configured depth)
  {"type": "market", ...}       market summary for a symbol
  {"type": "trades", "symbol", "trades": [...]}              new public trades
  {"type": "bars", "symbol", "bars": [...], "omitted": n}    newly closed OHLCV bars
  {"type": "event", "kind", ...}   something a visitor did to the market
  {"type": "closed"}            the simulation was deleted; the server then closes the socket
A connection starts with a snapshot, then receives incremental updates once per runner tick.
A new snapshot arrives after a reset, at the end of a warm-up (during which only the status is
sent), or if the client fell so far behind that its buffer could not hold the updates. Client
messages (text or binary) are ignored.

With ``?format=2`` the same state travels in the compact encoding (see compact.py): one JSON
array per tick, with books and bars only for the client's focus, which it sets with
``?focus=ACME&interval_seconds=5`` and changes by sending
``{"type": "focus", "symbol": "NOVA", "interval_seconds": 60}``.
"""

import asyncio
import contextlib
import json
import logging
import math
from typing import Annotated

from fastapi import APIRouter, Depends, Query, WebSocket, WebSocketDisconnect

from udeshi_api.deps import get_sessions_ws
from udeshi_api.errors import ApiError
from udeshi_api.hub import Subscriber, encode
from udeshi_api.sessions import LiveSession, SessionManager

router = APIRouter(tags=["stream"])
logger = logging.getLogger("udeshi_api.stream")

# Application-defined WebSocket close codes (4000-4999).
CLOSE_UNKNOWN_SIMULATION = 4404
CLOSE_UNKNOWN_SYMBOL = 4400
CLOSE_UNKNOWN_FORMAT = 4400
CLOSE_TOO_MANY_STREAMS = 4429


@router.websocket("/api/simulations/{simulation_id}/stream")
async def stream(
    websocket: WebSocket,
    simulation_id: str,
    sessions: Annotated[SessionManager, Depends(get_sessions_ws)],
    symbols: Annotated[
        str | None, Query(description="Format 1 only. Comma-separated; default: all.")
    ] = None,
    stream_format: Annotated[str, Query(alias="format")] = "1",
    focus: Annotated[str | None, Query(description="Format 2: the symbol looked at.")] = None,
    interval_seconds: Annotated[
        str | None, Query(description="Format 2: the width of the bars sent.")
    ] = None,
) -> None:
    # Accept first: a close before the handshake completes reaches clients as an HTTP 403
    # with no code or reason, so they could not tell a missing simulation from a bad symbol.
    await websocket.accept()
    try:
        session = sessions.get(simulation_id)
    except ApiError as error:
        await _refuse(websocket, stream_format, CLOSE_UNKNOWN_SIMULATION, error.message)
        return
    if stream_format not in ("1", "2"):
        reason = f"unknown stream format: {stream_format[:20]}"
        await _refuse(websocket, stream_format, CLOSE_UNKNOWN_FORMAT, reason)
        return
    compact = stream_format == "2"
    requested: frozenset[str] | None = None
    if symbols and not compact:
        requested = frozenset(s.strip() for s in symbols.split(",") if s.strip())
        unknown = sorted(requested - set(session.simulation.config.symbols))
        if unknown:
            reason = f"unknown symbols: {', '.join(unknown)}"
            await _refuse(websocket, stream_format, CLOSE_UNKNOWN_SYMBOL, reason)
            return
    try:
        sessions.check_stream_capacity(session)
    except ApiError as error:
        await _refuse(websocket, stream_format, CLOSE_TOO_MANY_STREAMS, error.message)
        return

    # The subscriber's queue starts with the snapshot.
    subscriber = session.hub.subscribe(
        requested, focus=session.focus_on(focus, _number(interval_seconds)) if compact else None
    )
    try:
        session.publish_status()
        sender = asyncio.create_task(_forward(websocket, subscriber))
        receiver = asyncio.create_task(_receive(websocket, session, subscriber))
        done, pending = await asyncio.wait({sender, receiver}, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, WebSocketDisconnect):
                await task
        for task in done:
            failure = task.exception()
            if failure is not None and not isinstance(failure, WebSocketDisconnect):
                logger.error("stream %s failed", simulation_id, exc_info=failure)
    finally:
        session.hub.unsubscribe(subscriber)
        session.publish_status()
        # The client may already have gone, in which case there is nothing left to close:
        # Starlette reports that as WebSocketDisconnect (or RuntimeError if the close was sent).
        with contextlib.suppress(RuntimeError, WebSocketDisconnect):
            await websocket.close()


async def _refuse(websocket: WebSocket, stream_format: str, code: int, reason: str) -> None:
    """Says why in a message as well as in the close: some proxies (Render's among them) pass on
    messages but not the server's close, and the client would wait for ever."""
    message = encode({"type": "closed", "code": code, "reason": reason})
    with contextlib.suppress(RuntimeError, WebSocketDisconnect):  # The client may have gone.
        await websocket.send_text(f"[{message}]" if stream_format == "2" else message)
        await websocket.close(code=code, reason=reason)


async def _forward(websocket: WebSocket, subscriber: Subscriber) -> None:
    while True:
        message = await subscriber.queue.get()
        await websocket.send_text(message)
        if subscriber.closed and subscriber.queue.empty():
            return


async def _receive(websocket: WebSocket, session: LiveSession, subscriber: Subscriber) -> None:
    """Reads client frames of either kind, so that a disconnect is noticed promptly. Only a
    compact subscriber's changes of focus mean anything; everything else is ignored."""
    while True:
        message = await websocket.receive()
        if message["type"] == "websocket.disconnect":
            return
        if subscriber.focus is not None:
            _refocus(session, subscriber, message.get("text"))


def _refocus(session: LiveSession, subscriber: Subscriber, text: str | None) -> None:
    try:
        request = json.loads(text or "")
    except (ValueError, RecursionError):
        return
    if not isinstance(request, dict) or request.get("type") != "focus":
        return
    symbol = request.get("symbol")
    if not isinstance(symbol, str) or symbol not in session.simulation.config.symbols:
        return
    session.refocus(subscriber, session.focus_on(symbol, _number(request.get("interval_seconds"))))


def _number(value: object) -> float | None:
    """A client's number, given as one or as text; None for anything else."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        number = float(value)
    except (ValueError, OverflowError):
        return None
    return number if math.isfinite(number) and abs(number) < 1e9 else None
