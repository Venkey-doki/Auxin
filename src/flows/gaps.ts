/**
 * Where a request's trail ends although its work went on, and the lines that continue it. Which
 * libraries pass a trace on was measured with the real ones, see queues.test.ts.
 *
 * Only for a journey that is over. A gap says what is known: a step that may simply be the last one
 * is none, and neither is a message that may simply not have been read.
 */
import type { Span } from "../lib/api";
import { cacheCommand, QUEUES, type JourneyStep, type JourneyTarget } from "./journey";
import { reader } from "./spans";

export interface Gap {
  /** The step to show it under. */
  afterStepId: string;
  reason: "unread" | "redis-list" | "bullmq" | "sqs-node" | "no-otel";
  text: string;
  /** The lines to add, when they are known for the service's language. */
  snippet?: string;
}

/** What is known beyond the request's own spans. Services go by their name, as in `health`. */
export interface Known {
  /** Each service's kind: "node", "python". */
  kinds?: Record<string, string>;
  /** The services that `auxin run` started, in terminals of their own. */
  outside?: string[];
  /** Whether those terminals are on Windows. */
  isWindows?: boolean;
  /** The running services that a call to this target reaches, or that use this queue. */
  servicesAt?: (target: JourneyTarget) => string[];
  /** Spans that take an item from a Redis list, from traces of their own. */
  taken?: Span[];
}

type Found = Omit<Gap, "afterStepId">;
type Language = "node" | "python";

const endOf = (s: Span) => s.startMs + s.durationMs;
/** Whether one time in a span is certainly before another. Node starts its spans in whole milliseconds, so either can be 1 ms off. */
export const isBefore = (a: number, b: number) => a < b - 1;

