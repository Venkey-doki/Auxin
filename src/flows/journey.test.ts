import { describe, expect, it } from "vitest";
import type { Span } from "../lib/api";
import aiSdk4 from "./fixtures/ai/ai-sdk-4.json";
import aiSdk5 from "./fixtures/ai/ai-sdk-5.json";
import aiSdk6 from "./fixtures/ai/ai-sdk-6.json";
import aiSdk6Stream from "./fixtures/ai/ai-sdk-6-stream.json";
import aiSdk7 from "./fixtures/ai/ai-sdk-7.json";
import langfuse from "./fixtures/ai/langfuse-5.json";
import openinference from "./fixtures/ai/openinference-0.1.json";
import openllmetry from "./fixtures/ai/openllmetry-0.38.json";
import { buildJourney, failedWork, type JourneyStep } from "./journey";

const T1 = "a".repeat(32);
const T2 = "b".repeat(32);
const T3 = "c".repeat(32);

type Attrs = Record<string, string>;
type Part = Omit<Partial<Span>, "attributes"> & { attributes?: Attrs };

let nextId = 0;
const span = ({ attributes = {}, ...p }: Part): Span => ({
  traceId: T1,
  spanId: `s${nextId++}`,
  parentSpanId: null,
  name: "span",
  kind: "client",
  service: "api",
  startMs: 0,
  durationMs: 1,
  status: "unset",
  statusMessage: null,
  links: [],
  ...p,
  attributes: Object.entries(attributes),
});

const only = (p: Part): JourneyStep => {
  const [step, ...rest] = buildJourney([span(p)], [T1]);
  // A sent message is followed by nobody reading it; `unread_message` checks that.
  expect(rest).toHaveLength(step.kind === "sent" ? 1 : 0);
  return step;
};
const texts = (steps: JourneyStep[]) => steps.map((s) => `${s.service}: ${s.text}`);

// What the instrumentations really send. Node: the packages in fixtures/otel (new names) and
// their releases from before the rename (old names). Python: opentelemetry-python-contrib.
const ioredis = (query: string): Part => ({
  name: query.split(" ")[0],
  attributes: {
    "db.operation.name": query.split(" ")[0],
    "db.system.name": "redis",
    "db.query.text": query,
    "server.address": "localhost",
    "server.port": "6379",
  },
});
const pg = (query: string): Part => ({
  name: `pg.query:${query.split(" ")[0]} shop`,
  attributes: {
    "db.system.name": "postgresql",
    "db.namespace": "shop",
    "server.address": "localhost",
    "server.port": "5432",
    "db.query.text": query,
  },
});
const sqsSend: Part = {
  name: "emails send",
  kind: "producer",
  attributes: {
    "rpc.system": "aws-api",
    "rpc.method": "SendMessage",
    "rpc.service": "SQS",
    "cloud.region": "us-east-1",
    "messaging.system": "aws_sqs",
    "messaging.destination.name": "emails",
    "url.full": "http://localhost:4566/000000000000/emails",
    "messaging.message.id": "m-1",
  },
};
const sqsReceive: Part = {
  name: "emails receive",
  kind: "consumer",
  service: "email-worker",
  traceId: T2,
  attributes: {
    "rpc.system": "aws-api",
    "rpc.method": "ReceiveMessage",
    "rpc.service": "SQS",
    "messaging.system": "aws_sqs",
    "messaging.destination.name": "emails",
    "url.full": "http://localhost:4566/000000000000/emails",
    "messaging.operation.type": "receive",
    "messaging.batch.message_count": "1",
  },
};
const kafka = (op: "send" | "process" | "poll", topic = "orders"): Part => ({
  name: `${op} ${topic}`,
  kind: op === "send" ? "producer" : op === "poll" ? "client" : "consumer",
  attributes: {
    "messaging.system": "kafka",
    "messaging.destination.name": topic,
    "messaging.operation.type": op === "poll" ? "receive" : op,
    "messaging.operation.name": op,
  },
});
const snsPublish = (to: string, name = to.split(":").pop()): Part => ({
  name: `${to.startsWith("+") ? "phone_number" : name} send`,
  kind: "producer",
  attributes: {
    "rpc.system": "aws-api",
    "rpc.method": "Publish",
    "rpc.service": "SNS",
    "messaging.system": "aws.sns",
    "messaging.destination_kind": "topic",
    "messaging.destination": name ?? "",
    "messaging.destination.name": to,
  },
});
const socket = (kind: "producer" | "consumer", event: string): Part => ({
  name: `${kind === "producer" ? "send" : "receive"} /`,
  kind,
  attributes: { "messaging.system": "socket.io", "messaging.destination": "/", "messaging.socket.io.event_name": event },
});
const httpServer = (route = "/users", status = "201"): Part => ({
  name: `POST ${route}`,
  kind: "server",
  attributes: { "http.request.method": "POST", "url.scheme": "http", "url.path": route, "http.route": route, "http.response.status_code": status },
});
const httpClient = (url: string, status = "200"): Part => ({
  name: "POST",
  attributes: {
    "http.request.method": "POST",
    "url.full": url,
    "url.path": new URL(url).pathname,
    "server.address": new URL(url).hostname,
    "server.port": new URL(url).port || "443",
    "http.response.status_code": status,
  },
});

describe("why a step failed", () => {
  const thrown = (message: string, type = "CardError"): Span["events"] => [
    { name: "retrying", timeMs: 0, attributes: [["exception.message", "not this"]] },
    {
      name: "exception",
      timeMs: 1,
      attributes: [
        ["exception.type", type],
        ["exception.message", message],
        ["exception.stacktrace", `${type}: ${message}\n    at pay (/app/pay.js:4:9)`],
      ],
    },
  ];
  const failed = (p: Part) => only({ kind: "internal", status: "error", ...p });

  it("is what was thrown, when the status doesn't say", () => {
    expect(failed({ events: thrown("card 4242 was declined by the bank") }).error).toBe("card 4242 was declined by the bank");
    expect(failed({ events: thrown("", "TimeoutError") }).error).toBe("TimeoutError");
    expect(failed({ events: thrown("declined"), statusMessage: "payment failed" }).error).toBe("payment failed");
    // It says more than the answer's status does.
    expect(failed({ ...httpServer("/pay", "500"), events: thrown("declined") }).error).toBe("declined");
    // The last one is what ended it.
    expect(failed({ events: [...thrown("first try")!, ...thrown("second try")!] }).error).toBe("second try");
  });

  it("isn't asked of a step that coped with it", () => {
    expect(only({ kind: "internal", events: thrown("declined") })).toMatchObject({ state: "ok", error: undefined });
  });
});

describe("asking a queue", () => {
  const count = (n: string): Part => ({ ...sqsReceive, traceId: T1, attributes: { ...sqsReceive.attributes, "messaging.batch.message_count": n } });

  it("that had nothing isn't told as a message", () => {
    expect(only(count("0"))).toMatchObject({ kind: "called", text: 'asked "emails" (SQS) for messages, got none' });
    expect(only({ ...count("0"), links: [{ traceId: T2, spanId: "earlier" }] }).kind).toBe("called");
    expect(only(count("2"))).toMatchObject({ kind: "picked-up", text: 'picked up a message from "emails" (SQS)' });
  });

  // Python's boto3 has a span for each poll, with the request inside. Only the request knows of a message, by its id.
  it.each([
    [{}, 'read from "emails" (SQS)'],
    [{ "messaging.message.id": "m-1" }, 'picked up a message from "emails" (SQS)'],
  ])("whose answer is known only by a message's id: %o", (id, text) => {
    const sqs = { "messaging.system": "aws.sqs", "messaging.destination": "emails" };
    const steps = buildJourney(
      [
        span({ name: "emails receive", kind: "consumer", spanId: "receive", durationMs: 1000, attributes: { ...sqs, "messaging.operation": "receive" } }),
        span({
          name: "SQS.ReceiveMessage",
          parentSpanId: "receive",
          durationMs: 1000,
          attributes: { ...sqs, "rpc.system": "aws-api", "rpc.service": "SQS", "rpc.method": "ReceiveMessage", ...id },
        }),
      ],
      [T1],
    );
    expect(texts(steps)).toEqual([`api: ${text}`]);
  });

  it("that led to a message, by whoever sent it", () => {
    const asked = { ...count(""), startMs: 10 };
    expect(texts(buildJourney([span({ ...sqsSend, spanId: "send" }), span({ ...asked, parentSpanId: "send" })], [T1]))[2]).toBe(
      'email-worker: picked up a message from "emails" (SQS)',
    );
    expect(only({ ...asked, links: [{ traceId: T2, spanId: "send" }] }).kind).toBe("picked-up");
  });

  // Libraries have the same kind of span for a message that was handled in it, for an empty queue, and for either.
  it.each([
    [
      "a message handled with pika or aio-pika",
      "emails receive",
      { "messaging.system": "rabbitmq", "messaging.destination": "emails", "messaging.operation": "receive" },
      '"emails" (RabbitMQ)',
    ],
    [
      "messages from confluent-kafka's consume()",
      "recv",
      { "messaging.system": "kafka", "messaging.destination": "emails", "messaging.operation": "receive" },
      '"emails" (Kafka)',
    ],
    [
      "an empty queue, asked with .NET's RabbitMQ.Client 7.1 or 7.2",
      "fetch (empty)",
      {
        "messaging.system": "rabbitmq",
        "messaging.destination.name": "amq.default",
        "messaging.operation.type": "receive",
        "messaging.operation.name": "fetch (empty)",
      },
      '"amq.default" (RabbitMQ)',
    ],
    ["any poll of kafkajs without a count", "poll orders", kafka("poll").attributes, '"orders" (Kafka)'],
  ])("by a span that doesn't say what came of it is told as just that: %s", (_, name, attributes, queue) => {
    const p: Part = { name, kind: "consumer", service: "billing-worker", attributes };
    expect(only(p)).toMatchObject({ kind: "called", text: `read from ${queue}`, state: "ok" });
    expect(only({ ...p, kind: "client" })).toMatchObject({ kind: "called", text: `read from ${queue}` });
    // Whether it was the queue or the work on a message that failed is for the reason to say.
    const failed = only({ ...p, status: "error", statusMessage: "no such address" });
    expect(failed).toMatchObject({ text: `read from ${queue}`, state: "error", error: "no such address" });
  });

  it("that brought another service's trace along is a message, however it was sent", () => {
    const steps = buildJourney(
      [
        span({ ...httpServer("/signup"), spanId: "signup" }),
        span({
          name: "emails receive",
          kind: "consumer",
          service: "billing-worker",
          parentSpanId: "signup",
          startMs: 5,
          attributes: { "messaging.system": "rabbitmq", "messaging.destination": "emails", "messaging.operation": "receive" },
        }),
      ],
      [T1],
    );
    expect(steps[1]).toMatchObject({ kind: "picked-up", text: 'picked up a message from "emails" (RabbitMQ)' });
  });
});

