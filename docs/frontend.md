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
| `/` | The terminal: market overview and news · price chart and leaderboard · order book with depth, and the trade tape or order entry. The top bar holds the next thing to do (start, pause, resume or reset), a step, the simulated clock and state, the speed, the configuration dialog, and a menu for the rest. From 1280 px it also has the way to [move the market](#moving-the-market), and from 1440 px to the [commands](#commands-and-shortcuts). |
| `/experiments` | The experiment dashboard: create experiments (with sweeps), follow their progress, inspect each metric's distribution per sweep point, and compare two points with Welch's t-test. |

![The terminal](images/terminal.png)

### Layouts

The terminal fits the window, and each panel scrolls on its own. Only a window too short for it
(a small phone, or one on its side) scrolls as a page, from wherever the finger is. What is in view depends on the width:

| Width | Layout |
| --- | --- |
| Below 768 px | Symbol chips, the chart, then one panel at a time behind the tabs Book / Tape / Trade / Agents / News. Speed, step, new simulation and the way to the experiments move into the menu, which opens as a sheet. |
| 768–1023 px | Symbol chips; chart and book side by side; under them one of Agents / News / Markets, and the tape or the ticket. |
| 1024–1759 px | Three columns: markets and news, chart and leaderboard, book and (in tabs) tape or ticket. |
| From 1760 px | The tape gets a fourth column, and the ticket stays in view under the book. |

`components/shell/view-store.ts` holds which panels are in front. `useView.getState().show("trade")`
brings the ticket forward on any layout. CSS decides what is visible, so the server's first
paint is right at every width; a panel that is not in front is also wrapped in React's
`<Activity mode="hidden">`, which keeps its state (a half-typed order) and stops its rendering
and polling.

On a touch screen, or below 768 px, controls are at least 44 px and inputs use 16 px text (iOS
zooms the page into smaller ones): the `touch:` variant in `globals.css`.

<img src="images/terminal-phone.png" alt="The terminal on a phone" width="300">

## Panels

| Panel | Files | What it shows |
| --- | --- | --- |
| Top bar | `components/controls/` | One main button (start, pause, resume or reset, whichever the state calls for), step, simulated clock, state, and speed, with the run's progress along the bar's lower edge. The menu holds the simulation picker, reset, stop and delete. The configuration dialog has run settings, agent counts, market environment and the ACME/NOVA pair. A finished run is announced under the bar, with its trades and best result. With no simulation on the server, an overlay offers a quick start. |
| Markets | `components/overview/` | Last price, change from the reference price, volume and volatility per hour for every symbol (selecting one points the other panels at it), the selected market's quote and session, and the totals of agents, trades and volume. |
| Chart | `components/chart/` | Candles at 1 s to 5 m (5 s by default; only intervals the backend can aggregate to), the last one still forming, a volume pane, every recent trade as a dot at its exact time and price (at 1 s and 5 s), news markers, a labelled line for everything a visitor did (and a tint over a volatile spell), and the hidden fundamental value as a dashed line. All times are simulated. |
| Order book | `components/book/` | Best bid, ask, mid and spread; the ladder (price, quantity, orders, cumulative quantity) with depth bars; a depth chart. |
| Trade tape | `components/tape/` | The latest executions across all markets (or the selected one): time, asset, price, quantity, buyer and seller, coloured by aggressor. |
| Order entry | `components/ticket/` | Limit and market orders as the API user (participant 1,000,000): the exchange's answer with every fill, and the user's resting orders with cancel buttons. |
| News | `components/news/` | Two tabs. *Headlines*: published news, newest first, with sentiment and change; a visitor's is marked. *Move the market*: the form that causes an event, and what the market did after each. |
| Commands | `components/commands/`, `lib/commands/` | The keyboard shortcuts, the palette (Cmd or Ctrl K) and the shortcut sheet (?). |
| Leaderboard | `components/leaderboard/` | Every participant's P&L, return, inventory, trades and Sharpe ratio, sortable and filterable by strategy; a row opens the participant's detail (positions, open and recent orders, activity, strategy measures). |
| Experiments | `components/experiments/` | The form (with a sweep editor), the list with progress, the selected experiment's distribution chart (per sweep point: p05–p95 box, min–max whiskers, median, mean with its 95% interval, and every run as a dot), its points and summary tables, and a Welch comparison of any two points, with CSV downloads. |

![The experiment dashboard](images/experiments.png)

### Moving the market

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

### Commands and shortcuts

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
| `O` `T` `A` `H` | Go to the book, tape, agents or headlines |
| Shift `N` · `L` · Cmd/Ctrl `K` · `?` | New market · copy link · palette · all shortcuts |

* Keys do nothing while something is being typed, or while a dialog or the menu is open. A box in
  the shortcut sheet turns off all but Cmd/Ctrl `K`, for those whose dictation software would
  press them (WCAG 2.1.4). The browser remembers it.
* No single key trades. The two that do ask for a second press within three seconds.
* Space keeps its meaning on a control reached with the keyboard. On one last clicked with the
  mouse it starts and pauses, as in a video player.
* A key for something that cannot be done says why in a toast, and the palette says so beside it.
* A command whose work belongs to another part of the page (`focusTicket`, `cancelAll`,
  `flatten`, `newMarket`, `share`) has a default in `components/commands/actions.ts`. That part
  takes it over while mounted with `useEffect(() => provideCommands({ focusTicket }), [focusTicket])`.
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
    was deleted (a `closed` message). A banner then gives the reason and offers to reload, and
    the simulation's controls are disabled.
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
  and opens the active simulation's stream while the application is still loading. The
  application takes both over.
* **REST for everything else.** Panels fetch what the stream does not carry with `usePoll`
  (`src/lib/hooks.ts`). Examples:
  * live analytics;
  * an agent's detail;
  * the API user's open orders;
  * experiments.

  Its semantics:
  * A new **key** is a different thing (another simulation, agent or experiment): it fetches
    at once and drops the old result.
  * A new **version** is the same thing, changed: it fetches at once but keeps showing the old
    result until the new one arrives, so nothing blinks.
  * An answer that arrives after either changed is discarded.
  * A failure is logged and retried (at the polling interval, or after 5 s), and the panel
    says what failed.
  * Polling is fixed, adaptive (an experiment list polls every second while something runs,
    then every 5 s), or off.
* **While paused, panels follow events, not a timer.** `useMoment()` is `"live"` while the
  simulation runs, and panels then poll. Otherwise it is a value that changes whenever what
  the REST endpoints report can have changed: a snapshot, a step that moved the clock, or a
  trade that did not (a manual order while paused). Panels use it as their poll's version.

## Display only

The brief's rule is that the frontend does no financial calculation. Where a panel needs a
derived number, the backend provides it:

| Shown | Source |
| --- | --- |
| Prices, changes, volume, VWAP, best bid / ask, mid, spread | `market` and `book` messages (`MarketOut`, `OrderBookOut`) |
| Depth bars and the depth chart | `cumulative_quantity` on every book level, added to the API for this |
| Candles at 5 s, 1 m, …, and the one still forming | `bars` messages at the chart's interval, and `GET /api/markets/{symbol}/history?interval_seconds=`: both aggregate on the server |
| Volatility per hour | `GET /api/simulations/{id}/analytics` |
| Buyer and seller on the tape | `buyer` / `seller` on every trade, the API's observer tape |
| What the market did after an event | `price_before`, `reactions` and `activity` of the event (`event` messages, `GET /api/simulations/{id}/events`) |
| A news item's effect | `change_percent` on every news item ((e^impact − 1) × 100, next to the log `impact`) |
| P&L, return, inventory, Sharpe | the `agents` message (`AgentOut`) |
| Experiment means, intervals, quantiles, t-tests | `GET /api/experiments/{id}` and `/compare` |

What the frontend does do: format numbers, sort and filter rows, count rows (active agents),
and map values to pixels (bar widths, chart coordinates, the jitter of dots in a distribution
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
| Units | Vitest (`npm test`) | The stream decoder against a recording of the server in both formats, the reducer (snapshot replacement, merged changes, caps, unknown symbols), the bars held (gaps, late answers, caps) and what the chart draws of them, the connection (batching, urgent messages, focus, pausing, backoff, final close codes, deleted simulations, `stop()`), the shared and early requests, formatting, the shared interface pieces (roving focus, flashes, toasts, panel switching), the command list, its keys and its search, and what the event form sends and says. |
| End to end | Playwright (`npx playwright test`) | The real backend and a production build. Tests create a market through the API, start it, pause it and step it by a fixed number of events, so what the page shows is deterministic. They then check the values on screen against the REST API, and drive the controls, the order ticket and the experiment dashboard. `regressions.spec.ts` keeps every bug the review reproduced, with failures injected at the network layer (`page.route`) where needed. `layout.spec.ts` checks the shell at 375 to 1920 px: everything in view, 44 px targets on a phone, a bar that does not move while loading, keyboard and focus behaviour, reduced motion, and axe's WCAG A and AA rules on both pages. `events.spec.ts` causes every kind of event and checks the measured reactions against the API. `commands.spec.ts` works the terminal by keyboard. `screenshots.spec.ts` regenerates the images in this document and the link preview (`SCREENSHOTS=1`). |
| Static | ESLint (Next's core-web-vitals and TypeScript rules, no warnings), `tsc --strict` with `noUncheckedIndexedAccess`, Prettier | |

Playwright's configuration (`frontend/playwright.config.ts`) starts the API with `uv run` from
the repository root (or `E2E_API_COMMAND`), and the terminal with `next build && next start`
(or `E2E_WEB_COMMAND`), on ports `E2E_API_PORT` (8011) and `E2E_WEB_PORT` (3100). Tests run one
at a time: they share one backend, and the terminal opens the most recent simulation.

## Design

* **Palette.** One dark palette, defined as Tailwind theme tokens in `src/app/globals.css`:
  * near-black panels separated by 1 px rules;
  * green for bids and buying;
  * red for asks and selling;
  * amber for focus, selection and the one main action of a view (solid);
  * blue for information.

  Text is at least 5.3:1 against a panel (`text` 14.8:1, `muted` 7.7:1, `faint` 5.3:1), and
  input outlines 3.3:1. `rule` is for lines and dots only.
* **Type.** IBM Plex Sans for text, IBM Plex Mono with tabular figures for every number.
  Numbers are right-aligned and use the instrument's tick decimals. Four sizes: 11 px labels
  and notes, 12 px data, 13 px figures, and 18 px for the midprice, the largest number on
  screen. Nothing is smaller, and the first three grow by about a pixel on a monitor of 1920 px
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

## Limitations

* **A symbol selected for the first time shows only its best prices in the book**, and no levels,
  until the server's answer to the change of focus arrives, one round trip later.
* **Polling where the stream has nothing.** Analytics, the market totals, open orders, agent
  details and experiments are polled over REST (every 1–5 s while something changes), not
  pushed.
* **Live analytics get dearer as a run grows.** The backend recomputes them over the whole
  run on every request: about 35 ms at 30 simulated minutes, 200 ms at 2 hours. Polling every
  5 s keeps that small at the default length. Incremental analytics are Phase 6 work.
* **The chart shows recent trades only.** It draws trade dots for the 200 most recent trades
  per symbol that the store keeps, and the tape lists the latest 100.
* **Autoscaling follows the candles.** The fundamental-value line can lie outside the visible
  price range; the legend always shows its value.
* **No authentication.** The terminal trades as the one API user (participant 1,000,000).
  The brief has no notion of user accounts.

