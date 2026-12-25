/**
 * A request's journey: its OpenTelemetry spans told as plain steps ("received
 * POST /users", "stored user:42 in redis", "sent a message to "emails" (SQS)").
 * Pure, so every wording and shape is testable without a receiver.
 *
 * Three things make spans hard to read as they come, and are undone here:
 * - one stop is often several spans (both ends of a call, an ORM and its driver, the
 *   HTTP request under an SQS send), so spans are grouped into the step they belong to;
 * - a queue's reader usually has a trace of its own, so links are followed like parents;
 * - most attributes were renamed once and services send either, so every lookup lists the
 *   new name first, then the old one.
 *
 * Step texts are kept in run history, so they never contain values: no query strings, no
 * paths of outside calls, no command arguments except a cache key, no prompts or answers.
 */
import type { Span } from "../lib/api";
import { aiInfo, isAgentRound, isAiSdkTool, tokenCounts, type AiInfo } from "./ai";
import { isSocketEvent, isToPhone, reader, skipsQueue, type Read } from "./spans";

export type JourneyKind = "received" | "called" | "database" | "cache" | "sent" | "wait" | "picked-up" | "work" | "agent" | "model" | "tool";

export interface JourneyTarget {
  kind: "database" | "cache" | "queue" | "external";
  /** As the project map names it: "postgres", "redis", "sqs", "http". */
  tech: string;
  /** What a person calls it. For a queue, the queue's own name. */
  label: string;
  host?: string;
  port?: number;
}

export interface JourneyStep {
  id: string;
  parentId: string | null;
  depth: number;
  kind: JourneyKind;
  service: string;
  text: string;
  target?: JourneyTarget;
  /** What an AI SDK said about an agent, model or tool. Holds whole prompts, so it's never saved. */
  ai?: AiInfo;
  startMs: number;
  /** null while it's still running. */
  endMs: number | null;
  state: "running" | "ok" | "error";
  error?: string;
  /** More than 1 when repeated commands became one step. The text doesn't mention it. */
  count: number;
  /** Every span behind this step, by start time. None for a wait. */
  spans: Span[];
}

type About = Pick<JourneyStep, "kind" | "text" | "target" | "ai">;

/** A span on its way to becoming a step, or part of one. */
interface Node extends About {
  span: Span;
  read: Read;
  /** Its parent and the spans it links to, as far as they arrived. */
  origins: Node[];
  /** The one of those it followed from: the message it read, else its parent. */
  cause?: Node;
  /** The node whose step this span is part of. */
  into?: Node;
  /** Reads a message that another request sent. */
  foreign: boolean;
}

/** Not known yet for a span that's still open, so whatever began since then may be part of it. */
const endOf = (s: Span) => (s.inProgress ? Infinity : s.startMs + s.durationMs);
const keyOf = (traceId: string, spanId: string) => `${traceId}:${spanId}`;

/* ---------- Wording ---------- */

const DATABASES: Record<string, string> = { postgresql: "postgres", "microsoft.sql_server": "mssql", "oracle.db": "oracle" };
/** Compatible servers the project map files under one technology. */
const SAME_TECH: Record<string, string> = { mariadb: "mysql", valkey: "redis", keydb: "redis", opensearch: "elasticsearch" };
export const QUEUES: Record<string, string> = {
  sqs: "SQS",
  sns: "SNS",
  kafka: "Kafka",
  rabbitmq: "RabbitMQ",
  celery: "Celery",
  bullmq: "BullMQ",
  pubsub: "Pub/Sub",
  nats: "NATS",
};

/** Commands whose first argument is a key. Any other command may start with a secret (AUTH), so its arguments aren't shown. */
const CACHE_WORDING: [RegExp, string, string][] = [
  [/^(M?GET|GETS|GETEX|GETRANGE|STRLEN|EXISTS|P?TTL|H(GET|GETALL|MGET|KEYS|VALS|LEN|EXISTS)|L(RANGE|LEN|INDEX|POS))$/i, "read", "from"],
  [/^(S(MEMBERS|M?ISMEMBER|CARD|RANDMEMBER)|Z(REV)?RANGE\w*|Z(M?SCORE|CARD|COUNT|(REV)?RANK)|X(REV)?RANGE|XLEN)$/i, "read", "from"],
  [/^(M?SET(NX|EX)?|PSETEX|GETSET|SETRANGE|APPEND|ADD|REPLACE|(INCR|DECR)(BY|BYFLOAT)?|HM?SET|HSETNX|HINCRBY(FLOAT)?|LSET)$/i, "stored", "in"],
  [/^([LR]PUSHX?|LINSERT|[SZX]ADD|ZINCRBY|PFADD|GEOADD)$/i, "added an item to", "in"],
  // Whether there was one, no library says.
  [/^(B?[LR]POP|SPOP|B?ZPOP(MIN|MAX)|B?LMOVE|B?RPOPLPUSH)$/i, "asked for an item from", "in"],
  [/^([SZL]REM|ZREMRANGE\w+|HDEL|XDEL)$/i, "removed an item from", "in"],
  [/^(DEL|UNLINK|DELETE|GETDEL)$/i, "deleted", "from"],
  [/^S?PUBLISH$/i, "published to", "in"],
];

