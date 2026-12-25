# Development Log

What has been built, the decisions behind it, and what is next. The requirements are in
[project-brief.md](project-brief.md).

## Status

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | C++ matching engine, price-time priority, cancellation, tests | **Done.** CI green; 61/61 mutants killed on Linux and macOS (68/68 after Phase 6). |
| 2 | pybind11 bindings, exchange API, discrete-event loop, integration tests | **Done.** 68 review findings, all reproduced and fixed with tests. |
| 3 | Trading agents, market dynamics, portfolio accounting | **Done.** Five strategies, a market environment, exact accounting, agents in the API. |
| 4 | Analytics, experiments, Monte Carlo, PostgreSQL | **Done.** Documented metrics, an experiment framework, persistent experiments in the API. |
| 5 | Next.js frontend, WebSocket integration, visualisations | **Done.** A live trading terminal and an experiment dashboard, tested end to end against the real backend. |
| 6 | Benchmarks, profiling, optimisation, documentation | **Done.** Measured benchmarks; three optimisations from two profiles (engine about 2×, live analytics constant-time). |
| After 6 | A faster and friendlier terminal: presets, moving the market, trading by hand, analytics | **Done.** Simulation about 2.2× faster with identical results; a budgeted runner; a new way in; phone layout. |

## Phase 1: matching engine

**Delivered:** `engine/` (C++20, standard library only):
* `OrderBook` with best-first `BookSide`s;
* `PriceLevel` (intrusive FIFO) and `OrderPool` (slab allocator, ASan-poisoned when released);
* `MatchingEngine`: validation, global ids and sequence numbers, limit / market / IOC orders,
  cancel, self-trade prevention;
* `Exchange`: symbols, tick conversion, trade-derived statistics, ring buffer of recent trades.

Documentation is in [matching-engine.md](matching-engine.md).

**Verification:**
* GoogleTest suite:
  * scenario and exact-contract tests;
  * a differential test against a naive `ReferenceEngine` over about 250k random operations;
  * direct contract properties: quantity conservation, limit respect, contiguous sequencing;
  * golden cross-platform digests;
  * fault injection in a separate binary, and death tests.
* CI runs Debug, Release and ASan/UBSan on Linux (GCC) and macOS (Clang).
* Mutation testing (`tools/mutation_test.py`, plus the weekly `mutation.yml` workflow): 61/61.

**Found by two adversarial review rounds and fixed:**
* out-of-range enums silently accepted;
* non-atomic instrument registration (heap overflow after an allocation failure);
* off-grid prices rounded past the stated limit;
* FMA making VWAP differ across platforms;
* locale-dependent symbol checks;
* a tautological conservation test;
* `Order` copies keeping live links;
* the fault-injection allocator hiding ASan mismatch checks.

**Lessons recorded:**
* CI was green while running *zero* tests, because `enable_testing()` was only called in a
  subdirectory. Test presets now fail when no tests are found.
* A battery-throttled laptop made sanitizer runs look like hangs. Heavy verification belongs on
  CI runners.
* Always check tool exit codes explicitly: a `| tail` once hid a mypy failure.

## Phase 2: bindings, simulation kernel, API

**Delivered:**
* **Bindings:** `python/bindings/module.cpp`, the `udeshi_markets._engine` extension built
  through scikit-build-core.
  * Everything is passed by value, and enums are native Python enums.
  * `price_to_ticks` exposes the single tick-conversion implementation.
  * The hand-written `.pyi` stubs are kept in sync by a test.
* **Simulation kernel:** `python/udeshi_markets/simulation/`.
  * An event queue ordered by (time, sequence).
  * A lifecycle state machine.
  * Participants act through bound contexts: their own orders only, public data only.
  * Ownership-checked cancels and configurable latency.
  * An OHLCV recorder and a BLAKE2b run digest.
  * A platform-independent RNG.

  Documentation is in [simulation-engine.md](simulation-engine.md).
* **API:** `backend/udeshi_api/`, a FastAPI service.
  * Simulation lifecycle, market data and manual order entry.
  * A WebSocket stream with bounded per-client queues.
  * A live runner that paces by measured wall-clock time × speed.
  * One error format for every failure.

  Documentation is in [api.md](api.md).
* **Tooling:**
  * `backend/Dockerfile` (multi-stage, hash-pinned dependencies, non-root) and
    `docker-compose.yml`;
  * CI jobs for Python (ruff, mypy `--strict`, pytest with warnings as errors) and for the
    Docker image (build plus smoke test).

