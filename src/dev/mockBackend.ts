/**
 * Browser-only stand-in for the Rust backend, so the UI can be previewed with
 * `npm run dev` outside Tauri. Never loaded inside the desktop app.
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { Span, TraceSummary } from "../lib/api";
import type { DetectedService } from "../lib/types";

const ROOT = "/Users/dev/code";

function svc(name: string, kind: string, framework: string | null, cmd: string, extra: Partial<DetectedService> = {}): DetectedService {
  const path = `${ROOT}/${name}`;
  return {
    id: path,
    name,
    path,
    kind,
    framework,
    suggestions: [{ label: cmd, command: cmd, source: kind === "node" ? "package.json" : "main_local.py" }],
    defaultCommand: cmd,
    venv: null,
    portHint: null,
    ...extra,
  };
}

const SERVICES: DetectedService[] = [
  svc("api-gateway", "node", "Express", "npm run dev", { otel: true }),
  svc("auth-service", "node", "NestJS", "npm run start:dev", { otel: true }),
  svc("billing-worker", "python", "FastAPI", "python main_local.py", { venv: `${ROOT}/billing-worker/.venv`, portHint: 8081, otel: true }),
  svc("queue-router", "node", null, "npm run dev", { otel: true }),
  svc("pricing-model", "python", "FastAPI", "make dev", { venv: `${ROOT}/pricing-model/.venv`, otel: true, otelEndpoint: true }),
  svc("db-migrations", "node", "Express", "npm run dev"),
  svc("web-console", "node", "Vite", "npm run dev"),
];

const green = (text: string) => `\u001b[32m${text}\u001b[39m`;
const yellow = (text: string) => `\u001b[33m${text}\u001b[39m`;
const express = (text: string) => `${green("info")}: ${text}`;
const nest = (part: string, text: string) => `${green("[Nest] 48211  -")} ${yellow(`[${part}]`)} ${text}`;
const uvicorn = (text: string, level = "INFO:    ") => `${level === "WARNING: " ? yellow(level) : green(level)} ${text}`;

const SCRIPTS: Record<string, { port: number; lines: string[]; crash?: boolean }> = {
  "api-gateway": {
    port: 4000,
    lines: [
      "> api-gateway@2.3.0 dev",
      "> nodemon src/index.js",
      "[nodemon] 3.1.4",
      "[nodemon] watching path(s): src/**/*",
      "[nodemon] starting `node src/index.js`",
      express("Loaded 14 variables from .env"),
      express("Connected to Postgres, database shop"),
      express("Connected to Redis at 127.0.0.1:6379"),
      express("Queue invoices is ready"),
      express("Route POST /orders"),
      express("Route GET /orders/:id"),
      express("Route POST /login"),
      express("Gateway listening on http://localhost:4000"),
    ],
  },
  "auth-service": {
    port: 3001,
    lines: [
      "> auth-service@1.8.2 start:dev",
      "> nest start --watch",
      "Found 0 errors. Watching for file changes.",
      nest("NestFactory", "Starting Nest app"),
      nest("Loader", "ConfigModule ready"),
      nest("Loader", "RedisModule ready"),
      nest("Loader", "SessionModule ready"),
      nest("Loader", "AuthModule ready"),
      nest("Router", "POST /login"),
      nest("Router", "GET /session"),
      nest("Redis", "Connected on 6379"),
      nest("Nest", "successfully started"),
      nest("Nest", "listening on port 3001"),
    ],
  },
  "billing-worker": {
    port: 8081,
    lines: [
      uvicorn("Will watch for changes in ./billing"),
      uvicorn("Started reloader process [48300]"),
      uvicorn("Started server process [48302]"),
      uvicorn("Waiting for application startup."),
      uvicorn("Settings read from .env"),
      uvicorn("Connected to Postgres"),
      uvicorn("Connected to Redis"),
      uvicorn("Stripe client in test mode"),
      uvicorn("Migrations are up to date"),
      uvicorn("Reading the queue invoices"),
      uvicorn("Application startup complete."),
      uvicorn("Uvicorn running on port 8081"),
    ],
  },
  "queue-router": {
    port: 0,
    crash: true,
    lines: [
      "> queue-router@1.4.0 dev",
      "> nodemon index.js",
      "Loading routes.json",
      "Error: connect ECONNREFUSED 127.0.0.1:8000",
      "    at TCPConnectWrapper.afterConnect [as oncomplete] (node:net:1607:16)",
    ],
  },
};