describe("journey wording", () => {
  it.each<[string, Part, string]>([
    ["ioredis", ioredis("set user:42 [1 other arguments]"), "stored user:42 in redis"],
    [
      "ioredis, old names",
      {
        name: "set",
        attributes: { "db.system": "redis", "db.statement": "set user:42 [1 other arguments]", "net.peer.name": "localhost", "net.peer.port": "6379" },
      },
      "stored user:42 in redis",
    ],
    ["ioredis read", ioredis("get user:42"), "read user:42 from redis"],
    [
      "node-redis",
      { name: "redis-GET", attributes: { "db.system.name": "redis", "db.operation.name": "GET", "db.query.text": "GET user:42" } },
      "read user:42 from redis",
    ],
    [
      "node-redis in a transaction",
      { name: "redis-SET", attributes: { "db.system.name": "redis", "db.operation.name": "MULTI SET", "db.query.text": "SET user:42 [1 other arguments]" } },
      "stored user:42 in redis",
    ],
    ["a hash", ioredis("hset user:42 name [1 other arguments]"), "stored user:42 in redis"],
    ["a list used as a queue", ioredis("lpush jobs [1 other arguments]"), "added an item to jobs in redis"],
    ["taking from that list", ioredis("brpop jobs 0"), "asked for an item from jobs in redis"],
    ["removing a key", ioredis("del user:42"), "deleted user:42 from redis"],
    ["removing part of a key", ioredis("srem online 42"), "removed an item from online in redis"],
    ["pub/sub", ioredis("publish news [1 other arguments]"), "published to news in redis"],
    ["a command without a key", ioredis("ping"), "used redis (PING)"],
    [
      "python redis hides arguments",
      { name: "SET", attributes: { "db.system": "redis", "db.statement": "SET ? ?", "net.peer.name": "localhost" } },
      "stored a key in redis",
    ],
    [
      "python redis pipeline",
      { name: "SET GET", attributes: { "db.system": "redis", "db.statement": "SET ? ?\nGET ?", "db.redis.pipeline_length": "2" } },
      "ran commands in redis",
    ],
    ["redis with nothing else said", { name: "redis", attributes: { "db.system": "redis" } }, "used redis"],
    [
      "memcached",
      { name: "memcached get", attributes: { "db.system.name": "memcached", "db.operation.name": "get", "db.query.text": "get user:42" } },
      "read user:42 from memcached",
    ],

    ["pg", pg("INSERT INTO users(name) VALUES($1) RETURNING id"), "saved in postgres (INSERT users)"],
    ["pg read", pg('SELECT "u"."id" FROM "public"."users" "u" WHERE id = $1'), "read from postgres (SELECT public.users)"],
    ["pg lower case", pg("update users set name = $1"), "saved in postgres (UPDATE users)"],
    ["pg delete", pg("DELETE FROM sessions WHERE id = $1"), "deleted from postgres (DELETE sessions)"],
    ["pg transaction", pg("COMMIT"), "used postgres (COMMIT)"],
    ["pg schema change", pg("CREATE TABLE users(id int)"), "used postgres (CREATE users)"],
    ["pg without a table", pg("SELECT 1"), "read from postgres (SELECT)"],
    ["a comment first", pg("-- name: GetUser :one\nSELECT * FROM users"), "read from postgres (SELECT users)"],
    ["a CTE", pg("WITH old AS (SELECT id FROM carts) INSERT INTO orders SELECT id FROM old"), "saved in postgres (INSERT orders)"],
    ["FROM inside a function", pg("SELECT EXTRACT(EPOCH FROM created_at) FROM orders"), "read from postgres (SELECT orders)"],
    [
      "sqlalchemy counting a query's rows",
      pg("SELECT count(*) AS count_1 \nFROM (SELECT users.id AS users_id, lower(users.name) AS name \nFROM users) AS anon_1"),
      "read from postgres (SELECT users)",
    ],
    [
      "sequelize with a limit and an include",
      pg('SELECT "User".*, "posts"."id" FROM (SELECT "User"."id" FROM "Users" AS "User" LIMIT 10) AS "User" LEFT OUTER JOIN "Posts" AS "posts" ON true'),
      "read from postgres (SELECT Users)",
    ],
    ["a query in a query in a query", pg("SELECT * FROM (SELECT * FROM (SELECT id FROM carts) a) b"), "read from postgres (SELECT carts)"],
    ["a union in brackets", pg("(SELECT id FROM users) UNION (SELECT id FROM admins)"), "read from postgres (SELECT users)"],
    ["a list of values instead of a table", pg("SELECT * FROM (VALUES ($1), ($2)) AS ids JOIN users ON true"), "read from postgres (SELECT)"],
    ["a table created once", pg("CREATE TABLE IF NOT EXISTS users (id int)"), "used postgres (CREATE users)"],
    ["a table dropped if it's there", pg('DROP TABLE IF EXISTS "users"'), "used postgres (DROP users)"],
    ["a name with a space isn't half shown", pg('SELECT * FROM "Order Details" FOR UPDATE SKIP LOCKED'), "read from postgres (SELECT)"],
    ["an apostrophe in a comment", pg("-- don't lock the table\nSELECT * FROM users"), "read from postgres (SELECT users)"],
    ["comment marks in text", pg("SELECT '/*', '--' FROM users"), "read from postgres (SELECT users)"],
    [
      "sqlalchemy",
      {
        name: "INSERT shop",
        attributes: { "db.system": "postgresql", "db.name": "shop", "db.statement": "INSERT INTO users (name) VALUES (%(name)s)", "net.peer.name": "db" },
      },
      "saved in postgres (INSERT users)",
    ],
    ["a connection", { name: "pg-pool.connect", attributes: { "db.system.name": "postgresql", "server.address": "localhost" } }, "connected to postgres"],
    [
      "mysql2",
      { name: "SELECT", attributes: { "db.system.name": "mysql", "db.query.text": "SELECT * FROM `users` WHERE id = ?" } },
      "read from mysql (SELECT users)",
    ],
    [
      "mongodb",
      {
        name: "insert users",
        attributes: { "db.system.name": "mongodb", "db.operation.name": "insert", "db.collection.name": "users", "db.query.text": '{"name":"?"}' },
      },
      "saved in mongodb (insert users)",
    ],
    [
      "mongodb, old names",
      { name: "mongodb.find", attributes: { "db.system": "mongodb", "db.operation": "find", "db.mongodb.collection": "users", "db.statement": '{"_id":"?"}' } },
      "read from mongodb (find users)",
    ],
    [
      "pymongo",
      { name: "shop.insert", attributes: { "db.system": "mongodb", "db.name": "shop", "db.statement": "insert", "db.mongodb.collection": "users" } },
      "saved in mongodb (insert users)",
    ],
    [
      "findAndModify writes",
      { name: "x", attributes: { "db.system": "mongodb", "db.operation": "findAndModify", "db.mongodb.collection": "users" } },
      "saved in mongodb (findAndModify users)",
    ],
    [
      "dynamodb",
      {
        name: "DynamoDB.PutItem",
        attributes: {
          "rpc.system": "aws-api",
          "rpc.service": "DynamoDB",
          "db.system.name": "dynamodb",
          "db.operation.name": "PutItem",
          "aws.dynamodb.table_names": "[orders]",
        },
      },
      "saved in dynamodb (PutItem orders)",
    ],
    ["a database that says nothing else", { name: "db", attributes: { "db.system.name": "microsoft.sql_server" } }, "used mssql"],

    ["sqs in Node", sqsSend, 'sent a message to "emails" (SQS)'],
    ["sqs read in Node", { ...sqsReceive, traceId: T1 }, 'picked up a message from "emails" (SQS)'],
    [
      "sqs in Python (botocore)",
      {
        name: "SQS.SendMessage",
        attributes: {
          "rpc.system": "aws-api",
          "rpc.service": "SQS",
          "rpc.method": "SendMessage",
          "aws.queue_url": "http://localhost:4566/000000000000/emails",
        },
      },
      'sent a message to "emails" (SQS)',
    ],
    [
      "sqs read in Python (botocore)",
      {
        name: "SQS.ReceiveMessage",
        attributes: {
          "rpc.system": "aws-api",
          "rpc.service": "SQS",
          "rpc.method": "ReceiveMessage",
          "messaging.system": "aws.sqs",
          "messaging.destination": "emails",
          "messaging.message.id": "m-1",
        },
      },
      'picked up a message from "emails" (SQS)',
    ],
    [
      "other sqs calls",
      { name: "SQS.DeleteMessage", attributes: { "rpc.system": "aws-api", "rpc.service": "SQS", "rpc.method": "DeleteMessage" } },
      "called SQS (DeleteMessage)",
    ],
    [
      "sns gives the topic's full address",
      {
        name: "signups send",
        kind: "consumer",
        attributes: {
          "messaging.system": "aws.sns",
          "messaging.destination": "signups",
          "messaging.destination.name": "arn:aws:sns:us-east-1:000000000000:signups",
        },
      },
      'picked up a message from "signups" (SNS)',
    ],
    ["sns to a phone keeps the number out", snsPublish("+15550100"), "sent a message to a phone (SNS)"],
    [
      "sns to an app on a phone keeps the device out",
      snsPublish("arn:aws:sns:us-east-1:000000000000:endpoint/GCM/shop/5e3e9847-3183"),
      "sent a message to a phone (SNS)",
    ],
    ["kafka", { ...kafka("process"), kind: "consumer" }, 'picked up a message from "orders" (Kafka)'],
    [
      "rabbitmq, default exchange: the routing key is the queue",
      {
        name: "publish <default>",
        kind: "consumer",
        attributes: {
          "messaging.system": "rabbitmq",
          "messaging.destination": "",
          "messaging.destination_kind": "topic",
          "messaging.rabbitmq.routing_key": "emails",
        },
      },
      'picked up a message from "emails" (RabbitMQ)',
    ],
    [
      "celery",
      { name: "run/tasks.send_email", kind: "consumer", attributes: { "celery.action": "run", "messaging.destination": "celery" } },
      'picked up a message from "celery" (Celery)',
    ],
    ["a queue without a name", { name: "x", kind: "consumer", attributes: { "messaging.system": "gcp_pubsub" } }, "picked up a message (Pub/Sub)"],
    [
      "a queue system we have no name for",
      { name: "x", kind: "consumer", attributes: { "messaging.system": "activemq", "messaging.destination.name": "a" } },
      'picked up a message from "a" (activemq)',
    ],
    ["socket.io", socket("producer", "news"), 'sent "news" over socket.io'],
    ["socket.io, from a browser", socket("consumer", "chat"), 'received "chat" over socket.io'],
    ["socket.io without the event's name", socket("producer", ""), "sent an event over socket.io"],

    ["express", httpServer(), "received POST /users"],
    [
      "flask, old names",
      {
        name: "/users/<id>",
        kind: "server",
        attributes: { "http.method": "GET", "http.route": "/users/<id>", "http.target": "/users/42?token=abc", "http.status_code": "200" },
      },
      "received GET /users/<id>",
    ],
    [
      "no route: the path without its query",
      { name: "GET", kind: "server", attributes: { "http.method": "GET", "http.target": "/users/42?token=abc" } },
      "received GET /users/42",
    ],
    [
      "only a full address",
      { name: "GET", kind: "server", attributes: { "http.method": "GET", "http.url": "http://localhost:8000/users?x=1" } },
      "received GET /users",
    ],
    [
      "django leaves out the first slash",
      { name: "GET users/", kind: "server", attributes: { "http.method": "GET", "http.route": "users/" } },
      "received GET /users/",
    ],
    [
      "grpc server",
      { name: "grpc.orders.Orders/Create", kind: "server", attributes: { "rpc.system": "grpc", "rpc.service": "orders.Orders", "rpc.method": "Create" } },
      "received orders.Orders/Create",
    ],

    ["an outside call", httpClient("https://api.stripe.com/v1/charges"), "called api.stripe.com (POST)"],
    ["a local call", httpClient("http://localhost:4001/charge"), "called localhost:4001 (POST)"],
    [
      "python requests, old names",
      { name: "GET", attributes: { "http.method": "GET", "http.url": "http://localhost:9000/x?key=1", "http.status_code": "200" } },
      "called localhost:9000 (GET)",
    ],
    ["s3", { name: "S3.PutObject", attributes: { "rpc.system": "aws-api", "rpc.service": "S3", "rpc.method": "PutObject" } }, "called S3 (PutObject)"],
    [
      "grpc client, newest names",
      { name: "x", attributes: { "rpc.system.name": "grpc", "rpc.method": "orders.Orders/Create" } },
      "called orders.Orders (Create)",
    ],
    ["your own span", { name: "price the cart", kind: "internal" }, "price the cart"],
  ])("%s", (_, part, text) => {
    expect(only(part).text).toBe(text);
  });

  it("unknown_attributes_fall_back_to_the_span_name", () => {
    const kinds = { server: "received", client: "called", producer: "sent", consumer: "picked-up", internal: "work", unspecified: "work" } as const;
    for (const [kind, journeyKind] of Object.entries(kinds)) {
      const [step] = buildJourney([span({ name: "do something", kind: kind as Span["kind"], attributes: { "acme.flavour": "mint" } })], [T1]);
      expect(step).toMatchObject({ kind: journeyKind, text: "do something" });
      expect(step.target).toBeUndefined();
    }
    expect(only({ name: "", kind: "internal" }).text).toBe("unnamed step");
  });

  it("values_are_never_shown", () => {
    // Custom serializers and `enhancedDatabaseReporting` put whole commands in the span.
    expect(only(ioredis("SET user:42 secret")).text).toBe("stored user:42 in redis");
    expect(only(ioredis("AUTH admin secret")).text).toBe("used redis (AUTH)");
    expect(only(ioredis("EVAL secret 0")).text).toBe("used redis (EVAL)");
    expect(only(pg("SELECT 'copied from secret'")).text).toBe("read from postgres (SELECT)");
    expect(only(pg("SELECT 'from secret")).text).toBe("read from postgres (SELECT)");
    expect(only({ attributes: { "db.system": "mysql", "db.statement": 'SELECT "from secret"' } }).text).toBe("read from mysql (SELECT)");
    const sql = (system: string, statement: string) => only({ attributes: { "db.system.name": system, "db.query.text": statement } }).text;
    expect(sql("postgresql", "/* user's orders */ SELECT 1 WHERE note = 'from secret'")).toBe("read from postgres (SELECT)");
    expect(sql("postgresql", "SELECT $$it's from secret$$, $x$from secret$x$ FROM notes")).toBe("read from postgres (SELECT notes)");
    expect(sql("mysql", "# user's orders\nSELECT 'from secret' FROM notes")).toBe("read from mysql (SELECT notes)");
    // Whether a backslash escapes a quote depends on the database and its settings.
    expect(sql("mysql", "CALL log_note('it\\'s from secret')")).toBe("used mysql (CALL)");
    expect(sql("mysql", "SELECT 'it\\'s from secret' AS x FROM notes")).toBe("read from mysql (SELECT)");
    expect(sql("mysql", 'SELECT "it\\"s from secret"')).toBe("read from mysql (SELECT)");
    expect(sql("postgresql", "SELECT 'C:\\', 'from secret'")).toBe("read from postgres (SELECT)");
    expect(sql("postgresql", "SELECT 'C:\\temp' FROM notes")).toBe("read from postgres (SELECT notes)");
    expect(only(httpClient("https://hooks.example.com/services/secret?token=secret")).text).toBe("called hooks.example.com (POST)");
  });
});

describe("journey targets", () => {
  it("say what was used and where, by the names the map uses", () => {
    expect(only(ioredis("get a")).target).toEqual({ kind: "cache", tech: "redis", label: "redis", host: "localhost", port: 6379 });
    expect(only(pg("SELECT 1")).target).toEqual({ kind: "database", tech: "postgres", label: "postgres", host: "localhost", port: 5432 });
    expect(only({ attributes: { "db.system": "mariadb", "net.peer.name": "db", "net.peer.port": "3306" } })).toMatchObject({
      text: "used mariadb",
      target: { kind: "database", tech: "mysql", label: "mariadb", host: "db", port: 3306 },
    });
    expect(only({ attributes: { "db.system.name": "valkey", "db.query.text": "GET a" } })).toMatchObject({
      kind: "cache",
      text: "read a from valkey",
      target: { tech: "redis" },
    });
    expect(only(kafka("process")).target).toEqual({ kind: "queue", tech: "kafka", label: "orders" });
    expect(only({ ...sqsReceive, traceId: T1 }).target).toEqual({ kind: "queue", tech: "sqs", label: "emails", host: "localhost", port: 4566 });
    expect(only(httpClient("https://api.stripe.com/v1")).target).toEqual({
      kind: "external",
      tech: "http",
      label: "api.stripe.com",
      host: "api.stripe.com",
      port: 443,
    });
    expect(only({ attributes: { "rpc.system": "aws-api", "rpc.service": "S3", "rpc.method": "GetObject" } }).target).toEqual({
      kind: "external",
      tech: "s3",
      label: "S3",
    });
    expect(only(httpServer()).target).toBeUndefined();
  });

  it("new names win over old ones when a span carries both", () => {
    expect(
      only({
        attributes: { "db.system": "redis", "db.system.name": "postgresql", "db.query.text": "SELECT 1", "net.peer.name": "old", "server.address": "new" },
      }),
    ).toMatchObject({ kind: "database", target: { tech: "postgres", host: "new" } });
  });
});

