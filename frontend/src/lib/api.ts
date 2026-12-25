/**
 * A typed client for the REST API (docs/api.md). It only moves data: every number it returns
 * was computed by the backend.
 */
import { controlKey, keepOwned } from "./ownership";
import type { StreamFocus } from "./stream/connection";
import type {
  AccountFillOut,
  AgentDetailOut,
  AgentOut,
  AnalyticsOut,
  BarOut,
  CancelOut,
  ComparisonResultOut,
  EventIn,
  EventOut,
  ExperimentDetailOut,
  ExperimentIn,
  ExperimentOut,
  Health,
  InputsOut,
  MarketDetailOut,
  MarketOut,
  NewsOut,
  OpenOrderOut,
  OrderBookOut,
  OrderIn,
  OrderOut,
  PresetOut,
  PortfolioOut,
  RunOut,
  SimulationCreate,
  SimulationCreatedOut,
  SimulationOut,
  TimeseriesOut,
  TradeOut,
} from "./types";

/** An error response, in the API's one error shape: `{"error": {"code", "message"}}`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type Lifecycle = "start" | "pause" | "resume" | "stop" | "reset";

/** Which bars to ask for: the ``limit`` most recent, only from the one starting at ``after`` on
 * if given. */
export interface HistoryOptions {
  limit: number;
  after?: number;
}

type Query = Record<string, string | number | undefined | null>;

function queryString(query: Query | undefined): string {
  if (query === undefined) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

async function failure(response: Response): Promise<ApiError> {
  let code = "http_error";
  let message = `${response.status} ${response.statusText}`;
  let details: unknown;
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body) {
      const error = (body as { error: { code?: unknown; message?: unknown; details?: unknown } })
        .error;
      if (typeof error.code === "string") code = error.code;
      if (typeof error.message === "string") message = error.message;
      details = error.details;
    }
  } catch {
    // Not JSON (a proxy's error page, say): keep the status line as the message.
  }
  return new ApiError(response.status, code, message, details);
}

export interface Api {
  readonly baseUrl: string;
  health(): Promise<Health>;

  listSimulations(): Promise<SimulationOut[]>;
  /** Creates a market and remembers it as this visitor's, with its control key. */
  createSimulation(body: SimulationCreate): Promise<SimulationOut>;
  getSimulation(id: string): Promise<SimulationOut>;
  deleteSimulation(id: string): Promise<void>;
  lifecycle(id: string, action: Lifecycle): Promise<SimulationOut>;
  setSpeed(id: string, speed: number): Promise<SimulationOut>;
  step(id: string, events: number): Promise<SimulationOut>;
  analytics(id: string): Promise<AnalyticsOut>;
  /** Everything that made the run: its full configuration, and what was done to it. */
  inputs(id: string): Promise<InputsOut>;
  presets(): Promise<PresetOut[]>;
  /** Causes an event in the market: news, a hidden shock, a forced order, a volatile spell. */
  causeEvent(id: string, event: EventIn): Promise<EventOut>;
  /** One market's curves and every strategy's P&L; only the points after ``after``, if given. */
  timeseries(id: string, symbol: string, after?: number): Promise<TimeseriesOut>;

  markets(simulationId: string): Promise<MarketOut[]>;
  market(simulationId: string, symbol: string): Promise<MarketDetailOut>;
  orderBook(simulationId: string, symbol: string, depth: number): Promise<OrderBookOut>;
  trades(simulationId: string, symbol: string, limit: number): Promise<TradeOut[]>;
  /** The trades one participant was a side of. */
  tradesOf(
    simulationId: string,
    symbol: string,
    participantId: number,
    limit: number,
  ): Promise<TradeOut[]>;
  history(
    simulationId: string,
    symbol: string,
    intervalSeconds: number,
    options: HistoryOptions,
  ): Promise<BarOut[]>;
  submitOrder(simulationId: string, symbol: string, order: OrderIn): Promise<OrderOut>;
  cancelOrder(simulationId: string, symbol: string, orderId: number): Promise<CancelOut>;
  /** Closes the API user's position with a market order for all of it. */
  flatten(simulationId: string, symbol: string): Promise<OrderOut>;

