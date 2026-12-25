# Simulation Engine

The simulation layer ([`python/udeshi_markets/simulation`](../python/udeshi_markets/simulation))
drives the C++ exchange with a **discrete-event simulation**.
* Time is simulated: an integer number of nanoseconds since the start of the run.
* Time advances only by processing events. Nothing in the kernel reads the wall clock or
  sleeps.
* A run is therefore a pure function of three things: its configuration, its participants, and
  any external inputs.

```mermaid
flowchart LR
    P["Participants<br/>(agents, scripts, manual user)"] -- "ctx.submit / cancel / wakeup<br/>(scheduled at now + latency)" --> Q["Event queue<br/>(time, sequence) min-heap"]
    Q -- "pop next event" --> K["Simulation kernel<br/>now := event.time"]
    K -- "submit / cancel" --> X["C++ Exchange<br/>(matching engine)"]
    X -- "SubmitResult / CancelResult" --> K
    K -- "fills, reports, cancels<br/>(in exchange sequence order)" --> P
    K -- "trades" --> R["Recorder<br/>tape + OHLCV bars"]
    K -- "event + outcome" --> D["BLAKE2b run digest"]
```

## Time and event ordering

* Events live in a min-heap ordered by **(simulated time, insertion sequence)**. The sequence is
  a counter assigned when an event is scheduled, so events at the same instant run FIFO, in the
  order they were scheduled. That order is itself deterministic.
* Processing an event sets `now` to its timestamp. `now` never decreases.
* Participants never act re-entrantly. `ctx.submit(...)` and `ctx.cancel(...)` *schedule* an
  arrival at `now + order_latency_ns`, even with zero latency. A participant reacting to a fill
  therefore never runs inside the exchange call that produced the fill.
* **A run of duration D covers simulated time [0, D).** An event scheduled at or after D is
  never processed. A run stopped at time t covers [0, t]: everything that happened at the
  instant t is kept, so the final bar ends at t + 1 ns.
* Bad input fails in the participant's own call, before any state changes: an `OrderIntent`
  whose values do not fit the engine's integer types, a wakeup with a non-integer delay or a
  tag that is not an encodable string, or an id that is out of range. Values that fit but break
  the exchange's rules (a zero quantity, an off-grid price) are rejected by the exchange, with a
  reason, like any other order.

| Event | Effect |
| --- | --- |
| `OrderArrival` | The order reaches the exchange: owner = participant, timestamp = `now`. |
| `CancelArrival` | Ownership-checked cancel (see below). |
| `Wakeup` | A timer the participant scheduled for itself (`ctx.wakeup(delay, tag)`). |

### Clock semantics of the controls

| Method | Behaviour |
| --- | --- |
| `step(n)` | Processes up to `n` events. If none is left before the end time, the run completes. |
| `run_until(t)` | Processes every event at or before `t` (and before the end time), then moves the clock to `min(t, end)` even if nothing happened. With `max_events` (at least 1), it stops early and leaves the clock at the last processed event. |
| `run()` | Headless: starts if needed and runs to the end. Returns a `SimulationSummary`. |

### Lifecycle

```mermaid
stateDiagram-v2
    [*] --> created
    created --> running: start
    running --> paused: pause
    paused --> running: resume
    running --> stopped: stop
    paused --> stopped: stop
    running --> completed: reaches duration
    paused --> completed: step reaches duration
    created --> created: reset
    running --> created: reset
    paused --> created: reset
    stopped --> created: reset
    completed --> created: reset
    running --> failed: a callback raises
    failed --> created: reset
```

An invalid transition raises `SimulationStateError`; the API maps it to HTTP 409. `reset`
rebuilds everything from the configuration: a new exchange, queue and recorder, and *fresh*
participants from the participant factory. A reset run therefore reproduces the original exactly.

**Failure.** If a participant callback (or the engine) raises while the simulation is changing,
some participants may already have been told about an event and others not. The simulation
then moves to `failed`, a terminal state: the exception propagates, is kept in
`simulation.failure`, the recording is closed, and every further step is refused until a reset.

## Participants

A `Participant` subclass overrides the callbacks it needs:

