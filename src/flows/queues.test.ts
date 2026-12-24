/**
 * Which queue libraries carry a request's trace to the service that reads the message, and how that
 * reads as a journey. The fixtures are what the real libraries sent through real brokers; run
 * `node fixtures/journey/capture.mjs` to record them again.
 */
import { describe, expect, it } from "vitest";
import type { Span } from "../lib/api";
import { buildJourney, failedWork } from "./journey";
import { spanPath } from "./path";
import { spanHops } from "./spans";
import { hasUnreadMessages } from "./watch";

const files = import.meta.glob<Span[]>("./fixtures/queues/*.json", { eager: true, import: "default" });

/** What a request led to after "api" received it, a line per step, without how long messages waited. */
function told(name: string) {
  const spans = files[`./fixtures/queues/${name}.json`];
  const { traceId } = spans.find((s) => s.kind === "server")!;
  const [received, ...steps] = buildJourney(spans, [traceId]);
  expect(received).toMatchObject({ kind: "received", service: "api", depth: 0 });
  return {
    unread: hasUnreadMessages(spans, [traceId]),
    steps: steps
      .filter((s) => !s.text.startsWith("waited "))
      .map((s) => `${"  ".repeat(s.depth - 1)}${s.service}: ${s.text}${s.state === "error" ? ` FAILED: ${s.error}` : ""}`),
  };
}

const joined = (queue: string, done = "stored done:42 in redis") => ({
  unread: false,
  steps: [`api: sent a message to ${queue}`, `  worker: picked up a message from ${queue}`, `    worker: ${done}`],
});

describe("work that joins the request with nothing changed", () => {
  it.each([
    ["rabbitmq", joined('"emails" (RabbitMQ)')],
    ["kafka", joined('"emails" (Kafka)')],
    ["kafka-batch", joined('"emails-batch" (Kafka)')],
    // Python's Redis library keeps keys to itself.
    ["celery-redis", joined('"celery" (Celery)', "stored a key in redis")],
    ["celery-rabbitmq", joined('"celery" (Celery)', "stored a key in redis")],
    ["python-sqs", joined('"python-emails" (SQS)', "stored a key in redis")],
  ])("%s", (name, expected) => expect(told(name)).toEqual(expected));
});

describe("BullMQ", () => {
  it("carries the trace with its telemetry option, and its own housekeeping isn't a step", () => {
    expect(told("bullmq-otel")).toEqual(joined('"emails-traced" (BullMQ)'));
  });

  it("shows an attempt that failed, which BullMQ doesn't mark as an error, and the one after it", () => {
    expect(told("bullmq-otel-retried").steps).toEqual([
      'api: sent a message to "emails-traced" (BullMQ)',
      '  worker: picked up a message from "emails-traced" (BullMQ) FAILED: The mail server is away',
      '  worker: picked up a message from "emails-traced" (BullMQ)',
      "    worker: stored done:42 in redis",
    ]);
  });

  it("shows a job that fails for good as its attempts, without a step for how BullMQ notes each", () => {
    expect(told("bullmq-otel-failed").steps).toEqual([
      'api: sent a message to "emails-traced" (BullMQ)',
      '  worker: picked up a message from "emails-traced" (BullMQ) FAILED: There is no such address',
      '  worker: picked up a message from "emails-traced" (BullMQ) FAILED: There is no such address',
    ]);
  });

  it("shows a failed job as failed on the map and in run history as well", () => {
    const spans = files["./fixtures/queues/bullmq-otel-failed.json"];
    const { traceId } = spans.find((s) => s.kind === "server")!;
    const { stops } = spanPath(buildJourney(spans, [traceId]), { service: (name) => name, target: (t) => t.tech }, false);
    expect(stops.map((s) => [s.id, s.state])).toEqual([
      ["api", "ok"],
      ["bullmq", "ok"],
      ["worker", "bad"],
    ]);
    expect(spanHops(spans, (name) => ({ id: name, alias: name })).map((h) => [h.alias, h.ok])).toEqual([
      ["api", true],
      ["worker", false],
    ]);
  });

  it("shows no worker without that option on the worker, and not even a message without it on the queue", () => {
    expect(told("bullmq-otel-queue-only")).toEqual({
      unread: true,
      steps: ['api: sent a message to "emails-half-traced" (BullMQ)', "  api: nobody seen picking it up yet"],
    });
    expect(told("bullmq")).toEqual({ unread: false, steps: ["api: used redis (EVALSHA)"] });
  });
});