describe("journey shape", () => {
  // POST /users → postgres → redis → SQS → a worker in its own trace, linked back.
  const server = span({ ...httpServer(), service: "user-service", spanId: "server", parentSpanId: "auxin", durationMs: 40 });
  const child = (p: Part) => span({ service: "user-service", parentSpanId: "server", ...p });
  const send = child({ ...sqsSend, spanId: "send", startMs: 20, durationMs: 6 });
  const receive = span({ ...sqsReceive, spanId: "receive", startMs: 366, durationMs: 4, links: [{ traceId: T1, spanId: "send" }] });

  it("tells a request's story in order", () => {
    const steps = buildJourney(
      [
        receive,
        send,
        child({ ...ioredis("set user:42 [1 other arguments]"), startMs: 12 }),
        child({ ...pg("INSERT INTO users(name) VALUES($1)"), startMs: 2, durationMs: 8 }),
        server,
      ],
      [T1.toUpperCase()],
    );
    expect(steps.map((s) => [s.depth, s.kind, s.service, s.text])).toEqual([
      [0, "received", "user-service", "received POST /users"],
      [1, "database", "user-service", "saved in postgres (INSERT users)"],
      [1, "cache", "user-service", "stored user:42 in redis"],
      [1, "sent", "user-service", 'sent a message to "emails" (SQS)'],
      [2, "wait", "user-service", 'waited 340 ms in "emails"'],
      [2, "picked-up", "email-worker", 'picked up a message from "emails" (SQS)'],
    ]);
    expect(steps.every((s) => s.state === "ok" && s.count === 1)).toBe(true);
    expect(steps[1]).toMatchObject({ parentId: steps[0].id, startMs: 2, endMs: 10 });
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
  });

  it("queue_wait_is_shown", () => {
    const wait = (startMs: number, durationMs = 5) => buildJourney([server, send, { ...receive, startMs, durationMs }], [T1]).find((s) => s.kind === "wait");
    expect(wait(366)).toMatchObject({
      startMs: 26,
      endMs: 366,
      state: "ok",
      text: 'waited 340 ms in "emails"',
      target: { tech: "sqs", label: "emails" },
      spans: [],
    });
    expect(wait(2726)?.text).toBe('waited 2.7 s in "emails"');
    expect(wait(26)).toBeUndefined();
    expect(wait(20)).toBeUndefined();
  });

  it("a long poll counts from when the message was sent, not from when the worker began listening", () => {
    const steps = buildJourney([server, send, { ...receive, startMs: -15_000, durationMs: 15_030 }], [T1]);
    expect(steps.find((s) => s.kind === "picked-up")).toMatchObject({ startMs: 26, endMs: 30 });
  });

  it("unread_message", () => {
    const later = child({ ...ioredis("del draft:42"), startMs: 30 });
    const steps = buildJourney([server, send, later], [T1]);
    expect(steps.map((s) => s.kind)).toEqual(["received", "sent", "cache", "wait"]);
    expect(steps[3]).toMatchObject({
      parentId: steps[1].id,
      state: "running",
      startMs: 26,
      endMs: null,
      text: "nobody seen picking it up yet",
      target: { label: "emails" },
      spans: [],
    });
    // A message that was never accepted isn't waiting for anyone.
    const failed = buildJourney([server, { ...send, status: "error", statusMessage: "AccessDenied" }], [T1]);
    expect(failed[failed.length - 1]).toMatchObject({ kind: "sent", state: "error", error: "AccessDenied" });
  });

  it("an event to connected browsers isn't a message that waits in a queue", () => {
    const steps = buildJourney(
      [
        server,
        child({ ...socket("producer", "news"), spanId: "emit", startMs: 5 }),
        // What the code did once the browsers had answered.
        child({ ...pg("UPDATE deliveries SET seen = true"), parentSpanId: "emit", startMs: 30 }),
      ],
      [T1],
    );
    expect(steps.map((s) => [s.depth, s.text, s.target?.kind])).toEqual([
      [0, "received POST /users", undefined],
      [1, 'sent "news" over socket.io', undefined],
      [2, "saved in postgres (UPDATE deliveries)", "database"],
    ]);
    expect(only(socket("consumer", "chat")).target).toBeUndefined();
  });

  it("a message to a phone isn't one that waits in a queue, but one to a topic is", () => {
    const publish = (to: string) =>
      buildJourney(
        [
          server,
          child({ ...snsPublish(to), spanId: "publish", startMs: 5, durationMs: 9 }),
          child({ ...httpClient("http://localhost:4566/"), parentSpanId: "publish", startMs: 6 }),
        ],
        [T1],
      );
    const steps = publish("+15550100");
    expect(steps.map((s) => [s.text, s.state, s.spans.length])).toEqual([
      ["received POST /users", "ok", 1],
      ["sent a message to a phone (SNS)", "ok", 2],
    ]);
    expect(JSON.stringify(steps.map((s) => ({ ...s, spans: [] })))).not.toContain("5550100");
    expect(texts(publish("arn:aws:sns:us-east-1:000000000000:signups"))).toEqual([
      "user-service: received POST /users",
      'user-service: sent a message to "signups" (SNS)',
      "user-service: nobody seen picking it up yet",
    ]);
  });

  it("client_and_server_of_one_call_are_one_stop", () => {
    const call = span({ ...httpClient("http://localhost:4001/charge"), spanId: "call", parentSpanId: "root", startMs: 5, durationMs: 30 });
    const steps = buildJourney(
      [
        span({ ...httpServer("/orders"), spanId: "root", durationMs: 50 }),
        call,
        span({ ...httpServer("/charge"), spanId: "handler", parentSpanId: "call", service: "billing", startMs: 8, durationMs: 20 }),
        span({ ...pg("SELECT * FROM cards"), parentSpanId: "handler", service: "billing", startMs: 9 }),
      ],
      [T1],
    );
    expect(steps.map((s) => [s.depth, s.service, s.text])).toEqual([
      [0, "api", "received POST /orders"],
      [1, "billing", "received POST /charge"],
      [2, "billing", "read from postgres (SELECT cards)"],
    ]);
    expect(steps[1]).toMatchObject({ startMs: 8, endMs: 28 });
    expect(steps[1].spans.map((s) => s.spanId)).toEqual(["call", "handler"]);
  });

  it("a call answered twice is two stops beside each other", () => {
    const answer = (service: string, startMs: number) => span({ ...httpServer("/hook"), parentSpanId: "call", service, startMs });
    const steps = buildJourney([span({ ...httpClient("http://localhost:4001/hook"), spanId: "call" }), answer("a", 1), answer("b", 2)], [T1]);
    expect(steps.map((s) => [s.depth, s.service, s.spans.length])).toEqual([
      [0, "a", 2],
      [0, "b", 1],
    ]);
  });

  it("a failure on either side of a call shows, with the reason", () => {
    const call = (p: Part, answer: Part) =>
      buildJourney(
        [
          span({ ...httpClient("http://localhost:4001/charge", "404"), spanId: "call", ...p }),
          span({ ...httpServer("/charge", "500"), parentSpanId: "call", startMs: 1, ...answer }),
        ],
        [T1],
      )[0];
    expect(call({ status: "error" }, {})).toMatchObject({ kind: "received", state: "error", error: "HTTP 404" });
    expect(call({ status: "error" }, { status: "error" })).toMatchObject({ state: "error", error: "HTTP 500" });
    expect(call({}, { status: "error", statusMessage: "card declined" })).toMatchObject({ state: "error", error: "card declined" });
    expect(only({ status: "error", attributes: { "error.type": "ECONNREFUSED" } }).error).toBe("ECONNREFUSED");
    expect(only({ status: "error" })).toMatchObject({ state: "error", error: undefined });
  });

  it("repeated_commands_collapse", () => {
    const commands = Array.from({ length: 300 }, (_, i) =>
      child({ ...ioredis(i % 2 ? `get job:${i}` : `hset job:${i} state [1 other arguments]`), startMs: 1 + i, durationMs: 0.5 }),
    );
    const steps = buildJourney([server, ...commands], [T1]);
    expect(steps).toHaveLength(2);
    expect(steps[1]).toMatchObject({ kind: "cache", count: 300, text: "ran commands in redis", startMs: 1, endMs: 300.5, state: "ok" });
    expect(steps[1].spans).toHaveLength(300);

    commands[100] = { ...commands[100], status: "error", statusMessage: "READONLY" };
    const withFailure = buildJourney([server, ...commands], [T1]);
    expect(withFailure.map((s) => [s.state, s.count])).toEqual([
      ["ok", 1],
      ["ok", 100],
      ["error", 1],
      ["ok", 199],
    ]);
  });

  it("collapses only real repetition", () => {
    const run = (queries: string[], make = pg) => buildJourney([server, ...queries.map((q, i) => child({ ...make(q), startMs: 1 + i }))], [T1]).slice(1);
    // The same query for every row is one line that keeps its words.
    expect(run(Array(40).fill("SELECT * FROM items WHERE id = $1"))).toMatchObject([{ count: 40, text: "read from postgres (SELECT items)" }]);
    // A transaction's statements each say something different.
    expect(run(["BEGIN", "INSERT INTO a", "INSERT INTO b", "UPDATE c", "DELETE FROM d", "COMMIT"])).toHaveLength(6);
    // A few commands are worth reading one by one.
    expect(run(["get a", "set b", "del c"], ioredis)).toHaveLength(3);
    // Two Redis servers are two places.
    const cache = (port: string, startMs: number) => {
      const p = ioredis("get a");
      return child({ ...p, attributes: { ...p.attributes, "server.port": port }, startMs });
    };
    expect(buildJourney([server, ...[1, 2, 3, 4].map((i) => cache("6379", i)), ...[5, 6, 7, 8].map((i) => cache("6380", i))], [T1])).toHaveLength(9);
  });

  it("a command that led to another step keeps its own line, so that step still has its parent", () => {
    const commands = Array.from({ length: 12 }, (_, i) => child({ ...ioredis(`get job:${i}`), spanId: `cmd${i}`, startMs: 1 + i }));
    const proxy = span({ name: "look up shard", kind: "internal", service: "redis-proxy", parentSpanId: "cmd5", startMs: 6 });
    const steps = buildJourney([server, ...commands, proxy], [T1]);
    expect(steps.map((s) => s.count)).toEqual([1, 5, 1, 1, 6]);
    expect(steps.find((s) => s.service === "redis-proxy")).toMatchObject({ parentId: steps[2].id, depth: 2 });
  });

  it("missing_parent_still_shows", () => {
    const steps = buildJourney(
      [span({ ...pg("SELECT 1"), parentSpanId: "never-arrived" }), { ...receive, links: [{ traceId: T1, spanId: "never-arrived" }] }],
      [T1],
    );
    expect(steps.map((s) => [s.depth, s.parentId, s.kind])).toEqual([
      [0, null, "database"],
      [0, null, "picked-up"],
    ]);
  });

  it("follows a chain of queues, and each reader of one message", () => {
    const steps = buildJourney(
      [
        span({ ...kafka("send"), spanId: "send1" }),
        span({ ...kafka("process"), spanId: "read1", parentSpanId: "send1", service: "billing", startMs: 11, durationMs: 9 }),
        span({ ...kafka("process"), spanId: "read2", parentSpanId: "send1", service: "search", startMs: 21 }),
        span({ ...kafka("send", "invoices"), spanId: "send2", parentSpanId: "read1", service: "billing", startMs: 15 }),
        span({ ...kafka("process", "invoices"), traceId: T3, service: "mailer", startMs: 26, links: [{ traceId: T1, spanId: "send2" }] }),
      ],
      [T1],
    );
    expect(steps.map((s) => `${"  ".repeat(s.depth)}${s.service}: ${s.text}`)).toEqual([
      'api: sent a message to "orders" (Kafka)',
      '  api: waited 10 ms in "orders"',
      '  billing: picked up a message from "orders" (Kafka)',
      '    billing: sent a message to "invoices" (Kafka)',
      '      billing: waited 10 ms in "invoices"',
      '      mailer: picked up a message from "invoices" (Kafka)',
      '  api: waited 20 ms in "orders"',
      '  search: picked up a message from "orders" (Kafka)',
    ]);
  });

  it("one worker failing and trying again is two stops with one wait", () => {
    const read = (startMs: number, status: Span["status"]) => span({ ...kafka("process"), parentSpanId: "send1", service: "billing", startMs, status });
    const steps = buildJourney([span({ ...kafka("send"), spanId: "send1" }), read(11, "error"), read(500, "unset")], [T1]);
    expect(steps.map((s) => [s.kind, s.state])).toEqual([
      ["sent", "ok"],
      ["wait", "ok"],
      ["picked-up", "error"],
      ["picked-up", "ok"],
    ]);
  });

  it("a batch reader shows only this request's messages", () => {
    // kafkajs eachBatch: one poll, a span per message linked to its sender, the work under the poll.
    const worker = (p: Part) => span({ traceId: T2, service: "billing", ...p });
    const steps = buildJourney(
      [
        span({ ...kafka("send"), spanId: "send1" }),
        worker({ ...kafka("poll"), spanId: "poll", startMs: 11, durationMs: 20 }),
        worker({ ...kafka("process"), spanId: "theirs", parentSpanId: "poll", startMs: 11.1, links: [{ traceId: "d".repeat(32), spanId: "other" }] }),
        worker({ ...pg("INSERT INTO other_request"), parentSpanId: "theirs", startMs: 11.2 }),
        worker({ ...kafka("process"), spanId: "ours", parentSpanId: "poll", startMs: 11.3, durationMs: 19, links: [{ traceId: T1, spanId: "send1" }] }),
        worker({ ...pg("INSERT INTO invoices"), parentSpanId: "poll", startMs: 12 }),
      ],
      [T1],
    );
    expect(steps.map((s) => [s.depth, s.text])).toEqual([
      [0, 'sent a message to "orders" (Kafka)'],
      [1, 'waited 10 ms in "orders"'],
      [1, 'picked up a message from "orders" (Kafka)'],
      [2, "saved in postgres (INSERT invoices)"],
    ]);
  });

  it("receiving and processing one message is one stop", () => {
    const steps = buildJourney(
      [
        span({ ...sqsSend, spanId: "send1" }),
        span({ ...sqsReceive, spanId: "receive1", startMs: 11, durationMs: 2, links: [{ traceId: T1, spanId: "send1" }] }),
        span({ ...sqsReceive, name: "emails process", spanId: "process1", parentSpanId: "receive1", startMs: 14, durationMs: 30 }),
      ],
      [T1],
    );
    expect(steps.map((s) => s.kind)).toEqual(["sent", "wait", "picked-up"]);
    expect(steps[2]).toMatchObject({ startMs: 14, endMs: 44 });
    expect(steps[2].spans).toHaveLength(2);
  });

  it("reading a second queue while handling a message is a stop of its own", () => {
    const steps = buildJourney(
      [span({ ...kafka("process"), spanId: "outer", durationMs: 50 }), span({ ...kafka("process", "prices"), parentSpanId: "outer", startMs: 5 })],
      [T1],
    );
    expect(steps.map((s) => [s.depth, s.target?.label])).toEqual([
      [0, "orders"],
      [1, "prices"],
    ]);
  });

  it("ten messages sent by this request and read in one go are all read", () => {
    const sends = Array.from({ length: 10 }, (_, i) => span({ ...sqsSend, spanId: `send${i}`, startMs: i }));
    const steps = buildJourney([...sends, span({ ...sqsReceive, startMs: 50, links: sends.map((s) => ({ traceId: T1, spanId: s.spanId })) })], [T1]);
    expect(steps.filter((s) => s.state === "running")).toEqual([]);
    expect(steps.filter((s) => s.kind === "picked-up")).toHaveLength(1);
  });

  it("a reader that doesn't name its queue takes the name from the message it read", () => {
    // As in fixtures/otel: the worker's span has a link and no messaging attributes.
    const steps = buildJourney(
      [
        span({ ...kafka("send"), spanId: "send1" }),
        span({ name: "orders process", kind: "consumer", service: "worker", traceId: T2, links: [{ traceId: T1, spanId: "send1" }] }),
      ],
      [T1],
    );
    expect(texts(steps)).toEqual(['api: sent a message to "orders" (Kafka)', 'worker: picked up a message from "orders" (Kafka)']);
  });

  it("work done with a message's context counts as reading it, even in the same service", () => {
    const steps = buildJourney(
      [span({ ...sqsSend, spanId: "send1" }), span({ name: "send the email", kind: "internal", parentSpanId: "send1", startMs: 101 })],
      [T1],
    );
    expect(texts(steps)).toEqual(['api: sent a message to "emails" (SQS)', 'api: waited 100 ms in "emails"', "api: send the email"]);
  });

  it("leaves out how a call was made and the framework's own layers", () => {
    const inside = (p: Part) => child({ durationMs: 0.1, ...p });
    const steps = buildJourney(
      [
        server,
        inside({ name: "middleware - jsonParser", kind: "internal", attributes: { "express.name": "jsonParser", "express.type": "middleware" }, startMs: 1 }),
        inside({
          name: "request handler - /users",
          kind: "internal",
          attributes: { "http.route": "/users", "express.type": "request_handler" },
          spanId: "route",
          startMs: 2,
        }),
        inside({ name: "pg-pool.connect", attributes: { "db.system.name": "postgresql" }, spanId: "pool", parentSpanId: "route", startMs: 3 }),
        inside({ name: "pg.connect", attributes: { "db.system.name": "postgresql" }, parentSpanId: "pool", startMs: 3 }),
        inside({ ...pg("INSERT INTO users"), parentSpanId: "route", startMs: 4 }),
        inside({ name: "tcp.connect", kind: "internal", attributes: { "network.transport": "tcp" }, parentSpanId: "route", startMs: 5 }),
        send,
        inside({ ...httpClient("http://localhost:4566/"), spanId: "http", parentSpanId: "send", startMs: 21 }),
        inside({ name: "dns.lookup", parentSpanId: "http", startMs: 21 }),
        receive,
      ],
      [T1],
    );
    expect(steps.map((s) => s.kind)).toEqual(["received", "database", "sent", "wait", "picked-up"]);
    // Nothing is lost: opening a step still shows every span behind it.
    expect(steps.map((s) => s.spans.length)).toEqual([4, 3, 3, 0, 1]);
  });

  it("a job library's own Redis commands are how the message was sent, not a reader of it", () => {
    const steps = buildJourney(
      [
        span({
          name: "add emails",
          kind: "producer",
          spanId: "add",
          durationMs: 5,
          attributes: { "bullmq.queue.name": "emails", "bullmq.job.name": "welcome" },
        }),
        span({ ...ioredis("evalsha 1f2e3d 7"), parentSpanId: "add", startMs: 1 }),
      ],
      [T1],
    );
    expect(steps.map((s) => s.text)).toEqual(['sent a message to "emails" (BullMQ)', "nobody seen picking it up yet"]);
    expect(steps[0].spans).toHaveLength(2);
  });

  it("a message read in a trace that was left out isn't called unread", () => {
    const add = { name: "add emails", kind: "producer" as const, spanId: "add", attributes: { "bullmq.queue.name": "emails" } };
    const redis = { ...ioredis("evalsha 1f2e3d 7"), parentSpanId: "add" };
    // Its reader links to whichever of the message's spans was open when it was sent.
    for (const spans of [
      [span({ ...add, readElsewhere: true }), span(redis)],
      [span(add), span({ ...redis, readElsewhere: true })],
    ])
      expect(texts(buildJourney(spans, [T1]))).toEqual(['api: sent a message to "emails" (BullMQ)']);
  });

  it("what an application asks of BullMQ is a step, with the Redis command it took", () => {
    const steps = buildJourney(
      [
        span({ name: "POST", kind: "server", spanId: "http", durationMs: 9, attributes: { "http.request.method": "POST", "http.route": "/pause" } }),
        span({
          name: "pause emails",
          kind: "internal",
          parentSpanId: "http",
          spanId: "pause",
          durationMs: 5,
          attributes: { "bullmq.queue.name": "emails", "bullmq.queue.operation": "pause" },
        }),
        span({ ...ioredis("evalsha 1f2e3d 7"), parentSpanId: "pause", startMs: 1 }),
      ],
      [T1],
    );
    expect(steps.map((s) => [s.text, s.spans.length])).toEqual([
      ["received POST /pause", 1],
      ["called BullMQ (pause)", 2],
    ]);
  });

  it("a call shorter than a millisecond still takes in how it was made", () => {
    // Node takes start times from a clock of whole milliseconds and durations from an exact one, so
    // what ran inside a call at 100.9 ms that took 0.6 ms can seem to start after it.
    const inside = (outer: Part, inner: Part) =>
      buildJourney([span({ ...outer, spanId: "outer", startMs: 100, durationMs: 0.6 }), span({ ...inner, parentSpanId: "outer", startMs: 101 })], [T1]);
    const job = inside(
      { name: "add emails", kind: "producer", attributes: { "bullmq.queue.name": "emails", "bullmq.job.name": "welcome" } },
      ioredis("evalsha 1f2e3d 7"),
    );
    expect(job.map((s) => [s.text, s.spans.length])).toEqual([
      ['sent a message to "emails" (BullMQ)', 2],
      ["nobody seen picking it up yet", 0],
    ]);
    const orm = { "db.system.name": "mongodb", "db.operation.name": "save", "db.collection.name": "users" };
    const saved = inside({ attributes: orm }, { attributes: { ...orm, "db.operation.name": "insert" } });
    expect(saved.map((s) => [s.text, s.spans.length])).toEqual([["saved in mongodb (save users)", 2]]);
  });

  it("what the application does when a gRPC call answers is its own work", () => {
    const call = child({
      spanId: "grpc",
      startMs: 5,
      durationMs: 9.4,
      attributes: { "rpc.system": "grpc", "rpc.service": "users.Users", "rpc.method": "Get" },
    });
    // The library runs callbacks and stream handlers inside the call's span.
    const callback = [
      child({ ...httpClient("https://api.stripe.com/v1/charges"), parentSpanId: "grpc", startMs: 6 }),
      child({ name: "price the cart", kind: "internal", parentSpanId: "grpc", startMs: 9 }),
      child({ spanId: "next", parentSpanId: "grpc", startMs: 14, attributes: { "rpc.system": "grpc", "rpc.service": "tax.Tax", "rpc.method": "Get" } }),
    ];
    const shown = (spans: Span[]) => buildJourney([server, call, ...spans], [T1]).map((s) => [s.depth, s.service, s.text]);
    expect(shown(callback)).toEqual([
      [0, "user-service", "received POST /users"],
      [1, "user-service", "called users.Users (Get)"],
      [2, "user-service", "called api.stripe.com (POST)"],
      [2, "user-service", "price the cart"],
      [2, "user-service", "called tax.Tax (Get)"],
    ]);
    const grpcServer = span({
      kind: "server",
      service: "users",
      parentSpanId: "grpc",
      startMs: 7,
      attributes: { "rpc.system": "grpc", "rpc.service": "users.Users", "rpc.method": "Get" },
    });
    expect(shown([callback[0], grpcServer])).toEqual([
      [0, "user-service", "received POST /users"],
      [1, "user-service", "called api.stripe.com (POST)"],
      [1, "users", "received users.Users/Get"],
    ]);
    // Only the HTTP call's own target sends spans: the gRPC call must not turn into that.
    const tax = [
      child({ ...httpClient("http://localhost:4002/tax"), spanId: "http", parentSpanId: "grpc", startMs: 6 }),
      span({ ...httpServer("/tax"), service: "billing", parentSpanId: "http", startMs: 7 }),
    ];
    expect(shown(tax).slice(1)).toEqual([
      [1, "user-service", "called users.Users (Get)"],
      [2, "billing", "received POST /tax"],
    ]);
  });

  it("what the sender does when RabbitMQ confirms a message is neither part of sending nor reading it", () => {
    const publish = child({
      name: "publish emails",
      kind: "producer",
      spanId: "publish",
      startMs: 5,
      durationMs: 9.4,
      attributes: { "messaging.system": "rabbitmq", "messaging.destination": "", "messaging.rabbitmq.routing_key": "emails" },
    });
    const confirmed = (startMs: number, p: Part) => child({ parentSpanId: "publish", startMs, ...p });
    const shown = (spans: Span[]) => buildJourney([server, publish, ...spans], [T1]).map((s) => [s.depth, s.service, s.text, s.spans.length]);
    const sent = [
      [0, "user-service", "received POST /users", 1],
      [1, "user-service", 'sent a message to "emails" (RabbitMQ)', 1],
    ];
    const unread = [2, "user-service", "nobody seen picking it up yet", 0];

    // In the callback, on the edge of a clock tick, and after the callback waited for something else.
    for (const startMs of [8, 15, 36]) {
      const update = confirmed(startMs, pg("UPDATE outbox SET sent = true"));
      expect(shown([update])).toEqual([...sent, [2, "user-service", "saved in postgres (UPDATE outbox)", 1], unread]);
      const call = confirmed(startMs, { ...httpClient("http://localhost:4001/audit"), spanId: "call", durationMs: 5 });
      expect(shown([call])).toEqual([...sent, [2, "user-service", "called localhost:4001 (POST)", 1], unread]);
      const answer = span({ ...httpServer("/audit"), service: "audit", parentSpanId: "call", startMs: startMs + 1 });
      expect(shown([call, answer])).toEqual([...sent, [2, "audit", "received POST /audit", 2], unread]);
      // The same with a client that isn't instrumented and passes the context on by hand.
      expect(shown([{ ...answer, parentSpanId: "publish" }])).toEqual([...sent, [2, "audit", "received POST /audit", 1], unread]);
    }

    // A worker's own work with the message's context still means that it has the message.
    const worker = { service: "email-worker", parentSpanId: "publish", startMs: 34.4 };
    for (const p of [{ kind: "consumer" }, { name: "send the email", kind: "internal" }] as Part[]) {
      const steps = buildJourney([server, publish, confirmed(8, pg("UPDATE outbox SET sent = true")), span({ ...p, ...worker })], [T1]);
      expect(steps.slice(2).map((s) => [s.service, s.kind])).toEqual([
        ["user-service", "database"],
        ["user-service", "wait"],
        ["email-worker", p.kind === "consumer" ? "picked-up" : "work"],
      ]);
    }
  });

  it("a gRPC call and the HTTP request it is made of are one step", () => {
    // .NET's gRPC client runs on its HTTP client, and both have spans of their own.
    const names: Attrs[] = [
      { "rpc.system": "grpc", "rpc.service": "users.Users", "rpc.method": "Get" },
      { "rpc.system.name": "grpc", "rpc.method": "users.Users/Get" },
    ];
    for (const rpc of names) {
      const call = child({ spanId: "grpc", startMs: 5, durationMs: 9, attributes: rpc });
      const request = child({ ...httpClient("http://localhost:4001/users.Users/Get"), spanId: "http", parentSpanId: "grpc", startMs: 6, durationMs: 7 });
      const answer = span({ ...httpServer("/users.Users/Get"), service: "users", parentSpanId: "http", startMs: 7 });
      const shown = (spans: Span[]) => buildJourney([server, ...spans], [T1]).map((s) => [s.depth, s.service, s.text, s.spans.length]);
      expect(shown([call, request]).slice(1)).toEqual([[1, "user-service", "called users.Users (Get)", 2]]);
      expect(shown([call, request, answer]).slice(1)).toEqual([[1, "users", "received POST /users.Users/Get", 3]]);
    }
  });

  it("a RabbitMQ message that a framework and its library both tell of is one message", () => {
    const emails = { "messaging.system": "rabbitmq", "messaging.destination.name": "emails" };
    const outer = child({ name: "emails publish", kind: "producer", spanId: "outer", startMs: 5, durationMs: 6, attributes: emails });
    const inner = child({
      name: "publish emails",
      kind: "producer",
      spanId: "inner",
      parentSpanId: "outer",
      startMs: 6,
      durationMs: 3,
      attributes: { "messaging.system": "rabbitmq", "messaging.destination": "", "messaging.rabbitmq.routing_key": "emails" },
    });
    const shown = (spans: Span[]) => buildJourney([server, ...spans], [T1]).map((s) => [s.depth, s.service, s.text]);
    const sent = [1, "user-service", 'sent a message to "emails" (RabbitMQ)'];
    expect(shown([outer, inner]).slice(1)).toEqual([sent, [2, "user-service", "nobody seen picking it up yet"]]);
    for (const parentSpanId of ["outer", "inner"]) {
      const reader = span({ kind: "consumer", service: "email-worker", parentSpanId, startMs: 31, attributes: emails });
      expect(shown([outer, inner, reader]).slice(1)).toEqual([
        sent,
        [2, "user-service", 'waited 20 ms in "emails"'],
        [2, "email-worker", 'picked up a message from "emails" (RabbitMQ)'],
      ]);
    }
    // The sender can be the reader too, and have the message before RabbitMQ confirms it.
    const itself = child({ name: "process emails", kind: "consumer", parentSpanId: "inner", startMs: 8, attributes: emails });
    expect(shown([outer, inner, itself]).slice(1)).toEqual([sent, [2, "user-service", 'picked up a message from "emails" (RabbitMQ)']]);
    // One that couldn't be sent has nobody to wait for.
    expect(shown([{ ...outer, status: "error" }, inner]).slice(1)).toEqual([sent]);

    // Another one, sent when the first was confirmed. The library runs that inside its own span.
    const next = [
      { ...outer, spanId: "outer 2", parentSpanId: "inner", startMs: 7 },
      { ...inner, spanId: "inner 2", parentSpanId: "outer 2", startMs: 8 },
    ];
    const both = [sent, [2, ...sent.slice(1)], [2, "user-service", "nobody seen picking it up yet"], [3, "user-service", "nobody seen picking it up yet"]];
    expect(shown([outer, inner, ...next]).slice(1)).toEqual(both);
    expect(shown([outer, { ...outer, spanId: "outer 2", parentSpanId: "outer", startMs: 8 }]).slice(1)).toEqual(both);
    // The same goes for a message to elsewhere, whatever library sends it.
    for (const [attributes, text] of [
      [{ ...emails, "messaging.destination.name": "audit" }, 'sent a message to "audit" (RabbitMQ)'],
      [{ ...emails, "messaging.system": "kafka" }, 'sent a message to "emails" (Kafka)'],
    ] as const) {
      const other = child({ name: "publish", kind: "producer", parentSpanId: "outer", startMs: 8, attributes });
      expect(shown([outer, other]).slice(1, 3)).toEqual([sent, [2, "user-service", text]]);
    }
  });

  it("tells a message told twice from two messages by the library, whatever the spans are called", () => {
    const send = (spanId: string, parentSpanId: string, startMs: number, scope: string, name = "emails publish") =>
      child({
        name,
        kind: "producer",
        spanId,
        parentSpanId,
        startMs,
        durationMs: 9,
        scope,
        attributes: { "messaging.system": "rabbitmq", "messaging.destination.name": "emails" },
      });
    const reader = span({ kind: "consumer", service: "email-worker", parentSpanId: "inner", startMs: 31, attributes: { "messaging.system": "rabbitmq" } });
    const shown = (spans: Span[]) => buildJourney([server, ...spans], [T1]).map((s) => [s.depth, s.kind, s.spans.length]);
    const [outer, inner] = [send("outer", "server", 5, "bus"), send("inner", "outer", 6, "rabbitmq-client")];
    expect(shown([outer, inner, reader]).slice(1)).toEqual([
      [1, "sent", 2],
      [2, "wait", 0],
      [2, "picked-up", 1],
    ]);
    // Sent when the first was confirmed, by the same library under a name of its own.
    const next = [send("outer 2", "inner", 8, "bus", "welcome publish"), send("inner 2", "outer 2", 9, "rabbitmq-client", "welcome")];
    expect(shown([outer, inner, ...next]).slice(1)).toEqual([
      [1, "sent", 2],
      [2, "sent", 2],
      [2, "wait", 0],
      [3, "wait", 0],
    ]);
  });

  it("the queue's own server taking a message in isn't a reader", () => {
    const localstack = (p: Part) => span({ service: "localstack", parentSpanId: "http", startMs: 22, ...p });
    const steps = buildJourney(
      [
        server,
        send,
        child({ ...httpClient("http://localhost:4566/"), spanId: "http", parentSpanId: "send", startMs: 21, durationMs: 4 }),
        localstack(httpServer("/")),
        localstack({ name: "store the message", kind: "internal" }),
      ],
      [T1],
    );
    expect(steps.map((s) => [s.service, s.kind, s.state])).toEqual([
      ["user-service", "received", "ok"],
      ["user-service", "sent", "ok"],
      ["localstack", "received", "ok"],
      ["localstack", "work", "ok"],
      ["user-service", "wait", "running"],
    ]);
  });

  it("work that links to a message has read it, however soon it began", () => {
    // A queue in the same process, with spans made by hand.
    const work = span({ name: "send the email", kind: "internal", startMs: 0, links: [{ traceId: T1, spanId: "send1" }] });
    expect(texts(buildJourney([span({ ...sqsSend, spanId: "send1", durationMs: 0.2 }), work], [T1]))).toEqual([
      'api: sent a message to "emails" (SQS)',
      "api: send the email",
    ]);
  });

  it("a call made through two instrumented libraries is still one stop", () => {
    const call = httpClient("http://localhost:4001/charge");
    const steps = buildJourney(
      [
        span({ ...httpServer("/orders"), spanId: "root", durationMs: 50 }),
        span({ ...call, spanId: "requests", parentSpanId: "root", startMs: 1, durationMs: 9 }),
        span({ ...call, spanId: "urllib3", parentSpanId: "requests", startMs: 2, durationMs: 7 }),
        span({ ...httpServer("/charge"), parentSpanId: "urllib3", service: "billing", startMs: 3 }),
        span({ ...httpServer("/charge"), parentSpanId: "urllib3", service: "billing-copy", startMs: 4 }),
      ],
      [T1],
    );
    expect(steps.map((s) => [s.depth, s.service, s.spans.length])).toEqual([
      [0, "api", 1],
      [1, "billing", 3],
      [1, "billing-copy", 1],
    ]);
  });

  it("an ORM and its driver are one step", () => {
    const orm = { "db.system.name": "mongodb", "db.operation.name": "save", "db.collection.name": "users" };
    const steps = buildJourney(
      [
        span({ name: "mongoose.User.save", spanId: "orm", durationMs: 5, attributes: orm }),
        span({ name: "insert users", parentSpanId: "orm", startMs: 1, attributes: { ...orm, "db.operation.name": "insert" } }),
      ],
      [T1],
    );
    expect(steps).toMatchObject([{ text: "saved in mongodb (save users)", endMs: 5 }]);
  });

  it("an ORM that doesn't say where its server is takes the address from its driver", () => {
    const orm = { name: "prisma:client:db_query", spanId: "orm", durationMs: 5 };
    const said = { "db.system.name": "postgresql", "db.query.text": "SELECT 1" };
    const target = (attributes: Attrs, inner: Part) =>
      buildJourney([span({ ...orm, attributes }), span({ ...inner, parentSpanId: "orm", startMs: 1 })], [T1]).map((s) => s.target);
    expect(target(said, pg("SELECT 1"))).toEqual([{ kind: "database", tech: "postgres", label: "postgres", host: "localhost", port: 5432 }]);
    // What it says itself counts, and another server's address never does.
    expect(target({ ...said, "server.address": "db" }, pg("SELECT 1"))).toMatchObject([{ host: "db" }]);
    const queue = { "messaging.system": "bullmq", "messaging.destination.name": "emails" };
    const sent = buildJourney([span({ ...orm, kind: "producer", attributes: queue }), span({ ...ioredis("EVALSHA"), parentSpanId: "orm", startMs: 1 })], [T1]);
    expect(sent[0].target).toEqual({ kind: "queue", tech: "bullmq", label: "emails" });
  });

  it("a hidden layer that failed shows, unless the step above already failed", () => {
    const retried = (parent: Span["status"]) =>
      buildJourney(
        [
          span({ ...sqsReceive, traceId: T1, spanId: "poll", durationMs: 9, status: parent }),
          span({ ...httpClient("http://localhost:4566/", "503"), service: "email-worker", parentSpanId: "poll", startMs: 1, status: "error" }),
        ],
        [T1],
      ).map((s) => [s.kind, s.error]);
    expect(retried("unset")).toEqual([
      ["picked-up", undefined],
      ["called", "HTTP 503"],
    ]);
    expect(retried("error")).toEqual([["picked-up", "HTTP 503"]]);
  });

  it("a retry that worked is a step that succeeded, with the attempt that failed under it", () => {
    const attempt = (startMs: number, status: string) =>
      span({ ...httpClient("http://localhost:4566/", status), parentSpanId: "put", startMs, status: status === "200" ? "unset" : "error" });
    const put = {
      name: "S3.PutObject",
      spanId: "put",
      durationMs: 30,
      attributes: { "rpc.system": "aws-api", "rpc.service": "S3", "rpc.method": "PutObject" },
    };
    const shown = (spans: Span[]) => buildJourney(spans, [T1]).map((s) => [s.depth, s.text, s.state, s.error, s.spans.length]);
    expect(shown([span(put), attempt(1, "503"), attempt(9, "200")])).toEqual([
      [0, "called S3 (PutObject)", "ok", undefined, 2],
      [1, "called localhost:4566 (POST)", "error", "HTTP 503", 1],
    ]);
    // When it never worked, the attempts say why the step failed.
    expect(shown([span({ ...put, status: "error" }), attempt(1, "503"), attempt(9, "500")])).toEqual([[0, "called S3 (PutObject)", "error", "HTTP 503", 3]]);

    const mongo = (operation: string) => ({ "db.system.name": "mongodb", "db.operation.name": operation, "db.collection.name": "users" });
    const driver = (startMs: number, p: Part) => span({ parentSpanId: "orm", startMs, attributes: mongo("insert"), ...p });
    expect(
      shown([
        span({ name: "mongoose.User.save", spanId: "orm", durationMs: 30, attributes: mongo("save") }),
        driver(1, { status: "error", statusMessage: "not primary" }),
        driver(9, {}),
      ]),
    ).toEqual([
      [0, "saved in mongodb (save users)", "ok", undefined, 2],
      [1, "saved in mongodb (insert users)", "error", "not primary", 1],
    ]);
  });

  it("a service that was asked twice answered twice, and an attempt that never reached it isn't its doing", () => {
    const call = (spanId: string, startMs: number, durationMs: number, p: Part = {}) =>
      span({ ...httpClient("http://localhost:4001/charge"), spanId, parentSpanId: "outer", startMs, durationMs, ...p });
    const answer = (parentSpanId: string, startMs: number, p: Part = {}) => span({ ...httpServer("/charge"), service: "billing", parentSpanId, startMs, ...p });
    const root = span({ ...httpServer("/orders"), spanId: "root", durationMs: 50 });
    const outer = call("outer", 1, 40, { parentSpanId: "root" });
    const shown = (spans: Span[]) => buildJourney([root, outer, ...spans], [T1]).map((s) => [s.depth, s.service, s.kind, s.state]);

    expect(shown([call("one", 2, 5, { status: "error" }), answer("one", 3, { status: "error" }), call("two", 10, 5), answer("two", 11)])).toEqual([
      [0, "api", "received", "ok"],
      [1, "billing", "received", "error"],
      [1, "billing", "received", "ok"],
    ]);
    expect(shown([call("one", 2, 5, { status: "error", statusMessage: "ECONNREFUSED" }), call("two", 10, 5), answer("two", 11)])).toEqual([
      [0, "api", "received", "ok"],
      [1, "api", "called", "error"],
      [1, "billing", "received", "ok"],
    ]);
  });

  it("what a service did for a call is under its step, even when it took the call itself as the parent", () => {
    // The handler restored the caller's context by hand, so its spans don't name its own server span.
    const theirs = (p: Part) => span({ service: "billing", ...p });
    const steps = buildJourney(
      [
        span({ ...httpServer("/orders"), spanId: "root", durationMs: 50 }),
        span({ ...httpClient("http://localhost:4001/charge"), spanId: "call", parentSpanId: "root", startMs: 1, durationMs: 40 }),
        span({ name: "tcp.connect", kind: "internal", parentSpanId: "call", startMs: 2, status: "error", statusMessage: "ECONNREFUSED" }),
        theirs({ ...httpServer("/charge"), parentSpanId: "call", startMs: 3, durationMs: 30 }),
        theirs({ name: "charge card", kind: "internal", spanId: "charge", parentSpanId: "call", startMs: 4, durationMs: 20 }),
        theirs({ ...pg("INSERT INTO charges"), parentSpanId: "charge", startMs: 5 }),
        theirs({ ...pg("UPDATE cards SET used = true"), parentSpanId: "call", startMs: 30, status: "error" }),
      ],
      [T1],
    );
    expect(steps.map((s) => `${"  ".repeat(s.depth)}${s.service}: ${s.text}`)).toEqual([
      "api: received POST /orders",
      "  api: tcp.connect",
      "  billing: received POST /charge",
      "    billing: charge card",
      "      billing: saved in postgres (INSERT charges)",
      "    billing: saved in postgres (UPDATE cards)",
    ]);
  });

  it("puts the request's own trace first", () => {
    const steps = buildJourney([span({ name: "cron", kind: "internal", traceId: T2, startMs: -50 }), server], [T1.toUpperCase()]);
    expect(texts(steps)).toEqual(["user-service: received POST /users", "api: cron"]);
  });

  it("waiting before a step and waiting after it are different steps", () => {
    // A worker that restores the message's context sends to a second queue, which nobody reads.
    const steps = buildJourney(
      [span({ ...sqsSend, spanId: "send1" }), span({ ...kafka("send", "invoices"), service: "worker", parentSpanId: "send1", startMs: 101 })],
      [T1],
    );
    expect(steps.map((s) => s.text)).toEqual([
      'sent a message to "emails" (SQS)',
      'waited 100 ms in "emails"',
      'sent a message to "invoices" (Kafka)',
      "nobody seen picking it up yet",
    ]);
    expect(new Set(steps.map((s) => s.id)).size).toBe(4);
  });

  it("reading a message from another request's work stays in the story, without that work", () => {
    // Trace 2 handled a message from a request that isn't here, then sent the one trace 3 reads.
    const theirs = [
      span({ ...kafka("process"), traceId: T2, spanId: "read2", service: "billing", links: [{ traceId: T1, spanId: "gone" }] }),
      span({ ...kafka("send", "invoices"), traceId: T2, spanId: "send2", parentSpanId: "read2", service: "billing", startMs: 1 }),
      span({ ...ioredis("set theirs 1"), traceId: T2, parentSpanId: "read2", service: "billing", startMs: 2 }),
    ];
    const mine = (p: Part) => span({ traceId: T3, service: "mailer", ...p });
    const read: Part = { name: "read", kind: "consumer", spanId: "read3", startMs: 10, links: [{ traceId: T2, spanId: "send2" }] };
    const work = mine({ ...pg("INSERT INTO invoices"), parentSpanId: "read3", startMs: 11 });
    const outline = (spans: Span[]) => buildJourney([...theirs, ...spans], [T3]).map((s) => [s.depth, s.text]);

    expect(outline([mine(read), work])).toEqual([
      [0, 'picked up a message from "invoices" (Kafka)'],
      [1, "saved in postgres (INSERT invoices)"],
    ]);
    const inbox = mine({ ...httpServer("/inbox"), spanId: "inbox", startMs: 5, durationMs: 20 });
    expect(outline([inbox, mine({ ...read, parentSpanId: "inbox" }), work])).toEqual([
      [0, "received POST /inbox"],
      [1, 'picked up a message from "invoices" (Kafka)'],
      [2, "saved in postgres (INSERT invoices)"],
    ]);
  });

  it("reading what other requests sent stays under the request that read it", () => {
    const order = (traceId: string, startMs: number) => [
      span({ ...httpServer("/orders"), traceId, spanId: "order", startMs, durationMs: 9 }),
      span({ ...kafka("send", "inbox"), traceId, spanId: "send", parentSpanId: "order", startMs: startMs + 1 }),
    ];
    const mine = (p: Part) => span({ traceId: T3, service: "mailer", ...p });
    const links = [T1, T2].map((traceId) => ({ traceId, spanId: "send" }));
    const steps = buildJourney(
      [
        ...order(T1, 0),
        ...order(T2, 20),
        mine({ ...httpServer("/inbox"), spanId: "inbox", startMs: 100, durationMs: 20 }),
        mine({ ...kafka("process", "inbox"), spanId: "read", parentSpanId: "inbox", startMs: 101, durationMs: 9, links }),
        mine({ ...pg("SELECT * FROM inbox"), parentSpanId: "read", startMs: 102 }),
      ],
      [T3],
    );
    expect(steps.map((s) => `${"  ".repeat(s.depth)}${s.service}: ${s.text}`)).toEqual([
      "mailer: received POST /inbox",
      '  mailer: picked up a message from "inbox" (Kafka)',
      "    mailer: read from postgres (SELECT inbox)",
      "api: received POST /orders",
      '  api: sent a message to "inbox" (Kafka)',
      "api: received POST /orders",
      '  api: sent a message to "inbox" (Kafka)',
    ]);
  });

  it("a worker's own journey says who sent its message and how long that waited", () => {
    const steps = buildJourney(
      [
        span({ ...httpServer("/orders"), spanId: "order", durationMs: 9 }),
        span({ ...kafka("send"), spanId: "send1", parentSpanId: "order", startMs: 1 }),
        span({ ...kafka("process"), traceId: T2, service: "billing", spanId: "read", startMs: 50, links: [{ traceId: T1, spanId: "send1" }] }),
        span({ ...pg("INSERT INTO invoices"), traceId: T2, service: "billing", parentSpanId: "read", startMs: 51 }),
      ],
      [T2],
    );
    expect(steps.map((s) => `${"  ".repeat(s.depth)}${s.service}: ${s.text}`)).toEqual([
      "api: received POST /orders",
      '  api: sent a message to "orders" (Kafka)',
      '    api: waited 48 ms in "orders"',
      '    billing: picked up a message from "orders" (Kafka)',
      "      billing: saved in postgres (INSERT invoices)",
    ]);
  });

  it("reading the answer to this request's own message follows the work that sent it", () => {
    const worker = (p: Part) => span({ traceId: T2, service: "worker", ...p });
    const steps = buildJourney(
      [
        span({ ...httpServer("/quote"), spanId: "root", durationMs: 90 }),
        span({ ...kafka("send", "quotes"), spanId: "ask", parentSpanId: "root", startMs: 1 }),
        worker({ ...kafka("process", "quotes"), spanId: "work", startMs: 2, durationMs: 20, links: [{ traceId: T1, spanId: "ask" }] }),
        worker({ ...kafka("send", "answers"), spanId: "answer", parentSpanId: "work", startMs: 9 }),
        span({ ...kafka("process", "answers"), parentSpanId: "root", startMs: 10, links: [{ traceId: T2, spanId: "answer" }] }),
      ],
      [T1],
    );
    expect(steps.map((s) => [s.depth, s.text])).toEqual([
      [0, "received POST /quote"],
      [1, 'sent a message to "quotes" (Kafka)'],
      [2, 'picked up a message from "quotes" (Kafka)'],
      [3, 'sent a message to "answers" (Kafka)'],
      [4, 'picked up a message from "answers" (Kafka)'],
    ]);
  });

  it("without a trace of its own, every span belongs", () => {
    expect(buildJourney([receive], [])).toHaveLength(1);
    expect(buildJourney([], [T1])).toEqual([]);
  });
});