const live = new Map<string, number>();
/** When each was started. */
const since = new Map<string, number>();
/** Those started with "Show steps while they run" on. */
const helped = new Set<string>();
let pid = 48000;
/** Between two lines of a start, in ms. */
const STEP = 200;

function log(id: string, text: string, stream = "stdout") {
  void emit("auxin://logs", [{ id, stream, text, ts: Date.now() }]);
}

type Line = [ms: number, service: string, text: string];

/** What the sample services log by themselves, so that a log has something to read: one visit to the shop after the other. */
function visit(n: number): Line[] {
  const req = `req=${hex(4)}`;
  const order = 1041 + Math.ceil(n / 4);
  const signIn: Line[] = [
    [0, "api-gateway", express(`POST /login ${req}`)],
    [40, "auth-service", nest("Auth", `password ok ${req}`)],
    [60, "auth-service", nest("Session", `saved for 30 min`)],
    [90, "api-gateway", express(`POST /login 200 88ms ${req}`)],
  ];
  const buy: Line[] = [
    [0, "api-gateway", express(`POST /orders ${req}`)],
    [40, "auth-service", nest("Auth", `token ok ${req}`)],
    [90, "api-gateway", express(`order ${order} saved, 2 items`)],
    [120, "api-gateway", express(`invoice for ${order} queued`)],
    [138, "api-gateway", express(`POST /orders 202 138ms ${req}`)],
    [420, "billing-worker", uvicorn(`invoice for order ${order} picked up`)],
    ...(n % 8 === 2 ? [[1500, "billing-worker", uvicorn("Stripe is slow, still waiting (1s)", "WARNING: ")] satisfies Line] : []),
    [1900, "billing-worker", uvicorn(`card charged for order ${order}`)],
    [1990, "billing-worker", uvicorn(`order ${order} marked as paid`)],
  ];
  const look: Line[] = [
    [0, "api-gateway", express(`GET /orders/${order} ${req}`)],
    [30, "auth-service", nest("Auth", `token ok ${req}`)],
    [52, "api-gateway", express(`GET /orders/${order} 200 52ms`)],
  ];
  return [signIn, buy, look, look][(n - 1) % 4];
}
let visits = 0;
let shop: ReturnType<typeof setInterval> | undefined;
function openShop() {
  shop ??= setInterval(() => {
    // Nobody gets in without the gateway.
    const gateway = `${ROOT}/api-gateway`;
    if (!live.has(gateway) || Date.now() - since.get(gateway)! < 4000) return;
    for (const [ms, name, text] of visit(++visits)) setTimeout(() => live.has(`${ROOT}/${name}`) && log(`${ROOT}/${name}`, text), ms);
  }, 2400);
}

function startFake(id: string, command: string) {
  const name = id.split("/").pop()!;
  const script = SCRIPTS[name] ?? {
    port: 5000 + (name.length % 9) * 100,
    lines: [`${name} booting`, `ready on http://localhost:${5000 + (name.length % 9) * 100}`],
  };
  const p = ++pid;
  live.set(id, p);
  since.set(id, Date.now());
  openShop();
  void emit("auxin://status", { id, status: "running", pid: p, code: null, ts: Date.now() });
  log(id, `$ ${command}`, "system");
  script.lines.forEach((l, i) => setTimeout(() => live.get(id) === p && log(id, l, /^Error|^ +at /.test(l) ? "stderr" : "stdout"), 300 + i * STEP));
  if (script.crash) {
    setTimeout(
      () => {
        if (live.get(id) !== p) return;
        live.delete(id);
        log(id, "Process exited with code 1", "system");
        void emit("auxin://status", { id, status: "crashed", pid: null, code: 1, ts: Date.now() });
      },
      300 + script.lines.length * STEP,
    );
  } else {
    const tick = setInterval(
      () => {
        if (live.get(id) !== p) return clearInterval(tick);
        const ms = Math.round(Math.random() * 180 + 4);
        log(id, `\u001b[2m${new Date().toISOString()}\u001b[22m GET /health 200 ${ms}ms`);
        const error = Math.random() < 0.15 ? "the health check failed" : undefined;
        const health: Work = {
          service: name,
          kind: "server",
          name: "GET /health",
          from: 0,
          to: ms,
          attributes: http("GET", "/health", error ? "500" : "200"),
          error,
        };
        if (SERVICES.some((s) => s.name === name && s.otel)) record(health, hex(32), null, Date.now());
      },
      9000 + Math.random() * 4000,
    );
  }
}

