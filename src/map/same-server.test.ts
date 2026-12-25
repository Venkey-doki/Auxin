/**
 * Which node a server is, and what removing one means, played the way it happens in a project.
 * The rule these check is in docs/map.md, "Which node a server is".
 */
import { describe, expect, it } from "vitest";
import type { JourneyTarget } from "../flows/journey";
import { resolveTarget, targetNode } from "../flows/targets";
import type { Service } from "../lib/types";
import {
  addNode,
  bringBack,
  edgeKey,
  emptyTopology,
  keepEdge,
  mergeTopology,
  removedByYou,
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
/** The key that discovery gives a server on this machine, whichever name a file uses. */
const here = (key: string) => key.replace(/@(127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal):/, "@localhost:");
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
  const ends = (link: string) => link.split("→") as [string, string];
  const ran: [string, JourneyTarget][] = [];

  return {
    /** What a scan finds from now on. Links have the address that the file has. */
    files(nodes: Found[], links: string[] = []) {
      const edges = new Map<string, Discovery["edges"][number]>();
      for (const [from, to] of links.map(ends)) {
        const link = { from, to: here(to), kind: "other" as const, evidence: evidence("env"), written: [] };
        const { written = [], ...rest } = edges.get(edgeKey(link)) ?? link;
        edges.set(edgeKey(link), { ...rest, ...(link.to.includes("@localhost:") ? { written: [...written, to] } : {}) });
      }
      discovery = { nodes, edges: [...edges.values()] };
    },
    /** What was removed in a version that made a node of each name of this machine. */
    removedBefore(...removed: string[]) {
      file = { ...file, removed };
    },
    /** Requests in which services used servers: "api→redis@localhost:6379". */
    run(...uses: string[]) {
      for (const [from, key] of uses.map(ends)) {
        const node = targetNode(target(key), merge().known);
        observed = [...observed, { from, to: node.key, source: "otel", detail: "", lastSeen: NOW, node }];
        ran.push([from, target(key)]);
      }
    },
    forgetRuns() {
      observed = [];
      ran.length = 0;
    },
    /** Remove, Keep link, Add a link or node, and Bring back, as the Map screen does them. Only what it shows can be removed or kept. */
    remove(what: string) {
      const { nodes, edges } = merge();
      expect([...nodes.map((n) => n.key), ...edges.map(edgeKey)]).toContain(what);
      const [from, to] = ends(what);
      file = to ? removeEdge(file, from, to, nodes) : removeNode(file, what, nodes);
    },
    keep(link: string) {
      const { nodes, edges } = merge();
      const e = edges.find((x) => edgeKey(x) === link)!;
      file = keepEdge(file, e.from, e.to, e.kind, nodes);
    },
    link(link: string) {
      const [from, to] = ends(link);
      file = keepEdge(file, from, to, "database", merge().nodes);
    },
    add(label: string, kind: NodeKind, endpoint?: string) {
      file = addNode(file, { key: label.toLowerCase().replace(" ", "-"), kind, label, ...(endpoint ? { endpoint } : {}) });
    },
    bringBack(what: string) {
      expect(this.removed).toContain(what);
      file = bringBack(file, what);
    },
    /** What the Map screen lists as removed. */
    get removed() {
      const { nodes, edges } = merge();
      return removedByYou(file, nodes, edges);
    },
    /** The map: its nodes that aren't services, and its links. */
    get map() {
      const { nodes, edges } = merge();
      const links = edges.map(edgeKey);
      // It makes no difference in which order runs showed them.
      expect(merge(file, [...observed].reverse()).edges.map(edgeKey)).toEqual(links);
      // A flow's map lights the node that the project map links to, or one you removed.
      const everything = merge({ ...file, removed: file.removed.filter((k) => !k.includes("→")) });
      for (const [from, t] of ran) {
        const to = resolveTarget(t, everything.known);
        if (everything.nodes.some((n) => n.key === to)) expect(everything.edges.map(edgeKey)).toContain(`${from}→${to}`);
        else expect(file.removed.map(here)).toContain(to);
      }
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

  it("two names of a Kubernetes service, as long as only runs show them", () => {
    const [short, full] = ["redis@cache:6379", "redis@cache.default.svc.cluster.local:6379"];
    const p = project();
    p.run(`api→${short}`, `worker→${full}`);
    expect(p.map.links).toEqual([`api→${short}`, `worker→${full}`]);
    p.files([env(short)]);
    expect(p.map).toEqual({ nodes: [short], links: [`api→${short}`, `worker→${short}`] });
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

  it("one here, when two containers publish its port, as in a compose file for tests, also after you removed one", () => {
    const p = project();
    p.files([container("db", "postgres", [5432], "my-db"), container("db-test", "postgres", [5432], "my-db")]);
    p.run("api→postgres@localhost:5432", "worker→postgres@db:5432", "web→postgres@my-db:5432");
    const own = ["api→postgres@localhost:5432", "web→postgres@my-db:5432"];
    expect(p.map).toEqual({ nodes: ["db", "db-test", "postgres@localhost:5432", "postgres@my-db:5432"], links: [...own, "worker→db"] });
    p.remove("db");
    expect(p.map.links).toEqual(own);
  });

  it("one here, when you added two nodes with its address", () => {
    const p = project();
    p.add("Main cache", "cache", "localhost:6379");
    p.add("Cache", "cache", "127.0.0.1:6379");
    p.run("api→redis@localhost:6379");
    expect(p.map).toEqual({ nodes: ["cache", "main-cache", "redis@localhost:6379"], links: ["api→redis@localhost:6379"] });
    // A file does say which it is.
    p.files([container("redis", "redis", [6379])]);
    expect(p.map).toEqual({ nodes: ["cache", "main-cache", "redis"], links: ["api→redis"] });
  });

  it("one you added with its address, and a container that has the name you gave it", () => {
    const p = project();
    p.add("Cache", "cache", "10.0.0.5:6379");
    p.run("api→redis@cache:6379", "worker→redis@10.0.0.5:6379");
    expect(p.map).toEqual({ nodes: ["cache", "redis@cache:6379"], links: ["api→redis@cache:6379", "worker→cache"] });
  });
});

describe("what you removed", () => {
  it("a link stays removed when a file names the server later, until you bring it back", () => {
    const p = project();
    p.run("api→redis@localhost:6379");
    p.remove("api→redis@localhost:6379");
    p.files([container("cache", "redis", [6379])]);
    p.run("api→redis@localhost:6379");
    expect(p.map).toEqual({ nodes: ["cache"], links: [] });
    p.bringBack("api→redis@localhost:6379");
    expect(p.map.links).toEqual(["api→cache"]);
  });

  it("a link stays removed when its server is only taken for another one now", () => {
    const p = project();
    p.run("api→redis");
    p.remove("api→redis@redis");
    p.files([container("cache", "redis", [6379])]);
    p.run("worker→redis");
    expect(p.map).toEqual({ nodes: ["cache"], links: ["worker→cache"] });
  });

  it("a node with a file's name stays removed, by whichever address runs show it", () => {
    const p = project();
    p.files([container("cache", "redis", [6379])], ["api→cache"]);
    p.remove("cache");
    p.run("api→redis@localhost:6379", "worker→redis@cache:6379");
    expect(p.map).toEqual({ nodes: [], links: [] });
  });

  it("a node that a file shows under another name isn't the one you removed, and has all its links", () => {
    const p = project();
    p.run("api→redis@localhost:6379");
    p.remove("redis@localhost:6379");
    expect(p.map).toEqual({ nodes: [], links: [] });
    p.files([container("cache", "redis", [6379])], ["worker→cache"]);
    expect(p.map).toEqual({ nodes: ["cache"], links: ["api→cache", "worker→cache"] });
  });

  it("removing a duplicate never takes the real node with it, once Auxin knows they are one", () => {
    // A version that knew only the first port showed RabbitMQ twice, and so does a port that can't be read.
    for (const [real, duplicate] of [
      [container("rabbitmq", "rabbitmq", [15672, 5672]), "rabbitmq@localhost:5672"],
      [container("cache", "redis", [6379]), "redis@localhost:6379"],
    ] as const) {
      const p = project();
      p.files([{ ...real, ports: [], endpoint: null }, env(duplicate)], [`api→${duplicate}`, `worker→${real.key}`]);
      p.run(`web→${duplicate}`);
      const left = p.map.nodes;
      expect(left).toEqual([real.key, duplicate]);
      p.remove(duplicate);
      expect(p.map).toEqual({ nodes: [real.key], links: [`worker→${real.key}`] });
      p.files([real], [`api→${real.key}`, `worker→${real.key}`]);
      expect(p.map).toEqual({ nodes: [real.key], links: [`api→${real.key}`, `web→${real.key}`, `worker→${real.key}`] });
    }
  });

  it("removing a duplicate link never hides the one that a file shows", () => {
    const p = project();
    p.files([container("cache", "redis"), env("redis@localhost:6379")], ["api→redis@localhost:6379"]);
    p.run("api→redis@localhost:6379");
    p.remove("api→redis@localhost:6379");
    p.files([container("cache", "redis", [6379])], ["api→cache"]);
    expect(p.map).toEqual({ nodes: ["cache"], links: ["api→cache"] });
  });

  it("removing the link to a duplicate, and then the duplicate, leaves what runs show of the node you added", () => {
    const p = project();
    p.files([env("redis@localhost:6379")], ["api→redis@localhost:6379"]);
    p.run("api→redis@localhost:6379");
    p.add("Main cache", "cache", "localhost:6379");
    expect(p.map.links).toEqual(["api→main-cache", "api→redis@localhost:6379"]);
    p.remove("api→redis@localhost:6379");
    expect(p.map).toEqual({ nodes: ["main-cache", "redis@localhost:6379"], links: ["api→main-cache"] });
    p.remove("redis@localhost:6379");
    expect(p.map).toEqual({ nodes: ["main-cache"], links: ["api→main-cache"] });
    p.remove("api→main-cache");
    expect(p.map).toEqual({ nodes: ["main-cache"], links: [] });
  });

  it.each([
    ["only runs showed", [], "redis@localhost:6379"],
    ["a .env file names", [env("redis@localhost:6379")], "redis@localhost:6379"],
    ["compose names", [container("cache", "redis", [6379])], "cache"],
  ])("a server that %s gets its links back when you add it by hand under a better name", (_, files, key) => {
    const p = project();
    p.files(files);
    p.run("api→redis@localhost:6379");
    p.remove(key);
    p.add("Main cache", "cache", "localhost:6379");
    expect(p.map).toEqual({ nodes: ["main-cache"], links: ["api→main-cache"] });
    p.run("worker→redis@localhost:6379");
    expect(p.map).toEqual({ nodes: ["main-cache"], links: ["api→main-cache", "worker→main-cache"] });
    // Removing yours leaves what was found, as before you added it.
    p.remove("main-cache");
    p.bringBack(key);
    expect(p.map).toEqual({ nodes: [key], links: [`api→${key}`, `worker→${key}`] });
  });

  it("a server you add by hand instead has every link: from files, and from runs by each of its names", () => {
    const file = env("redis@localhost:6379");
    const compose = container("rabbitmq", "rabbitmq", [15672, 5672], "my-rabbit");
    const k8s = container("cache", "redis");
    // Without a port, as mongodb+srv:// URLs are.
    const atlas = env("mongodb@cluster0.ab1cd.mongodb.net");
    for (const [node, endpoint, uses] of [
      [file, "localhost:6379", ["worker→redis@127.0.0.1:6379"]],
      [atlas, "cluster0.ab1cd.mongodb.net", ["worker→mongodb@atlas-x1-shard-00-01.ab1cd.mongodb.net:27017"]],
      // The map shows its first port, which is the admin page's.
      [compose, "localhost:15672", ["worker→rabbitmq@localhost:5672"]],
      [compose, "localhost:5672", ["worker→rabbitmq@rabbitmq:5672", "web→rabbitmq@my-rabbit:5672"]],
      [k8s, "cache:6379", ["worker→redis@cache.default.svc.cluster.local:6379", "web→redis"]],
    ] as const) {
      const p = project();
      p.files([node], [`api→${node.key}`]);
      p.run(...uses);
      p.remove(node.key);
      p.add("Main", node.kind, endpoint);
      const links = ["api→main", ...uses.map((u) => u.replace(/→.*/, "→main"))].sort();
      expect(p.map).toEqual({ nodes: ["main"], links });
      // It can go like any other.
      p.remove("main");
      expect(p.map).toEqual({ nodes: [], links: [] });
    }
  });

  it("an outside API you add by hand instead has its links", () => {
    const stripe: Found = { key: "ext:api.stripe.com", kind: "external", label: "api.stripe.com", evidence: evidence("env") };
    const p = project();
    p.files([stripe], ["api→ext:api.stripe.com"]);
    p.remove("ext:api.stripe.com");
    p.add("Stripe", "external", "api.stripe.com");
    expect(p.map).toEqual({ nodes: ["stripe"], links: ["api→stripe"] });
    p.run("worker→ext:api.stripe.com");
    expect(p.map).toEqual({ nodes: ["stripe"], links: ["api→stripe", "worker→stripe"] });
  });

  it("a link you removed before stays removed when you add its server by hand instead", () => {
    for (const cache of [container("cache", "redis", [6379]), env("redis@localhost:6379")]) {
      const p = project();
      p.files([cache], [`api→${cache.key}`, `worker→${cache.key}`]);
      p.remove(`api→${cache.key}`);
      p.remove(cache.key);
      p.add("Main cache", "cache", "localhost:6379");
      expect(p.map).toEqual({ nodes: ["main-cache"], links: ["worker→main-cache"] });
      // It was the file's. A run does show this one.
      p.run("api→redis@localhost:6379");
      expect(p.map.links).toEqual(["api→main-cache", "worker→main-cache"]);
    }
  });

  it("one you added isn't what you removed when nothing says so, or when it can be two", () => {
    for (const [files, name, endpoint] of [
      // You didn't say where it is.
      [[container("cache", "redis", [6379])], "Redis", undefined],
      [[container("cache", "redis", [6379])], "Main cache", "10.0.0.5:6379"],
      [[container("cache", "redis", [6379]), container("cache-test", "redis", [6379])], "Main cache", "localhost:6379"],
    ] as const) {
      const p = project();
      p.files([...files], ["api→cache"]);
      p.run("worker→redis@cache:6379");
      p.remove("cache");
      p.add(name, "cache", endpoint);
      expect(p.map.links).toEqual([]);
    }
  });

  it("a removal goes by the name on the map, so a renamed container is shown again", () => {
    const p = project();
    p.files([container("cache", "redis", [6379])]);
    p.run("api→redis@localhost:6379");
    p.remove("api→cache");
    expect(p.map.links).toEqual([]);
    p.files([container("redis-cache", "redis", [6379])]);
    expect(p.map).toEqual({ nodes: ["redis-cache"], links: ["api→redis-cache"] });
  });

  it.each(["api→cache", "cache"])("removing what you kept under another name also takes it out of your file: %s", (what) => {
    const p = project();
    p.run("api→redis@localhost:6379");
    p.keep("api→redis@localhost:6379");
    const compose = container("cache", "redis", [6379]);
    p.files([compose]);
    p.remove(what);
    expect(p.map.links).toEqual([]);
    p.forgetRuns();
    // On a git branch without the compose file.
    p.files([]);
    expect(p.map.links).toEqual([]);
    p.files([compose]);
    expect(p.map).toEqual({ nodes: what === "cache" ? [] : ["cache"], links: [] });
  });
});

describe("what you removed when each name of this machine was a node of its own", () => {
  const db = "postgres@localhost:5432";
  const [byIp, byDocker] = ["postgres@127.0.0.1:5432", "postgres@host.docker.internal:5432"];

  it.each([`api→${byIp}`, byIp])("stays removed, whatever runs show, until you bring it back: %s", (what) => {
    const p = project();
    p.files([env(db)], [`api→${byIp}`]);
    p.removedBefore(what);
    const left = { nodes: what === byIp ? [] : [db], links: [] };
    expect(p.map).toEqual(left);
    p.run(`api→${db}`);
    expect(p.map).toEqual(left);
    p.bringBack(what);
    expect(p.map).toEqual({ nodes: [db], links: [`api→${db}`] });
  });

  it("a link stays removed when another service has the server by another name", () => {
    const p = project();
    p.files([env(db)], [`api→${byIp}`, `worker→${db}`]);
    p.removedBefore(`api→${byIp}`);
    expect(p.map).toEqual({ nodes: [db], links: [`worker→${db}`] });
  });

  it("may have been a duplicate, so it's shown when files have the server by a name you didn't remove", () => {
    for (const [removed, links] of [
      [byIp, [`api→${byIp}`, `worker→${db}`]],
      [byIp, [`api→${byIp}`, `worker→${byDocker}`]],
      [`api→${byIp}`, [`api→${byIp}`, `api→${byDocker}`]],
      // The one you removed had the name that all of them go by now.
      [db, [`api→${db}`, `api→${byDocker}`]],
      [db, [`api→${db}`, `worker→${byIp}`]],
      [`api→${db}`, [`api→${db}`, `api→${byDocker}`]],
    ] as const) {
      const p = project();
      p.files([env(db)], [...links]);
      p.removedBefore(removed);
      const shown = { nodes: [db], links: [...new Set(links.map(here))] };
      expect(p.map).toEqual(shown);
      p.run(`api→${db}`);
      expect(p.map).toEqual(shown);
      // Each of its names.
      p.removedBefore(...links.map((link) => (removed.includes("→") ? link : link.replace(/.*→/, ""))));
      expect(p.map.links).toEqual([]);
    }
  });

  it.each([db, `api→${db}`])("removing it now is for all of its names, until you bring it back: %s", (what) => {
    const p = project();
    const link = here(`api→${db}`);
    p.files([env(db)], [`api→${byIp}`, `api→${byDocker}`]);
    p.remove(what);
    const left = { nodes: what === db ? [] : [db], links: [] };
    expect(p.map).toEqual(left);
    p.run(`api→${db}`);
    expect(p.map).toEqual(left);
    // Whichever of its names is left, or none.
    for (const links of [[`api→${byIp}`], [`api→${byDocker}`], [`api→${db}`]]) {
      p.files([env(db)], links);
      expect(p.map).toEqual(left);
    }
    // One thing was removed, so one is listed, and all of it comes back.
    expect(p.removed).toEqual([what]);
    p.bringBack(what);
    expect(p.removed).toEqual([]);
    for (const links of [[`api→${byIp}`], [`api→${byIp}`, `api→${byDocker}`]]) {
      p.files([env(db)], links);
      expect(p.map).toEqual({ nodes: [db], links: [link] });
    }
  });

  it("linking it by hand after removing the link leaves nothing removed", () => {
    const p = project();
    p.files([env(db)], [`api→${byIp}`]);
    p.remove(`api→${db}`);
    p.link(`api→${db}`);
    expect(p.map).toEqual({ nodes: [db], links: [`api→${db}`] });
    expect(p.removed).toEqual([]);
  });

  it("gets its links back when you add it by hand under a better name", () => {
    const p = project();
    p.files([env(db)], [`api→${byIp}`]);
    p.removedBefore(byIp);
    p.add("Main db", "database", "localhost:5432");
    p.run(`worker→${db}`);
    expect(p.map).toEqual({ nodes: ["main-db"], links: ["api→main-db", "worker→main-db"] });
  });
});

describe("what you keep", () => {
  it("can be removed again, also when you added a node with the same address", () => {
    const p = project();
    p.files([env("redis@localhost:6379")], ["api→redis@localhost:6379"]);
    p.keep("api→redis@localhost:6379");
    p.add("Main cache", "cache", "localhost:6379");
    p.remove("api→redis@localhost:6379");
    expect(p.map).toEqual({ nodes: ["main-cache", "redis@localhost:6379"], links: [] });
  });

  it("is shown when you had removed it before, also under another name", () => {
    const p = project();
    const compose = container("cache", "redis", [6379]);
    p.files([compose]);
    p.run("api→redis@localhost:6379");
    p.remove("cache");
    // On a git branch without the compose file.
    p.files([]);
    p.keep("api→redis@localhost:6379");
    p.files([compose]);
    expect(p.map).toEqual({ nodes: ["cache"], links: ["api→cache"] });
  });
});

describe("a model's provider is a node like any other", () => {
  const provider = "ext:anthropic";

  it("it stays removed, and so does a link to it, until you bring it back", () => {
    for (const what of [provider, `api→${provider}`]) {
      const p = project();
      p.run(`api→${provider}`);
      p.remove(what);
      p.run(`api→${provider}`);
      expect(p.map.links).toEqual([]);
      p.bringBack(what);
      expect(p.map).toEqual({ nodes: [provider], links: [`api→${provider}`] });
    }
  });

  it("it is the one you added with its name, also after you removed the one that runs showed", () => {
    for (const remove of [false, true]) {
      const p = project();
      p.run(`api→${provider}`);
      if (remove) p.remove(provider);
      p.add("Anthropic", "external", "api.anthropic.com");
      p.run(`worker→${provider}`, "worker→ext:openai");
      expect(p.map).toEqual({ nodes: ["anthropic", "ext:openai"], links: ["api→anthropic", "worker→anthropic", "worker→ext:openai"] });
      p.remove("anthropic");
      if (remove) p.bringBack(provider);
      expect(p.map.nodes).toEqual([provider, "ext:openai"]);
    }
  });

  it("it stays with its link once you keep that", () => {
    const p = project();
    p.run(`api→${provider}`);
    p.keep(`api→${provider}`);
    p.forgetRuns();
    expect(p.map).toEqual({ nodes: [provider], links: [`api→${provider}`] });
  });
});
