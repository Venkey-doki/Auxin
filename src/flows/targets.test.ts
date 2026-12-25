import { describe, expect, it } from "vitest";
import type { MapNode, NodeKind } from "../map/model";
import type { Service } from "../lib/types";
import type { JourneyTarget } from "./journey";
import { resolveTarget, sameNode, targetNode } from "./targets";

/** A node discovery found; `tech` is null where it didn't recognise the image. */
const found = (key: string, kind: NodeKind, tech: string | null, endpoint?: string, label = key): MapNode => ({
  key,
  kind,
  label,
  tech: tech ?? undefined,
  endpoint,
  manual: false,
  evidence: [],
});
const added = (label: string, kind: NodeKind, endpoint?: string): MapNode => ({ key: label.toLowerCase(), kind, label, endpoint, manual: true, evidence: [] });
const redis = (host?: string, port?: number): JourneyTarget => ({ kind: "cache", tech: "redis", label: "redis", host, port });
const postgres = (host?: string, port?: number): JourneyTarget => ({ kind: "database", tech: "postgres", label: "postgres", host, port });
const queue = (tech: string, label: string, host?: string, port?: number): JourneyTarget => ({ kind: "queue", tech, label, host, port });

const compose = found("cache", "cache", "redis", "localhost:6379");
const second = found("sessions", "cache", "redis", "localhost:6380");