/** In-memory `.auxin/` folder for the preview. */
const files = new Map<string, string>([
  [
    "flows/checkout-end-to-end.flow.json",
    JSON.stringify(
      {
        version: 1,
        name: "Checkout end to end",
        services: [
          { ref: "api-gateway", alias: "api-gateway" },
          { ref: "auth-service", alias: "auth-service" },
          { ref: "billing-worker", alias: "billing-worker" },
        ],
        directions: [],
        dismissed: [],
        trace: { injectHeaders: true, graceMs: 600 },
        steps: [
          {
            id: "submit",
            name: "Submit job",
            method: "POST",
            url: "{{api-gateway}}/jobs",
            headers: { Authorization: "Bearer {{token}}" },
            body: { json: { region: "{{region}}", hours: 24 } },
            extract: { jobId: "body.jobId" },
            checks: [{ left: "status", op: "==", right: 202 }],
            timeoutMs: 30000,
          },
          {
            id: "wait",
            name: "Wait for the model",
            method: "GET",
            url: "{{auth-service}}/jobs/{{jobId}}",
            headers: {},
            body: null,
            poll: { until: [{ left: "body.status", op: "==", right: "done" }], everyMs: 700, maxTries: 10 },
            checks: [{ left: "body.status", op: "==", right: "done" }],
            timeoutMs: 30000,
          },
          {
            id: "result",
            name: "Fetch the result",
            method: "GET",
            url: "{{billing-worker}}/results/{{jobId}}",
            headers: {},
            body: null,
            checks: [{ left: "body.items", op: "length ==", right: 24 }],
            timeoutMs: 30000,
          },
        ],
      },
      null,
      2,
    ),
  ],
  [
    "flows/place-an-order.flow.json",
    JSON.stringify(
      {
        version: 1,
        name: "Place an order",
        services: [
          { ref: "api-gateway", alias: "api-gateway" },
          { ref: "auth-service", alias: "auth-service" },
          { ref: "billing-worker", alias: "billing-worker" },
        ],
        trace: { injectHeaders: true, graceMs: 600 },
        steps: [
          {
            id: "order",
            name: "Place the order",
            method: "POST",
            url: "{{api-gateway}}/orders",
            headers: { Authorization: "Bearer {{token}}" },
            body: { json: { item: "green-tea", quantity: 2 } },
            extract: { jobId: "body.jobId" },
            checks: [{ left: "status", op: "==", right: 202 }],
            timeoutMs: 30000,
          },
          {
            id: "cancel",
            name: "Cancel it",
            method: "DELETE",
            url: "{{api-gateway}}/orders/{{jobId}}",
            headers: {},
            body: null,
            checks: [{ left: "status", op: "==", right: 200 }],
            timeoutMs: 30000,
          },
        ],
      },
      null,
      2,
    ),
  ],
  [
    "flows/ask-the-assistant.flow.json",
    JSON.stringify(
      {
        version: 1,
        name: "Ask the assistant",
        services: [
          { ref: "api-gateway", alias: "api-gateway" },
          { ref: "auth-service", alias: "auth-service" },
          { ref: "billing-worker", alias: "billing-worker" },
        ],
        trace: { injectHeaders: true, graceMs: 600 },
        steps: [
          {
            id: "ask",
            name: "Ask about an order",
            method: "POST",
            url: "{{api-gateway}}/assistant",
            headers: { Authorization: "Bearer {{token}}" },
            body: { json: { question: "Where is my order, and can I still change it?" } },
            checks: [{ left: "status", op: "==", right: 202 }],
            timeoutMs: 30000,
          },
        ],
      },
      null,
      2,
    ),
  ],
  ["env/local.json", JSON.stringify({ vars: { region: "eu-west" }, baseUrls: {} }, null, 2)],
  ["env/local.secret.json", JSON.stringify({ vars: { token: "dev-preview-token" } }, null, 2)],
]);

/** Answers like a running dev server would; refuses when the service is stopped. */
const polls = new Map<string, number>();
const downstream: Record<string, string[]> = { "api-gateway": ["auth-service"], "auth-service": ["billing-worker"], "billing-worker": [] };

/** A span an instrumented stack would send, and when it gets here: SDKs send spans that ended, a little later. With the start helper, it shows earlier. */
const spans: { span: Span; shows: number; arrives: number }[] = [];
const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");

