/**
 * Which node a server is, played the way it happens in a project.
 * The rule these check is in docs/map.md, "Which node a server is".
 */
import { describe, expect, it } from "vitest";
import type { JourneyTarget } from "../flows/journey";
import { resolveTarget, targetNode } from "../flows/targets";
import type { Service } from "../lib/types";
import {
  addNode,
  edgeKey,
  emptyTopology,
  keepEdge,
  mergeTopology,
  removeEdge,
  removeNode,
  type Discovery,
  type Evidence,
  type NodeKind,
  type Observation,
} from "./model";

type Found = Discovery["nodes"][number];
const NOW = "2026-10-26T11:00:00Z";
const KINDS: Record<string, NodeKind> = { redis: "cache", postgres: "database", mongodb: "database", rabbitmq: "queue", kafka: "queue" };
const evidence = (source: "compose" | "env"): Evidence[] => [{ source, confidence: source === "env" ? "inferred" : "declared", detail: "" }];

/** A container. Without ports, discovery couldn't tell which it has on this machine. */
const container = (key: string, tech: string, ports: number[] = [], containerName?: string): Found => ({
  key,
  kind: KINDS[tech],
  label: key,
  tech,
  endpoint: ports.length ? `localhost:${ports[0]}` : null,
  ports,
  containerName,
  evidence: evidence("compose"),
});
/** A server that a .env file names, such as "redis@localhost:6379". */
const env = (key: string): Found => {
  const [tech, endpoint] = key.split("@");
  return { key, kind: KINDS[tech], label: tech, tech, endpoint, evidence: evidence("env") };
};
/** What a span tells: "redis@localhost:6379", "redis" when it doesn't tell the address, or "ext:anthropic" for a model's provider. */
function target(key: string): JourneyTarget {
  if (key.startsWith("ext:")) return { kind: "external", tech: key.slice(4), label: key.slice(4) };
  const [, tech, host, port] = /^(\w+)(?:@(.+):(\d+))?$/.exec(key)!;
  return { kind: KINDS[tech] as JourneyTarget["kind"], tech, label: tech, host, port: Number(port) || undefined };
}

/** A project with the services api, worker and web. Links are written "api→cache". */
function project() {
  const services = ["api", "worker", "web"].map((name) => ({ id: `/w/${name}`, name, path: `/w/${name}`, framework: null }) as unknown as Service);
  let discovery: Discovery = { nodes: [], edges: [] };
  let observed: Observation[] = [];
  let file = emptyTopology();
  const merge = (t = file, seen = observed) => mergeTopology({ root: "/w", services, discovery, observed: seen, file: t, now: Date.parse(NOW) });
  const known = () => merge({ ...file, removed: [] }).nodes;
  const ends = (link: string) => link.split("→") as [string, string];
  const ran: [string, JourneyTarget][] = [];

  return {
    /** What a scan finds from now on. */
    files(nodes: Found[], links: string[] = []) {
      discovery = { nodes, edges: links.map(ends).map(([from, to]) => ({ from, to, kind: "other", evidence: evidence("env") })) };
    },
    /** Requests in which services used servers: "api→redis@localhost:6379". */
    run(...uses: string[]) {
      for (const [from, key] of uses.map(ends)) {
        const node = targetNode(target(key), known());
        observed = [...observed, { from, to: node.key, source: "otel", detail: "", lastSeen: NOW, node }];
        ran.push([from, target(key)]);
      }
    },
    forgetRuns() {
      observed = [];
      ran.length = 0;
    },
    /** Remove, Keep link and Add a node, as the Map screen does them. Only what it shows can be removed or kept. */
    remove(what: string) {
      const { nodes, edges } = merge();
      expect([...nodes.map((n) => n.key), ...edges.map(edgeKey)]).toContain(what);
      const [from, to] = ends(what);
      file = to ? removeEdge(file, from, to) : removeNode(file, what);
    },
    keep(link: string) {
      const { nodes, edges } = merge();
      const e = edges.find((x) => edgeKey(x) === link)!;
      file = keepEdge(file, e.from, e.to, e.kind, nodes);
    },
    add(label: string, kind: NodeKind, endpoint?: string) {
      file = addNode(file, { key: label.toLowerCase().replace(" ", "-"), kind, label, ...(endpoint ? { endpoint } : {}) });
    },
    /** The map: its nodes that aren't services, and its links. */
    get map() {
      const { nodes, edges } = merge();
      const links = edges.map(edgeKey);
      // It makes no difference in which order runs showed them.
      expect(merge(file, [...observed].reverse()).edges.map(edgeKey)).toEqual(links);
      // A flow's map lights the node that the project map links to.
      const everything = known();
      const all = merge({ ...file, removed: [] }).edges.map(edgeKey);
      for (const [from, t] of ran) expect(all).toContain(`${from}→${resolveTarget(t, everything)}`);
      return { nodes: nodes.filter((n) => !n.service).map((n) => n.key), links };
    },
  };
}

