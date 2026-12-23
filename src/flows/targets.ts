/**
 * Which node of the project map a journey step's target is. The same server goes by several
 * names (localhost, 127.0.0.1, its container's name), so a node that is on the map already is
 * looked for before a new one is made up. Pure, so every rule is testable.
 */
import type { MapNode, Observation } from "../map/model";
import type { JourneyTarget } from "./journey";

type ObservedNode = NonNullable<Observation["node"]>;

/** This machine: the names discovery knows (deps.rs), IPv6, and a socket's path. */
const LOCAL = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal|\[?::1\]?|\/.*)$/i;

/** Libraries leave out the usual port. Discovery's (topology.rs), and some it doesn't look for. */
const PORTS: Record<string, number> = {
  postgres: 5432,
  mysql: 3306,
  mongodb: 27017,
  mssql: 1433,
  oracle: 1521,
  elasticsearch: 9200,
  redis: 6379,
  memcached: 11211,
  rabbitmq: 5672,
  kafka: 9092,
  nats: 4222,
};

/** All queues of these share the provider's address, so only the name tells one from another. */
const CLOUD_QUEUES = new Set(["sqs", "sns", "pubsub", "servicebus", "eventhubs"]);

interface Address {
  /** "localhost" for every name of this machine. */
  host: string;
  port?: number;
}

function address(host: string | undefined, port: number | undefined, tech: string | undefined): Address | undefined {
  return host ? { host: LOCAL.test(host) ? "localhost" : host.toLowerCase(), port: port || PORTS[tech ?? ""] } : undefined;
}

function parseAddress(endpoint: string | undefined, tech: string | undefined): Address | undefined {
  const [, host, port] = /^(.+?)(?::(\d+))?$/.exec(endpoint ?? "") ?? [];
  return address(host, Number(port), tech);
}

/** As in topology.rs: a name that only means something on the internet, unlike a container's name or an IP address. */
const isPublic = (host: string) => host.includes(".") && !/^[\d.]+$|\.(local|internal|localhost|svc|lan|test)$/.test(host);

/** Whether two addresses can't be the same server. A local one and a container's name can. */
function isElsewhere(a: Address | undefined, b: Address | undefined): boolean {
  if (!a || !b) return false;
  if (a.host === b.host) return !!a.port && !!b.port && a.port !== b.port;
  return [a, b].some((x) => x.host === "localhost") && [a, b].some((x) => isPublic(x.host));
}

/** The target as a node of its own, with a key like the ones discovery makes. */
function newNode(t: JourneyTarget): ObservedNode {
  const { kind, tech, label } = t;
  if (kind === "external") return { key: `ext:${label}`, kind, label };
  const at = address(t.host, t.port, tech);
  if (!at || CLOUD_QUEUES.has(tech)) return { key: `${tech}@${label}`, kind, label, tech };
  // The address is the broker's, so the node is the broker and not one of its queues.
  return { key: `${tech}@${at.host}${at.port ? `:${at.port}` : ""}`, kind, label: kind === "queue" ? tech : label, tech };
}

/** The address in an observed node's key; none when the key holds its name instead. */
export function endpointOf({ key, label }: Pick<ObservedNode, "key" | "label">): string | undefined {
  const at = /@(.+)$/.exec(key)?.[1];
  return at === label ? undefined : at;
}

function find(node: ObservedNode, at: Address | undefined, nodes: MapNode[]): MapNode | undefined {
  const exact = nodes.find((n) => n.key === node.key);
  if (exact) return exact;
  // A node named after its queue is that queue, never the server of another one.
  const servers = nodes.filter((n) => !n.service && !n.key.endsWith(`@${n.label}`));
  const byAddress = servers.find((n) => {
    const its = parseAddress(n.endpoint, n.tech);
    return at && at.host === its?.host && at.port === its.port;
  });
  // Containers reach each other by their compose or Kubernetes name.
  const server = byAddress ?? servers.find((n) => n.key.toLowerCase() === at?.host);
  if (server) return server;
  const alike = servers.filter((n) => {
    if (n.tech) return n.tech === node.tech;
    // Nodes you added and images discovery doesn't know have only a name.
    const name = n.label.toLowerCase();
    return name === node.tech || (n.kind === node.kind && name === node.label.toLowerCase());
  });
  return alike.length === 1 && !isElsewhere(at, parseAddress(alike[0].endpoint, alike[0].tech)) ? alike[0] : undefined;
}

/** The node a target is: the one that's there already, else a new one. */
export function targetNode(t: JourneyTarget, nodes: MapNode[]): ObservedNode {
  const made = newNode(t);
  const { key, kind, label, tech } = find(made, address(t.host, t.port, t.tech), nodes) ?? made;
  return { key, kind, label, tech };
}

/** The key of the node a target is, whether it's among `nodes` or not. */
export const resolveTarget = (t: JourneyTarget, nodes: MapNode[]): string => targetNode(t, nodes).key;

/** The node an observed one turned out to be, now that `nodes` are known. */
export const sameNode = (node: ObservedNode, nodes: MapNode[]): MapNode | undefined => find(node, parseAddress(endpointOf(node), node.tech), nodes);
