"""Live simulation sessions and their registry.

Concurrency model: every route handler is ``async`` and runs on the single asyncio event loop,
as does each session's LiveRunner. The engine is therefore only ever called from one thread,
with no locking, which is what its single-threaded design requires. (A synchronous ``def``
handler would run in a thread pool and break this, so none exist.)
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import logging
import secrets
import time
from collections import OrderedDict
from collections.abc import Callable, Sequence
from datetime import UTC, datetime

from fastapi import status

from udeshi_api.compact import CompactStream, Focus
from udeshi_api.counterparties import Counterparties
from udeshi_api.errors import ApiError, not_found
from udeshi_api.events import VisitorEvents, event_fields, input_out
from udeshi_api.experiment_schemas import AnalyticsOut, TimeseriesOut
from udeshi_api.hub import Message, StreamHub, Subscriber
from udeshi_api.manual import MANUAL_TRADER_ID as MANUAL_TRADER_ID  # Re-exported.
from udeshi_api.manual import ManualTrader
from udeshi_api.participants import (
    STATUS_NAMES,
    ParticipantViews,
    news_out,
    reason_name,
    strategy_name,
)
from udeshi_api.runner import REST_SECONDS, SLICE_EVENTS, LiveRunner
from udeshi_api.schemas import (
    AccountFillOut,
    AgentDetailOut,
    AgentOut,
    AgentsIn,
    CancelOut,
    EventIn,
    EventOut,
    FillOut,
    InputsOut,
    InstrumentIn,
    MarketIn,
    NewsOut,
    OpenOrderOut,
    OrderIn,
    OrderOut,
    PairIn,
    PortfolioOut,
    SimulationCreate,
    SimulationOut,
    SimulationSummaryOut,
    StateName,
    TradeOut,
)
from udeshi_api.serialization import (
    Fields,
    PriceFormat,
    bar_fields,
    book_fields,
    market_fields,
    open_order_out,
    recent_bars,
    trade_fields,
)
from udeshi_api.settings import Settings
from udeshi_api.timeseries import timeseries_out
from udeshi_markets import (
    MAX_ORDER_QUANTITY,
    OrderType,
    SelfTradePrevention,
    Side,
    TimeInForce,
)
from udeshi_markets.agents import PopulationConfig, market_simulation
from udeshi_markets.analytics import MarketObserver, Timeline, analyze
from udeshi_markets.simulation import (
    Bar,
    CancelStatus,
    ChangeSet,
    EnvironmentConfig,
    MarketEnvironment,
    OrderIntent,
    Participant,
    PublicTrade,
    Simulation,
    SimulationConfig,
    SimulationState,
    SimulationStateError,
    to_seconds,
)

logger = logging.getLogger("udeshi_api.sessions")

STARTING_SECONDS = 30.0
"""How long after its creation a simulation that was not started yet counts as about to be."""
SNAPSHOT_TRADES = 100
"""Most recent trades per symbol in a stream snapshot."""
SNAPSHOT_BARS = 100
"""Most recent closed bars per symbol in a stream snapshot."""
STREAM_BAR_LIMIT = 1_000
"""Most bars per symbol in one ``bars`` update; earlier ones are counted in ``omitted``."""
STREAM_TRADE_LIMIT = 1_000
"""Most trades per symbol in one ``trades`` update (and never more than the tape keeps);
earlier ones are counted in ``omitted``."""
SNAPSHOT_NEWS = 20
"""Most recent news items in a stream snapshot."""
SNAPSHOT_EVENTS = 20
"""Most recent visitor events in a stream snapshot."""
LEADERBOARD_SECONDS = 1.0
"""Wall-clock interval between ``agents`` leaderboard messages (sent only when it changed)."""

_FINISHED = frozenset({SimulationState.STOPPED, SimulationState.COMPLETED, SimulationState.FAILED})

_SIDES = {"buy": Side.BUY, "sell": Side.SELL}
_TIME_IN_FORCE = {"gtc": TimeInForce.GOOD_TILL_CANCEL, "ioc": TimeInForce.IMMEDIATE_OR_CANCEL}
_STP = {
    "allow": SelfTradePrevention.ALLOW,
    "cancel_resting": SelfTradePrevention.CANCEL_RESTING,
    "cancel_incoming": SelfTradePrevention.CANCEL_INCOMING,
}
_STATE_NAMES: dict[SimulationState, StateName] = {
    SimulationState.CREATED: "created",
    SimulationState.RUNNING: "running",
    SimulationState.PAUSED: "paused",
    SimulationState.STOPPED: "stopped",
    SimulationState.COMPLETED: "completed",
    SimulationState.FAILED: "failed",
}


class LiveSession:
    """One simulation being run in real time, with its runner and stream hub."""

    def __init__(
        self,
        session_id: str,
        config: SimulationConfig,
        speed: float,
        settings: Settings,
        *,
        population: PopulationConfig | None = None,
        environment: EnvironmentConfig | None = None,
        warmup_ns: int = 0,
        name: str | None = None,
        turn: asyncio.Lock | None = None,
    ):
        """With ``population``, trading agents share the market with the API user (in
        ``environment``, which is then required). With only ``environment``, the market has
        fundamental values and exogenous events but no agents. Once started, the simulation
        first runs to ``warmup_ns`` as fast as it can. Sessions given the same ``turn`` tick
        one at a time."""
        if population is not None and environment is None:
            raise ValueError("agents need a market environment")
        self._id = session_id
        self.created_at = datetime.now(UTC)
        self.config = config
        self.population = population
        self.environment_config = environment
        self._speed = speed
        self._settings = settings
        self.name = name
        self.warmup_ns = warmup_ns
        self.control_key = secrets.token_urlsafe(16)
        self.error: str | None = None
        self._trader = ManualTrader()
        self._step: object | None = None  # Identifies the step in progress, if any.
        self._quiet = False  # Whether updates were withheld (in a warm-up) since the last one.

        def participants() -> list[Participant]:
            self._trader = ManualTrader()
            return [self._trader]

        if population is not None and environment is not None:
            self._simulation = market_simulation(
                config, population, environment, extra=participants, track_changes=True
            )
        elif environment is not None:
            market = environment
            self._simulation = Simulation(
                config,
                participants,
                environment=lambda: MarketEnvironment(market),
                track_changes=True,
            )
        else:
            self._simulation = Simulation(config, participants, track_changes=True)
        self.formats = [PriceFormat(instrument.tick_size) for instrument in config.instruments]
        self.counterparties = Counterparties(self._simulation, settings.trade_history_limit)
        self.events = VisitorEvents(self._simulation, self.formats)
        self.timeline = Timeline(self._simulation, strategy_name) if self.has_market else None
        self.observer = self._new_observer()
        self.views = ParticipantViews(self._simulation, self.formats, sharpe=self._sharpe)
        self._last_status: Message | None = None
        self.clock: Callable[[], float] = time.monotonic  # Paces leaderboard messages.
        self._leaderboard_at: float | None = None
        self._last_leaderboard: list[Message] | None = None
        # A batch can hold more trades than the tape (and the counterparty ledger) keeps; only
        # the ones still recorded are streamed, so every streamed trade names both sides.
        self.stream_trades = min(STREAM_TRADE_LIMIT, settings.trade_history_limit)
        self.book_depth = settings.stream_book_depth
        self.run = 0
        """How many times the session was reset: bars and trades of one run never mix with
        another's."""
        self._compact = CompactStream(self)
        self.runner = LiveRunner(
            self,
            tick_seconds=settings.tick_seconds,
            max_events_per_tick=settings.max_events_per_tick,
            budget_seconds=settings.tick_budget_seconds,
            idle_pause_seconds=settings.idle_pause_seconds,
            turn=turn,
        )
        self.hub = StreamHub(
            settings.stream_queue_size,
            self.snapshot_message,
            self._compact.snapshot,
            self._watched,
        )

    # ---- Paced protocol ----------------------------------------------------------------------
    @property
    def id(self) -> str:
        return self._id

    @property
    def simulation(self) -> Simulation:
        return self._simulation

    @property
    def speed(self) -> float:
        return self._speed

    @property
    def viewers(self) -> int:
        return self.hub.subscriber_count

    def _watched(self) -> None:
        """A viewer arrived: its snapshot follows."""
        self.runner.wake()
        if self.viewers == 1:  # That snapshot tells everyone there is to tell the status.
            self._last_status = self.status_message()

    def record_failure(self, error: BaseException) -> None:
        self.error = f"{type(error).__name__}: {error}"
        if self._simulation.state in (SimulationState.RUNNING, SimulationState.PAUSED):
            self._simulation.stop()
        self.publish_changes()

    # ---- Lookups -----------------------------------------------------------------------------
    @property
    def trader(self) -> ManualTrader:
        return self._trader

    @property
    def has_market(self) -> bool:
        """True when the session has agents or a market environment."""
        return self.environment_config is not None

    def fundamental(self, instrument: int) -> float | None:
        """The environment's hidden value in currency (the observer's view; None if there is no
        environment). Before the start it is the reference price, where the environment starts."""
        environment = self._simulation.environment
        if environment is None:
            return None
        if self._simulation.state is SimulationState.CREATED:
            spec = self.config.instruments[instrument]
            return spec.reference_price_ticks * spec.tick_size
        return environment.fundamental(instrument)

    def agents(self) -> list[AgentOut]:
        return self.views.leaderboard()

    def trade(self, trade: PublicTrade) -> TradeOut:
        """A tape entry with its buyer and seller (the observer's view)."""
        return TradeOut.model_validate(self._trade_fields(trade))

    def trades(
        self, instrument: int, limit: int, participant_id: int | None = None
    ) -> list[TradeOut]:
        """The ``limit`` most recent trades (of one participant's, if given), oldest first."""
        recorder = self._simulation.recorder
        if participant_id is None:
            return [self.trade(t) for t in recorder.trades(instrument, limit)]
        ids = self.counterparties.trades_of(instrument, participant_id, limit)
        tape = recorder.trades(instrument, self._settings.trade_history_limit) if ids else ()
        return [self.trade(t) for t in tape if t.trade_id in ids]

    # ---- Analytics ---------------------------------------------------------------------------
    def _new_observer(self) -> MarketObserver | None:
        # One observer for the session's lifetime: the kernel resets it with the simulation. It
        # keeps only running aggregates and a bounded timeline, so a long run does not grow it
        # (512 MB instances).
        if self.timeline is None:
            return None
        return MarketObserver(self._simulation, record=False, sink=self.timeline)

    def _sharpe(self, participant_id: int) -> float | None:
        # Kept up to date by the observer as samples arrive: the leaderboard's cost does not
        # grow with the length of the run.
        observer = self.observer
        return None if observer is None else observer.sharpe_ratio(participant_id)

    def analytics(self) -> AnalyticsOut:
        """Market, microstructure and agent metrics so far (needs a market environment)."""
        observer = self.observer
        if observer is None:
            raise _no_analytics()
        result = analyze(observer)
        return AnalyticsOut(
            time_seconds=to_seconds(self._simulation.now),
            interval_seconds=to_seconds(observer.interval_ns),
            markout_seconds=to_seconds(observer.markout_ns),
            samples=observer.samples,
            market=list(result.market),
            microstructure=list(result.microstructure),
            agents=list(result.agents),
        )

    def timeseries(self, symbol: str | None, after: int | None) -> TimeseriesOut:
        """The course of the run so far (needs a market environment)."""
        if self.timeline is None:
            raise _no_analytics()
        instruments = None if symbol is None else [self.instrument(symbol)]
        shown = range(len(self.formats)) if instruments is None else instruments
        return timeseries_out(
            self.timeline.view(shown, after),
            self.run,
            [(self.config.symbols[i], self.formats[i]) for i in shown],
        )

    def agent(self, agent_id: int) -> AgentDetailOut:
        return self.views.detail(agent_id)

    def news(self, limit: int) -> list[NewsOut]:
        symbols = self.config.symbols
        return [news_out(item, symbols) for item in self._simulation.recent_news(limit)]

    def recent_news(self) -> list[NewsOut]:
        """The news items a snapshot carries."""
        return self.news(SNAPSHOT_NEWS)

    def recent_events(self) -> list[EventOut]:
        """The visitors' events a snapshot carries."""
        return self.events.all()[-SNAPSHOT_EVENTS:]

    def bars(
        self,
        instrument: int,
        factor: int,
        limit: int,
        *,
        since: int | None = None,
        forming: bool = False,
    ) -> list[Bar]:
        """The ``limit`` most recent bars ``factor`` bar intervals wide, from the one containing
        ``since`` on; with ``forming``, the one still open is the last."""
        recorder = self._simulation.recorder
        started = self._simulation.state is not SimulationState.CREATED
        return recent_bars(
            recorder.bars(instrument),
            self._simulation.config.bar_interval_ns,
            factor,
            limit,
            since=since,
            forming=recorder.forming_bar(instrument) if forming and started else None,
        )

    def factor(self, interval_seconds: float) -> int | None:
        """How many bar intervals ``interval_seconds`` is, or None if not a whole number."""
        base = self._simulation.config.bar_interval_ns
        requested = round(interval_seconds * 1_000_000_000)
        return requested // base if requested >= base and requested % base == 0 else None

    def focus_on(self, symbol: str | None, interval_seconds: float | None) -> Focus:
        """The focus a compact stream asks for: the first instrument and the bar interval stand
        in for anything missing or impossible, so a client can state its preference before it
        knows the simulation."""
        instrument = None if symbol is None else self._simulation.exchange.find_instrument(symbol)
        factor = None if interval_seconds is None else self.factor(interval_seconds)
        return Focus(instrument or 0, factor or 1)

    def refocus(self, subscriber: Subscriber, focus: Focus) -> None:
        self.hub.refocus(subscriber, focus, self._compact.focus(focus))

    def instrument(self, symbol: str) -> int:
        found = self._simulation.exchange.find_instrument(symbol)
        if found is None:
            raise not_found("unknown_symbol", f"no market for symbol '{symbol}'")
        return found

    # ---- Lifecycle ---------------------------------------------------------------------------
    @property
    def warming(self) -> bool:
        """True while the simulation runs through its warm-up."""
        simulation = self._simulation
        return simulation.state is SimulationState.RUNNING and simulation.now < self.warmup_ns

    @property
    def idle(self) -> bool:
        return self._simulation.state is SimulationState.RUNNING and self.runner.idle

    @property
    def effective_speed(self) -> float | None:
        running = self._simulation.state is SimulationState.RUNNING
        return self.runner.effective_speed if running else None

    def start(self) -> None:
        self._simulation.start()
        self.runner.start()
        logger.info("simulation %s started (speed %.3gx)", self._id, self._speed)
        self.publish_changes()

    def pause(self) -> None:
        self._simulation.pause()
        self.publish_changes()

    def resume(self) -> None:
        self._simulation.resume()
        self._step = None
        self.runner.start()  # Only ends an idle pause if it is still running.
        self.publish_changes()

    async def stop(self) -> None:
        self._simulation.stop()
        self._step = None
        await self.runner.stop()
        self.publish_changes()

    async def reset(self) -> None:
        await self.runner.stop()
        self._step = None
        self._simulation.reset()  # Also resets the observer (SimulationObserver.on_reset).
        self.run += 1
        self.error = None
        # The previous state no longer applies (trade ids even restart at 1), so incremental
        # updates cannot express the change: every subscriber gets a fresh snapshot instead.
        self._simulation.drain_changes()
        self._last_status = self.status_message()
        self._last_leaderboard = None
        self._quiet = False
        self.hub.resync_all()

    async def step(self, events: int) -> int:
        """Processes ``events`` events of a paused simulation. A long step gives way to other
        requests every ``tick_budget_seconds``; one that resumes, stops, resets or deletes the
        simulation ends it early. Returns the number of events processed."""
        simulation = self._simulation
        if simulation.state is not SimulationState.PAUSED:
            raise SimulationStateError("pause the simulation before stepping it")
        if self._step is not None:
            raise ApiError(
                status.HTTP_409_CONFLICT, "busy", "the simulation is still taking the last step"
            )
        step = self._step = object()
        processed = 0
        deadline = time.perf_counter() + self._settings.tick_budget_seconds
        try:
            while self._step is step and simulation.state is SimulationState.PAUSED:
                # Slices of a fixed size, so what the observer samples depends on the events
                # stepped through and not on how fast that went.
                processed += simulation.step(min(SLICE_EVENTS, events - processed))
                if self.observer is not None:
                    self.observer.observe()
                self.events.observe()
                if processed >= events:
                    break
                if time.perf_counter() >= deadline:
                    await asyncio.sleep(REST_SECONDS)
                    deadline = time.perf_counter() + self._settings.tick_budget_seconds
        finally:
            if self._step is step:
                self._step = None
        self.publish_changes()
        return processed

    def set_speed(self, speed: float) -> None:
        self._speed = speed
        self.publish_changes()

    async def close(self) -> None:
        self._step = None
        await self.runner.stop()
        self.hub.close()

    def discard(self) -> asyncio.Task[None] | None:
        """Like ``close`` but without waiting: cancels the runner and returns its task (if it
        was running) for the caller to await later."""
        self._step = None
        task = self.runner.cancel()
        self.hub.close()
        return task

    # ---- Manual trading ----------------------------------------------------------------------
    def submit(self, symbol: str, order: OrderIn) -> OrderOut:
        instrument = self.instrument(symbol)
        price = 0
        if order.type == "limit":
            assert order.price is not None  # Guaranteed by OrderIn validation.
            try:
                price = self._simulation.exchange.to_ticks(instrument, order.price)
            except ValueError as error:
                raise ApiError(
                    status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_price", str(error)
                ) from error
        intent = OrderIntent(
            instrument=instrument,
            side=_SIDES[order.side],
            quantity=order.quantity,
            order_type=OrderType.LIMIT if order.type == "limit" else OrderType.MARKET,
            price=price,
            time_in_force=_TIME_IN_FORCE[order.time_in_force],
            self_trade_prevention=_STP[order.self_trade_prevention],
        )
        return self._submit(symbol, intent)

    def flatten(self, symbol: str) -> OrderOut:
        """Closes the API user's position with a market order. Its own resting orders in the way
        are cancelled: trading with them would leave the position as it was."""
        instrument = self.instrument(symbol)
        position = self._simulation.portfolio(MANUAL_TRADER_ID).position(instrument)
        if position == 0:
            raise ApiError(
                status.HTTP_409_CONFLICT, "flat", f"you have no position in {symbol} to close"
            )
        return self._submit(
            symbol,
            OrderIntent(
                instrument=instrument,
                side=Side.SELL if position > 0 else Side.BUY,
                quantity=min(abs(position), MAX_ORDER_QUANTITY),
                order_type=OrderType.MARKET,
                self_trade_prevention=SelfTradePrevention.CANCEL_RESTING,
            ),
        )

    def _submit(self, symbol: str, intent: OrderIntent) -> OrderOut:
        fmt = self.formats[intent.instrument]
        self._trader.begin_capture()
        try:
            report = self._simulation.submit_now(MANUAL_TRADER_ID, intent)
        finally:
            fills = self._trader.end_capture()
        self.publish_changes()
        own_fills = [fill for fill in fills if fill.order_id == report.order_id]
        return OrderOut(
            order_id=report.order_id or None,
            symbol=symbol,
            status=STATUS_NAMES[report.status],
            reject_reason=reason_name(report.reject_reason.name),
            cancel_reason=reason_name(report.cancel_reason.name),
            filled_quantity=report.filled_quantity,
            resting_quantity=report.resting_quantity,
            cancelled_quantity=report.cancelled_quantity,
            fills=[
                FillOut(
                    trade_id=fill.trade_id,
                    price=fmt.price(fill.price),
                    price_ticks=fill.price,
                    quantity=fill.quantity,
                    is_aggressor=fill.is_aggressor,
                )
                for fill in own_fills
            ],
        )

    def cancel(self, symbol: str, order_id: int) -> CancelOut:
        instrument = self.instrument(symbol)
        report = self._simulation.cancel_now(MANUAL_TRADER_ID, instrument, order_id)
        self.publish_changes()
        if report.status is not CancelStatus.CANCELLED:
            # Another participant's order is reported exactly like a missing one, so the API
            # cannot be used to probe which order ids exist.
            raise not_found("order_not_found", f"you have no resting order {order_id} in {symbol}")
        return CancelOut(
            order_id=order_id, symbol=symbol, cancelled_quantity=report.cancelled_quantity
        )

    def cancel_all(self, symbol: str | None) -> list[CancelOut]:
        """Cancels the API user's resting orders, in one market or in all of them."""
        cancelled = []
        for order in self.open_orders(symbol):
            instrument = self.instrument(order.symbol)
            report = self._simulation.cancel_now(MANUAL_TRADER_ID, instrument, order.order_id)
            cancelled.append(
                CancelOut(
                    order_id=order.order_id,
                    symbol=order.symbol,
                    cancelled_quantity=report.cancelled_quantity,
                )
            )
        self.publish_changes()
        return cancelled

    def open_orders(self, symbol: str | None = None) -> list[OpenOrderOut]:
        """The API user's resting orders, oldest first: in one market or, without one, in all."""
        only = None if symbol is None else self.instrument(symbol)
        exchange = self._simulation.exchange
        symbols = self.config.symbols
        orders = []
        for order_id, instrument in sorted(self._trader.open_orders.items()):
            if only is not None and instrument != only:
                continue
            order = exchange.order(instrument, order_id)
            if order is not None and order.owner == MANUAL_TRADER_ID:
                orders.append(open_order_out(order, symbols[instrument], self.formats[instrument]))
        return orders

    def fills(self, limit: int) -> list[AccountFillOut]:
        """The API user's ``limit`` most recent fills, newest first."""
        symbols = self.config.symbols
        recent = self._trader.recent_fills
        return [
            AccountFillOut(
                trade_id=fill.trade_id,
                order_id=fill.order_id,
                time_seconds=to_seconds(fill.time),
                symbol=symbols[fill.instrument],
                side="buy" if fill.side is Side.BUY else "sell",
                price=self.formats[fill.instrument].price(fill.price),
                quantity=fill.quantity,
                is_aggressor=fill.is_aggressor,
            )
            for fill in itertools.islice(reversed(recent), limit)
        ]

    def portfolio(self) -> PortfolioOut:
        return self.views.portfolio(MANUAL_TRADER_ID)

    # ---- Visitor events and the input log ------------------------------------------------------
    def cause(self, body: EventIn) -> EventOut:
        """Applies a visitor's event to the market now, whether it is running or paused."""
        symbol = getattr(body, "symbol", None)
        event = self.events.apply(body, 0 if symbol is None else self.instrument(symbol))
        self.publish_changes()
        return event

    def inputs(self) -> InputsOut:
        """The run so far as something that can be reproduced (see replay.py)."""
        simulation = self._simulation
        config = self.config
        symbols = config.symbols
        return InputsOut(
            request=SimulationCreate(
                instruments=[
                    InstrumentIn(
                        symbol=i.symbol, reference_price=i.reference_price, tick_size=i.tick_size
                    )
                    for i in config.instruments
                ],
                duration_seconds=to_seconds(config.duration_ns),
                seed=config.seed,
                order_latency_ms=config.order_latency_ns / 1e6,
                bar_interval_seconds=to_seconds(config.bar_interval_ns),
                speed=self._speed,
                initial_cash=config.initial_cash,
                agents=None if self.population is None else _agents_in(self.population),
                market=None
                if self.environment_config is None
                else _market_in(self.environment_config),
                warmup_seconds=to_seconds(self.warmup_ns),
                name=self.name,
            ),
            inputs=[input_out(item, symbols) for item in simulation.inputs],
            complete=simulation.inputs_complete,
            state=_STATE_NAMES[simulation.state],
            time_ns=simulation.now,
            events_processed=simulation.events_processed,
            digest=simulation.digest,
        )

    # ---- Views and publishing ----------------------------------------------------------------
    def describe(self, *, active: bool) -> SimulationOut:
        simulation = self._simulation
        summary = simulation.summary()
        duration = simulation.config.duration_ns
        return SimulationOut(
            id=self._id,
            state=_STATE_NAMES[simulation.state],
            active=active,
            created_at=self.created_at.isoformat(),
            time_seconds=to_seconds(simulation.now),
            duration_seconds=to_seconds(duration),
            progress=simulation.now / duration,
            speed=self._speed,
            seed=simulation.config.seed,
            order_latency_ms=simulation.config.order_latency_ns / 1e6,
            bar_interval_seconds=to_seconds(simulation.config.bar_interval_ns),
            symbols=list(simulation.config.symbols),
            initial_cash=simulation.config.initial_cash,
            agents=None if self.population is None else _agents_in(self.population),
            market=None if self.environment_config is None else _market_in(self.environment_config),
            error=self.error,
            summary=SimulationSummaryOut(
                events_processed=summary.events_processed,
                orders_submitted=summary.orders_submitted,
                orders_rejected=summary.orders_rejected,
                cancels_requested=summary.cancels_requested,
                trades=summary.trades,
                volume=summary.volume,
                digest=summary.digest,
            ),
            name=self.name,
            warmup_seconds=to_seconds(self.warmup_ns),
            warming=self.warming,
            effective_speed=self.effective_speed,
            idle=self.idle,
            viewers=self.viewers,
            controlled=self._settings.owned_simulations,
        )

    def status_message(self) -> Message:
        return {"type": "simulation", **self.status_fields()}

    def status_fields(self) -> Message:
        simulation = self._simulation
        return {
            "id": self._id,
            "state": simulation.state.value,
            "time_seconds": to_seconds(simulation.now),
            "progress": simulation.now / simulation.config.duration_ns,
            "speed": self._speed,
            "error": self.error,
            "name": self.name,
            "warmup_seconds": to_seconds(self.warmup_ns),
            "warming": self.warming,
            "effective_speed": self.effective_speed,
            "idle": self.idle,
            "viewers": self.viewers,
            "controlled": self._settings.owned_simulations,
        }

    def snapshot_message(self, symbols: frozenset[str] | None) -> Message:
        """Everything a client needs, replacing whatever it held. Sent first on every
        connection, then again after a reset or when the client fell behind."""
        simulation = self._simulation
        exchange = simulation.exchange
        recorder = simulation.recorder
        markets = []
        for instrument, symbol in enumerate(simulation.config.symbols):
            if symbols is not None and symbol not in symbols:
                continue
            fmt = self.formats[instrument]
            markets.append(
                {
                    "symbol": symbol,
                    "book": self._book(instrument),
                    "market": market_fields(
                        exchange, instrument, fmt, self.fundamental(instrument)
                    ),
                    "trades": [
                        self._trade_fields(t) for t in recorder.trades(instrument, SNAPSHOT_TRADES)
                    ],
                    "bars": [
                        bar_fields(b, fmt) for b in recorder.bars(instrument)[-SNAPSHOT_BARS:]
                    ],
                }
            )
        return {
            "type": "snapshot",
            "simulation": self.status_fields(),
            "markets": markets,
            "agents": self.views.leaderboard_fields(),
            "news": [
                item.model_dump()
                for item in self.recent_news()
                if symbols is None or item.symbol in symbols
            ],
            "events": [
                event_fields(event)
                for event in self.recent_events()
                if symbols is None or event.symbol is None or event.symbol in symbols
            ],
        }

    def _status_update(self) -> Message | None:
        message = self.status_message()
        if message == self._last_status:  # Unchanged while paused: say nothing.
            return None
        self._last_status = message
        return message

    def _send_status(self, message: Message | None) -> None:
        """Sends subscribers of both formats nothing but the status."""
        if message is not None:
            self.hub.publish([(message, None)])
            if self.hub.has_subscribers(compact=True):
                self.hub.publish_frame(self._compact.status(message).text)

    def publish_status(self) -> None:
        """Tells the other viewers that one came or went. (A tick would too, but a simulation
        that is not started yet, or has ended, has none.)"""
        self._send_status(self._status_update())

    def publish_changes(self) -> None:
        """Sends subscribers what changed since the last call. In a warm-up that is only the
        status: the market data goes by too fast to be worth sending, and every subscriber gets
        a snapshot when the warm-up ends (or is paused or stopped)."""
        changes = self._simulation.drain_changes()
        events = self.events.drain()
        if self._quiet and not self.warming:
            self._quiet = False
            self._last_status = self.status_message()
            self.hub.resync_all()
            return
        status_message = self._status_update()
        if self.warming:
            self._quiet = True
            self._send_status(status_message)
            return
        if not self.hub.subscriber_count:
            return  # Payloads are built only if someone will receive them.
        announcements = self._announcements(changes, events)
        leaderboard = self._leaderboard_update()
        if self.hub.has_subscribers(compact=False):
            batch: list[tuple[Message, str | None]] = []
            if status_message is not None:
                batch.append((status_message, None))
            batch.extend(announcements)
            batch.extend(self._updates(changes))
            if leaderboard is not None:
                batch.append((leaderboard, None))
            self.hub.publish(batch)
        if self.hub.has_subscribers(compact=True):
            messages = [message for message, _ in announcements]
            frame = self._compact.frame(changes, status_message, messages, leaderboard)
            self.hub.publish_frame(frame.text)

    def _leaderboard_update(self) -> Message | None:
        """The ``agents`` message: at most once per LEADERBOARD_SECONDS of wall time (a finished
        run's final standings do not wait), only when something in it changed, and only in
        markets with agents or an environment."""
        if not self.has_market:
            return None
        now = self.clock()
        due = self._leaderboard_at is None or now - self._leaderboard_at >= LEADERBOARD_SECONDS
        if not due and self._simulation.state not in _FINISHED:
            return None
        self._leaderboard_at = now
        board = self.views.leaderboard_fields()
        if board == self._last_leaderboard:
            return None
        self._last_leaderboard = board
        return {"type": "agents", "agents": board}

    def _announcements(
        self, changes: ChangeSet, events: Sequence[EventOut]
    ) -> list[tuple[Message, str | None]]:
        """One-off messages, the same in both formats, each with the symbol it is about: first
        what visitors did, then the news. They come before the market data of the same tick,
        which holds the market's reaction."""
        items = [news_out(news, self._simulation.config.symbols) for news in changes.news]
        return [
            *(({"type": "event", **event_fields(event)}, event.symbol) for event in events),
            *(({"type": "news", **item.model_dump()}, item.symbol) for item in items),
        ]

    def _updates(self, changes: ChangeSet) -> list[tuple[Message, str]]:
        """Format 1's market data."""
        symbols = self._simulation.config.symbols
        exchange = self._simulation.exchange
        trades_by_instrument: dict[int, list[PublicTrade]] = {}
        for trade in changes.trades:
            trades_by_instrument.setdefault(trade.instrument, []).append(trade)
        bars_by_instrument: dict[int, list[Bar]] = {}
        for bar in changes.bars:
            bars_by_instrument.setdefault(bar.instrument, []).append(bar)
        updates: list[tuple[Message, str]] = []
        for instrument in sorted(changes.instruments | trades_by_instrument.keys()):
            symbol = symbols[instrument]
            fmt = self.formats[instrument]
            updates.append(({"type": "book", **self._book(instrument)}, symbol))
            market = market_fields(exchange, instrument, fmt, self.fundamental(instrument))
            updates.append(({"type": "market", **market}, symbol))
            if instrument in trades_by_instrument:
                # Like bars: a jump in time can trade more than the tape keeps. Clients get
                # the newest trades, each with its buyer and seller, and a count of the rest.
                trades = trades_by_instrument[instrument]
                streamed = trades[-self.stream_trades :]
                message = {
                    "type": "trades",
                    "symbol": symbol,
                    "trades": [self._trade_fields(trade) for trade in streamed],
                    "omitted": len(trades) - len(streamed),
                }
                updates.append((message, symbol))
        for instrument, bars in sorted(bars_by_instrument.items()):
            # A jump in simulated time (a step to the end, a fast runner tick) can close many
            # bars at once. Clients get the most recent ones and a count of the rest, which the
            # history endpoint serves.
            shown = bars[-STREAM_BAR_LIMIT:]
            fmt = self.formats[instrument]
            message = {
                "type": "bars",
                "symbol": symbols[instrument],
                "bars": [bar_fields(bar, fmt) for bar in shown],
                "omitted": len(bars) - len(shown),
            }
            updates.append((message, symbols[instrument]))
        return updates

    def _trade_fields(self, trade: PublicTrade) -> Fields:
        parties = self.counterparties.of(trade.instrument, trade.trade_id)
        return trade_fields(trade, self.formats[trade.instrument], parties)

    def _book(self, instrument: int) -> Fields:
        return book_fields(
            self._simulation.exchange,
            instrument,
            self.book_depth,
            self.formats[instrument],
            self._simulation.now,
        )


