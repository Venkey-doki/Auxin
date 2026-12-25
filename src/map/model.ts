/**
 * The project map: every service and the infrastructure around it (databases,
 * caches, queues, outside APIs), with who talks to whom and how we know.
 *
 * Three inputs are merged, never mixed up:
 * - discovered: what the files say (compose, .env, k8s, config, and code when allowed);
 * - observed: what runs actually showed (traced log lines, open connections, and the
 *   databases, caches and queues in their spans);
 * - your edits, saved in `.auxin/topology.json` and shared through git: links you
 *   added or kept, things you removed, nodes you added, and positions.
 * Your edits always win: what you removed stays removed however often it's found again under the same names.
 */
import { addedInstead, currentKey, endpointOf, isSeenOnly, sameNode } from "../flows/targets";
import type { Service } from "../lib/types";
import { folderKey } from "../lib/util";

export type NodeKind = "service" | "frontend" | "database" | "cache" | "queue" | "external";
export type EdgeKind = "http" | "database" | "cache" | "queue" | "other";
export type SourceKind = "compose" | "env" | "config" | "k8s" | "code" | "traffic" | "connection" | "otel" | "manual";
/** How sure we are a link exists, strongest first. */
export type Confidence = "manual" | "declared" | "observed" | "inferred";
export const CONFIDENCE_ORDER: Confidence[] = ["manual", "declared", "observed", "inferred"];

export interface Evidence {
  source: SourceKind;
  confidence: Confidence;
  /** `path:line  snippet` for files, a sentence for observations. Credentials are never included. */
  detail: string;
  /** Observations only. */
  lastSeen?: string;
}

/** What the backend found (`discover_topology`). Service nodes come from the service list instead. */
export interface Discovery {
  nodes: {
    key: string;
    kind: NodeKind;
    label: string;
    tech?: string | null;
    endpoint?: string | null;
    ports?: number[];
    containerName?: string;
    evidence: Evidence[];
  }[];
  /** `written`: the keys `to` would have by the names that files give this machine, such as `redis@127.0.0.1:6379`. */
  edges: { from: string; to: string; kind: EdgeKind; evidence: Evidence[]; written?: string[] }[];
}

export interface Observation {
  from: string;
  to: string;
  source: "traffic" | "connection" | "otel";
  detail: string;
  lastSeen: string;
  /** What `to` is, when it isn't a service. It's on the map for as long as the observation counts. */
  node?: { key: string; kind: NodeKind; label: string; tech?: string };
}

export interface TopologyFile {
  version: 1;
  /** Nodes you added by hand, such as an outside API nothing mentions. */
  nodes: { key: string; kind: NodeKind; label: string; endpoint?: string }[];
  /** Links you added, or kept from what was found. */
  edges: { from: string; to: string; kind: EdgeKind }[];
  /** Keys you removed: `a→b` for links, a node key for nodes. What is found only by these keys isn't shown again. */
  removed: string[];
  positions: Record<string, { x: number; y: number }>;
}

export interface MapNode {
  key: string;
  kind: NodeKind;
  label: string;
  tech?: string;
  endpoint?: string;
  /** Every port its container publishes on this machine. */
  ports?: number[];
  /** What compose calls its container, when that isn't the key. */
  containerName?: string;
  /** For one you added: the key of the node you removed, which is the same server. */
  replaces?: string;
  /** For a server on this machine: the keys it had when each name of the machine made a node of its own. */
  savedAs?: string[];
  /** For service nodes: the workspace service it is. */
  service?: Service;
  manual: boolean;
  evidence: Evidence[];
}

export interface MapEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  /** The strongest evidence's confidence. */
  confidence: Confidence;
  evidence: Evidence[];
}

export const edgeKey = (e: { from: string; to: string }) => `${e.from}→${e.to}`;

export const emptyTopology = (): TopologyFile => ({ version: 1, nodes: [], edges: [], removed: [], positions: {} });

/** Observations older than this fade from the map; files never expire. */
export const OBSERVED_TTL_MS = 7 * 24 * 3600 * 1000;

const FRONTEND = /^(next|nuxt|vite|react|vue|svelte|sveltekit|angular|remix|astro|gatsby|expo)/i;

/** A service's key on the map: its folder in the workspace, as flows refer to it. */
export function serviceKey(svc: Service, root: string): string {
  return folderKey(root, svc.path);
}