describe("steps that are still running", () => {
  const open = (p: Part) => span({ inProgress: true, durationMs: 0, ...p });
  const shown = (spans: Span[]) => buildJourney(spans, [T1]).map((s) => [s.depth, s.service, s.kind, s.state, s.endMs]);
  const failed = { status: "error" as const, statusMessage: "The service stopped before this finished" };

  it("a step runs until its end arrives, and what it did so far is under it", () => {
    const send = span({ ...sqsSend, spanId: "send", parentSpanId: "server", startMs: 20, durationMs: 6 });
    const work = (p: Part) => span({ traceId: T2, service: "email-worker", ...p });
    const spans = [
      open({ ...httpServer(), spanId: "server" }),
      // Long after the server span began, though that has a length of 0 for now.
      span({ ...pg("INSERT INTO users(name) VALUES($1)"), parentSpanId: "server", startMs: 12, durationMs: 5 }),
      send,
      work({ ...kafka("process", "emails"), spanId: "job", startMs: 366, durationMs: 0, inProgress: true, links: [{ traceId: T1, spanId: "send" }] }),
      work({ ...httpClient("https://mail.example/send"), parentSpanId: "job", startMs: 900, durationMs: 0, inProgress: true }),
    ];
    expect(shown(spans)).toEqual([
      [0, "api", "received", "running", null],
      [1, "api", "database", "ok", 17],
      [1, "api", "sent", "ok", 26],
      [2, "api", "wait", "ok", 366],
      [2, "email-worker", "picked-up", "running", null],
      [3, "email-worker", "called", "running", null],
    ]);
    const ended = spans.map((s) => (s.spanId === "job" ? { ...s, ...failed, inProgress: false, durationMs: 700 } : s));
    expect(buildJourney(ended, [T1])[4]).toMatchObject({ state: "error", endMs: 1066, error: "The service stopped before this finished" });
  });

  it("a call that is still going on takes in how it is made, and isn't a message to wait for yet", () => {
    const inside = (p: Part) => span({ parentSpanId: "outer", startMs: 300, ...p });
    expect(shown([open({ ...sqsSend, spanId: "outer" }), inside(httpClient("http://localhost:4566/"))])).toEqual([[0, "api", "sent", "running", null]]);
    const orm = { "db.system.name": "mongodb", "db.operation.name": "save", "db.collection.name": "users" };
    expect(shown([open({ spanId: "outer", attributes: orm }), inside({ attributes: orm })])).toEqual([[0, "api", "database", "running", null]]);
    // Read before the sender was told that it was sent.
    expect(shown([open({ ...kafka("send"), spanId: "outer" }), inside({ ...kafka("process"), service: "billing" })])).toEqual([
      [0, "api", "sent", "running", null],
      [1, "billing", "picked-up", "ok", 301],
    ]);
  });

  it("the service that was called is what runs, whether or not the caller still waits", () => {
    const call = { ...httpClient("http://localhost:4001/charge"), spanId: "call" };
    const answer = { ...httpServer("/charge"), service: "billing", parentSpanId: "call", startMs: 3 };
    expect(shown([span({ ...call, durationMs: 9, ...failed }), open(answer)])).toEqual([[0, "billing", "received", "running", null]]);
    expect(shown([open(call), span({ ...answer, durationMs: 4 })])).toEqual([[0, "billing", "received", "ok", 7]]);
  });

  it("running commands aren't folded into a run of finished ones", () => {
    const commands = Array.from({ length: 6 }, (_, i) => span({ ...ioredis("get a"), startMs: i }));
    expect(buildJourney([...commands, open({ ...ioredis("brpop jobs 0"), startMs: 9 })], [T1]).map((s) => [s.count, s.state])).toEqual([
      [6, "ok"],
      [1, "running"],
    ]);
  });
});

