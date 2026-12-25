import { describe, expect, it } from "vitest";
import type { Span } from "../lib/api";
import { buildJourney, type JourneyStep } from "./journey";
import { hopPath, spanPath, type Path } from "./path";

const T = "a".repeat(32);
type Part = Omit<Partial<Span>, "attributes"> & { attributes?: Record<string, string> };
const span = (spanId: string, { attributes = {}, ...p }: Part = {}): Span => ({
  traceId: T,
  spanId,
  parentSpanId: null,
  name: spanId,
  kind: "server",
  service: "gw",
  startMs: 0,
  durationMs: 10,
  status: "unset",
  statusMessage: null,
  links: [],
  ...p,
  attributes: Object.entries(attributes),
});
const redis = { "db.system": "redis", "db.statement": "GET user:42" };
const emails = { "messaging.system": "aws_sqs", "messaging.destination.name": "emails" };

/** gw reads redis, calls users, and sends a message that worker picks up 300 ms later. */
const REQUEST = [
  span("server", { durationMs: 40 }),
  span("get", { kind: "client", parentSpanId: "server", startMs: 2, durationMs: 1, attributes: redis }),
  span("call", {
    kind: "client",
    parentSpanId: "server",
    startMs: 5,
    durationMs: 20,
    attributes: { "http.request.method": "GET", "url.full": "http://users/1" },
  }),
  span("users", { service: "users", parentSpanId: "call", startMs: 6, durationMs: 18, attributes: { "http.request.method": "GET", "http.route": "/:id" } }),
  span("send", { kind: "producer", parentSpanId: "server", startMs: 30, durationMs: 5, attributes: emails }),
  span("work", { kind: "consumer", service: "worker", parentSpanId: "send", startMs: 335, durationMs: 80, attributes: emails }),
];
const but = (id: string, p: Partial<Span>) => REQUEST.map((s) => (s.spanId === id ? { ...s, ...p } : s));

const ON_MAP = ["gw", "users", "worker", "redis", "sqs"];
/** The request's way over a map with these nodes. */
const path = (spans: Span[] | JourneyStep[], { nodes = ON_MAP, live = false } = {}): Path => {
  const on = (id: string) => (nodes.includes(id) ? id : undefined);
  const steps = spans.length && "spanId" in spans[0] ? buildJourney(spans as Span[], [T]) : (spans as JourneyStep[]);
  return spanPath(steps, { service: on, target: (t) => on(t.tech) }, live);
};
const stops = (p: Path) => p.stops.map(({ id, state, ms }) => `${id} ${state}${ms === undefined ? "" : ` ${ms}`}`);
const links = (p: Path) => p.links.map((l) => `${l.from}→${l.to} ${l.state}`).sort();

describe("a request's path from its spans", () => {
  it("goes through services, caches and queues in the order it reached them", () => {
    const p = path(REQUEST);
    // The queue's time is how long the message waited in it.
    expect(stops(p)).toEqual(["gw ok 40", "redis ok 1", "users ok 18", "sqs ok 300", "worker ok 80"]);
    expect(links(p)).toEqual(["gw→redis ok", "gw→sqs ok", "gw→users ok", "worker→sqs ok"]);
  });

  it("follows the calls, not the order: two services called by one are both linked to it", () => {
    const second = span("audit", { service: "worker", parentSpanId: "server", startMs: 28 });
    expect(links(path([...REQUEST.slice(0, 4), second]))).toEqual(["gw→redis ok", "gw→users ok", "gw→worker ok"]);
  });

  it("is in order of time, also when an earlier call led to later work", () => {
    const p = path(
      [
        span("server", { durationMs: 90 }),
        span("first", { service: "users", parentSpanId: "server", startMs: 5 }),
        span("send", { kind: "producer", service: "users", parentSpanId: "first", startMs: 8, durationMs: 1, attributes: emails }),
        span("work", { kind: "consumer", service: "worker", parentSpanId: "send", startMs: 400, attributes: emails }),
        span("second", { service: "audit", parentSpanId: "server", startMs: 60 }),
      ],
      { nodes: ["gw", "users", "worker", "audit"] },
    );
    expect(p.stops.map((s) => s.id)).toEqual(["gw", "users", "audit", "worker"]);
  });

  it("goes straight to the reader when the queue isn't on the map", () => {
    const p = path(REQUEST, { nodes: ["gw", "worker"] });
    expect(stops(p)).toEqual(["gw ok 40", "worker ok 80"]);
    expect(links(p)).toEqual(["gw→worker ok"]);
  });

  it("leaves out services that aren't on the map, with everything only they used", () => {
    expect(stops(path(REQUEST, { nodes: ["users", "worker", "redis", "sqs"] }))).toEqual(["users ok 18", "sqs ok", "worker ok 80"]);
  });

  it("shows a caller that is only known by its call", () => {
    const p = path(REQUEST.slice(2, 4));
    expect(stops(p)).toEqual(["gw ok 20", "users ok 18"]);
    expect(links(p)).toEqual(["gw→users ok"]);
  });

  it("marks what failed, and no more than that", () => {
    const refused = path(but("get", { status: "error" }));
    expect(stops(refused).slice(0, 3)).toEqual(["gw ok 40", "redis bad 1", "users ok 18"]);
    expect(links(refused)).toEqual(["gw→redis bad", "gw→sqs ok", "gw→users ok", "worker→sqs ok"]);
    // Not on the map: then all it can say is that something failed in the service.
    expect(stops(path(but("get", { status: "error" }), { nodes: ["gw"] }))).toEqual(["gw bad 40"]);
    // The caller gave up waiting. That's no failure of the one it called, nor of the caller if it answered.
    const timedOut = path(but("call", { status: "error" }));
    expect(stops(timedOut).filter((s) => s.includes("bad"))).toEqual([]);
    expect(links(timedOut)).toContain("gw→users bad");
    // The work on the message failed. The queue did its part.
    const crashed = path(but("work", { status: "error" }));
    expect(stops(crashed).slice(-2)).toEqual(["sqs ok 300", "worker bad 80"]);
    expect(links(crashed)).toContain("worker→sqs ok");
  });

  it("doesn't count the time a worker polled before the message came", () => {
    const poll = { "rpc.system": "aws-api", "rpc.service": "SQS", "rpc.method": "ReceiveMessage", ...emails };
    const p = path([
      ...REQUEST.slice(0, 5),
      span("poll", { kind: "consumer", service: "worker", startMs: -15_000, durationMs: 15_050, parentSpanId: "send", attributes: poll }),
    ]);
    expect(stops(p).slice(-2)).toEqual(["sqs ok 5", "worker ok 15"]);
  });

  it("is empty without spans", () => {
    expect(path([])).toEqual({ stops: [], links: [], at: undefined });
  });
});

