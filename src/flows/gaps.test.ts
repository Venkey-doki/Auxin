import { describe, expect, it } from "vitest";
import job from "../../fixtures/otel/job.js?raw";
import type { Span } from "../lib/api";
import { findGaps, type Gap, type Known } from "./gaps";
import { buildJourney, type JourneyStep } from "./journey";

/* What the real libraries sent, see queues.test.ts. */
const files = import.meta.glob<Span[]>("./fixtures/queues/*.json", { eager: true, import: "default" });
const recorded = (name: string) => files[`./fixtures/queues/${name}.json`];
const journeyOf = (spans: Span[]) => buildJourney(spans, [spans.find((s) => s.kind === "server")!.traceId]);
/** The gaps of a recorded request, each with the text of the step it's shown under. */
function gapsIn(name: string, health: Record<string, string> = {}, known: Known = {}) {
  const steps = journeyOf(recorded(name));
  return findGaps(steps, health, known).map((gap) => ({ ...gap, under: textOf(steps, gap) }));
}
const textOf = (steps: JourneyStep[], gap: Gap) => steps.find((s) => s.id === gap.afterStepId)?.text;

const T1 = "a".repeat(32);
let ids = 0;
const span = (p: Partial<Omit<Span, "attributes">> & { attributes?: Record<string, string> }): Span => ({
  traceId: T1,
  spanId: String(++ids).padStart(16, "0"),
  parentSpanId: null,
  name: "",
  kind: "client",
  service: "api",
  startMs: 1000,
  durationMs: 5,
  status: "unset",
  statusMessage: null,
  links: [],
  events: [],
  ...p,
  attributes: Object.entries(p.attributes ?? {}),
});
const command = (text: string, p: Partial<Span> = {}) =>
  span({
    name: text.split(" ")[0],
    scope: "@opentelemetry/instrumentation-ioredis",
    ...p,
    attributes: { "db.system.name": "redis", "db.query.text": text, "server.port": "6379" },
  });
const gapsOf = (spans: Span[], health = {}, known: Known = {}) => findGaps(buildJourney(spans, [T1]), health, known);

describe("a journey that is complete has no gaps", () => {
  it.each([
    "rabbitmq",
    "kafka",
    "kafka-batch",
    "celery-redis",
    "celery-rabbitmq",
    "python-sqs",
    "bullmq-otel",
    "bullmq-otel-retried",
    "bullmq-otel-failed",
    "redis-list-continued",
    "redis-list-chain",
    "python-redis-list-continued",
    "sqs-continued",
  ])("%s", (name) => {
    // Another service at the same queue doesn't matter once the message was read.
    const known = { kinds: { api: "node", worker: "node" }, taken: recorded("list-readers"), servicesAt: () => ["worker", "audit"] };
    expect(gapsIn(name, { api: "receiving", worker: "receiving", audit: "none" }, known)).toEqual([]);
  });
});