  /** The API user's own account: resting orders and fills (newest first) in every market. */
  portfolio(simulationId: string): Promise<PortfolioOut>;
  fills(simulationId: string, limit: number): Promise<AccountFillOut[]>;
  openOrders(simulationId: string): Promise<OpenOrderOut[]>;
  cancelAllOrders(simulationId: string): Promise<CancelOut[]>;

  agents(simulationId: string): Promise<AgentOut[]>;
  agent(simulationId: string, agentId: number): Promise<AgentDetailOut>;
  news(simulationId: string, limit: number): Promise<NewsOut[]>;

  listExperiments(): Promise<ExperimentOut[]>;
  createExperiment(body: ExperimentIn): Promise<ExperimentOut>;
  getExperiment(id: string): Promise<ExperimentDetailOut>;
  experimentRuns(id: string): Promise<RunOut[]>;
  cancelExperiment(id: string): Promise<ExperimentOut>;
  deleteExperiment(id: string): Promise<void>;
  compare(a: string, pointA: number, b: string, pointB: number): Promise<ComparisonResultOut>;

  /** What was done to a simulation from outside, from which its run can be reproduced. */
  inputsUrl(id: string): string;
  /** Download links (CSV), for plain anchors. */
  runsCsvUrl(id: string): string;
  summaryCsvUrl(id: string): string;
  compareCsvUrl(a: string, pointA: number, b: string, pointB: number): string;
  /** The simulation's WebSocket stream, in the compact format (docs/api.md). */
  streamUrl(simulationId: string, focus: StreamFocus): string;
}

/** The market a request is about: in its path, or its `simulation_id`. */
function subjectOf(path: string, query?: Query): string | null {
  const inPath = /^\/api\/simulations\/([^/]+)/.exec(path)?.[1];
  const inQuery = query?.simulation_id;
  return inPath ?? (inQuery === undefined || inQuery === null ? null : String(inQuery));
}