/** `health` has what the Traces screen knows of each service (`traceHealth`). */
export function findGaps(
  steps: JourneyStep[],
  health: Record<string, string>,
  { kinds = {}, outside = [], isWindows = false, servicesAt = () => [], taken = [] }: Known = {},
): Gap[] {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const spans = steps.flatMap((s) => s.spans);
  const spanById = new Map(spans.map((s) => [`${s.traceId}:${s.spanId}`, s]));
  const parentOf = (s: Span) => spanById.get(`${s.traceId}:${s.parentSpanId}`);
  /** The spans that `s` is in. */
  const around = (s: Span) => {
    const outer = new Set<Span>();
    for (let up = parentOf(s); up && !outer.has(up); up = parentOf(up)) outer.add(up);
    return outer;
  };

  /** The library that made a span says more than the kind of a service that a Makefile starts. */
  const languageOf = (s: Span): Language | undefined =>
    s.scope?.startsWith("@opentelemetry/") ? "node" : s.scope?.startsWith("opentelemetry.") ? "python" : asLanguage(kinds[s.service]);

  /**
   * Whether work came of what `added` put in Redis. Its trace was passed on by hand, so the work hangs
   * under a span of the service that added it. A worker without a span of its own passes on the one it
   * was given, so what comes of that hangs under the same span as `added`. So does the rest of its own
   * job, which looks like the next job of a worker that reads both lists; what can't be told is no gap.
   */
  const isContinued = (added: Span, pops: Span[] = []) => {
    const outer = around(added);
    return spans.some((s) => {
      const parent = parentOf(s);
      if (!parent || s === added || isBefore(s.startMs, added.startMs)) return false;
      const isBeside = parent === parentOf(added);
      if (!isBeside && parent.service !== added.service) return false;
      // Called services got the trace another way, and so did the readers of a message. A producer span that the
      // service has around `added` isn't one.
      const isMessage = parent.kind === "producer" && !(parent.service === added.service && outer.has(parent));
      if (s.kind === "server" || (isMessage && (!isBeside || s.kind === "consumer"))) return false;
      if (s.service !== parent.service) return true;
      // One service can be its own worker. Its job hangs under a span that `added` is in too, unlike a call that a
      // library reports inside a span of its own, such as S3's.
      if (!outer.has(parent)) return false;
      // Work that outlasts the request may be such a job, or just work that the request doesn't wait for.
      return pops.length ? pops.some((t) => t.service === s.service) : isBefore(endOf(parent), endOf(s));
    });
  };

  /** The lines that add OpenTelemetry to a service, if there are any for its language. */
  const addOtel = (name: string) => {
    const language = asLanguage(kinds[name]);
    return language && (outside.includes(name) ? OTEL_OUTSIDE[language](isWindows ? setInPowerShell : setInShell) : OTEL[language]);
  };

  /** Whether a list is cut to its latest items, as a history is. */
  const isCut = (key: string | undefined) =>
    spans.some((s) => {
      const { command, key: cut } = cacheCommand(reader(s));
      return cut === key && /^LTRIM$/i.test(command ?? "");
    });

  function inList(push: Span): Found | undefined {
    const { command = "", key } = cacheCommand(reader(push));
    if (!/^[LR]PUSH$/i.test(command)) return;
    const pops = taken.filter((t) => hasTaken(t, push, key));
    if ((!pops.length && (!isQueueName(key) || isCut(key))) || isContinued(push, pops)) return;
    const [adds, handles] = [languageOf(push), languageOf(pops[0] ?? push)];
    const list = key ? `The Redis list ${JSON.stringify(key)}` : "A Redis list";
    return {
      reason: "redis-list",
      text: pops.length
        ? `${list} carries no trace, so what a worker does with this item isn't shown.`
        : `${list} carries no trace. If a worker takes this item, its work shows only when your code passes the trace on.`,
      snippet: adds && handles && `${ADD[adds](methodOf(command, push), key ?? "jobs")}\n\n${HANDLE[handles]}`,
    };
  }

  function inBullmq(add: Span): Found | undefined {
    const queue = BULLMQ_ADD.exec(reader(add)("db.query.text", "db.statement") ?? "")?.[2];
    if (!queue || isContinued(add)) return;
    return {
      reason: "bullmq",
      text: `BullMQ passes the trace on only with its telemetry option, so what the worker of ${JSON.stringify(queue)} does isn't shown.`,
      snippet: BULLMQ(["Queue", "Worker"], queue),
    };
  }

  function afterReceiving(step: JourneyStep): Found | undefined {
    const receive = step.spans.find((s) => s.kind === "consumer");
    if (step.kind !== "picked-up" || step.target?.tech !== "sqs" || !receive || languageOf(receive) !== "node") return;
    // Other libraries have a span for the work itself, "process".
    if (reader(receive)("messaging.operation.type", "messaging.operation") !== "receive") return;
    // How the message was sent is the sender's part, also when a service reads its own messages.
    const others = [...step.spans, ...(byId.get(step.parentId ?? "")?.spans ?? [])];
    const isShown = spans.some(
      (s) => s.service === step.service && !others.includes(s) && (s.traceId === receive.traceId || receive.links.some((l) => l.spanId === s.parentSpanId)),
    );
    if (isShown) return;
    return {
      reason: "sqs-node",
      text: "In Node, OpenTelemetry ties only the receiving of an SQS message to the request, so the work that follows isn't shown.",
      snippet: SQS,
    };
  }

  function unread(step: JourneyStep): Found | undefined {
    const sent = byId.get(step.parentId ?? "");
    if (step.kind !== "wait" || step.state !== "running" || !sent?.target) return;
    const { tech } = sent.target;
    const isBy = (library: string) => sent.spans.some((s) => s.scope?.startsWith(`opentelemetry.instrumentation.${library}`));
    if (tech === "sqs" && isBy("botocore") && !isBy("boto3sqs"))
      return {
        reason: "unread",
        text: "This message was sent without the trace, so Auxin can't see who picks it up.",
        snippet: "pip install opentelemetry-instrumentation-boto3sqs",
      };
    const silent = servicesAt(sent.target).filter((name) => ["none", "off", "elsewhere"].includes(health[name]));
    // The Queue has the option, or its message wouldn't be here.
    if (!silent.length && tech === "bullmq")
      return {
        reason: "bullmq",
        text: "Auxin sees who takes a BullMQ job only if the Worker has the telemetry option too. One without it may have taken this.",
        snippet: BULLMQ(["Worker"], sent.target.label),
      };
    if (!silent.length) return;
    const [use, send, one] = silent.length > 1 ? ["use", "send", "one of them"] : ["uses", "sends", "it"];
    return {
      reason: "unread",
      text: `${listed(silent)} ${use} ${QUEUES[tech] ?? "this queue"} too and ${send} no traces to Auxin. If ${one} picked this up, that isn't shown.`,
      snippet: silent.length === 1 && health[silent[0]] === "none" ? addOtel(silent[0]) : undefined,
    };
  }

  function unseen(step: JourneyStep): Found | undefined {
    // Without a status it may never have reached the service.
    const isAnswered = step.spans.some((s) => reader(s)("http.response.status_code", "http.status_code"));
    if (step.kind !== "called" || step.target?.kind !== "external" || !isAnswered) return;
    const name = servicesAt(step.target)[0];
    const why = WHY[health[name]]?.(name);
    if (!why) return;
    const snippet = health[name] === "none" ? addOtel(name) : undefined;
    let hint = "";
    if (health[name] === "off" || health[name] === "elsewhere") hint = " The switch is in the service's settings.";
    else if (health[name] === "none" && !snippet) hint = " If it has an SDK, turn on the switch in its settings.";
    return { reason: "no-otel", text: `${why}, so what it did here isn't shown.${hint}`, snippet };
  }

  const gaps = new Map<string, Gap>();
  for (const step of steps) {
    // Many commands can be one step.
    const inRedis = step.kind === "cache" ? step.spans.map((s) => inList(s) ?? inBullmq(s)) : [];
    for (const gap of [...inRedis, afterReceiving(step), unread(step), unseen(step)]) {
      const once = `${gap?.text}\n${gap?.snippet}`;
      if (gap && !gaps.has(once)) gaps.set(once, { afterStepId: step.id, ...gap });
    }
  }
  return [...gaps.values()];
}