describe("work that failed in the end", () => {
  const sent = (queue: string, p: Part = {}) => span({ ...kafka("send", queue), spanId: "sent", ...p });
  /** A worker reads what was sent, once per call. */
  const read = (queue: string, startMs: number, state: "ok" | "failed" | "running", p: Part = {}) =>
    span({
      ...kafka("process", queue),
      parentSpanId: "sent",
      service: "worker",
      startMs,
      durationMs: state === "running" ? 0 : 5,
      inProgress: state === "running",
      status: state === "failed" ? "error" : "unset",
      ...p,
    });
  const id = (value: string, queue = "emails"): Part => ({ attributes: { ...kafka("process", queue).attributes, "messaging.message.id": value } });
  const failed = (...spans: Span[]) => failedWork(buildJourney(spans, [T1])).map((s) => [s.service, s.target?.label ?? s.text, s.startMs, s.state]);

  it("is a message whose last attempt failed, however many there were", () => {
    expect(failed(sent("emails"), read("emails", 10, "failed"))).toEqual([["worker", "emails", 10, "error"]]);
    expect(failed(sent("emails"), read("emails", 10, "failed"), read("emails", 20, "failed"))).toEqual([["worker", "emails", 20, "error"]]);
    expect(failed(sent("emails"), read("emails", 10, "failed"), read("emails", 20, "ok"))).toEqual([]);
    // Delivered again although it had been handled.
    expect(failed(sent("emails"), read("emails", 10, "ok"), read("emails", 20, "failed"))).toEqual([["worker", "emails", 20, "error"]]);
    expect(failed(sent("emails"))).toEqual([]);
    // Its sender isn't known.
    expect(failed(read("emails", 10, "failed", { parentSpanId: null }))).toEqual([["worker", "emails", 10, "error"]]);
  });

  it("goes by which attempt began last, and then by which ended last", () => {
    // The first one took so long that the queue gave the message to another reader.
    expect(failed(sent("emails"), read("emails", 10, "failed", { durationMs: 500 }), read("emails", 40, "ok"))).toEqual([]);
    const [quick, slow] = [{ durationMs: 0.2 }, { durationMs: 0.9 }];
    expect(failed(sent("emails"), read("emails", 10, "ok", slow), read("emails", 10, "failed", quick))).toEqual([]);
    expect(failed(sent("emails"), read("emails", 10, "failed", slow), read("emails", 10, "ok", quick))).toEqual([["worker", "emails", 10, "error"]]);
  });

  it("is also a message that is still being handled, unless it was handled since", () => {
    expect(failed(sent("emails"), read("emails", 10, "failed"), read("emails", 20, "running"))).toEqual([["worker", "emails", 20, "running"]]);
    expect(failed(sent("emails"), read("emails", 10, "running"), read("emails", 20, "ok"))).toEqual([]);
  });

  it("each worker answers for itself, and for every message", () => {
    const other = { service: "billing" };
    expect(failed(sent("emails"), read("emails", 10, "failed"), read("emails", 20, "ok", other))).toEqual([["worker", "emails", 10, "error"]]);
    // Two messages to one queue.
    const second = { spanId: "sent2", startMs: 2 };
    expect(failed(sent("emails"), sent("emails", second), read("emails", 10, "failed"), read("emails", 20, "ok", { parentSpanId: "sent2" }))).toEqual([
      ["worker", "emails", 10, "error"],
    ]);
    // Further down the line: the first worker did its part.
    const next = [
      sent("mails", { spanId: "next", parentSpanId: "done", service: "worker", startMs: 12 }),
      read("mails", 30, "failed", { parentSpanId: "next" }),
    ];
    expect(failed(sent("emails"), read("emails", 10, "ok", { spanId: "done" }), ...next)).toEqual([["worker", "mails", 30, "error"]]);
  });

  it("each consumer group of a service answers for itself, also through its retry topic", () => {
    const by = (group: string, topic = "emails", name = "messaging.consumer.group.name"): Part => ({
      attributes: { ...kafka("process", topic).attributes, [name]: group },
    });
    for (const name of ["messaging.consumer.group.name", "messaging.kafka.consumer.group"])
      expect(failed(sent("emails"), read("emails", 10, "failed", by("mail", "emails", name)), read("emails", 20, "ok", by("audit", "emails", name)))).toEqual([
        ["worker", "emails", 10, "error"],
      ]);
    expect(failed(sent("emails"), read("emails", 10, "failed", by("mail")), read("emails", 20, "ok", by("mail")))).toEqual([]);
    // As Spring names them.
    const again = sent("emails-retry-0", { spanId: "again", parentSpanId: "first", service: "worker", startMs: 12 });
    const first = read("emails", 10, "failed", { spanId: "first", ...by("mail") });
    const retry = by("mail-retry-0", "emails-retry-0");
    expect(failed(sent("emails"), first, read("emails-retry-0", 20, "ok", retry))).toEqual([]);
    expect(failed(sent("emails"), first, again, read("emails-retry-0", 20, "ok", { parentSpanId: "again", ...retry }))).toEqual([]);
  });

  it("several messages sent in one go are told apart by their ids", () => {
    expect(failed(sent("emails"), read("emails", 10, "failed", id("1")), read("emails", 20, "ok", id("2")))).toEqual([["worker", "emails", 10, "error"]]);
    expect(failed(sent("emails"), read("emails", 10, "failed", id("1")), read("emails", 20, "ok", id("1")))).toEqual([]);
  });

  it("a batch that failed is made up for once every message in it was handled", () => {
    const sends = [sent("emails", { spanId: "a" }), sent("emails", { spanId: "b", startMs: 1 })];
    const batch = (startMs: number, state: "ok" | "failed", ...ids: string[]) =>
      read("emails", startMs, state, { traceId: T2, parentSpanId: null, links: ids.map((spanId) => ({ traceId: T1, spanId })) });
    expect(failed(...sends, batch(10, "failed", "a", "b"), batch(20, "ok", "b", "a"))).toEqual([]);
    expect(failed(...sends, batch(10, "failed", "a", "b"), batch(20, "ok", "a"), batch(30, "ok", "b"))).toEqual([]);
    expect(failed(...sends, batch(10, "failed", "a", "b"), batch(20, "ok", "a"))).toEqual([["worker", "emails", 10, "error"]]);
  });

  it.each(["emails-retry", "emails.retry.30s", "retry-emails", "emails_retries_2", "Emails-Retry-10-1"])("%s goes on with the work of emails", (retry) => {
    // The broker moved it there.
    expect(failed(sent("emails"), read("emails", 10, "failed"), read(retry, 20, "ok"))).toEqual([]);
    // The worker sent it there, and it was read from there or once it was back.
    const again = sent(retry, { spanId: "again", parentSpanId: "first", service: "worker", startMs: 12 });
    const first = read("emails", 10, "failed", { spanId: "first" });
    for (const queue of [retry, "emails"]) expect(failed(sent("emails"), first, again, read(queue, 20, "ok", { parentSpanId: "again" }))).toEqual([]);
    expect(failed(sent("emails"), first, again, read(retry, 20, "failed", { parentSpanId: "again" }))).toEqual([["worker", retry, 20, "error"]]);
    // From there it went to the dead letters.
    expect(failed(sent("emails"), first, again, read("emails.dead", 20, "ok", { parentSpanId: "again" }))).toEqual([["worker", "emails", 10, "error"]]);
  });

  it("other work makes up for nothing: another queue's, dead letters, or an event the failed worker had sent", () => {
    for (const [queue, other] of [...["emails-dlq", "emails.dead", "emails-retry-dlq", "audit"].map((name) => ["emails", name]), ["メール", "監査"]])
      expect(failed(sent(queue), read(queue, 10, "failed"), read(other, 20, "ok")), other).toEqual([["worker", queue, 10, "error"]]);
    const event = (p: Part = {}) => sent("emails", { spanId: "event", parentSpanId: "first", service: "worker", startMs: 12, ...p });
    const first = read("emails", 10, "failed", { spanId: "first" });
    expect(failed(sent("emails"), first, event(), read("emails", 20, "ok", { parentSpanId: "event" }))).toEqual([["worker", "emails", 10, "error"]]);
    // Someone the worker called put it in the retry queue.
    const theirs = event({ ...kafka("send", "emails-retry"), service: "mailer" });
    expect(failed(sent("emails"), first, theirs, read("emails", 20, "ok", { parentSpanId: "event" }))).toEqual([["worker", "emails", 10, "error"]]);
  });

  it("isn't what a worker coped with, or what went wrong while answering a request", () => {
    const inside = { parentSpanId: "job", service: "worker", startMs: 12, status: "error" as const };
    const query = span({ ...pg("INSERT INTO mails"), ...inside });
    const call = span({ ...httpClient("http://localhost:4001/charge", "500"), ...inside });
    const second = read("prices", 13, "failed", { parentSpanId: "job", durationMs: 1 });
    expect(failed(sent("emails"), read("emails", 10, "ok", { spanId: "job" }), query, call, second)).toEqual([]);
    expect(failed(sent("emails"), read("emails", 10, "failed", { spanId: "job" }), query, call, second)).toEqual([["worker", "emails", 10, "error"]]);
    expect(failed(sent("emails"), read("emails", 10, "running", { spanId: "job" }), second)).toEqual([["worker", "emails", 10, "running"]]);

    const server = span({ ...httpServer("/orders", "500"), spanId: "server", durationMs: 50, status: "error" });
    expect(failed(server, read("inbox", 10, "failed", { service: "api", parentSpanId: "server" }))).toEqual([]);
    expect(failed(server, sent("emails", { status: "error" }))).toEqual([]);
  });

  it("work that began with the request's trace alone counts too, as after an item in a Redis list", () => {
    const server = span({ ...httpServer("/orders"), spanId: "server", durationMs: 20 });
    const job = (startMs: number, state: "ok" | "failed", service: string) =>
      span({ name: "handle job", kind: "consumer", service, parentSpanId: "server", startMs, status: state === "ok" ? "unset" : "error" });
    expect(failed(server, job(10, "failed", "worker"))).toEqual([["worker", "handle job", 10, "error"]]);
    // The same service, after it had answered.
    expect(failed(server, job(30, "failed", "api"))).toEqual([["api", "handle job", 30, "error"]]);
    // Nothing says that these two are one job.
    expect(failed(server, job(10, "failed", "worker"), job(20, "ok", "worker"))).toEqual([["worker", "handle job", 10, "error"]]);
  });

  it("copes with as many attempts as a trace can hold", () => {
    const attempts = Array.from({ length: 20_000 }, (_, i) => read("emails", 10 + i, "failed"));
    expect(failed(sent("emails"), ...attempts)).toEqual([["worker", "emails", 20_009, "error"]]);
  });
});