describe("one server is one node", () => {
  it("a container, by each port and each name it has", () => {
    const p = project();
    p.files([container("rabbitmq", "rabbitmq", [15672, 5672], "my-rabbit")]);
    p.run("api→rabbitmq@localhost:5672", "worker→rabbitmq@rabbitmq:5672", "web→rabbitmq@my-rabbit:5672");
    expect(p.map).toEqual({ nodes: ["rabbitmq"], links: ["api→rabbitmq", "web→rabbitmq", "worker→rabbitmq"] });
  });

  it.each(["redis@cache:6379", "redis@cache.default.svc.cluster.local:6379"])(
    "a container whose port here isn't known, by localhost in one service and by its name in another: %s",
    (byName) => {
      const p = project();
      p.files([container("cache", "redis")]);
      p.run("api→redis@localhost:6379");
      expect(p.map).toEqual({ nodes: ["cache"], links: ["api→cache"] });
      p.run(`worker→${byName}`);
      expect(p.map).toEqual({ nodes: ["cache"], links: ["api→cache", "worker→cache"] });
      p.remove("api→cache");
      p.run("web→redis@localhost:6379");
      expect(p.map).toEqual({ nodes: ["cache"], links: ["web→cache", "worker→cache"] });
    },
  );

  it("a container whose port here isn't known, next to one whose port is", () => {
    const p = project();
    p.files([container("cache", "redis"), container("sessions", "redis", [6380])]);
    p.run("api→redis@localhost:6379", "worker→redis@localhost:6380");
    expect(p.map).toEqual({ nodes: ["cache", "sessions"], links: ["api→cache", "worker→sessions"] });
  });

  it("a server that a file names later, also when you kept it, and when its container is renamed", () => {
    const p = project();
    p.run("api→redis@localhost:6379");
    p.keep("api→redis@localhost:6379");
    for (const name of ["cache", "redis-cache"]) {
      p.files([container(name, "redis", [6379]), container("sessions", "redis", [6380])]);
      expect(p.map).toEqual({ nodes: [name, "sessions"], links: [`api→${name}`] });
    }
  });

  it("a server whose address no span tells, when there is only one it can be", () => {
    const p = project();
    p.run("api→redis", "worker→redis@localhost:6379");
    expect(p.map).toEqual({ nodes: ["redis@localhost:6379"], links: ["api→redis@localhost:6379", "worker→redis@localhost:6379"] });
    p.run("web→redis@localhost:6380");
    expect(p.map.nodes).toEqual(["redis@localhost:6379", "redis@localhost:6380", "redis@redis"]);
  });
});

describe("two addresses are two servers", () => {
  it.each([
    ["two names on the internet", "postgres@users-db.example.com:5432", "postgres@orders-db.example.com:5432"],
    ["two in the office", "postgres@10.0.0.5:5432", "postgres@10.0.0.6:5433"],
    ["one here and one in the office", "postgres@localhost:5432", "postgres@10.0.0.5:5432"],
    ["two ports here", "postgres@localhost:5432", "postgres@localhost:5433"],
    ["two containers", "postgres@users-db:5432", "postgres@orders-db:5432"],
    ["one here and a container, because nothing says they're one", "postgres@localhost:5432", "postgres@db:5432"],
  ])("%s, whether files name none, one or both", (_, one, other) => {
    for (const files of [[], [one], [other], [one, other]]) {
      const p = project();
      p.files(files.map(env));
      p.run(`api→${one}`);
      p.run(`worker→${other}`);
      const both = { nodes: [one, other].sort(), links: [`api→${one}`, `worker→${other}`] };
      expect(p.map).toEqual(both);
      p.keep(`api→${one}`);
      expect(p.map).toEqual(both);
      p.remove(one);
      expect(p.map).toEqual({ nodes: [other], links: [`worker→${other}`] });
    }
  });

  it.each([
    ["one in the office", "redis@10.0.0.6:6379"],
    ["one on another port", "redis@localhost:6380"],
    ["a container that no file names", "redis@my-redis:6379"],
  ])("a container and %s", (_, other) => {
    const p = project();
    p.files([container("cache", "redis", [6379])]);
    p.run(`worker→${other}`);
    expect(p.map).toEqual({ nodes: ["cache", other], links: [`worker→${other}`] });
    p.run("api→redis@localhost:6379", "web→redis@cache:6379");
    expect(p.map).toEqual({ nodes: ["cache", other], links: ["api→cache", "web→cache", `worker→${other}`] });
    // Your link stays with the server it was to.
    p.keep(`worker→${other}`);
    p.forgetRuns();
    expect(p.map).toEqual({ nodes: ["cache", other], links: [`worker→${other}`] });
  });

  it("two here, when either can be the container whose port isn't known", () => {
    for (const files of [[], [env("redis@localhost:6380")]]) {
      const p = project();
      p.files([container("cache", "redis"), ...files]);
      p.run("api→redis@localhost:6379", "worker→redis@localhost:6380");
      expect(p.map).toEqual({
        nodes: ["cache", "redis@localhost:6379", "redis@localhost:6380"],
        links: ["api→redis@localhost:6379", "worker→redis@localhost:6380"],
      });
    }
  });

  it("one here, when it can be either of two containers of its kind", () => {
    const p = project();
    p.files([container("cache", "redis"), container("sessions", "redis")]);
    p.run("api→redis@localhost:6379", "worker→redis@cache:6379", "web→redis@sessions:6379");
    expect(p.map).toEqual({
      nodes: ["cache", "redis@localhost:6379", "sessions"],
      links: ["api→redis@localhost:6379", "web→sessions", "worker→cache"],
    });
  });

  it("one you added with its address, and a container that has the name you gave it", () => {
    const p = project();
    p.add("Cache", "cache", "10.0.0.5:6379");
    p.run("api→redis@cache:6379", "worker→redis@10.0.0.5:6379");
    expect(p.map).toEqual({ nodes: ["cache", "redis@cache:6379"], links: ["api→redis@cache:6379", "worker→cache"] });
  });
});
