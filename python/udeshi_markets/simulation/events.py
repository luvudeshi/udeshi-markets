"""Events and the deterministic event queue.

Events are ordered by (simulated time, insertion sequence). The sequence breaks ties in FIFO
order, so the processing order is fully determined by the order in which events were scheduled.
"""

import heapq
from dataclasses import dataclass

from udeshi_markets._engine import OrderType, SelfTradePrevention, Side, TimeInForce

# Ranges of the engine's integer types (engine/include/udeshi/types.hpp).
INT64_MIN, INT64_MAX = -(1 << 63), (1 << 63) - 1
UINT32_MAX = (1 << 32) - 1
UINT64_MAX = (1 << 64) - 1


def require_int(name: str, value: object, low: int, high: int) -> None:
    if not isinstance(value, int) or isinstance(value, bool):
        raise TypeError(f"{name} must be an int, not {type(value).__name__}")
    if not low <= value <= high:
        raise ValueError(f"{name} {value} is outside [{low}, {high}]")


@dataclass(frozen=True, slots=True)
class OrderIntent:
    """What a participant wants to submit. Prices are in ticks; the owner and timestamp are
    filled in by the simulation when the order reaches the exchange."""

    instrument: int
    side: Side
    quantity: int
    order_type: OrderType = OrderType.LIMIT
    price: int = 0
    time_in_force: TimeInForce = TimeInForce.GOOD_TILL_CANCEL
    self_trade_prevention: SelfTradePrevention = SelfTradePrevention.ALLOW

    def __post_init__(self) -> None:
        # Values must fit the engine's C++ types, so that a bad intent fails here, in the
        # participant's own call, rather than in the middle of event dispatch. Values that fit
        # but break the exchange's rules (a zero quantity, an off-grid price) are rejected by the
        # exchange, with a reason, like any other order.
        if (
            type(self.instrument) is int
            and 0 <= self.instrument <= UINT32_MAX
            and type(self.quantity) is int
            and INT64_MIN <= self.quantity <= INT64_MAX
            and type(self.price) is int
            and INT64_MIN <= self.price <= INT64_MAX
            and type(self.side) is Side
            and type(self.order_type) is OrderType
            and type(self.time_in_force) is TimeInForce
            and type(self.self_trade_prevention) is SelfTradePrevention
        ):
            return  # The usual case, settled at once. Otherwise, say what is wrong:
        require_int("instrument", self.instrument, 0, UINT32_MAX)
        require_int("quantity", self.quantity, INT64_MIN, INT64_MAX)
        require_int("price", self.price, INT64_MIN, INT64_MAX)
        for name, value, kind in (
            ("side", self.side, Side),
            ("order_type", self.order_type, OrderType),
            ("time_in_force", self.time_in_force, TimeInForce),
            ("self_trade_prevention", self.self_trade_prevention, SelfTradePrevention),
        ):
            if not isinstance(value, kind):
                raise TypeError(f"{name} must be a {kind.__name__}, not {type(value).__name__}")


# The next three never leave the kernel, which builds one per event: they are not frozen, because
# a frozen dataclass takes almost three times as long to build.
@dataclass(slots=True)
class OrderArrival:
    """An order reaching the exchange."""

    participant_id: int
    intent: OrderIntent


@dataclass(slots=True)
class CancelArrival:
    """A cancel request reaching the exchange."""

    participant_id: int
    instrument: int
    order_id: int


@dataclass(slots=True)
class Wakeup:
    """A timer a participant scheduled for itself."""

    participant_id: int
    tag: str
    encoded_tag: bytes  # As digested.


@dataclass(frozen=True, slots=True)
class News:
    """A public announcement about one instrument. ``impact`` is the change it caused in the
    log fundamental value (positive news: ``impact`` > 0). ``external`` tells observers that
    someone outside the simulation published it; no strategy looks at it."""

    time: int
    instrument: int
    impact: float
    headline: str
    external: bool = False

    @property
    def sentiment(self) -> int:
        """+1 for positive news, -1 for negative, 0 for news that moved nothing."""
        return (self.impact > 0) - (self.impact < 0)


@dataclass(frozen=True, slots=True)
class NewsArrival:
    """A news item reaching every participant."""

    news: News


Event = OrderArrival | CancelArrival | Wakeup | NewsArrival


ScheduledEvent = tuple[int, int, Event]
"""(simulated time, sequence, event)."""


class EventQueue:
    """Min-heap of events keyed by (time, sequence)."""

    __slots__ = ("_heap", "_next_sequence")

    def __init__(self) -> None:
        self._heap: list[ScheduledEvent] = []
        self._next_sequence = 0

    def push(self, time: int, event: Event) -> None:
        if type(time) is not int or not 0 <= time <= INT64_MAX:  # Never before time zero.
            require_int("event time", time, 0, INT64_MAX)
        # The sequence is unique, so tuples never fall through to comparing events.
        heapq.heappush(self._heap, (time, self._next_sequence, event))
        self._next_sequence += 1

    def pop(self) -> ScheduledEvent:
        return heapq.heappop(self._heap)

    def pop_until(self, time: int) -> ScheduledEvent | None:
        """The next event, if it is due at or before ``time``."""
        heap = self._heap
        return heapq.heappop(heap) if heap and heap[0][0] <= time else None

    def peek_time(self) -> int | None:
        return self._heap[0][0] if self._heap else None

    def __len__(self) -> int:
        return len(self._heap)