export function parseTopology(text: string, root = ""): TopologyFile {
  const raw = JSON.parse(text) as Partial<TopologyFile>;
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  const keyOf = (saved: string) => folderKey(root, saved);
  return {
    version: 1,
    nodes: list<TopologyFile["nodes"][number]>(raw.nodes)
      .filter((n) => n && typeof n.key === "string")
      .map((n) => ({ ...n, key: keyOf(n.key), label: typeof n.label === "string" ? n.label : n.key })),
    edges: list<TopologyFile["edges"][number]>(raw.edges)
      .filter((e) => e && typeof e.from === "string" && typeof e.to === "string")
      .map((e) => ({ ...e, from: keyOf(e.from), to: keyOf(e.to) })),
    removed: list<string>(raw.removed)
      .filter((k) => typeof k === "string")
      .map((k) => k.split("→").map(keyOf).join("→")),
    positions: raw.positions && typeof raw.positions === "object" ? Object.fromEntries(Object.entries(raw.positions).map(([key, at]) => [keyOf(key), at])) : {},
  };
}

export function serializeTopology(t: TopologyFile): string {
  return JSON.stringify({ version: 1, nodes: t.nodes, edges: t.edges, removed: [...new Set(t.removed)].sort(), positions: t.positions }, null, 2) + "\n";
}

const NODE_KINDS: NodeKind[] = ["service", "frontend", "database", "cache", "queue", "external"];

/** Reads `.auxin/runs/observed.json`. Runs refill it, so whatever can't be used is just left out. */
export function parseObserved(text: string, root = ""): Observation[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const isText = (...values: unknown[]) => values.every((v) => typeof v === "string");
  return (Array.isArray(raw) ? (raw as (Observation | null)[]) : [])
    .filter(
      (o): o is Observation =>
        !!o &&
        isText(o.from, o.to, o.source, o.detail) &&
        !Number.isNaN(Date.parse(o.lastSeen)) &&
        (!o.node || (isText(o.node.key, o.node.label) && NODE_KINDS.includes(o.node.kind))),
    )
    .map((o) => ({ ...o, from: folderKey(root, o.from), to: folderKey(root, o.to) }));
}

/** Adds observations, keeping the latest per link and source. Returns the same list when none of them is news. */
export function addObserved(list: Observation[], more: Observation[]): Observation[] {
  const next = [...list];
  for (const o of more) {
    const i = next.findIndex((x) => x.from === o.from && x.to === o.to && x.source === o.source);
    if (i < 0) next.push(o);
    else if (o.lastSeen > next[i].lastSeen) next[i] = o;
  }
  return next.length === list.length && next.every((o, i) => o === list[i]) ? list : next;
}

/** The keys by which `topology.json` can still have a node or link, by the key it has now. */
function savedKeys(discovery: Discovery | null): Map<string, string[]> {
  const saved = new Map<string, string[]>();
  const add = (key: string, old: string) => saved.set(key, [...(saved.get(key) ?? []), old]);
  for (const { from, to, written = [] } of discovery?.edges ?? [])
    for (const old of written) {
      add(to, old);
      add(edgeKey({ from, to }), edgeKey({ from, to: old }));
    }
  return saved;
}

