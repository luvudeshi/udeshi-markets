"""Fan-out of live market data to WebSocket subscribers.

Each subscriber has a bounded queue, and publishing never blocks, so one slow client can
neither stall the simulation nor grow memory without bound. A client is never left with a
silent gap, though. Updates are published one batch per tick, and when a subscriber's queue
cannot take a whole batch, its queued messages are discarded and replaced by a single fresh
``snapshot`` of the current state. The client then rebuilds its view from that snapshot, which
already includes everything it missed. The same happens to every subscriber after a reset.

A subscriber with a focus takes the compact format (see compact.py): one frame per tick instead
of one message per update, built for what it is looking at.
"""

import asyncio
import json
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from udeshi_api.compact import Focus

Message = dict[str, Any]
SnapshotFactory = Callable[[frozenset[str] | None], Message]
CompactSnapshotFactory = Callable[[Focus], str]

FRAME_BACKLOG = 64
"""Most frames queued for a compact subscriber (a few seconds' worth) before it is resynced."""


_encoder = json.JSONEncoder(separators=(",", ":"))  # json.dumps would build one per message.


def encode(message: Message) -> str:
    return _encoder.encode(message)


@dataclass(eq=False)
class Subscriber:
    queue: asyncio.Queue[str]
    symbols: frozenset[str] | None  # None: every symbol.
    focus: Focus | None = None  # Set: compact frames for this focus, for every symbol.
    resyncs: int = 0  # Times this subscriber fell behind and was sent a fresh snapshot.
    closed: bool = field(default=False)

    def wants(self, symbol: str | None) -> bool:
        return symbol is None or self.symbols is None or symbol in self.symbols


class StreamHub:
    def __init__(
        self,
        queue_size: int,
        snapshot: SnapshotFactory,
        compact_snapshot: CompactSnapshotFactory | None = None,
        on_subscribe: Callable[[], None] | None = None,
    ) -> None:
        """``on_subscribe`` is called whenever a subscriber arrives, before its snapshot."""
        self._queue_size = queue_size
        self._snapshot = snapshot
        self._compact_snapshot = compact_snapshot
        self._on_subscribe = on_subscribe
        self._subscribers: set[Subscriber] = set()
        self._watched_at = time.monotonic()

    def subscribe(
        self, symbols: frozenset[str] | None, *, focus: Focus | None = None
    ) -> Subscriber:
        """Registers a subscriber whose queue starts with a snapshot of the current state, so
        every later update follows it in order. With ``focus``, it takes compact frames."""
        subscriber = Subscriber(asyncio.Queue(maxsize=self._queue_size), symbols, focus)
        self._subscribers.add(subscriber)  # First, so the snapshot counts it as a viewer.
        try:
            if self._on_subscribe is not None:
                self._on_subscribe()
            subscriber.queue.put_nowait(self._snapshot_text(subscriber))
        except BaseException:
            self._subscribers.discard(subscriber)
            raise
        return subscriber

    def unsubscribe(self, subscriber: Subscriber) -> None:
        self._subscribers.discard(subscriber)
        self._watched_at = time.monotonic()

    @property
    def subscriber_count(self) -> int:
        return len(self._subscribers)

    @property
    def watched_at(self) -> float:
        """When (``time.monotonic``) the last subscriber left; when the hub was created, if
        there has been none."""
        return self._watched_at

    def has_subscribers(self, *, compact: bool) -> bool:
        """Whether anyone takes the compact format (or, with False, format 1)."""
        return any((s.focus is not None) is compact for s in self._subscribers)

    def publish(self, batch: Sequence[tuple[Message, str | None]]) -> None:
        """Queues one tick's updates, each ``(message, symbol)`` (symbol None: for everyone).
        A subscriber whose queue cannot take its share of the batch is resynchronised."""
        if not self._subscribers or not batch:
            return
        encoded: dict[int, str] = {}  # Each message is serialised once, for all subscribers.
        for subscriber in self._subscribers:
            if subscriber.closed or subscriber.focus is not None:
                continue
            wanted = [index for index, (_, symbol) in enumerate(batch) if subscriber.wants(symbol)]
            if not wanted:
                continue
            if subscriber.queue.qsize() + len(wanted) > self._queue_size:
                self._resync(subscriber)
                continue
            for index in wanted:
                text = encoded.get(index)
                if text is None:
                    text = encoded[index] = encode(batch[index][0])
                subscriber.queue.put_nowait(text)

    def publish_frame(self, render: Callable[[Focus], str | None]) -> None:
        """Queues one tick's compact frame, as ``render`` gives it for each subscriber's focus
        (None: nothing new for it). A subscriber too far behind is resynchronised."""
        backlog = min(self._queue_size, FRAME_BACKLOG)
        for subscriber in self._subscribers:
            if subscriber.closed or subscriber.focus is None:
                continue
            text = render(subscriber.focus)
            if text is None:
                continue
            if subscriber.queue.qsize() >= backlog:
                self._resync(subscriber)
            else:
                subscriber.queue.put_nowait(text)

    def refocus(self, subscriber: Subscriber, focus: Focus, text: str) -> None:
        """Changes what a compact subscriber is looking at, and queues ``text``, the new focus's
        current state."""
        if subscriber.closed:
            return
        subscriber.focus = focus
        if subscriber.queue.full():
            self._resync(subscriber)
        else:
            subscriber.queue.put_nowait(text)

    def resync_all(self) -> None:
        """Replaces every subscriber's pending updates with a fresh snapshot (after a reset,
        when the previous state no longer applies)."""
        for subscriber in self._subscribers:
            if not subscriber.closed:
                self._resync(subscriber)

    def close(self) -> None:
        """Tells every subscriber the stream has ended."""
        message = encode({"type": "closed"})
        for subscriber in self._subscribers:
            if subscriber.queue.full():
                _clear(subscriber.queue)  # The final message must always fit.
            subscriber.queue.put_nowait(message if subscriber.focus is None else f"[{message}]")
            subscriber.closed = True

    def _resync(self, subscriber: Subscriber) -> None:
        _clear(subscriber.queue)
        subscriber.queue.put_nowait(self._snapshot_text(subscriber))
        subscriber.resyncs += 1

    def _snapshot_text(self, subscriber: Subscriber) -> str:
        if subscriber.focus is None:
            return encode(self._snapshot(subscriber.symbols))
        assert self._compact_snapshot is not None, "this hub serves format 1 only"
        return self._compact_snapshot(subscriber.focus)


def _clear(queue: asyncio.Queue[str]) -> None:
    while not queue.empty():
        queue.get_nowait()