**Key decisions:**
* **Kernel in Python, matching in C++.** Strategies need flexibility, and matching is the hot
  path. Phase 6 will profile before moving anything else to C++.
* **Participants never act re-entrantly.** Their actions are scheduled at `now + latency`, so
  callbacks cannot nest inside exchange calls.
* **The manual API user is a participant** (id `1000000`), using the same kernel path, digest
  and ownership checks as any agent. Its orders are processed immediately at the current
  simulated time.
* **Concurrency by construction.** All handlers are async on one event loop (a test enforces
  this), so the single-threaded engine needs no locks.
* **Anonymity.** The public tape carries no trader or order ids, and cancelling someone else's
  order looks exactly like cancelling a missing one.
* **PostgreSQL is deferred to Phase 4**, when experiment results give it real data to persist
  ("do not introduce unnecessary infrastructure").

**Found while building it:**
* Bars closed inside `record()` never reached the live change stream.
* `Settings.from_environment` read slot descriptors instead of defaults; mypy caught it.
* The paused runner re-sent identical status messages 20 times a second.

**Found by the adversarial review and fixed** (four lenses: bindings and build, kernel, API,
tests; 68 findings, every one reproduced by an independent verifier before it was fixed):
* **Bounded work.** A single request could make the server build tens of millions of empty bars
  on the event loop and run out of memory. There is now a bar budget (500k per simulation in
  the API, 10M in the kernel) and a 1 ms minimum interval; update payloads are built only for
  subscribers; history aggregates only the tail it returns; live tapes are bounded.
* **Stream protocol.** A reset left clients showing stale books. A slow client silently lost
  trades and bars. Close codes 4404/4400 never reached real clients, and a binary frame killed
  the stream. Now the snapshot is one message, sent again after a reset or when a client falls
  behind; the server accepts the connection before closing it with a code; frames are ignored.
* **Kernel correctness.**
  * Trades at the exact end of a run were in no bar. A run now covers [0, D), and a stop at t
    keeps the instant t.
  * A failing participant callback left a half-notified run RUNNING; it now ends in a terminal
    FAILED state.
  * The re-entrancy guard missed `on_start` and `on_stop`, and could be cleared by nesting.
  * Out-of-range ids crashed mid-dispatch after counters had changed.
* **Information leaks.** The `NOT_OWNER` cancel status let participants map other participants'
  orders; the public tape exposed the engine's global sequence number.
* **Digest and RNG.** Wakeup tags were not length-prefixed (two different runs could share a
  digest); the end of a run was not digested; RNG stream labels `3` and `"3"` collided; the
  logarithm was up to 4.6 ulp off (now within 2).
* **Bindings and build.**
  * The exception translator leaked into every other pybind11 module in the process.
  * `__eq__` broke Python's comparison protocol; the stubs allowed hashing and constructing
    classes that support neither.
  * `__version__` was not tied to the package version, and every engine symbol was exported.
  * Build dependencies were unpinned. They are now pinned and recorded in `uv.lock`.
  * The Dockerfile recompiled the engine on any backend edit.
  * CI never compiled the bindings with `-Werror` or tested the installed wheel; a new `wheel`
    job does both on Linux and macOS.
* **API details.** Infinite or NaN inputs and unusable history intervals gave 500s; concurrent
  creates could return an evicted session; 405 responses had no `Allow` header.
* **Test gaps.** About 30, including multi-instrument trading, notification order, the context's
  information boundary, end-of-run boundaries and RNG goldens for every distribution.

**Verification:**
* Python suite: bindings (with Hypothesis properties), stubs and signatures, RNG goldens,
  recorder, kernel (`test_simulation.py`, plus `test_kernel_contract.py` for the review
  fixes), the README example, the API, the WebSocket stream (including a real uvicorn server
  with a real WebSocket client), the runner and the hub. Warnings are errors.
* The binding and stub tests were checked by mutation: 16 binding mutants (fields bound to the
  wrong member, swapped values, wrong defaults, always-true `__eq__`, a missing `kw_only`) and 9
  stub mutants, all caught.
* mypy `--strict` and ruff are clean.
* CI runs the engine on Linux and macOS in debug, release and ASan+UBSan builds, plus the
  Python suite, the installed-wheel tests and the Docker image.

**Limitations carried forward:**
* Bars are built eagerly, including empty ones. That is why there is a bar budget; storing only
  non-empty bars would remove the need for it.
* Order ids come from one global counter, as on many real venues, so the gap between a
  participant's own ids reveals how many orders others had accepted in between.
* Sessions live in memory only. Persistence arrives with PostgreSQL in Phase 4.
* The live runner falls behind rather than skipping work when a simulation cannot keep up with
  the requested speed.