export function mergeTopology(input: {
  root: string;
  services: Service[];
  discovery: Discovery | null;
  observed: Observation[];
  file: TopologyFile;
  now?: number;
}): {
  nodes: MapNode[];
  edges: MapEdge[];
  /** The nodes, and those you removed: what a run shows is matched to these, so that it isn't added twice. */
  known: MapNode[];
} {
  const { root, services, discovery, observed, file } = input;
  const now = input.now ?? Date.now();
  const nodes = new Map<string, MapNode>();
  const saved = savedKeys(discovery);

  for (const svc of services) {
    const key = serviceKey(svc, root);
    nodes.set(key, {
      key,
      kind: svc.framework && FRONTEND.test(svc.framework) ? "frontend" : "service",
      label: svc.name,
      service: svc,
      manual: false,
      evidence: [],
    });
  }
  for (const n of discovery?.nodes ?? []) {
    if (!nodes.has(n.key))
      nodes.set(n.key, {
        key: n.key,
        kind: n.kind,
        label: n.label,
        tech: n.tech ?? undefined,
        endpoint: n.endpoint ?? undefined,
        ports: n.ports,
        containerName: n.containerName,
        savedAs: saved.get(n.key),
        manual: false,
        evidence: [...n.evidence],
      });
  }
  // You can have kept a server by its address. Discovery can find the same one under another name.
  const found = [...nodes.values()];
  const rename = (key: string) => currentKey(key, found);
  for (const n of file.nodes) {
    if (!nodes.has(rename(n.key))) nodes.set(n.key, { ...n, manual: true, evidence: [{ source: "manual", confidence: "manual", detail: "Added by you" }] });
  }
  // By every name that files give it. One that they also have by a name you didn't remove stays: before all names of
  // this machine were one node, what you removed may have been a duplicate of it.
  const isRemoved = (key: string) => (saved.get(key) ?? [key]).every((name) => file.removed.includes(name));
  // Only the node with that name, unless you kept it since. One that a file shows under another name is not what you
  // removed, even when it has the same address: you may have removed a duplicate of it.
  const isGone = (key: string) => isRemoved(key) && !file.nodes.some((n) => rename(n.key) === key);
  // One you added by hand instead of a node you removed is the same server, so it gets all that is known about it.
  const all = [...nodes.values()];
  for (const n of all) {
    const yours = !n.manual && isGone(n.key) && addedInstead(n, all);
    if (!yours) continue;
    nodes.delete(n.key);
    nodes.set(yours.key, { ...yours, tech: n.tech, ports: n.ports, containerName: n.containerName, replaces: n.key });
  }
  // Runs name a server by its address. Matched to the nodes above before removals, so that one you
  // removed is recognised instead of coming back under another name.
  const named = [...nodes.values()];
  // Some libraries don't tell the address. Those come last, to be matched to the servers that others named.
  const isVague = (o: Observation) => !!o.node && !endpointOf(o.node);
  const recent = observed
    .filter((o) => nodes.has(o.from) && !(now - Date.parse(o.lastSeen) > OBSERVED_TTL_MS))
    .sort((a, b) => Number(isVague(a)) - Number(isVague(b)));
  const servers = recent.flatMap((o) => o.node ?? []);
  const seen = recent.flatMap((o) => {
    const evidence: Evidence = { source: o.source, confidence: "observed", detail: o.detail, lastSeen: o.lastSeen };
    if (!o.node) return { from: o.from, to: o.to, evidence };
    const to = sameNode(o.node, isVague(o) ? [...nodes.values()] : named, servers)?.key ?? o.node.key;
    const { kind, label, tech } = o.node;
    if (!nodes.has(to)) nodes.set(to, { key: to, kind, label, tech, endpoint: endpointOf(o.node), manual: false, evidence: [] });
    nodes.get(to)!.evidence.push(evidence);
    // A link you removed when its server went by its address stays removed now that a file gives it another name.
    // When a file has a node with that address for its key, you removed the link to that one, not to one you added.
    const isOut = isRemoved(edgeKey(o)) && !found.some((n) => n.key === o.to);
    return isOut ? [] : [{ from: o.from, to, evidence }];
  });
  const known = [...nodes.values()].sort((a, b) => a.key.localeCompare(b.key));
  for (const { key } of known) if (isGone(key)) nodes.delete(key);

  const edges = new Map<string, MapEdge>();
  const add = (from: string, to: string, kind: EdgeKind, evidence: Evidence[]) => {
    if (from === to || !nodes.has(from) || !nodes.has(to)) return;
    const k = edgeKey({ from, to });
    const cur = edges.get(k);
    if (cur) {
      cur.evidence.push(...evidence);
      if (cur.kind === "other" || cur.kind === "http") cur.kind = kind === "other" ? cur.kind : kind;
    } else edges.set(k, { from, to, kind, confidence: "inferred", evidence: [...evidence] });
  };
  const shown = (key: string) => known.find((n) => n.replaces === key)?.key ?? key;
  // Checked here too, because a link you removed doesn't come back with the node you added instead.
  for (const e of discovery?.edges ?? []) if (!isRemoved(edgeKey(e))) add(shown(e.from), shown(e.to), e.kind, e.evidence);
  for (const o of seen) add(o.from, o.to, kindTo(nodes.get(o.to)?.kind), [o.evidence]);
  for (const e of file.edges) add(rename(e.from), rename(e.to), e.kind, [{ source: "manual", confidence: "manual", detail: "Added or kept by you" }]);

  for (const e of edges.values()) {
    e.confidence = CONFIDENCE_ORDER.find((c) => e.evidence.some((x) => x.confidence === c)) ?? "inferred";
  }
  // A link you removed stays gone, unless you added it back yourself afterwards.
  const kept = [...edges.values()].filter((e) => !isRemoved(edgeKey(e)) || e.confidence === "manual");
  return {
    nodes: known.filter((n) => nodes.has(n.key)),
    edges: kept.sort((a, b) => edgeKey(a).localeCompare(edgeKey(b))),
    known,
  };
}

