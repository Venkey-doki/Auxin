import { describe, expect, it } from "vitest";
import { targetNode } from "../flows/targets";
import type { Service } from "../lib/types";
import {
  addNode,
  addObserved,
  edgeKey,
  emptyTopology,
  keepEdge,
  mergeTopology,
  parseObserved,
  parseTopology,
  removeEdge,
  removeNode,
  serializeTopology,
  serviceKey,
  type Discovery,
  type Observation,
} from "./model";

const ROOT = "/w";
const svc = (name: string, framework: string | null = null): Service =>
  ({
    id: `${ROOT}/${name}`,
    index: 0,
    name,
    path: `${ROOT}/${name}`,
    kind: "node",
    framework,
    command: "",
    detectedCommand: null,
    suggestions: [],
    savedCommands: [],
    cwd: "",
    env: [],
    venv: null,
    useVenv: false,
    color: 0,
    portHint: null,
    manual: false,
    otel: false,
    otelEndpoint: false,
    spanName: name,
    sendTraces: false,
  }) as Service;
const ev = (source: "compose" | "env", confidence: "declared" | "inferred") => [{ source, confidence, detail: `${source} file` }];
const discovery: Discovery = {
  nodes: [{ key: "postgres", kind: "database", label: "postgres", tech: "postgres", endpoint: "localhost:5432", evidence: ev("compose", "declared") }],
  edges: [
    { from: "api", to: "postgres", kind: "database", evidence: [...ev("compose", "declared"), ...ev("env", "inferred")] },
    { from: "api", to: "worker", kind: "http", evidence: ev("env", "inferred") },
  ],
};
const services = [svc("api"), svc("worker"), svc("web", "vite")];
const merge = (file = emptyTopology(), observed: Observation[] = [], now = Date.parse("2026-10-26T12:00:00Z")) =>
  mergeTopology({ root: ROOT, services, discovery, observed, file, now });
const conf = (r: ReturnType<typeof merge>) => Object.fromEntries(r.edges.map((e) => [edgeKey(e), e.confidence]));

describe("serviceKey", () => {
  it("is the same in every checkout: the folder in the workspace, or '.' for the workspace itself", () => {
    const keys = ["/users/ann/shop", "/users/bob/code/shop", "C:\\shop"].map((root) => {
      const separator = root.startsWith("C:") ? "\\" : "/";
      return [root, [root, "apps", "web"].join(separator)].map((path) => serviceKey({ ...svc("x"), path }, root));
    });
    expect(keys).toEqual([
      [".", "apps/web"],
      [".", "apps/web"],
      [".", "apps/web"],
    ]);
    expect(serviceKey({ ...svc("x"), path: "/elsewhere/auth" }, "/users/ann/shop")).toBe("/elsewhere/auth");
  });
});

