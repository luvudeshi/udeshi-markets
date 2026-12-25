"""The compact stream encoding (``?format=2``; docs/api.md, "Compact format").

It carries the same state as format 1 in roughly a quarter to two fifths of the bytes:

- one text frame per tick, holding a JSON array of every message of that tick;
- book levels, trades and bars as arrays instead of objects;
- books and bars only for the symbol the client is looking at (its focus), with the bars at the
  interval its chart shows, so the browser neither aggregates nor polls for them;
- status, market summaries and the leaderboard as changes: only the fields that differ from the
  last ones sent. After any snapshot the next ones are complete again, because the snapshot's
  receiver never saw what they would be changes from.
"""

from __future__ import annotations

import json
from collections.abc import Hashable, Iterable, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from udeshi_api.events import event_fields
from udeshi_api.serialization import PriceFormat, market_fields
from udeshi_markets import LevelView, Side
from udeshi_markets.simulation import Bar, ChangeSet, PublicTrade, to_seconds

if TYPE_CHECKING:
    from udeshi_api.sessions import LiveSession

Message = dict[str, Any]
Row = list[Any]

FOCUS_BARS = 150
"""Most recent bars sent for the focus, forming bar included: what the chart first frames. The
history endpoint serves the older ones."""
SNAPSHOT_TRADES = 100
"""Most recent trades per symbol in a snapshot, as in format 1."""

_ABSENT = object()

_encode = json.JSONEncoder(separators=(",", ":")).encode


@dataclass(frozen=True, slots=True)
class Focus:
    """What one client is looking at: an instrument, and the width of the bars its chart shows
    as a multiple of the simulation's bar interval."""

    instrument: int
    factor: int = 1


def encode_frame(messages: Iterable[Message]) -> str:
    return f"[{','.join(_encode(message) for message in messages)}]"


def level_rows(side: Sequence[LevelView], fmt: PriceFormat) -> list[Row]:
    """``[price, price_ticks, quantity, orders, cumulative_quantity]`` per level, best first."""
    rows = []
    cumulative = 0
    for level in side:
        cumulative += level.quantity
        price = fmt.price(level.price)
        rows.append([price, level.price, level.quantity, level.order_count, cumulative])
    return rows


def trade_row(trade: PublicTrade, fmt: PriceFormat, parties: tuple[int, int] | None) -> Row:
    """``[trade_id, time_seconds, price, price_ticks, quantity, side, buyer, seller]``, with
    side 1 when the buyer was the aggressor and -1 when the seller was."""
    buyer, seller = (None, None) if parties is None else parties
    side = 1 if trade.aggressor_side is Side.BUY else -1
    price = fmt.price(trade.price)
    time_seconds = to_seconds(trade.time)
    return [trade.trade_id, time_seconds, price, trade.price, trade.quantity, side, buyer, seller]


def bar_row(bar: Bar, fmt: PriceFormat) -> Row:
    """``[start, end, open, high, low, close, volume, trade_count, vwap]``."""
    return [
        to_seconds(bar.start),
        to_seconds(bar.end),
        fmt.price(bar.open),
        fmt.price(bar.high),
        fmt.price(bar.low),
        fmt.price(bar.close),
        bar.volume,
        bar.trade_count,
        fmt.fractional(bar.vwap),
    ]


class _Changes:
    """Reduces successive versions of a flat object to the fields that changed."""

    def __init__(self) -> None:
        self._sent: dict[Hashable, Message] = {}

    def since_last(self, key: Hashable, current: Message, identity: str) -> Message | None:
        """The fields of ``current`` that differ from the previous version sent under ``key``,
        always with its ``identity`` field; all of them the first time, None if none differ."""
        previous = self._sent.get(key)
        self._sent[key] = current
        if previous is None:
            return current
        changed = {k: v for k, v in current.items() if v != previous.get(k, _ABSENT)}
        return {identity: current[identity], **changed} if changed else None

    def forget(self) -> None:
        self._sent.clear()


