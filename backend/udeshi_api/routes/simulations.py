"""Simulation lifecycle: create, list, start / pause / resume / stop / reset, speed and step."""

from typing import Annotated

from fastapi import APIRouter, Query, Response, status

from udeshi_api.configs import market_configs, simulation_config
from udeshi_api.deps import ControlledSimulation, Sessions
from udeshi_api.errors import ApiError
from udeshi_api.experiment_schemas import AnalyticsOut, TimeseriesOut
from udeshi_api.schemas import (
    MAX_DURATION_SECONDS,
    EventIn,
    EventOut,
    InputsOut,
    MarketIn,
    SimulationCreate,
    SimulationCreatedOut,
    SimulationOut,
    SpeedIn,
    StepIn,
)
from udeshi_api.settings import Settings
from udeshi_markets.agents import PopulationConfig
from udeshi_markets.simulation import (
    EnvironmentConfig,
    SimulationConfig,
    seconds,
)

router = APIRouter(prefix="/api/simulations", tags=["simulations"])


def _config(body: SimulationCreate, settings: Settings) -> SimulationConfig:
    try:
        config = simulation_config(body, settings)
    except ValueError as error:
        raise _invalid(str(error)) from error
    per_instrument = -(-config.duration_ns // config.bar_interval_ns)  # Ceiling division.
    bars = per_instrument * len(config.instruments)
    if bars > settings.max_bars_per_simulation:
        raise _invalid(
            f"{len(config.instruments)} instruments x {per_instrument} bars = {bars} bars, more "
            f"than the limit of {settings.max_bars_per_simulation}: use a wider bar interval "
            "or a shorter duration"
        )
    return config


def _market(
    body: SimulationCreate, config: SimulationConfig
) -> tuple[PopulationConfig | None, EnvironmentConfig | None]:
    """The agent population and market environment requested (both None: neither)."""
    if body.agents is None and body.market is None:
        return None, None
    try:
        return market_configs(body.agents, body.market or MarketIn(), set(config.symbols))
    except ValueError as error:
        raise _invalid(str(error)) from error


def _invalid(message: str) -> ApiError:
    return ApiError(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_configuration", message)


@router.get("")
async def list_simulations(sessions: Sessions) -> list[SimulationOut]:
    return [s.describe(active=sessions.is_active(s)) for s in sessions.all()]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_simulation(body: SimulationCreate, sessions: Sessions) -> SimulationCreatedOut:
    """Creates a simulation and makes it the active one. The response alone carries its
    ``control_key``."""
    config = _config(body, sessions.settings)
    population, environment = _market(body, config)
    session = sessions.create(
        config,
        body.speed,
        population=population,
        environment=environment,
        warmup_ns=seconds(body.warmup_seconds),
        name=body.name,
    )
    return SimulationCreatedOut(
        **session.describe(active=True).model_dump(), control_key=session.control_key
    )


@router.get("/{simulation_id}")
async def get_simulation(simulation_id: str, sessions: Sessions) -> SimulationOut:
    session = sessions.get(simulation_id)
    return session.describe(active=sessions.is_active(session))


@router.delete("/{simulation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_simulation(session: ControlledSimulation, sessions: Sessions) -> Response:
    await sessions.delete(session.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{simulation_id}/start")
async def start(session: ControlledSimulation, sessions: Sessions) -> SimulationOut:
    session.start()
    return session.describe(active=sessions.is_active(session))


@router.post("/{simulation_id}/pause")
async def pause(session: ControlledSimulation, sessions: Sessions) -> SimulationOut:
    session.pause()
    return session.describe(active=sessions.is_active(session))


@router.post("/{simulation_id}/resume")
async def resume(session: ControlledSimulation, sessions: Sessions) -> SimulationOut:
    session.resume()
    return session.describe(active=sessions.is_active(session))


@router.post("/{simulation_id}/stop")
async def stop(session: ControlledSimulation, sessions: Sessions) -> SimulationOut:
    await session.stop()
    return session.describe(active=sessions.is_active(session))


@router.post("/{simulation_id}/reset")
async def reset(session: ControlledSimulation, sessions: Sessions) -> SimulationOut:
    await session.reset()
    return session.describe(active=sessions.is_active(session))


@router.post("/{simulation_id}/speed")
async def set_speed(
    session: ControlledSimulation, body: SpeedIn, sessions: Sessions
) -> SimulationOut:
    session.set_speed(body.speed)
    return session.describe(active=sessions.is_active(session))


@router.post("/{simulation_id}/step")
async def step(session: ControlledSimulation, body: StepIn, sessions: Sessions) -> SimulationOut:
    await session.step(body.events)
    return session.describe(active=sessions.is_active(session))


@router.get("/{simulation_id}/analytics")
async def get_analytics(simulation_id: str, sessions: Sessions) -> AnalyticsOut:
    """Market, microstructure and per-agent metrics of the run so far (simulations with agents
    or a market environment). Live sampling happens as the runner advances: markouts are read at
    the first sampling stop at or after their horizon."""
    return sessions.get(simulation_id).analytics()


@router.get("/{simulation_id}/timeseries")
async def get_timeseries(
    simulation_id: str,
    sessions: Sessions,
    symbol: Annotated[
        str | None, Query(description="Only this market's curves (default: every market's).")
    ] = None,
    after_seconds: Annotated[
        float | None,
        Query(
            ge=0,
            le=MAX_DURATION_SECONDS,
            allow_inf_nan=False,
            description="Only points later than this: ``kept_seconds`` of the last answer.",
        ),
    ] = None,
) -> TimeseriesOut:
    """How the run got where it is, sampled by the live analytics: each market's price, value,
    spread, depth, imbalance and volatility, and each strategy's P&L. At most 513 points however
    long the run."""
    after = None if after_seconds is None else seconds(after_seconds)
    return sessions.get(simulation_id).timeseries(symbol, after)


@router.post("/{simulation_id}/events", status_code=status.HTTP_201_CREATED)
async def cause_event(session: ControlledSimulation, body: EventIn) -> EventOut:
    """Causes an event in the market at the current simulated time, running or paused: public
    news, an unannounced shock, a forced market order or a spell of high volatility. The run
    stays deterministic: the event is digested and recorded (see the inputs endpoint)."""
    return session.cause(body)


@router.get("/{simulation_id}/events")
async def list_events(simulation_id: str, sessions: Sessions) -> list[EventOut]:
    """The events visitors caused in this run, oldest first."""
    return sessions.get(simulation_id).events.all()


@router.get("/{simulation_id}/inputs", response_model_exclude_none=True)
async def get_inputs(simulation_id: str, sessions: Sessions) -> InputsOut:
    """The configuration, every external input (orders, cancels and events) with its exact
    position, and the digest. ``python -m udeshi_api.replay`` reproduces the run from it."""
    return sessions.get(simulation_id).inputs()