/** One piece of work a service does for a request, and what it led to. */
interface Work {
  service: string;
  kind: Span["kind"];
  name: string;
  /** From when to when, in ms after the request came in. */
  from: number;
  to: number;
  attributes?: Record<string, string>;
  error?: string;
  /** What it logs as it starts. */
  says?: string;
  /** Reads the message of the work it's under. That's in a trace of its own, which links back. */
  reads?: boolean;
  then?: Work[];
}

/** Work of a service that isn't running doesn't happen, so its messages stay unread. */
function record(work: Work, traceId: string, parentSpanId: string | null, t0: number) {
  const id = [...live.keys()].find((x) => x.endsWith(`/${work.service}`));
  if (!id) return;
  const span: Span = {
    traceId: work.reads ? hex(32) : traceId,
    spanId: hex(16),
    parentSpanId: work.reads ? null : parentSpanId,
    name: work.name,
    kind: work.kind,
    service: work.service,
    startMs: t0 + work.from,
    durationMs: work.to - work.from,
    status: work.error ? "error" : "unset",
    statusMessage: work.error ?? null,
    attributes: Object.entries(work.attributes ?? {}),
    links: work.reads && parentSpanId ? [{ traceId, spanId: parentSpanId }] : [],
  };
  const isLong = span.durationMs > 100;
  spans.push({ span, shows: helped.has(id) && isLong ? span.startMs + 100 : Infinity, arrives: span.startMs + span.durationMs + 200 });
  if (spans.length > 5000) spans.shift();
  if (work.says) setTimeout(() => log(id, work.says!, work.error ? "stderr" : "stdout"), work.from + 1);
  for (const next of work.then ?? []) record(next, span.traceId, span.spanId, t0);
}

/** What has come in by now. */
function received(): Span[] {
  const now = Date.now();
  return spans
    .filter((s) => Math.min(s.shows, s.arrives) <= now)
    .map(({ span, arrives }) => (arrives <= now ? span : { ...span, durationMs: 0, status: "unset", statusMessage: null, inProgress: true }));
}

/** Spans of these traces that have arrived, and those of the traces that link to them. */
function arrivedSpans(traceIds: string[]): Span[] {
  const wanted = new Set(traceIds);
  const here = received();
  for (const s of here) if (s.links.some((l) => wanted.has(l.traceId))) wanted.add(s.traceId);
  return here.filter((s) => wanted.has(s.traceId));
}

/** Traces in the order they came in, without those that read another one's message: they are part of its line. */
function recentTraces(limit: number) {
  const here = received();
  const known = new Set(here.map((s) => s.traceId));
  const own = new Set(known);
  for (const s of here) if (s.links.some((l) => known.has(l.traceId))) own.delete(s.traceId);
  return [...own]
    .slice(-limit)
    .map((id) => sumUp(id)!)
    .sort((a, b) => b.startMs - a.startMs);
}

function sumUp(traceId: string): TraceSummary | null {
  const list = arrivedSpans([traceId]);
  const own = list.filter((s) => s.traceId === traceId);
  if (own.length === 0) return null;
  const root = own.find((s) => !own.some((o) => o.spanId === s.parentSpanId)) ?? own[0];
  const running = list.filter((s) => s.inProgress).length;
  return {
    traceId,
    rootName: root.name,
    service: root.service,
    startMs: root.startMs,
    durationMs: Math.max(...list.map((s) => s.startMs + s.durationMs)) - root.startMs,
    spans: list.length,
    running,
    error: list.some((s) => s.status === "error"),
    // Goes up when a span begins, and again when it ends.
    revision: 2 * list.length - running,
  };
}

function lastSeen(): Record<string, number> {
  return Object.fromEntries(spans.filter((s) => s.arrives <= Date.now()).map((s) => [s.span.service, s.arrives]));
}