describe("AI steps", () => {
  const chat = (attributes: Attrs = {}): Part => ({
    name: "chat claude-sonnet",
    attributes: {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "anthropic",
      "gen_ai.request.model": "claude-sonnet",
      "gen_ai.usage.input_tokens": "1240",
      "gen_ai.usage.output_tokens": "310",
      ...attributes,
    },
  });
  const tool: Part = {
    name: "execute_tool search_orders",
    kind: "internal",
    attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "search_orders" },
  };
  const agent: Part = {
    name: "invoke_agent planner",
    kind: "internal",
    attributes: { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "planner" },
  };
  /** Each step indented under the one that led to it. */
  const outline = (spans: unknown) => buildJourney(spans as Span[], []).map((s) => `${"  ".repeat(s.depth)}${s.text}`);

  it.each<[string, Part, string, string]>([
    ["a model", chat(), "model", "asked claude-sonnet (1,240 in · 310 out)"],
    ["a tool", tool, "tool", "used tool search_orders"],
    ["an agent", agent, "agent", "agent planner started"],
    ["a model that is still answering", chat({ "gen_ai.usage.output_tokens": "" }), "model", "asked claude-sonnet (1,240 in)"],
    ["no token counts", chat({ "gen_ai.usage.input_tokens": "", "gen_ai.usage.output_tokens": "" }), "model", "asked claude-sonnet"],
    ["nothing written", chat({ "gen_ai.usage.output_tokens": "0" }), "model", "asked claude-sonnet (1,240 in · 0 out)"],
    ["no names at all", { attributes: { "openinference.span.kind": "LLM" } }, "model", "asked a model"],
    ["a tool without a name", { attributes: { "gen_ai.operation.name": "execute_tool" } }, "tool", "used a tool"],
    ["an agent without a name", { attributes: { "gen_ai.operation.name": "invoke_agent" } }, "agent", "agent started"],
    ["a retrieval", { attributes: { "gen_ai.operation.name": "retrieval", "gen_ai.data_source.id": "policies" } }, "tool", "looked up documents (policies)"],
    ["a retrieval without a name", { attributes: { "gen_ai.operation.name": "retrieval" } }, "tool", "looked up documents"],
    [
      "an embedding",
      { attributes: { "gen_ai.operation.name": "embeddings", "gen_ai.request.model": "text-embedding-3-small", "gen_ai.usage.input_tokens": "8" } },
      "model",
      "made embeddings with text-embedding-3-small (8 in)",
    ],
  ])("%s", (_, part, kind, text) => {
    expect(only(part)).toMatchObject({ kind, text });
  });

  it("a model's provider is its target, and the step carries what the SDK said", () => {
    const step = only(chat());
    expect(step.target).toEqual({ kind: "external", tech: "anthropic", label: "anthropic" });
    expect(step.ai).toEqual({ role: "model", model: "claude-sonnet", provider: "anthropic", inputTokens: 1240, outputTokens: 310 });
    expect(only(tool).target).toBeUndefined();
    expect(only(httpServer()).ai).toBeUndefined();
  });

  it("reads what real SDKs send", () => {
    expect(outline(aiSdk7)).toEqual([
      "agent planner started",
      "  asked claude-sonnet-4-5 (1,240 in · 310 out)",
      "  used tool search_orders",
      "  asked claude-sonnet-4-5 (1,580 in · 24 out)",
      "made embeddings with text-embedding-3-small (8 in)",
    ]);
    // The same code on older versions, which had names of their own.
    for (const older of [aiSdk4, aiSdk5, aiSdk6]) expect(outline(older)).toEqual(outline(aiSdk7));
    expect(outline(openllmetry)).toEqual(["made embeddings with text-embedding-3-small (8 in)", "asked gpt-4o (1,580 in · 24 out)"]);
    const story = [
      "agent planner started",
      "  made embeddings with text-embedding-3-small (8 in)",
      "  looked up documents (find_policies)",
      "  asked gpt-4o-2024-08-06 (1,240 in · 310 out)",
      "  used tool search_orders",
      "  asked gpt-4o-2024-08-06 (1,580 in · 24 out)",
    ];
    expect(outline(langfuse)).toEqual(story);
    expect(outline(openinference)).toEqual(story);
  });

  it("a tool the AI SDK ran while the answer still streamed in is the agent's, not the model's", () => {
    expect(outline(aiSdk6Stream)).toEqual([
      "agent started",
      "  asked claude-sonnet-4-5 (1,240 in · 310 out)",
      "  used tool search_orders",
      "  asked claude-sonnet-4-5 (1,580 in · 24 out)",
      "agent started",
      "  asked claude-sonnet-4-5 (100 in · 7 out)",
    ]);
    const failed = buildJourney(aiSdk6Stream as unknown as Span[], []).filter((s) => s.state !== "ok");
    expect(failed).toMatchObject([{ kind: "tool", state: "error", error: "The order service is down" }]);
  });

  it("the AI SDK's embedMany is one step, and its sum isn't added to that of its calls", () => {
    // As ai 6.0.353 sends it when a model takes two values at a time.
    const embedding = (operation: string, tokens: string): Part => ({
      kind: "internal",
      name: operation,
      attributes: {
        "ai.operationId": operation,
        "ai.model.provider": "openai.embedding",
        "ai.model.id": "text-embedding-3-small",
        "ai.usage.tokens": tokens,
      },
    });
    const call = (tokens: string) => span({ ...embedding("ai.embedMany.doEmbed", tokens), parentSpanId: "all", durationMs: 9 });
    const steps = buildJourney([span({ ...embedding("ai.embedMany", "40"), spanId: "all", durationMs: 50 }), call("16"), call("16"), call("8")], [T1]);
    expect(texts(steps)).toEqual(["api: made embeddings with text-embedding-3-small (40 in)"]);
  });

  it("reads the AI SDK's calls while they run, from what is known at their start", () => {
    const later = /^(gen_ai|ai)\.(response|usage|embeddings?)\b|^ai\.toolCall\.result$/;
    const begun = (fixture: unknown) =>
      (fixture as Span[]).map((s) => ({ ...s, durationMs: 0, inProgress: true, attributes: s.attributes.filter(([name]) => !later.test(name)) }));
    const asked = "  asked claude-sonnet-4-5";
    const embeddings = "made embeddings with text-embedding-3-small";
    expect(outline(begun(aiSdk4))).toEqual(["agent planner started", asked, "  used tool search_orders", asked, embeddings]);
    expect(outline(begun(aiSdk6Stream))).toEqual(["agent started", asked, "  used tool search_orders", asked, "agent started", asked]);
    expect(buildJourney(begun(aiSdk6Stream), []).every((s) => s.state === "running")).toBe(true);
  });

  it("never shows a prompt or an answer in a step's text", () => {
    for (const fixture of [aiSdk4, aiSdk5, aiSdk6, aiSdk6Stream, aiSdk7, langfuse, openinference, openllmetry]) {
      expect(outline(fixture).join("\n")).not.toMatch(/order 42|warehouse|shipped|two days|let me look/i);
    }
  });

  it("the request to the provider is part of asking, and what a tool did is under the tool", () => {
    const steps = buildJourney(
      [
        span({ ...agent, spanId: "agent", durationMs: 100 }),
        span({ ...chat(), spanId: "chat", parentSpanId: "agent", startMs: 1, durationMs: 40 }),
        span({ ...httpClient("https://api.anthropic.com/v1/messages"), parentSpanId: "chat", startMs: 2, durationMs: 38 }),
        span({ ...tool, spanId: "tool", parentSpanId: "agent", startMs: 50, durationMs: 20 }),
        span({ ...httpClient("http://localhost:4001/orders"), spanId: "call", parentSpanId: "tool", startMs: 51, durationMs: 18 }),
        span({ ...httpServer("/orders"), service: "orders-service", spanId: "handle", parentSpanId: "call", startMs: 52, durationMs: 16 }),
        span({ ...pg("SELECT * FROM orders"), service: "orders-service", parentSpanId: "handle", startMs: 53, durationMs: 6 }),
      ],
      [T1],
    );
    expect(steps.map((s) => `${"  ".repeat(s.depth)}${s.service}: ${s.text}`)).toEqual([
      "api: agent planner started",
      "  api: asked claude-sonnet (1,240 in · 310 out)",
      "  api: used tool search_orders",
      "    orders-service: received POST /orders",
      "      orders-service: read from postgres (SELECT orders)",
    ]);
    expect(steps[1].spans).toHaveLength(2);
  });

  it("a provider that doesn't say its name still takes in its own request", () => {
    const steps = buildJourney(
      [
        span({ ...chat({ "gen_ai.provider.name": "" }), spanId: "chat", durationMs: 40 }),
        span({ ...httpClient("https://models.example/v1"), parentSpanId: "chat", startMs: 2 }),
      ],
      [T1],
    );
    expect(texts(steps)).toEqual(["api: asked claude-sonnet (1,240 in · 310 out)"]);
    expect(steps[0].target).toBeUndefined();
  });

  it("the application's own work inside a model call stays visible", () => {
    const steps = buildJourney(
      [
        span({ ...chat(), spanId: "chat", durationMs: 40 }),
        span({ name: "check the answer", kind: "internal", parentSpanId: "chat", startMs: 2 }),
        span({ ...tool, parentSpanId: "chat", startMs: 5 }),
        span({ ...ioredis("get user:42"), parentSpanId: "chat", startMs: 9 }),
      ],
      [T1],
    );
    expect(steps.map((s) => [s.depth, s.text])).toEqual([
      [0, "asked claude-sonnet (1,240 in · 310 out)"],
      [1, "check the answer"],
      [1, "used tool search_orders"],
      [1, "read user:42 from redis"],
    ]);
  });

  it("what was sent to browsers and phones while a call was going on stays visible", () => {
    const during = (call: Part) => {
      const inside = (startMs: number, p: Part) => span({ parentSpanId: "call", startMs, ...p });
      const steps = buildJourney(
        [
          span({ ...call, spanId: "call", durationMs: 40 }),
          inside(1, httpClient("https://models.example/v1")),
          inside(5, socket("producer", "token")),
          inside(9, snsPublish("+15550100")),
        ],
        [T1],
      );
      return steps.map((s) => [s.depth, s.text, s.spans.length]);
    };
    const sent = [
      [1, 'sent "token" over socket.io', 1],
      [1, "sent a message to a phone (SNS)", 1],
    ];
    expect(during(chat())).toEqual([[0, "asked claude-sonnet (1,240 in · 310 out)", 2], ...sent]);
    // A gRPC stream's handlers run inside its span, and gRPC makes no HTTP span of its own.
    const stream: Part = { attributes: { "rpc.system": "grpc", "rpc.service": "chat.Chat", "rpc.method": "Stream" } };
    expect(during(stream)).toEqual([[0, "called chat.Chat (Stream)", 1], [1, "called models.example (POST)", 1], ...sent]);
    // Nor does it mean that somebody read the message being sent.
    expect(during(sqsSend)).toEqual([[0, 'sent a message to "emails" (SQS)', 2], ...sent, [1, "nobody seen picking it up yet", 0]]);
  });

  it("one model call reported by two libraries counts once", () => {
    const outer: Part = { name: "ChatOpenAI", kind: "internal", attributes: { "openinference.span.kind": "LLM", "llm.model_name": "gpt-4o" } };
    const inner = chat({ "gen_ai.provider.name": "openai", "gen_ai.request.model": "gpt-4o-mini", "gen_ai.response.finish_reasons": "[stop]" });
    const asked = (attributes: Attrs) =>
      buildJourney(
        [
          span({ ...outer, attributes: { ...outer.attributes, ...attributes }, spanId: "outer", durationMs: 50 }),
          span({ ...inner, parentSpanId: "outer", startMs: 1, durationMs: 40 }),
        ],
        [T1],
      );
    // The outer one is what the code called; the inner one fills in what it leaves out.
    expect(asked({ "llm.token_count.prompt": "1200", "llm.token_count.completion": "300" })).toMatchObject([
      { text: "asked gpt-4o (1,200 in · 300 out)", target: { label: "openai" }, ai: { finishReason: "stop" }, spans: [{}, {}] },
    ]);
    expect(texts(asked({}))).toEqual(["api: asked gpt-4o (1,240 in · 310 out)"]);
  });

  it("fills in through every library the call went through", () => {
    const wrapper = (spanId: string, parentSpanId: string | null, startMs: number) =>
      span({ kind: "internal", attributes: { "openinference.span.kind": "LLM" }, spanId, parentSpanId, startMs, durationMs: 50 });
    const steps = buildJourney([wrapper("outer", null, 0), wrapper("middle", "outer", 1), span({ ...chat(), parentSpanId: "middle", startMs: 2 })], [T1]);
    expect(texts(steps)).toEqual(["api: asked claude-sonnet (1,240 in · 310 out)"]);
  });

  it("an embedding made while asking a model is a step of its own", () => {
    const embedding: Part = { attributes: { "gen_ai.operation.name": "embeddings", "gen_ai.request.model": "small", "gen_ai.usage.input_tokens": "8" } };
    const steps = buildJourney([span({ ...chat(), spanId: "chat", durationMs: 50 }), span({ ...embedding, parentSpanId: "chat", startMs: 1 })], [T1]);
    expect(texts(steps)).toEqual(["api: asked claude-sonnet (1,240 in · 310 out)", "api: made embeddings with small (8 in)"]);
  });

  it("adds up the calls inside one that reports no tokens itself", () => {
    const embeddings = (attributes: Attrs = {}): Part => ({
      attributes: { "gen_ai.operation.name": "embeddings", "gen_ai.request.model": "small", ...attributes },
    });
    const batch = embeddings({ "gen_ai.usage.input_tokens": "1000", "llm.cost.total": "0.25" });
    const steps = buildJourney(
      [
        span({ ...embeddings(), spanId: "all", durationMs: 50 }),
        // Clocks are coarse, so the first batch can seem to start with the whole.
        span({ ...batch, parentSpanId: "all", durationMs: 9 }),
        span({ ...batch, parentSpanId: "all", startMs: 10 }),
        span({ ...batch, parentSpanId: "all", startMs: 20 }),
      ],
      [T1],
    );
    expect(steps).toMatchObject([{ text: "made embeddings with small (3,000 in)", ai: { inputTokens: 3000, costUsd: 0.75 } }]);
    expect(steps[0].ai).not.toHaveProperty("outputTokens");
  });

  it("a model that failed before another one answered is a step of its own", () => {
    const steps = buildJourney(
      [
        span({ ...chat(), spanId: "outer", durationMs: 50 }),
        span({ ...chat({ "gen_ai.request.model": "first-choice" }), parentSpanId: "outer", startMs: 1, status: "error", statusMessage: "overloaded" }),
        span({ ...chat({ "gen_ai.request.model": "second-choice" }), parentSpanId: "outer", startMs: 9 }),
      ],
      [T1],
    );
    expect(steps.map((s) => [s.depth, s.text, s.state, s.error])).toEqual([
      [0, "asked claude-sonnet (1,240 in · 310 out)", "ok", undefined],
      [1, "asked first-choice (1,240 in · 310 out)", "error", "overloaded"],
    ]);
  });

  it("a service that is asked to run a tool received a request", () => {
    // What an MCP server reports for a tool call.
    const served: Part = { ...tool, name: "tools/call search_orders", kind: "server", service: "orders-mcp" };
    const steps = buildJourney([span({ ...tool, spanId: "tool", durationMs: 9 }), span({ ...served, parentSpanId: "tool", startMs: 1 })], [T1]);
    expect(steps.map((s) => [s.kind, s.text])).toEqual([
      ["tool", "used tool search_orders"],
      ["received", "tools/call search_orders"],
    ]);
  });
});