## Phase 3: trading agents, market dynamics, portfolio accounting

**Delivered:**
* **Market environment** (`simulation/environment.py`). It is a participant with a reserved id,
  so its timers are digested events and its liquidity shocks are real orders. It provides:
  * hidden fundamentals: a log-space martingale with calm and volatile regimes;
  * public news and unannounced shocks, as Poisson jumps;
  * liquidity shocks that sweep the book;
  * trading-activity levels;
  * cointegrated pairs (the leader's moves plus an Ornstein–Uhlenbeck deviation).
* **Portfolio accounting** (`simulation/portfolio.py`). Exact `Fraction` cash and positions for
  every participant, average-cost realized P&L, and marks at the midprice, else the last trade,
  else the reference price. The kernel books both sides of every trade before any callback.
* **Agents** (`agents/`):
  * the `TradingAgent` base: Poisson action times scaled by activity, resting-order tracking,
    order history, statistics;
  * the random, inventory-aware market-making, momentum, fundamental and pairs strategies;
  * a population builder.
* **Kernel additions:** news events, `on_news`, the environment starting first, and context
  access to portfolio, activity, marks, news and (for participants granted one) a noisy signal.
  `deterministic_exp` is within 1 ulp.
* **API:** agent populations and market parameters when creating a simulation; `/api/agents`,
  `/api/agents/{id}` and `/api/news`; `agents` and `news` stream messages; fundamental values in
  market data (the observer's view only).

Documentation is in [trading-agents.md](trading-agents.md).

**Key decisions:**
* **The environment is a participant**, not a special case in the kernel. Its randomness, timers
  and liquidity-shock orders get the same ordering, digest and accounting as everything else.
* **Accounting belongs to the kernel**, not the agents, and is exact. Agents cannot misreport
  P&L, and conservation of cash and shares is an exact, tested invariant rather than a
  floating-point approximation.
* **Information is granted, not assumed.** Only participants with `signal_noise` get a view of
  fundamentals, and only of the present. Look-ahead is impossible by construction.
* **Every strategy parameter is relative to price**, so the strategies behave the same on every
  instrument.
* **Calibration was measured, not assumed.** The fundamental traders' capacity was raised after
  measurement showed prices drifting 1.1% from value on average; it is now 0.33% (see
  trading-agents.md).

**Found while building it:** a market maker's quote computed as 10004.9999… in floating point
was floored a whole tick low. Tick rounding now has a 1e-6 tolerance.

**Found by two focused reviews and fixed** (13 bugs, every one reproduced with a script first,
each now with a regression test):
* **Position limits broke under order latency.** Orders still on their way did not count, so a
  market maker reached 214 shares against a 200 limit at 100 ms. Agents now track in-flight
  orders and cancels, and market makers wait for earlier quotes to land. The limits are checked
  after every event at 10, 100 and 500 ms.
* **Signal integrity.**
  * The fundamental signal's noise came from the participant's own stream, so copying it
    recovered the exact value.
  * Repeated calls at one instant could be averaged.
  * An ungranted participant could grant itself a signal.

  The noise now comes from a kernel-held stream, is drawn once per instant, and the grant is
  fixed when the run is built.
* **Self-trades.** They realized P&L, and 8% of trades were random traders wash-trading with
  themselves. A self-trade now moves nothing, and agents use self-trade prevention.
* **Pairs trader.**
  * A zero-variance window still produced a signal: rounding in the mean left a variance of
    about 1e-32, turning a one-tick move into |z| ≈ 10¹².
  * Legs lost their equal value when one leg was capped.
* **Robustness.**
  * Valid-looking configurations crashed runs: infinite durations, tiny rates overflowing the
    clock, float quantities.
  * A failed reset left the previous run half-replaced.
  * Reused environments carried their regime across runs.
  * News was checked only at dispatch.
* **Measurement and defaults.**
  * Markouts were taken at the next action rather than at the 5 s horizon.
  * Zero-impact news read as bad news.
  * `market_simulation()` failed with its own defaults.

**Verification:** 351 Python tests (mypy `--strict` and ruff clean; CI on Linux and macOS),
including:
* Portfolio worked examples, and a Hypothesis property: conservation, realized + unrealized =
  equity change, zero-sum.
* Environment behaviour, including exact news impacts and the stationary pair deviation.
* Every strategy's decision rule, against a recording fake context.
* Whole-market tests: exact conservation, books agreeing with fills, prices tracking
  fundamentals, every strategy trading, no rejected agent orders, and a cross-platform golden
  digest.

**Limitations:**
* Each agent trades one instrument, or one pair.
* The market maker's fair value comes from trades only.
* Indicators are sampled at Poisson times.
* There are no fees or borrowing costs, and one market-wide regime.

## Phase 4: analytics, experiments, Monte Carlo, PostgreSQL

**Delivered:**
* **Kernel hook.** A read-only `SimulationObserver` sees every processed order with the best bid
  and ask just before it reached the exchange: the prevailing quote that trades are measured
  against. Observers are told about resets.
* **Analytics** (`analytics/`):
  * a `MarketObserver` that samples books, fundamentals, equity and exposure, records every trade
    with its pre-trade midprice, and reads each trade's midprice exactly at its markout horizon;
  * market metrics: volatility, spread, depth, imbalance, and pricing error against fundamentals;
  * microstructure metrics: effective and realized spread, price impact, fill rate, trade size;
  * agent metrics: P&L, return, Sharpe ratio, drawdown, exposure, win rate, fill rate, VWAP;
  * statistics with exact zero-variance handling, and an in-package Student-t distribution
    (confidence intervals, Welch's test).
* **Experiments** (`experiments/`):
  * specs whose run k uses seed `base_seed + k`;
  * runs as pure functions of (spec, seed), executed in spawned worker processes, with results in
    seed order;
  * Monte Carlo, parameter sweeps over spec, population and environment settings, per-metric
    summaries with t intervals, Welch comparisons, and CSV export.
* **Persistence and API:**
  * experiments and their runs stored with SQLAlchemy Core: PostgreSQL in Compose and in a CI
    job, in-memory SQLite by default;
  * background execution on a process pool, never blocking the event loop;
  * `/api/experiments` (create, list, detail with per-point summaries, runs, CSV exports,
    comparison, cancel, delete);
  * live `/api/simulations/{id}/analytics`, and Sharpe ratios on the leaderboard.

Documentation is in [quantitative-metrics.md](quantitative-metrics.md) and
[market-microstructure.md](market-microstructure.md).

**Key decisions:**
* **Analytics observe, never participate.** The observer is not a participant: it sees
  everything, acts on nothing, and observing a run leaves its digest unchanged (tested).
* **Exact horizons.** `run_observed` stops the clock at every sampling time and markout
  horizon, so a markout is read at exactly t + τ. Live sessions read it at the first tick after.
* **Undefined is None.** A Sharpe ratio of a flat equity curve or a spread without trades is
  undefined, and aggregates count only the runs where a metric exists.
* **Deterministic parallelism.** A run depends only on its spec and seed, so a parallel
  experiment equals a sequential one exactly (tested).
* **No new heavy dependencies.** Statistics are self-contained (no SciPy), and storage is
  SQLAlchemy Core without an ORM or migration framework.

**Measured** (seed 1, default 30-minute market):
* Price impact is almost the whole effective spread (about 13 bps of about 13 bps), so liquidity
  providers keep close to nothing: the adverse-selection result of Glosten–Milgrom.
* Market makers lose (Sharpe −4.8 per hour), and informed fundamental traders win (+5.5 per
  hour).
* The brief's two example experiments differ significantly in spread (9.1 against 6.7 bps,
  p = 0.0005) and depth (71 against 132 shares, p = 0.0003).

**Found by the review and fixed** (7 bugs, reproduced first, each with a regression test):
* With an observer attached, an order for an unknown instrument failed the run.
* Rejected orders counted as submitted shares, so fill rates could go negative.
* A sweep's key order could change which instruments are paired.
* Observers reused after a reset double-counted and stopped sampling.
* An observer created mid-run crashed.
* Comparisons reported t with the opposite sign of the difference.
* The t distribution lost precision near zero, and tiny p-values came out as 0. It is now
  checked against SciPy on 576 points: CDF within 3.2e-10, tails within 1e-9 relative.

Integration also removed an observer leak: each live reset left one more observer registered.

**Verification:**
* 416 tests, including metrics worked out by hand on a scripted market (effective 200 bps =
  realized −200 + impact 400), statistics against published tables and SciPy, and experiment
  determinism under parallelism.
* The storage tests also run against real PostgreSQL in CI.
* The live API was exercised end to end: a sweep, CSV exports, a comparison, analytics and the
  leaderboard.

**Limitations:**
* Only scalar metrics are stored per run, not full time series.
* The markout horizon is a single parameter.
* Live analytics read horizons at tick granularity.
* p-values from a handful of runs assume roughly normal sample means.

## Phase 5: trading terminal, WebSocket integration, visualisations

**Delivered** (`frontend/`, documented in [frontend.md](frontend.md)):
* **A Next.js 16 trading terminal** (React 19, TypeScript strict, Tailwind 4, exact versions
  pinned):
  * market overview with volatility;
  * a live order book with a depth chart;
  * candles with volume, trade prints, news markers and the hidden fundamental value;
  * a trade tape naming buyer and seller;
  * a sortable leaderboard with per-agent detail;
  * order entry as the API user;
  * simulation controls with a configuration dialog.
* **An experiment dashboard:**
  * create experiments, sweeps included, and follow their progress;
  * inspect each metric's distribution per sweep point (box, whiskers, mean with its 95%
    interval, and every run as a dot);
  * compare any two points with Welch's t-test, with CSV downloads throughout.
* **Live data:**
  * one WebSocket per simulation, applied by a pure reducer: the snapshot replaces
    everything, then each update replaces or appends;
  * batched delivery, at most one render per 33 ms;
  * reconnection with backoff, ending only for unknown or deleted simulations.
* **Typed end to end.** TypeScript types are generated from the API's OpenAPI schema; CI
  regenerates them and fails if they differ.
* **Backend additions for the terminal:**
  * every trade's `buyer` and `seller` (the observer's tape, below);
  * `cumulative_quantity` on book levels;
  * `change_percent` on news;
  * a cap with an `omitted` count on streamed trade batches;
  * `python -m udeshi_api.openapi`;
  * CORS for `127.0.0.1:3000` too.