describe("Redis lists", () => {
  it("a list whose name says it's a queue", () => {
    const [gap, ...more] = gapsIn("redis-list");
    expect(more).toEqual([]);
    expect(gap).toMatchObject({ reason: "redis-list", under: "added an item to jobs in redis" });
    // The name is a hint, and the lines may be there already without any work to show for it.
    expect(gap.text).toBe('The Redis list "jobs" carries no trace. If a worker takes this item, its work shows only when your code passes the trace on.');
    expect(gap.snippet).toBe(
      `// where the job is added
import { context, propagation } from "@opentelemetry/api";
const trace = {};
propagation.inject(context.active(), trace);
await redis.lpush("jobs", JSON.stringify({ ...job, trace }));

// where it is handled
import { context, propagation } from "@opentelemetry/api";
await context.with(propagation.extract(context.active(), job.trace), () => handle(job));`,
    );
  });

  it("a list that a worker was seen taking the item from, although its name isn't known", () => {
    expect(gapsIn("python-redis-list")).toEqual([]);
    const [gap, ...more] = gapsIn("python-redis-list", {}, { taken: recorded("list-readers") });
    expect(more).toEqual([]);
    expect(gap).toMatchObject({ reason: "redis-list", text: "A Redis list carries no trace, so what a worker does with this item isn't shown." });
    expect(gap.snippet).toBe(
      `# where the job is added
from opentelemetry import propagate
trace = {}
propagate.inject(trace)
redis.lpush("jobs", json.dumps({**job, "trace": trace}))

# where it is handled
from opentelemetry import context, propagate
token = context.attach(propagate.extract(job.get("trace", {})))
try:
    handle(job)
finally:
    context.detach(token)`,
    );
  });

  it("keeps the command and the list, in the words of the library", () => {
    expect(gapsIn("redis-list-node-redis")[0].snippet).toContain('await redis.lPush("node-redis-jobs", ');
    expect(gapsOf([command("rpush email-queue [1 other arguments]")])[0].snippet).toContain('await redis.rpush("email-queue", ');
  });

  it("names each list, because many commands can be one step", () => {
    const commands = ["SET a", "LPUSH invoice-jobs", "LPUSH mail-jobs", "LPUSH mail-jobs", "DEL a", "EXPIRE a"].map((c) => command(`${c} [1 other arguments]`));
    const steps = buildJourney(commands, [T1]);
    expect(steps.map((s) => s.count)).toEqual([6]);
    const gaps = findGaps(steps, {});
    expect(gaps.map((g) => /list (\S+) carries/.exec(g.text)?.[1])).toEqual(['"invoice-jobs"', '"mail-jobs"']);
  });

  it("gives each side the lines of its own language", () => {
    const push = command("LPUSH jobs [1 other arguments]");
    const pop = command("BRPOP ? ?", {
      service: "mailer",
      startMs: 10,
      durationMs: 993,
      scope: "opentelemetry.instrumentation.redis",
      traceId: "b".repeat(32),
    });
    const { snippet } = gapsOf([push], {}, { taken: [pop] })[0];
    expect(snippet).toContain("propagation.inject(context.active(), trace);");
    expect(snippet).toContain("token = context.attach(");
    expect(snippet).not.toContain("propagation.extract");
  });

  it("a list that isn't known to be a queue is left alone", () => {
    const pushes = ["recent:views", "user:42:tasks", "job:42:logs", "queue:42", "?"].map((key) => command(`LPUSH ${key} [1 other arguments]`));
    for (const push of pushes) expect(gapsOf([push])).toEqual([]);
    const pop = (text: string, p: Partial<Span>) => command(text, { service: "worker", traceId: "b".repeat(32), startMs: 500, durationMs: 502, ...p });
    // Another list, taken earlier or later, or on another server.
    expect(gapsOf([pushes[0]], {}, { taken: [pop("BRPOP orders 0", {})] })).toEqual([]);
    expect(gapsOf([pushes[4]], {}, { taken: [pop("BRPOP ? ?", { durationMs: 400 })] })).toEqual([]);
    expect(gapsOf([pushes[4]], {}, { taken: [pop("BRPOP ? ?", { durationMs: 900 })] })).toEqual([]);
    expect(gapsOf([pushes[4]], {}, { taken: [pop("LPOP ?", {})] })).toEqual([]);
    const elsewhere = {
      ...pop("BRPOP ? ?", {}),
      attributes: [
        ["db.system.name", "redis"],
        ["db.query.text", "BRPOP ? ?"],
        ["server.port", "6380"],
      ],
    };
    expect(gapsOf([pushes[4]], {}, { taken: [elsewhere as Span] })).toEqual([]);
    // Taking from it is what tells.
    expect(gapsOf([pushes[0]], {}, { taken: [pop("BLPOP recent:views 0", {})] })).toHaveLength(1);
    expect(gapsOf([pushes[4]], {}, { taken: [pop("BRPOP ? ?", {})] })).toHaveLength(1);
  });

  it.each(["completed-jobs", "failed_jobs", "recent-jobs", "recent:tasks", "FAILED:JOBS", "emails:queue:done", "jobQueueHistory", "failedQueue"])(
    "%s has what is over, so no worker takes from it",
    (key) => expect(gapsOf([command(`LPUSH ${key} [1 other arguments]`)])).toEqual([]),
  );

  it.each(["golden-jobs", "login-jobs", "elastic:tasks", "emailQueue", "folder_queue", "archive-jobs"])("%s may well be a queue", (key) =>
    expect(gapsOf([command(`LPUSH ${key} [1 other arguments]`)])).toHaveLength(1),
  );

  it("a list that is cut to its latest items is a history, whatever its name", () => {
    const push = command("LPUSH mail-jobs [1 other arguments]");
    const trim = (key: string) => command(`LTRIM ${key} 0 99`, { startMs: 1010 });
    expect(gapsOf([push, trim("mail-jobs")])).toEqual([]);
    expect(gapsOf([push, trim("views")])).toHaveLength(1);
    // A queue can be cut too. Taking from it is what tells.
    const pop = command("BRPOP mail-jobs 0", { service: "worker", traceId: "b".repeat(32), startMs: 500, durationMs: 502 });
    expect(gapsOf([push, trim("mail-jobs")], {}, { taken: [pop] })).toHaveLength(1);
  });

  describe("a chain of lists, where each worker hands on the trace it was given", () => {
    const chain = recorded("redis-list-chain");
    const added = (list: string) => chain.find((s) => s.attributes.some(([, v]) => v.startsWith(`lpush ${list} `)))!;

    it("ends where the next worker isn't seen", () => {
      const steps = journeyOf(chain.filter((s) => s.service !== "mailer"));
      const [gap, ...more] = findGaps(steps, {});
      expect(more).toEqual([]);
      expect(textOf(steps, gap)).toBe("added an item to mail-jobs in redis");
    });

    it("may be the work of one worker that reads both lists", () => {
      expect(findGaps(journeyOf(chain.map((s) => (s.service === "mailer" ? { ...s, service: "worker" } : s))), {})).toEqual([]);
    });

    it("isn't continued by what the first service does meanwhile", () => {
      const own = { ...added("resize-jobs"), spanId: "own", startMs: added("mail-jobs").startMs, durationMs: 0 };
      const server = chain.find((s) => s.kind === "server")!;
      const slow = chain.map((s) => (s === server ? { ...s, durationMs: 1000 } : s)).filter((s) => s.service !== "mailer");
      own.attributes = own.attributes.map(([k, v]) => [k, v.startsWith("lpush") ? "set cached yes" : v]);
      expect(findGaps(journeyOf([...slow, own]), {})).toHaveLength(1);
    });

    it("goes on from an SQS message whose trace was restored by hand", () => {
      // There the message is the parent of all that follows.
      const sqs = recorded("sqs-continued");
      const work = sqs.find((s) => s.service === "worker" && s.name === "set")!;
      const push = { ...work, spanId: "push", attributes: added("mail-jobs").attributes, startMs: work.startMs + 2 };
      const next = { ...work, spanId: "next", service: "mailer", startMs: work.startMs + 9 };
      expect(findGaps(journeyOf([...sqs, push]), {})).toMatchObject([{ reason: "redis-list" }]);
      expect(findGaps(journeyOf([...sqs, push, next]), {})).toEqual([]);
      // A second reader of the same message got the trace from the message.
      expect(findGaps(journeyOf([...sqs, push, { ...next, kind: "consumer" }]), {})).toMatchObject([{ reason: "redis-list" }]);
    });
  });

  describe("a service that is its own worker", () => {
    // Python's library hides the key, so here the list says that it's a queue.
    const { attributes } = command("LPUSH jobs [1 other arguments]");
    const spans = recorded("python-redis-list-continued").map((s) => ({
      ...s,
      service: "api",
      ...(s.name === "LPUSH" && { attributes }),
      ...(s.name === "SET" && { durationMs: 10 }),
    }));
    const named = (name: string) => spans.find((s) => s.name === name)!;
    const answeredAt = (ms: number) => journeyOf(spans.map((s) => (s.kind === "server" ? { ...s, durationMs: ms - s.startMs } : s)));

    it("has work that outlasts the request, although it began before the answer", () => {
      expect(findGaps(answeredAt(named("SET").startMs + 5), {})).toEqual([]);
    });

    it("may be done before the answer, so when it was seen taking the item its later work can be that", () => {
      const slow = answeredAt(named("SET").startMs + 500);
      const pop = (service: string) => command("BRPOP jobs 0", { service, traceId: "b".repeat(32), startMs: named("LPUSH").startMs - 100, durationMs: 120 });
      expect(findGaps(slow, {}, { taken: [pop("api")] })).toEqual([]);
      // When another one took it, that is the request's own work.
      expect(findGaps(slow, {}, { taken: [pop("worker")] })).toHaveLength(1);
      expect(findGaps(slow, {})).toHaveLength(1);
      // Also when the request didn't wait for it.
      const quick = answeredAt(named("SET").startMs + 5);
      expect(findGaps(quick, {}, { taken: [pop("worker")] })).toHaveLength(1);
      expect(findGaps(quick, {}, { taken: [pop("api")] })).toEqual([]);
    });

    it("isn't seen in a command the request waited for, although Node's clock can make that seem to end later", () => {
      // As Node measured it: starts in whole milliseconds, durations exact.
      const request = span({ spanId: "http", kind: "server", startMs: 1000, durationMs: 2.45, attributes: { "http.request.method": "POST" } });
      const push = command("LPUSH jobs [1 other arguments]", { parentSpanId: "http", startMs: 1001, durationMs: 1.24 });
      const cached = command("SET cache x", { parentSpanId: "http", startMs: 1002, durationMs: 0.81 });
      expect(gapsOf([request, push, cached])).toHaveLength(1);
    });
  });

  it("is taken by a worker in Node, whose clock can make that seem to come before the item was added", () => {
    // As measured: Python's times have fractions, Node starts its spans in whole milliseconds.
    const request = span({ spanId: "http", kind: "server", startMs: 1055.9, durationMs: 2.1, attributes: { "http.request.method": "POST" } });
    const push = command("LPUSH ? ?", { parentSpanId: "http", startMs: 1057.126, durationMs: 0.4, scope: "opentelemetry.instrumentation.redis" });
    const pop = command("BRPOP jobs 0", { service: "worker", traceId: "b".repeat(32), startMs: 900, durationMs: 156.8 });
    const work = command("SET done:42 ?", { service: "worker", parentSpanId: "http", startMs: 1057, durationMs: 0.6 });
    expect(gapsOf([request, push], {}, { taken: [pop] })).toHaveLength(1);
    expect(gapsOf([request, push, work], {}, { taken: [pop] })).toEqual([]);
    // More than its clock explains is another item, and earlier work.
    expect(gapsOf([request, push], {}, { taken: [{ ...pop, durationMs: 155 }] })).toEqual([]);
    expect(gapsOf([request, push, { ...work, startMs: 1056 }], {}, { taken: [pop] })).toHaveLength(1);
  });

  describe("inside a producer span of the service's own", () => {
    // Its kind says so, but nothing says that it is a message.
    const request = span({ spanId: "http", kind: "server", durationMs: 50, attributes: { "http.request.method": "POST" } });
    const wrapper = span({ spanId: "send", parentSpanId: "http", kind: "producer", name: "send jobs", startMs: 1001, durationMs: 4 });
    const push = command("LPUSH jobs [1 other arguments]", { parentSpanId: "send", startMs: 1002, durationMs: 2 });
    const process = span({ parentSpanId: "send", kind: "consumer", name: "process jobs", service: "worker", startMs: 1005, durationMs: 9 });
    const work = command("SET done:42 yes", { service: "worker", parentSpanId: process.spanId, startMs: 1006 });

    it("goes on in the worker's consumer span, which was given that trace", () => {
      expect(gapsOf([request, wrapper, push])).toHaveLength(1);
      expect(gapsOf([request, wrapper, push, process, work])).toEqual([]);
      // Also with one more span around the item.
      const inner = span({ spanId: "inner", parentSpanId: "send", kind: "internal", name: "lpush", startMs: 1001 });
      expect(gapsOf([request, wrapper, inner, { ...push, parentSpanId: "inner" }, process, work])).toEqual([]);
    });

    it("doesn't go on in the reader of another message", () => {
      const other = span({ ...wrapper, spanId: "other", name: "send mail", attributes: {} });
      expect(gapsOf([request, wrapper, push, other, { ...process, parentSpanId: "other" }, work])).toHaveLength(1);
    });
  });

  it("isn't continued by a call that a library reports inside a span of its own", () => {
    // As Node measured it: S3's span ends once it has the headers, and its request once the body was read.
    const request = span({ spanId: "http", kind: "server", startMs: 1000, durationMs: 48.5, attributes: { "http.request.method": "POST" } });
    const push = command("LPUSH jobs [1 other arguments]", { parentSpanId: "http", startMs: 1000, durationMs: 2.28 });
    const s3 = span({ spanId: "s3", parentSpanId: "http", name: "S3.GetObject", startMs: 1003, durationMs: 2.84, attributes: { "rpc.system": "aws-api" } });
    const get = span({ parentSpanId: "s3", name: "GET", startMs: 1004, durationMs: 42.71, attributes: { "http.request.method": "GET" } });
    expect(gapsOf([request, push, s3, get])).toHaveLength(1);
  });

  it("isn't continued by work that came by another queue", () => {
    const request = span({ spanId: "http", kind: "server", durationMs: 50, attributes: { "http.request.method": "POST", "http.route": "/jobs" } });
    const push = command("LPUSH jobs [1 other arguments]", { parentSpanId: "http", startMs: 1001 });
    // A service that was called has a list of its own, with the lines.
    const call = span({ spanId: "call", parentSpanId: "http", startMs: 1010, attributes: { "http.request.method": "POST", "server.address": "billing" } });
    const billing = span({
      spanId: "billing",
      parentSpanId: "call",
      kind: "server",
      service: "billing",
      startMs: 1011,
      attributes: { "http.request.method": "POST" },
    });
    const theirs = command("LPUSH invoice-jobs [1 other arguments]", { service: "billing", parentSpanId: "billing", startMs: 1012 });
    const work = command("SET done yes", { service: "mailer", parentSpanId: "billing", startMs: 1030 });
    const steps = buildJourney([request, push, call, billing, theirs, work], [T1]);
    expect(findGaps(steps, {}).map((gap) => textOf(steps, gap))).toEqual(["added an item to jobs in redis"]);

    // The trace was taken from an SQS message by hand, so the work hangs under the span that sent it.
    const sqs = recorded("sqs-continued");
    const server = sqs.find((s) => s.kind === "server")!;
    const beside = { ...push, traceId: server.traceId, parentSpanId: server.spanId, startMs: server.startMs };
    const both = journeyOf([...sqs, beside]);
    expect(findGaps(both, {}).map((gap) => textOf(both, gap))).toEqual(["added an item to jobs in redis"]);
  });

  it("reading a list, or work of the same service that goes on after it, isn't a gap or the end of one", () => {
    expect(gapsOf([command("LRANGE jobs 0 -1")])).toEqual([]);
    const request = span({ spanId: "http", kind: "server", durationMs: 50, attributes: { "http.request.method": "POST", "http.route": "/jobs" } });
    const push = command("LPUSH jobs [1 other arguments]", { parentSpanId: "http", startMs: 1010 });
    const later = (p: Partial<Span>) => command("SET done yes", { parentSpanId: "http", startMs: 1020, ...p });
    expect(gapsOf([request, push, later({})])).toHaveLength(1);
    // One service can be its own worker. Work with this request as its parent, long after the answer, came by the list.
    expect(gapsOf([request, push, later({ startMs: 1100 })])).toEqual([]);
    expect(gapsOf([request, push, later({ service: "worker" })])).toEqual([]);
    // Work from before the item was added came of something else.
    expect(gapsOf([request, push, later({ service: "worker", startMs: 1002 })])).toHaveLength(1);
    // So did the work of a queue's reader, and a service that was called got its trace from the call.
    const sent = span({ spanId: "sent", parentSpanId: "http", kind: "producer", startMs: 1012, attributes: { "messaging.system": "rabbitmq" } });
    const read = span({ parentSpanId: "sent", kind: "consumer", service: "worker", startMs: 1030, attributes: { "messaging.system": "rabbitmq" } });
    expect(gapsOf([request, push, sent, read])).toHaveLength(1);
    const call = span({ spanId: "call", parentSpanId: "http", startMs: 1020, attributes: { "http.request.method": "GET", "server.address": "billing" } });
    const answer = span({ kind: "server", service: "billing", parentSpanId: "call", startMs: 1021, attributes: { "http.request.method": "GET" } });
    expect(gapsOf([request, push, call, answer])).toHaveLength(1);
  });

  it("an item added inside a span of the service's own goes on under the request that the trace was taken from", () => {
    const request = span({ spanId: "http", kind: "server", durationMs: 50, attributes: { "http.request.method": "POST", "http.route": "/jobs" } });
    const own = span({ spanId: "own", parentSpanId: "http", kind: "internal", name: "enqueue", startMs: 1005 });
    const push = command("LPUSH jobs [1 other arguments]", { parentSpanId: "own", startMs: 1006 });
    expect(gapsOf([request, own, push])).toHaveLength(1);
    expect(gapsOf([request, own, push, command("SET done yes", { service: "worker", parentSpanId: "http", startMs: 1020 })])).toEqual([]);
    // Also when the service is its own worker: this outlasts the request.
    expect(gapsOf([request, own, push, command("SET done yes", { parentSpanId: "http", startMs: 1048 })])).toEqual([]);
  });

  it("many items for one list are one gap, under the first", () => {
    const pushes = Array.from({ length: 8 }, (_, i) => command("LPUSH jobs [1 other arguments]", { startMs: 1000 + i }));
    const query = span({ startMs: 1100, attributes: { "db.system.name": "postgresql", "db.query.text": "SELECT 1" } });
    const gaps = gapsOf([...pushes, query, command("LPUSH jobs [1 other arguments]", { startMs: 1200 })]);
    expect(gaps.map((g) => g.afterStepId)).toEqual([`${T1}:${pushes[0].spanId}`]);
  });

  it("has no lines for a language it doesn't know", () => {
    const push = command("RPUSH jobs payload", { scope: "github.com/redis/go-redis/extra/redisotel" });
    expect(gapsOf([push])).toMatchObject([{ reason: "redis-list", snippet: undefined }]);
    // A span that is still open has no scope, so the service's kind has to say it.
    expect(gapsOf([{ ...push, scope: undefined }], {}, { kinds: { api: "python" } })[0].snippet).toContain("propagate.inject(trace)");
  });
});

