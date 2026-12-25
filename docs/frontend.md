# Frontend

The trading terminal and the experiment dashboard live in [`frontend/`](../frontend), a Next.js
16 application (React 19, TypeScript in strict mode, Tailwind CSS 4). It is a client of the API
in [api.md](api.md) and nothing more: every number on screen was computed by the backend.

```bash
uv run python -m udeshi_api                     # the API, on :8000
cd frontend && npm ci && npm run dev            # the terminal, on http://localhost:3000
```

`UDESHI_API_URL` tells the terminal where the API is (default `http://127.0.0.1:8000`). It is
read by the server at request time and handed to the browser, which connects to the API
directly, so one build works against any backend; it must be an address the *browser* can
reach. The API must allow the terminal's origin (`UDESHI_CORS_ORIGINS`, which by default
allows `http://localhost:3000` and `http://127.0.0.1:3000`).

## Pages

| Route | Contents |
| --- | --- |
| `/` | The start screen for a visitor without a market ([The way in](#the-way-in)), else the terminal: market overview and news · price chart and leaderboard or analytics · order book with depth, and the trade tape, order entry or portfolio. The top bar holds the next thing to do (start, pause, resume or reset), a step, the simulated clock and state, the speed, the configuration dialog, and a menu for the rest. From 1280 px it also has the way to [move the market](#moving-the-market), and from 1440 px to the [commands](#commands-and-shortcuts). |
| `/experiments` | Questions one click puts to the market ("Do more market makers tighten the spread?"), each answered in words and a chart; then every experiment, a form for your own (with sweeps), each metric's distribution per setting tried, and Welch's t-test between any two. |

![The terminal](images/terminal.png)

### Layouts

The terminal fits the window, and each panel scrolls on its own. Only a window too short for it
(a small phone, or one on its side) scrolls as a page, from wherever the finger is. What is in view depends on the width:

| Width | Layout |
| --- | --- |
| Below 768 px | Symbol chips, the chart, then one panel at a time behind the tabs Book / Tape / Trade / Portfolio / Agents / Analytics / News. Speed, step, new simulation and the way to the experiments move into the menu, which opens as a sheet. |
| 768–1023 px | Symbol chips; chart and book side by side; under them one of Agents / Analytics / News / Markets, and one of the tape, the ticket and the portfolio. |
| 1024–1759 px | Three columns: markets and news, chart and (in tabs) leaderboard or analytics, book and (in tabs) tape, ticket or portfolio. |
| From 1760 px | The tape gets a fourth column, and the ticket (or the portfolio) stays in view under the book. |

`components/shell/view-store.ts` holds which panels are in front. `useView.getState().show("trade")`
brings the ticket forward on any layout. CSS decides what is visible, so the server's first
paint is right at every width; a panel that is not in front is also wrapped in React's
`<Activity mode="hidden">`, which keeps its state (a half-typed order) and stops its rendering
and polling.

On a touch screen, or below 768 px, controls are at least 44 px and inputs use 16 px text (iOS
zooms the page into smaller ones): the `touch:` variant in `globals.css`.

<img src="images/terminal-phone.png" alt="The terminal on a phone" width="300">

### The way in

A visitor lands (`components/shell/TerminalStream.tsx`):
1. at the market in the address, `/?sim=<id>&symbol=<symbol>`;
2. else at the last market they opened, if any;
3. else on the start screen (`components/start/StartScreen.tsx`).

Somebody else's market is never opened unasked. An inline script (`src/lib/early.ts`) follows the
same rule before the first paint. It marks the root element `data-landing="start"` or `"market"`,
which the `starting:` and `landed:` variants in `globals.css` read, so neither view flashes before
the other.

* **The address follows the terminal.** Another market is a new entry in the browser's history,
  another symbol replaces the current one, and the first symbol is left out. Back and Forward
  work, and *Share* copies the address (or opens the system's sheet on a touch screen).
* **The start screen** offers the first preset as one button, the visitor's own markets, the other
  presets with the API's measured summaries, and up to three running ones to watch. Those come
  last, as they come and go, and must not move a choice from under the pointer.
* **What to look at.** A preset's `watch` text stays in a strip above its market until it is put
  away. On a phone it starts as two lines.
* **`src/lib/markets.ts` opens, replays and deletes markets.** `openPreset`, `openMarket`,
  `openLike` (the same configuration with changes, such as another seed), `runAgain` and
  `deleteMarket` keep the lists, the address and the cards below in step.
* **`src/lib/ownership.ts` keeps the visitor's last 12 markets** in `localStorage`: id,
  [control key](api.md#control-keys) and creation request. The API client adds the key to every
  request that changes a market, whether its id is in the path or in `simulation_id`, so a new
  method of the client needs nothing more. Without storage, markets are remembered until the page
  is left.
* **`useWatching()`** (`src/lib/role.ts`) is true when a market takes a key the visitor does not
  have. The terminal then says so in a strip with *Open your own*, and leaves out everything that
  changes the market: the controls, the ticket, the presses in the book, the event form. The keys
  for them say why. Orders sent by hand are the owner's there, so `useNames()` calls that
  participant *Owner* and not *You*, and the portfolio is left out. With `UDESHI_OWNED_SIMULATIONS` off it is never true.

What the panels cannot say is said over them. `useStage()` picks one card, and the panels behind
it are dimmed and inert:

| Card | When |
| --- | --- |
| Opening | The market warms up (`warming`), with its simulated time as progress. The panels appear once, full. |
| Waking | The server has not answered for 1.2 s: it is probably asleep. Only the elapsed time is shown, as nobody knows how much is left. The count goes on from the card to the start screen (`silence.ts`). After 90 s it says that the exchange is not answering, and keeps trying. On the start screen a market can be chosen meanwhile, and opens when the server answers. |
| Gone | The market was deleted, evicted or lost in a restart (close code 4404 or a `closed` message). Its last data stays behind the card. A new market, a replay from the same request, and the start screen are one click away. If there is no data to show, the start screen says it. |
| Ended | The run completed: its result, *Run it again* (same seed), *New seed*, or look around, which leaves a strip with the same choices. |

A dropped connection gets a strip after 4 s. The bar shows how many people watch when it is more
than one, and the speed achieved when it is under 85% of the one asked for ("38× of 100×"). From
1024 to 1279 px the bar has no room for that; narrower, it is in the menu, beside the speed.

**The tour** (`components/tour/`) is five cards beside the panels they describe (`steps.ts`). It is
offered once, when a visitor's own or a watched market is live and running and nothing has been
pressed for 6 s, and stays in the menu. A step brings its panel forward with `useView`. Its
`hands` sentence appears only if the panel holds a control for it, and never to someone who only
watches.

## Panels

| Panel | Files | What it shows |
| --- | --- | --- |
| Top bar | `components/controls/` | One main button (start, pause, resume or reset, whichever the state calls for), step, simulated clock, state, and speed, with the run's progress along the bar's lower edge. The menu holds the picker, the start screen, sharing, the tour, reset, stop and delete. The configuration dialog starts from the defaults or a preset, and has run settings, agent counts, market environment and the ACME/NOVA pair. |
| Markets | `components/overview/` | Last price, change from the reference price, volume and volatility per hour for every symbol (selecting one points the other panels at it), the selected market's quote and session, and the totals of agents, trades and volume. |
| Chart | `components/chart/` | Candles at 1 s to 5 m (5 s by default; only intervals the backend can aggregate to), the last one still forming, a volume pane, every recent trade as a dot at its exact time and price (at 1 s and 5 s), news markers, a labelled line for everything a visitor did (and a tint over a volatile spell), and the hidden fundamental value as a dashed line. The visitor's own trades are amber-edged triangles at every interval, and a dotted amber line marks the average price of what they hold. All times are simulated. |
| Order book | `components/book/` | Best bid, ask, mid and spread; the ladder (price, quantity, orders, cumulative quantity) with depth bars; a depth chart. With a finger the two sides stand next to each other, in rows of 44 px. Pressing a level [trades at it](#trading-by-hand), and the visitor's own orders are marked with their quantity. |
| Trade tape | `components/tape/` | The latest executions across all markets (or the selected one): time, asset, price, quantity, buyer and seller, coloured by aggressor. The visitor's own have an amber edge. |
| Order entry | `components/ticket/` | Limit and market orders as the API user (participant 1,000,000): the position in the selected market with a Flatten button, the order, what became of it in words, and the user's resting orders in every market with cancel buttons. |
| Portfolio | `components/account/` | Total, realized and unrealized P&L, equity and cash, the position in every market traded, and the user's fills. |
| News | `components/news/` | Two tabs. *Headlines*: published news, newest first, with sentiment and change; a visitor's is marked. *Move the market*: the form that causes an event, and what the market did after each. |
| Commands | `components/commands/`, `lib/commands/` | The keyboard shortcuts, the palette (Cmd or Ctrl K) and the shortcut sheet (?). |
| Leaderboard | `components/leaderboard/` | Every participant's P&L, return, inventory, trades and Sharpe ratio, sortable and filterable by strategy. The visitor's own row stays on top with its rank; the environment has none. A row opens the participant's detail (positions, open and recent orders, activity, strategy measures). |
| Analytics | `components/analytics/` | How the run got where it is: P&L by strategy (per agent or in total) with a label at each line's end, and for the selected market its price against the hidden value, spread, balance of the book and volatility, each with its value and a sentence on what it means. A pointer, a finger or the arrow keys move one crosshair through all of them. |
| Watching | `components/watch/` | One agent, from its row or its detail: every trade of its that the server still has is an arrowhead on the chart (up: bought, down: sold) while the others fade, the tape marks them and can list them alone, and a chip says how the agent stands. Its trades are gathered as the stream brings them (`useFollowWatched.ts`): at a high speed, the tape kept for every market spans less than a second. |
| Experiments | `components/experiments/` | The questions (`questions.ts`) with their answers, the list with progress, the form (with an editor for the settings to vary), and for the selected experiment: what it found, its first setting against its last, in words and as averages with 95% intervals; its distribution chart (per sweep point: p05–p95 box, min–max whiskers, median, mean with its 95% interval, and every run as a dot), its settings and summary tables, and a Welch comparison of any two, with CSV downloads. |

![The experiment dashboard](images/experiments.png)

## Trading by hand

* **From the book to the ticket.** Pressing an ask fills in the ticket to buy at that price, and
  pressing a bid to sell at it: a limit order, with the quantity already there. The level gets an
  amber frame, the ticket comes forward, and with a mouse or a keyboard the quantity has the
  focus, so Enter sends. There is one draft per market (`ticket-store.ts`), kept while other tabs
  and markets are looked at. A price left empty follows the best one on the other side; the button
  says which price it would send.
* **A press gets the price it was made on.** At 10x in the liquid preset, sampled every 0.1 s for
  10 s, each of the three best rows showed another price in 78 or 79 of the 94 samples. So:
  * rows are slots that stay where they are, and what they show changes;
  * the side the pointer is over holds its prices until 0.8 s after the pointer last moved
    (`useHeldBook.ts`): each row keeps its price, with a dash once nothing is left there. The
    other side and the best prices in the middle stay live;
  * what counts is the price in the row when the button went down. It stays there until the
    button is let go, and a press dragged out of the book is none.
* **One-click trading** sends at once what would otherwise fill in the ticket. It is off at every
  visit. While it is on, the book has an amber bar that says so, with the quantity. Where the
  levels on screen may be old (another market was just selected, or the stream is lost), a press
  only fills in the ticket.
* **Orders show at once** (`trading.ts`): as "Sending" in the list and as an outline in the book,
  then as the exchange answered. The same order is not sent again while it is under way or within
  0.4 s of the last press (a double click, Enter held down). A different one is, meanwhile.
* **What happened is said in words** (`outcome.ts`): "Bought 40 of 100 ACME at 103.10 to 103.14,
  60 cancelled", and why. That is under the button, or in a toast where that place is not in
  sight. It keeps up with an order left in the book as that trades or is cancelled, and a reset
  clears it. Resting orders that trade later are announced in a toast.
* **The account is not polled** (`account-store.ts`). The stream says when to fetch it: a trade
  with the user's id in it, or a change in their row of the leaderboard (at most once a second).
  Trades and orders fetch everything; a move of the marks fetches the portfolio, and only while
  the strip or the panel is on screen. One request is under way at a time, and one asked for
  before the exchange's latest answer cannot undo it.

Other code can call `sendOrder`, `flatten`, `cancelOrder`, `cancelAll` (`trading.ts`), and
`useTicket.getState().edit(key, …)`.

## Moving the market

A visitor can publish a headline, change a market's hidden value without telling anyone, force a
big order through, or start a volatile spell (the API's [events](api.md#events)). The form sits
in the news panel, so the chart stays in view on every layout. `moveMarket(kind?)`
(`components/news/news-view.ts`) brings it to the front from anywhere.

* **What to watch for.** One line under the form, with figures from
  [simulation-engine.md](simulation-engine.md#external-inputs-and-replay). It fits the market on
  screen: a change to a pair's follower fades, and without fundamental traders nobody acts on
  news (`watchFor` in `components/news/events.ts`).
* **At once.** The event comes back over the stream, to every viewer: a toast, a labelled line on
  the chart at its exact time, a card, and for news a headline marked *Visitor*. All of them
  have one source, so none can be missing.
* **Then, what the market did.** The card fills in with the price 1 s to 2 min of simulated time
  later, as the backend measured it, and a second toast says where the price was after a minute.
  For a volatile spell it compares trades and price range with the time just before it. These
  are the market's own moves: a run without the event would have moved too.
* **Replay.** The card list ends with the command that runs the simulation again from its input
  log and compares the digests.

## Commands and shortcuts

`buildCommands` (`src/lib/commands/registry.ts`) is the one list of what can be done: title, key,
why it cannot be done now, and what it runs. The key handler, the palette and the sheet all work
from it. Keys are named once, in `src/lib/commands/keys.ts`, which the tooltips read too
(`withKey("Pause", "toggle")`, `<KeyOf shortcut="move" />`). A unit test fails if a key has no
command or two.

| Keys | |
| --- | --- |
| Space · `.` · `+` `-` | Start, pause or resume · one step · speed |
| `1`–`9` · `[` `]` | Market · finer or wider candles |
| `B` `S` · `X` `F` | Ticket to buy or sell · cancel all orders, close the position (each pressed twice) |
| `N` · `M` | Publish a headline (Enter then sends it) · move the market |
| `O` `T` `P` `A` `G` `H` | Go to the book, tape, portfolio, leaderboard, analytics or headlines |
| Shift `N` · `L` · Cmd/Ctrl `K` · `?` | New market · copy link · palette · all shortcuts |

* Keys do nothing while something is being typed, or while a dialog or the menu is open. A box in
  the shortcut sheet turns off all but Cmd/Ctrl `K`, for those whose dictation software would
  press them (WCAG 2.1.4). The browser remembers it.
* No single key trades. The two that do ask for a second press within three seconds.
* Space keeps its meaning on a control reached with the keyboard. On one last clicked with the
  mouse it starts and pauses, as in a video player.
* A key for something that cannot be done says why in a toast, and the palette says so beside it.
* To add a command, add its key to `KEYS` and an entry to `buildCommands`.

## Data flow

```mermaid
flowchart LR
    subgraph Browser
        WS["StreamConnection<br/>about 10 batches a second · reconnects"] --> R["reduce()<br/>pure"] --> ST["Zustand store"]
        ST --> P["Panels<br/>(selectors)"]
        P -- "usePoll / actions" --> C["Typed REST client"]
        ST -- "focus" --> WS
    end
    API["FastAPI"] -- "snapshot, then updates" --> WS
    C <--> API
```

* **Types are generated, not written.** `src/lib/api-types.ts` is generated from the API's
  OpenAPI schema (`npm run generate:api`, after `uv run python -m udeshi_api.openapi >
  openapi.json`). CI regenerates both files and fails if they differ from the committed ones,
  so a backend change the frontend does not follow breaks the type check. The stream's
  messages are not in the schema, but their payloads are the REST models, so
  `src/lib/stream/messages.ts` builds their types from the generated ones.
* **One stream per simulation.** `StreamConnection` (`src/lib/stream/connection.ts`) opens the
  simulation's WebSocket in the [compact format](api.md#compact-format), which
  `src/lib/stream/messages.ts` turns back into the REST models:
  * It delivers messages in batches, at least 90 ms apart and on an animation frame: about ten
    state changes and renders a second, whatever the server's tick. A snapshot, a change of
    state or of focus, and the user's own trades are delivered at once.
  * It tells the server what is on screen (`setFocus`: the selected symbol and the chart's
    interval), which is what books and bars are sent for.
  * It retries a dropped connection with exponential backoff (250 ms, doubling, at most 5 s).
    Every connection starts with a snapshot that replaces the client's state, so a reconnect
    loses nothing.
  * It gives up only when the server says the simulation or a symbol does not exist (close
    codes 4404 and 4400), that it has as many viewers as it may (4429), or that the simulation
    was deleted (a `closed` message). A refused viewer gets a strip with the reason and a retry;
    for a market that is gone, see [the way in](#the-way-in).
  * Anything that is not a known message is reported to the console and ignored.
  * It is paused while the tab is hidden (below).
* **A pure reducer.** `reduce(state, message)` (`src/lib/stream/reducer.ts`):
  * A `snapshot` replaces everything: after connecting, after a reset, or when the server
    resynchronised a client that fell behind.
  * `book` replaces the book. `simulation`, `market` and `agents` hold changed fields only and
    are merged.
  * An `event` is appended, or takes the place of the one with its `id` when it comes again with
    a new reaction. A reaction to one too old for the snapshot is left out.
  * `trades` and `news` are appended, keeping the most recent 200 trades per symbol and 200
    news items.
  * `bars` are placed among those held for that symbol and interval (`candles.ts`, below).
  * Updates for a symbol the snapshot did not include are ignored.
  * Unchanged markets keep their object identity, so their panels do not re-render.
* **The chart never blanks, jumps or loses bars.** The stream brings the 150 most recent bars
  when it connects or the focus changes, then every bar as it changes, already aggregated by the
  server and ending with the candle still forming.
  * What is held for a symbol and interval never has a hole. When newer bars do not connect to
    it (after a disconnection), they wait until `history?after_seconds=` has filled the gap.
  * The history endpoint is asked once per symbol and interval for the older bars (up to 500),
    and for such gaps. A chart being watched asks for nothing.
  * The history's answers and the stream's messages can overtake each other. Of a bar both have,
    the one with more trades in it is kept, and neither ever takes a newer bar away.
  * Another symbol or interval is drawn once its bars are there and up to date. Until then the
    previous chart stays, under its own name, with a note if that takes more than 0.4 s.
  * A change to the last bar is an update of one point (`components/chart/drawing.ts`). Older
    bars in front leave the view where it is, and another symbol keeps the user's zoom.
  * A reset starts another run (`run` in the snapshot), whose bars never mix with the last one's.
* **Nothing while hidden.** After 30 s in a hidden tab (`src/lib/visibility.ts`) the stream is
  closed and every poll stops. Both resume the moment the tab is shown.
* **One copy of the simulations.** The list, which carries each simulation's details, is shared
  by every component (`src/lib/simulations.ts`), and simultaneous requests are one request.
  One made because something changed never shares an answer asked for before the change.
* **A head start.** An inline script in the page's head (`src/lib/early.ts`) requests the list
  and opens the stream of the market the visitor lands in, or requests the presets for the start
  screen, while the application is still loading. The application takes them over.
* **REST for everything else.** Panels fetch what the stream does not carry with `usePoll`
  (`src/lib/hooks.ts`). Examples:
  * live analytics and their curves (every 2 s while in view, and only the new points:
    `components/analytics/useTimeseries.ts`);
  * an agent's detail;
  * experiments.

  Its semantics:
  * A new **key** is a different thing (another simulation, agent or experiment): it fetches
    at once and drops the old result.
  * A new **version** is the same thing, changed: it fetches at once but keeps showing the old
    result until the new one arrives, so nothing blinks.
  * An answer that arrives after either changed is discarded.
  * A simulation the server no longer has is not asked for again.
  * A failure is logged and retried (at the polling interval, or after 5 s), and the panel
    says what failed.
  * Polling is fixed, adaptive (an experiment list polls every second while something runs,
    then every 5 s), or off.
* **While paused, panels follow events, not a timer.** `useMoment()` is `"live"` while the
  simulation runs, and panels then poll. Otherwise it is a value that changes whenever what
  the REST endpoints report can have changed: a snapshot, a step that moved the clock, or a
  trade that did not (a manual order while paused). Panels use it as their poll's version.
* **The user's own account** follows the stream, not a timer: see
  [Trading by hand](#trading-by-hand).

## Display only

The brief's rule is that the frontend does no financial calculation. Where a panel needs a
derived number, the backend provides it:

| Shown | Source |
| --- | --- |
| Prices, changes, volume, VWAP, best bid / ask, mid, spread | `market` and `book` messages (`MarketOut`, `OrderBookOut`) |
| Depth bars and the depth chart | `cumulative_quantity` on every book level, added to the API for this |
| Candles at 5 s, 1 m, …, and the one still forming | `bars` messages at the chart's interval, and `GET /api/markets/{symbol}/history?interval_seconds=`: both aggregate on the server |
| Volatility per hour | `GET /api/simulations/{id}/analytics` |
| Every curve of the analytics view, and the values beside them | `GET /api/simulations/{id}/timeseries` |
| A watched agent's trades | `GET /api/markets/{symbol}/trades?participant_id=` |
| Whether a question's answer is yes, no or unclear | the sign of `difference` and `p_value` (below 0.05) from `/compare` |
| Buyer and seller on the tape | `buyer` / `seller` on every trade, the API's observer tape |
| What the market did after an event | `price_before`, `reactions` and `activity` of the event (`event` messages, `GET /api/simulations/{id}/events`) |
| A news item's effect | `change_percent` on every news item ((e^impact − 1) × 100, next to the log `impact`) |
| P&L, return, inventory, Sharpe | the `agents` message (`AgentOut`) |
| The user's positions, average prices and P&L | `GET /api/portfolio` |
| Experiment means, intervals, quantiles, t-tests | `GET /api/experiments/{id}` and `/compare` |

What the frontend does do: format numbers, sort and filter rows, count rows (active agents),
add up the shares of one's own orders at a price, move a typed price along the tick grid, and map
values to pixels (bar widths, chart coordinates, the jitter of dots in a distribution
plot).

## Performance

Measured on 2026-12-25 on an Apple M4 that was also running other work: a production build in
headless Chromium (1440 × 900) with the CPU throttled 4x, against a local API at its default
50 ms tick, showing the default market from about 10 simulated minutes on, for 20 s. "Before" is
commit `e327a8e`. Network bytes were counted by a TCP proxy between the browser and the API.

| | 1x before | after | 10x before | after | 100x before | after |
| --- | --- | --- | --- | --- | --- | --- |
| Stream, on the wire (kB/s) | 5.1 | 2.2 | 21.0 | 5.6 | 51.6 | 19.5 |
| REST, uncompressed with headers (kB/s) | 73.2 | 4.3 | 73.3 | 4.2 | 76.3 | 4.3 |
| REST bodies if gzipped (kB/s) | 9.8 | 1.4 | 10.0 | 1.4 | 10.8 | 1.5 |
| Main thread busy | 12% | 13% | 42% | 27% | 59% | 38% |
| React commits per second | 21 | 12 | 21 | 12 | 18 | 12 |

* The API itself does not compress REST answers. The deployed one's arrive compressed by the
  hosting platform's edge, so for its visitors the gzipped row is the closer one: with the
  stream, about 7.0 kB/s at 10x, where it was 30.9.
* Busy shares depend on what else the machine does. A second pair of runs, minutes later under
  more load, gave 60% → 40% at 10x and 71% → 53% at 100x.
* The stream's status has gained fields since (warm-up, achieved speed, viewers).
  [api.md](api.md#compact-format) has the stream's current figures.
* Hidden for 30 s, a tab at 10x went from 22.4 kB/s of stream and 72.7 kB/s of REST to nothing.

**Loading**, with a market already running (medians of three loads, same machine and throttle;
the emulated links are 1.6 Mbit/s with 150 ms of latency, and 9 Mbit/s with 60 ms):

| | Slow link, before | after | Fast link, before | after |
| --- | --- | --- | --- | --- |
| First API request sent | 2.10 s | 0.43 s | 0.57 s | 0.16 s |
| Connection live | 3.29 s | 2.72 s | 0.91 s | 0.92 s |
| Candles drawn | 4.22 s | 2.72 s | 1.20 s | 0.92 s |
| Requests for the list, for the details | 5, 4 | 1, 0 | 5, 4 | 1, 0 |

On the slow link the snapshot now arrives before the scripts have finished loading, so their
size is what is left to cut.

## Testing

| Layer | Tool | What |
| --- | --- | --- |
| Units | Vitest (`npm test`) | The stream decoder against a recording of the server in both formats, the reducer (snapshot replacement, merged changes, caps, unknown symbols), the bars held (gaps, late answers, caps) and what the chart draws of them, the connection (batching, urgent messages, focus, pausing, backoff, final close codes, deleted simulations, `stop()`), the shared and early requests, the address, the visitor's markets and their control keys, opening and replaying markets, where the tour's cards go, the draft, the outcomes in words, double presses and orders under way, the account that follows the stream, the rows that hold their prices, formatting, the shared interface pieces (roving focus, flashes, toasts, panel switching), the command list, its keys and its search, what the event form sends and says, the analytics' curves and sentences, and the questions and their answers. |
| End to end | Playwright (`npx playwright test`) | The real backend and a production build. Tests create a market through the API, start it, pause it and step it by a fixed number of events, so what the page shows is deterministic. They then check the values on screen against the REST API, and drive the controls, the order ticket and the experiment dashboard. `regressions.spec.ts` keeps every bug the review reproduced, with failures injected at the network layer (`page.route`) where needed. `layout.spec.ts` checks the shell at 375 to 1920 px: everything in view, 44 px targets on a phone, a bar that does not move while loading, keyboard and focus behaviour, reduced motion, and axe's WCAG A and AA rules on both pages. `start.spec.ts` covers the way in: every landing, a server that is asleep or restarted, warm-up, and markets that are gone or finished. `owned.spec.ts` does the same with control keys on, and `tour.spec.ts` walks the tour with a keyboard and on a phone. `trading.spec.ts` trades by hand: from the book to the ticket to the exchange, by mouse, keyboard and touch, with slow and refused answers. `events.spec.ts` causes every kind of event and checks the measured reactions against the API. `commands.spec.ts` works the terminal by keyboard. `screenshots.spec.ts` regenerates the images in this document and the link preview (`SCREENSHOTS=1`). |
| Static | ESLint (Next's core-web-vitals and TypeScript rules, no warnings), `tsc --strict` with `noUncheckedIndexedAccess`, Prettier | |

Playwright's configuration (`frontend/playwright.config.ts`) starts the API with `uv run` from
the repository root (or `E2E_API_COMMAND`), and the terminal with `next build && next start`
(or `E2E_WEB_COMMAND`), on ports `E2E_API_PORT` (8011) and `E2E_WEB_PORT` (3100). A second pair, five ports higher, runs
with `UDESHI_OWNED_SIMULATIONS=true`. Tests run one at a time, as they share one backend, and
open the market they created with `latestMarket()` (`e2e/api.ts`).

## Design

* **Palette.** One dark palette, defined as Tailwind theme tokens in `src/app/globals.css`:
  * near-black panels separated by 1 px rules;
  * green for bids and buying;
  * red for asks and selling;
  * amber for focus, selection and the one main action of a view (solid);
  * blue for information.

  Text is at least 5.3:1 against a panel (`text` 14.8:1, `muted` 7.7:1, `faint` 5.3:1), and
  input outlines 3.3:1. `rule` is for lines and dots only.
  Each strategy has a colour of its own (`--color-strategy-*`), the same in the leaderboard, the
  analytics and the watch chip; you are the accent. Every pair of the five is at least 11 apart
  (OKLab distance, x100) as simulated for red- and green-blind readers and 18 for everyone else,
  all are at least 3:1 on a panel, and a name or code always stands beside them.
* **Type.** IBM Plex Sans for text, IBM Plex Mono with tabular figures for every number.
  Numbers are right-aligned and use the instrument's tick decimals. Four sizes: 11 px labels
  and notes, 12 px data, 13 px figures, and 18 px for the midprice, the largest number on
  screen, and the cards' titles. Only the start screen's headline is larger (28 px). Nothing is smaller, and the first three grow by about a pixel on a monitor of 1920 px
  or more. Panel names are in sentence case, field labels in small caps.
* **Density.** Dense tables with rows of 19–22 px (24 px with a finger, 44 px where a row can be
  tapped), thin headers, and no cards or gradients.
* **Motion says what changed.** A price flashes green or red as it moves, a size flashes grey,
  depth bars slide to their new length, a new trade fades in, and a news item that arrives while
  you watch keeps an amber edge for 4 s. `useFlash` (`components/ui/useFlash.ts`) runs outside
  React, at most once per 250 ms per cell; of the changes in between, the last is shown when its
  turn comes, so the colour never contradicts the arrow beside it. All of it stops above 20x speed and when the system
  asks for reduced motion.
* **Loading holds its place.** Every control in the bar has its slot before the first answer,
  and panels show rows of the final height until the snapshot arrives.
* **Keyboard.** A group of options, a set of tabs or a table is one Tab stop, and the arrow keys
  move inside it (`components/ui/roving.ts`). Moving selects a tab; elsewhere Enter or Space
  does. Dialogs, the menu and the agent detail are native `<dialog>` and popover elements, so
  the page behind a dialog is inert, Escape closes them and focus returns to where it was.
* **Fonts are self-hosted**: the latin subsets of two weights per family, from npm packages
  through `next/font`, so builds need no network access beyond the package registry.
* **Link preview.** `src/app/opengraph-image.png` is a screenshot of the terminal, regenerated
  with the documentation's (`SCREENSHOTS=1`). `UDESHI_SITE_URL` sets the address its tags point
  to; on Vercel the production domain is used by default.

### Shared pieces

| | |
| --- | --- |
| `toast({ title, tone, detail? })` | A short message over the page, from anywhere. Tones: `info`, `success`, `warning`, `error` (announced at once). Hovering keeps it. It is drawn above an open menu or dialog. |
| `useFlash(value, tone?)` | A ref that flashes its element when the value changes. |
| `useArrival(arrived)` | A ref that marks its element once, the first time it is on screen. |
| `useDirection(value)` | Which way a value last moved. |
| `useRoving({ keys, current, orientation, onMove })` | Arrow-key focus for a group. |
| `SkeletonRows` | Placeholder rows of a given height. |

### Loading, measured

Production builds before and after the redesign, on an emulated slow 4G link (1.6 Mbit/s, 150 ms)
with a 4x slower CPU, headless Chromium, a local API and a market running at 1x speed, the
median of five loads, run at least twice:

| 1440 x 900 | Before | After |
| --- | --- | --- |
| First contentful paint | 604–616 ms | 700–704 ms |
| Order book on screen | 3.6 s | 3.6–3.7 s |
| Layout shift (CLS), first 3 s of live data included | 0.073–0.149 | 0.065–0.072 |
| JavaScript, compressed | 223 KB | 229 KB |
| Fonts | 113 KB | 78 KB |

The fonts are now preloaded, which saves the later swap and is probably why the first paint is
about 0.1 s later (the cause was not isolated). What shift is left comes from the
book and the tape moving with the market, not from the page loading, so it grows with the speed:
0.55 at 5x with 51 agents.

The book's rows have since become fixed slots, which do not shift. At 10x in the liquid preset
(1440 x 900, the ticket in front, 20 s, two pairs of runs), layout shift fell from 0.015–0.018 a
second to 0.006. The main thread, at a 4x slower CPU, was as busy as before within the noise of
the machine (49–71% before, 47–64% after).

## Limitations

* **A symbol selected for the first time shows only its best prices in the book**, and no levels,
  until the server's answer to the change of focus arrives, one round trip later.
* **Polling where the stream has nothing.** Analytics, the market totals, agent details
  and experiments are polled over REST (every 1–5 s while something changes), not pushed.
* **The analytics' curves thin out.** The server keeps at most 512 points a run, one a simulated
  second at first and one every 4 s after half an hour, so what happens between two points of a
  long run is not drawn. Prices are drawn as they were at each point; spread, balance and
  volatility over the minute before it.
* **A watched agent's older trades** go when the server's tape does (its last 10,000 trades per
  market), and at most the last 1,000 of them are drawn.
* **The chart shows recent trades only**, but for a watched agent. It draws trade dots for the 200 most recent trades
  per symbol that the store keeps, and the tape lists the latest 100.
* **Autoscaling follows the candles.** The fundamental-value line can lie outside the visible
  price range; the legend always shows its value.
* **No authentication.** The terminal trades as the one API user (participant 1,000,000) of each
  market. A control key keeps visitors out of each other's markets, but it is not an account:
  clearing the browser's storage loses it, and the market can then only be watched.