* **Delivery:**
  * a terminal Docker image (standalone server, non-root, API address read at startup);
  * a `web` service in Compose, so `docker compose up` starts the whole stack;
  * a CI job: ESLint, Prettier, tsc, Vitest, the generated-types check, and Playwright
    against the real backend;
  * the Docker job builds and smoke-tests the terminal image.

**Key decisions:**
* **The observer's tape.** The brief's tape shows buyer and seller, but agents must not learn
  their counterparties. The recorder's tape stays anonymous, and agents read only that. The
  API, an observer like the analytics (it already shows hidden fundamental values), learns
  the counterparties from the kernel's observer hook and names them. A test reconciles every
  trade's counterparties with each participant's own portfolio.
* **Display only, enforced by the API.** Wherever a panel needed a derived number, the
  backend gained it rather than the frontend computing it:
  * cumulative depth;
  * candles aggregated to the chosen interval;
  * volatility;
  * a news item's percent change.
* **A store, not a cache.** One Zustand store holds what the stream delivered. Everything
  REST-only goes through one `usePoll` hook. In that hook, a key means a different thing
  (drop the old result) and a version means the same thing changed (keep showing it until
  the new one arrives); late answers are discarded; failures are retried and reported.
* **Tests against the real stack.** Playwright starts the FastAPI backend and a production
  build. Each test steps a paused market by a fixed number of events, so what is on screen
  is deterministic and can be checked value by value against the REST API.
