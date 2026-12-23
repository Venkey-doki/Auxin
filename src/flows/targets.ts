/**
 * Which node of the project map a journey step's target is. The same server goes by several
 * names (localhost, 127.0.0.1, its container's name), so it is, in this order:
 *
 * 1. the only node with its address or name (`findKnown`). This is certain.
 * 2. the only node that it can be, if no other server can be that node too (`guess`). Made anew
 *    each time and never saved.
 * 3. a node of its own. Two addresses are two servers: a server that is shown twice does less
 *    harm than one that is missing.
 *
 * Pure, so every rule is testable; src/map/same-server.test.ts plays them through.
 */
import type { MapNode, Observation } from "../map/model";
import { QUEUES, type JourneyTarget } from "./journey";

type ObservedNode = NonNullable<Observation["node"]>;

/** This machine: the names discovery knows (deps.rs), IPv6, and a socket's path. */
const LOCAL = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal|\[?::1\]?|\/.*)$/i;
export const isLocal = (host = "") => LOCAL.test(host);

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
  return host ? { host: isLocal(host) ? "localhost" : host.toLowerCase(), port: port || PORTS[tech ?? ""] } : undefined;
}

function parseAddress(endpoint: string | undefined, tech: string | undefined): Address | undefined {
  const [, host, port] = /^(.+?)(?::(\d+))?$/.exec(endpoint ?? "") ?? [];
  return address(host, Number(port), tech);
}

/** Whether two names are one host: the full name of a Kubernetes service starts with its short one. */
function isSameHost(a: string, b: string): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return a === b || (long.startsWith(`${short}.`) && /\.svc(\.cluster\.local)?$/.test(long));
}

/** The domain of a MongoDB Atlas cluster. Its servers, which spans name, share only that with the name you connect to. */
const atlasDomain = (host: string) => /\.[^.]+\.mongodb\.net$/.exec(host)?.[0];