/* ---------- Telling queues from other uses of Redis ---------- */

/** "jobs", "emails:queue". Not "user:42:tasks": a queue isn't one of many. */
const isQueueName = (key = "") => /queue|(^|[^a-z])(jobs|tasks)$/i.test(key) && !/\d/.test(key) && !OVER.test(key.replace(/([a-z])([A-Z])/g, "$1-$2"));

/** Words for a list of what is over, such as "completed-jobs". Nobody takes items from that. */
const OVER =
  /(^|[^a-z])(completed|done|finished|succeeded|failed|failures|errors|dead|cancell?ed|expired|processed|archived|history|recent|latest|last|past|old|logs?)([^a-z]|$)/i;

/** Root spans of a worker that takes an item, by the names that libraries give them: "BRPOP", "redis-BRPOP". */
export const TAKES = /(^|-)(B?[LR]POP|B?LMPOP|B?LMOVE|B?RPOPLPUSH)$/i;

/** Whether `pop` took the item that `push` added. */
function hasTaken(pop: Span, push: Span, key: string | undefined): boolean {
  const [taking, adding] = [reader(pop), reader(push)];
  const port = (read: typeof taking) => read("server.port", "net.peer.port") ?? "6379";
  const { command = "", key: from } = cacheCommand(taking);
  if (!TAKES.test(command) || port(taking) !== port(adding) || isBefore(endOf(pop), push.startMs)) return false;
  if (key && from) return key === from;
  // Python's library hides keys. But a worker that waits for an item gets it the moment it's added.
  return /^B/i.test(command) && endOf(pop) <= endOf(push) + 5;
}

/** The keys of every BullMQ script that adds a job have the queue's settings and then its job counter among them. */
const BULLMQ_ADD = /(\S+):([^\s:]+):meta \1:\2:id(?!\S)/;

/** "a", "a and b", "a, b and c" */
const listed = (names: string[]) => names.join(", ").replace(/, (?!.*, )/, " and ");

/* ---------- Lines to add ---------- */

const asLanguage = (kind: string | undefined) => (kind === "node" || kind === "python" ? kind : undefined);

/** "LPUSH" as the library that sent it calls it. */
function methodOf(command: string, { scope }: Span): string {
  const name = command.toLowerCase();
  return scope === "@opentelemetry/instrumentation-redis" ? `${name[0]}Push` : name;
}

const ADD: Record<Language, (method: string, key: string) => string> = {
  node: (method, key) => `// where the job is added
import { context, propagation } from "@opentelemetry/api";
const trace = {};
propagation.inject(context.active(), trace);
await redis.${method}(${JSON.stringify(key)}, JSON.stringify({ ...job, trace }));`,
  python: (method, key) => `# where the job is added
from opentelemetry import propagate
trace = {}
propagate.inject(trace)
redis.${method}(${JSON.stringify(key)}, json.dumps({**job, "trace": trace}))`,
};