* **Parallel build, one design.**
  * Five agents built the panels in parallel, each in its own git worktree with its own
    files and test spec, on one shared scaffold: tokens, primitives, client, store, and test
    harness.
  * After merging, duplicated helpers were folded into `src/lib`: one error description and
    one polling hook.

**Found by the review and fixed** (11 bugs, each reproduced first and kept as a regression
test, most in `e2e/regressions.spec.ts`):
* **While paused,** open orders were not refetched after a step (a filled order kept a
  Cancel button), and the market totals missed manual trades. One `useMoment()` signal (the
  time and the newest trade id) now drives every REST panel while paused.
* **Requests that failed once** (load, duration, totals, picker list) left a panel empty
  until reload, with no message. Failures are now retried, logged and shown.
* **A late news answer** for an outdated request replaced the newer marker list. (It was
  already gone once the polling hooks were merged; the reproduction now guards it.)
* **The "API unreachable" status** never cleared when the API came back.
* **News impact** (a change in the log fundamental) was shown as a percent change: +30% for
  a +35% move. The backend now provides `change_percent`.
* **Sweep points and summary metrics** could not be chosen from the keyboard.
* **A big step** streamed trades whose counterparties the bounded ledger had already
  evicted (buyer and seller null). Streamed batches are now capped at what the tape keeps,
  with an `omitted` count.
* **Observers missed an order** whose fill callback raised. Its trades were on the tape, but
  the analytics and the counterparty ledger never saw them. The observers are now called in
  a `finally` (golden digests unchanged).
* **`python -m udeshi_api.openapi`** read the shell's environment and connected to its
  database.