/** What to list as removed: all that isn't on the map again, each once, however many names it was saved by. */
export function removedByYou({ removed }: TopologyFile, nodes: MapNode[], edges: MapEdge[]): string[] {
  const shown = new Set([...nodes.map((n) => n.key), ...edges.map(edgeKey)]);
  return removed.filter((k) => !shown.has(k) && (k === hereKey(k) || !removed.includes(hereKey(k))));
}

/** The kind of link to a node of this kind. */
export function kindTo(kind: NodeKind | undefined): EdgeKind {
  return kind === "database" ? "database" : kind === "cache" ? "cache" : kind === "queue" ? "queue" : "http";
}

/* ---------- edits (pure; the store saves the result) ---------- */

/** The key that a node or link has now, for one it had when each name of this machine made a node of its own. */
const hereKey = (key: string) => key.replace(/@(127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal)(?=:|$)/, "@localhost");

const without = (removed: string[], key: string) => removed.filter((r) => hereKey(r) !== hereKey(key));

/** Brings back what you removed, by all of its names. */
export const bringBack = (t: TopologyFile, key: string): TopologyFile => ({ ...t, removed: without(t.removed, key) });

/** The keys to save for a node you remove, or a link to it: files can have the server by several names. */
const namesOf = (key: string, nodes: MapNode[]) => [key, ...(nodes.find((n) => n.key === key)?.savedAs ?? [])];

/**
 * Adds a link, or keeps a found one: it then survives even if the evidence goes away. With the
 * map's `nodes`, an end that only runs showed is kept too: it would be gone in a week, and the
 * link with it.
 */
export function keepEdge(t: TopologyFile, from: string, to: string, kind: EdgeKind, nodes: MapNode[] = []): TopologyFile {
  const k = edgeKey({ from, to });
  for (const n of nodes) {
    const { key, kind, label, endpoint } = n;
    if ((key === from || key === to) && isSeenOnly(n)) t = addNode(t, { key, kind, label, ...(endpoint ? { endpoint } : {}) });
  }
  return {
    ...t,
    edges: t.edges.some((e) => edgeKey(e) === k) ? t.edges : [...t.edges, { from, to, kind }],
    removed: without(t.removed, k),
  };
}

/** Removes a link. With the map's `nodes`, by each name of its server, also when you kept it under another one. */
export function removeEdge(t: TopologyFile, from: string, to: string, nodes: MapNode[] = []): TopologyFile {
  const k = edgeKey({ from, to });
  const shownAs = (e: { from: string; to: string }) => edgeKey({ from: currentKey(e.from, nodes), to: currentKey(e.to, nodes) });
  const names = namesOf(to, nodes).map((name) => edgeKey({ from, to: name }));
  return { ...t, edges: t.edges.filter((e) => shownAs(e) !== k), removed: [...new Set([...t.removed, ...names])] };
}

export function addNode(t: TopologyFile, node: TopologyFile["nodes"][number]): TopologyFile {
  return { ...t, nodes: [...t.nodes.filter((n) => n.key !== node.key), node], removed: without(t.removed, node.key) };
}

/** Removes a node and every link you added to or from it. With the map's `nodes`, by each of its names, also when you kept it under another one. */
export function removeNode(t: TopologyFile, key: string, nodes: MapNode[] = []): TopologyFile {
  const isIt = (k: string) => currentKey(k, nodes) === key;
  return {
    ...t,
    nodes: t.nodes.filter((n) => !isIt(n.key)),
    edges: t.edges.filter((e) => !isIt(e.from) && !isIt(e.to)),
    removed: [...new Set([...t.removed, ...namesOf(key, nodes)])],
  };
}
