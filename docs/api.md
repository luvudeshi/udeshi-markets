# API

The `udeshi_api` package ([`backend/`](../backend)) is a FastAPI service over the simulation
layer. Interactive documentation is served at `/docs` (Swagger UI) and `/redoc`, and the OpenAPI
schema at `/openapi.json`. `python -m udeshi_api.openapi` prints the same schema; the
frontend's TypeScript types are generated from it, and CI fails if they fall out of date.

```bash
uv run python -m udeshi_api                 # http://127.0.0.1:8000/docs
docker compose up --build                   # same, in a container
```

Settings come from environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `UDESHI_HOST` / `UDESHI_PORT` (or `PORT`) | `127.0.0.1` / `8000` | Bind address. |
| `UDESHI_TICK_SECONDS` | `0.05` | Live runner tick (update rate 1/tick). |
| `UDESHI_TICK_BUDGET_SECONDS` | `0.025` | Wall-clock time one tick, or one slice of a warm-up or of a long step, may spend advancing a simulation before other requests are served (see [Pacing](#pacing-warm-up-and-idle-markets)). |
| `UDESHI_MAX_EVENTS_PER_TICK` | `200000` | Cap on the events processed in one tick. |
| `UDESHI_MAX_SESSIONS` | `8` | Simulations kept in memory. Beyond this one is [evicted](#eviction), or creation is refused. |
| `UDESHI_IDLE_PAUSE_SECONDS` | `0` (off) | A running simulation with no stream client for this long stands still until one connects. |
| `UDESHI_OWNED_SIMULATIONS` | `false` | `true`: changing a simulation or trading in it needs its [control key](#control-keys). |
| `UDESHI_MAX_STREAMS` / `UDESHI_MAX_STREAMS_PER_SIMULATION` | `0` (no limit) | WebSocket streams served at once, in total and for one simulation. Beyond them a stream is closed with code 4429. |
| `UDESHI_STREAM_QUEUE_SIZE` | `512` | Per-client WebSocket buffer, in messages. A client that falls further behind is sent a fresh snapshot. |
| `UDESHI_STREAM_BOOK_DEPTH` | `15` | Levels per side in streamed books. |
| `UDESHI_MAX_BARS` | `500000` | Most OHLCV bars a simulation may produce (instruments × duration ÷ bar interval). Larger requests get 422. |
| `UDESHI_TRADE_HISTORY` | `10000` | Recent trades kept per instrument for the tape endpoint and stream snapshots. |
| `UDESHI_CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Comma-separated allowed origins (the Next.js terminal). |
| `UDESHI_DATABASE_URL` | none | Where experiment results are kept: a SQLAlchemy URL such as `postgresql+psycopg://user:password@host:5432/db` (Compose sets one). Unset: an in-memory SQLite database, lost when the process exits. |
| `UDESHI_EXPERIMENT_WORKERS` | min(4, CPUs) | Worker processes that run experiment simulations. |
| `UDESHI_MAX_UNFINISHED_EXPERIMENTS` | `0` (no limit) | Experiments queued or running at once. Beyond this, submitting one gets 429. |

## Conventions

* **Prices are given twice.** `price` is in currency units, rounded to the instrument's tick
  grid; for example 0.15, never 0.15000000000000002. `price_ticks` is the exact integer the
  engine uses.
* **Times** are simulated seconds since the start of the run (`time_seconds`).
* **Market endpoints default to the active simulation**, the most recently created one. Pass
  `?simulation_id=…` to address another.
* **Errors** always use one shape, with a stable `code`:

  ```json
  {"error": {"code": "unknown_symbol", "message": "no market for symbol 'XYZ'"}}
  ```

  | Status | Codes |
  | --- | --- |
  | 404 | `unknown_simulation`, `no_active_simulation`, `unknown_symbol`, `order_not_found`, `unknown_agent`, `not_found` |
  | 403 | `not_yours` (a changing request without the simulation's control key) |
  | 409 | `invalid_state` (e.g. pausing a simulation that is not running), `busy` (a step while the last one is still being taken), `no_analytics`, `flat` (no position to flatten), and for events `no_environment`, `too_many_events` and `change_too_large` |
  | 405 | `http_error`, with an `Allow` header listing every method of the path |
  | 422 | `validation_error` (with per-field `details`; also for infinities, NaN and out-of-range ids), `invalid_configuration` (including a bar budget above `UDESHI_MAX_BARS`), `invalid_price`, `invalid_interval` |
  | 429 | `queue_full` (too many unfinished experiments) |
  | 503 | `server_full` (somebody is watching every simulation the server can hold) |
  | 500 | `internal_error` (logged with traceback; no internals in the response) |

## Endpoints

### Simulations

| Method & path | Body | Description |
| --- | --- | --- |
| `GET /api/simulations` | — | All simulations held in memory. |
| `POST /api/simulations` | `SimulationCreate` | Creates a simulation (201) and makes it active. All fields are optional: `instruments` (`symbol`, `reference_price`, `tick_size`; defaults to ACME, NOVA, QUANT, ORBIT, VECTOR), `duration_seconds`, `seed`, `order_latency_ms`, `bar_interval_seconds` (at least 0.001), `speed`, `initial_cash` (every participant's starting cash; default 1,000,000), `name` (a label, at most 60 characters), `warmup_seconds` (see [Pacing](#pacing-warm-up-and-idle-markets); default 0, shorter than the duration), and `agents` and `market` (see [Agents and market](#agents-and-market)). The response is the simulation plus its `control_key`, which nothing else ever returns. Beyond `UDESHI_MAX_SESSIONS`, one simulation is [evicted](#eviction), or this gets 503 `server_full`. |
| `GET /api/simulations/{id}` | — | State (`created`, `running`, `paused`, `stopped`, `completed` or `failed`, with `error` set), simulated time, progress, speed, configuration (including the effective `initial_cash`, `agents` and `market`), counters and run digest. Also how it is being run: `warming`, `effective_speed`, `idle`, `viewers` (stream clients) and `controlled`, explained [below](#pacing-warm-up-and-idle-markets). |
| `DELETE /api/simulations/{id}` | — | Stops the simulation and drops it (204). Stream clients receive `{"type": "closed"}`. |
| `POST /api/simulations/{id}/start` · `pause` · `resume` · `stop` · `reset` | — | Lifecycle transitions (409 when not allowed). |
| `POST /api/simulations/{id}/speed` | `{"speed": 10}` | Simulated seconds per wall-clock second. |
| `POST /api/simulations/{id}/step` | `{"events": 100}` | Processes that many events; only while paused. A long step is taken in slices, so other requests are answered meanwhile. Resuming, stopping, resetting or deleting the simulation ends it early; a second step gets 409 `busy`. |
| `POST /api/simulations/{id}/events` | see [Events](#events) | Causes an event in the market (201). |
| `GET /api/simulations/{id}/events` | — | The events visitors caused in this run, oldest first. |
| `GET /api/simulations/{id}/inputs` | — | The input log: `request` (the effective configuration), `inputs` (every manual order, cancel and event with its exact position, `time_ns` and `events_processed`), `complete`, `state`, `time_ns`, `events_processed` and `digest`. `python -m udeshi_api.replay` reproduces the run from it; see [simulation-engine.md](simulation-engine.md#external-inputs-and-replay). |
| `GET /api/presets` | — | Ready-made markets: `id`, `name`, `summary`, `watch` (what to look at) and `request`, the body to post to `/api/simulations`. The first (`liquid`) is the default quick start. Their behaviour is [measured](simulation-engine.md#market-presets). |

#### Events

`POST /api/simulations/{id}/events` applies one event at the current simulated time, whether the
simulation is running or paused. The body depends on `type`:

| `type` | Other fields | Effect |
| --- | --- | --- |
| `news` | `symbol`, `change_percent` (−20 to 20, at least 0.01 either way), `headline` (optional, at most 120 printable characters) | The fundamental value changes and every agent is told. It appears in `GET /api/news` with `source: "visitor"`. |
| `shock` | `symbol`, `change_percent` | The same change, unannounced. |
| `liquidity` | `symbol`, `side`, `quantity` | A market order from the market environment. |
| `volatility` | `seconds` (1 to 3600, simulated) | The high-volatility regime for that long. |

The response:
* `id` (counts from 1 in each run), `type`, `time_seconds`, `symbol` (`null` for `volatility`) and
  `description`, a sentence to show.
* What was asked for: `change_percent`, `side` and `quantity`, or `seconds`. For a forced order
  also `filled_quantity` and `average_price` (`null` if nothing filled). Fields of other types are
  `null`.
* What the market did then, which fills up as simulated time passes (`GET …/events` has it, and
  the stream sends the event again each time):
  * `price_before`: the midprice just before the event, or the last trade's price if a side of the
    book was empty;
  * `reactions`: `{after_seconds, price, change_percent}`, the same price 1, 10, 30, 60 and 120
    simulated seconds later and its change since `price_before`. The live runner stops the clock
    at exactly those times. While stepping, they are read at the first look after each 64 events;
  * `activity`: for `volatility`, once it is over, `{seconds, trades_before, trades_during,
    range_percent_before, range_percent_during}`. It compares the spell with the time just before
    it, over equally many whole bars (`null` if there is not one on each side).

These are the market's own moves, whatever caused them: a run without the event would have moved
too. Errors: 409 `no_environment` for a
simulation without agents or a market, 409 `invalid_state` unless it is running or paused, 409
`too_many_events` after 200 events in one run, and 409 `change_too_large` if a value would end up
more than tenfold from its starting price. A refused event changes nothing. The run stays
deterministic: events are digested and recorded in the input log.

#### Pacing, warm-up and idle markets

Every tick, the live runner advances a simulation by the wall-clock time that has passed × its
`speed`. The same event loop serves every request and stream, so a tick is bounded:
* It works for at most `UDESHI_TICK_BUDGET_SECONDS` (checked every 64 events), and is credited
  with at most four ticks of elapsed time.
* What does not fit is dropped, not carried over. A market too busy for the host therefore runs
  slower than asked. It does not make each tick longer than the last until nothing else runs.
* Simulations tick one at a time, and requests are served in between. Several busy markets slow
  each other down, but hold a request up no longer than one does.
* `effective_speed` says what was achieved over the last 2 seconds, in simulated seconds per
  second. A change of speed starts the measurement again. It is `null` when the simulation is not
  running, warming up, idle, or has run at its present speed for less than half a second.

Pacing never changes a run: event order, digest and analytics samples are the same at every
speed.

**Warm-up.** With `warmup_seconds`, a started simulation first runs to that time as fast as the
budget allows, so that the market opens with a history. Its state is `running` and `warming` is
`true` meanwhile, and `time_seconds` climbs. The stream carries only the `simulation` status,
then one fresh `snapshot` when the market opens at exactly `warmup_seconds`. Pausing or stopping
works during a warm-up and sends the snapshot at once. A reset simulation warms up again when it
is started. The state at the end is the one an ordinary run has at that time (same digest).

**Idle markets.** With `UDESHI_IDLE_PAUSE_SECONDS`, a running simulation without a stream client
for that long stands still. Its state stays `running`, and `idle` is `true`. It continues, with
no jump in time, when a client connects or it is resumed. Reading it over REST does not count
as watching, so leave this off for clients that only poll.

#### Eviction

A new simulation takes the place of another when `UDESHI_MAX_SESSIONS` are held. The first of
these that exists goes, and among equals the one left unwatched the longest:
1. a finished one that nobody watches;
2. one that was never started, once it is 30 seconds old, that nobody watches;
3. any other that nobody watches;
4. a finished one that is watched.

One that is watched and can still run is never evicted. If there is nothing else, creation gets
503 `server_full`.

#### Control keys

`POST /api/simulations` returns a `control_key`. With `UDESHI_OWNED_SIMULATIONS=true`, every
request that changes that simulation or trades in it (lifecycle, speed, step, delete, events,
orders, cancels, flatten) must send it as `X-Control-Key: <key>`, or gets 403 `not_yours`.
`controlled` tells clients whether keys are needed. Reads and streams are open to everyone. This
keeps visitors of a shared server out of each other's markets; it is not user authentication.

### Markets

| Method & path | Description |
| --- | --- |
| `GET /api/markets` | Summary per market: last, change, change %, OHLC, volume, VWAP, best bid/ask, mid, spread, and `fundamental_value` (see below). |
| `GET /api/markets/{symbol}` | Summary plus depth totals, resting order count, notional. |
| `GET /api/markets/{symbol}/orderbook?depth=10` | Aggregated levels per side, best first: price, quantity, order count, and `cumulative_quantity` (this level and every better one: the depth curve). |
| `GET /api/markets/{symbol}/trades?limit=50` | The tape, oldest first, with each trade's `buyer` and `seller` (see below). No order ids. `participant_id=` limits it to the trades that participant was a side of. |
| `GET /api/markets/{symbol}/history?interval_seconds=&limit=500` | Closed OHLCV bars, oldest first: the `limit` most recent. The interval must be a whole multiple of the simulation's bar interval. `after_seconds=` returns only the bars from the one that starts at (or contains) that time on, ending with the bar still forming, so a client can bring what it holds up to date. `current=true` adds the forming bar to any request, and `current=false` leaves it out. |
| `GET /api/markets/{symbol}/orders` | Your (the API user's) resting orders. |
| `POST /api/markets/{symbol}/orders` | Submit an order as the API user: `side`, `type` (`limit` or `market`), `price` (limit only), `quantity`, `time_in_force` (`gtc` or `ioc`), `self_trade_prevention`. It is processed immediately at the current simulated time, and the response includes its status and fills (201). |
| `POST /api/markets/{symbol}/flatten` | Closes your position with a market order for all of it (201, the same response as an order). Your own resting orders in its way are cancelled, since trading with them would close nothing. On a thin book it can fill in part: `cancelled_quantity` is what is left. 409 `flat` without a position. |
| `DELETE /api/markets/{symbol}/orders/{order_id}` | Cancel one of your resting orders. Another participant's order is reported as `order_not_found`, exactly like a missing one, so order ids cannot be probed. |
| `GET /api/orders` · `DELETE /api/orders` | Your resting orders in every market, oldest first, or only one market's with `?symbol=`. `DELETE` cancels them and answers with the list of those it cancelled; an empty list is not an error. |
| `GET /api/fills?limit=50` | Your fills, newest first, passive ones included: `trade_id`, `order_id` (your order), `time_seconds`, `symbol`, `side` (yours), `price`, `quantity`, `is_aggressor`. The last 1,000 are kept. |
| `GET /api/portfolio` | Your `cash`, `equity`, `realized_pnl`, `unrealized_pnl`, `total_pnl`, and `positions` for every market you have traded: `quantity` (negative: short), `average_price` (`null` when flat), `market_price` (the mark), `unrealized_pnl`, `realized_pnl`, `bought` and `sold`. |

The API user is a participant of the simulation, with id `1000000`. Its orders go through the
same kernel path, digest and ownership checks as any agent's.

`fundamental_value` is the market environment's hidden value of the instrument, in currency:
the reference price before the start, `null` without an environment. It is the *observer's*
view, for charts and research. Agents never see it: fundamental traders get noisy private
signals, and everyone else sees only prices and news.

`buyer` and `seller` on the tape are the participant ids of the two sides, the observer's view
too. The tape agents read is anonymous: the kernel gives them prices, quantities and the
aggressor side, never counterparties. The API learns the ids from the kernel's observer hook
(`backend/udeshi_api/counterparties.py`) and keeps them for as many trades as the tape holds
(`UDESHI_TRADE_HISTORY`); a reset clears them with the simulation.

### Agents and market

`POST /api/simulations` accepts two optional objects. Without either, the API user trades
alone, exactly as in a plain simulation.

* **`agents`**: counts per strategy, `random_traders` (default 10), `market_makers` (5),
  `momentum_traders` (5), `fundamental_traders` (5) and `pairs_traders` (1), at most 500 in
  total, plus `order_frequency` (default 1.0; 2.0 makes every agent act twice as often). Agents
  get ids 1, 2, … in this order: market makers, random, momentum, fundamental, then pairs
  traders. Each is assigned an instrument round-robin; a pairs trader gets a pair.
* **`market`**: the environment that moves fundamental values. Fields: `volatility` (per
  √hour, default 0.02), `volatile_multiplier` (3), `news_per_hour` (6, per instrument),
  `news_impact` (0.01, mean log impact), `shocks_per_hour` (2; unannounced jumps),
  `shock_impact` (0.005), `liquidity_shocks_per_hour` (2; forced market orders),
  `liquidity_shock_quantity` (200), and `pairs`: a list of
  `{leader, follower, half_life_seconds, deviation_volatility}` for cointegrated pairs. If
  `pairs` is omitted, the default is ACME/NOVA when both symbols exist, and no pair otherwise;
  `[]` means no pairs.

`agents` without `market` uses the default environment. `market` without `agents` gives a market
with fundamental values and exogenous events, but only the API user trading. These requests get
422 `invalid_configuration`: pairs traders with no pair, a pair naming an unknown symbol or the
same symbol twice, and an instrument following two leaders.

| Method & path | Description |
| --- | --- |
| `GET /api/agents` | Every participant, in id order: the agents, the market environment (id `999999`, strategy `environment`; its trades are the liquidity shocks) and the API user (id `1000000`, strategy `manual`). Each has `strategy`, `symbols`, `cash`, `equity`, `total_pnl`, `realized_pnl`, `unrealized_pnl`, `return_pct`, `sharpe_ratio` (per hour, from the live analytics; `null` until defined, and for simulations without a market), `positions` (shares per symbol), `trades`, `orders_submitted`, `fills` and `filled_quantity`. |
| `GET /api/agents/{id}` | The same, plus `position_details` (quantity, average price, realized and unrealized P&L, shares bought and sold), `open_orders`, its last 50 order reports (`recent_orders`), `stats` (orders, rejections, cancels, fills, aggressive and passive fills; `null` for the user and the environment) and the strategy's own `metrics`: for a market maker `spread_earned`, `adverse_selection` and `markouts_measured`; for a pairs trader its last `z_score`; for the environment its news, shock and regime counts. |
| `GET /api/news?limit=50` | Published news, oldest first: `time_seconds`, `symbol`, `impact` (the change in the log fundamental), `change_percent` (the same change in percent, (e^impact − 1) × 100), `sentiment` (`positive`, `negative`, or `neutral` for news that moved nothing), `headline` and `source` (`market`, or `visitor` for an [event](#events)). Unannounced shocks never appear. |

**Accounting.** Cash and positions come from the kernel's portfolios, which book every
execution exactly (with rational numbers) and use average-cost realized P&L. Positions are valued
at the mark: the midprice when both sides are quoted, else the last trade, else the reference
price. Across all participants, cash adds up to the total initial cash, positions to zero, and
P&L to zero: trading moves money and shares between participants but never creates them.

### Analytics

`GET /api/simulations/{id}/analytics` returns the metrics of the run so far, for simulations
with agents or a market environment (otherwise 409 `no_analytics`). The fields:
* `market`: per instrument, volatility per hour, spread, depth, imbalance and pricing error
  against the fundamental;
* `microstructure`: effective and realized spread, price impact, fill rate and trade size;
* `agents`: P&L, return, Sharpe ratio, drawdown, exposure, win rate, fill rate and average
  prices;
* `samples`, `interval_seconds` (1) and `markout_seconds` (5).

The definitions are in [quantitative-metrics.md](quantitative-metrics.md) and
[market-microstructure.md](market-microstructure.md).

#### Over time

`GET /api/simulations/{id}/timeseries` returns how the run got where it is, sampled by the same
analytics (409 `no_analytics` without a market). It is made to be drawn: columns, where entry `i`
of every list belongs to `times[i]`, in simulated seconds, and `null` is undefined there.

* `markets`: per symbol `mid`, `fundamental`, `premium_percent` (how far the midprice is above the
  fundamental value), and, over the 60 samples up to that time, `spread_bps`, `bid_depth` and
  `ask_depth` (shares in the best five levels), `imbalance` (means) and `volatility_per_hour`.
  `?symbol=` limits it to one.
* `strategies`: per strategy its number of `agents`, `average_pnl` and `total_pnl`, at the marks.
  The totals add up to zero.
* `interval_seconds` between the points, `kept_seconds` and `run`.

**However long the run, there are at most 512 points and the newest sample.** Every sample is
kept at first, one a simulated second. When 512 are held, every other one is dropped and
`interval_seconds` doubles. The points that stay never change.

To follow a run, pass the last answer's `kept_seconds` as `after_seconds`: the answer has the
later points only, to replace whatever is held after that time. If its `interval_seconds` or
`run` differs, ask again for all of them.

For one of five symbols, a full series is about 44 kB (16 kB compressed) and takes about 2 ms to
build on an Apple M4; following it takes under 1 kB and 0.04 ms a time. Keeping it costs 7 to 11
microseconds a simulated second with five symbols and 46 agents.

The live runner stops the clock at every sampling instant and markout horizon, as the experiment
runner does, so live metrics are measured at exactly the right times at any speed. The exception
is stepping, which samples after every 64 events. A reset starts the analytics afresh.

### Experiments

An experiment runs one market many times, with seeds `base_seed`, `base_seed + 1`, …, optionally
for every point of a parameter sweep. Runs execute in background worker processes, and each is
stored as it finishes. Every run is a pure function of its settings and seed, so its `digest`
and metrics are exactly what the Python library gives for the same seed.

Unfinished experiments take turns: each free worker takes the next run of the experiment that has
waited longest, so a long experiment does not hold up a short one. An experiment is `queued`
until its first run starts.

| Method & path | Description |
| --- | --- |
| `POST /api/experiments` | Queues an experiment and returns it (202). Body fields:<ul><li>`name`, `instruments`;</li><li>`duration_seconds` (default 300, at most 86400);</li><li>`runs` (seeds per point, default 10, at most 500);</li><li>`base_seed`, `order_latency_ms`, `initial_cash`;</li><li>`sample_interval_seconds` (1), `markout_seconds` (5);</li><li>`agents` and `market`, as for simulations (default: the default population and environment);</li><li>`sweep`: settings to vary, `{path: [values]}`, with paths such as `population.market_makers`, `environment.volatility` or `order_latency_ns`, and one point per combination.</li></ul>Limits: at most 50 points, 2,000 runs in total, and 60 days of simulated time across all runs. Every point is built before anything runs, so an invalid setting gives 422 `invalid_configuration` up front. |
| `GET /api/experiments` | Every experiment, oldest first. |
| `GET /api/experiments/{id}` | Status (`queued`, `running`, `completed`, `failed` with `error`, `cancelled`), progress (`runs_done` of `runs_total`), the request, and per point its `label`, `parameters` and a `summary` of every metric over the runs stored so far. Each metric summary has count, mean, stdev, stderr, a 95% Student-t confidence interval, minimum, 5th percentile, median, 95th percentile and maximum. |
| `GET /api/experiments/{id}/runs` | Every stored run: point, seed, parameters, all metrics, digest, `wall_seconds` (measured, informational). |
| `GET /api/experiments/{id}/runs.csv` · `summary.csv` | The same as CSV, in the library's format (`write_runs_csv`, `write_summary_csv`). |
| `GET /api/experiments/compare?a=&b=&point_a=0&point_b=0` | Two experiment points, metric by metric: both means, their difference, and Welch's t-test (t, degrees of freedom, two-sided p-value). Only metrics both points define are compared. `compare.csv` gives the same as CSV. |
| `POST /api/experiments/{id}/cancel` | Stops every run not yet started; a run already in a worker finishes there and is discarded. Status becomes `cancelled`. |
| `DELETE /api/experiments/{id}` | Cancels if needed, then deletes the experiment and its runs (204). |

Results are kept in the database named by `UDESHI_DATABASE_URL`. An experiment left unfinished
by a server restart is marked `failed` when the server starts again. Only scalar metrics are
stored per run, not the full time series.

## WebSocket stream

`GET /api/simulations/{id}/stream?symbols=ACME,NOVA` (WebSocket)

1. **Snapshot first.** On connect the server sends one `snapshot` message:
   `{"type": "snapshot", "simulation": {...status...}, "markets": [{"symbol", "book", "market",
   "trades", "bars"}], "agents": [...], "news": [...], "events": [...]}`. It carries
   the 100 most recent trades and closed bars per subscribed symbol, every participant as in
   `GET /api/agents`, and the 20 most recent news items and visitor events for the subscribed
   symbols. A client replaces everything it holds with a snapshot.
2. **Then incremental updates, once per runner tick, only when something changed:**

   | `type` | Payload |
   | --- | --- |
   | `simulation` | `state`, `time_seconds`, `progress`, `speed`, `error`, `name`, `warmup_seconds`, `warming`, `effective_speed`, `idle`, `viewers`, `controlled` (as in `GET /api/simulations/{id}`). Sent only when one of them changes. |
   | `book` | The same fields as the order-book endpoint, for a symbol whose book changed. |
   | `market` | The market summary for that symbol. |
   | `trades` | `symbol`, the new trades (with `buyer` and `seller`, as on the tape endpoint) and `omitted`. A jump in simulated time can trade more than the tape keeps: the message carries the newest 1,000 (never more than `UDESHI_TRADE_HISTORY`), each with its counterparties, and counts the rest in `omitted`. |
   | `bars` | `symbol`, the newly closed OHLCV bars, and `omitted`. A jump in simulated time (a step to the end, a fast tick) can close many bars at once: the message carries the newest 1,000 and counts the rest in `omitted`; the history endpoint has them all. |
   | `news` | One published news item (the fields of `GET /api/news`), for subscribed symbols. It comes before the book and trade updates of the same tick. |
   | `event` | Something a visitor did ([Events](#events)): `kind` (the event's own type: `type` names the message), `id`, `time_seconds`, `symbol` and the rest of the response there. It comes before everything it caused, and is sent again, with the same `id`, whenever it has a new reaction; market-wide events go to every client. |
   | `agents` | The leaderboard: every participant, as in `GET /api/agents`. Sent at most once per second of wall time (and once more with the final standings when the run ends), only when something in it changed, and only for simulations with agents or a market environment. |
   | `closed` | The simulation was deleted; the server then closes the socket. With a `code` and a `reason`, the stream was refused (see 4). |

3. **No silent gaps.** Each client has a bounded buffer, so a slow client cannot stall the
   market or grow server memory. Updates are queued one tick's batch at a time. When a client's
   buffer cannot take a whole batch, its pending updates are discarded and replaced by a fresh
   `snapshot`, which already includes everything it missed. Every client also receives a fresh
   snapshot after a reset (trade ids restart at 1) and at the end of a warm-up.
4. **Close codes.** The server accepts the connection, then closes it with code `4404` for an
   unknown simulation, `4400` for an unknown symbol, or `4429` when the simulation or the server
   already serves as many streams as it may, with a reason. Before the close it sends
   `{"type": "closed", "code": …, "reason": …}`: some proxies, Render's among them, pass on
   messages but not the server's close, so take the message as the end. (Closing before accepting
   would reach clients as a bare HTTP 403.) Client messages, text or binary, are ignored.

### Compact format

`GET /api/simulations/{id}/stream?format=2&focus=ACME&interval_seconds=5` (WebSocket)

The terminal uses this encoding. It carries the same state in fewer bytes (measured below), and
a client never has to poll for bars. Everything said above holds, with these differences:

* **One frame per tick.** Every frame is a JSON array of that tick's messages, to be applied in
  order. `news`, `event`, `closed` and any other one-off message look exactly as in format 1.
* **Arrays instead of objects**, with these columns:

  | Row | Columns |
  | --- | --- |
  | Level (`bids`, `asks`) | `price`, `price_ticks`, `quantity`, `orders`, `cumulative_quantity` |
  | Trade (`trades`) | `trade_id`, `time_seconds`, `price`, `price_ticks`, `quantity`, side (`1`: the buyer was the aggressor, `-1`: the seller), `buyer`, `seller` |
  | Bar (`bars`) | `start_seconds`, `end_seconds`, `open`, `high`, `low`, `close`, `volume`, `trade_count`, `vwap` |

* **A focus.** `book` and `bars` messages come only for the symbol the client is looking at,
  with bars at the interval it asked for, aggregated by the server. A `bars` message
  (`symbol`, `interval_seconds`, `bars`) holds every bar that changed since the last tick and
  always ends with the bar still forming. Each row replaces the one with the same start. Trades
  and market summaries come for every symbol.
  * Without `focus`, or for an unknown symbol, the focus is the first symbol. Without
    `interval_seconds`, or for one the bars cannot be aggregated to, it is the simulation's bar
    interval. A client can therefore state its preference before it knows the simulation.
  * The client changes it with `{"type": "focus", "symbol": "NOVA", "interval_seconds": 60}`.
    The answer is `{"type": "focus", "symbol", "interval_seconds", "book", "bars"}`, with the
    150 most recent bars. Any other client message is ignored.
  * At most 150 bars are sent at once. After a longer jump the first of them starts later than
    the client's last bar ends: `history?after_seconds=` has the ones between.
* **Changes only.** `simulation`, `market` and the rows of `agents` hold their identifying field
  (`type`, `symbol`, `id`) and the fields that changed. Merge them into what you hold.
* **The snapshot** is `{"type": "snapshot", "run", "bar_interval_seconds", "simulation",
  "markets": [{"symbol", "market", "trades"}], "focus": {"symbol", "interval_seconds", "book",
  "bars"}, "agents", "news", "events"}`. `run` counts the simulation's resets: bars held from the same run
  stay valid across a reconnection, and those of another run do not.
* **Limits.** A client more than 64 frames behind is sent a fresh snapshot. An unknown `format`
  closes with `4400`. `symbols` applies to format 1 only.

**Measured** (Apple M4, 2026-12-25): the default market with 26 agents, one viewer, seed 7,
from 10 simulated minutes on (a warm-up). Bytes are those the server sent on the socket over 20 s,
after WebSocket compression. CPU is the time spent building and encoding one viewer's messages,
without the simulation, the median of three runs of 400 ticks at 50 ms.

| Speed | Format 1 | Format 2 | Format 2, `UDESHI_TICK_SECONDS=0.1` | CPU per second, format 1 → 2 |
| --- | --- | --- | --- | --- |
| 1x | 5.6 kB/s | 2.4 kB/s | 2.1 kB/s | 0.9 → 0.8 ms |
| 10x | 22.2 kB/s | 5.8 kB/s | 5.0 kB/s | 2.6 → 1.8 ms |
| 100x | 59.3 kB/s | 20.2 kB/s | 17.9 kB/s | 6.0 → 3.3 ms |

At 100x about half of the JSON is the tape, which needs every symbol's trades. A snapshot of this
market is 39 kB of JSON, 12 kB compressed.

`backend/tests/test_stream_compact.py` checks that both formats decode to the same state, and
records a short run in both (`frontend/src/lib/stream/recording.json`) for the terminal's own
decoder to be tested against. After a change to either format, record it again with
`RECORD=1 uv run pytest backend/tests/test_stream_compact.py -k recording`.

## Concurrency model

The C++ engine and the simulation kernel are single-threaded. The service keeps them that way
without locks:
* Every route handler is `async def`. A test enforces this, because a synchronous handler would
  run in a thread pool.
* Each live simulation's runner is an asyncio task on the same event loop.
* Handlers never `await` between reading and mutating simulation state, so engine calls are
  serialised by construction. (A long step is the exception: it gives way between slices, and
  checks after each one that the simulation is still paused and the step still wanted.)
* Whatever advances a simulation (a tick, a warm-up, a step) gives way to the event loop after
  `UDESHI_TICK_BUDGET_SECONDS`.
* Experiments never touch a live simulation. Their runs execute in separate worker processes,
  and their database calls and the validation of their settings run in a thread, so none of it
  blocks the event loop.