const http = (method: string, route: string, status = "200") => ({
  "http.request.method": method,
  "http.route": route,
  "http.response.status_code": status,
});
const redis = (service: string, from: number, query: string): Work => ({
  service,
  kind: "client",
  name: query.split(" ")[0],
  from,
  to: from + 0.8,
  attributes: { "db.system.name": "redis", "db.query.text": query, "server.address": "localhost", "server.port": "6379" },
});
const postgres = (service: string, from: number, to: number, query: string): Work => ({
  service,
  kind: "client",
  name: `pg.query:${query.split(" ")[0]} shop`,
  from,
  to,
  attributes: { "db.system.name": "postgresql", "db.query.text": query, "server.address": "localhost", "server.port": "5432" },
});
const stripe = (service: string, from: number, to: number, error?: string): Work => ({
  service,
  kind: "client",
  name: "POST",
  from,
  to,
  error,
  says: error ? `Error: stripe answered ${error}` : "charging the card",
  attributes: { "http.request.method": "POST", "server.address": "api.stripe.com", "http.response.status_code": error ? "503" : "200" },
});
const send = (service: string, from: number, queue: string, then: Work[] = []): Work => ({
  service,
  kind: "producer",
  name: `${queue} send`,
  from,
  to: from + 6,
  attributes: { "messaging.system": "aws_sqs", "messaging.destination.name": queue, "messaging.operation.type": "send" },
  then,
});
const call = (service: string, from: number, to: number, method: string, route: string, answers: Work[]): Work => ({
  service,
  kind: "client",
  name: method,
  from,
  to,
  attributes: { "http.request.method": method, "server.address": "localhost" },
  then: [{ ...answers[0], kind: "server", name: `${method} ${route}`, from: from + 3, to: to - 2, attributes: http(method, route), then: answers.slice(1) }],
});

/** Ordering goes through Postgres, Redis and a queue; the worker takes a few seconds after the answer. The Redis list is where its trail ends. */
const placeOrder = (rid: string): Work => ({
  service: "api-gateway",
  kind: "server",
  name: "POST /orders",
  from: 0,
  to: 138,
  attributes: http("POST", "/orders", "202"),
  then: [
    call("api-gateway", 6, 42, "GET", "/session", [
      { service: "auth-service", kind: "server", name: "", from: 0, to: 0, says: `checking the session req=${rid}` },
      redis("auth-service", 14, "GET session:8f2c1e"),
    ]),
    postgres("api-gateway", 50, 61, "INSERT INTO orders (item, quantity) VALUES ($1, $2)"),
    redis("api-gateway", 66, "SET order:8f2c1e [1 other arguments]"),
    redis("api-gateway", 69, "LPUSH receipt-jobs [1 other arguments]"),
    send("api-gateway", 72, "invoices", [
      {
        service: "billing-worker",
        kind: "consumer",
        name: "invoices process",
        from: 420,
        to: 3900,
        reads: true,
        says: "invoice for order 8f2c1e",
        attributes: { "messaging.system": "aws_sqs", "messaging.destination.name": "invoices", "messaging.operation.type": "process" },
        then: [
          redis("billing-worker", 430, "GET order:8f2c1e"),
          stripe("billing-worker", 450, 1860),
          ...Array.from({ length: 40 }, (_, i) => redis("billing-worker", 1900 + i * 2, `LPUSH ledger:${i} [1 other arguments]`)),
          postgres("billing-worker", 2050, 2093, "UPDATE orders SET paid = true WHERE id = $1"),
        ],
      },
    ]),
  ],
});

/** A refund that works the second time, and a message nobody reads. */
const cancelOrder = (): Work => ({
  service: "api-gateway",
  kind: "server",
  name: "DELETE /orders/:id",
  from: 0,
  to: 640,
  attributes: http("DELETE", "/orders/:id"),
  then: [
    postgres("api-gateway", 5, 12, "SELECT * FROM orders WHERE id = $1"),
    stripe("api-gateway", 20, 230, "503 Service Unavailable"),
    stripe("api-gateway", 330, 590),
    postgres("api-gateway", 596, 604, "DELETE FROM orders WHERE id = $1"),
    send("api-gateway", 610, "refunds"),
  ],
});

/** A call to a model, with OpenInference's names. Without a cost, as an SDK sends it that has no price for the model. */
const askModel = (from: number, to: number, tokens: [number, number], cost: number | null, question: string, answer: string): Work => ({
  service: "api-gateway",
  kind: "internal",
  name: "ChatCompletion",
  from,
  to,
  attributes: {
    "openinference.span.kind": "LLM",
    "llm.provider": "anthropic",
    "llm.model_name": "claude-sonnet-4-5",
    "llm.token_count.prompt": String(tokens[0]),
    "llm.token_count.completion": String(tokens[1]),
    ...(cost === null ? {} : { "llm.cost.total": String(cost) }),
    "input.value": question,
    "output.value": answer,
  },
});
const runTool = (from: number, to: number, name: string, input: string, output: string, then: Work[] = [], error?: string): Work => ({
  service: "api-gateway",
  kind: "internal",
  name,
  from,
  to,
  error,
  attributes: { "openinference.span.kind": "TOOL", "tool.name": name, "input.value": input, ...(error ? {} : { "output.value": output }) },
  then,
});