describe("resolveTarget", () => {
  it.each([
    ["the same port", redis("localhost", 6380)],
    ["another name for this machine", redis("127.0.0.1", 6380)],
    ["IPv6", redis("::1", 6380)],
    ["this machine, seen from a container", redis("host.docker.internal", 6380)],
  ])("finds a node by its local address: %s", (_, target) => {
    expect(resolveTarget(target, [compose, second])).toBe("sessions");
  });

  it("fills in the usual port, which libraries leave out", () => {
    expect(resolveTarget(redis("localhost"), [compose, second])).toBe("cache");
    expect(resolveTarget(redis("localhost"), [])).toBe("redis@localhost:6379");
    // A socket is always on this machine.
    expect(resolveTarget(postgres("/var/run/postgresql"), [found("db", "database", "postgres", "localhost:5432"), found("db-2", "database", "postgres")])).toBe(
      "db",
    );
  });

  it("knows a server by its address, even when discovery didn't recognise its image", () => {
    const custom = found("my-cache", "service", null, "localhost:6379");
    expect(resolveTarget(redis("localhost", 6379), [custom, second])).toBe("my-cache");
    expect(resolveTarget(queue("sqs", "emails", "localhost", 4566), [found("localstack", "external", "aws", "localhost:4566")])).toBe("localstack");
  });

  it("finds a container by the name other containers use for it", () => {
    expect(resolveTarget(redis("sessions", 6379), [compose, second])).toBe("sessions");
  });

  it("falls back to the only node with that technology", () => {
    const k8s = found("redis-master", "cache", "redis");
    const db = found("postgres", "database", "postgres", "localhost:5432");
    expect(resolveTarget(redis(), [compose, db])).toBe("cache");
    expect(resolveTarget(redis("localhost", 6379), [k8s, db])).toBe("redis-master");
    // With two, nothing says which one it is.
    expect(resolveTarget(redis(), [compose, second])).toBe("redis@redis");
  });

  it("two Redis servers on different ports stay separate", () => {
    expect(resolveTarget(redis("localhost", 6380), [compose])).toBe("redis@localhost:6380");
    expect(resolveTarget(redis("cache.lan", 6380), [found("redis@cache.lan:6379", "cache", "redis", "cache.lan:6379", "redis")])).toBe("redis@cache.lan:6380");
  });

  it("a server elsewhere isn't the one on this machine, and the other way round", () => {
    const local = found("db", "database", "postgres", "localhost:5432");
    const remote = found("postgres@db.example.com:5432", "database", "postgres", "db.example.com:5432", "postgres");
    expect(resolveTarget(postgres("DB.example.com", 5432), [local])).toBe(remote.key);
    expect(resolveTarget(postgres("DB.example.com", 5432), [remote, local])).toBe(remote.key);
    expect(resolveTarget(postgres("localhost", 5432), [remote])).toBe("postgres@localhost:5432");
  });

  it.each([
    ["two names on the internet", "users-db.example.com", "orders-db.example.com"],
    ["two IP addresses", "10.0.0.5", "10.0.0.6"],
    ["two IP addresses, by IPv6", "fd00::5", "fd00::6"],
    ["two containers", "users-db", "orders-db"],
    ["a container and a name on the internet", "users-db", "orders-db.example.com"],
    ["an IP address and a name on the internet", "10.0.0.5", "orders-db.example.com"],
    ["this machine and an IP address", "localhost", "10.0.0.5"],
    ["this machine and an IP address, by IPv6", "localhost", "fd00::5"],
    ["this machine and a name in the office", "localhost", "orders-db.lan"],
    ["this machine and a container", "localhost", "orders-db"],
  ])("servers with different addresses stay separate: %s", (_, one, other) => {
    for (const [a, b] of [
      [one, other],
      [other, one],
    ]) {
      const known = found(`postgres@${a}:5432`, "database", "postgres", `${a}:5432`, "postgres");
      // Also when it's on the map because you kept it.
      for (const node of [known, { ...known, tech: undefined, manual: true }]) {
        for (const port of [5432, 5433]) expect(resolveTarget(postgres(b, port), [node])).toBe(`postgres@${b}:${port}`);
        expect(resolveTarget(postgres(a, 5432), [node])).toBe(known.key);
      }
    }
  });

  it("a container isn't one with another name, nor a server elsewhere, also when it's the only one of its kind", () => {
    for (const db of [found("db", "database", "postgres", "localhost:5433"), found("db", "database", "postgres")]) {
      for (const host of ["my-db", "my-db.default.svc.cluster.local", "10.0.0.5", "fd00::5", "db.lan"])
        for (const port of [5432, 5433]) expect(resolveTarget(postgres(host, port), [db])).toBe(`postgres@${host}:${port}`);
    }
  });

  it("a container that publishes no port isn't a server on the internet", () => {
    for (const tech of ["postgres", null])
      expect(resolveTarget(postgres("db.example.com"), [found("postgres", "database", tech)])).toBe("postgres@db.example.com:5432");
    // You didn't say where the one you added is.
    expect(resolveTarget(postgres("db.example.com"), [added("Postgres", "database")])).toBe("postgres");
  });

  it("knows a server by every port its container publishes", () => {
    const broker = { ...found("rabbitmq", "queue", "rabbitmq", "localhost:15672"), ports: [15672, 5672] };
    expect(resolveTarget(queue("rabbitmq", "emails", "localhost", 5672), [broker])).toBe("rabbitmq");
    expect(resolveTarget(queue("rabbitmq", "emails", "localhost", 5673), [broker])).toBe("rabbitmq@localhost:5673");
  });

  it("knows a container by the name compose gives it, unless that is another one's service name", () => {
    const named = { ...compose, containerName: "my-redis" };
    expect(resolveTarget(redis("My-Redis", 6379), [second, named])).toBe("cache");
    expect(resolveTarget(redis("sessions", 6379), [{ ...compose, containerName: "sessions" }, second])).toBe("sessions");
  });

  it("knows a Kubernetes service by its short and its full name", () => {
    const full = "cache.default.svc.cluster.local";
    expect(resolveTarget(redis(full), [found("cache", "cache", "redis"), found("sessions", "cache", "redis")])).toBe("cache");
    expect(resolveTarget(redis(full), [found("redis@cache:6379", "cache", "redis", "cache:6379", "redis")])).toBe("redis@cache:6379");
    expect(resolveTarget(redis("cache.example.com"), [found("cache", "cache", "redis", "localhost:6379")])).toBe("redis@cache.example.com:6379");
  });

  it("knows an Atlas cluster by the servers that answer for it, which have other names in the same domain", () => {
    const mongo = (host: string): JourneyTarget => ({ kind: "database", tech: "mongodb", label: "mongodb", host, port: 27017 });
    const atlas = found("mongodb@cluster0.ab1cd.mongodb.net", "database", "mongodb", "cluster0.ab1cd.mongodb.net", "mongodb");
    const local = found("mongo", "database", "mongodb", "localhost:27017");
    expect(resolveTarget(mongo("atlas-x1-shard-00-01.ab1cd.mongodb.net"), [atlas, local])).toBe(atlas.key);
    expect(resolveTarget(mongo("cluster0-shard-00-01.zz9zz.mongodb.net"), [atlas, local])).toBe("mongodb@cluster0-shard-00-01.zz9zz.mongodb.net:27017");
    // With two clusters in the domain, nothing says whose server it is.
    const orders = found("mongodb@orders.ab1cd.mongodb.net", "database", "mongodb", "orders.ab1cd.mongodb.net", "mongodb");
    const server = "atlas-x1-shard-00-01.ab1cd.mongodb.net";
    expect(resolveTarget(mongo(server), [atlas, orders])).toBe(`mongodb@${server}:27017`);
  });

  it("isn't taken for a server that only runs showed, unless its own address isn't known", () => {
    const seen: MapNode = {
      ...found("redis@localhost:6380", "cache", "redis", "localhost:6380", "redis"),
      evidence: [{ source: "otel", confidence: "observed", detail: "" }],
    };
    expect(resolveTarget(redis("cache", 6379), [seen])).toBe("redis@cache:6379");
    const elsewhere = { ...seen, key: "redis@10.0.0.5:6379", endpoint: "10.0.0.5:6379" };
    expect(resolveTarget(redis("localhost", 6379), [elsewhere, found("cache", "cache", "redis")])).toBe("cache");
    // Once this one is recorded they're two nodes, so it isn't lit as the other until then.
    const full = "cache.default.svc.cluster.local";
    expect(resolveTarget(redis(full), [{ ...seen, key: "redis@cache:6379", endpoint: "cache:6379" }])).toBe(`redis@${full}:6379`);
    expect(resolveTarget(redis(), [seen])).toBe(seen.key);
  });

  it("recognises nodes you added by hand, which name no technology", () => {
    expect(resolveTarget(redis("localhost", 6379), [added("Redis", "cache")])).toBe("redis");
    // Without a port, it's the usual one.
    expect(resolveTarget(redis("localhost", 6379), [added("Redis", "cache", "localhost")])).toBe("redis");
    expect(resolveTarget(redis("localhost", 6380), [added("Redis", "cache", "localhost")])).toBe("redis@localhost:6380");
    expect(resolveTarget(queue("sqs", "emails"), [added("Emails", "queue")])).toBe("emails");
    // The container that reads the queue often has the queue's name.
    expect(resolveTarget(queue("sqs", "emails"), [found("emails", "service", null)])).toBe("sqs@emails");
  });

  it("every cloud queue is a node of its own", () => {
    const emails = found("sqs@emails", "queue", "sqs", undefined, "emails");
    expect(resolveTarget(queue("sqs", "emails", "sqs.us-east-1.amazonaws.com", 443), [emails])).toBe("sqs@emails");
    expect(resolveTarget(queue("sqs", "orders", "sqs.us-east-1.amazonaws.com", 443), [emails])).toBe("sqs@orders");
  });

  it("a broker is one node, whatever its queues are called", () => {
    const broker = found("rabbitmq", "queue", "rabbitmq", "localhost:5672");
    expect(resolveTarget(queue("rabbitmq", "emails", "localhost", 5672), [broker])).toBe("rabbitmq");
    expect(resolveTarget(queue("rabbitmq", "emails", "localhost"), [])).toBe("rabbitmq@localhost:5672");
    // Kafka's Node client doesn't say where the broker is.
    expect(resolveTarget(queue("kafka", "orders"), [found("kafka", "queue", "kafka", "localhost:9092")])).toBe("kafka");
    expect(resolveTarget(queue("kafka", "orders"), [])).toBe("kafka@orders");
    expect(resolveTarget(queue("kafka", "payments"), [found("kafka@orders", "queue", "kafka", undefined, "orders")])).toBe("kafka@payments");
  });

  it("never takes one of your services for a server", () => {
    const service = { ...found("redis", "service", null), service: {} as Service };
    expect(resolveTarget(redis("redis", 6379), [service])).toBe("redis@redis:6379");
  });

  it("names outside APIs as discovery does", () => {
    const stripe: JourneyTarget = { kind: "external", tech: "http", label: "api.stripe.com", host: "api.stripe.com", port: 443 };
    expect(resolveTarget(stripe, [])).toBe("ext:api.stripe.com");
  });
});