const HANDLE: Record<Language, string> = {
  node: `// where it is handled
import { context, propagation } from "@opentelemetry/api";
await context.with(propagation.extract(context.active(), job.trace), () => handle(job));`,
  python: `# where it is handled
from opentelemetry import context, propagate
token = context.attach(propagate.extract(job.get("trace", {})))
try:
    handle(job)
finally:
    context.detach(token)`,
};

const BULLMQ = (missingOn: ("Queue" | "Worker")[], queue: string) => `// npm install bullmq-otel
import { BullMQOtel } from "bullmq-otel";
const telemetry = new BullMQOtel();
${missingOn.map((what) => `new ${what}(${JSON.stringify(queue)}, ${what === "Worker" ? "handleJob, " : ""}{ connection, telemetry });`).join("\n")}`;

const SQS = `// for each message
import { context, propagation } from "@opentelemetry/api";
const trace = { traceparent: message.MessageAttributes?.traceparent?.StringValue };
await context.with(propagation.extract(context.active(), trace), () => handleMessage(message));`;

/** Without it Auxin goes on as before: it looks for OpenTelemetry only when it scans the folder, and only in files such as requirements.txt. */
const SWITCH = `# and turn on "Send OpenTelemetry traces to Auxin", then start it again`;

/**
 * In Node, ES modules need the loader hook: without it a server on `node:http` sends nothing. It isn't for every
 * service, since `tsx` then loses the spans of a CommonJS one. pnpm finds it only if its package is installed by name.
 *
 * `register` handles SIGTERM without ending the program, so Stop would have to kill it after 5 s. It needs a moment
 * to send the last spans, which are lost when the program exits at once.
 */
const OTEL: Record<Language, string> = {
  node: `npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node @opentelemetry/instrumentation
# then, in its settings in Auxin, add this variable
NODE_OPTIONS=--require @opentelemetry/auto-instrumentations-node/register
# with "type": "module" in package.json, or .mjs files, also put this at its end, after a space
--experimental-loader=@opentelemetry/instrumentation/hook.mjs
# also add this line to its code, or Stop takes 5 s. Leave it out if the code already exits on SIGTERM
process.once("SIGTERM", () => setTimeout(process.exit, 1000));
${SWITCH}`,
  python: `pip install opentelemetry-distro opentelemetry-exporter-otlp-proto-http
opentelemetry-bootstrap -a install
# then, in its settings in Auxin, put this before its start command
opentelemetry-instrument
# add this variable, or its log loses the lines of Flask and Celery
OTEL_PYTHON_DISABLED_INSTRUMENTATIONS=logging
${SWITCH}`,
};

const setInShell = (name: string, value: string) => `export ${name}="${value}"`;
/** Windows opens a terminal with PowerShell. It has no `export`, and cmd doesn't understand this line. */
const setInPowerShell = (name: string, value: string) => `$env:${name} = "${value}" # in PowerShell`;

/**
 * The same for a service that `auxin run` started: of its settings in Auxin it gets only where to send traces.
 * No comment has an apostrophe: zsh runs a pasted comment as a command, and would wait for the closing quote.
 */
const OTEL_OUTSIDE: Record<Language, (set: typeof setInShell) => string> = {
  node: (set) => `npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node @opentelemetry/instrumentation
# in its settings in Auxin, turn on "Send OpenTelemetry traces to Auxin"
# then, in its terminal, set this variable and start it again with auxin run
${set("NODE_OPTIONS", "--require @opentelemetry/auto-instrumentations-node/register")}
# with "type": "module" in package.json, or .mjs files, also put this inside the quotes, after a space
--experimental-loader=@opentelemetry/instrumentation/hook.mjs`,
  python: (set) => `pip install opentelemetry-distro opentelemetry-exporter-otlp-proto-http
opentelemetry-bootstrap -a install
# in its settings in Auxin, turn on "Send OpenTelemetry traces to Auxin"
# then, in its terminal, set this variable, or its output loses the lines of Flask and Celery
${set("OTEL_PYTHON_DISABLED_INSTRUMENTATIONS", "logging")}
# and start it again with this before its own command
auxin run -- opentelemetry-instrument`,
};

/** Why a service's part isn't shown, by its health. None for one whose traces do come. */
const WHY: Record<string, (name: string) => string> = {
  none: (name) => `Auxin found no OpenTelemetry in ${name}`,
  off: (name) => `${name}'s traces are turned off in Auxin`,
  elsewhere: (name) => `${name} sends its traces somewhere else`,
  "set-up": (name) => `No traces from ${name} have reached Auxin yet`,
};
