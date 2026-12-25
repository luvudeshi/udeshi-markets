"""Request and response models.

Prices are exposed twice: in currency units (``price``) for display and as integer ticks
(``price_ticks``) for exact arithmetic. Simulated times are seconds since the start of the run.
"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from udeshi_markets import MAX_ORDER_QUANTITY

SYMBOL_PATTERN = r"^[A-Z0-9][A-Z0-9.\-]{0,15}$"

SideName = Literal["buy", "sell"]
StateName = Literal["created", "running", "paused", "stopped", "completed", "failed"]
StatusName = Literal["rejected", "resting", "filled", "cancelled"]


MAX_DURATION_SECONDS = 7 * 24 * 3600


class _Model(BaseModel):
    # JSON has no infinities or NaN, and Python's parser would otherwise accept them.
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False)


# ---- Requests ----------------------------------------------------------------------------------


class InstrumentIn(_Model):
    symbol: str = Field(pattern=SYMBOL_PATTERN)
    reference_price: float = Field(gt=0)
    tick_size: float = Field(default=0.01, gt=0)


MAX_API_AGENTS = 500
MAX_RATE_PER_HOUR = 3_600.0


class AgentsIn(_Model):
    """How many trading agents of each strategy; ``order_frequency`` scales how often they all
    act (2.0: twice as often as the defaults)."""

    random_traders: int = Field(default=10, ge=0, le=MAX_API_AGENTS)
    market_makers: int = Field(default=5, ge=0, le=MAX_API_AGENTS)
    momentum_traders: int = Field(default=5, ge=0, le=MAX_API_AGENTS)
    fundamental_traders: int = Field(default=5, ge=0, le=MAX_API_AGENTS)
    pairs_traders: int = Field(default=1, ge=0, le=MAX_API_AGENTS)
    order_frequency: float = Field(default=1.0, gt=0, le=100)

    @model_validator(mode="after")
    def _bounded_population(self) -> "AgentsIn":
        total = (
            self.random_traders
            + self.market_makers
            + self.momentum_traders
            + self.fundamental_traders
            + self.pairs_traders
        )
        if total > MAX_API_AGENTS:
            raise ValueError(f"at most {MAX_API_AGENTS} agents in one simulation, not {total}")
        return self


class PairIn(_Model):
    leader: str = Field(pattern=SYMBOL_PATTERN)
    follower: str = Field(pattern=SYMBOL_PATTERN)
    half_life_seconds: float = Field(default=120.0, gt=0, le=MAX_DURATION_SECONDS)
    deviation_volatility: float = Field(default=0.01, ge=0, le=1)


class MarketIn(_Model):
    """The market environment: how hidden fundamental values move and what disturbs them.
    Rates are per hour of simulated time; impacts are in log terms (0.01: about 1%)."""

    volatility: float = Field(
        default=0.02, ge=0, le=10, description="Log-volatility of fundamentals per sqrt(hour)."
    )
    volatile_multiplier: float = Field(default=3.0, ge=1, le=100)
    news_per_hour: float = Field(default=6.0, ge=0, le=MAX_RATE_PER_HOUR)
    news_impact: float = Field(default=0.01, ge=0, le=1)
    shocks_per_hour: float = Field(default=2.0, ge=0, le=MAX_RATE_PER_HOUR)
    shock_impact: float = Field(default=0.005, ge=0, le=1)
    liquidity_shocks_per_hour: float = Field(default=2.0, ge=0, le=MAX_RATE_PER_HOUR)
    liquidity_shock_quantity: int = Field(default=200, ge=1, le=MAX_ORDER_QUANTITY)
    pairs: list[PairIn] | None = Field(
        default=None,
        max_length=25,
        description="Cointegrated pairs. Omitted: ACME/NOVA when both exist; [] for none.",
    )


class SimulationCreate(_Model):
    name: str | None = Field(
        default=None, max_length=60, description="A label for lists of simulations."
    )
    instruments: list[InstrumentIn] | None = Field(
        default=None, min_length=1, max_length=50, description="Defaults to the five demo assets."
    )
    duration_seconds: float = Field(default=1800.0, gt=0, le=MAX_DURATION_SECONDS)
    seed: int = Field(default=1, ge=0, lt=1 << 64)
    order_latency_ms: float = Field(default=0.0, ge=0, le=60_000)
    bar_interval_seconds: float = Field(default=1.0, ge=0.001, le=MAX_DURATION_SECONDS)
    speed: float = Field(default=1.0, gt=0, le=10_000, description="Simulated seconds per second.")
    warmup_seconds: float = Field(
        default=0.0,
        ge=0,
        le=MAX_DURATION_SECONDS,
        description="Simulated time to run through first, as fast as the server allows, so that "
        "the market opens with a history. Must be shorter than ``duration_seconds``.",
    )
    initial_cash: float = Field(
        default=1_000_000.0, ge=0, le=1e15, description="Starting cash of every participant."
    )
    agents: AgentsIn | None = Field(
        default=None, description="Trading agents. Omitted: none (only the API user trades)."
    )
    market: MarketIn | None = Field(
        default=None,
        description="The market environment. Omitted: the defaults if agents are requested, "
        "otherwise none (no fundamental values, nothing exogenous).",
    )

    @model_validator(mode="after")
    def _warmup_within_duration(self) -> "SimulationCreate":
        if self.warmup_seconds >= self.duration_seconds:
            raise ValueError("warmup_seconds must be shorter than duration_seconds")
        return self


class SpeedIn(_Model):
    speed: float = Field(gt=0, le=10_000)


class StepIn(_Model):
    events: int = Field(default=1, ge=1, le=1_000_000)


class OrderIn(_Model):
    side: SideName
    type: Literal["limit", "market"] = "limit"
    price: float | None = Field(default=None, gt=0, description="Required for limit orders.")
    quantity: int = Field(ge=1, le=MAX_ORDER_QUANTITY)
    time_in_force: Literal["gtc", "ioc"] = "gtc"
    self_trade_prevention: Literal["allow", "cancel_resting", "cancel_incoming"] = "allow"

    @model_validator(mode="after")
    def _price_matches_type(self) -> "OrderIn":
        if self.type == "limit" and self.price is None:
            raise ValueError("limit orders require a price")
        if self.type == "market" and self.price is not None:
            raise ValueError("market orders must not have a price")
        return self


MIN_CHANGE_PERCENT = 0.01
"""Smallest jump: a much smaller one vanishes in rounding (1 + 1e-18 is 1) and moves nothing."""


class _JumpIn(_Model):
    symbol: str = Field(pattern=SYMBOL_PATTERN)
    change_percent: float = Field(
        ge=-20,
        le=20,
        description="Change of the fundamental value, in percent; at least 0.01 either way.",
    )

    @model_validator(mode="after")
    def _moves_something(self) -> "_JumpIn":
        if abs(self.change_percent) < MIN_CHANGE_PERCENT:
            raise ValueError(f"change_percent must be at least {MIN_CHANGE_PERCENT:g} either way")
        return self


class NewsEventIn(_JumpIn):
    """Public news: the fundamental value moves and every agent is told."""

    type: Literal["news"]
    headline: str | None = Field(
        default=None, max_length=120, description="Omitted: a headline like the market's own."
    )

    @field_validator("headline")
    @classmethod
    def _one_printable_line(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value or not value.isprintable():  # No line breaks or bidirectional overrides.
            raise ValueError("headline must be one line of printable text")
        return value


class ShockEventIn(_JumpIn):
    """An unannounced jump of the fundamental value: agents can only infer it."""

    type: Literal["shock"]


class LiquidityEventIn(_Model):
    """A forced market order, sent by the market environment."""

    type: Literal["liquidity"]
    symbol: str = Field(pattern=SYMBOL_PATTERN)
    side: SideName
    quantity: int = Field(ge=1, le=MAX_ORDER_QUANTITY)


class VolatilityEventIn(_Model):
    """The volatile regime, held for ``seconds`` of simulated time."""

    type: Literal["volatility"]
    seconds: float = Field(ge=1, le=3_600)


EventIn = Annotated[
    NewsEventIn | ShockEventIn | LiquidityEventIn | VolatilityEventIn, Field(discriminator="type")
]
EventTypeName = Literal["news", "shock", "liquidity", "volatility"]


# ---- Responses ---------------------------------------------------------------------------------


class Health(_Model):
    status: Literal["ok"] = "ok"
    version: str


class SimulationSummaryOut(_Model):
    events_processed: int
    orders_submitted: int
    orders_rejected: int
    cancels_requested: int
    trades: int
    volume: int
    digest: str


class SimulationOut(_Model):
    id: str
    state: StateName
    active: bool
    created_at: str
    time_seconds: float
    duration_seconds: float
    progress: float
    speed: float
    seed: int
    order_latency_ms: float
    bar_interval_seconds: float
    symbols: list[str]
    initial_cash: float
    agents: AgentsIn | None = Field(description="The agent population (None: no agents).")
    market: MarketIn | None = Field(description="The market environment (None: none).")
    error: str | None = Field(default=None, description="Set if the live runner failed.")
    summary: SimulationSummaryOut
    name: str | None = Field(description="The label given at creation.")
    warmup_seconds: float
    warming: bool = Field(
        description="True while a running simulation is still in its warm-up. The stream then "
        "carries its status only, and a snapshot when the market opens."
    )
    effective_speed: float | None = Field(
        description="Simulated seconds per wall-clock second achieved over the last 2 seconds: "
        "below ``speed`` when the server cannot keep up. None when not running, warming, idle, "
        "or not measured yet."
    )
    idle: bool = Field(
        description="True while a running simulation stands still because no stream client "
        "watches it (it continues when one connects)."
    )
    viewers: int = Field(description="Connected stream clients.")
    controlled: bool = Field(
        description="True if changing this simulation or trading in it needs its control key, "
        "in the ``X-Control-Key`` header."
    )


class SimulationCreatedOut(SimulationOut):
    control_key: str = Field(
        description="The simulation's control key, given to its creator only, and only here."
    )


class LevelOut(_Model):
    price: float
    price_ticks: int
    quantity: int
    orders: int
    cumulative_quantity: int = Field(
        description="Quantity at this level and every better one on its side (market depth)."
    )


class OrderBookOut(_Model):
    symbol: str
    time_seconds: float
    bids: list[LevelOut]
    asks: list[LevelOut]
    best_bid: float | None
    best_ask: float | None
    midprice: float | None
    spread: float | None


class TradeOut(_Model):
    trade_id: int
    time_seconds: float
    price: float
    price_ticks: int
    quantity: int
    aggressor_side: SideName
    buyer: int | None = Field(
        description="The buying participant's id: the observer's view, which agents never see "
        "(their tape is anonymous). None only for a trade too old to be recorded."
    )
    seller: int | None = Field(description="The selling participant's id, as for ``buyer``.")


class MarketOut(_Model):
    symbol: str
    tick_size: float
    reference_price: float
    last_price: float | None
    change: float | None
    change_percent: float | None
    open: float | None
    high: float | None
    low: float | None
    volume: int
    trade_count: int
    vwap: float | None
    best_bid: float | None
    best_ask: float | None
    midprice: float | None
    spread: float | None
    fundamental_value: float | None = Field(
        description="The hidden fundamental value, shown to API observers only: agents never "
        "see it (fundamental traders get noisy private signals). None without an environment."
    )


class MarketDetailOut(MarketOut):
    bid_depth: int
    ask_depth: int
    resting_orders: int
    notional: float


class BarOut(_Model):
    start_seconds: float
    end_seconds: float
    open: float
    high: float
    low: float
    close: float
    volume: int
    trade_count: int
    vwap: float | None


class FillOut(_Model):
    trade_id: int
    price: float
    price_ticks: int
    quantity: int
    is_aggressor: bool


class OrderOut(_Model):
    order_id: int | None
    symbol: str
    status: StatusName
    reject_reason: str | None
    cancel_reason: str | None
    filled_quantity: int
    resting_quantity: int
    cancelled_quantity: int
    fills: list[FillOut]


class OpenOrderOut(_Model):
    order_id: int
    symbol: str
    side: SideName
    price: float
    price_ticks: int
    original_quantity: int
    remaining_quantity: int
    time_seconds: float


class CancelOut(_Model):
    order_id: int
    symbol: str
    cancelled_quantity: int


# ---- The API user's account ---------------------------------------------------------------------


class AccountFillOut(_Model):
    trade_id: int
    order_id: int = Field(description="Your order that traded.")
    time_seconds: float
    symbol: str
    side: SideName = Field(description="Your side of the trade.")
    price: float
    quantity: int
    is_aggressor: bool = Field(description="True if your order removed liquidity.")


class PortfolioPositionOut(_Model):
    symbol: str
    quantity: int = Field(description="Shares held (negative: short).")
    average_price: float | None = Field(description="Average cost. None when flat.")
    market_price: float = Field(
        description="The mark: the midprice when both sides are quoted, else the last trade, "
        "else the reference price."
    )
    unrealized_pnl: float
    realized_pnl: float
    bought: int
    sold: int


class PortfolioOut(_Model):
    cash: float
    equity: float = Field(description="Cash plus positions at the marks.")
    realized_pnl: float
    unrealized_pnl: float
    total_pnl: float = Field(description="Equity minus initial cash.")
    positions: list[PortfolioPositionOut] = Field(
        description="Every market you have traded, including those you are flat in again."
    )


# ---- Visitor events, inputs and presets ----------------------------------------------------------


class ReactionOut(_Model):
    """Where the price was some time after an event."""

    after_seconds: float = Field(description="Simulated seconds since the event.")
    price: float
    change_percent: float = Field(description="Change since ``price_before``.")


class ActivityOut(_Model):
    """A volatile spell beside the time just before it, over equally many whole bars."""

    seconds: float = Field(description="Length of each of the two windows.")
    trades_before: int = Field(description="Trades in all markets.")
    trades_during: int
    range_percent_before: float = Field(
        description="High minus low of the traded prices, in percent of the low: the mean over "
        "the markets that traded."
    )
    range_percent_during: float


class EventOut(_Model):
    """An event a visitor caused, and what the market did then. ``reactions`` and ``activity``
    fill up as simulated time passes; the fields of other types are None."""

    id: int = Field(description="1, 2, ... in the order they happened in this run.")
    type: EventTypeName
    time_seconds: float
    symbol: str | None = Field(description="None for market-wide events.")
    description: str
    change_percent: float | None = Field(description="Of the value: news and shocks.")
    side: SideName | None = Field(description="Of a forced order.")
    quantity: int | None = Field(description="Of a forced order.")
    filled_quantity: int | None = Field(description="Of a forced order.")
    average_price: float | None = Field(description="Of a forced order that filled.")
    seconds: float | None = Field(description="Length of a volatile spell.")
    price_before: float | None = Field(
        description="The midprice just before the event (the last trade's price if a side of the "
        "book was empty). None for market-wide events."
    )
    reactions: list[ReactionOut] = Field(
        description="The price 1, 10, 30, 60 and 120 simulated seconds later, as far as that has "
        "come. Not for market-wide events."
    )
    activity: ActivityOut | None = Field(description="Of a volatile spell, once it is over.")


class InputOut(_Model):
    """One external input and its position in the run: it happened at ``time_ns``, after exactly
    ``events_processed`` queued events. Only the fields of its type are present."""

    type: Literal["order", "cancel"] | EventTypeName
    time_ns: int
    events_processed: int
    symbol: str | None = None
    side: SideName | None = None
    quantity: int | None = None
    order_type: Literal["limit", "market"] | None = None
    price_ticks: int | None = None
    time_in_force: Literal["gtc", "ioc"] | None = None
    self_trade_prevention: Literal["allow", "cancel_resting", "cancel_incoming"] | None = None
    order_id: int | None = None
    impact: float | None = Field(default=None, description="Change in the log fundamental value.")
    headline: str | None = None
    duration_ns: int | None = None


class InputsOut(_Model):
    """Everything needed to reproduce a run so far, and the digest the reproduction must have."""

    request: SimulationCreate = Field(description="The effective configuration.")
    inputs: list[InputOut] = Field(description="Every external input, in order.")
    complete: bool = Field(description="False once there were more inputs than are recorded.")
    state: StateName
    time_ns: int
    events_processed: int
    digest: str


class PresetOut(_Model):
    id: str
    name: str
    summary: str
    watch: str = Field(description="What to look at once it runs.")
    request: SimulationCreate = Field(description="The body for POST /api/simulations.")


# ---- Agents and news -----------------------------------------------------------------------------

StrategyName = Literal[
    "random", "market_maker", "momentum", "fundamental", "pairs", "manual", "environment"
]


class AgentOut(_Model):
    """One participant's standing. Money is in currency, valued at the current marks (the
    midprice when both sides are quoted, else the last trade, else the reference price)."""

    id: int
    name: str
    strategy: StrategyName
    symbols: list[str] = Field(description="The instruments it trades (all, for the API user).")
    cash: float
    equity: float = Field(description="Cash plus positions at the marks.")
    total_pnl: float = Field(description="Equity minus initial cash.")
    realized_pnl: float = Field(description="Average-cost P&L of closed positions.")
    unrealized_pnl: float = Field(description="Open positions at the marks, less their cost.")
    return_pct: float | None = Field(description="total_pnl / initial_cash * 100.")
    sharpe_ratio: float | None = Field(
        default=None,
        description="Per hour, of equity returns between analytics samples (live markets "
        "only). None until there are two returns, or with zero variance.",
    )
    positions: dict[str, int] = Field(description="Shares per symbol (negative: short).")
    trades: int = Field(description="Executions booked to its portfolio.")
    orders_submitted: int
    fills: int
    filled_quantity: int


class PositionOut(_Model):
    symbol: str
    quantity: int
    average_price: float | None
    realized_pnl: float
    unrealized_pnl: float
    bought: int
    sold: int
    trades: int


class OrderReportOut(_Model):
    time_seconds: float
    order_id: int | None
    symbol: str
    side: SideName
    type: Literal["limit", "market"]
    price: float | None
    quantity: int
    time_in_force: Literal["gtc", "ioc"]
    status: StatusName
    reject_reason: str | None
    cancel_reason: str | None
    filled_quantity: int
    resting_quantity: int
    cancelled_quantity: int


class AgentStatsOut(_Model):
    orders_submitted: int
    orders_rejected: int
    orders_filled: int
    cancels_sent: int
    fills: int
    filled_quantity: int
    aggressive_fills: int
    passive_fills: int


class AgentDetailOut(AgentOut):
    position_details: list[PositionOut]
    open_orders: list[OpenOrderOut]
    recent_orders: list[OrderReportOut] = Field(description="Its last 50 order reports.")
    stats: AgentStatsOut | None = Field(description="None for the API user and the environment.")
    metrics: dict[str, float] = Field(description="Strategy-specific measures.")


class NewsOut(_Model):
    time_seconds: float
    symbol: str
    impact: float = Field(description="Change in the log fundamental value.")
    change_percent: float = Field(
        description="The same change as a percentage of the fundamental value: "
        "(exp(impact) - 1) * 100."
    )
    sentiment: Literal["positive", "negative", "neutral"]
    headline: str
    source: Literal["market", "visitor"] = Field(
        description="Whether the market environment or a visitor published it."
    )