describe("BullMQ without its telemetry option", () => {
  it("is known by the keys of the command that adds a job", () => {
    const [gap, ...more] = gapsIn("bullmq");
    expect(more).toEqual([]);
    expect(gap).toMatchObject({ reason: "bullmq", under: "used redis (EVALSHA)" });
    expect(gap.text).toBe('BullMQ passes the trace on only with its telemetry option, so what the worker of "emails" does isn\'t shown.');
    expect(gap.snippet).toBe(
      `// npm install bullmq-otel
import { BullMQOtel } from "bullmq-otel";
const telemetry = new BullMQOtel();
new Queue("emails", { connection, telemetry });
new Worker("emails", handleJob, { connection, telemetry });`,
    );
  });

  it("other scripts are no job", () => {
    expect(gapsOf([command("EVALSHA 1f2e3d 2 bull:emails:meta bull:emails:wait")])).toEqual([]);
    expect(gapsOf([command("EVALSHA 1f2e3d 1 rate:limit")])).toEqual([]);
  });

  it("a trace the application passes on by itself is no gap either", () => {
    const [request, add] = recorded("bullmq");
    const work = { ...command("SET done yes", { service: "worker", startMs: add.startMs + 50 }), traceId: request.traceId, parentSpanId: request.spanId };
    expect(findGaps(journeyOf([request, add, work]), {})).toEqual([]);
  });
});