/** An agent that looks an order up in another service, fails to change it, and answers. */
const askAssistant = (): Work => {
  const question = "Where is my order, and can I still change it?";
  const order = JSON.stringify({
    id: "8f2c1e",
    state: "packed",
    items: Array.from({ length: 30 }, (_, i) => ({ item: `green tea no. ${i + 1}`, quantity: 1 })),
  });
  const answer = "It is packed and leaves today, so it can't be changed any more. You can still send it back for free.";
  return {
    service: "api-gateway",
    kind: "server",
    name: "POST /assistant",
    from: 0,
    to: 4700,
    attributes: http("POST", "/assistant", "202"),
    then: [
      {
        service: "api-gateway",
        kind: "internal",
        name: "order-assistant",
        from: 20,
        to: 4650,
        says: "assistant: new question",
        attributes: { "openinference.span.kind": "AGENT", "agent.name": "order-assistant", "input.value": question, "output.value": answer },
        then: [
          askModel(30, 1230, [1240, 310], 0.00837, question, 'search_orders({"customer":"me"})'),
          runTool(1250, 1335, "search_orders", '{"customer":"me"}', order, [
            call("api-gateway", 1255, 1330, "GET", "/orders", [
              { service: "billing-worker", kind: "server", name: "", from: 0, to: 0, says: "looking up orders" },
              postgres("billing-worker", 1290, 1296, "SELECT * FROM orders WHERE customer = $1"),
            ]),
          ]),
          askModel(1350, 2400, [2100, 40], 0.0069, `${question}\n\n${order}`, 'change_order({"id":"8f2c1e"})'),
          runTool(2420, 2440, "change_order", '{"id":"8f2c1e"}', "", [], "order 8f2c1e is already packed"),
          askModel(2460, 4640, [2190, 28], null, `${question}\n\n${order}\n\norder 8f2c1e is already packed`, answer),
        ],
      },
    ],
  };
};

/** Any other request: the service, then each service it calls. */
const anyRequest = (service: string, method: string, path: string): Work => ({
  service,
  kind: "server",
  name: `${method} ${path}`,
  from: 0,
  to: 180,
  attributes: http(method, path, method === "POST" ? "202" : "200"),
  then: (downstream[service] ?? []).map((next, i) =>
    call(service, 20 + i * 70, 80 + i * 70, "GET", "/internal", [{ service: next, kind: "server", name: "", from: 0, to: 0 }]),
  ),
});

/**
 * Answers like a running dev server: logs the request (with the X-Request-ID it
 * received) and "forwards" it downstream so the trace has hops. Refuses when stopped.
 */
async function fakeHttp(req: { method: string; url: string; headers: [string, string][]; body: { kind: string; value?: string } }) {
  const u = new URL(req.url);
  const port = Number(u.port || 80);
  const name = Object.entries(SCRIPTS).find(([, v]) => v.port === port)?.[0];
  const idOf = (n: string) => [...live.keys()].find((id) => id.endsWith(`/${n}`));
  if (!name || !idOf(name)) throw `Couldn't connect to ${u.hostname}:${port}. Is the service running?`;
  const rid = req.headers.find(([k]) => k.toLowerCase() === "x-request-id")?.[1] ?? "-";
  const tp = req.headers.find(([k]) => k.toLowerCase() === "traceparent")?.[1]?.split("-");
  const work =
    u.pathname === "/orders"
      ? placeOrder(rid)
      : u.pathname.startsWith("/orders/")
        ? cancelOrder()
        : u.pathname === "/assistant"
          ? askAssistant()
          : anyRequest(name, req.method, u.pathname);
  const receivedAt = Date.now();
  if (tp) record(work, tp[1], tp[2], receivedAt);
  const jobId = u.pathname
    .split("/")
    .pop()
    ?.match(/^[0-9a-f]{6}$/)
    ? u.pathname.split("/").pop()!
    : "8f2c1e";
  log(idOf(name)!, `${req.method} ${u.pathname} req=${rid}`);
  await new Promise((r) => setTimeout(r, 60));
  for (const next of downstream[name] ?? []) {
    const nid = idOf(next);
    if (nid) log(nid, `handling job ${jobId} for ${name} req=${rid}`);
  }
  // The answer goes out when the first span ends.
  await new Promise((r) => setTimeout(r, receivedAt + work.to - Date.now()));

  let payload: Record<string, unknown> = {
    ok: true,
    service: name,
    method: req.method,
    path: u.pathname,
    received: req.body.kind === "text" ? safeJson(req.body.value!) : null,
    jobId,
  };
  if (u.pathname.startsWith("/jobs/")) {
    const n = (polls.get(rid.slice(0, 8) + u.pathname) ?? 0) + 1;
    polls.set(rid.slice(0, 8) + u.pathname, n);
    const tries = [...polls.entries()].filter(([k]) => k.endsWith(u.pathname)).reduce((a, [, v]) => a + v, 0);
    payload = { jobId, status: tries >= 2 ? "done" : "running" };
    if (tries >= 2) log(idOf(name)!, `job ${jobId} finished`);
  } else if (u.pathname.startsWith("/results/")) {
    payload = { jobId, items: Array.from({ length: 24 }, (_, h) => ({ hour: h, qty: 1 + (h % 3) })) };
  }
  const body = JSON.stringify(payload);
  return {
    status: req.method === "POST" ? 202 : 200,
    statusText: req.method === "POST" ? "Accepted" : "OK",
    headers: [
      ["content-type", "application/json"],
      ["x-powered-by", name],
    ],
    contentType: "application/json",
    bodyText: body,
    bodyBase64: null,
    size: body.length,
    truncated: false,
    fullBodyPath: null,
    firstByteMs: 41,
    totalMs: Date.now() - receivedAt,
  };
}