describe("mergeTopology", () => {
  it("puts services and found infrastructure on one map, ranked by the strongest evidence", () => {
    const r = merge();
    expect(r.nodes.map((n) => [n.key, n.kind])).toEqual([
      ["api", "service"],
      ["postgres", "database"],
      ["web", "frontend"],
      ["worker", "service"],
    ]);
    expect(conf(r)).toEqual({ "api→postgres": "declared", "api→worker": "inferred" });
  });

  it("a link you removed stays removed when it's found again, until you add it back", () => {
    const removed = removeEdge(emptyTopology(), "api", "worker");
    expect(conf(merge(removed))).not.toHaveProperty("api→worker");
    expect(conf(merge(keepEdge(removed, "api", "worker", "http")))).toMatchObject({ "api→worker": "manual" });
  });

  it("a removed node takes its links with it; nodes you add stay", () => {
    const t = addNode(removeNode(emptyTopology(), "postgres"), { key: "stripe", kind: "external", label: "Stripe" });
    const r = merge(keepEdge(t, "api", "stripe", "http"));
    expect(r.nodes.map((n) => n.key)).not.toContain("postgres");
    expect(r.edges.map(edgeKey)).toEqual(["api→stripe", "api→worker"]);
    expect(r.nodes.find((n) => n.key === "stripe")).toMatchObject({ manual: true, kind: "external" });
  });

  it("runtime observations raise confidence and fade after a week", () => {
    const seen = (lastSeen: string): Observation[] => [{ from: "worker", to: "api", source: "traffic", detail: "trace", lastSeen }];
    expect(conf(merge(emptyTopology(), seen("2026-10-25T12:00:00Z")))).toMatchObject({ "worker→api": "observed" });
    expect(conf(merge(emptyTopology(), seen("2026-10-01T12:00:00Z")))).not.toHaveProperty("worker→api");
  });

  it("a model provider seen in a trace is an outside service, until you remove it or it isn't seen for a week", () => {
    const asked: Observation = {
      from: "api",
      to: "ext:anthropic",
      source: "otel",
      detail: "api asked anthropic",
      lastSeen: "2026-10-25T12:00:00Z",
      node: { key: "ext:anthropic", kind: "external", label: "anthropic" },
    };
    const outside = (r: ReturnType<typeof merge>) => r.nodes.filter((n) => n.kind === "external").map((n) => n.key);
    const r = merge(emptyTopology(), [asked]);
    expect(r.nodes.find((n) => n.key === "ext:anthropic")).toMatchObject({ kind: "external", label: "anthropic", manual: false });
    expect(conf(r)).toMatchObject({ "api→ext:anthropic": "observed" });
    expect(outside(merge(removeNode(emptyTopology(), "ext:anthropic"), [asked]))).toEqual([]);
    expect(outside(merge(emptyTopology(), [{ ...asked, lastSeen: "2026-10-01T12:00:00Z" }]))).toEqual([]);
    expect(outside(merge(emptyTopology(), [{ ...asked, from: "left-the-project" }]))).toEqual([]);
  });

  it("never draws a link to something that isn't on the map", () => {
    const r = mergeTopology({ root: ROOT, services: [svc("api")], discovery, observed: [], file: emptyTopology() });
    expect(r.edges.map(edgeKey)).toEqual(["api→postgres"]);
  });
});

