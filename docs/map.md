# Project map

The **Map** screen (sidebar, under Running now) shows every service in the workspace, the databases, caches, queues and outside APIs they use, and the links between them. Each flow's own canvas shows the same links, limited to that flow's services and what the open request used.

## Three inputs, kept apart

| Input | Where it comes from | Stored in | In git? |
|---|---|---|---|
| **Discovered** | Project files, read by the backend (`discover_topology`, `src-tauri/src/topology.rs`) | recomputed on open and on Scan | — |
| **Observed** | What runs showed: a request traced through two services' logs, an open TCP connection between them, or OpenTelemetry spans, which also show databases, caches and queues | `.auxin/runs/observed.json` | no |
| **Your edits** | Links you added or kept, links and nodes you removed, nodes you added, positions | `.auxin/topology.json` | yes |

Your edits win: a removed link or node stays removed however often it's found again, until you bring it back from the list on the Map screen. Removals go by [name](#when-a-name-changes).

`observed.json` only holds what the next run would show again, so if it can't be read, it is ignored and written anew.

If `topology.json` can't be read (often a git merge conflict), the Map screen says so and saves no edits until it's fixed, so the file is never overwritten with a partial map. Old flow files keep their links until then, too.

## What discovery reads

- **docker-compose** files at the root and in each service folder: services (matched to folders by `build` context or name), `container_name` (unless services of one name have several), images (postgres → database, redis → cache, rabbitmq/kafka → queue, …), published ports, `depends_on` and `links` (**declared**), and URLs in `environment` (**inferred**).
- **.env** files in each service, also `.env.production` and the like: database, cache and queue URLs (`postgres://`, `jdbc:postgresql://`, `redis://`, `amqp://`, …), broker lists (`KAFKA_BROKERS`, `KAFKA_BOOTSTRAP_SERVERS`, …) and outside APIs (`https://api.stripe.com`). Domains reserved for examples, such as `example.com`, and those that only name a schema, such as `www.w3.org`, don't count.
- **Kubernetes** manifests (best-effort, matched by name; Helm templates are skipped).
- **Config files** in each service (`application.yml`, `appsettings.json`, `settings.py`, `config/`, `*.config.*` and other YAML, JSON, TOML and INI files): addresses of other services, and the same URLs and broker lists as in `.env`, also where they are the default of a placeholder (`${DB_URL:jdbc:postgresql://localhost:5432/orders}`).
  - Databases, caches, queues and APIs in files or under keys for production, staging, tests, samples or a cluster are left out: `application-prod.yml`, `appsettings.Production.json`, `src/test/`, `"test": { … }`, and the part of a Spring file that is for the `prod` profile. So are those in comments.
  - Outside APIs count only in files that are config by their name or folder, and not under keys that are for links or for who may call the service, such as `homepage`, `docsUrl` or `AllowedOrigins`.
  - Only whole addresses are read. A host and a port in two settings (`spring.data.redis.host`), or a connection string such as `Host=localhost;Port=5432`, add nothing.
- **Source code** only after you turn on *Code scan* on the Map screen. That choice is saved on this machine, never in the project, so a teammate's checkout doesn't read code without their consent.

Passwords never reach the map: URL credentials become `••••`, and values of keys like `PASSWORD`, `SECRET`, `TOKEN`, `API_KEY` and `Authorization` become `••••••`, before evidence leaves the backend. An unquoted value is hidden to the end of the line (`Authorization: Bearer …`, `PASSWORD=two words`), stopping earlier only at the next `key=` or a separator such as `,`, `;` or `&`.

## What traces add

The databases, caches and queues in a service's OpenTelemetry spans go on the map as they arrive, linked to that service. Both the sender and the reader of a message link to its queue. They aren't linked to each other for it. Of the calls to outside APIs, only those to a provider of AI models add a node (`ext:anthropic`).

A broker (RabbitMQ, Kafka) is one node, whatever its queues are called. Cloud queues (SQS, SNS, Pub/Sub) share one address, so each is a node of its own, unless a local emulator, such as LocalStack, is on the map: then they are its node. A call that names no queue adds nothing.

A node only traces showed goes away after 7 days unseen. Keeping a link to it saves the node in `topology.json` too.

### Which node a server is

The same server goes by several names. Auxin takes it for the first of these:

1. **The only node with its address or name.** All names of this machine count as one (`localhost`, `127.0.0.1`, `host.docker.internal`, a socket), and a missing port is the technology's usual one. A container has every port it publishes and its compose, container or Kubernetes name; a model's provider has only its name. A node you added with that address and port goes first.
2. **The only node it can be**, if no other server can be that node too. A server at `localhost` can be a container whose port there isn't known, one on MongoDB Atlas a cluster in its domain, and one whose address no span tells any node of its technology. A node you added with just a technology's name (`Redis`) can be any of its servers.
3. **A node of its own.** Showing a server twice does less harm than hiding one, so two addresses are two servers. That includes a container name that no file mentions and this machine's own address in your network (`192.168.…`).

Step 2 is a guess, made anew each time and never saved: `observed.json` keeps the address a run showed.

### When a name changes

- **What you kept** becomes the node that a file gives that address or container name. `topology.json` isn't changed.
- **What you removed** goes by its name on the map. The same server under another name is shown, with its links: you may have removed a duplicate.
- **A server on this machine** is removed by every name that files give it, such as `postgres@127.0.0.1:5432`. Removing it, or a link to it, saves them all, and *Bring back* takes them all out. If files have it by a name you didn't remove, it's shown: each name used to be a node of its own, so you may have removed a duplicate. Positions saved for such a node still count.
- **What you add by hand instead** gets its links, from files and from runs by any of its names. Give it the same address and port, or container name: without one, nothing says which server it is.
- **A link you removed** also goes by the address runs recorded, so it stays removed when a file names that server. A link that a file shows under the new name is another one, and so is one that runs show to a node you added next to a file's node, or instead of it.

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

Node keys: a service's folder relative to the workspace (`apps/web`, or `.` for the workspace's own folder), a compose/k8s name (`postgres`), `<tech>@<host>:<port>` for infrastructure only found in a URL or a trace (with `localhost` for this machine), `<tech>@<queue>` for a queue known by its name (`sqs@emails`), or `ext:<host>` for outside APIs.