* **The CI smoke test** of the terminal image would pass with broken static assets or a
  baked-in API address. It now fetches a script and a stylesheet and checks the runtime
  address.

**Verification:**
* Python: 423 tests (+7 this phase), with ruff and mypy `--strict` clean.
* Frontend:
  * 40 Vitest unit tests: the reducer, the connection, formatting, sorting, forms, chart
    placement and experiment scales;
  * 26 Playwright tests against the real backend;
  * ESLint with no warnings;
  * tsc strict with `noUncheckedIndexedAccess`;
  * Prettier.
* The terminal was checked visually at 1600×960 on live markets. The screenshots in the
  README and [frontend.md](frontend.md) are generated by a Playwright spec.

**Limitations:**
* Analytics, totals, open orders, agent details and experiments are polled, not pushed.
* Live analytics are recomputed over the whole run on each request: 35 ms at 30 simulated
  minutes, 200 ms at 2 hours. Polling every 5 s keeps that small; incremental analytics are
  Phase 6 work. The leaderboard's Sharpe ratios have the same cost profile.
* The chart draws trade dots for the 200 most recent trades per symbol only.
* The terminal trades as the one API user. There are no accounts, as in the brief.

## Phase 6: benchmarks, profiling, optimisation, documentation

**Delivered** (documented in [benchmarking.md](benchmarking.md)):
* **An engine benchmark harness** (`bench/`, C++, no new dependencies).
  * Each workload is recorded once against a real engine, so every cancel names a resting
    order. It is then replayed exactly on fresh engines, and every replay must end in the
    recorded state, with a checksum that agrees across replays.
  * It measures:
    * throughput (median of repetitions);
    * per-operation latency (nearest-rank p50, p95, p99, p99.9 and max, by kind of
      operation);
    * allocations per operation (a counting `operator new`);
    * heap and RSS per resting order.
  * Workloads:
    * book sizes from 1k to 1M orders;
    * 1 to 10k price levels per side;
    * submission patterns: passive, maker/taker, 1-, 10- and 50-level sweeps, and a mixed
      flow;
    * cancellation storms: random, oldest and newest first, missing, requoting;
    * the Exchange layer.
* **A simulation benchmark** (`bench/simulation_bench.py`): the kernel's events/s, and what
  the live API pays per request against run length.
* **Reporting and CI.** The tables in the docs are generated from the result JSON
  (`tools/bench_report.py`). A CI job runs the full engine set on Linux on every push and keeps
  the JSON.
* **Measured results** (Apple M4, one core):
  * a mixed order flow at 26.7 M operations/s, a mean of 37 ns;
  * random cancels on a 1M-order book at 14.9 M/s;
  * 130 heap bytes per resting order;
  * the Python kernel at about 87,000 events/s.

**Profiles and optimisations** (each measured before and after on the same workloads):
* **Engine, the id index.** `sample` showed `malloc` and `free` first, from the
  `std::unordered_map` order-id index (a heap node per resting order). `OrderIndex` replaced
  it: open addressing over one array, Fibonacci hashing, backward-shift deletion, no
  allocation per order.
  * Add/cancel throughput rose 1.8–1.9× at 10k–1M orders, and up to 3.9× with few price
    levels.
  * Random cancels on a 1M-order book went 3.1 → 14.9 M/s.
  * When it doubles, it still rehashes in one go (6.1 ms at 2^20 entries, timed by the
    harness), which is documented.
* **Engine, the trades vector.** Takers allocated 1.9 times each as it doubled. It now reserves
  8 trades at the first trade. Measured against a build with the new index only
  (`apple-m4-index-only.json`, run just before the final one), the mixed flow went 23.8 → 26.7
  M/s and allocations per operation 0.33 → 0.22.
* **Python, live analytics.** cProfile showed every analytics request, and every leaderboard
  Sharpe ratio, recomputed over the whole run, at 130 ms per request at 2 simulated hours.
  `MarketObserver` now keeps running aggregates, and requests cost 0.6 ms at any run length.
  * Sums, means, drawdowns and counts are bit-for-bit identical; `FloatSum` reproduces
    CPython's `sum`.
  * Variances use Welford's algorithm, within 1e-12.
  * The kernel itself had no single hot spot. Its time is spread over exact `Fraction`
    accounting, the run digest and enum access, all deliberate, so it was left alone.

**Key decisions:**
* **Measure the engine, not the harness.** Workloads are generated before timing, and replays
  are verified so a fast but wrong replay cannot pass. Throughput and isolated latency are
  reported separately, because they answer different questions (memory-level parallelism in a
  stream).