export function createApi(baseUrl: string): Api {
  const root = baseUrl.replace(/\/+$/, "");
  const url = (path: string, query?: Query) => `${root}${path}${queryString(query)}`;

  async function request<T>(method: string, path: string, query?: Query, body?: unknown) {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    // Whatever changes a market carries its key, if the visitor has it.
    const subject = method === "GET" ? null : subjectOf(path, query);
    const key = subject === null ? undefined : controlKey(subject);
    if (key !== undefined) headers["x-control-key"] = key;
    const response = await fetch(url(path, query), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    if (!response.ok) throw await failure(response);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
  const get = <T>(path: string, query?: Query) => request<T>("GET", path, query);
  const post = <T>(path: string, body?: unknown, query?: Query) =>
    request<T>("POST", path, query, body);
  const del = <T>(path: string, query?: Query) => request<T>("DELETE", path, query);
  const sim = (simulationId: string) => ({ simulation_id: simulationId });
  const symbolPath = (symbol: string) => `/api/markets/${encodeURIComponent(symbol)}`;
  const compareQuery = (a: string, pointA: number, b: string, pointB: number) => ({
    a,
    b,
    point_a: pointA,
    point_b: pointB,
  });

  return {
    baseUrl: root,
    health: () => get("/api/health"),

    listSimulations: () => get("/api/simulations"),
    createSimulation: async (body) => {
      const { control_key, ...simulation } = await post<SimulationCreatedOut>(
        "/api/simulations",
        body,
      );
      keepOwned({ id: simulation.id, key: control_key, request: body });
      return simulation;
    },
    getSimulation: (id) => get(`/api/simulations/${id}`),
    deleteSimulation: (id) => del(`/api/simulations/${id}`),
    lifecycle: (id, action) => post(`/api/simulations/${id}/${action}`),
    setSpeed: (id, speed) => post(`/api/simulations/${id}/speed`, { speed }),
    step: (id, events) => post(`/api/simulations/${id}/step`, { events }),
    analytics: (id) => get(`/api/simulations/${id}/analytics`),
    inputs: (id) => get(`/api/simulations/${id}/inputs`),
    presets: () => get("/api/presets"),
    causeEvent: (id, event) => post(`/api/simulations/${id}/events`, event),
    timeseries: (id, symbol, after) =>
      get(`/api/simulations/${id}/timeseries`, { symbol, after_seconds: after }),

    markets: (simulationId) => get("/api/markets", sim(simulationId)),
    market: (simulationId, symbol) => get(symbolPath(symbol), sim(simulationId)),
    orderBook: (simulationId, symbol, depth) =>
      get(`${symbolPath(symbol)}/orderbook`, { ...sim(simulationId), depth }),
    trades: (simulationId, symbol, limit) =>
      get(`${symbolPath(symbol)}/trades`, { ...sim(simulationId), limit }),
    tradesOf: (simulationId, symbol, participantId, limit) =>
      get(`${symbolPath(symbol)}/trades`, {
        ...sim(simulationId),
        participant_id: participantId,
        limit,
      }),
    history: (simulationId, symbol, intervalSeconds, { limit, after }) =>
      get(`${symbolPath(symbol)}/history`, {
        ...sim(simulationId),
        interval_seconds: intervalSeconds,
        limit,
        after_seconds: after,
        current: "true", // With the bar still forming, as the stream has it.
      }),
    submitOrder: (simulationId, symbol, order) =>
      post(`${symbolPath(symbol)}/orders`, order, sim(simulationId)),
    cancelOrder: (simulationId, symbol, orderId) =>
      del(`${symbolPath(symbol)}/orders/${orderId}`, sim(simulationId)),
    flatten: (simulationId, symbol) =>
      post(`${symbolPath(symbol)}/flatten`, undefined, sim(simulationId)),

    portfolio: (simulationId) => get("/api/portfolio", sim(simulationId)),
    fills: (simulationId, limit) => get("/api/fills", { ...sim(simulationId), limit }),
    openOrders: (simulationId) => get("/api/orders", sim(simulationId)),
    cancelAllOrders: (simulationId) => del("/api/orders", sim(simulationId)),

    agents: (simulationId) => get("/api/agents", sim(simulationId)),
    agent: (simulationId, agentId) => get(`/api/agents/${agentId}`, sim(simulationId)),
    news: (simulationId, limit) => get("/api/news", { ...sim(simulationId), limit }),

    listExperiments: () => get("/api/experiments"),
    createExperiment: (body) => post("/api/experiments", body),
    getExperiment: (id) => get(`/api/experiments/${id}`),
    experimentRuns: (id) => get(`/api/experiments/${id}/runs`),
    cancelExperiment: (id) => post(`/api/experiments/${id}/cancel`),
    deleteExperiment: (id) => del(`/api/experiments/${id}`),
    compare: (a, pointA, b, pointB) =>
      get("/api/experiments/compare", compareQuery(a, pointA, b, pointB)),

    inputsUrl: (id) => url(`/api/simulations/${id}/inputs`),
    runsCsvUrl: (id) => url(`/api/experiments/${id}/runs.csv`),
    summaryCsvUrl: (id) => url(`/api/experiments/${id}/summary.csv`),
    compareCsvUrl: (a, pointA, b, pointB) =>
      url("/api/experiments/compare.csv", compareQuery(a, pointA, b, pointB)),
    streamUrl: (simulationId, { symbol, intervalSeconds }) =>
      `${root.replace(/^http/, "ws")}/api/simulations/${simulationId}/stream` +
      queryString({ format: 2, focus: symbol, interval_seconds: intervalSeconds }),
  };
}
