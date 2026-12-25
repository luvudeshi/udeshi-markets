"""Running experiments for the API.

Every (sweep point, seed) is one job for a pool of worker processes (spawned, not forked), so
experiments never compete with the live markets for the event loop. The service awaits the jobs
with ``asyncio.wrap_future`` and stores each run as it finishes, so progress is visible and a
crash loses only unfinished runs. A failed run fails the experiment, with its error recorded
and logged. Experiments take turns: at most one job per worker is in the pool, and each time a
worker is free the experiment that has waited longest submits its next run, so a long experiment
does not hold up a short one. Cancelling stops every job not yet started; a job already running
finishes in its worker and is discarded.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import multiprocessing
import secrets
from concurrent.futures import Future, ProcessPoolExecutor

from fastapi import status

from udeshi_api.configs import market_configs
from udeshi_api.errors import ApiError, not_found
from udeshi_api.experiment_schemas import ExperimentIn
from udeshi_api.storage import ExperimentRecord, ExperimentStore, RunRecord
from udeshi_markets.agents import market_simulation
from udeshi_markets.analytics import RunAnalytics
from udeshi_markets.experiments import (
    ExperimentResult,
    ExperimentSpec,
    RunResult,
    run_once,
    sweep,
)
from udeshi_markets.simulation import DEFAULT_INSTRUMENTS, InstrumentConfig, seconds

logger = logging.getLogger("udeshi_api.experiments")


def build_specs(body: ExperimentIn) -> list[ExperimentSpec]:
    """The experiment's points, in sweep order."""
    try:
        instruments = (
            DEFAULT_INSTRUMENTS
            if body.instruments is None
            else tuple(
                InstrumentConfig(i.symbol, i.reference_price, i.tick_size) for i in body.instruments
            )
        )
        population, environment = market_configs(
            body.agents, body.market, {i.symbol for i in instruments}
        )
        assert population is not None  # Experiments always have agents.
        spec = ExperimentSpec(
            name=body.name,
            instruments=instruments,
            duration_ns=seconds(body.duration_seconds),
            order_latency_ns=round(body.order_latency_ms * 1_000_000),
            initial_cash=body.initial_cash,
            population=population,
            environment=environment,
            runs=body.runs,
            base_seed=body.base_seed,
            sample_interval_ns=seconds(body.sample_interval_seconds),
            markout_ns=seconds(body.markout_seconds),
        )
        return sweep(spec, {path: list(values) for path, values in (body.sweep or {}).items()})
    except (ValueError, TypeError) as error:
        raise _invalid(error) from error


def validated_specs(body: ExperimentIn) -> list[ExperimentSpec]:
    """``build_specs``, with every point built once (agents and environment included) so that an
    invalid setting is rejected here, not in a worker. For a large sweep this takes a while, so
    the service calls it in a thread; the simulations never leave that thread."""
    points = build_specs(body)
    try:
        for point in points:
            market_simulation(
                point.simulation_config(point.base_seed),
                point.population,
                point.environment_config(),
            )
    except (ValueError, TypeError) as error:
        raise _invalid(error) from error
    return points