* **Report the instruments' limits.** The Apple clock's 41.67 ns tick is stated beside every
  percentile. The Linux runner's clock ticks every nanosecond (reads 20–30 ns apart), which
  gives a second view.
* **Optimise only what the profile showed, and stop.** The next engine candidate, a flat
  price-level ladder, is documented with its evidence (throughput falls as levels thin out)
  but not built: a deeper change to the book's invariants than the gain justifies yet.
* **The mutation suite grows with the code.** Seven new mutants cover the index. The
  `reserve` was placed so an existing mutant still applies, and all 68 are killed on Linux and
  macOS.

**Fixed along the way:** the Python wheel's CMake build inherited `UDESHI_BUILD_BENCHMARKS`,
so the API image (whose context has no `bench/`) failed to configure. This was confirmed by
building from exactly the Dockerfile's files, and fixed.

**Found by the review and fixed** (9 issues, each reproduced first):
1. **`OrderBook::insert` accepted order id 0**, which the new index uses to mark an empty slot.
   The order was then lost from the index, and a duplicate id 0 was accepted. The engine never
   assigns id 0, so only direct users of the primitive could hit it. It is now rejected, with
   a test and a mutant.
2. **Replay verification was too weak.** It compared only the final sequence number and order
   count, so replays with other prices or quantities passed. Each replay is now checked
   against the recording: every field of every result, and the final book level by level.
   `--self-check` in CI shows that nine changed replays fail.
3. **The baseline's 13.6 ms maximum was misattributed.** The docs blamed it on an index rehash
   that never happens in that phase.
4. **The docs said the new index removed rehash stalls.** It does not: it rehashes when it
   doubles. The harness now times those inserts.
5. **RSS per order was understated.** Each size was measured after earlier books had been
   freed in the same process; each now runs in a fresh process.
6. **Prose figures had drifted from the result files:** speed-ups, a level-count figure and the
   allocation split.
7. **An experiment-cost figure appeared in no result file.** It is now derived from the
   recorded runs.
8. **The clock's "resolution" was really the shortest read-to-read gap.** The counter's tick is
   now reported (41.67 ns on the M4, 1 ns on Linux) beside the read gaps.
9. **`RunningMean` silently dropped floats after an int first value.** This was latent: no
   caller mixes types. Mixing now raises `TypeError`.

**Final audit against the brief and the result files.** It found:
* the README lacked the brief's *Future improvements* section and a second screenshot;
* the index-doubling and reserve-only figures came from runs that were not recorded;
* the Python tables were typed by hand;
* a few counts were wrong (deep-book sizes, the second review's mutants, ASan's extra test).

All were fixed: the harness now records index growth, the index-only build has a result file,
the Python tables are generated, and every figure in the text was re-derived. One result was
also rerun: a burst of background load had slowed some repetitions of the final run. Both the
index-only and the final run now use 11 repetitions; their medians agree with isolated
reruns, and their min–max ranges are published.

**Verification:**
* C++: 175 engine tests (176 under ASan+UBSan, which adds a pool-poisoning test) in debug,
  release and ASan+UBSan; 68/68 mutants killed in CI on Linux and macOS.
* Python: 453 tests (+30 for the running analytics, including whole-run comparisons with the
  old batch computation).
* The benchmark's `--self-check` (in CI) shows replay verification catches changed replays.
* Frontend: 40 unit tests and 26 Playwright tests.
* All 14 CI jobs pass.

**Limitations:**
* Single-threaded matching, one instrument per benchmark. Sharding across cores is not
  measured.
* On Apple silicon, per-operation percentiles are quantised to 41.67 ns.
* The price-level `std::map` still allocates when a level appears and walks a tree per new
  order.
* The analytics' raw record (samples, trades) still grows with the run; only the per-request
  time is constant.
* The Python kernel (about 30 µs per order) dominates end-to-end simulation speed.

## After phase 6: faster, and better to use

The brief was "much better, faster, better features, make it feel better". It was built in two
waves, first the API and the kernel, then the terminal's features on top of them.

**Delivered:**
* **Kernel.** About 155,000 events/s against 69,000 before, on the same machine in turns, with
  identical digests, books, portfolios and streamed messages
  ([benchmarking.md](benchmarking.md)).
* **Runner.** Each tick has a time budget, shared between the running markets, so a market at
  100× no longer keeps the API from answering. The achieved speed is measured and shown.
  Unwatched markets can rest.
* **Presets and warm-up.** Five markets that open already trading.
* **Visitor events.** News, shocks, big orders and volatile spells, with what the price did after
  each. Visitor inputs are logged and can be replayed (`python -m udeshi_api.replay`). Runs
  without them have the digests they always had.