describe("what runs showed", () => {
  const NOW = "2026-10-26T11:00:00Z";
  const redis = { key: "redis@localhost:6379", kind: "cache" as const, label: "redis", tech: "redis" };
  const emails = { key: "sqs@emails", kind: "queue" as const, label: "emails", tech: "sqs" };
  const used = (from: string, node: NonNullable<Observation["node"]>, p: Partial<Observation> = {}): Observation => ({
    from,
    to: node.key,
    source: "otel",
    detail: `${from} used ${node.label}`,
    lastSeen: NOW,
    node,
    ...p,
  });
  const infra = (r: ReturnType<typeof merge>) => r.nodes.filter((n) => !n.service).map((n) => n.key);
  const withDiscovery = (found: Discovery, observed: Observation[], file = emptyTopology()) =>
    mergeTopology({ root: ROOT, services, discovery: found, observed, file, now: Date.parse(NOW) });
  const composeRedis: Discovery = {
    nodes: [{ key: "cache", kind: "cache", label: "cache", tech: "redis", endpoint: "localhost:6379", evidence: ev("compose", "declared") }],
    edges: [],
  };

  it("observed_infrastructure_appears", () => {
    const r = merge(emptyTopology(), [used("api", redis), used("worker", redis), used("api", emails), used("worker", emails)]);
    expect(infra(r)).toEqual(["postgres", "redis@localhost:6379", "sqs@emails"]);
    expect(r.nodes.find((n) => n.key === redis.key)).toMatchObject({ kind: "cache", label: "redis", tech: "redis", endpoint: "localhost:6379", manual: false });
    // A cloud queue's name says it all; it isn't an address.
    expect(r.nodes.find((n) => n.key === emails.key)).toMatchObject({ kind: "queue", label: "emails", tech: "sqs", endpoint: undefined });
    expect(r.edges.filter((e) => e.confidence === "observed").map((e) => [edgeKey(e), e.kind])).toEqual([
      ["api→redis@localhost:6379", "cache"],
      ["api→sqs@emails", "queue"],
      ["worker→redis@localhost:6379", "cache"],
      ["worker→sqs@emails", "queue"],
    ]);
  });

  it("a removed node stays removed however often it's seen, until you bring it back", () => {
    const removed = removeNode(emptyTopology(), redis.key);
    const r = merge(removed, [used("api", redis)]);
    expect(infra(r)).toEqual(["postgres"]);
    expect(r.edges.map(edgeKey)).not.toContain("api→redis@localhost:6379");
    expect(infra(merge({ ...removed, removed: [] }, [used("api", redis)]))).toContain(redis.key);
  });

  it("a node you removed doesn't come back under the name a run gave it", () => {
    expect(infra(withDiscovery(composeRedis, [used("api", redis)], removeNode(emptyTopology(), "cache")))).toEqual([]);
  });

  it("a removed link to it stays removed, and the node stays", () => {
    const r = merge(removeEdge(emptyTopology(), "api", redis.key), [used("api", redis)]);
    expect(infra(r)).toContain(redis.key);
    expect(r.edges.map(edgeKey)).not.toContain("api→redis@localhost:6379");
  });

  it("becomes the node that discovery finds for it later, instead of a second one", () => {
    const seen = [used("api", redis)];
    expect(infra(withDiscovery({ nodes: [], edges: [] }, seen))).toEqual([redis.key]);
    const r = withDiscovery(composeRedis, seen);
    expect(infra(r)).toEqual(["cache"]);
    expect(conf(r)).toEqual({ "api→cache": "observed" });
    // Merging again shows the same, and leaves what discovery found alone.
    expect(withDiscovery(composeRedis, seen)).toEqual(r);
    expect(composeRedis.nodes[0].evidence).toHaveLength(1);
  });

  it("is the container that compose calls by that name, also when there are more of its kind", () => {
    const [cache] = composeRedis.nodes;
    const found: Discovery = {
      nodes: [
        { ...cache, containerName: "my-redis" },
        { ...cache, key: "sessions", endpoint: "localhost:6380" },
      ],
      edges: [],
    };
    expect(conf(withDiscovery(found, [used("api", { ...redis, key: "redis@my-redis:6379" })]))).toEqual({ "api→cache": "observed" });
  });

  it("follows its container to another name, also when there are more of its kind", () => {
    const local = (key: string, port: number) => ({ ...composeRedis.nodes[0], key, label: key, endpoint: `localhost:${port}` });
    const target = { kind: "cache" as const, tech: "redis", label: "redis", host: "localhost", port: 6379 };
    const before: Discovery = { nodes: [local("cache", 6379), local("sessions", 6380)], edges: [] };
    const seen = [used("api", targetNode(target, withDiscovery(before, []).nodes))];
    expect(conf(withDiscovery(before, seen))).toEqual({ "api→cache": "observed" });
    // The old name can even be another one's now.
    for (const other of ["sessions", "cache"]) {
      const r = withDiscovery({ nodes: [local("redis-cache", 6379), local(other, 6380)], edges: [] }, seen);
      expect([infra(r), conf(r)]).toEqual([[other, "redis-cache"].sort(), { "api→redis-cache": "observed" }]);
    }
  });

  it("two servers seen on different ports are two nodes", () => {
    const other = { ...redis, key: "redis@localhost:6380" };
    expect(infra(withDiscovery(composeRedis, [used("api", redis), used("api", other)]))).toEqual(["cache", other.key]);
  });

  it("a server whose address one service doesn't tell is the one another service names, if there is only one", () => {
    const none = { nodes: [], edges: [] };
    const noAddress = { ...redis, key: "redis@redis" };
    const first = used("api", noAddress);
    expect(withDiscovery(none, [first]).nodes.find((n) => !n.service)).toMatchObject({ key: noAddress.key, label: "redis", endpoint: undefined });
    for (const seen of [
      [first, used("worker", redis)],
      [used("worker", redis), first],
    ])
      expect(Object.keys(conf(withDiscovery(none, seen)))).toEqual(["api→redis@localhost:6379", "worker→redis@localhost:6379"]);
    const two = withDiscovery(none, [first, used("worker", redis), used("web", { ...redis, key: "redis@localhost:6380" })]);
    expect(Object.keys(conf(two))).toEqual(["api→redis@redis", "web→redis@localhost:6380", "worker→redis@localhost:6379"]);
    // A queue in the cloud is known by its name, so another one never stands for it.
    const orders = { ...emails, key: "sqs@orders", label: "orders" };
    expect(infra(withDiscovery(none, [used("api", emails), used("api", orders)]))).toEqual(["sqs@emails", "sqs@orders"]);
  });

  describe("servers with addresses of their own", () => {
    const postgres = (at: string) => ({ key: `postgres@${at}`, kind: "database" as const, label: "postgres", tech: "postgres" });
    const users = postgres("users-db.example.com:5432");
    const orders = postgres("orders-db.example.com:5432");
    const none = { nodes: [], edges: [] };

    it("each has its node and its links, in whatever order they were seen", () => {
      const seen = [used("api", users), used("worker", orders), used("web", postgres("localhost:5432")), used("api", postgres("db:5432"))];
      const r = withDiscovery(none, seen);
      expect(infra(r)).toEqual(["postgres@db:5432", "postgres@localhost:5432", orders.key, users.key]);
      expect(Object.keys(conf(r))).toContain(`worker→${orders.key}`);
      expect(withDiscovery(none, [...seen].reverse())).toEqual(r);
    });

    it("removing one leaves the other", () => {
      const r = withDiscovery(none, [used("api", users), used("worker", orders)], removeNode(emptyTopology(), users.key));
      expect(infra(r)).toEqual([orders.key]);
    });

    it("a server on this machine is none of those at an IP address, whichever of them a file names", () => {
      const seen = [used("api", postgres("localhost:5432")), used("worker", postgres("10.0.0.5:5432")), used("web", postgres("10.0.0.6:5432"))];
      const own = (from: string, at: string) => `${from}→postgres@${at}:5432`;
      const env = (at: string): Discovery => ({ nodes: [{ ...postgres(at), endpoint: at, evidence: ev("env", "inferred") }], edges: [] });
      const each = [own("api", "localhost"), own("web", "10.0.0.6"), own("worker", "10.0.0.5")];
      for (const found of [none, env("10.0.0.5:5432"), env("localhost:5432")]) expect(Object.keys(conf(withDiscovery(found, seen)))).toEqual(each);
      const compose: Discovery = { nodes: discovery.nodes, edges: [] };
      expect(Object.keys(conf(withDiscovery(compose, seen)))).toEqual(["api→postgres", each[1], each[2]]);
    });

    it("two are never taken for the same node, in whatever order they were seen", () => {
      const at = (host: string) => ({ ...redis, key: `redis@${host}:6379` });
      const byHand = addNode(emptyTopology(), { key: "redis", kind: "cache", label: "Redis" });
      const [a, b] = [used("api", at("a.example.com")), used("worker", at("b.example.com"))];
      const both = ["api→redis@a.example.com:6379", "worker→redis@b.example.com:6379"];
      expect(Object.keys(conf(withDiscovery(none, [a], byHand)))).toEqual(["api→redis"]);
      expect(Object.keys(conf(withDiscovery(none, [a, b], byHand)))).toEqual(both);
      expect(Object.keys(conf(withDiscovery(none, [b, a], byHand)))).toEqual(both);
      // Keeping one makes no difference to the other, also once it isn't seen any more.
      const kept = keepEdge(byHand, "api", a.to, "cache", withDiscovery(none, [a, b], byHand).nodes);
      for (const seen of [[a, b], [b]]) expect(Object.keys(conf(withDiscovery(none, seen, kept)))).toEqual(both);
      // Nor is either the container that a file does name.
      const names = [used("api", at("my-redis")), used("worker", at("other-redis"))];
      expect(Object.keys(conf(withDiscovery(composeRedis, names)))).toEqual(["api→redis@my-redis:6379", "worker→redis@other-redis:6379"]);
    });

    it("one that was taken for the only server of its kind gets its own node once a file names it", () => {
      const seen = [used("api", redis)];
      // Its port on this machine isn't known.
      const cache = { ...composeRedis.nodes[0], endpoint: null };
      expect(conf(withDiscovery({ nodes: [cache], edges: [] }, seen))).toEqual({ "api→cache": "observed" });
      const env = { ...redis, endpoint: "localhost:6379", evidence: ev("env", "inferred") };
      expect(conf(withDiscovery({ nodes: [cache, env], edges: [] }, seen))).toEqual({ "api→redis@localhost:6379": "observed" });
    });
  });

  it("is the broker that discovery found, whichever of its ports compose lists first", () => {
    const rabbit = { key: "rabbitmq", kind: "queue" as const, label: "rabbitmq", tech: "rabbitmq", endpoint: "localhost:15672", ports: [15672, 5672] };
    const seen = { key: "rabbitmq@localhost:5672", kind: "queue" as const, label: "rabbitmq", tech: "rabbitmq" };
    const r = withDiscovery({ nodes: [{ ...rabbit, evidence: ev("compose", "declared") }], edges: [] }, [used("api", seen)]);
    expect(infra(r)).toEqual(["rabbitmq"]);
    expect(conf(r)).toEqual({ "api→rabbitmq": "observed" });
  });

  it("fades after a week, and with the service that used it", () => {
    expect(infra(merge(emptyTopology(), [used("api", redis, { lastSeen: "2026-10-01T12:00:00Z" })]))).toEqual(["postgres"]);
    expect(infra(merge(emptyTopology(), [used("left-the-project", redis)]))).toEqual(["postgres"]);
  });

  it("keeping a link to it keeps the node too, once runs no longer show it", () => {
    const { nodes } = merge(emptyTopology(), [used("api", redis), used("api", emails)]);
    const kept = keepEdge(keepEdge(emptyTopology(), "api", redis.key, "cache", nodes), "api", "postgres", "database", nodes);
    // Discovery finds postgres by itself, so only the link is saved.
    expect(kept.nodes).toEqual([{ key: redis.key, kind: "cache", label: "redis", endpoint: "localhost:6379" }]);
    expect(conf(merge(parseTopology(serializeTopology(kept))))).toMatchObject({ "api→redis@localhost:6379": "manual" });
    // And when it's seen again it is still one node.
    expect(infra(merge(kept, [used("api", redis)]))).toEqual(["postgres", redis.key]);
  });

  describe("a server you kept, once discovery finds it", () => {
    const kept = keepEdge(emptyTopology(), "api", redis.key, "cache", merge(emptyTopology(), [used("api", redis)]).nodes);
    const without: Discovery = { nodes: [], edges: [] };

    it("becomes that node, with your link, also when it's seen again", () => {
      for (const seen of [[], [used("api", redis)]]) {
        const r = withDiscovery(composeRedis, seen, kept);
        expect(infra(r)).toEqual(["cache"]);
        expect(r.nodes.find((n) => n.key === "cache")).toMatchObject({ manual: false, label: "cache" });
        expect(conf(r)).toEqual({ "api→cache": "manual" });
      }
      // A .env file names it as a run does.
      const env: Discovery = { nodes: [{ ...redis, endpoint: "localhost:6379", evidence: ev("env", "inferred") }], edges: [] };
      expect(conf(withDiscovery(env, [], kept))).toEqual({ "api→redis@localhost:6379": "manual" });
      // Only on the map: your file still has it for when the compose file is gone.
      expect(infra(withDiscovery(without, [], kept))).toEqual([redis.key]);
    });

    it("is found when you kept it by another name of this machine, as discovery used to write it", () => {
      const file = keepEdge(emptyTopology(), "api", "redis@127.0.0.1:6379", "cache");
      const env: Discovery = { nodes: [{ ...redis, endpoint: "localhost:6379", evidence: ev("env", "inferred") }], edges: [] };
      expect(conf(withDiscovery(env, [], file))).toEqual({ "api→redis@localhost:6379": "manual" });
    });

    it("can be removed under its new name, and so can your link", () => {
      const seen = [used("api", redis)];
      const { nodes } = withDiscovery(composeRedis, seen, kept);
      const unlinked = removeEdge(kept, "api", "cache", nodes);
      expect(conf(withDiscovery(composeRedis, seen, unlinked))).toEqual({});
      expect(conf(withDiscovery(composeRedis, seen, keepEdge(unlinked, "api", "cache", "cache")))).toEqual({ "api→cache": "manual" });
      const gone = withDiscovery(composeRedis, seen, removeNode(kept, "cache", nodes));
      expect([infra(gone), conf(gone)]).toEqual([[], {}]);
    });

    it("stays a node of its own when discovery finds another server, and so does one you added by name", () => {
      const other: Discovery = { nodes: [{ ...composeRedis.nodes[0], endpoint: "localhost:6380" }], edges: [] };
      expect(infra(withDiscovery(other, [], kept))).toEqual(["cache", redis.key]);
      for (const key of ["redis@10.0.0.6:6379", "redis@my-redis:6379", "redis@redis"]) {
        const mine = { ...redis, key };
        const file = keepEdge(emptyTopology(), "api", key, "cache", withDiscovery(without, [used("api", mine)]).nodes);
        for (const seen of [[], [used("api", mine)]]) {
          const r = withDiscovery(composeRedis, seen, file);
          expect([infra(r), conf(r)]).toEqual([["cache", key], { [`api→${key}`]: "manual" }]);
        }
      }
      const byHand = addNode(emptyTopology(), { key: "redis", kind: "cache", label: "Redis", endpoint: "localhost:6379" });
      expect(infra(withDiscovery(composeRedis, [], byHand))).toEqual(["cache", "redis"]);
    });
  });
});

