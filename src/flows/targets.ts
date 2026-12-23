/**
 * Which node of the project map a journey step's target is. The same server goes by several
 * names (localhost, 127.0.0.1, its container's name), so a node that is on the map already is
 * looked for before a new one is made up. Pure, so every rule is testable.
 */
import type { MapNode, Observation } from "../map/model";
import { QUEUES, type JourneyTarget } from "./journey";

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

const isIp = (host: string) => /^[\d.]+$|:/.test(host);

/** As in topology.rs: a name that only means something on the internet, unlike a container's name or an IP address. */
const isPublic = (host: string) => host.includes(".") && !isIp(host) && !/\.(local|internal|localhost|svc|lan|test)$/.test(host);

/** Whether two names are one host: the full name of a Kubernetes service starts with its short one. */
function isSameHost(a: string, b: string): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return a === b || (long.startsWith(`${short}.`) && /\.svc(\.cluster\.local)?$/.test(long));
}

/** The domain of a MongoDB Atlas cluster. Its servers, which spans name, share only that with the name you connect to. */
const atlasDomain = (host: string) => /\.[^.]+\.mongodb\.net$/.exec(host)?.[0];

/**
 * Whether two addresses can't be the same server. Only one on this machine has several: other containers
 * know it by its container's name, where the port can differ from the published one, or by an IP address.
 */
function isElsewhere(a: Address, b: Address): boolean {
  const otherPort = !!a.port && !!b.port && a.port !== b.port;
  if (isSameHost(a.host, b.host)) return otherPort;
  if (a.host !== "localhost" && b.host !== "localhost") return !atlasDomain(a.host) || atlasDomain(a.host) !== atlasDomain(b.host);
  return [a, b].some((x) => isPublic(x.host) || (isIp(x.host) && otherPort));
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

/** Nodes that can be a server. One named after its queue is that queue, never the server of another one. */
const serversIn = (nodes: MapNode[]) => nodes.filter((n) => !n.service && !n.key.endsWith(`@${n.label}`));

function addressesOf(n: MapNode): Address[] {
  const main = parseAddress(n.endpoint, n.tech);
  return [...(main ? [main] : []), ...(n.ports ?? []).map((port) => ({ host: "localhost", port }))];
}

/** The node itself, or the one with its address. */
function findKnown(node: ObservedNode, at: Address | undefined, nodes: MapNode[]): MapNode | undefined {
  const exact = nodes.find((n) => n.key === node.key);
  if (exact || !at) return exact;
  const servers = serversIn(nodes);
  return (
    servers.find((n) => addressesOf(n).some((its) => its.host === at.host && its.port === at.port)) ??
    // Containers reach each other by their compose or Kubernetes name.
    servers.find((n) => isSameHost(n.key.toLowerCase(), at.host))
  );
}

/** Whether only runs showed this node: no file has it, and you didn't add it. */
export const isSeenOnly = ({ evidence }: MapNode) => evidence.length > 0 && evidence.every((e) => e.confidence === "observed");

function canBe(n: MapNode, at: Address): boolean {
  // Otherwise the order in which runs showed two servers would decide whether they are one.
  if (isSeenOnly(n)) return false;
  const its = addressesOf(n);
  // One without an address is a container that publishes no port, unless you added it.
  return its.length ? its.some((x) => !isElsewhere(at, x)) : n.manual || !isPublic(at.host);
}

/** The only node with that technology that it can be. */
function guess(node: ObservedNode, at: Address | undefined, nodes: MapNode[]): MapNode | undefined {
  const alike = serversIn(nodes).filter((n) => {
    if (at && !canBe(n, at)) return false;
    if (n.tech) return n.tech === node.tech;
    // Nodes you added and images discovery doesn't know have only a name.
    const name = n.label.toLowerCase();
    return name === node.tech || (n.kind === node.kind && name === node.label.toLowerCase());
  });
  return alike.length === 1 ? alike[0] : undefined;
}

const find = (node: ObservedNode, at: Address | undefined, nodes: MapNode[]) => findKnown(node, at, nodes) ?? guess(node, at, nodes);

/**
 * What to record for a target: the node that has its address, else a new one. A guess isn't
 * recorded, because it can turn out differently once the map has more nodes.
 */
export function targetNode(t: JourneyTarget, nodes: MapNode[]): ObservedNode {
  const made = newNode(t);
  const { key, kind, label, tech } = findKnown(made, address(t.host, t.port, t.tech), nodes) ?? made;
  return { key, kind, label, tech };
}

/** The key of the node a target is, whether it's among `nodes` or not. */
export function resolveTarget(t: JourneyTarget, nodes: MapNode[]): string {
  const made = newNode(t);
  return (find(made, address(t.host, t.port, t.tech), nodes) ?? made).key;
}

/** The node an observed one turned out to be, now that `nodes` are known. */
export const sameNode = (node: ObservedNode, nodes: MapNode[]): MapNode | undefined => find(node, parseAddress(endpointOf(node), node.tech), nodes);

/** Whether it's a cloud service and not one of its queues: a call that lists them, or a message to a phone. */
export const namesNoQueue = ({ tech, label }: JourneyTarget): boolean => CLOUD_QUEUES.has(tech) && label === (QUEUES[tech] ?? tech);