def _no_analytics() -> ApiError:
    return ApiError(
        status.HTTP_409_CONFLICT,
        "no_analytics",
        "analytics need a market: create the simulation with agents or a market",
    )


def _agents_in(population: PopulationConfig) -> AgentsIn:
    return AgentsIn(
        random_traders=population.random_traders,
        market_makers=population.market_makers,
        momentum_traders=population.momentum_traders,
        fundamental_traders=population.fundamental_traders,
        pairs_traders=population.pairs_traders,
        order_frequency=population.order_frequency,
    )


def _market_in(environment: EnvironmentConfig) -> MarketIn:
    return MarketIn(
        volatility=environment.volatility,
        volatile_multiplier=environment.volatile_multiplier,
        news_per_hour=environment.news_per_hour,
        news_impact=environment.news_impact,
        shocks_per_hour=environment.shocks_per_hour,
        shock_impact=environment.shock_impact,
        liquidity_shocks_per_hour=environment.liquidity_shocks_per_hour,
        liquidity_shock_quantity=environment.liquidity_shock_quantity,
        pairs=[
            PairIn(
                leader=pair.leader,
                follower=pair.follower,
                half_life_seconds=pair.half_life_seconds,
                deviation_volatility=pair.deviation_volatility,
            )
            for pair in environment.pairs
        ],
    )


