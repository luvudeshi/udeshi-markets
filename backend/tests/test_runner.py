"""The live runner's pacing across pause and resume, its per-tick limits, its warm-up, its idle
pause, and its task."""

from __future__ import annotations

import asyncio
import itertools
import math
import statistics
from collections.abc import Callable, Mapping

import pytest

from udeshi_api.runner import LiveRunner
from udeshi_api.sessions import LiveSession
from udeshi_api.settings import Settings
from udeshi_markets.agents import market_simulation
from udeshi_markets.analytics import MarketObserver, run_observed
from udeshi_markets.simulation import (
    MILLISECOND,
    SECOND,
    InstrumentConfig,
    Participant,
    Simulation,
    SimulationConfig,
    SimulationContext,
    SimulationState,
)

pytestmark = pytest.mark.anyio

CONFIG = SimulationConfig(instruments=(InstrumentConfig("ACME", 1.0),), duration_ns=100 * SECOND)
TICK = 0.001


class WallClock:
    """A wall clock that moves only when told to: by the session once per tick (the runner's
    sleep), and by whatever a test says takes time."""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class Worker(Participant):
    """Has an event every ``every`` nanoseconds, each taking ``cost`` seconds of wall time."""

    def __init__(self, clock: WallClock, *, every: int = MILLISECOND, cost: float = 0.0) -> None:
        super().__init__(1)
        self._clock = clock
        self._every = every
        self._cost = cost

    def on_start(self, ctx: SimulationContext) -> None:
        ctx.wakeup(self._every)

    def on_wakeup(self, ctx: SimulationContext, tag: str) -> None:
        self._clock.now += self._cost
        ctx.wakeup(self._every)


class ScriptedSession:
    """The runner's Paced protocol around a real simulation. On each tick it records what the
    runner did, then runs that tick's scripted action, if any. The first tick only starts the
    clock: a runner that runs at once credits the simulation with no time."""

    def __init__(
        self,
        simulation: Simulation,
        clock: WallClock,
        *,
        ticks: int,
        script: Mapping[int, Callable[[Simulation], None]] | None = None,
        speed: float = 1000.0,
        warmup_ns: int = 0,
        viewers: int = 0,
    ) -> None:
        self._simulation = simulation
        self._clock = clock
        self._script = script or {}
        self._ticks = ticks
        self._speed = speed
        self.warmup_ns = warmup_ns
        self.viewers = viewers
        self.seen: list[tuple[int, int]] = []  # (simulated time, events processed) per tick.
        self.ended: list[float] = []  # When each tick's work was done.
        self.done = asyncio.Event()

    @property
    def id(self) -> str:
        return "scripted"

    @property
    def simulation(self) -> Simulation:
        return self._simulation

    @property
    def speed(self) -> float:
        return self._speed

    def publish_changes(self) -> None:
        if self.done.is_set():
            return
        self.ended.append(self._clock.now)
        self.seen.append((self._simulation.now, self._simulation.summary().events_processed))
        action = self._script.get(len(self.seen))
        if action is not None:
            action(self._simulation)
        self._clock.now += TICK
        if len(self.seen) == self._ticks:
            self.done.set()

    def record_failure(self, error: BaseException) -> None:
        raise AssertionError("the runner failed") from error


def runner_of(
    session: ScriptedSession,
    clock: WallClock,
    *,
    max_events_per_tick: int = 1_000_000,
    budget_seconds: float = math.inf,
    idle_pause_seconds: float = 0.0,
    turn: asyncio.Lock | None = None,
) -> LiveRunner:
    return LiveRunner(
        session,
        tick_seconds=TICK,
        max_events_per_tick=max_events_per_tick,
        budget_seconds=budget_seconds,
        idle_pause_seconds=idle_pause_seconds,
        turn=turn,
        clock=clock,
        work_clock=clock,
    )


async def run_ticks(session: ScriptedSession, runner: LiveRunner) -> None:
    runner.start()
    await asyncio.wait_for(session.done.wait(), timeout=10)
    await runner.stop()


