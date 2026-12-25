# Deployment

The terminal and the API are deployed separately, because they need different kinds of
hosting:

| Part | Where | Why there |
| --- | --- | --- |
| Terminal (`frontend/`) | Vercel project `udeshi-markets`: https://udeshi-markets.vercel.app | A Next.js app with server-rendered pages, which is exactly what Vercel hosts. |
| API (`backend/`, with the C++ engine) | Render web service `udeshi-markets-api`: https://udeshi-markets-api.onrender.com, from [`render.yaml`](../render.yaml) | It needs a long-lived process: the live runner is an asyncio task, simulations live in memory, the stream is a WebSocket, and experiments run in worker processes. Serverless functions provide none of these. |

The browser talks to the API directly, over HTTPS and WSS. The terminal learns the API's
address from `UDESHI_API_URL`, which the server reads at request time (see
[frontend.md](frontend.md)). The API allows the terminal's origin in `UDESHI_CORS_ORIGINS`.

## The terminal (Vercel)

```bash
cd frontend
vercel link --project udeshi-markets              # once
vercel env add UDESHI_API_URL production          # the API's public URL
vercel deploy --prod
```

* **Uploads.** `frontend/.vercelignore` keeps local secrets (`.env*.local`, including the
  token `vercel link` writes) and build or test output out of every upload.
* **Configuration.** Production's `UDESHI_API_URL` is `https://udeshi-markets-api.onrender.com`.
  Changing it takes effect with the next deployment.
* **No Git integration.** The project is not connected to Git, so a change to the terminal
  ships with `vercel deploy --prod`. Run it from `frontend/`: a deploy started from the
  repository root fails, because it finds no Next.js app there.
* **Hobby plan.** The terminal runs on Vercel's free plan, which is for personal,
  non-commercial use.
  * The live production deployment is never removed by retention.
  * Going over a usage limit pauses the project rather than billing. A paused project stays
    paused until it is resumed from the dashboard. The limits (1M function invocations and
    4 h of active CPU a month) are shared by every project on the account.
  * A deprecated Node.js version blocks new deploys, not the running one. `engines` asks for
    Node `>=22.12`, which builds on 26.x today.

## The API (Render)

In the Render dashboard, choose **New → Blueprint**, then this repository. Render reads
`render.yaml`, builds `backend/Dockerfile` (compiling the engine), and checks
`/api/health`.
* **Repository access.** Render's GitHub app is installed on this repository only.
* **Deploys.** The service is blueprint-managed. A push to `main` redeploys it only when it
  changes what the image is built from (`buildFilter` in `render.yaml`): the backend, the
  engine, the Python package and their build files. Frontend, docs, tools and test changes do
  not, because every redeploy restarts the service and loses its in-memory simulations. Put
  `[skip render]` in a commit message to skip one that would.
* **A failed deploy changes nothing.** If a build or its health check fails, the previous
  deploy keeps serving.

Its settings:

| Variable | Value | Why |
| --- | --- | --- |
| `PORT` | `8000` | The image listens on 8000; Render routes traffic to `PORT`. |
| `UDESHI_CORS_ORIGINS` | `https://udeshi-markets.vercel.app` | The terminal's origin. |
| `UDESHI_MAX_SESSIONS` | `4` | Live simulations kept in memory (512 MB on the free plan). |
| `UDESHI_EXPERIMENT_WORKERS` | `1` | One experiment worker process, for the same reason. |
| `UDESHI_MAX_BARS` | `100000` | Bars one live simulation may keep, about 180 bytes each. This allows five symbols' 1-second bars for 5.5 simulated hours, or a day at 5-second bars. Above it, creation is refused with a request for wider bars. |
| `UDESHI_TICK_SECONDS` | `0.1` | Ten updates a second, as many as the terminal draws, for half the ticks of the default. |
| `UDESHI_IDLE_PAUSE_SECONDS` | `30` | A market nobody has watched for that long stands still until somebody does, and takes no CPU from the others. |
| `UDESHI_MAX_STREAMS` / `UDESHI_MAX_STREAMS_PER_SIMULATION` | `60` / `20` | Viewers at once, in all and of one simulation. Each takes CPU, memory and bandwidth. Chosen, not measured. |
| `UDESHI_MAX_UNFINISHED_EXPERIMENTS` | `4` | Experiments queued or running at once. With one worker, more would only wait longer. |
| `UDESHI_OWNED_SIMULATIONS` | `true` | A market belongs to whoever opened it; others only watch. The terminal must send control keys, so on a change to them deploy it first. |