describe("what you removed, once discovery finds it under another name", () => {
  const NOW = "2026-10-26T11:00:00Z";
  const node = (at: string) => ({ key: `redis@${at}`, kind: "cache" as const, label: "redis", tech: "redis" });
  const used = (from: string, n = node("localhost:6379")): Observation => ({ from, to: n.key, source: "otel", detail: "", lastSeen: NOW, node: n });
  const cache = { ...node("localhost:6379"), key: "cache", label: "cache", endpoint: "localhost:6379", evidence: ev("compose", "declared") };
  /** Discovery links services to it too, as it does for a .env file. */
  const found: Discovery = { nodes: [cache], edges: ["api", "worker"].map((from) => ({ from, to: "cache", kind: "cache", evidence: ev("env", "inferred") })) };
  const on = (file: ReturnType<typeof emptyTopology>, observed: Observation[] = [], discovery = found) => {
    const r = mergeTopology({ root: ROOT, services, discovery, observed, file, now: Date.parse(NOW) });
    return { infra: r.nodes.filter((n) => !n.service).map((n) => n.key), links: r.edges.map(edgeKey) };
  };
  const none = emptyTopology();

  const all = { infra: ["cache"], links: ["api→cache", "worker→cache"] };

  it("a link that runs show stays removed, whichever address of the server it had", () => {
    // Containers use its name.
    for (const n of [node("localhost:6379"), node("cache:6379")]) {
      const seen = [used("api", n), used("web")];
      expect(on(removeEdge(none, "api", n.key), seen, { nodes: [cache], edges: [] })).toEqual({ infra: ["cache"], links: ["web→cache"] });
    }
  });

  it("nothing that a file shows goes with it: not that server, nor another one", () => {
    const same = ["redis@localhost:6379", "redis@cache:6379"];
    const others = ["redis@localhost:6380", "redis@10.0.0.6:6379", "redis@my-redis:6379", "sqs@cache", "kafka@cache", "redis@redis"];
    for (const seen of [[], [used("api")]])
      for (const key of [...same, ...others]) expect(on(removeEdge(removeNode(none, key), "api", key), seen)).toEqual(all);
  });

  it("a link isn't back when a run's server is only taken for another one", () => {
    const only: Discovery = { nodes: [{ ...cache, endpoint: null }], edges: [] };
    for (const n of [node("localhost:6379"), node("redis")]) {
      expect(on(none, [used("api", n)], only).links).toEqual(["api→cache"]);
      expect(on(removeEdge(none, "api", n.key), [used("api", n), used("worker")], only)).toEqual({ infra: ["cache"], links: ["worker→cache"] });
      // The node it's taken for isn't the one you removed.
      expect(on(removeNode(none, n.key), [used("api", n)], only)).toEqual({ infra: ["cache"], links: ["api→cache"] });
    }
  });

  it("is back once you add it under its new name, or kept it under another", () => {
    const removed = removeEdge(none, "api", "redis@localhost:6379");
    expect(on(keepEdge(removed, "api", "cache", "cache")).links).toEqual(["api→cache", "worker→cache"]);
    const { nodes } = mergeTopology({
      root: ROOT,
      services,
      discovery: null,
      observed: [used("worker", node("cache:6379"))],
      file: none,
      now: Date.parse(NOW),
    });
    const kept = keepEdge(removeNode(none, "redis@localhost:6379"), "worker", "redis@cache:6379", "cache", nodes);
    expect(on(kept, [used("api")], { nodes: [cache], edges: [] })).toEqual(all);
  });
});

