"""Service configuration, read from environment variables (prefix ``UDESHI_``)."""

import math
import os
from dataclasses import dataclass, field

DEFAULT_EXPERIMENT_WORKERS = min(4, os.cpu_count() or 1)

MAX_BOOK_DEPTH = 200
"""Deepest order book served, per side (the order-book endpoint's ``depth`` limit)."""


_BOOLEANS = {"true": True, "1": True, "false": False, "0": False}


def _float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    return default if raw is None else float(raw)


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    return default if raw is None else int(raw)


def _bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    value = raw.strip().lower()
    if value not in _BOOLEANS:
        raise ValueError(f"{name} must be true or false, not {raw!r}")
    return _BOOLEANS[value]


@dataclass(frozen=True, slots=True)
class Settings:
    tick_seconds: float = 0.05
    """Wall-clock interval at which live simulations advance and publish updates."""
    max_sessions: int = 8
    """Simulations kept in memory. Beyond this one is evicted (finished and unwatched ones
    first), or creation is refused if somebody is watching every one."""
    max_events_per_tick: int = 200_000
    """Cap on events processed per tick."""
    tick_budget_seconds: float = 0.025
    """Wall-clock time a tick (or one slice of a warm-up or of a long step) may spend advancing
    a simulation before the event loop gets to serve everything else."""
    idle_pause_seconds: float = 0.0
    """A running simulation with no stream client for this long stands still until one
    connects. 0: never, so a client that only polls sees time pass."""
    owned_simulations: bool = False
    """Whether changing a simulation or trading in it needs the control key its creator got."""
    max_streams: int = 0
    """WebSocket streams served at once, over all simulations (0: no limit)."""
    max_streams_per_simulation: int = 0
    """WebSocket streams served at once for one simulation (0: no limit)."""
    stream_queue_size: int = 512
    """Messages buffered per WebSocket client. A client that falls further behind is sent a
    fresh snapshot instead of the updates it missed."""
    stream_book_depth: int = 15
    """Levels per side in streamed books (at most the order-book endpoint's maximum)."""
    max_bars_per_simulation: int = 500_000
    """Cap on the OHLCV bars a simulation can produce (instruments x duration / bar interval),
    which bounds its memory and the work of closing bars when simulated time jumps."""
    trade_history_limit: int = 10_000
    """Recent trades kept per instrument for the tape endpoint and stream snapshots."""
    cors_origins: tuple[str, ...] = field(
        default=("http://localhost:3000", "http://127.0.0.1:3000")
    )
    database_url: str | None = None
    """Where experiment results are kept (a SQLAlchemy URL, e.g. postgresql+psycopg://...).
    None: an in-memory SQLite database, lost when the process exits."""
    experiment_workers: int = DEFAULT_EXPERIMENT_WORKERS
    """Processes that run experiment simulations, in parallel with the live markets."""
    max_unfinished_experiments: int = 0
    """Experiments queued or running at once; more are refused (0: no limit)."""

    def __post_init__(self) -> None:
        if not 0.001 <= self.tick_seconds <= 5.0:
            raise ValueError("tick_seconds must lie in [0.001, 5]")
        if self.max_sessions < 1:
            raise ValueError("max_sessions must be at least 1")
        if self.max_events_per_tick < 1:
            raise ValueError("max_events_per_tick must be at least 1")
        if not 0.001 <= self.tick_budget_seconds <= 5.0:
            raise ValueError("tick_budget_seconds must lie in [0.001, 5]")
        if not 0 <= self.idle_pause_seconds < math.inf:
            raise ValueError("idle_pause_seconds must be finite and not negative")
        for name in ("max_streams", "max_streams_per_simulation", "max_unfinished_experiments"):
            if getattr(self, name) < 0:
                raise ValueError(f"{name} must not be negative")
        if self.stream_queue_size < 1:
            raise ValueError("stream_queue_size must be at least 1")
        if not 1 <= self.stream_book_depth <= MAX_BOOK_DEPTH:
            # A negative depth would make every streamed book fail to build (and with it any
            # order request that publishes one, after its order had executed); 0 would stream
            # empty books.
            raise ValueError(f"stream_book_depth must lie in [1, {MAX_BOOK_DEPTH}]")
        if self.max_bars_per_simulation < 1:
            raise ValueError("max_bars_per_simulation must be at least 1")
        if self.trade_history_limit < 1:
            raise ValueError("trade_history_limit must be at least 1")
        if self.experiment_workers < 1:
            raise ValueError("experiment_workers must be at least 1")

    @classmethod
    def from_environment(cls) -> "Settings":
        # Defaults come from an instance: with slots, class attributes are slot descriptors.
        defaults = cls()
        origins = os.environ.get("UDESHI_CORS_ORIGINS")
        return cls(
            tick_seconds=_float("UDESHI_TICK_SECONDS", defaults.tick_seconds),
            max_sessions=_int("UDESHI_MAX_SESSIONS", defaults.max_sessions),
            max_events_per_tick=_int("UDESHI_MAX_EVENTS_PER_TICK", defaults.max_events_per_tick),
            tick_budget_seconds=_float("UDESHI_TICK_BUDGET_SECONDS", defaults.tick_budget_seconds),
            idle_pause_seconds=_float("UDESHI_IDLE_PAUSE_SECONDS", defaults.idle_pause_seconds),
            owned_simulations=_bool("UDESHI_OWNED_SIMULATIONS", defaults.owned_simulations),
            max_streams=_int("UDESHI_MAX_STREAMS", defaults.max_streams),
            max_streams_per_simulation=_int(
                "UDESHI_MAX_STREAMS_PER_SIMULATION", defaults.max_streams_per_simulation
            ),
            stream_queue_size=_int("UDESHI_STREAM_QUEUE_SIZE", defaults.stream_queue_size),
            stream_book_depth=_int("UDESHI_STREAM_BOOK_DEPTH", defaults.stream_book_depth),
            max_bars_per_simulation=_int("UDESHI_MAX_BARS", defaults.max_bars_per_simulation),
            trade_history_limit=_int("UDESHI_TRADE_HISTORY", defaults.trade_history_limit),
            database_url=os.environ.get("UDESHI_DATABASE_URL") or None,
            experiment_workers=_int("UDESHI_EXPERIMENT_WORKERS", defaults.experiment_workers),
            max_unfinished_experiments=_int(
                "UDESHI_MAX_UNFINISHED_EXPERIMENTS", defaults.max_unfinished_experiments
            ),
            cors_origins=(
                tuple(o.strip() for o in origins.split(",") if o.strip())
                if origins
                else defaults.cors_origins
            ),
        )