describe("where the request is", () => {
  const unread = REQUEST.slice(0, 5);

  it("is the queue while nobody has picked the message up", () => {
    const p = path(unread, { live: true });
    expect(p.at).toEqual({ id: "sqs", running: true });
    expect(stops(p).pop()).toBe("sqs live");
    // The message got there: that link has nothing left to wait for.
    expect(links(p)).toContain("gw→sqs ok");
    // Without the queue on the map, its sender isn't what is still busy.
    const hidden = path(unread, { live: true, nodes: ["gw", "users"] });
    expect(hidden.at).toEqual({ id: "gw", running: false });
    expect(stops(hidden)).toEqual(["gw ok 40", "users ok 18"]);
  });

  it("is still the queue once Auxin stopped listening, but nothing says it's in progress", () => {
    const p = path(unread);
    expect(p.at).toEqual({ id: "sqs", running: false });
    expect(stops(p).pop()).toBe("sqs ok 5");
  });

  it("is the step that is running, even when others finished later", () => {
    const steps = buildJourney(REQUEST, [T]);
    const running = (id: string) => steps.map((s): JourneyStep => (s.id === `${T}:${id}` ? { ...s, state: "running", endMs: null } : s));
    const query = path(running("get"), { live: true });
    expect(query.at).toEqual({ id: "redis", running: true });
    expect(stops(query)).toContain("redis live");
    expect(links(query)).toContain("gw→redis live");
    // Reading a message is work in the service, not in the queue.
    const work = path(running("work"), { live: true });
    expect(work.at).toEqual({ id: "worker", running: true });
    expect(stops(work).slice(-2)).toEqual(["sqs ok 300", "worker live"]);
    // Something slow that isn't on the map: the service is what's busy.
    expect(path(running("get"), { live: true, nodes: ["gw", "users"] }).at).toEqual({ id: "gw", running: true });
  });

  it("is the step that finished last when none is running", () => {
    expect(path(REQUEST, { live: true }).at).toEqual({ id: "worker", running: false });
    // The answer came back after the calls it needed.
    expect(path(REQUEST.slice(0, 4), { live: true }).at).toEqual({ id: "gw", running: false });
  });
});

describe("a request's path from log lines", () => {
  it("goes from service to service, with approximate times", () => {
    const hop = (alias: string, ok: boolean) => ({ service: `/w/${alias}`, alias, ms: 7, ok, approx: true });
    expect(hopPath([hop("gw", true), hop("users", true), hop("worker", false)])).toEqual({
      stops: [
        { id: "gw", state: "ok", ms: 7, approx: true },
        { id: "users", state: "ok", ms: 7, approx: true },
        { id: "worker", state: "bad", ms: 7, approx: true },
      ],
      links: [
        { from: "gw", to: "users", state: "ok" },
        { from: "users", to: "worker", state: "bad" },
      ],
    });
  });
});