function safeJson(t: string) {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

export function installMockBackend() {
  let config: string | null = JSON.stringify({
    version: 1,
    activeWorkspaceId: "w1",
    workspaces: [
      {
        id: "w1",
        root: ROOT,
        name: "code",
        // Colours: the website shows the same services in the same ones (website/src/content/request.ts).
        overrides: {
          [`${ROOT}/api-gateway`]: { color: 0, live: true },
          [`${ROOT}/auth-service`]: { color: 2, live: true },
          [`${ROOT}/billing-worker`]: { color: 3, live: true },
        },
        manual: [],
        hidden: [],
        groups: [{ id: "g1", name: "Backend core", serviceIds: [`${ROOT}/api-gateway`, `${ROOT}/auth-service`, `${ROOT}/billing-worker`], layout: "columns" }],
        flows: [
          {
            id: "f1",
            name: "Checkout end to end",
            steps: [
              { id: "s1", serviceId: `${ROOT}/auth-service`, wait: { type: "log", pattern: "successfully started" }, timeoutSec: 60 },
              { id: "s2", serviceId: `${ROOT}/api-gateway`, wait: { type: "port", port: 4000 }, timeoutSec: 60 },
              { id: "s3", serviceId: `${ROOT}/billing-worker`, wait: { type: "none" }, timeoutSec: 60 },
              { id: "s4", serviceId: `${ROOT}/queue-router`, wait: { type: "delay", seconds: 2 }, timeoutSec: 60 },
            ],
          },
        ],
      },
    ],
  });

  mockIPC(
    (cmd, args) => {
      // Dev-only stand-in for the Rust commands; each case reads the fields its command takes.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const a = (args ?? {}) as Record<string, any>;
      switch (cmd) {
        case "auxin_list":
          return [...files.entries()].sort().map(([path, text]) => ({ path, text }));
        case "auxin_write":
          files.set(a.path, a.text);
          return null;
        case "auxin_delete":
          files.delete(a.path);
          return null;
        case "auxin_watch":
          return null;
        case "file_preview":
          return ['{ "region": "eu-west", "hours": 24 }', 34];
        case "step_exec":
          return fakeHttp(a.req);
        case "step_cancel":
          return true;
        case "otel_status":
          return { port: 4318, fallback: false, error: null, spans: spans.length };
        case "otel_spans":
          return arrivedSpans(a.traceIds);
        case "otel_revision":
          return performance.now();
        case "otel_recent":
          return recentTraces(a.limit);
        case "otel_trace": {
          const sum = sumUp(a.traceId);
          return sum && { ...sum, line: a.traceId };
        }
        case "otel_last_seen":
          return lastSeen();
        case "langfuse_proxy":
          return 50123;
        case "http_drop_jar":
          return null;
        case "auxin_list_dir":
          return [...files.keys()]
            .filter((k) => k.startsWith(a.path + "/"))
            .map((k) => k.slice(a.path.length + 1))
            .sort();
        case "auxin_read":
          if (!files.has(a.path)) throw `No such file: ${a.path}`;
          return files.get(a.path);
        case "discover_topology": {
          const ev = (source: string, confidence: string, detail: string) => [{ source, confidence, detail }];
          const keys = new Set(a.services.map((x: { key: string }) => x.key));
          const edges = [
            { from: "api-gateway", to: "auth-service", kind: "http", evidence: ev("env", "inferred", "api-gateway/.env:4  AUTH_URL=http://localhost:3001") },
            {
              from: "auth-service",
              to: "billing-worker",
              kind: "http",
              evidence: ev("config", "inferred", 'auth-service/config/default.json:12  "billing": "http://localhost:8081"'),
            },
            { from: "api-gateway", to: "postgres", kind: "database", evidence: ev("compose", "declared", "docker-compose.yml:9  depends_on: [postgres]") },
            {
              from: "db-migrations",
              to: "postgres",
              kind: "database",
              evidence: ev("env", "inferred", "db-migrations/.env:1  DATABASE_URL=postgres://••••@localhost:5432/app"),
            },
            { from: "billing-worker", to: "rabbitmq", kind: "queue", evidence: ev("compose", "declared", "docker-compose.yml:21  depends_on: [rabbitmq]") },
            {
              from: "queue-router",
              to: "rabbitmq",
              kind: "queue",
              evidence: ev("env", "inferred", "queue-router/.env:2  AMQP_URL=amqp://••••@localhost:5672"),
            },
            {
              from: "pricing-model",
              to: "redis",
              kind: "cache",
              evidence: ev("config", "inferred", 'pricing-model/settings.py:14  REDIS_URL = "redis://localhost:6379"'),
            },
            {
              from: "billing-worker",
              to: "ext:api.stripe.com",
              kind: "http",
              evidence: ev("env", "inferred", "billing-worker/.env:5  STRIPE_URL=https://api.stripe.com"),
            },
          ];
          return {
            nodes: [
              {
                key: "postgres",
                kind: "database",
                label: "postgres",
                tech: "postgres",
                endpoint: "localhost:5432",
                evidence: ev("compose", "declared", "docker-compose.yml:30  image: postgres:16"),
              },
              {
                key: "rabbitmq",
                kind: "queue",
                label: "rabbitmq",
                tech: "rabbitmq",
                endpoint: "localhost:5672",
                evidence: ev("compose", "declared", "docker-compose.yml:36  image: rabbitmq:3-management"),
              },
              {
                key: "redis@localhost:6379",
                kind: "cache",
                label: "redis",
                tech: "redis",
                endpoint: "localhost:6379",
                evidence: ev("config", "inferred", "pricing-model/settings.py:14"),
              },
              {
                key: "ext:api.stripe.com",
                kind: "external",
                label: "api.stripe.com",
                tech: null,
                endpoint: "api.stripe.com:443",
                evidence: ev("env", "inferred", "billing-worker/.env:5"),
              },
            ],
            edges: edges
              .map((e) => (e.to === "redis" ? { ...e, to: "redis@localhost:6379" } : e))
              .filter((e) => keys.has(e.from) && (keys.has(e.to) || ["postgres", "rabbitmq", "redis@localhost:6379", "ext:api.stripe.com"].includes(e.to))),
          };
        }
        case "sample_connections":
          return [];
        case "load_config":
          return config;
        case "save_config":
          config = a.json;
          return null;
        case "scan_workspace":
          return SERVICES;
        case "inspect_folder":
          return null;
        case "running_services":
          return [...live.entries()];
        case "start_service":
          if (a.spec.liveHelper) helped.add(a.spec.id);
          else helped.delete(a.spec.id);
          startFake(a.spec.id, a.spec.command);
          return live.get(a.spec.id);
        case "stop_service": {
          const id = a.id as string;
          void emit("auxin://status", { id, status: "stopping", pid: live.get(id), code: null, ts: Date.now() });
          setTimeout(() => {
            live.delete(id);
            log(id, "Stopped", "system");
            void emit("auxin://status", { id, status: "stopped", pid: null, code: null, ts: Date.now() });
          }, 400);
          return null;
        }
        case "send_input":
          log(a.id, a.text);
          return null;
        case "check_port":
          return [...live.keys()].some((id) => SCRIPTS[id.split("/").pop()!]?.port === a.port);
        case "listening_ports":
          return Object.fromEntries([...live].map(([id, pid]) => [pid, [SCRIPTS[id.split("/").pop()!]?.port].filter(Boolean)]));
        case "open_ports":
          return [...live.keys()].map((id) => SCRIPTS[id.split("/").pop()!]?.port).filter(Boolean);
        case "plugin:dialog|open":
          return ROOT;
        case "plugin:dialog|message":
          return a.buttons?.OkCancelCustom?.[0] ?? "Ok";
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
}