describe("odd spans", () => {
  it("loops end, and every span still shows once", () => {
    const loop = [
      span({ name: "itself", kind: "internal", spanId: "x", parentSpanId: "x" }),
      span({ name: "a", kind: "internal", spanId: "a", parentSpanId: "b" }),
      span({ name: "b", kind: "internal", spanId: "b", parentSpanId: "a" }),
      span({ name: "c", kind: "consumer", traceId: T2, spanId: "c", links: [{ traceId: T3, spanId: "d" }] }),
      span({ name: "d", kind: "consumer", traceId: T3, spanId: "d", links: [{ traceId: T2, spanId: "c" }] }),
    ];
    expect(
      buildJourney(loop, [T1])
        .flatMap((s) => s.spans.map((x) => x.name))
        .sort(),
    ).toEqual(["a", "b", "c", "d", "itself"]);
  });

  it("two calls that each claim to have made the other still end", () => {
    const call = (spanId: string, parentSpanId: string) => span({ ...httpClient("http://localhost:4001/"), spanId, parentSpanId, startMs: 3, durationMs: 9 });
    const steps = buildJourney([span({ ...httpServer(), service: "billing", parentSpanId: "a", startMs: 1 }), call("b", "a"), call("a", "b")], [T1]);
    expect(steps.flatMap((s) => s.spans)).toHaveLength(3);
  });

  it("a call of this request's own shows even when its answer claims another request as its parent", () => {
    const theirs = { ...kafka("process"), traceId: T2, spanId: "theirs", links: [{ traceId: "d".repeat(32), spanId: "gone" }] };
    const answer = { ...httpServer("/charge"), traceId: T2, parentSpanId: "theirs", service: "billing", startMs: 2, links: [{ traceId: T1, spanId: "call" }] };
    const steps = buildJourney([span(theirs), span({ ...httpClient("http://localhost:4001/charge"), spanId: "call", startMs: 1 }), span(answer)], [T1]);
    expect(steps.map((s) => [s.depth, s.parentId, s.text, s.spans.length])).toEqual([[0, null, "received POST /charge", 2]]);
  });

  it("whatever led to what, it ends, no two steps share an id, and nothing of the request is lost", () => {
    let seed = 1; // Always the same "random" spans, so a failure can be repeated.
    const any = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const parts = [
      httpClient("http://localhost:4001/"),
      httpServer(),
      sqsSend,
      sqsReceive,
      kafka("process"),
      kafka("poll"),
      ioredis("get a"),
      pg("SELECT 1"),
      {},
    ];
    for (let round = 0; round < 5000; round++) {
      const ids = Array.from({ length: 2 + any(7) }, (_, i) => ({ traceId: [T1, T2, T3][any(3)], spanId: `s${i}` }));
      const spans = ids.map((id) =>
        span({
          ...parts[any(parts.length)],
          ...id,
          parentSpanId: `s${any(8)}`,
          service: any(2) ? "api" : "worker",
          startMs: any(9),
          durationMs: any(9),
          status: any(2) ? "unset" : "error",
          links: [[], [ids[any(ids.length)]], [{ traceId: "d".repeat(32), spanId: "gone" }]][any(3)],
        }),
      );
      const steps = buildJourney(spans, [T1]);
      const shown = new Set(steps.map((s) => s.id));
      const behind = new Set(steps.flatMap((s) => s.spans));
      expect(shown.size).toBe(steps.length);
      expect(steps.filter((s) => s.parentId && !shown.has(s.parentId))).toEqual([]);
      expect(spans.filter((s) => s.traceId === T1 && !behind.has(s))).toEqual([]);
    }
    // It takes a quarter of a second, but a busy machine once needed more than the usual 5 s.
  }, 60_000);

  it("the same span sent twice shows once, as last sent", () => {
    const s = span({ name: "work", kind: "internal" });
    expect(buildJourney([s, { ...s, durationMs: 9 }], [T1])).toMatchObject([{ endMs: 9 }]);
  });

  it("takes nonsense values and very deep traces without throwing", () => {
    const strange = [
      span({ startMs: NaN, durationMs: NaN }),
      span({ kind: "server", attributes: { "http.method": "GET", "http.url": "http://[" } }),
      span({ attributes: { "http.method": "GET", "http.url": "not a url", "server.port": "x" } }),
      span({ attributes: { "db.system": ".", "db.statement": "((((" } }),
      span({ attributes: { "db.system": "redis", "db.statement": "   " } }),
      span({ kind: "producer", attributes: { "messaging.destination.name": "https://" } }),
    ];
    expect(buildJourney(strange, [T1]).filter((s) => s.kind !== "wait")).toHaveLength(strange.length);

    const deep = Array.from({ length: 20_000 }, (_, i) =>
      span({ name: "level", kind: "internal", spanId: `d${i}`, parentSpanId: i ? `d${i - 1}` : null, startMs: i }),
    );
    expect(buildJourney(deep, [T1])[19_999].depth).toBe(19_999);
  });
});
