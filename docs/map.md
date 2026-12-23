# Project map

The **Map** screen (sidebar, under Running now) shows every service in the workspace, the databases, caches, queues and outside APIs they use, and the links between them. A provider of AI models that a trace names is an outside API too (`ext:anthropic`). Each flow's own canvas shows the same links, limited to that flow's services and what the open request used.

## Three inputs, kept apart

| Input | Where it comes from | Stored in | In git? |
|---|---|---|---|
| **Discovered** | Project files, read by the backend (`discover_topology`, `src-tauri/src/topology.rs`) | recomputed on open and on Scan | — |
| **Observed** | What runs showed: a request traced through two services' logs, an open TCP connection between them, or OpenTelemetry spans, which also show databases, caches and queues | `.auxin/runs/observed.json` | no |
| **Your edits** | Links you added or kept, links and nodes you removed, nodes you added, positions | `.auxin/topology.json` | yes |

Your edits win: a removed link or node stays removed however often it's found again, until you bring it back from the list on the Map screen.

`observed.json` only holds what the next run would show again, so if it can't be read, it is ignored and written anew.

If `topology.json` can't be read (often a git merge conflict), the Map screen says so and edits aren't saved until it's fixed, so the file is never overwritten with a partial map. Old flow files keep their links until then, too.

## What discovery reads

- **docker-compose** files at the root and in each service folder: services (matched to folders by `build` context or name), `container_name`, images (postgres → database, redis → cache, rabbitmq/kafka → queue, …), published ports, `depends_on` and `links` (**declared**), and URLs in `environment` (**inferred**).
- **.env** files in each service: database, cache and queue URLs (`postgres://`, `redis://`, `amqp://`, `KAFKA_BROKERS`, …) and outside APIs (`https://api.stripe.com`).
- **Kubernetes** manifests (best-effort, matched by name; Helm templates are skipped).
- **Config files** in each service (`config/`, `*.config.*`, `settings.py`, `appsettings.json`, …).
- **Source code** only after you turn on *Code scan* on the Map screen. That choice is saved in this machine's Auxin settings for the workspace, never in the project, so a teammate's checkout doesn't read code without their consent.

Passwords never reach the map: URL credentials become `••••`, and values of keys like `PASSWORD`, `SECRET`, `TOKEN`, `API_KEY` and `Authorization` become `••••••`, before evidence leaves the backend. An unquoted value is hidden to the end of the line (`Authorization: Bearer …`, `PASSWORD=two words`), stopping earlier only at the next `key=` or a separator such as `,`, `;` or `&`.

## What traces add

When a service sends OpenTelemetry spans, the databases, caches and queues in them go on the map as they arrive, linked to the service that used them. Both the service that sends a message and the one that reads it link to the queue. Of the calls to outside APIs, only those to a model's provider add a node (`ext:anthropic`).

The same server goes by several names, so Auxin first looks for a node that is on the map already, in this order:

1. the same address. All names of this machine count as one (`localhost`, `127.0.0.1`, `host.docker.internal`, a socket), and a missing port is the technology's usual one. A container is known by every port it publishes, and by its compose, container or Kubernetes name;
2. the only node with that technology that it can be. Two different addresses are two servers, also when the port is the same (`localhost:5432` and `10.0.0.5:5432`), with these exceptions: a container can go by a name that no file mentions; a container whose port on this machine isn't known can be the server at `localhost`; a node you added without an address can be a server anywhere; and a MongoDB Atlas cluster is known by the domain of its servers. When two servers can be the same node, neither is taken for it;
3. otherwise a new node.

Step 2 is a guess, so it's made anew whenever the map changes and never saved: `observed.json` keeps the address a run showed, also when a file names that server. It only looks at nodes from files and those you added, so it makes no difference in which order runs showed two servers. A server whose address no span tells is the exception: it's also taken for the one another service named, if there is only one. This machine's own address in your network (`192.168.…`) can't be told from another machine's, so a server used by that address is a node of its own.

A node only traces showed goes away when it wasn't seen for 7 days. Keeping a link to it saves the node in `topology.json` too, so both stay. When discovery finds a server with that address or container name later, for example in a new compose file, the node and your link become the one it found; `topology.json` isn't changed. A guess isn't enough for that. If you remove a node or a link, it stays removed, also when a trace or a file shows that server under another name.

A broker (RabbitMQ, Kafka) is one node, whatever its queues are called. Cloud queues (SQS, SNS, Pub/Sub) share one address, so each is a node of its own; with a local emulator that is on the map, such as LocalStack, they are the emulator's node. A call that names no queue, such as listing them, adds nothing.

## How links are drawn

Each link shows its strongest evidence:

- **Added or kept by you** and **declared** (compose `depends_on`): solid.
- **Seen at runtime** (traces, spans, connections in the last 7 days): solid.
- **Inferred from files** (a URL in .env or config): dashed, marked `?`. *Keep link* makes it yours.

Selecting a link lists every piece of evidence (`file:line  snippet`, or when it was last seen) with Keep and Remove.

## `.auxin/topology.json`

```json
{
  "version": 1,
  "nodes": [{ "key": "stripe", "kind": "external", "label": "Stripe", "endpoint": "api.stripe.com" }],
  "edges": [{ "from": "api-gateway", "to": "postgres", "kind": "database" }],
  "removed": ["api-gateway→auth-service"],
  "positions": { "postgres": { "x": 320, "y": 40 } }
}
```

A node without a `label` goes by its key.

Node keys: a service's folder relative to the workspace (`apps/web`), a compose/k8s name (`postgres`), `<tech>@<host>:<port>` for infrastructure only found in a URL or a trace, `<tech>@<queue>` for a queue known by its name (`sqs@emails`), or `ext:<host>` for outside APIs.