describe("SQS in Node", () => {
  it("the trail ends where the message was received", () => {
    const [gap, ...more] = gapsIn("sqs");
    expect(more).toEqual([]);
    expect(gap).toMatchObject({ reason: "sqs-node", under: 'picked up a message from "emails" (SQS)' });
    expect(gap.text).toBe("In Node, OpenTelemetry ties only the receiving of an SQS message to the request, so the work that follows isn't shown.");
    expect(gap.snippet).toBe(
      `// for each message
import { context, propagation } from "@opentelemetry/api";
const trace = { traceparent: message.MessageAttributes?.traceparent?.StringValue };
await context.with(propagation.extract(context.active(), trace), () => handleMessage(message));`,
    );
  });

  it("a service that reads its own messages is no different", () => {
    const spans = recorded("sqs").map((s) => ({ ...s, service: "api" }));
    expect(findGaps(journeyOf(spans), {})).toMatchObject([{ reason: "sqs-node" }]);
  });

  it("is a gap only for the library that ties the receiving alone", () => {
    // In Python the span for the work is there, also when the work itself sent nothing.
    expect(findGaps(journeyOf(recorded("python-sqs").filter((s) => s.name !== "SET")), {})).toEqual([]);
    const processing = recorded("sqs").map((s) => ({
      ...s,
      attributes: s.attributes.map(([k, v]): [string, string] => [k, k === "messaging.operation.type" && v === "receive" ? "process" : v]),
    }));
    expect(findGaps(journeyOf(processing), {})).toEqual([]);
  });

  it("work under a span of the worker's own around it all is there already", () => {
    const spans = recorded("sqs");
    const receive = spans.find((s) => s.name === "emails receive")!;
    const loop = { ...span({ name: "poll", kind: "internal", service: "worker", startMs: receive.startMs, durationMs: 900 }), traceId: receive.traceId };
    const work = { ...command("SET done yes", { service: "worker", parentSpanId: loop.spanId, startMs: receive.startMs + 500 }), traceId: receive.traceId };
    const inLoop = spans.map((s) => (s === receive ? { ...s, parentSpanId: loop.spanId } : s));
    expect(findGaps(journeyOf([...inLoop, loop, work]), {})).toEqual([]);
  });
});