describe("work that joins the request only with lines of your own", () => {
  it("SQS in Node: receiving joins by itself, the work after it doesn't", () => {
    const received = (queue: string) => [`api: sent a message to "${queue}" (SQS)`, `  worker: picked up a message from "${queue}" (SQS)`];
    expect(told("sqs")).toEqual({ unread: false, steps: received("emails") });
    expect(told("sqs-continued")).toEqual({ unread: false, steps: [...received("emails-continued"), "  worker: stored done:42 in redis"] });
  });

  it("SQS in Python, when only botocore's instrumentation is there to send it: the message has no trace", () => {
    expect(told("python-sqs-botocore-only")).toEqual({
      unread: true,
      steps: ['api: sent a message to "python-emails" (SQS)', "  api: nobody seen picking it up yet"],
    });
  });

  it.each([
    ["redis-list", "added an item to jobs in redis", "stored done:42 in redis"],
    ["python-redis-list", "added an item to a key in redis", "stored a key in redis"],
  ])("%s", (name, added, stored) => {
    expect(told(name).steps).toEqual([`api: ${added}`]);
    expect(told(`${name}-continued`).steps).toEqual([`api: ${added}`, `worker: ${stored}`]);
  });

  it("a chain of Redis lists: each worker hands on the trace it was given", () => {
    expect(told("redis-list-chain").steps).toEqual([
      "api: added an item to resize-jobs in redis",
      "worker: stored done:42 in redis",
      "worker: added an item to mail-jobs in redis",
      "mailer: stored mailed:42 in redis",
    ]);
  });

  it("a Redis list read with node-redis", () => {
    expect(told("redis-list-node-redis").steps).toEqual(["api: added an item to node-redis-jobs in redis"]);
  });
});

describe("whether the work went well in the end", () => {
  const failed = (name: string) => {
    const spans = files[`./fixtures/queues/${name}.json`];
    const { traceId } = spans.find((s) => s.kind === "server")!;
    return failedWork(buildJourney(spans, [traceId])).map((s) => `${s.service}: ${s.text} FAILED: ${s.error}`);
  };

  it.each([
    ["bullmq-otel-retried", "BullMQ tries a job again under the message that added it"],
    ["celery-retried", "Celery sends the message again, from within the attempt"],
    ["rabbitmq-retried", "RabbitMQ brings the message back through a retry queue, and by another exchange"],
  ])("%s: %s", (name) => expect(failed(name)).toEqual([]));

  it.each([
    ["bullmq-otel-failed", 'worker: picked up a message from "emails-traced" (BullMQ) FAILED: There is no such address'],
    ["celery-failed", 'worker: picked up a message from "celery" (Celery) FAILED: There is no such address'],
  ])("%s: the last attempt failed, and counts once", (name, last) => expect(failed(name)).toEqual([last]));

  describe("a task that Celery will try again, which it marks as no error", () => {
    const spans = files["./fixtures/queues/celery-retried.json"];
    const { traceId } = spans.find((s) => s.kind === "server")!;
    const [second, first] = spans.filter((s) => s.name.startsWith("run/")).sort((a, b) => b.startMs - a.startMs);
    const left = (of: Span[]) => failedWork(buildJourney(of, [traceId])).map((s) => [s.spans[0].spanId, s.state]);
    /** With this attribute of the second attempt, and of the message that led to it, changed. */
    const changed = (name: string, value: string, status: Span["status"] = "unset") =>
      spans.map((s) => {
        if (s !== second && s.spanId !== second.parentSpanId) return s;
        return { ...s, status: s === second ? status : s.status, attributes: s.attributes.map(([k, v]): [string, string] => [k, k === name ? value : v]) };
      });

    it("isn't done while the next attempt is still to come, which by default takes 3 minutes", () => {
      expect(left(spans.filter((s) => s !== second && s.parentSpanId !== second.spanId))).toEqual([[first.spanId, "ok"]]);
      // Another task that it handed on is none.
      expect(left(changed("messaging.message.id", "another"))).toEqual([[first.spanId, "ok"]]);
    });

    it("is done once that attempt went well, also in another queue", () => {
      expect(left(changed("messaging.destination", "slow"))).toEqual([]);
      expect(left(changed("messaging.destination", "slow", "error"))).toEqual([[second.spanId, "error"]]);
    });
  });

  it("celery-handed-on: another task that the failed one put in the same queue makes up for nothing", () => {
    expect(failed("celery-handed-on")).toEqual(['worker: picked up a message from "celery" (Celery) FAILED: There is no such product']);
  });

  it("rabbitmq-dead-letter: noting a message that was put aside isn't doing its work", () => {
    expect(failed("rabbitmq-dead-letter")).toEqual(['worker: picked up a message from "invoices" (RabbitMQ) FAILED: nack called on message without requeue']);
  });

  it("everything else recorded went well", () => {
    const names = Object.keys(files).map((path) => path.split("/").pop()!.replace(".json", ""));
    const others = names.filter((name) => !/failed|handed-on|dead-letter|list-readers/.test(name));
    expect(others.length).toBeGreaterThan(20);
    for (const name of others) expect(failed(name), name).toEqual([]);
  });
});