class SessionManager:
    """Registry of live sessions; the most recently created one is the active market."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._sessions: OrderedDict[str, LiveSession] = OrderedDict()  # Oldest first.
        self._active: str | None = None
        self._retiring: set[asyncio.Task[None]] = set()
        self._turn = asyncio.Lock()  # Shared by the live runners: see runner.py.

    @property
    def settings(self) -> Settings:
        return self._settings

    def create(
        self,
        config: SimulationConfig,
        speed: float,
        *,
        population: PopulationConfig | None = None,
        environment: EnvironmentConfig | None = None,
        warmup_ns: int = 0,
        name: str | None = None,
    ) -> LiveSession:
        """Registers a new session and makes it active. Synchronous on purpose: registering it,
        evicting old sessions and the caller's response all see one consistent registry, with
        no other request able to interleave. Refused with 503 ``server_full`` when every slot
        holds a simulation that somebody is watching."""
        victims: list[LiveSession] = []
        while len(self._sessions) - len(victims) >= self._settings.max_sessions:
            victims.append(self._eviction_candidate(victims))
        session = LiveSession(
            secrets.token_hex(6),
            config,
            speed,
            self._settings,
            population=population,
            environment=environment,
            warmup_ns=warmup_ns,
            name=name,
            turn=self._turn,
        )
        self._sessions[session.id] = session
        self._active = session.id
        for victim in victims:
            del self._sessions[victim.id]
            task = victim.discard()
            if task is not None:  # Awaited at shutdown.
                self._retiring.add(task)
                task.add_done_callback(self._retiring.discard)
            logger.info("evicted simulation %s", victim.id)
        logger.info("created simulation %s (%d instruments)", session.id, len(config.instruments))
        return session

    def get(self, session_id: str) -> LiveSession:
        session = self._sessions.get(session_id)
        if session is None:
            raise not_found("unknown_simulation", f"no simulation with id '{session_id}'")
        return session

    def controlled(self, session_id: str | None, key: str | None) -> LiveSession:
        """The session for a request that changes it or trades in it: with
        ``owned_simulations``, only its creator, who holds the control key, may do that."""
        session = self.resolve(session_id)
        if self._settings.owned_simulations and not secrets.compare_digest(
            (key or "").encode(), session.control_key.encode()
        ):
            raise ApiError(
                status.HTTP_403_FORBIDDEN,
                "not_yours",
                "somebody else started this simulation: you can watch it, or start your own",
            )
        return session

    def check_stream_capacity(self, session: LiveSession) -> None:
        """Raises 429 ``too_many_streams`` if another stream of ``session`` is over a limit."""
        limits = self._settings
        if 0 < limits.max_streams_per_simulation <= session.viewers:
            message = "too many viewers of this simulation"
        elif 0 < limits.max_streams <= sum(s.viewers for s in self._sessions.values()):
            message = "too many viewers on this server"
        else:
            return
        raise ApiError(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_streams", message)

    def active(self) -> LiveSession:
        if self._active is None:
            raise not_found("no_active_simulation", "create a simulation first")
        return self._sessions[self._active]

    def resolve(self, session_id: str | None) -> LiveSession:
        return self.active() if session_id is None else self.get(session_id)

    def is_active(self, session: LiveSession) -> bool:
        return session.id == self._active

    def all(self) -> list[LiveSession]:
        return list(self._sessions.values())

    async def delete(self, session_id: str) -> None:
        session = self.get(session_id)
        del self._sessions[session_id]
        if self._active == session_id:
            self._active = next(reversed(self._sessions), None)
        await session.close()

    async def shutdown(self) -> None:
        for session in list(self._sessions.values()):
            await session.close()
        self._sessions.clear()
        self._active = None
        for task in list(self._retiring):
            with contextlib.suppress(asyncio.CancelledError):
                await task

    def _eviction_candidate(self, chosen: list[LiveSession]) -> LiveSession:
        """The session to give up next, after those already ``chosen``: a finished one nobody
        watches, else one never started, else any other nobody watches, else a finished one
        that is watched. Among equals, the one left unwatched the longest. One that somebody
        watches and that can still run is never given up. (A session created moments ago is
        kept like a running one: its creator is presumably about to start it.)"""
        now = time.monotonic()

        def rank(session: LiveSession) -> int | None:
            finished = session.simulation.state in _FINISHED
            if session.viewers:
                return 3 if finished else None
            if finished:
                return 0
            waited = now - session.hub.watched_at
            never_started = session.simulation.state is SimulationState.CREATED
            return 1 if never_started and waited >= STARTING_SECONDS else 2

        ranked = [
            ((order, session.hub.watched_at), session)
            for session in self._sessions.values()
            if session not in chosen and (order := rank(session)) is not None
        ]
        if not ranked:
            raise ApiError(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "server_full",
                f"all {self._settings.max_sessions} markets this server can hold are being "
                "watched: watch one of them, or try again in a few minutes",
            )
        return min(ranked, key=lambda entry: entry[0])[1]
