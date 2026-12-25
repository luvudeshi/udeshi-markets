"""Real-time pacing of a simulation for live viewing.

The simulation kernel has no notion of wall-clock time. The runner is a presentation layer on
top: every tick it measures the wall-clock time actually elapsed (not the nominal sleep), asks
the simulation to process events up to ``now + elapsed * speed``, and publishes what changed.
Headless runs and experiments never use it.

A tick is bounded in wall-clock time as well as in events, because the event loop also serves
every request and stream. If the simulation cannot keep up with the requested speed, it falls
behind: the lateness is dropped, never added to the next tick (which would then be later still,
and so on without end), and ``effective_speed`` reports what was achieved. Correctness is
unaffected, because event order never depends on pacing.

Simulations that share a server also share a ``turn``: only one of them works at a time, and the
event loop serves requests before the next one does. Four busy markets thus make each other
slower, but hold a request up for no longer than one does.

A simulation with a warm-up first runs to it as fast as the same budget allows. One that nobody
watches can be left idle: it stays running, but its clock stands still until somebody returns.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import math
import time
from collections import deque
from collections.abc import Callable
from typing import Protocol

from udeshi_api.events import VisitorEvents
from udeshi_markets.analytics import MarketObserver
from udeshi_markets.simulation import SECOND, Simulation, SimulationState

logger = logging.getLogger("udeshi_api.runner")

SLICE_EVENTS = 64
"""Events processed between two looks at the wall clock (about 1 ms on a fast core)."""
SLICE_BARS = 1_000
"""Bars closed between two looks at the wall clock, however few events there are."""
MAX_ELAPSED_TICKS = 4
"""Wall-clock time credited to one tick, at most: a tick that comes later than this is late, and
the rest of its lateness is dropped."""
REST_SECONDS = 0.001
"""Least pause between two bursts of work (never more than a tick), in which the event loop can
take a request through all its stages."""
SPEED_WINDOW_SECONDS = 2.0
"""Wall-clock window over which the achieved speed is measured."""

_WATCHERS = (MarketObserver, VisitorEvents)
"""What may ask for the clock to stop (``next_stop``) so that it can look (``observe``)."""

_FINISHED = frozenset({SimulationState.STOPPED, SimulationState.COMPLETED, SimulationState.FAILED})


class Paced(Protocol):
    """What the runner needs from a live session."""

    @property
    def id(self) -> str: ...
    @property
    def simulation(self) -> Simulation: ...
    @property
    def speed(self) -> float: ...
    @property
    def warmup_ns(self) -> int: ...
    @property
    def viewers(self) -> int: ...
    def publish_changes(self) -> None: ...
    def record_failure(self, error: BaseException) -> None: ...


class LiveRunner:
    def __init__(
        self,
        session: Paced,
        *,
        tick_seconds: float,
        max_events_per_tick: int,
        budget_seconds: float = math.inf,
        idle_pause_seconds: float = 0.0,
        turn: asyncio.Lock | None = None,
        clock: Callable[[], float] = time.perf_counter,
        work_clock: Callable[[], float] = time.perf_counter,
    ) -> None:
        """``budget_seconds`` is the wall-clock time one tick may spend advancing the
        simulation, by ``work_clock``; ``clock`` paces the ticks. (Not the event loop's own
        clock, which some loops update only between callbacks.) After ``idle_pause_seconds``
        without a viewer the simulation stands still (0: never). Runners given the same
        ``turn`` tick one at a time."""
        self._session = session
        self._tick = tick_seconds
        self._max_events = max_events_per_tick
        self._budget = budget_seconds
        self._idle_pause = idle_pause_seconds
        self._turn = turn or asyncio.Lock()
        self._clock = clock
        self._work_clock = work_clock
        self._task: asyncio.Task[None] | None = None
        self._idle = False
        self._wake = asyncio.Event()
        self._unwatched_since: float | None = None
        self._pace: deque[tuple[float, int]] = deque()  # (wall-clock, simulated) times.
        self._paced_at = session.speed  # What ``_pace`` was measured at.

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    @property
    def idle(self) -> bool:
        """True while the simulation stands still because nobody watches it."""
        return self._idle and self.running

    @property
    def effective_speed(self) -> float | None:
        """Simulated seconds per wall-clock second over the last SPEED_WINDOW_SECONDS. None
        until there is enough of it to measure (at the present speed: what was done at another
        says nothing about it), and whenever the runner is not pacing."""
        if len(self._pace) < 2 or self._paced_at != self._session.speed:
            return None
        (began, first), (ended, last) = self._pace[0], self._pace[-1]
        wall = ended - began
        if wall < SPEED_WINDOW_SECONDS / 4:
            return None
        return float(f"{(last - first) / SECOND / wall:.3g}")

    def wake(self) -> None:
        """Somebody is watching, or asked the simulation to run: ends an idle pause, and starts
        the wait for the next one afresh."""
        self._unwatched_since = None
        self._idle = False
        self._wake.set()

    def start(self) -> None:
        self.wake()
        if not self.running:
            self._pace.clear()
            self._task = asyncio.create_task(self._run(), name=f"simulation-{self._session.id}")

    def cancel(self) -> asyncio.Task[None] | None:
        """Requests cancellation without waiting. Returns the task if it was still running.
        The runner never awaits between advancing the simulation and publishing, so it cannot
        be interrupted half-way through a tick."""
        task, self._task = self._task, None
        if task is None or task.done():
            return None
        task.cancel()
        return task

    async def stop(self) -> None:
        task = self.cancel()
        if task is not None:
            with contextlib.suppress(asyncio.CancelledError):
                await task

    def _advance(self, simulation: Simulation, target: int) -> None:
        """Advances towards ``target``, within the tick's budgets of events and wall-clock time.
        The clock also stops at each time the analytics observer (its samples and markout
        horizons) or the visitors' events (the price some time after one) need to look."""
        observer = getattr(self._session, "observer", None)
        if not isinstance(observer, MarketObserver):
            observer = None
        visitors = getattr(self._session, "events", None)
        watchers = [w for w in (observer, visitors) if isinstance(w, _WATCHERS)]
        deadline = self._work_clock() + self._budget
        events = self._max_events
        config = simulation.config
        longest = max(1, SLICE_BARS // len(config.instruments)) * config.bar_interval_ns
        while simulation.state is SimulationState.RUNNING:
            stop = min([target, *(watcher.next_stop() for watcher in watchers)])
            until = min(stop, simulation.now + longest)
            limit = min(SLICE_EVENTS, events)
            processed = simulation.run_until(until, max_events=limit)
            events -= processed
            arrived = processed < limit  # Else more events may be due at or before ``until``.
            if arrived:
                for watcher in watchers:
                    watcher.observe()
            if (arrived and until >= target) or events <= 0 or self._work_clock() >= deadline:
                break
        if observer is not None and simulation.state in _FINISHED:
            observer.finish()

    def _abandoned(self) -> bool:
        """True once a running simulation has had no viewer for the idle pause."""
        running = self._session.simulation.state is SimulationState.RUNNING
        if not self._idle_pause or self._session.viewers or not running:
            self._unwatched_since = None
            return False
        now = self._clock()
        if self._unwatched_since is None:
            self._unwatched_since = now
        return now - self._unwatched_since >= self._idle_pause

    async def _stand_still(self) -> None:
        self._idle = True
        self._pace.clear()
        self._session.publish_changes()
        logger.info("simulation %s is idle: nobody watches it", self._session.id)
        self._wake.clear()
        await self._wake.wait()

    def _measure_pace(self, now: float, simulated: int) -> None:
        self._pace.append((now, simulated))
        while len(self._pace) > 2 and now - self._pace[1][0] >= SPEED_WINDOW_SECONDS:
            self._pace.popleft()

    async def _run(self) -> None:
        session = self._session
        simulation = session.simulation
        last = self._clock()
        pause = self._tick
        rest = min(self._tick, REST_SECONDS)
        try:
            while True:
                await asyncio.sleep(pause)
                if self._abandoned():
                    await self._stand_still()
                    last = self._clock()  # The idle time is not credited to the simulation.
                    continue
                async with self._turn:
                    began = self._work_clock()
                    now = self._clock()
                    previous, last = last, now
                    warming = False
                    if simulation.state is not SimulationState.RUNNING:
                        self._pace.clear()
                    elif simulation.now < session.warmup_ns:
                        self._advance(simulation, session.warmup_ns)
                        warming = simulation.now < session.warmup_ns
                        last = self._clock()  # The market opens at the end of the warm-up.
                    else:
                        if self._paced_at != session.speed:
                            self._pace.clear()
                            self._paced_at = session.speed
                        if not self._pace:
                            self._pace.append((previous, simulation.now))
                        elapsed = min(now - previous, MAX_ELAPSED_TICKS * self._tick)
                        advance = round(elapsed * session.speed * SECOND)
                        self._advance(simulation, simulation.now + advance)
                        self._measure_pace(now, simulation.now)
                    session.publish_changes()
                    if simulation.state in _FINISHED:
                        logger.info("simulation %s %s", session.id, simulation.state.value)
                        return
                    spent = self._work_clock() - began
                    pause = 0.0 if warming else max(0.0, self._tick - spent - rest)
                    await asyncio.sleep(rest)  # Before anyone else's turn.
        except asyncio.CancelledError:
            raise
        except Exception as error:  # A participant or engine failure ends this session only.
            logger.exception("live runner for simulation %s failed", session.id)
            session.record_failure(error)