describe("a message nobody was seen picking up", () => {
  const unread = () => span({ kind: "producer", attributes: { "messaging.system": "rabbitmq", "messaging.destination.name": "emails" } });

  it("has simply not been read, as far as anyone knows", () => {
    expect(gapsOf([unread()])).toEqual([]);
    expect(gapsOf([unread()], { api: "receiving", mailer: "receiving" }, { servicesAt: () => ["api", "mailer"] })).toEqual([]);
    // One that is set up and never sent anything may just have had nothing to do.
    expect(gapsOf([unread()], { mailer: "set-up" }, { servicesAt: () => ["mailer"] })).toEqual([]);
  });

  it("unless a BullMQ worker without the telemetry option may have taken it", () => {
    const [gap, ...more] = gapsIn("bullmq-otel-queue-only", { api: "receiving", worker: "receiving" });
    expect(more).toEqual([]);
    expect(gap).toMatchObject({
      reason: "bullmq",
      under: "nobody seen picking it up yet",
      text: "Auxin sees who takes a BullMQ job only if the Worker has the telemetry option too. One without it may have taken this.",
    });
    expect(gap.snippet).toBe(
      `// npm install bullmq-otel
import { BullMQOtel } from "bullmq-otel";
const telemetry = new BullMQOtel();
new Worker("emails-half-traced", handleJob, { connection, telemetry });`,
    );
    // What the map knows of the queue says more.
    const known = { servicesAt: () => ["mailer"] };
    expect(gapsIn("bullmq-otel-queue-only", { mailer: "none" }, known)).toMatchObject([
      { reason: "unread", text: expect.stringMatching(/^mailer uses BullMQ too/) },
    ]);
  });

  it("unless a service that uses the queue sends no traces", () => {
    const known: Known = { kinds: { mailer: "python", audit: "go" }, servicesAt: (t) => (t.label === "emails" ? ["api", "mailer"] : []) };
    const [gap, ...more] = gapsOf([unread()], { api: "receiving", mailer: "none" }, known);
    expect(more).toEqual([]);
    expect(gap).toMatchObject({ reason: "unread", text: "mailer uses RabbitMQ too and sends no traces to Auxin. If it picked this up, that isn't shown." });
    expect(gap.afterStepId).toMatch(/:unread$/);
    expect(gap.snippet).toContain("opentelemetry-instrument");
    // Lines for one of them would leave the others out.
    const both = { ...known, servicesAt: () => ["mailer", "audit"] };
    expect(gapsOf([unread()], { mailer: "none", audit: "elsewhere" }, both)).toMatchObject([
      { text: "mailer and audit use RabbitMQ too and send no traces to Auxin. If one of them picked this up, that isn't shown.", snippet: undefined },
    ]);
    const many = { ...known, servicesAt: () => ["mailer", "audit", "stats"] };
    expect(gapsOf([unread()], { mailer: "none", audit: "off", stats: "none" }, many)[0].text).toMatch(/^mailer, audit and stats use /);
    expect(gapsOf([unread()], { mailer: "off" }, known)).toMatchObject([{ reason: "unread", snippet: undefined }]);
  });

  it("or the message was sent without the trace, as botocore's instrumentation does in Python", () => {
    const [gap, ...more] = gapsIn("python-sqs-botocore-only");
    expect(more).toEqual([]);
    expect(gap).toMatchObject({
      reason: "unread",
      text: "This message was sent without the trace, so Auxin can't see who picks it up.",
      snippet: "pip install opentelemetry-instrumentation-boto3sqs",
    });
    // With that library it does carry the trace, so then it has simply not been read.
    expect(findGaps(journeyOf(recorded("python-sqs").filter((s) => s.service === "api")), {})).toEqual([]);
  });
});