def _invalid(error: Exception) -> ApiError:
    return ApiError(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_configuration", str(error))


def results_from(record: ExperimentRecord, runs: list[RunRecord]) -> list[ExperimentResult]:
    """The stored runs as library results, one per point, so the library's own summaries,
    comparisons and CSV export apply. Only scalar metrics are stored, not the per-run detail."""
    specs = build_specs(ExperimentIn.model_validate(record.request))
    results = []
    for point, spec in enumerate(specs):
        empty = RunAnalytics((), (), (), spec.sample_interval_ns, spec.markout_ns)
        stored = tuple(
            RunResult(
                experiment=run.label,
                seed=run.seed,
                parameters=run.parameters,
                metrics=run.metrics,
                analytics=empty,
                digest=run.digest,
                wall_seconds=run.wall_seconds,
            )
            for run in runs
            if run.point == point
        )
        results.append(ExperimentResult(spec, stored))
    return results


class ExperimentService:
    def __init__(self, store: ExperimentStore, workers: int, max_unfinished: int = 0) -> None:
        """``max_unfinished`` limits the experiments queued or running at once (0: no limit)."""
        self.store = store
        self.workers = workers
        self.max_unfinished = max_unfinished
        # One permit per job in the pool. Waiters are served in order, and an experiment waits
        # for one permit at a time, which is what makes experiments take turns.
        self._turns = asyncio.Semaphore(workers)
        self._pool: ProcessPoolExecutor | None = None
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._accepting = 0  # Submissions being validated and stored.

    async def start(self) -> None:
        interrupted = await asyncio.to_thread(self.store.mark_interrupted)
        if interrupted:
            logger.warning("%d experiments were interrupted by a restart", interrupted)

    async def shutdown(self) -> None:
        for task in list(self._tasks.values()):
            task.cancel()
        for task in list(self._tasks.values()):
            with contextlib.suppress(asyncio.CancelledError):
                await task
        if self._pool is not None:
            pool, self._pool = self._pool, None
            await asyncio.to_thread(pool.shutdown, True, cancel_futures=True)
        await asyncio.to_thread(self.store.close)

    # ---- Requests ------------------------------------------------------------------------------
    async def submit(self, body: ExperimentIn) -> ExperimentRecord:
        if 0 < self.max_unfinished <= len(self._tasks) + self._accepting:
            raise ApiError(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "queue_full",
                f"{self.max_unfinished} experiments are already waiting or running: "
                "try again when one has finished",
            )
        self._accepting += 1
        try:
            return await self._accept(body)
        finally:
            self._accepting -= 1

    async def _accept(self, body: ExperimentIn) -> ExperimentRecord:
        specs = await asyncio.to_thread(validated_specs, body)
        experiment_id = secrets.token_hex(6)
        record = await asyncio.to_thread(
            self.store.create,
            experiment_id,
            name=body.name,
            label=specs[0].name,
            request=body.model_dump(mode="json"),
            sweep=None if body.sweep is None else {k: list(v) for k, v in body.sweep.items()},
            points=len(specs),
            runs_total=sum(spec.runs for spec in specs),
        )
        task = asyncio.create_task(
            self._run(experiment_id, specs), name=f"experiment-{experiment_id}"
        )
        self._tasks[experiment_id] = task
        task.add_done_callback(lambda _: self._tasks.pop(experiment_id, None))
        logger.info("experiment %s queued: %d runs", experiment_id, record.runs_total)
        return record

    async def get(self, experiment_id: str) -> ExperimentRecord:
        record = await asyncio.to_thread(self.store.get, experiment_id)
        if record is None:
            raise not_found("unknown_experiment", f"no experiment with id '{experiment_id}'")
        return record

    async def all(self) -> list[ExperimentRecord]:
        return await asyncio.to_thread(self.store.all)

    async def runs(self, experiment_id: str) -> list[RunRecord]:
        await self.get(experiment_id)
        return await asyncio.to_thread(self.store.runs, experiment_id)

    async def results(self, experiment_id: str) -> tuple[ExperimentRecord, list[ExperimentResult]]:
        record = await self.get(experiment_id)
        runs = await asyncio.to_thread(self.store.runs, experiment_id)
        return record, results_from(record, runs)

    async def cancel(self, experiment_id: str) -> ExperimentRecord:
        await self.get(experiment_id)
        task = self._tasks.get(experiment_id)
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        return await self.get(experiment_id)

    async def delete(self, experiment_id: str) -> None:
        await self.cancel(experiment_id)
        await asyncio.to_thread(self.store.delete, experiment_id)

    # ---- Execution -----------------------------------------------------------------------------
    def _executor(self) -> ProcessPoolExecutor:
        if self._pool is None:
            context = multiprocessing.get_context("spawn")
            self._pool = ProcessPoolExecutor(max_workers=self.workers, mp_context=context)
        return self._pool

    async def _run(self, experiment_id: str, specs: list[ExperimentSpec]) -> None:
        store = self.store
        try:
            async with asyncio.TaskGroup() as group:
                started = False
                for point, spec in enumerate(specs):
                    for seed in spec.seeds():
                        await self._turns.acquire()
                        job = self._submit(spec, seed)
                        group.create_task(self._store_run(experiment_id, point, spec, job))
                        if not started:
                            started = True
                            await asyncio.to_thread(store.set_status, experiment_id, "running")
            await asyncio.to_thread(store.set_status, experiment_id, "completed")
            logger.info("experiment %s completed", experiment_id)
        except asyncio.CancelledError:
            await asyncio.shield(asyncio.to_thread(store.set_status, experiment_id, "cancelled"))
            logger.info("experiment %s cancelled", experiment_id)
            raise
        except Exception as failure:
            # A failed run ends the task group, which reports it (and its fellows) as a group.
            error = failure.exceptions[0] if isinstance(failure, ExceptionGroup) else failure
            logger.error("experiment %s failed", experiment_id, exc_info=error)
            await asyncio.to_thread(
                store.set_status, experiment_id, "failed", error=f"{type(error).__name__}: {error}"
            )

    def _submit(self, spec: ExperimentSpec, seed: int) -> Future[RunResult]:
        """Hands one run to the pool, for a turn already taken. The turn is given back when the
        worker is done with it, even if the experiment has been cancelled by then."""
        loop = asyncio.get_running_loop()
        try:
            job: Future[RunResult] = self._executor().submit(run_once, spec, seed)
        except BaseException:
            self._turns.release()
            raise
        job.add_done_callback(lambda _: loop.call_soon_threadsafe(self._turns.release))
        return job

    async def _store_run(
        self, experiment_id: str, point: int, spec: ExperimentSpec, job: Future[RunResult]
    ) -> None:
        result = await asyncio.wrap_future(job)  # A run's exception surfaces here.
        run = RunRecord(
            point=point,
            label=spec.label,
            seed=result.seed,
            parameters=result.parameters,
            metrics=result.metrics,
            digest=result.digest,
            wall_seconds=result.wall_seconds,
        )
        await asyncio.to_thread(self.store.add_run, experiment_id, run)