describe("targetNode", () => {
  it("describes a new node: a server by its technology, a queue by its name", () => {
    expect(targetNode(redis("localhost", 6379), [])).toEqual({ key: "redis@localhost:6379", kind: "cache", label: "redis", tech: "redis" });
    expect(targetNode(queue("rabbitmq", "emails", "localhost", 5672), [])).toEqual({
      key: "rabbitmq@localhost:5672",
      kind: "queue",
      label: "rabbitmq",
      tech: "rabbitmq",
    });
    expect(targetNode(queue("sqs", "emails", "sqs.us-east-1.amazonaws.com"), [])).toEqual({ key: "sqs@emails", kind: "queue", label: "emails", tech: "sqs" });
  });

  it("keeps the address of a server that a file names, because the name can change", () => {
    expect(targetNode(redis("localhost", 6379), [compose])).toEqual({ key: "redis@localhost:6379", kind: "cache", label: "redis", tech: "redis" });
    expect(targetNode(redis("cache", 6379), [compose]).key).toBe("redis@cache:6379");
  });

  it("names the emulator that a cloud queue is in, because the queue's key has no address", () => {
    const localstack = found("localstack", "external", "aws", "localhost:4566");
    expect(targetNode(queue("sqs", "emails", "localhost", 4566), [localstack])).toEqual({
      key: "localstack",
      kind: "external",
      label: "localstack",
      tech: "aws",
    });
  });
});