describe("a call to a service without OpenTelemetry", () => {
  const call = (p: Partial<Span> = {}, attributes = {}) =>
    span({
      ...p,
      attributes: { "http.request.method": "POST", "server.address": "localhost", "server.port": "4003", "http.response.status_code": "200", ...attributes },
    });
  const known: Known = { kinds: { billing: "node" }, servicesAt: (t) => (t.port === 4003 ? ["billing"] : []) };

  it("isn't a question to a queue, whoever else uses that", () => {
    const sqs = { "messaging.system": "aws_sqs", "messaging.destination.name": "emails", "rpc.system": "aws-api", "rpc.service": "SQS" };
    for (const method of ["ReceiveMessage", "DeleteMessage"]) {
      const ask = span({ attributes: { ...sqs, "rpc.method": method, "http.response.status_code": "200" } });
      expect(gapsOf([ask], { mailer: "none" }, { servicesAt: () => ["mailer"] })).toEqual([]);
    }
  });

  it("says what is known about that service", () => {
    const text = (health: string) => gapsOf([call()], { billing: health }, known).map((g) => [g.reason, g.text]);
    expect(text("none")).toEqual([["no-otel", "Auxin found no OpenTelemetry in billing, so what it did here isn't shown."]]);
    expect(text("off")).toEqual([
      ["no-otel", "billing's traces are turned off in Auxin, so what it did here isn't shown. The switch is in the service's settings."],
    ]);
    expect(text("elsewhere")).toEqual([
      ["no-otel", "billing sends its traces somewhere else, so what it did here isn't shown. The switch is in the service's settings."],
    ]);
    expect(text("set-up")).toEqual([["no-otel", "No traces from billing have reached Auxin yet, so what it did here isn't shown."]]);
    // It does send traces, so why this one didn't come isn't known.
    expect(text("receiving")).toEqual([]);
  });

  it("has lines that add OpenTelemetry, by the service's kind", () => {
    const lines = (kind: string) => gapsOf([call()], { billing: "none" }, { ...known, kinds: { billing: kind } })[0].snippet;
    expect(lines("node")).toBe(
      `npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node @opentelemetry/instrumentation
# then, in its settings in Auxin, add this variable
NODE_OPTIONS=--require @opentelemetry/auto-instrumentations-node/register
# with "type": "module" in package.json, or .mjs files, also put this at its end, after a space
--experimental-loader=@opentelemetry/instrumentation/hook.mjs
# also add this line to its code, or Stop takes 5 s. Leave it out if the code already exits on SIGTERM
process.once("SIGTERM", () => setTimeout(process.exit, 1000));
# and turn on "Send OpenTelemetry traces to Auxin", then start it again`,
    );
    // An ignored test in process.rs stops the fixture and checks that its last spans arrive.
    expect(lines("node")).toContain(job.trim().split("\n").pop());
    expect(lines("python")).toBe(
      `pip install opentelemetry-distro opentelemetry-exporter-otlp-proto-http
opentelemetry-bootstrap -a install
# then, in its settings in Auxin, put this before its start command
opentelemetry-instrument
# add this variable, or its log loses the lines of Flask and Celery
OTEL_PYTHON_DISABLED_INSTRUMENTATIONS=logging
# and turn on "Send OpenTelemetry traces to Auxin", then start it again`,
    );
    expect(gapsOf([call()], { billing: "off" }, known)[0].snippet).toBeUndefined();
  });

  it("has lines for its terminal when it runs in one, which its variables and its command come from", () => {
    const lines = (kind: string) => gapsOf([call()], { billing: "none" }, { ...known, kinds: { billing: kind }, outside: ["billing"] })[0].snippet;
    expect(lines("node")).toBe(
      `npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node @opentelemetry/instrumentation
# in its settings in Auxin, turn on "Send OpenTelemetry traces to Auxin"
# then, in its terminal, set this variable and start it again with auxin run
export NODE_OPTIONS="--require @opentelemetry/auto-instrumentations-node/register"
# with "type": "module" in package.json, or .mjs files, also put this inside the quotes, after a space
--experimental-loader=@opentelemetry/instrumentation/hook.mjs`,
    );
    expect(lines("python")).toBe(
      `pip install opentelemetry-distro opentelemetry-exporter-otlp-proto-http
opentelemetry-bootstrap -a install
# in its settings in Auxin, turn on "Send OpenTelemetry traces to Auxin"
# then, in its terminal, set this variable, or its output loses the lines of Flask and Celery
export OTEL_PYTHON_DISABLED_INSTRUMENTATIONS="logging"
# and start it again with this before its own command
auxin run -- opentelemetry-instrument`,
    );
    expect(lines("go")).toBeUndefined();
  });

  it("has no lone quote that keeps a terminal waiting, since zsh takes a pasted comment for a command", () => {
    for (const kind of ["node", "python"])
      for (const outside of [[], ["billing"]]) {
        const lines = gapsOf([call()], { billing: "none" }, { ...known, kinds: { billing: kind }, outside })[0].snippet!.split("\n");
        for (const line of lines) expect([...line.matchAll(/'/g)].length % 2, line).toBe(0);
      }
  });

  it("sets the variable as PowerShell does on Windows, which has no export", () => {
    const lines = (kind: string) =>
      gapsOf([call()], { billing: "none" }, { ...known, kinds: { billing: kind }, outside: ["billing"], isWindows: true })[0].snippet!.split("\n");
    expect(lines("node")).toContain('$env:NODE_OPTIONS = "--require @opentelemetry/auto-instrumentations-node/register" # in PowerShell');
    expect(lines("python")).toContain('$env:OTEL_PYTHON_DISABLED_INSTRUMENTATIONS = "logging" # in PowerShell');
    expect([...lines("node"), ...lines("python")].filter((line) => line.startsWith("export"))).toEqual([]);
  });

  it("names the switch when it has no lines for the service's language", () => {
    expect(gapsOf([call()], { billing: "none" }, { ...known, kinds: { billing: "go" } })).toEqual([
      {
        afterStepId: expect.any(String),
        reason: "no-otel",
        text: "Auxin found no OpenTelemetry in billing, so what it did here isn't shown. If it has an SDK, turn on the switch in its settings.",
        snippet: undefined,
      },
    ]);
  });

  it("is no gap when it isn't a service here, or it never answered", () => {
    expect(gapsOf([call({}, { "server.port": "9999" })], { billing: "none" }, known)).toEqual([]);
    const refused = call({ status: "error" });
    refused.attributes = refused.attributes.filter(([k]) => k !== "http.response.status_code");
    expect(gapsOf([refused], { billing: "none" }, known)).toEqual([]);
    expect(gapsOf([call()], {}, known)).toEqual([]);
  });

  it("is one gap however often it's called", () => {
    expect(gapsOf([call(), call({ startMs: 1100 }), call({ startMs: 1200 })], { billing: "none" }, known)).toHaveLength(1);
  });
});

it("shows only lines that were run against the real libraries", () => {
  const ran = Object.values(import.meta.glob<string>("../../fixtures/journey/*.{js,py}", { eager: true, query: "?raw", import: "default" }))
    .join("\n")
    .split("\n")
    .map((line) => line.trim().replace("emails-traced", "emails").replace("python-jobs", "jobs"));
  const shown = [
    ...["redis-list", "bullmq", "bullmq-otel-queue-only", "sqs"].flatMap((name) => gapsIn(name)),
    ...gapsIn("python-redis-list", {}, { taken: recorded("list-readers") }),
  ].flatMap((gap) => gap.snippet!.split("\n").map((line) => line.trim().replace("emails-half-traced", "emails")));
  // Comments, and the imports: the fixture's Node files use require.
  const code = shown.filter((line) => line && !/^(#|\/\/|import .* from |from .* import )/.test(line));
  expect(code.length).toBeGreaterThan(15);
  for (const line of code) expect(ran.some((r) => r.includes(line.replace(/;$/, "")))).toBe(true);
});