* **Stream.** A compact format that sends only what changed and carries the forming candle, with
  limits on the number of streams.
* **Terminal.** A start screen, the market in the address, a tour, trading from the book, a
  portfolio, analytics over the run, an agent's trades on the chart, a command palette with
  shortcuts, experiments asked as questions, and a phone layout.
* **Control keys.** A market can belong to whoever opened it, so that others only watch
  (`UDESHI_OWNED_SIMULATIONS`).

**Decisions:**
* The terminal still computes nothing financial: reactions, standings and series come from the
  API.
* A price pressed in the book is the price at the moment of the press. A pressed row holds it
  while the book moves.
* Deploy the API first, then the terminal, and only then turn on control keys: each step works
  with what is live before it.

**Found while checking:**
* **The chart could open on a market's first candles and stay there.** The chart library takes up
  a range with its next frame, and candles that came before that frame put the newest outside it.
  They are now framed again until the range has been drawn. The test draws frames slowly, since a
  fast machine hides the bug.
* **A finger that had rested on the chart stopped the page from scrolling** until the next tap. The
  crosshair now goes when the finger lifts.
* **CDP's `synthesizeScrollGesture` does not move the finger in Chromium on Linux**, only down and
  up. The swipe tests send the touches themselves.
* **Render's proxy passes on the server's WebSocket messages but not its close.** A visitor whose
  market a restart had wiped waited for ever at "Waking the exchange". Only the live site showed
  it. A refusal is now a `closed` message with the code and reason, sent before the close, and
  the terminal takes the message as the end.

**Not verified:** real phones, Safari, Firefox and screen readers.

## Working conventions

* Commit and push after every meaningful step (the user's instruction).
* Each phase ends with:
  * all tests run and passing;
  * an explanation of what was built and why;
  * the remaining limitations;
  * updated documentation.

  Then wait for the user to start the next phase.
* **Process that works:**
  * Implement the core yourself.
  * Hand disjoint pieces, such as API wiring and backend test gaps, to forks in isolated git
    worktrees. Merge their branches when they report.
  * Then run one or two short, focused reviews (time-boxed, about 20 minutes, reproduced bugs
    only).
  * Fix every finding with a regression test, and confirm in CI on Linux and macOS.
  * Do not block on long multi-agent workflows: the user wants visible progress.
* **Golden values.** These are pinned in the tests:
  * the kernel digest;
  * the market digest, trades and volume;
  * RNG streams;
  * the README examples' output.

  Re-pin them only for an intended behaviour change, with the reason in the commit message, and
  check that the values that should not move (for example trades and volume when only the
  digest encoding changed) did not.
* **Local tools** live in `.venv` (`uv venv --python 3.12`; `uv sync --all-packages --locked`
  rebuilds the extension when C++ files change).
  * C++: `cmake --preset debug|release|asan`, then `ctest --preset …`.
  * Python: `.venv/bin/pytest`, `.venv/bin/mypy`, `.venv/bin/ruff check python backend`, and
    `ruff format --check`.
  * Check every exit code explicitly.
* **CI** (`ci.yml`, 14 jobs):
  * the engine on Linux and macOS in debug, release and ASan+UBSan builds;
  * the Python suite on Linux and macOS;
  * the built wheel, installed non-editable, on Linux and macOS;
  * the frontend: lint, types, generated types, unit tests, Playwright;
  * the engine benchmarks (Release, Linux; the JSON is kept as an artifact);
  * the Docker images (API and terminal);
  * the storage tests against real PostgreSQL.

  `mutation.yml` runs the 68 engine mutants weekly and on demand (`gh workflow run
  mutation.yml`).
* **The development machine has neither PostgreSQL nor Docker.** They run only in CI, so
  locally the storage tests use SQLite.
* **Local port 8000 is taken.** `.claude/launch.json` (git-ignored) runs the API on 8010 and
  the terminal (`web`) on 3000; `frontend/.env.development.local` (git-ignored) points the
  terminal at 8010.
* **Frontend checks:** in `frontend/`, run `npm run lint`, `npm run typecheck`, `npm test` and
  `npx playwright test`. Playwright starts the API with `uv run` and the terminal with
  `next build && next start`, on ports 8011 and 3100 (`E2E_*` variables override them).
  After a backend schema change, run `uv run python -m udeshi_api.openapi >
  frontend/openapi.json`, then `npm run generate:api`.
* **Experiments spawn worker processes**, so drive them from a script file with an
  `if __name__ == "__main__":` guard, not from standard input.