describe("observed.json", () => {
  const old = { from: "api", to: "worker", source: "traffic", detail: "trace", lastSeen: "2026-10-26T11:00:00Z" } as const;
  const node = { key: "sqs@emails", kind: "queue", label: "emails", tech: "sqs" } as const;

  it("a file from before nodes were saved still loads, and shows the same links", () => {
    const observed = parseObserved(JSON.stringify([old]));
    expect(observed).toEqual([old]);
    expect(conf(merge(emptyTopology(), observed))).toEqual({ "api→postgres": "declared", "api→worker": "observed" });
  });

  it("knows a service by its whole path too, as the workspace's own folder used to be saved", () => {
    const text = JSON.stringify([{ ...old, from: ROOT, to: `${ROOT}/worker` }]);
    expect(parseObserved(text, ROOT)).toEqual([{ ...old, from: ".", to: "worker" }]);
  });

  it.each(["", "[{", "{}", "null", '"text"'])("nothing is read from a broken file: %s", (text) => {
    expect(parseObserved(text)).toEqual([]);
  });

  it("leaves out entries that aren't observations, and keeps the rest", () => {
    const good = { ...old, to: node.key, node };
    const bad = [
      null,
      1,
      {},
      { ...old, to: 1 },
      { ...old, lastSeen: "yesterday" },
      { ...old, node: { key: 1 } },
      { ...old, node: { ...node, kind: "stream" } },
    ];
    expect(parseObserved(JSON.stringify([...bad, good]))).toEqual([good]);
  });

  it("the latest sighting of a link wins, and the list stays the same when there's none", () => {
    const list: Observation[] = [old];
    const later = { ...old, detail: "again", lastSeen: "2026-10-26T12:00:00Z" };
    const other: Observation = { ...old, source: "otel" };
    expect(addObserved(list, [later, other])).toEqual([later, other]);
    expect(addObserved([later], list)).toEqual([later]);
    expect(addObserved(list, [{ ...old }])).toBe(list);
  });
});