| Callback | When it is called |
| --- | --- |
| `on_start` | Once, at start. |
| `on_wakeup` | When a timer the participant scheduled fires. |
| `on_order_report` | The outcome of one of its own submissions. |
| `on_fill` | Every execution involving one of its orders. |
| `on_cancel` | Its cancel was processed, or self-trade prevention removed its order. |
| `on_stop` | Once, when the run stops or completes. |

**Information boundary.** A participant acts only through the `SimulationContext` it is given.
The context binds its identity, so a participant can only trade as itself. It sees public market
data: the book, the statistics and the anonymised trade tape. It also sees reports about its own
orders. A `Fill` carries no counterparty identity, and a participant's own orders are visible to
it but no one else's. Strategies therefore cannot use information a real market
participant wouldn't have.

**Ownership-checked cancels.** At arrival the kernel looks up the order:
* a missing order gives `NOT_FOUND`;
* someone else's order also gives `NOT_FOUND`, and the exchange is never touched, so cancels
  cannot be used to discover other participants' orders (the digest still records which case
  it was);
* otherwise the order is cancelled.

Order ids are assigned by the exchange from one global counter, as on many real venues, so the
gap between two of a participant's own order ids reveals how many orders were accepted in
between. The public tape does not carry the exchange's global sequence number, which would also
reveal rejected and cancelled orders.

**Notification order.**
1. The executions and self-trade-prevention cancels caused by one submission are delivered in
   exchange sequence order, with the aggressor's fill before the resting order's fill for the
   same trade.
2. The submitter then receives its `OrderReport`.