**Memory does not grow with a run's length.** Measured with five symbols and 26 agents:
* **Live observer.** A live session's analytics observer keeps only running aggregates
  (`MarketObserver(record=False)`). With the full record, peak RSS grew about 28 MB per
  simulated hour, enough to exhaust 512 MB within a simulated day.
* **What remains.** Without the record, peak RSS grows about 5 MB per simulated hour, mostly
  bars, which `UDESHI_MAX_BARS` caps. The trade tape and order histories are bounded.
* **Experiment runs.** A run keeps one bar per instrument, a 1,000-trade tape and no
  observer record. Its digest and metrics match a run with the full record.

**A slow host slows markets down, not the service.** Measured on an Apple M4 with the server
process stopped for 90 of every 100 ms (`SIGSTOP`/`SIGCONT`, an emulation of 0.1 CPU, on a faster
core than Render's). One stream client was connected, and `/api/health` was polled every 50 ms for
25 s (20 s at 10×). The last column is the version before the runner had a wall-clock budget.

| Market and speed | Achieved | Health check, median / longest | Before |
| --- | --- | --- | --- |
| Default (26 agents), 10× | 10× | 53 / 68 ms | 53 / 65 ms at 10× |
| Default, 50× | 49× | 54 / 376 ms | 159 / 1,155 ms at 50× |
| Default, 100× | 84× | 54 / 273 ms | 171 / 1,161 ms at 100× |
| 61 agents, 100× | 22× | 53 / 262 ms | 393 / 19,860 ms at 38× |
| 500 agents, 50 instruments, 10,000× | below 0.01× | 56 / 952 ms | 34,029 ms (two checks answered) |
| Four markets of 41 agents, all watched, 10× | about 8× each | 53 / 165 ms | 57 / 8,704 ms |

* A 120-second warm-up took 1.6 s with the default agents and 3.6 s with 61, with health checks
  answered within 169 and 173 ms.
* On a full core, a step of 100,000 events in the 500-agent market held up other requests for
  154 to 204 ms at most in four runs (1,559 and 1,618 ms in two runs before). The step itself gives
  way every 25 ms: the rest is the leaderboard of 500 agents and the snapshot for a viewer that
  fell behind.

**What the free plan means** (Render's docs and terms, checked 2026-11-04):
* **Idle instances sleep.** After 15 minutes without an inbound request or WebSocket message
  the instance stops. The next request waits about a minute for it to start. The stream
  only sends to the browser, so watching alone does not count as activity. The terminal's
  polling while a simulation runs does. A tab hidden for 30 s stops both, so a forgotten one
  neither keeps the instance awake nor uses bandwidth.
* **Restarts lose everything in memory.** Render may restart a free instance at any time,
  and sleeping and redeploying also restart it. Live simulations are lost, and so are
  experiments, because no database is configured. Setting `UDESHI_DATABASE_URL` to a
  PostgreSQL URL (`postgresql+psycopg://…`) keeps experiments.
* **Render's free PostgreSQL is not a fix.** It expires 30 days after creation and is
  deleted 14 days after that.
* **Monthly allowances are per workspace:**
  * **Instance hours:** 750 free instance hours. One service awake all month uses at
    most 744. Running out suspends every free service in the workspace until the next
    month.
  * **Outbound bandwidth:** 5 GB, and WebSocket data counts. Without a payment method,
    going over suspends the workspace's services until the next month; with one, it costs
    $0.15 per GB. This is the allowance most likely to run out.
    One viewer of a market at 10x takes about 7 kB/s (stream and compressed REST; see
    [frontend.md](frontend.md#performance)), so 5 GB is about 200 hours of watching.
  * **Build minutes:** 500. When they run out, builds stop until the next month, and the
    running service is unaffected.
* **Free plans carry no guarantee.** Render may change or end the free plan without notice.
  The cheapest paid instance, Starter at $7 a month, also has 512 MB. It removes sleeping,
  the instance-hour cap and the restart-at-any-time rule, but not the bandwidth allowance.