class CompactStream:
    """Builds one session's format 2 frames."""

    def __init__(self, session: LiveSession) -> None:
        self._session = session
        self._changes = _Changes()

    def snapshot(self, focus: Focus) -> str:
        """The first frame of a connection, and the one that replaces a client's state after a
        reset or when it fell behind."""
        self._changes.forget()
        session = self._session
        simulation = session.simulation
        markets = [
            {
                "symbol": symbol,
                "market": self._market(instrument),
                "trades": self._trades(simulation.recorder.trades(instrument, SNAPSHOT_TRADES)),
            }
            for instrument, symbol in enumerate(simulation.config.symbols)
        ]
        message = {
            "type": "snapshot",
            "run": session.run,
            "bar_interval_seconds": to_seconds(simulation.config.bar_interval_ns),
            "simulation": session.status_fields(),
            "markets": markets,
            "focus": self._focus(focus),
            "agents": session.views.leaderboard_fields(),
            "news": [item.model_dump() for item in session.recent_news()],
            "events": [event_fields(event) for event in session.recent_events()],
        }
        return encode_frame([message])

    def status(self, message: Message) -> CompactFrame:
        """A frame with nothing but the status."""
        return CompactFrame(self, self._status(message), frozenset(), {})

    def _status(self, message: Message) -> list[str]:
        changed = self._changes.since_last("status", message, "type")
        return [] if changed is None else [_encode(changed)]

    def focus(self, focus: Focus) -> str:
        """The answer to a change of focus: the book and the recent bars now looked at."""
        return encode_frame([{"type": "focus", **self._focus(focus)}])

    def frame(
        self,
        changes: ChangeSet,
        status: Message | None,
        announcements: Sequence[Message],
        leaderboard: Message | None,
    ) -> CompactFrame:
        """One tick's updates. ``status``, ``announcements`` (news and the like) and
        ``leaderboard`` are format 1 messages, or None when there is nothing new."""
        symbols = self._session.simulation.config.symbols
        shared = list(announcements)
        trades: dict[int, list[PublicTrade]] = {}
        for trade in changes.trades:
            trades.setdefault(trade.instrument, []).append(trade)
        for instrument in sorted(changes.instruments | trades.keys()):
            market = self._changes.since_last(instrument, self._market(instrument), "symbol")
            if market is not None:
                shared.append({"type": "market", **market})
            if instrument in trades:
                traded = trades[instrument]
                streamed = traded[-self._session.stream_trades :]
                message: Message = {
                    "type": "trades",
                    "symbol": symbols[instrument],
                    "trades": self._trades(streamed),
                }
                if len(streamed) < len(traded):
                    message["omitted"] = len(traded) - len(streamed)
                shared.append(message)
        if leaderboard is not None:
            rows = [
                self._changes.since_last(("agent", agent["id"]), agent, "id")
                for agent in leaderboard["agents"]
            ]
            shared.append({"type": "agents", "agents": [row for row in rows if row is not None]})

        # The first bar that can have changed, per instrument: the earliest one closed since the
        # last tick, else the forming one if something traded in it.
        bars: dict[int, int | None] = dict.fromkeys(trades)
        for bar in changes.bars:
            start = bars.get(bar.instrument)
            bars[bar.instrument] = bar.start if start is None else min(start, bar.start)
        texts = [] if status is None else self._status(status)
        texts.extend(_encode(message) for message in shared)
        return CompactFrame(self, texts, changes.instruments, bars)

    def focused_updates(
        self, focus: Focus, books: frozenset[int], bars: dict[int, int | None]
    ) -> list[Message]:
        instrument = focus.instrument
        symbol = self._session.simulation.config.symbols[instrument]
        messages: list[Message] = []
        if instrument in books or instrument in bars:
            messages.append({"type": "book", "symbol": symbol, **self._book(instrument)})
        if instrument in bars:
            since = bars[instrument]
            if since is None:
                forming = self._session.simulation.recorder.forming_bar(instrument)
                since = None if forming is None else forming.start
            messages.append(
                {
                    "type": "bars",
                    "symbol": symbol,
                    "interval_seconds": self._interval(focus),
                    "bars": self._bars(focus, since),
                }
            )
        return messages

    def _interval(self, focus: Focus) -> float:
        return to_seconds(self._session.simulation.config.bar_interval_ns * focus.factor)

    def _focus(self, focus: Focus) -> Message:
        return {
            "symbol": self._session.simulation.config.symbols[focus.instrument],
            "interval_seconds": self._interval(focus),
            "book": self._book(focus.instrument),
            "bars": self._bars(focus, None),
        }

    def _bars(self, focus: Focus, since: int | None) -> list[Row]:
        fmt = self._session.formats[focus.instrument]
        bars = self._session.bars(
            focus.instrument, focus.factor, FOCUS_BARS, since=since, forming=True
        )
        return [bar_row(bar, fmt) for bar in bars]

    def _book(self, instrument: int) -> Message:
        simulation = self._session.simulation
        exchange = simulation.exchange
        fmt = self._session.formats[instrument]
        snapshot = exchange.book_snapshot(instrument, self._session.book_depth)
        return {
            "time_seconds": to_seconds(simulation.now),
            "bids": level_rows(snapshot.bids, fmt),
            "asks": level_rows(snapshot.asks, fmt),
            "best_bid": fmt.maybe_price(exchange.best_bid(instrument)),
            "best_ask": fmt.maybe_price(exchange.best_ask(instrument)),
            "midprice": fmt.fractional(exchange.midprice(instrument)),
            "spread": fmt.maybe_price(exchange.spread(instrument)),
        }

    def _market(self, instrument: int) -> Message:
        return market_fields(
            self._session.simulation.exchange,
            instrument,
            self._session.formats[instrument],
            self._session.fundamental(instrument),
        )

    def _trades(self, trades: Iterable[PublicTrade]) -> list[Row]:
        session = self._session
        return [
            trade_row(
                trade,
                session.formats[trade.instrument],
                session.counterparties.of(trade.instrument, trade.trade_id),
            )
            for trade in trades
        ]


class CompactFrame:
    """One tick's frame: what every client gets, encoded once, then each focus's own part,
    encoded once per distinct focus."""

    def __init__(
        self,
        stream: CompactStream,
        shared: list[str],
        books: frozenset[int],
        bars: dict[int, int | None],
    ) -> None:
        self._stream = stream
        self._shared = shared
        self._books = books
        self._bars = bars
        self._texts: dict[Focus, str | None] = {}

    def text(self, focus: Focus) -> str | None:
        """The frame for a client with this focus; None if nothing in it changed."""
        if focus not in self._texts:
            own = self._stream.focused_updates(focus, self._books, self._bars)
            parts = [*self._shared, *(_encode(message) for message in own)]
            self._texts[focus] = f"[{','.join(parts)}]" if parts else None
        return self._texts[focus]