**External actions.** `submit_now` and `cancel_now` process an order or cancel immediately at
the current time. The API uses them for the manual user. `apply_event` does the same for events
that change the market itself (see [External inputs and replay](#external-inputs-and-replay)).

**No re-entrancy.** Every control method (`start`, `pause`, `resume`, `stop`, `reset`, `step`,
`run_until`, `submit_now`, `cancel_now`, `apply_event`) refuses to run from inside any participant callback,
`on_start` and `on_stop` included.

**Scripted participants.** `ScriptedParticipant` replays a fixed list of timed orders and
cancels, which is useful for scenarios, tests and replays. A scripted cancel names an earlier
scripted order by its position in the script, because exchange order ids are only known at
runtime. A cancel whose time comes before its order has been reported is held until the report
arrives; a cancel of a rejected order is not sent.

## Recording

`MarketRecorder` keeps, per instrument:
* the **public tape** (`PublicTrade`): time, price, quantity and aggressor side, with no order
  ids or traders. It can optionally be bounded with `trade_history_limit`;
* **OHLCV bars** of width `bar_interval_ns`.

Bars are half-open intervals `[k·w, (k+1)·w)`, and a trade belongs to the bar its *timestamp*
falls in. Bars are therefore a pure function of the trade stream, independent of the order in
which same-instant events are processed. An interval with no trades carries the previous close
forward with zero volume; before the first trade, that close is the reference price. The final
partial bar is closed when the run ends, and nothing can be recorded afterwards. Bar volume
always equals traded volume. Bars are built eagerly, so a simulation may record at most
`MAX_BARS` (10 million) bars in total.

For live publishing (`track_changes=True`), `drain_changes()` returns:
* the books that changed;
* the new public trades;
* every newly closed bar, including bars closed as a side effect of a trade landing in a later
  bar.

## Market environment, news and portfolios

`Simulation(config, participants, environment=lambda: MarketEnvironment(env_config))` installs
a market environment (see [trading-agents.md](trading-agents.md) for its model).
* The environment is a participant with a reserved id (999999) and a context that can also
  publish news. It starts before every other participant, so fundamental values exist before
  anyone asks. Like every participant, it is rebuilt on reset.
* **News** is an event of its own (`NewsArrival`). It is digested, kept in a public log
  (`ctx.recent_news()`), reported in `drain_changes()`, and delivered through `on_news` to every
  participant in id order at the instant it is published.
* **Portfolios.** The kernel keeps an exact portfolio for every participant: cash, positions,
  average-cost P&L. All start with `config.initial_cash`. Every trade is booked to the buyer and
  the seller before any callback runs, so callbacks always see books that include the trade.
  Observers read portfolios with `simulation.portfolio(id)`; participants read their own with
  `ctx.portfolio`. Both views are read-only.
* **Contexts also offer:**
  * `ctx.activity`, the trading-activity level;
  * `ctx.mark(i)`, the midprice, else the last trade, else the reference price, exactly
    (`ctx.mark_float(i)` is the same as a float, for decisions made in floating point);
  * `ctx.trades_after(i, trade_id)`, the tape's trades newer than one already seen;
  * `ctx.reference_price(i)`;
  * `ctx.fundamental_estimate(i)`, for participants granted a signal: a noisy view of the
    current value only.

## External inputs and replay

A visitor can act on a running or paused market in two ways: trade in it, or cause an event with
`simulation.apply_event(event)` ([`inputs.py`](../python/udeshi_markets/simulation/inputs.py)).

| Event | Effect, at the current simulated time |
| --- | --- |
| `NewsEvent(instrument, impact, headline)` | Moves the log fundamental value by `impact` and delivers the news to every participant at once, like the market's own news but with `external=True` for observers. |
| `ShockEvent(instrument, impact)` | The same jump, announced to nobody. |
| `LiquidityEvent(instrument, side, quantity)` | A market order from the environment. Returns its report: what the book could not fill is cancelled. |
| `VolatilityEvent(duration_ns)` | Holds the volatile regime for that long; overlapping ones last until the latest end. The natural regimes keep alternating underneath. |

* **Pairs.** A jump in a leader takes its follower along. A follower's value is its leader's plus
  a mean-reverting deviation, so a jump in the follower alone goes into the deviation and fades
  with the pair's half-life (120 s by default).
* **Limits.** An event needs a market environment and an active simulation. No jump may take a
  value further than tenfold from where it started (`ExternalJumpError`), so a sequence of
  events cannot walk prices off without bound. The API adds its own limits: 0.01% to 20% per
  jump, either way, and 200 events per run.

**How a run with inputs stays deterministic.** An input depends on when somebody clicked, so it
is not a function of the seed. It is made part of the run instead:

1. **Position.** Every input is recorded with the simulated time and the number of queued events
   processed before it (`simulation.inputs`). The count is needed because several events can
   share one instant: the time alone would not say between which two of them the input fell.
2. **Digest.** An event is folded into the run digest as a record of its own, before the records
   of its effects. Manual orders and cancels are digested as before. A run without inputs has no
   such records, so its digest is the one it always had.
3. **No shared randomness.** Applying an event draws nothing from the environment's random
   stream. The news, shocks and diffusion the run would have had anyway still happen, at the
   same times and sizes; a test compares the two paths.
4. **Replay.** `replay(simulation, inputs, events_processed=…, time=…)` drives a freshly built
   simulation to each position, applies the input there, and continues to the given position. The
   digest is then identical, whatever the pacing, pauses and steps of the original were. An input
   log that does not fit the run raises `ValueError` or gives another digest.

The first 5,000 inputs of a run are recorded. Later ones still happen, but
`simulation.inputs_complete` turns false and that run can no longer be replayed. A reset starts
an empty record.

The API serves the record as JSON, and this rebuilds the run from it and compares the digests:

```bash
curl -s localhost:8000/api/simulations/ID/inputs | uv run python -m udeshi_api.replay
```

**What an event does to the price.** Measured with `tools/preset_report.py --reaction` in the
`liquid` preset below. Each run is compared with its twin, the same seed without the event. The
event comes at 300 s. The table gives the median difference between the two midprices over 10
seeds and the four instruments that are not followers.

| Difference in midprice, bps, after | 1 s | 10 s | 30 s | 60 s | 120 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| News, +3% | 3 | 13 | 69 | 240 | 360 |
| Unannounced shock, +3% | 0 | 12 | 64 | 233 | 352 |
| Forced sale of 200 | -16 | -15 | -15 | -7 | 6 |
| Forced purchase of 200 | 19 | 17 | 17 | 4 | -11 |
| High volatility for 120 s (absolute) | 0 | 5 | 30 | 45 | 62 |

A +3% change takes one to two simulated minutes to reach the price, and the price then overshoots
it. News is only slightly faster than a silent shock, because only the fundamental traders react
to it, and their private signals show them the shock soon anyway. Single paths are noisy: after
any input the two runs diverge, so a difference of a few bps at 120 s means nothing.

High volatility has no direction, but the market is visibly busier. In the same ten seeds, for a
spell of 60 s at 300 s (medians; trades and high-low range are over all five instruments):

| | Trades | High-low range, % |
| --- | ---: | ---: |
| The minute before | 682 | 0.78 |
| The volatile minute | 1344 | 1.35 |
| The same minute without it | 662 | 0.64 |

There were more trades than in the minute before in 9 of the 10 runs, and a wider range in 9.

## Market presets

`GET /api/presets` serves five ready-made markets
([`presets.py`](../backend/udeshi_api/presets.py)). They differ only in settings any simulation
accepts. `tools/preset_report.py` measures them. The table gives means over 10 seeds, with the
lowest and highest seed in brackets. Each run is 10 simulated minutes after a 2-minute warm-up,
sampled every simulated second in all five instruments.

| | `liquid` | `news` | `thin` | `bubble` | `stress` |
| --- | ---: | ---: | ---: | ---: | ---: |
| Levels per side (median) | 6 [6, 7] | 6 [5, 7] | 3 [3, 3] | 7 [6, 8] | 3 [3, 4] |
| Shares per side (median) | 95 [91, 102] | 85 [80, 95] | 29 [28, 30] | 83 [80, 89] | 27 [25, 29] |
| A side empty, % of samples | 0.3 [0.0, 0.9] | 11.8 [3.1, 25.7] | 13.5 [12.0, 15.9] | 11.1 [1.3, 16.3] | 33.5 [30.7, 35.9] |
| Spread, bps (median) | 6.9 [6.7, 7.0] | 7.9 [7.7, 8.0] | 10.8 [10.6, 11.0] | 5.7 [5.3, 6.0] | 9.9 [9.3, 10.4] |
| Trades per simulated second | 13.2 [10.6, 18.9] | 15.4 [11.3, 21.3] | 7.4 [5.9, 10.0] | 8.2 [6.5, 11.5] | 13.5 [12.3, 16.7] |
| High-low range of the mid, % | 2.9 [2.0, 4.8] | 7.9 [3.8, 12.3] | 2.7 [2.0, 4.0] | 11.1 [5.5, 13.7] | 4.7 [3.8, 6.5] |
| Distance from fundamental, bps (mean) | 39 [27, 51] | 83 [40, 193] | 32 [27, 39] | 825 [670, 991] | 69 [48, 87] |
| News items | 3 [1, 5] | 19 [16, 26] | 3 [1, 5] | 3 [1, 5] | 2 [0, 5] |
| Forced orders | 0 [0, 1] | 0 [0, 2] | 0 [0, 1] | 0 [0, 1] | 20 [12, 27] |
| P&L of the market makers | -6,457 [-15,347, -2,068] | -25,518 [-48,806, -12,539] | -2,252 [-3,782, -1,152] | -18,568 [-29,606, -14,907] | -5,275 [-9,236, -2,828] |
| P&L of the random traders | -2,466 [-5,810, -635] | -8,979 [-19,164, -1,078] | -1,403 [-4,349, 134] | -21,903 [-25,985, -15,888] | -4,219 [-6,519, -1,251] |
| P&L of the momentum traders | 58 [-668, 626] | 619 [-1,383, 4,370] | -546 [-1,169, 164] | 40,417 [30,794, 53,791] | -2,995 [-5,016, -907] |
| P&L of the fundamental traders | 8,915 [2,169, 18,655] | 34,384 [16,366, 68,859] | 4,225 [1,935, 8,252] | — | 12,563 [7,179, 17,378] |

* `liquid`: 20 random traders, 15 market makers, 5 momentum, 5 fundamental and 1 pairs trader in
  the default environment. This is the default quick start.
* `news`: the same with 10 fundamental traders, 30 news items an hour per instrument with a mean
  impact of 2%, and no unannounced shocks. NOVA follows ACME and has no news of its own.
* `thin`: the default population of 26 agents.
* `bubble`: 40 momentum traders, 20 random, 10 market makers and nobody with a private signal of
  the value.
* `stress`: 3 market makers, 25 random, 15 momentum, 5 fundamental and 1 pairs trader, with three
  times the default volatility and 120 forced orders an hour.

## Determinism

* **Run digest.** Every processed event and its complete outcome are folded into a BLAKE2b
  digest:
  * ids, sequence numbers, status and reasons, and quantities;
  * every trade and every self-trade-prevention cancel.

  * how and when the run ended.

  Records have fixed sizes, and wakeup tags are length-prefixed, so different runs cannot
  produce the same byte stream. Two runs are identical exactly when their digests match. Manual
  API orders and external events are hashed like any other event. A golden digest for a fixed multi-participant scenario is pinned in the
  tests and checked on Linux and macOS in CI.
* **Random numbers** ([`rng.py`](../python/udeshi_markets/simulation/rng.py), with the arithmetic
  in [`random.hpp`](../engine/include/udeshi/random.hpp)).
  * Library-defined distributions such as `random.gauss` or NumPy `Generator` methods may
    change algorithm between versions. The platform maths library (`math.log`) can also differ
    in the last bits between operating systems. Either breaks reproducibility.
  * `DeterministicRng` therefore uses SplitMix64 for raw 64-bit words and builds every
    distribution from exactly rounded IEEE operations: `+ − × ÷` and `sqrt`. It runs in C++,
    built without fused multiply-adds, and the tests compare it bit for bit with the same
    algorithms in pure Python.
    * The logarithm is its own: `x = m·2ᵉ` with `m ∈ [√½, √2)`, and `ln m = 2·atanh(s)` summed
      in Horner form, smallest term first, with ln 2 split in two parts. It is within 2 ulps of
      a 60-digit reference (a test checks 4,000 inputs, including the hardest ones).
    * Normals use the Marsaglia polar method, which needs only `log` and `sqrt`.
    * Exponentials use inversion.
  * Each participant gets its own stream, `DeterministicRng.derive(seed, "participant", id)`,
    so adding a participant doesn't perturb the others' randomness. Labels are encoded with
    their type, so the int `3` and the string `"3"` name different streams.
  * Golden values pin the streams across platforms and Python versions.
* **No hidden nondeterminism.** Participants are started and notified in id order. No iteration
  over an unordered container decides event order. The C++ engine is deterministic by design
  (see [matching-engine.md](matching-engine.md)).

## Example: a headless run

```python
from udeshi_markets import Side
from udeshi_markets.simulation import (
    SECOND, OrderIntent, ScriptedOrder, ScriptedParticipant, Simulation, SimulationConfig,
)

def participants():
    return [
        ScriptedParticipant(1, [ScriptedOrder(1 * SECOND, OrderIntent(0, Side.SELL, 10, price=10_100))]),
        ScriptedParticipant(2, [ScriptedOrder(2 * SECOND, OrderIntent(0, Side.BUY, 4, price=10_100))]),
    ]

simulation = Simulation(SimulationConfig(duration_ns=10 * SECOND), participants)
summary = simulation.run()
print(summary.trades, summary.volume, summary.digest)      # 1 4 <digest>
print(simulation.recorder.bars(0)[2])                       # the bar containing the trade
```

## Live runs

The API's `LiveRunner` sits on top of the kernel. It is a presentation layer, not part of the
simulation.
* Every tick (50 ms by default) it measures the wall-clock time that actually elapsed and
  advances the simulation by `elapsed × speed`.
* It then publishes what changed to WebSocket subscribers.
* A tick has a wall-clock budget (25 ms by default), so a heavy simulation cannot starve the event
  loop. Such a simulation simply falls behind real time: the lateness is dropped rather than added
  to the next tick. Correctness is unaffected because event order never depends on pacing.
* A simulation with a warm-up first runs to it in slices of the same budget.
* Headless runs and experiments never use the runner.

## Limitations

* The kernel is single-threaded and runs in Python. The hot path, matching, is C++. Phase 6
  will profile whether event dispatch or agent code needs to move to C++ for large Monte Carlo
  sweeps.
* Latency is a single configured constant for every participant. Per-participant or random
  latency would be a straightforward extension of the scheduling call.