describe("topology.json", () => {
  it("a node without a label goes by its key", () => {
    const file = parseTopology('{"nodes":[{"key":"stripe","kind":"external"},{"key":"sentry","kind":"external","label":5}]}');
    const node = { key: "redis@localhost:6379", kind: "cache" as const, label: "redis", tech: "redis" };
    const seen: Observation = { from: "api", to: node.key, source: "otel", detail: "", lastSeen: "2026-10-26T11:00:00Z", node };
    expect(merge(file, [seen]).nodes.map((n) => n.label)).toEqual(expect.arrayContaining(["stripe", "sentry", "redis"]));
  });

  it.each([
    { example: "/shop/gw", root: "/shop" },
    { example: "/shop/gw/", root: "/shop" },
    { example: "C:\\shop\\gw", root: "C:\\shop" },
  ])("what was saved by whole paths, such as $example, holds for the same services now", ({ example, root }) => {
    const path = (name: string) => example.replace("gw", name);
    const services = ["gw", "db"].map((name) => ({ ...svc(name), path: path(name) }));
    const own = { ...svc("shop"), path: root };
    const file = {
      nodes: [{ key: path("jobs"), kind: "service", label: "jobs" }],
      edges: [
        { from: path("gw"), to: path("db"), kind: "http" },
        { from: path("gw"), to: path("jobs"), kind: "http" },
        { from: root, to: "redis@localhost:6379", kind: "cache" },
      ],
      removed: [`${path("gw")}→${root}`, path("old"), "stripe"],
      positions: { [root]: { x: 1, y: 2 }, [path("gw")]: { x: 3, y: 4 }, cache: { x: 5, y: 6 } },
    };
    const saved = parseTopology(JSON.stringify(file), root);
    expect(saved.removed).toEqual(["gw→.", "old", "stripe"]);
    expect(saved.positions).toEqual({ ".": { x: 1, y: 2 }, gw: { x: 3, y: 4 }, cache: { x: 5, y: 6 } });
    const redis = { key: "redis@localhost:6379", kind: "cache" as const, label: "redis", evidence: ev("env", "inferred") };
    const found = [{ from: "gw", to: ".", kind: "http" as const, evidence: ev("env", "inferred") }];
    const r = mergeTopology({ root, services: [...services, own], discovery: { nodes: [redis], edges: found }, observed: [], file: saved });
    expect(r.nodes.map((n) => n.key)).toEqual([".", "db", "gw", "jobs", "redis@localhost:6379"]);
    expect(conf(r)).toEqual({ ".→redis@localhost:6379": "manual", "gw→db": "manual", "gw→jobs": "manual" });
  });

  it("a path outside the workspace stays as it is", () => {
    const edges = [{ from: "/other/gw", to: "C:\\shop\\db", kind: "http" as const }];
    expect(parseTopology(JSON.stringify({ edges, removed: ["/other/gw"] }), "/shop")).toEqual({ ...emptyTopology(), edges, removed: ["/other/gw"] });
  });

  it("round-trips, sorting removals so diffs stay small", () => {
    const t = removeEdge(removeEdge({ ...emptyTopology(), positions: { api: { x: 1, y: 2 } } }, "b", "a"), "a", "b");
    const text = serializeTopology(t);
    expect(JSON.parse(text).removed).toEqual(["a→b", "b→a"]);
    expect(serializeTopology(parseTopology(text))).toBe(text);
  });

  it("ignores malformed entries instead of failing", () => {
    expect(parseTopology('{"edges":[{"from":"a"}],"removed":[1,"x"],"positions":null}')).toEqual({ ...emptyTopology(), removed: ["x"] });
  });
});