/** Tried in order: `findAndModify` writes although it starts with "find". */
const DATABASE_WORDING: [RegExp, string][] = [
  [/^(insert|update|upsert|replace|merge|put|save|index|bulk|findAndModify|findOneAnd(Update|Replace)|batchWrite|transactWrite)/i, "saved in"],
  [/^(delete|remove|truncate|findOneAndDelete)/i, "deleted from"],
  [/^(select|show|explain|find|aggregate|count|distinct|getMore|get|batchGet|transactGet|query|scan|search)/i, "read from"],
];

const CONNECTED = "connected to ";

function describe(s: Span, read: Read): About {
  const name = s.name || "unnamed step";
  const method = read("http.request.method", "http.method");
  if (s.kind === "server") {
    const path = read("http.route") ?? pathOf(read("url.path", "http.target", "url.full", "http.url"));
    const rpc = [read("rpc.service"), read("rpc.method")].filter(Boolean).join("/");
    const what = method && path ? `${method} ${path.startsWith("/") ? path : `/${path}`}` : rpc;
    return { kind: "received", text: what ? `received ${what}` : name };
  }
  // After "server": an MCP server names the tool too, but there the service was asked.
  const ai = aiInfo(s);
  if (ai) return describeAi(ai);
  return describeMessage(s, read, name) ?? describeData(s, read) ?? describeCall(s, read, name, method);
}

function describeAi(ai: AiInfo): About {
  const { role, name, model, provider } = ai;
  if (role === "agent") return { kind: "agent", ai, text: name ? `agent ${name} started` : "agent started" };
  if (role === "tool") return { kind: "tool", ai, text: name ? `used tool ${name}` : "used a tool" };
  if (role === "retrieval") return { kind: "tool", ai, text: `looked up documents${name ? ` (${name})` : ""}` };
  const tokens = tokenCounts(ai);
  return {
    kind: "model",
    ai,
    target: provider ? { kind: "external", tech: provider, label: provider } : undefined,
    text: `${role === "embedding" ? "made embeddings with" : "asked"} ${model ?? "a model"}${tokens && ` (${tokens})`}`,
  };
}

function describeMessage(s: Span, read: Read, name: string): About | null {
  if (isSocketEvent(read)) {
    const event = read("messaging.socket.io.event_name");
    const what = `${event ? `"${event}"` : "an event"} over socket.io`;
    return s.kind === "consumer" ? { kind: "received", text: `received ${what}` } : { kind: "called", text: `sent ${what}` };
  }
  const system =
    read("messaging.system") ??
    /^(SQS|SNS)$/i.exec(read("rpc.service") ?? "")?.[0] ??
    (read("celery.action") ? "celery" : read("bullmq.queue.name") ? "bullmq" : undefined);
  if (!system && s.kind !== "producer" && s.kind !== "consumer") return null;

  const tech = system?.toLowerCase().replace(/^(aws|amazon|gcp|azure)[._]?/, "");
  // RabbitMQ's default exchange has no name; there the routing key is the queue.
  const address =
    read(
      "messaging.destination.name",
      "messaging.destination",
      "messaging.source.name",
      "messaging.rabbitmq.destination.routing_key",
      "messaging.rabbitmq.routing_key",
      "bullmq.queue.name",
    ) ?? (tech === "sqs" ? read("aws.queue_url", "messaging.url", "url.full") : undefined);
  const toPhone = isToPhone(read);
  const queue = toPhone ? undefined : queueName(address);
  const label = queue || (tech && (QUEUES[tech] ?? tech));
  const target: JourneyTarget | undefined = label ? { kind: "queue", tech: tech ?? "queue", label, ...placeOf(read) } : undefined;
  if (toPhone) return { kind: "called", target, text: "sent a message to a phone (SNS)" };

  const operation = read("messaging.operation.type", "messaging.operation.name", "messaging.operation", "rpc.method", "bullmq.queue.operation") ?? "";
  // Python's AWS spans and Kafka polls are plain "client" spans; there the operation tells the direction.
  let kind: "sent" | "picked-up" | undefined;
  if (s.kind === "producer" || (s.kind !== "consumer" && /^(send|publish)/i.test(operation))) kind = "sent";
  else if (s.kind === "consumer" || /^(receive|poll|process)/i.test(operation)) kind = "picked-up";
  if (kind) return { kind, target, text: target ? messageText(kind, target) : name };
  return { kind: "called", target, text: `called ${QUEUES[tech ?? ""] ?? system}${operation ? ` (${operation})` : ""}` };
}

/** SQS and SNS may give a URL or ARN, which also holds the account number; its last part is the name. */
function queueName(address: string | undefined): string | undefined {
  return address && /^(arn:|https?:)/.test(address) ? address.split(/[:/]/).pop() : address;
}

/** Its system stands for a queue whose own name isn't known. */
const systemOf = (t: JourneyTarget) => (t.tech === "queue" ? "" : (QUEUES[t.tech] ?? t.tech));