describe("targetNode, for what a run showed", () => {
  it("is what was seen, not a guess, because the guess can change", () => {
    expect(targetNode(redis("10.0.0.7", 6379), [compose]).key).toBe("redis@10.0.0.7:6379");
    expect(targetNode(redis(), [compose]).key).toBe("redis@redis");
  });
});

describe("sameNode", () => {
  const seen = targetNode(redis("localhost", 6380), []);

  it("finds a node seen earlier under the name discovery gives it now", () => {
    expect(sameNode(seen, [compose, second])).toBe(second);
    expect(sameNode(targetNode(redis(), []), [compose])).toBe(compose);
    // Its container was renamed since.
    expect(sameNode({ key: "redis", kind: "cache", label: "redis", tech: "redis" }, [compose])).toBe(compose);
  });

  it("doesn't guess when another server can be that node too", () => {
    const at = (host: string, port?: number) => targetNode(redis(host, port), []);
    const mine = at("localhost");
    // Discovery couldn't read its port on this machine.
    const cache = found("cache", "cache", "redis");
    expect(sameNode(mine, [cache], [mine, at("localhost", 6380)])).toBeUndefined();
    // These can't be it, or are known to be it or another one.
    const others = [at("10.0.0.5"), at("my-redis"), at("cache"), at("cache", 6380), at("sessions"), targetNode(postgres("localhost"), [])];
    expect(sameNode(mine, [cache, second], [mine, ...others, at("localhost", 6380)])).toBe(cache);
    // One you added without an address can be any of them.
    const byHand = added("Redis", "cache");
    expect(sameNode(at("my-redis"), [byHand])).toBe(byHand);
    for (const other of [at("other-redis"), at("my-redis", 6380), mine]) expect(sameNode(at("my-redis"), [byHand], [other])).toBeUndefined();
    // Nor is a cluster's second server another one.
    const mongo = (host: string) => targetNode({ kind: "database", tech: "mongodb", label: "mongodb", host }, []);
    const shards = [mongo("atlas-x1-shard-00-00.ab1cd.mongodb.net"), mongo("atlas-x1-shard-00-01.ab1cd.mongodb.net")];
    const mine2 = added("MongoDB", "database");
    for (const shard of shards) expect(sameNode(shard, [mine2], shards)).toBe(mine2);
  });

  it("finds none when nothing on the map can be it", () => {
    expect(sameNode(seen, [compose])).toBeUndefined();
    expect(sameNode({ key: "gone", kind: "cache", label: "gone" }, [compose])).toBeUndefined();
  });
});