async def test_paused_wall_time_is_never_credited_to_the_simulation() -> None:
    clock = WallClock()
    simulation = Simulation(CONFIG, track_changes=True)
    simulation.start()
    script = {4: Simulation.pause, 7: Simulation.resume}
    session = ScriptedSession(simulation, clock, script=script, ticks=9)
    await run_ticks(session, runner_of(session, clock))
    # Three running ticks of one simulated second, three paused ones, then two more running
    # ones: the paused time must not reappear as a jump when the simulation resumes.
    assert [now // SECOND for now, _ in session.seen] == [0, 1, 2, 3, 3, 3, 3, 4, 5]


async def test_each_tick_processes_at_most_the_event_cap() -> None:
    clock = WallClock()
    simulation = Simulation(CONFIG, lambda: [Worker(clock)], track_changes=True)
    simulation.start()
    session = ScriptedSession(simulation, clock, ticks=4)
    await run_ticks(session, runner_of(session, clock, max_events_per_tick=100))
    # Each one-second tick could reach 1,000 events; the cap allows 100, and the clock stays
    # at the last processed event instead of jumping to the tick's target time.
    assert session.seen == [(0, 0), *((n * 100 * MILLISECOND, n * 100) for n in (1, 2, 3))]
    assert simulation.state is SimulationState.RUNNING


async def test_a_slow_host_falls_behind_without_ticks_growing_longer() -> None:
    """The death spiral: on a host that cannot keep up, a tick that must catch up on all the
    time the last one took is longer than that one, and so on until nothing else runs."""
    clock = WallClock()
    # One event per simulated millisecond, each taking 0.1 ms: at 100x, ten times too slow.
    simulation = Simulation(CONFIG, lambda: [Worker(clock, cost=1e-4)], track_changes=True)
    simulation.start()
    session = ScriptedSession(simulation, clock, ticks=300, speed=100.0)
    runner = runner_of(session, clock, budget_seconds=0.02)
    speeds: list[float | None] = []
    record = session.publish_changes

    def publish() -> None:
        speeds.append(runner.effective_speed)
        record()

    session.publish_changes = publish  # type: ignore[method-assign]
    await run_ticks(session, runner)
    starts = [0.0, *(ended + TICK for ended in session.ended)]
    longest = max(ended - start for start, ended in zip(starts, session.ended, strict=False))
    # The credit of four ticks at 100x is 400 events, 0.04 s: the budget stops it at 0.02 s,
    # to within the slice of 64 events (6.4 ms) that it is checked after.
    assert 0.02 <= longest <= 0.0265
    # What was achieved is reported: about 9.5 of the 10x this host can do at most.
    assert speeds[-1] is not None
    achieved = (session.seen[-1][0] - session.seen[-76][0]) / SECOND
    assert speeds[-1] == pytest.approx(achieved / (session.ended[-1] - session.ended[-76]), 0.02)
    assert 9.0 < speeds[-1] < 10.0


async def test_markets_on_one_server_take_turns_with_requests_in_between() -> None:
    """Markets that tick in one pass of the event loop hold requests up for all their budgets
    together. With a shared turn, the loop gets to serve a request between any two of them."""
    passes = 0

    async def count_passes() -> None:
        nonlocal passes
        while True:
            passes += 1
            await asyncio.sleep(0)

    counter = asyncio.create_task(count_passes())
    clock = WallClock()
    worked: list[int] = []  # The pass each tick of any market was in.
    turn = asyncio.Lock()
    runs = []
    for _ in range(4):
        simulation = Simulation(CONFIG, track_changes=True)
        simulation.start()
        session = ScriptedSession(simulation, clock, ticks=20, speed=1.0)
        record = session.publish_changes

        def publish(record: Callable[[], None] = record) -> None:
            worked.append(passes)
            record()

        session.publish_changes = publish  # type: ignore[method-assign]
        runs.append(run_ticks(session, runner_of(session, clock, turn=turn)))
    await asyncio.gather(*runs)
    counter.cancel()
    # A request takes several passes: read, handled, answered. (The first 60 ticks, before the
    # first of the markets is stopped, which cuts its last pause short.) The rest between two
    # ticks is real time, so one in which the host ran something else holds fewer.
    gaps = [after - before for before, after in itertools.pairwise(worked[:60])]
    assert min(gaps) > 0
    assert statistics.median(gaps) > 5


async def test_the_effective_speed_is_the_requested_one_on_a_fast_host() -> None:
    clock = WallClock()
    simulation = Simulation(CONFIG, lambda: [Worker(clock)], track_changes=True)
    simulation.start()
    session = ScriptedSession(simulation, clock, ticks=1000, speed=5.0)
    runner = runner_of(session, clock)
    assert runner.effective_speed is None
    await run_ticks(session, runner)
    assert runner.effective_speed == 5.0


async def test_the_effective_speed_is_not_measured_across_a_change_of_speed() -> None:
    """Else 100x after 10x is reported as slowly gathering pace, on a host that keeps up."""
    clock = WallClock()
    simulation = Simulation(CONFIG, lambda: [Worker(clock)], track_changes=True)
    simulation.start()
    reported: list[float | None] = []

    def quicken(_: Simulation) -> None:
        session._speed = 100.0
        reported.append(runner.effective_speed)  # Before it has run at it at all.

    session = ScriptedSession(simulation, clock, ticks=1200, speed=5.0, script={600: quicken})
    runner = runner_of(session, clock)
    record = session.publish_changes

    def publish() -> None:
        reported.append(runner.effective_speed)
        record()

    session.publish_changes = publish  # type: ignore[method-assign]
    await run_ticks(session, runner)
    assert set(reported) == {None, 5.0, 100.0}
    assert reported[599:603] == [5.0, None, None, None]


async def test_a_warm_up_runs_ahead_of_the_clock_and_stops_exactly_at_its_end() -> None:
    clock = WallClock()
    simulation = Simulation(CONFIG, lambda: [Worker(clock, cost=1e-4)], track_changes=True)
    simulation.start()
    session = ScriptedSession(simulation, clock, ticks=6, speed=1.0, warmup_ns=500 * MILLISECOND)
    await run_ticks(session, runner_of(session, clock, budget_seconds=0.02))
    # Slices of 20 ms (four times 64 events of 0.1 ms) to the warm-up's end...
    assert session.seen[:2] == [(256 * MILLISECOND, 256), (500 * MILLISECOND, 500)]
    # ...and from there at the requested speed: about one simulated millisecond per tick.
    assert [events for _, events in session.seen[2:]] == [501, 502, 503, 504]


async def test_pacing_and_limits_change_neither_the_digest_nor_the_samples() -> None:
    config = SimulationConfig(duration_ns=60 * SECOND, seed=3)
    expected = market_simulation(config)
    reference = MarketObserver(expected)
    run_observed(expected, reference)

    clock = WallClock()
    simulation = market_simulation(config, track_changes=True)
    session = ScriptedSession(simulation, clock, ticks=10_000, speed=7777.0, warmup_ns=20 * SECOND)
    session.observer = observer = MarketObserver(simulation)  # type: ignore[attr-defined]
    simulation.start()
    runner = runner_of(session, clock, max_events_per_tick=100)
    runner.start()
    while runner.running:
        await asyncio.sleep(0.01)
    assert simulation.state is SimulationState.COMPLETED
    assert simulation.digest == expected.digest
    assert observer.times == reference.times
    assert observer.mid_after == reference.mid_after


async def test_an_unwatched_simulation_stands_still_and_resumes_without_a_jump() -> None:
    clock = WallClock()
    simulation = Simulation(CONFIG, track_changes=True)
    simulation.start()
    session = ScriptedSession(simulation, clock, ticks=7)
    runner = runner_of(session, clock, idle_pause_seconds=2.5 * TICK)
    runner.start()
    while not runner.idle:
        await asyncio.sleep(0)
    # Three ticks within the limit; then the one that finds it exceeded advances nothing.
    assert [now // SECOND for now, _ in session.seen] == [0, 1, 2, 2]
    clock.now += 1000.0
    session.viewers = 1
    runner.wake()
    assert not runner.idle
    await asyncio.wait_for(session.done.wait(), timeout=10)
    await runner.stop()
    assert [now // SECOND for now, _ in session.seen][4:] == [2, 3, 4]


async def test_a_watched_or_paused_simulation_is_never_idle() -> None:
    clock = WallClock()
    for viewers, script in ((1, {}), (0, {1: Simulation.pause})):
        simulation = Simulation(CONFIG, track_changes=True)
        simulation.start()
        session = ScriptedSession(simulation, clock, ticks=20, viewers=viewers, script=script)
        await run_ticks(session, runner_of(session, clock, idle_pause_seconds=2.5 * TICK))


async def test_starting_a_running_runner_keeps_one_task() -> None:
    session = LiveSession("single", CONFIG, 1.0, Settings(tick_seconds=0.01))

    def runner_tasks() -> list[asyncio.Task[object]]:
        return [t for t in asyncio.all_tasks() if t.get_name() == "simulation-single"]

    session.start()
    session.pause()
    session.resume()  # Starts the runner again, which must be a no-op while it runs.
    session.runner.start()
    assert len(runner_tasks()) == 1
    await session.close()
    await asyncio.sleep(0)
    assert [t for t in runner_tasks() if not t.done()] == []