/** `"emails" (SQS)` */
function nameOf(t: JourneyTarget): string {
  const system = systemOf(t);
  return t.label === system ? system : `"${t.label}"${system && ` (${system})`}`;
}

function messageText(kind: "sent" | "picked-up", t: JourneyTarget): string {
  const [verb, preposition] = kind === "sent" ? ["sent", "to"] : ["picked up", "from"];
  return `${verb} a message${t.label === systemOf(t) ? ` (${t.label})` : ` ${preposition} ${nameOf(t)}`}`;
}

function describeData(s: Span, read: Read): About | null {
  const system = read("db.system.name", "db.system");
  if (!system) return null;
  const label = DATABASES[system] ?? (system.split(".").pop() || system);
  const tech = SAME_TECH[label] ?? label;
  const kind = tech === "redis" || tech === "memcached" ? "cache" : "database";
  const target: JourneyTarget = { kind, tech, label, ...placeOf(read) };
  // "connect", "pg.connect", "pg-pool.connect", "redis-connect"
  if (/(^|[.-])connect$/.test(s.name)) return { kind, target, text: `${CONNECTED}${label}` };
  return { kind, target, text: kind === "cache" ? cacheText(label, read) : databaseText(label, tech, read) };
}

/** A cache command as it was sent, and its key unless the library hides it. */
export function cacheCommand(read: Read): { command?: string; key?: string } {
  // In a transaction the operation is "MULTI SET", so the command itself says more.
  const words = read("db.query.text", "db.statement")?.trim().split(/\s+/, 2) ?? [];
  // Python hides arguments ("SET ? ?"); Node counts the ones it leaves out ("ECHO [1 other arguments]").
  const key = words[1] && !/^(\?|\[\d+)$/.test(words[1]) ? words[1] : undefined;
  return { command: words[0] || read("db.operation.name", "db.operation")?.split(" ").pop(), key };
}

function cacheText(label: string, read: Read): string {
  if (Number(read("db.redis.pipeline_length")) > 1) return `ran commands in ${label}`;
  const { command, key = "a key" } = cacheCommand(read);
  if (!command) return `used ${label}`;
  const wording = CACHE_WORDING.find(([commands]) => commands.test(command));
  return wording ? `${wording[1]} ${key} ${wording[2]} ${label}` : `used ${label} (${command.toUpperCase()})`;
}

function databaseText(label: string, tech: string, read: Read): string {
  const sql = withoutValues(read("db.query.text", "db.statement") ?? "", tech);
  const first = /^[a-z]\w*/i.exec(sql)?.[0];
  const verb = first && /^with$/i.test(first) ? (/\b(select|insert|update|delete|merge)\b/i.exec(sql)?.[0] ?? first) : first;
  const operation = read("db.operation.name", "db.operation") ?? (tech === "mongodb" ? verb : verb?.toUpperCase());
  const named = /\b(?:into|from|update|table|join)\s+(?:(?:only|table|if\s+(?:not\s+)?exists)\s+)*([\w.$"`[\]?-]+)/i.exec(sql)?.[1].replace(/["`[\]]/g, "");
  const table =
    read("db.collection.name", "db.sql.table", "db.mongodb.collection", "aws.dynamodb.table_names")?.replace(/^\[|\]$/g, "") ??
    (named?.includes("?") ? undefined : named);
  const did = DATABASE_WORDING.find(([operations]) => operations.test(operation ?? ""))?.[1] ?? "used";
  const detail = [operation, table].filter(Boolean).join(" ");
  return `${did} ${label}${detail && ` (${detail})`}`;
}

/**
 * Comments and quoted text, found in one pass so that neither is taken for the other. A backslash
 * before a quote escapes it only in some databases, so there the rest of the statement counts as
 * quoted: better to lose a table's name than to show a value.
 */
const QUOTED = /\/\*[^]*?(?:\*\/|$)|--[^\n]*|(['"`]|\$(?:[a-z_]\w*)?\$)(?:(?!\1)[^\\]|\1\1|\\(?!\1))*(?:\1|[^]*)/gi;
/** Elsewhere # is an operator, not a comment. */
const QUOTED_MYSQL = new RegExp(`#[^\\n]*|${QUOTED.source}`, "gi");

/**
 * A statement without comments, text values and most of what's in brackets, so what's left of
 * `INSERT INTO users(name) VALUES('x')` can only name the verb and the table. A "?" keeps the
 * place of what was taken out, so the word after it isn't read as a name.
 */
function withoutValues(statement: string, tech: string): string {
  let sql = statement.slice(0, 4000).replace(tech === "mysql" ? QUOTED_MYSQL : QUOTED, (text, quote?: string) => {
    if (!quote) return " ";
    // Double quotes and backticks hold names too; a plain one can't be mistaken for anything else.
    return /^(["`])[\w.$-]+\1$/.test(text) ? text : "?";
  });
  // Innermost brackets first. A query that is read from stays, for the table it names.
  for (let before = ""; before !== sql;) {
    before = sql;
    sql = sql.replace(/(?:\bfrom|^)\s*\((\s*(?:select|with)\b[^()]*)\)|\([^()]*\)/gi, (_, query?: string) => (query ? ` ${query} ` : " ? "));
  }
  return sql.trim();
}

function describeCall(s: Span, read: Read, name: string, method: string | undefined): About {
  if (s.kind !== "client") return { kind: "work", text: name };
  const place = placeOf(read);
  const rpc = read("rpc.method");
  if (rpc) {
    const [service, call] = read("rpc.service") ? [read("rpc.service")!, rpc] : rpc.split("/");
    const system = read("rpc.system.name", "rpc.system") ?? "rpc";
    const tech = system === "aws-api" ? service.toLowerCase() : system;
    return { kind: "called", target: { kind: "external", tech, label: service, ...place }, text: `called ${service}${call ? ` (${call})` : ""}` };
  }
  if (!method || !place.host) return { kind: "called", text: name };
  const label = place.port && place.port !== 80 && place.port !== 443 ? `${place.host}:${place.port}` : place.host;
  return { kind: "called", target: { kind: "external", tech: "http", label, ...place }, text: `called ${label} (${method})` };
}

function placeOf(read: Read): Pick<JourneyTarget, "host" | "port"> {
  const url = parseUrl(read("url.full", "http.url"));
  const host = read("server.address", "net.peer.name") ?? url?.hostname;
  const port = Number(read("server.port", "net.peer.port") ?? url?.port);
  return { ...(host ? { host } : {}), ...(port > 0 ? { port } : {}) };
}

function parseUrl(text: string | undefined): URL | undefined {
  try {
    return text ? new URL(text) : undefined;
  } catch {
    return undefined;
  }
}

/** The path of a full address or of a request target, without its query. */
const pathOf = (address: string | undefined) => (address?.startsWith("/") ? address.split(/[?#]/)[0] : parseUrl(address)?.pathname);

function errorOf(s: Span): string | undefined {
  const read = reader(s);
  const status = read("http.response.status_code", "http.status_code");
  // Several can have been thrown and dealt with; the last one ended it.
  const thrown = s.events?.filter((e) => e.name === "exception").pop();
  return s.statusMessage || (thrown && reader(thrown)("exception.message", "exception.type")) || (status ? `HTTP ${status}` : read("error.type"));
}

function duration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/* ---------- Which spans make one step ---------- */

/** Layers a framework or connection adds around the work: Express middleware, ASGI events, sockets. */
const LAYER = /^((express|koa|hapi|connect|restify|router|nestjs|fastify)\.type|asgi\.event\.type)$/;
const isLayer = (n: Node) => n.span.attributes.some(([k]) => LAYER.test(k)) || /^(dns|tcp|tls|ipc|generic-pool)\./.test(n.span.name) || isAgentRound(n.read);

/** What BullMQ does besides adding and handling jobs, by its name for it. */
const bullmqUpkeep = (n: Node) => (n.span.kind === "internal" ? n.read("bullmq.queue.operation") : undefined);

/**
 * Whether `n` began once `p` was over. Node's start times are whole milliseconds and its durations
 * exact, so what ran inside `p` can seem to start up to a millisecond after it.
 */
const isAfter = (n: Node, p: Node) => n.span.startMs >= endOf(p.span) + 1;

const linksTo = (n: Node, o: Node) => n.span.links.some((l) => l.traceId === o.span.traceId && l.spanId === o.span.spanId);

/**
 * gRPC, and RabbitMQ when it confirms a message, run the application's callbacks inside the call's
 * span. So what is under one is the application's own work, unless it's the same call told again.
 */
const runsCallbacks = (p: Node) => p.target?.tech === "grpc" || (p.kind === "sent" && p.target?.tech === "rabbitmq");

/**
 * Whether `n` is the call `p`, as a second library tells it: the HTTP request that .NET makes a
 * gRPC call with, or the RabbitMQ client's span under that of a framework.
 */
function isSameCall(n: Node, p: Node): boolean {
  if (p.kind !== "sent") {
    const method = [p.read("rpc.service"), p.read("rpc.method")].filter(Boolean).join("/");
    return !!pathOf(n.read("url.full", "http.url", "url.path", "http.target"))?.endsWith(`/${method}`);
  }
  if (n.kind !== "sent" || n.target?.tech !== p.target?.tech || n.target?.label !== p.target?.label) return false;
  // A library tells of a message once, so when it's there already this is another message.
  for (let at: Node | undefined = p; at; at = at.into) if (isSameLibrary(at.span, n.span)) return false;
  return true;
}

/** Without a scope, as while a span is open, by name: one library names all its messages to a queue alike. */
const isSameLibrary = (a: Span, b: Span) => (a.scope && b.scope ? a.scope === b.scope : a.name === b.name);

/**
 * Whether `n` is how the call `p` was made (its HTTP request, the driver under an ORM, the
 * Redis command under a BullMQ job), not something it led to.
 */
function isInside(n: Node, p: Node): boolean {
  if (n.span.service !== p.span.service || isAfter(n, p) || linksTo(n, p)) return false;
  if (runsCallbacks(p)) return isSameCall(n, p);
  if (bullmqUpkeep(p)) return n.kind === "cache";
  // How a job went is noted once the handler is done with it. Other upkeep, such as "pause", the application asked for.
  if (/^(complete|fail|delay|retry)$/.test(bullmqUpkeep(n) ?? "")) return p.kind === "picked-up";
  // Asking a model is its request to the provider, or the same call told by a second library.
  // Whatever else happens meanwhile is the application's own work.
  if (p.kind === "model") return n.kind === "called" || n.ai?.role === p.ai?.role;
  // Reading from SQS is a request too; other readers' spans last as long as the work on the message.
  const isCall = p.target && (p.kind !== "picked-up" || p.read("rpc.system.name", "rpc.system") === "aws-api");
  if (!isCall) return false;
  if (n.kind === "called" || n.kind === "work") return true;
  return p.kind === "sent" ? n.kind === "cache" || n.kind === "database" || n.kind === "sent" : n.kind === p.kind && n.target?.tech === p.target?.tech;
}

/**
 * Whether `n` shows that somebody picked up the message `o` sent. A consumer or a link says so. Other
 * work with the message as its parent does too, unless it answered a call or the sender did it: while
 * sending, or when the message was confirmed.
 */
function hasRead(n: Node, o: Node): boolean {
  if (n.kind === "picked-up" || linksTo(n, o)) return true;
  if (o.kind !== "sent" || n.kind === "received") return false;
  return n.span.service !== o.span.service || (isAfter(n, o) && !runsCallbacks(o));
}

/** The node whose step `n` is part of, usually itself. */
function owner(n: Node): Node {
  while (n.into) n = n.into;
  return n;
}

/**
 * The step to show `n` under. What the caller did during a call to a service (an attempt that
 * failed, say) stands beside that service's step, and so does a second answer. The service's own
 * work stays under it: a handler that restores the context by hand has the call as its parent too.
 * A tool that ran while the model still answered is the agent's work, so it stands beside that call.
 */
function above(n: Node): Node | undefined {
  const step = n.cause && owner(n.cause);
  const isAnswered = n.cause?.kind === "called" && step?.kind === "received";
  const isBeside = (isAnswered && (n.kind === "received" || n.span.service === n.cause?.span.service)) || (step?.kind === "model" && isAiSdkTool(n.read));
  return isBeside ? step.cause && owner(step.cause) : step;
}

/** Makes `n` part of `p`'s step, unless it's part of one already or `p` is part of its own. Either would make a loop. */
function join(n: Node, p: Node) {
  if (!n.into && owner(p) !== n) n.into = p;
}

/** Which request led to `n`: this one, another one, or another one whose work isn't shown because a foreign reader began it. */
function requestOf(n: Node, own: Set<string>): "this" | "other" | "hidden" {
  const seen = new Set<Node>();
  for (let at: Node | undefined = n; at && !seen.has(at); at = at.cause) {
    if (own.has(at.span.traceId)) return "this";
    if (at.foreign) return "hidden";
    seen.add(at);
  }
  return "other";
}

/** Every span once, with where it came from and which step it's part of. */
function connect(spans: Span[], own: Set<string>): Node[] {
  const byId = new Map<string, Node>();
  for (const span of [...spans].sort((a, b) => a.startMs - b.startMs)) {
    const read = reader(span);
    byId.set(keyOf(span.traceId, span.spanId), { span, read, ...describe(span, read), origins: [], foreign: false });
  }
  const nodes = [...byId.values()];
  const traces = new Set([...own, ...spans.map((s) => s.traceId)]);

  for (const n of nodes) {
    const { traceId, parentSpanId, links } = n.span;
    const parent = parentSpanId ? byId.get(keyOf(traceId, parentSpanId)) : undefined;
    const linked = links.map((l) => byId.get(keyOf(l.traceId, l.spanId)));
    const isReader = n.kind === "picked-up";
    n.origins = (isReader ? [...linked, parent] : [parent, ...linked]).filter((o): o is Node => !!o && o !== n);
    n.cause = (isReader && n.origins.find((o) => o.kind === "sent")) || n.origins[0];
    n.foreign = isReader && own.size > 0 && !own.has(traceId) && links.length > 0 && links.every((l) => !traces.has(l.traceId));
  }
  // What another request did is a story of its own, shown or not. Reading a message from there
  // doesn't move this request's steps into it, unless nothing else says where they belong.
  for (const n of nodes) {
    if (!n.cause || !own.has(n.span.traceId) || requestOf(n.cause, own) === "this") continue;
    n.cause = n.origins.find((o) => requestOf(o, own) === "this") ?? [n.cause, ...n.origins].find((o) => requestOf(o, own) === "other");
  }

  for (const n of nodes) {
    if (n.foreign) continue;
    const message = n.kind === "picked-up" && !n.target ? n.origins.find((o) => o.target?.kind === "queue") : undefined;
    if (message?.target) {
      n.target = message.target;
      n.text = messageText("picked-up", n.target);
    }
    // Two ends of one stop: a call and its handling, or the poll that returned a message and
    // the work on it. The second end is the one that matters, and takes the first one's place.
    const first = n.origins.find(
      (o) =>
        (n.kind === "received" && o.kind === "called") ||
        (n.kind === "picked-up" && o.kind === "picked-up" && o.span.service === n.span.service && o.target?.label === n.target?.label),
    );
    const p = n.cause;
    if (first) {
      // One call can be several spans itself (Python's requests over urllib3); the outermost stands for it.
      let call = first;
      while (call.into?.kind === call.kind && isInside(call, call.into)) call = call.into;
      join(call, n);
      if (p === first) n.cause = call.cause;
    } else if (p) {
      // Nobody makes a call by telling a browser or a phone something, so that's never part of one.
      const inside = isInside(n, p) && !skipsQueue(n.read);
      const layer = isLayer(n) && n.span.service === p.span.service;
      // A failure the step above doesn't report stays visible as its own step: an attempt before
      // the one that worked, a model that failed before another one answered.
      const quiet = n.span.status !== "error" || p.span.status === "error";
      if ((inside || layer) && quiet) join(n, p);
    }
  }
  // Inner spans first, so what they say reaches the outermost one.
  for (const n of [...nodes].reverse()) {
    if (n.ai && n.into?.ai) fillIn(n.into, n.ai);
    // An ORM may not say where its server is; its driver does.
    const outer = n.into?.target;
    if (outer && !outer.host && n.target?.host && n.target.tech === outer.tech) n.into!.target = { ...outer, host: n.target.host, port: n.target.port };
  }
  return nodes;
}

/** SDKs may report the tokens of a model call only on the spans inside it: one for the same call, or one per batch. */
function fillIn(outer: Node, inner: AiInfo) {
  const own = aiInfo(outer.span);
  const ai: AiInfo = { ...inner, ...outer.ai };
  for (const key of ["inputTokens", "outputTokens", "costUsd"] as const) {
    const before = outer.ai?.[key];
    if (own?.[key] === undefined && before !== undefined && inner[key] !== undefined) ai[key] = before + inner[key];
  }
  Object.assign(outer, describeAi(ai));
}

/* ---------- Steps ---------- */

/**
 * The steps of a request, each under the step that led to it, in reading order: the request's
 * own traces first, then by start time. Messages nobody has read come last.
 */
export function buildJourney(spans: Span[], ownTraceIds: string[]): JourneyStep[] {
  const own = new Set(ownTraceIds.map((t) => t.toLowerCase()));
  const isOwn = (s: Span) => own.has(s.traceId);
  const nodes = connect(spans, own);
  const parts = new Map<Node, Span[]>();
  const children = new Map<Node | undefined, Node[]>();
  /** Messages that somebody has picked up, and the steps that show it. */
  const read = new Set<Node>();
  const pickups = new Set<Node>();
  const add = <K, V>(map: Map<K, V[]>, key: K, value: V) => void (map.get(key)?.push(value) ?? map.set(key, [value]));
  for (const n of nodes) {
    const self = owner(n);
    add(parts, self, n.span);
    if (self === n) add(children, above(n), n);
    if (n.span.readElsewhere) read.add(self);
    for (const o of n.origins) {
      if (!hasRead(n, o)) continue;
      read.add(owner(o));
      pickups.add(self);
    }
  }

  const steps: JourneyStep[] = [];
  const unread: JourneyStep[] = [];
  const placed = new Set<Node>();
  /** A sent message and a service that read it: only its first reading was preceded by waiting. */
  const readers = new Set<string>();
  // A list instead of recursion: traces can be deeper than the call stack.
  const place = (root: Node) => {
    const todo: { node: Node; parent: JourneyStep | null; hidden: boolean }[] = [{ node: root, parent: null, hidden: false }];
    for (let next = todo.pop(); next; next = todo.pop()) {
      const { node, parent } = next;
      if (placed.has(node)) continue;
      placed.add(node);
      const step = toStep(node, parent, parts.get(node)!);
      const hidden = node.foreign || (next.hidden && !step.spans.some(isOwn));
      if (!hidden) {
        const reader = parent?.kind === "sent" && pickups.has(node) ? `${parent.id} ${step.service}` : null;
        if (parent && reader && !readers.has(reader)) steps.push(...waitBefore(step, parent));
        if (reader) readers.add(reader);
        steps.push(step);
        if (step.kind === "sent" && step.state === "ok" && !read.has(node)) unread.push(step);
      }
      for (const child of [...(children.get(node) ?? [])].reverse()) todo.push({ node: child, parent: hidden ? null : step, hidden });
    }
  };
  for (const root of (children.get(undefined) ?? []).sort((a, b) => Number(isOwn(b.span)) - Number(isOwn(a.span)))) place(root);
  // Spans that lead only to each other (a broken exporter, say) have no root to be reached from.
  for (const n of nodes) if (owner(n) === n) place(n);

  return [...collapse(steps), ...unread.map(nobodyYet)];
}

function toStep(n: Node, parent: JourneyStep | null, spans: Span[]): JourneyStep {
  // By its own span: a call that was answered may still be open on the caller's side.
  const running = n.span.inProgress === true;
  const failed = running ? [] : [n.span, ...spans].filter((s) => s.status === "error");
  const endMs = endOf(n.span);
  let startMs = n.span.startMs;
  // A worker polls long before there's a message; that time isn't this request's.
  const polls = /^(receive|poll)/i.test(n.read("messaging.operation.type", "messaging.operation", "rpc.method") ?? "");
  if (polls && parent?.kind === "sent" && parent.endMs !== null) startMs = Math.max(startMs, Math.min(parent.endMs, endMs));
  const { kind, text } = polls && n.kind === "picked-up" ? readFrom(n, parent, spans) : n;
  return {
    id: keyOf(n.span.traceId, n.span.spanId),
    parentId: parent?.id ?? null,
    depth: parent ? parent.depth + 1 : 0,
    kind,
    service: n.span.service,
    text,
    target: n.target,
    ai: n.ai,
    startMs,
    endMs: running ? null : endMs,
    state: running ? "running" : failed.length ? "error" : "ok",
    error: failed.map(errorOf).find(Boolean),
    count: 1,
    spans,
  };
}

/**
 * What reading from a queue came to, as far as the spans know. A count says it. Without one, an id or the trace of
 * whoever sent it proves a message, and anything else is left open: libraries have the same span for a message that
 * was handled, for an empty queue, or for either.
 */
function readFrom(n: Node, parent: JourneyStep | null, spans: Span[]): Pick<About, "kind" | "text"> {
  const counts = spans.map((s) => reader(s)("messaging.batch.message_count")).filter(Boolean);
  const isFromSender = parent && (parent.kind === "sent" || parent.service !== n.span.service);
  const hasMessage = counts.length ? counts.some((c) => Number(c) > 0) : isFromSender || spans.some((s) => s.links.length || reader(s)("messaging.message.id"));
  if (hasMessage) return n;
  const queue = n.target ? nameOf(n.target) : "a queue";
  return { kind: "called", text: counts.length ? `asked ${queue} for messages, got none` : `read from ${queue}` };
}

/** The time a message spent in its queue, if any. */
function waitBefore(step: JourneyStep, sent: JourneyStep): JourneyStep[] {
  const from = sent.endMs ?? step.startMs;
  if (!(step.startMs - from >= 1)) return [];
  const text = `waited ${duration(step.startMs - from)} in ${sent.target ? `"${sent.target.label}"` : "the queue"}`;
  return [{ ...waiting(sent), id: `${step.id}:wait`, text, endMs: step.startMs, state: "ok" }];
}

/** Only what was seen: a reader that sends no traces, or whose library leaves the message's out, reads it all the same. */
const nobodyYet = (sent: JourneyStep): JourneyStep => ({
  ...waiting(sent),
  id: `${sent.id}:unread`,
  text: "nobody seen picking it up yet",
  endMs: null,
  state: "running",
});

const waiting = (sent: JourneyStep) => ({
  parentId: sent.id,
  depth: sent.depth + 1,
  kind: "wait" as const,
  service: sent.service,
  target: sent.target,
  startMs: sent.endMs ?? sent.startMs,
  count: 1,
  spans: [],
});

/** Fewer than this many commands in a row are worth reading one by one. */
const RUN = 5;

/** Folds connecting into the command that needed it, and long runs of commands into one step with a count. */
function collapse(steps: JourneyStep[]): JourneyStep[] {
  const parents = new Set(steps.map((s) => s.parentId));
  const beside = (a: JourneyStep, b: JourneyStep) =>
    a.parentId === b.parentId && a.service === b.service && a.state === "ok" && !parents.has(a.id) && !!a.target && a.target.tech === b.target?.tech;
  const repeats = (a: JourneyStep, b: JourneyStep) =>
    beside(a, b) &&
    beside(b, a) &&
    a.target?.host === b.target?.host &&
    a.target?.port === b.target?.port &&
    (a.kind === "cache" || (a.kind === "database" && a.text === b.text));

  const commands: JourneyStep[] = [];
  let connecting: Span[] = [];
  steps.forEach((s, i) => {
    if (s.text.startsWith(CONNECTED) && i + 1 < steps.length && beside(s, steps[i + 1])) return void connecting.push(...s.spans);
    commands.push(connecting.length ? { ...s, spans: [...connecting, ...s.spans] } : s);
    connecting = [];
  });

  const out: JourneyStep[] = [];
  for (let start = 0, end = 0; start < commands.length; start = end) {
    for (end = start + 1; end < commands.length && repeats(commands[start], commands[end]);) end++;
    const run = commands.slice(start, end);
    if (run.length < RUN) out.push(...run);
    else
      out.push({
        ...run[0],
        text: run.every((s) => s.text === run[0].text) ? run[0].text : `ran commands in ${run[0].target?.label}`,
        endMs: run.reduce((max, s) => Math.max(max, s.endMs ?? max), run[0].startMs),
        count: run.length,
        spans: run.flatMap((s) => s.spans),
      });
  }
  return out;
}

/* ---------- How the work ended ---------- */

/**
 * The messages whose handling failed in the end or isn't over, each by the step of its last attempt. A failed step
 * alone doesn't say so: its worker may have coped with it, or tried the message again since. One that is "ok" is an
 * attempt that Celery is still to make again.
 */
export function failedWork(steps: JourneyStep[]): JourneyStep[] {
  const byId = new Map(steps.map((s) => [s.id, s]));
  /** The step that sent a message, by each of its spans. */
  const senders = new Map(steps.flatMap((s) => (s.kind === "sent" ? s.spans.map((x) => [keyOf(x.traceId, x.spanId), s.id] as const) : [])));
  /** The attempt during which a step happened. A step comes after the one it's under. */
  const during = new Map<string, JourneyStep>();
  for (const s of steps) {
    const attempt = s.kind === "picked-up" ? s : during.get(s.parentId ?? "");
    if (attempt) during.set(s.id, attempt);
  }

  const attempts = steps.filter((s) => s.kind === "picked-up" && !isPartOf(s, byId.get(s.parentId ?? "")));
  const messages = new Map(attempts.map((s) => [s, messagesRead(s, senders)]));
  const last = new Map<string, JourneyStep>();
  const sentAgain = new Set<JourneyStep>();
  const endOrNever = (s: JourneyStep) => s.endMs ?? Number.MAX_VALUE;
  for (const s of [...attempts].sort((a, b) => a.startMs - b.startMs || endOrNever(a) - endOrNever(b))) {
    for (const message of messages.get(s)!) last.set(message, s);
    const message = byId.get(s.parentId ?? "");
    const before = message?.kind === "sent" && during.get(message.id);
    if (before && isRetry(message, before, s)) sentAgain.add(before);
  }
  const isOpen = (s: JourneyStep) => s.state !== "ok" || isToBeRetried(s);
  return attempts.filter((s) => isOpen(s) && !sentAgain.has(s) && messages.get(s)!.some((message) => last.get(message) === s));
}

/** Whether `s` is something its service did in the middle of `p`. Then how `p` ended says whether it mattered. */
const isPartOf = (s: JourneyStep, p: JourneyStep | undefined) =>
  !!p && p.kind !== "sent" && p.service === s.service && (p.endMs === null || s.startMs < p.endMs);

/**
 * What tells the messages an attempt was about from others that its service read from the same queue. An id does, where
 * there is one: it stays the same when a message is delivered again, and when Celery sends it again. Else it's the
 * step that sent it.
 */
function messagesRead(s: JourneyStep, senders: Map<string, string>): string[] {
  const { links } = ownSpan(s);
  const id = messageId(s);
  const sent = [s.parentId ?? "", ...links.map((l) => keyOf(l.traceId, l.spanId))].flatMap((key) => senders.get(key) ?? []);
  // Every consumer group of a service gets the message, for work of its own.
  const group = reader(ownSpan(s))("messaging.consumer.group.name", "messaging.kafka.consumer.group") ?? "";
  return (id ? [id] : sent.length ? sent : [s.id]).map((message) => `${workOf(s)} ${withoutRetry(group)} ${message}`);
}

const ownSpan = (s: JourneyStep) => s.spans.find((x) => keyOf(x.traceId, x.spanId) === s.id)!;
const messageId = (s: JourneyStep) => reader(ownSpan(s))("messaging.message.id", "messaging.message_id", "bullmq.job.id");

/** Celery's word for an attempt that failed and will be made again. It doesn't mark that as an error. */
const isToBeRetried = (s: JourneyStep) => reader(ownSpan(s))("celery.state") === "RETRY";

/**
 * Whether a message sent during an attempt was there to try again, and `next` did. Celery sends the same one, to any
 * queue. Else the queue's name says so: in the same queue it may as well be other work, such as a task that hands on
 * another one, or an event about what was done.
 */
function isRetry(sent: JourneyStep, attempt: JourneyStep, next: JourneyStep): boolean {
  if (isToBeRetried(attempt) && messageId(sent) === messageId(attempt)) return true;
  return /retr(y|ies)/i.test(sent.target?.label ?? "") && workOf(sent) === workOf(attempt) && workOf(next) === workOf(attempt);
}

/**
 * The work a service does for a queue. A retry queue ("orders-retry-2") goes on with that of "orders". One for dead
 * letters doesn't: what is read there was given up.
 */
function workOf(s: JourneyStep): string {
  // RabbitMQ names the exchange, which can lead to several queues. A reader's span is called after its queue.
  const queue = (s.target?.tech === "rabbitmq" && /^(.+) process$/.exec(ownSpan(s).name)?.[1]) || (s.target?.label ?? s.text);
  return `${s.service} ${withoutRetry(queue)}`;
}

/** The name of a queue or a consumer group, the same for the one that tries again. */
function withoutRetry(name: string): string {
  const first = name.toLowerCase().replace(/retr(y|ies)([^a-z0-9]*\d+(ms|[smh])?(?![a-z0-9]))*/g, "");
  return first.replace(/[^\p{L}\p{N}]+/gu, "");
}