/** Whether two addresses are one server's, as far as they say: without a port, any port fits. */
function isSame(a: Address, b: Address): boolean {
  if (atlasDomain(a.host) && atlasDomain(a.host) === atlasDomain(b.host)) return true;
  return isSameHost(a.host, b.host) && (!a.port || !b.port || a.port === b.port);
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

function addressesOf(n: MapNode, tech = n.tech): Address[] {
  // Discovery names an outside API by its host.
  const main = parseAddress(n.endpoint ?? (n.key.startsWith("ext:") ? n.label : undefined), tech);
  return [...(main ? [main] : []), ...(n.ports ?? []).map((port) => ({ host: "localhost", port }))];
}

const isAt = (n: MapNode, at: Address) => addressesOf(n).some((its) => its.host === at.host && its.port === at.port);

const only = <T>(list: T[]): T | undefined => (list.length === 1 ? list[0] : undefined);

/**
 * The node with this key, or the only one with its address or name. If you added one with that address, it's
 * that one: the other can be a node you removed to give it a better name.
 */
function findKnown(key: string, at: Address | undefined, nodes: MapNode[]): MapNode | undefined {
  const exact = nodes.find((n) => n.key === key || n.replaces === key);
  if (!at) return exact;
  const servers = serversIn(nodes);
  const here = servers.filter((n) => isAt(n, at));
  // Containers reach each other by their compose or Kubernetes name, or by their container's own. The name of one
  // you added is only what you call it when you also said where it is.
  const nameOf = (n: MapNode) => n.replaces ?? (n.manual && n.endpoint ? "" : n.key);
  return (
    only(here.filter((n) => n.manual)) ??
    exact ??
    only(here.filter((n) => !n.manual)) ??
    only(servers.filter((n) => isSameHost(nameOf(n).toLowerCase(), at.host))) ??
    only(servers.filter((n) => n.containerName === at.host))
  );
}

/** Whether only runs showed this node: no file has it, and you didn't add it. */
export const isSeenOnly = ({ evidence }: MapNode) => evidence.length > 0 && evidence.every((e) => e.confidence === "observed");

/** Whether a server at this address can be the node, when it isn't certain. */
function canBe(n: MapNode, at: Address, tech: string | undefined): boolean {
  // Otherwise the order in which runs showed two servers would decide whether they are one.
  if (isSeenOnly(n)) return false;
  const its = addressesOf(n, tech);
  if (its.length) return its.some((x) => isSame(x, at));
  // You didn't say where the one you added is, and a container can have a port here that discovery couldn't read.
  return n.manual || at.host === "localhost";
}

/**
 * The only node with that technology that it can be. Not when another server, on the map or in `seen`, can be
 * that node too: at most one of them is, and nothing says which.
 */
function guess(node: ObservedNode, at: Address | undefined, nodes: MapNode[], seen: ObservedNode[]): MapNode | undefined {
  const it = only(
    serversIn(nodes).filter((n) => {
      if (at && !canBe(n, at, node.tech)) return false;
      if (n.tech) return n.tech === node.tech;
      // Nodes you added and images discovery doesn't know have only a name.
      const name = n.label.toLowerCase();
      return name === node.tech || (n.kind === node.kind && name === node.label.toLowerCase());
    }),
  );
  if (!it) return undefined;
  const isRival = (other: ObservedNode | MapNode) => {
    const its = other.key.startsWith(`${node.tech}@`) ? parseAddress(endpointOf(other), node.tech) : undefined;
    if (!at || !its || isSame(its, at) || !canBe(it, its, node.tech)) return false;
    // One that is known to be a node, this or another, takes nothing away.
    return (findKnown(other.key, its, nodes)?.key ?? other.key) === other.key;
  };
  return nodes.some(isRival) || seen.some(isRival) ? undefined : it;
}

/**
 * What to record for a target: its address, because the node it is can get another name, or turn out to be
 * another one once the map has more nodes. A cloud queue's key has no address, so a local emulator, which has
 * all of its queues, is looked up now.
 */
export function targetNode(t: JourneyTarget, nodes: MapNode[]): ObservedNode {
  const made = newNode(t);
  const known = CLOUD_QUEUES.has(t.tech) && findKnown(made.key, address(t.host, t.port, t.tech), nodes);
  if (!known || known.key === made.key) return made;
  const { key, kind, label, tech } = known;
  return { key, kind, label, tech };
}

/** The key of the node a target is, whether it's among `nodes` or not. */
export function resolveTarget(t: JourneyTarget, nodes: MapNode[]): string {
  const made = newNode(t);
  const at = address(t.host, t.port, t.tech);
  return (findKnown(made.key, at, nodes) ?? guess(made, at, nodes, []) ?? made).key;
}

/** The node an observed one turned out to be, now that `nodes` are known. `seen` is every server that runs showed. */
export function sameNode(node: ObservedNode, nodes: MapNode[], seen: ObservedNode[] = []): MapNode | undefined {
  const at = parseAddress(endpointOf(node), node.tech);
  return findKnown(node.key, at, nodes) ?? guess(node, at, nodes, seen);
}

/**
 * The key that a server you kept has among `nodes`: its address, until a file gives that address a name.
 * Never a guess, nor one you added, because these are your edits.
 */
export function currentKey(key: string, nodes: MapNode[]): string {
  // Without a port it can be the name of a queue instead of an address.
  const [, tech, endpoint] = /^([^@]+)@(.+:\d+)$/.exec(key) ?? [];
  const others = nodes.filter((n) => !n.manual || n.key === key);
  return (endpoint && findKnown(key, parseAddress(endpoint, tech), others)?.key) || key;
}

/**
 * The node you added by hand for one you removed, to give the server a better name: the only one with an address or
 * name that is that node's and no other's. Never a guess, because these are your edits.
 */
export function addedInstead(removed: MapNode, nodes: MapNode[]): MapNode | undefined {
  const found = nodes.filter((n) => !n.manual);
  // The same endpoint has the same port, also when neither says which.
  const techOf = (n: MapNode) => (n.endpoint === removed.endpoint ? removed.tech : undefined);
  return only(nodes.filter((n) => n.manual && addressesOf(n, techOf(n)).some((at) => findKnown("", at, found) === removed)));
}

/** Whether it's a cloud service and not one of its queues: a call that lists them, or a message to a phone. */
export const namesNoQueue = ({ tech, label }: JourneyTarget): boolean => CLOUD_QUEUES.has(tech) && label === (QUEUES[tech] ?? tech);
