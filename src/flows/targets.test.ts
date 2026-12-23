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
    expect(resolveTarget(redis("10.0.0.7", 6379), [compose, db])).toBe("cache");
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

  it("recognises nodes you added by hand, which name no technology", () => {
    expect(resolveTarget(redis("localhost", 6379), [added("Redis", "cache")])).toBe("redis");
    expect(resolveTarget(redis("localhost", 6379), [added("Redis", "cache", "localhost")])).toBe("redis");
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

  it("describes the node that's there already", () => {
    expect(targetNode(redis("localhost", 6379), [compose])).toEqual({ key: "cache", kind: "cache", label: "cache", tech: "redis" });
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

  it("finds none when nothing on the map can be it", () => {
    expect(sameNode(seen, [compose])).toBeUndefined();
    expect(sameNode({ key: "gone", kind: "cache", label: "gone" }, [compose])).toBeUndefined();
  });
});
