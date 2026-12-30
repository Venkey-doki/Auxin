# Flows — implementation spec

Status: **implemented (all phases, 2026-10-24)**; differences from this draft are listed in §13.

## 1. What a flow is

A flow is an ordered chain of HTTP requests against services in the workspace. Running it sends each request in turn, carries values from one response into the next, checks the results, and **traces** each request through the services' logs. A flow also holds a **service map**: which services it touches, and the direction requests travel between them.

Starting services together is what groups already do. The current "launch set" flows are migrated to groups (§9).

It must work for any project:
- No changes or instrumentation in the services.
- No assumption about language or framework.
- HTTP/1.1 and REST/JSON first. GraphQL works as JSON POST. gRPC and message queues are out of scope (§11).

### Starting a group

**Start all** starts a group stage by stage: a stage starts once every service of the one before is ready. The order is the group's `stages`; without it, everything starts together. In the group's **Start order** panel, *In order* gives each service its own stage, which can then move up, move down, or start at the same time as the one before; *Together* removes the order. A service's `ready` rule, set there or on its own page, says when it is ready:

| Rule | Ready when |
|---|---|
| automatic (default) | it listens on its port, or stays up; see below |
| `port` | it listens on that port |
| `log` | it printed this text since it was started |
| `delay` | that much time has passed |
| `exit` | it finished with code 0 |

A start fails when a service crashes, is stopped, isn't ready within 60 s (except with `delay`), or was told to use a port that something else has. That includes one that was ready already, as long as others are waited for. The message says why, and what never started; services already started keep running. One that has been up for over 60 s is ready, unless its rule is `exit`; if an earlier start went on without knowing that it's up, and that still can't be told, the notice is given again. One that is restarted has to get ready again. Order and rules are those from when the start began; a service's command and variables, those from when its turn comes.

**The automatic rule** trusts, in this order:

1. **The system.** `ps` and `lsof` say which ports a service's process group, and everything started from it, listens on. A port that something else has never counts.
2. **The port it was told to use**, in its command, its `PORT` variable or its `.env`.
3. **Hints:** the ports its log names, and the one it had last time with the same command. They make Auxin wait, but don't fail a start: if the service still runs after 60 s, the start goes on, and a notice, the service's log and `auxin up` say what was missing.

| The service | Ready |
|---|---|
| listens on the port it was told to use, or had last time | at once |
| listens on another port, which its log names | at once if its own port is taken or not known; else after 10 s, as this one may be for metrics |
| listens on a single other port without a word (debuggers don't count) | after 2 s if its own port is taken or not known; else not |
| listens on nothing, and no port is known for it | after 2 s. A port in its log that something else has is one it uses |
| listens on nothing, and the system refused it a port ("address already in use"), or something else has the one it had last time or, outside Auxin, was told to use | not until it listens somewhere. This is more than a hint: the start fails after 60 s |
| finished with code 0 | if it was told no port, or left that one open, as `pg_ctl start` does |
| finished with code 0, and its log says that its port is in use | no, it quit over that |

- **Left running.** A service that finished and left its port open is up, and isn't started again. A port that only its log names counts too, unless it was open before or is another service's. What it left running goes on until Auxin quits, and is ended then with the services that still run. That doesn't go for what has left its process group, such as a daemon (`pg_ctl start`) or a container. (On Windows a daemon can't leave its job, and is ended too.)
- **The port shown,** used by flows and remembered, is the one it was told to use as soon as it listens there; else the one it does listen on. While its own is free, another is only remembered once the service got ready there, and never from outside Auxin. A compose command with a `port` rule is always shown on that port, as a container's log only names the one inside it. A service that has ended shows none, unless it finished and left that port open.
- **`docker compose up`.** Auxin asks Compose itself, with the service's own command and `ps` in place of `up`. It is ready once a container has been running for 2 s; if the command names services, all of them. A job is done when it has finished with code 0; one that failed keeps the command from being ready. With a `port` rule, a running container has to publish that port. The program inside may not take requests yet; a `log` rule can wait for that.
- **`docker run -p 5433:5432`** is ready when port 5433 is open, whatever port its log gives.
- **Outside Auxin** (`auxin run`, §5.0), a service isn't started again, and `log` means automatic, as its log can't be seen. If it runs the command that Auxin has for it, its port is only a hint, as its terminal may have given it another: a single other port will do after 2 s. The start only fails over its port if something else has that and the service listens on nothing. With any other command, automatic means up for 2 s.

**When the system can't say** what a service listens on (Windows, no `lsof`, which the `.deb` and `.rpm` bring along, or work done by processes elsewhere: Docker inside a script, Gradle's daemon, `sudo`), an open port counts as its own if it was told to use it or its log names it, unless another service is known to have it or the system refused it. This is weaker: a port that something else opens during the start counts too.

**When Compose can't say,** staying up for 2 s has to do on automatic: with `podman compose`, without `ps --orphans`, and for a command only a shell can read (`cd infra && …`, `export TAG=dev && …`, `-f $DIR/…`; on Windows also `SET TAG=dev&& …`, `cd..\infra && …`, or a batch file before the `up`: `call env.bat && …`). If another program runs the command (`dotenv -- docker compose up`), or a terminal outside Auxin does, Auxin may ask about the wrong project. That none of its containers run is then only a hint: automatic waits for one, and goes on after 60 s, also if the command has finished with code 0.

In all these cases, and always if another program runs the command, a `port` rule goes by which container has the port (`docker ps`). The same goes if Compose lists no container of its own with that port, but the last `up` names services, as one that they depend on may have it, or something else in the line can start containers: another `up`, `docker start`, `make`, any script. Compose names the service's own in its output (`Container infra-db-1 Running`). Of the others, Docker knows the project, and the ports they are meant to have (`docker inspect`):

- **Before the start,** a port that is open and that no container has is another program's, and the start fails. This has to be checked first, as Docker Desktop publishes a port even if a local server has it on 127.0.0.1, and that one still gets the requests. If a container has it, the command runs, unless it finished earlier and that container is the one it was ready with. If the container is another project's, Compose fails. If nothing but `up` can start containers there and Compose can be asked, it is first asked about everything in the projects of the line, with every profile: if none of that has the port, the start fails without running the command.
- **After the start,** the service is ready once the container on that port has been running for 2 s, and so has the command, and it's the service's own. That's one that Compose has named, or else the first of these that applies:
  - Compose, or `docker start`, has named another container that is meant to have that port but doesn't: this one is someone else's. Docker says so when it refuses the port; after that it starts the container without it. (Not if both are of the same service, as with `--scale db=2`.)
  - It's of the same project as one that Compose has named: it's the service's own once the command has finished with code 0, or Compose has named no more for 2 s. So the output may be filtered (`docker compose up -d 2>&1 | tail -n 1`).
  - Only one `up` in the line can start containers: it's someone else's.
  - Something else in the line can have started it (`docker start pg && docker compose up -d`): it's the service's own if all of that went well. That takes `&&` between the commands, as `;`, `||`, `|` and `&` hide a failure, and that the command has finished with code 0 or its last `up` attached to its containers 2 s ago.
  - Compose names none, as with `--progress quiet`: it's the service's own if the command has finished with code 0, or the port was free when it began and Compose attached to its containers 2 s ago. Outside Auxin its output can't be seen: then it also does that the port was free when the command began, or that Compose lists the container, if it can be asked.

  In the last two cases it doesn't count if a container that wasn't running before the start, or before the first of several tries, now runs without that port although it's meant to have it. Compose names none while it pulls or builds, so until then a port that someone else's container has isn't ready, however long Compose takes to fail.
- **If Docker can't say** (podman, a container on this machine's own network, or maybe another Docker after `eval "$(direnv …)"`), what Compose lists counts if it can be asked. If not, an open port has to do, unless it was open before the start.
- **If the start fails,** the reason only says that someone else has the port when that is known: from before the start, because no container has it, or by the first or third rule above. Until it's known, a command that failed gives just its exit code. After 60 s, the reason is that the port is open but Auxin couldn't tell whose it is, and that a `delay` can help.
- **Where that can still be wrong:** Another project's container counts as the service's own if the command hides both what Compose says and that it failed (`docker compose up -d 2>&1 | grep -q Started`), if a script in the line hides that it couldn't start one, or if one attaches to a job for more than 2 s before the last `up` begins. Another service of the same project does if a filter hides what Compose says of the one that should have the port (`docker compose up -d 2>&1 | grep cache`). And if Compose can't be asked, a container on this machine's own network that was left running counts as another program, so the start fails; a `delay` avoids that.

What needs a rule of its own:

- A command that keeps running while a daemon it started has the port: `log` or `delay`.
- A service that opens its own port more than 10 s after one for metrics: `port`.
- A compose command that another program, or a terminal outside Auxin, has use another project: `port`. On automatic, each start takes 60 s.
- A compose command that keeps running and hides what Compose says: `delay`. Its output may go to a file (`cd infra && docker compose up > up.log 2>&1`) or through a program that holds it back (`cd infra && docker compose up 2>&1 | grep -v noise`), or `--progress quiet` leaves nothing to see (`cd infra && docker compose --progress quiet up -d && docker compose logs -f`). The same goes for `cd infra && docker compose start && docker compose logs -f`, as `start` doesn't name the containers that run already.
- A line in which something else than Compose starts the container with the port, if a failure may go unnoticed (`docker start pg; docker compose up -d`, `make db && docker compose up -d | tail -n 1`), the line runs on without attaching (`docker start pg && docker compose up -d && docker compose logs -f`), or it's what runs the `up` (`./with-db.sh docker compose up -d`): `delay`.
- A job whose log says that a port is "in use", or something "already running" there, although that's fine: `exit`.

## 2. Files and storage

| What | Where | In git? |
|---|---|---|
| Flow definitions | `<workspace>/.auxin/flows/<slug>.flow.json` | yes: shareable |
| Environments (non-secret vars) | `<workspace>/.auxin/env/<name>.json` | yes |
| Secrets (tokens, keys) | `<workspace>/.auxin/env/<name>.secret.json` | **no**: Auxin adds `.auxin/env/*.secret.json` and `.auxin/runs/` to `<workspace>/.gitignore` the first time it writes a secret or run |
| Run history (last 30 runs per flow) | `<workspace>/.auxin/runs/<slug>/<timestamp>.json` | no |
| Canvas layout (node positions) | inside the flow file | yes |
| Flow schema (for editors) | `<workspace>/.auxin/schema/flow-2.json` | yes |

- Paths inside flow files are relative to the workspace root, so a teammate's checkout in a different folder works unchanged.
- A service is referred to by its folder path relative to the root (e.g. `api-gateway`), or by `.` if it is the workspace's own folder. The same goes for `.auxin/topology.json`. Only a service outside the workspace goes by its absolute path, so a teammate has it only if it's in the same place there.
- Files from earlier versions can have absolute paths inside the workspace. They are read as the relative ones, and written that way when the file is next saved.
- Files are written atomically (temp file, then rename), as `auxin.json` is today.
- Auxin watches `.auxin/flows/` and reloads when a file changes on disk, for example after a `git pull`.

### 2.1 Flow file (`*.flow.json`)

```json
{
  "$schema": "../schema/flow-2.json",
  "version": 2,
  "name": "Checkout end to end",
  "services": [
    { "ref": "api-gateway", "alias": "api-gateway", "x": 0, "y": 0 },
    { "ref": "orders-service", "alias": "orders", "x": 288, "y": 53 }
  ],
  "trace": { "injectHeaders": true, "graceMs": 1500 },
  "steps": [
    {
      "id": "submit",
      "type": "http",
      "name": "Submit job",
      "http": {
        "method": "POST",
        "url": "{{api-gateway}}/jobs",
        "headers": { "Content-Type": "application/json", "Authorization": "Bearer {{token}}" },
        "body": { "file": "fixtures/create-order.json" },
        "timeoutMs": 30000
      },
      "extract": { "jobId": "body.jobId" },
      "checks": [ { "left": "status", "op": "==", "right": 202 } ]
    }
  ]
}
```

- Each step names its kind in `type`; `http` is the only kind so far, and its request sits under `http`. A step that polls has `wait: { until, everyMs, maxTries }`.
- Version 1 files (method, url, headers, body and `poll` directly on the step) still load, and are written as version 2 the next time they're saved.
- `alias` is the short name used in `{{variables}}` and on the canvas. It defaults to the detected service name and can be edited.
- `body` is one of:
  - `{ "json": … }`
  - `{ "text": "…" }`
  - `{ "form": { … } }` (url-encoded)
  - `{ "file": "relative/path" }`: relative to the workspace. A file outside it (absolute path, `..`, or a symlink out) is refused, because flow files can come from someone else's repo. So are files that hold secrets or git data, wherever they are in the workspace: `.env` and `.env.*`, anything under `.git`, `.ssh` or `.auxin/env`, and `*.secret.json`.
  - `null`
- `headers` is an ordered object. Duplicate header names are not supported in v1.
- `$schema` points at `.auxin/schema/flow-2.json`, a JSON Schema Auxin writes into the project when it first saves a flow there (and rewrites when a newer Auxin has a different one; source: `src/flows/flow-2.schema.json`). Editors such as VS Code use it to check and autocomplete flow files offline; nothing is fetched from the internet. Auxin itself ignores `$schema` when reading, so files written by older versions (which named `https://auxin.dev/…`) are updated the next time they're saved.
- Fields this version doesn't know are kept as they are when Auxin saves the file: on the flow, on a step or block, and inside a step's `http`, `http.body` and `wait`.
- A step can also have:
  - `retry: { "max": 1–5, "backoffMs": 500, "on": "errors" | "any" }`: re-send after a pause that doubles each time (±20% jitter, capped at 30 s). `errors` covers no response (refused, timed out) and 5xx; `any` also covers failed checks and a poll that never matched.
  - `onFailure: "continue"`: the flow keeps going after this step fails (the run is still marked failed). The default is to stop.

**Blocks.** Besides requests, `steps` can hold two kinds of block. Blocks hold requests only, never other blocks.

```json
{ "id": "b1", "type": "if", "name": "If",
  "when": [ { "left": "status", "op": "==", "right": 404 } ],
  "then": [ /* requests */ ], "else": [ /* requests */ ] }
{ "id": "b2", "type": "parallel", "name": "At the same time",
  "steps": [ /* requests */ ] }
```

- `if` checks `when` (the same rows as checks) on the response of the request just before the block, and runs `then` when every condition holds, `else` otherwise. The lane not taken is marked "not taken".
- `parallel` sends its requests at once, at most 4 in flight. Every request in it is sent even if one fails; the flow then stops (or continues, per `onFailure`) once all have finished. Requests in one parallel block can't use each other's extracted values.

**Only HTTP steps.** Every step is an HTTP request. Queue steps (`queue.publish`, `queue.consume`) from earlier versions are dropped when a flow loads, and the environment's `brokers` are no longer read or written.

**Checked before a run.** Run refuses to start, and the flow shows a strip of problems, when a request has no URL, a `{{variable}}` has no value or is only extracted later (or by a request sent at the same time), a service's port isn't known yet, or an if block has no condition or no request before it. Variables extracted inside an if lane are a warning, since they may be empty.

### 2.2 Environment and secret files

```json
// .auxin/env/local.json
{ "vars": { "region": "eu-west" }, "baseUrls": { "api-gateway": "http://localhost:4000" } }
// .auxin/env/local.secret.json  (gitignored)
{ "vars": { "token": "eyJhbGciOi…" } }
```

- `baseUrls` is optional. When a service has no entry, `{{alias}}` resolves to `http://localhost:<port>` from the service's detected or announced port (§4.1).
- The environment picker in the top bar lists every file in `.auxin/env/`. `local` is created automatically, but not while an environment file can't be read.
- An environment whose file (or secret file) can't be read, for example after a merge conflict, is never saved over. Edits to it are refused with a message until the file is fixed.
- `network: { "allowPrivate": true, "allowHosts": ["*.staging.example.com"] }` limits where the environment's requests may go. `allowPrivate` (default on) covers localhost and private addresses; a non-empty `allowHosts` limits public hosts to that list (exact, or `*.` for subdomains). Cloud metadata and link-local addresses are always blocked. The backend checks the resolved address it connects to and every redirect, so a name can't be pointed elsewhere after the check. When an `HTTP(S)_PROXY` environment variable is set, the proxy resolves names; Auxin then also resolves each host (and each redirect's host) itself before sending, so `allowHosts` and `allowPrivate` still hold. A name only the proxy can resolve is allowed only if it's in `allowHosts`. The proxy itself could still connect somewhere else for the same name.

### 2.3 Run history

Each run is saved as a version 2 record: status and timing per request; the request and response headers and bodies, the request as it was sent with its variables filled in (secret values, token-like JSON fields such as `accessToken` or `password`, and values extracted into token-like variables such as `{{accessToken}}` or under a secret's name hidden, in the URL and in the response they came from too; credential headers hidden; each body cut at 64 KB); the lane each if block took; and a snapshot of the flow as this run sent it. The record is written once the log lines are matched; when spans come later (§5.0), its hops and journey are updated, unless the file has been deleted or pushed out by newer runs since. Requests edited while a run is going are sent as edited if they hadn't been sent yet, and the snapshot has them that way. **Replay** in run history runs that snapshot again with the current environment and saves a new record linked to the old one by `replayOf`. Records from before this version have no snapshot and can't be replayed.

**Journey.** A request whose services sent spans also keeps its `journey`, at most 500 steps: for each, the service, the kind, the sentence that says what happened (`stored user:42 in redis`), how long it took (`null` if it never finished) and whether it worked. Nothing else from the spans is saved: no attributes, prompts, answers, error texts or stored values. Secrets of the environment and values extracted into token-like variables or under a secret's name are hidden in the sentences too, because a cache key or a path can hold one. Records without `journey` open as before.

**Trends.** Run history opens with a trends table: for the whole run and each request, a sparkline of its time in each saved run (oldest on the left, red dots for failed runs, the latest run highlighted; hover a point for the run's time and date), the median (p50) and 95th percentile (p95), and how many runs failed out of those that sent it. Runs that skipped a request leave a gap. Stopped runs leave a gap in the whole-run row, since their time is when Stop was pressed. It's computed from the saved records; nothing extra is stored.

**Running in another environment.** With more than one environment, the arrow next to *Run flow* runs the flow once in another one without changing the one picked in the top bar. Variables, secrets, service URLs and network rules all come from that environment; the run summary and its history record name it.

**Switching workspaces.** Each workspace keeps its flows, results, runs and map while you're in another one, and the request you had open in each flow. A run still going when you switch keeps running and saves its history to its own workspace; its log trace and spans are skipped unless you're back by the time a request's log lines are matched, and collecting spans for earlier requests stops, since the logs and spans on screen belong to the workspace you switched to.

## 3. Variables, extraction, checks, polling

**Resolution order** for `{{name}}`, in URL, headers and body:
1. values extracted earlier in the current run
2. secret vars
3. environment vars
4. service base URLs
5. built-ins: `{{$uuid}}`, `{{$timestamp}}`, `{{$isoDate}}`, `{{$randomInt}}`

A name can have spaces and other signs, as a service's name can (`{{Order service}}`, `{{orders (old)}}`), but no braces. Outside the URL, text in braces that no value goes by and that isn't made of words is sent as it is, because it may belong to a template that the service gets (`{{#if paid}}`).

An unresolved variable blocks the send with an error that names it. The URL bar shows unknown variables in amber, as in the prototype.

**Path syntax** (used by `extract`, checks and poll):
- `status`, `time` (ms), `header.<name>` (case-insensitive)
- `body` / `body.a.b[0].c`
- `body[*].id` takes the first match

This is a deliberately small JSONPath subset. A non-JSON body is addressable only as `body`, a string.

**Checks:** `left op right`, where `op` is one of:
- `== != < <= > >=`
- `contains`, `matches` (regex)
- `exists`, `!exists`
- `length ==`

`right` is a JSON literal. If any check fails, the step fails and the remaining steps are marked *skipped*, unless the step says `onFailure: "continue"`.

**Poll:** `{ "until": <check or list of checks>, "everyMs": 1000, "maxTries": 30 }`.
- Re-sends until the condition holds.
- Uses the last response.
- After `maxTries`, the step fails with "condition not met after N tries".

**Single-step send:** Send runs one step using the variables extracted by the latest run. It warns if a needed variable has never been extracted.

## 4. Direction detection

> **Superseded (P2):** links between services now live on the project map, not in each flow. See [map.md](map.md). Flow files no longer have `directions` or `dismissed`; an old file's links are handed to `.auxin/topology.json` once on load. The port table (§4.1) and connection sampling (§4.4) still apply; what they and traces observe goes to the map.

Goal: when services are added to a flow, the canvas already shows plausible arrows, each with its evidence. Everything is editable. Nothing is a black box.

### 4.1 Knowing each service's port

Ports are taken from, in order:
1. the port announced in its logs while running (existing `detectPorts`), corrected to one it really listens on when the log names another one first
2. `--port`/`-p`/`PORT=` in its start command
3. the `PORT` variable set on the service in Auxin
4. `PORT` in its `.env*` files, or else `port=` in a Python `__main__` block (existing scanner)
5. the port it had last time with the same command (§13)
6. a variable like `SERVER_PORT=` in its start command. It's most likely the service's own, so it is shown and used, but no start waits for it (§1.1)

Everything that shows or uses the port of a service that isn't running goes by this order. It gives a `port → service` table.

### 4.2 Static scan

A new Rust module, `deps.rs`. It runs when services are added to a flow and on Rescan, inside each flow service's folder.

- **Files read:**
  - `.env*` and `docker-compose*.y*ml` `environment:`
  - `config/**`, `*.config.*`, `*routes*.json`, `settings*.py`, `application*.yml|properties`, `appsettings*.json`
  - source files under 512 KB
- **Skipped:** `node_modules`, venvs, `dist`, `build`, `target`, `.git`, binary files.
- **Matched:**
  - URLs whose host is `localhost`, `127.0.0.1`, `0.0.0.0`, `host.docker.internal`, or another service's folder name or alias (docker-compose style), with an explicit port.
  - `*_URL` / `*_HOST` + `*_PORT` env pairs.
- **Edge:** `this → owner of that port`, with `source` = `env` | `config` | `code` and `evidence` = `relative/file:line  KEY=value` (first 3 hits kept).
- **Bounds:** at most 5,000 files and 50 MB read per service. Runs on a background thread, finishes in under a second on typical repos, and is cached per file by modification time.

### 4.3 Traffic

During tracing (§5), if a request id Auxin sent to A shows up in B's logs, that implies A → B. Ordering comes from first-seen time. These edges are added as `source: "traffic"`, `confirmed: false` (dashed), until the user clicks **Keep**.

### 4.4 Connection sampling (phase 4b, optional)

While a flow runs on macOS or Linux, Auxin runs `lsof -nP -a -iTCP -sTCP:ESTABLISHED -g <process groups>` every 250 ms for the flow's services. On Windows nothing is sampled. A connection from A's process to B's port is strong, language-agnostic evidence: `source: "connection"`.

### 4.5 Rules

- Removed edges are remembered in the flow file (`"dismissed": [...]`) so detection never re-adds them.
- Self-edges and edges to services outside the flow are dropped.
- Layout uses left→right layers by direction rank (as the prototype's `autoLayout`) until the user drags a node; after that, positions are saved.

## 5. Tracing

### 5.0 OpenTelemetry spans (when services send them)

Auxin has a built-in OTLP/HTTP trace receiver on `127.0.0.1:4318` (traces only; metrics and logs are accepted and dropped). It takes `application/x-protobuf` and `application/json` bodies only, and refuses any request with an `Origin` header, so a web page in your browser can't post spans to it. A batch of traces over 8 MB, counted unzipped, is refused whole with a 413, and Auxin shows nothing of it. If another program already has 4318 (say your own Jaeger or collector), it uses `4319`, and only services Auxin starts reach it.

- **No code change for services that already use an OpenTelemetry SDK.** Auxin detects one from the service's dependencies (`@opentelemetry/*`, `opentelemetry` in Python requirements, `go.opentelemetry.io`, `io.opentelemetry`, .NET `OpenTelemetry`). When it starts such a service it sets `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:<port>`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`, `OTEL_SERVICE_NAME=<service name>` and `OTEL_BSP_SCHEDULE_DELAY=200` (finished spans are sent within 200 ms instead of the usual 5 s); variables set on the service in Auxin win. If the service has a proxy set (`HTTP_PROXY` or `ALL_PROXY`), Auxin adds `127.0.0.1` to its `NO_PROXY`, because Python and others would send its traces to the proxy instead. Most `.env` loaders (dotenv, python-dotenv) leave variables that are already set alone, so Auxin's would win over the `.env`. To avoid that, Auxin reads the service's `.env`, `.env.local` and `.env.development` (unless it is a named pipe, as some secret managers provide it, which would make Auxin wait for them): a service whose file sets `OTEL_EXPORTER_OTLP_ENDPOINT` (or `…_TRACES_ENDPOINT`) starts with the switch off, an `OTEL_SERVICE_NAME` there is passed on unchanged and used to match its spans, and an `OTEL_BSP_SCHEDULE_DELAY` there is passed on unchanged too. A per-service switch (*Send OpenTelemetry traces to Auxin*) turns this on or off; it can also be turned on for a service Auxin didn't detect.
- **The Langfuse SDK, without a Langfuse server.** A service that depends on it (`langfuse` or `@langfuse/*` in `package.json`, `langfuse` in Python requirements) gets a switch, *Receive Langfuse traces in Auxin*, off by default. When on, Auxin starts the service with `LANGFUSE_BASE_URL`, `LANGFUSE_HOST` and `LANGFUSE_BASEURL` set to its receiver (SDK versions differ in which one they read, and one that finds none sends to Langfuse's cloud), placeholder keys, `OTEL_SERVICE_NAME` and `OTEL_BSP_SCHEDULE_DELAY=200`. The SDK then posts traces to `/api/public/otel/v1/traces`. A service with its own Langfuse key (in its `.env` files, your shell or its variables in Auxin), or with a Langfuse address set in Auxin, never gets this switch, only the next one; Auxin checks only that a key exists. Its `.env` files are the three above. A Python service without a `.env` of its own also has the nearest one in the folders above it, such as the root of a monorepo, because `load_dotenv()` finds it there. Python SDK 2 and the old `langfuse` npm package use a format Auxin doesn't read.
- **The Langfuse SDK, with a Langfuse server of its own.** Such a service gets another switch, *Also show this service's Langfuse traces in Auxin*, also off by default, which names the address its traces go to. When on, Auxin starts the service with the three address variables set to a local pass-through (`127.0.0.1`, one port per Langfuse server) and leaves its keys alone. `OTEL_SERVICE_NAME` and `OTEL_BSP_SCHEDULE_DELAY=200` are set as above, so its Langfuse sees that service name and more, smaller batches.
  - Every request is passed on, its body byte for byte, because prompts, scores and datasets use the same address as traces. The answer comes back as it was. Trace requests are also copied to Auxin, up to 8 MB each. The copy never delays or fails the request.
  - Only that address is ever contacted: redirects go back to the service instead of being followed, and `HTTP_PROXY` and the like are not used. A certificate has to be signed by a public authority. Requests with an `Origin` header, or for another host than `127.0.0.1` or `localhost`, are refused, so a web page in your browser can't use it.
  - If Langfuse can't be reached, the service gets a 502 that says why, and Auxin still shows the trace. A span that reaches Auxin twice shows once, whether the SDK sent the batch again or the service also exports it to the receiver.
  - The address is the one the SDK would use without Auxin: `LANGFUSE_BASE_URL` if it is set, else `LANGFUSE_HOST` for Python or `LANGFUSE_BASEURL` for JavaScript, else `https://cloud.langfuse.com`. The third variable, which that SDK never reads, counts only when it is the only one set, because the service's own code may read it. Each is taken from its variables in Auxin, then your shell, then its `.env` files. An address written in its code can't be redirected. Links to a trace that the SDK builds start with the local address; a browser that opens one is sent to the real Langfuse, as long as Auxin is running.
- **A service started in your own terminal.** `auxin run -- npm run dev` runs the command there and asks Auxin for the variables above. It takes only names that start with `OTEL_` or `LANGFUSE_`. On Windows, where any program can take Auxin's address while it is closed, it also makes sure that the answer comes from a program of the same user. Those already set in the terminal win, together with what belongs to them: with another `OTEL_EXPORTER_OTLP_ENDPOINT`, Auxin's protocol is left out too, and with a Langfuse address or key, all of its Langfuse variables. The folder decides which service it is (its own, or one inside it), or `--name` does. The pass-through to a service's own Langfuse is never used, because the service would lose its Langfuse when Auxin closes.
  - Auxin shows the service as **Running outside Auxin** for as long as the command's `auxin run` is connected. It never stops or restarts it, and Start says that it's already running. Its log stays in that terminal, which an opened step says too. The note on how to add OpenTelemetry (below) has lines for that terminal then (on Windows for PowerShell), because of the service's settings only what sends traces reaches it.
  - The command runs even if Auxin is closed, closes or hangs; `auxin run` looks for it every second, so the service shows again once Auxin is back. Its traces are only set up if Auxin was open when it started.
  - A service that is running already, in Auxin or in another terminal, isn't shown a second time. The command still runs, and says so.
  - Ctrl-C reaches the command once, as if `auxin run` weren't there, and so does a signal that a program sends to everything in the terminal (`kill 0`). One sent to `auxin run` alone is passed on, and so is everything if the command has moved to a process group of its own, as `timeout` does. The system doesn't say which kind it was, so a shell that does nothing else runs next to the command: what ends that was for everything.
- Each request already carries a `traceparent`, so an instrumented service continues that trace. From the moment the request is sent, Auxin asks the receiver every 250 ms for the step's trace **and traces linked to it** (a queue consumer's span links back to the producer's), copies the spans only when something in them has changed, also while a slow request waits for its answer. Their hops replace the log-line hops on the map, with measured timings.
- **The journey** (`src/flows/JourneyView.tsx`) opens the Trace tab: a row per step in plain words, such as *stored user:42 in redis* or *sent a message to "emails" (SQS)*, under the step that led to it, with its service and how long it took. All spans (a waterfall) and the log lines follow below.
  - Each step has a mark and words for its state: done, *working on it…*, *Failed* with the reason (the span's status message, else what was thrown, else the HTTP status), or *nobody seen picking it up yet*. That says no more than what the traces show: a reader that sends none may have taken it long ago. The receiver marks a message that was read in a trace it leaves out (see below), so that one isn't called unread, and Auxin doesn't wait for its reader. The header counts failed steps without calling the request failed, because a step may have been tried again.
  - Reading from a queue is no message yet. A step says *picked up a message from "emails" (SQS)* only when its spans know of one: by their count, or else by an id or the trace of whoever sent it. With a count of 0 it says *asked "emails" (SQS) for messages, got none*. Otherwise it says *read from "emails" (SQS)* and leaves it open, because libraries have the same span for a message that was handled, for an empty queue, or for either. A pop from a Redis list always says *asked for an item*, because no library tells whether there was one.
  - Opening a step shows its spans and what its service logged at that time (50 ms either side), from the live logs, so work after the log window (§5.2) has its lines too. An opened span lists its attributes and its events, such as an exception with its stack trace.
  - Steps arrive out of order, since a span is sent when it ends. The row under the pointer, the focused one or the opened one stays where it is however many come in, and the header says how many new steps came in above. It only moves down when the header, which stays on top, gets higher and would cover it. An opened step stays open when a late span joins it. When the response comes and the journey moves to the Trace tab, the focus stays on its step, and that one or else the opened one is in view there. The page itself never scrolls for this.
  - Without spans there is no journey: the tab shows the log lines, and one line says why and how to turn traces on. When all spans so far are another request's work (a worker read this one's message in the middle of it), it says that there are no steps of this request yet, above those spans.
  - **Where the trail ends although the work went on** (`src/flows/gaps.ts`), a note under the step says what is known about it. *How to show it* opens the lines that continue it, in Node or Python, with a Copy button. Notes come once Auxin has stopped listening by itself (*done* or *waiting*), or once a trace opened in the *Traces* screen seems over (see *Traces no flow started*), and only for:
    - an item added to a Redis list, when a worker was seen taking it or the list is called something like `jobs` or `email-queue`. A name only hints at a queue, so then the note says *if a worker takes this item*. Names such as `completed-jobs`, and a list that the same request cuts with `LTRIM`, are a history and get no note without such a worker. A service that is its own worker can get a note although it has the lines: with `ioredis`, which doesn't tell of the taking, work that is over before the answer looks like the request's own. The other way round, work of the request that it doesn't wait for and that ends after the answer, say an audit `INSERT`, looks like such a worker's job. Then there is no note, unless another service was seen taking the item;
    - a BullMQ job added without BullMQ's telemetry option, known by the keys of its command;
    - an SQS message that a Node service received, when no work after that is there;
    - a call that a running service of this workspace answered, when none of its traces reach Auxin. The reason is the one the *Traces* screen gives. The lines that add OpenTelemetry end with the switch *Send OpenTelemetry traces to Auxin*, because Auxin looks for an SDK only when it scans the folder, and not in what `pip install` put there. For Node they have one more line for ES modules (`"type": "module"` or `.mjs` files), which need OpenTelemetry's loader hook, and one that lets Stop end the service (see below);
    - a message nobody was seen picking up, when it was sent without the trace (Python's `botocore` instrumentation alone does that), when a running service that the map links to the same queue sends no traces here, or when it's a BullMQ job, whose Worker may lack the telemetry option. Otherwise it may simply not have been read.
  - **Agents, models and tools** (`src/flows/ai.ts`, `AiDetail.tsx`) are steps too: *asked claude-sonnet* with its tokens in and out, *used tool search_orders* with the calls that tool made under it, and an agent with the tokens of all its model calls. The header adds up the whole request, with the cost where the SDK reports one; Auxin has no price list. Only model calls are added, since an agent's own counts repeat them. A number nobody reported isn't shown, and a `+` marks a sum in which a finished call's part is missing.
    - They are read from the names of OpenTelemetry's GenAI conventions, Langfuse, OpenInference, OpenLLMetry and Pydantic AI, and from those the AI SDK (npm `ai`) has of its own before version 7. With `experimental_telemetry` on, 3.4 to 6 read as version 7 does: `generateText`, `streamText`, `generateObject` and `streamObject` are an agent, named by its `functionId`, with the model calls and tools under it, and `embed` and `embedMany` are one step. A call that was tried again shows each attempt, which version 7 leaves out.
  - Prompts, answers and what went in and out of a tool show only when you open them, also in the raw spans. There, a span from an AI library has *Hidden text* for every attribute, also of its events, that isn't known to be harmless, such as a model, an id or a count, because each library has names of its own for prompts and answers. They appear as they came, so they may be cut or partly hidden (see *What is kept*). They stay in memory: run history and the other files in `.auxin/` never get them from a trace. A response that contains an answer is saved with the run like any other response.
- **Auxin keeps listening until the work goes quiet** (`src/flows/watch.ts`), and the journey shows *Still listening*, or *Still running* while the request or a step isn't over. When no running service of the flow sends traces to Auxin, it says nothing until a span comes anyway. The response, the checks, the next request and run history never wait for it. It ends:
  - *done*: the request is over, every message it sent was picked up, no span is still open, and nothing new came for 6 s (longer than the 5 s SDKs hold spans by default). Messages sent by another request, whose trace this one only links back to, don't count. With a `graceMs` longer than that, the spans are read once more when it ends, so work that was silent for longer still shows up;
  - *waiting*: 2 minutes after the response, work was still going. Auxin says whether something was still running, nobody was seen picking up a message, or spans were still arriving;
  - *stopped*: the request was sent again, you switched workspace (also when only the last read after a long `graceMs` was still to come), or 20 newer requests are being followed. In a run that `auxin flow run --wait` waits for (§7.1), only switching workspace does this, and nothing counts as over before the whole run is.
- **Work that has begun but not ended.** An OpenTelemetry SDK sends a span only once it has ended. `POST /v1/auxin/start` on the same port also takes spans that have just begun, under the same rules as `/v1/traces` but as JSON only: one span or a list of them, each `{ traceId, spanId, parentSpanId, name, kind, service, startMs, attributes: [[key, value], …], links: [{ traceId, spanId }, …], pid }`. A list with a wrong id in it is refused whole. Such a span shows as *running* until the SDK sends its end, which takes its place. `pid` is the process that began it. Once that is gone, whatever it had begun ends within a second as an error, *The service stopped before this finished*: when you stop the service, when it crashes, and when a watcher such as `node --watch` or `uvicorn --reload` restarts it. Without a `pid`, a span stays *running* until its end comes.
- **Where those starts come from.** A Node or Python service whose traces come to Auxin has a switch, *Show steps while they run*, off by default. When on, Auxin adds a small file of its own to every Node and Python program the service starts. The file waits for an OpenTelemetry SDK and reports each sampled span that is still open after about 50 ms. Auxin writes these files to the app's data folder.
  - **Node:** `src-tauri/helpers/node/auxin-live.cjs`, added to `NODE_OPTIONS` before anything you or your shell put there. For versions 1 and 2 of the SDK. Bundled services, ES modules, worker threads and child processes work too. Next.js passes only one `--require` on to its server: with one of your own there, it keeps yours, and its steps show once they end.
  - **Python:** `src-tauri/helpers/python/sitecustomize.py`, whose folder goes before anything you or your shell put on `PYTHONPATH`. For Python 3.7 and later, and tested with the SDK from 1.12 to 1.46. Plain Python, `uvicorn --reload`, `opentelemetry-instrument` and gunicorn work. Python runs only the first `sitecustomize` it finds, so the file takes its folder off the path again and runs the next one, such as that of `opentelemetry-instrument`.
  - They report only spans whose end Auxin will get, so nothing from an SDK that exports elsewhere. For Langfuse's SDKs that leaves out the spans they don't export, and all spans if one was given a function that masks them on export (`mask` in JavaScript, `mask_otel_spans` in Python).
  - They print nothing, their own requests make no spans, and they never keep a program running. Without an SDK, with Auxin closed, or if anything goes wrong in them, the service runs as usual and steps show once they end.
  - When a `.env` file of the service sets `NODE_OPTIONS` or `PYTHONPATH`, and neither you in Auxin nor your shell do, Auxin leaves that variable alone, because what loads the file would skip a variable that is set already. The log says so: steps in that language then show once they end, unless you set the variable under *Environment variables* in Auxin too. Auxin looks in the service's `.env.local`, `.env.development` and `.env`, in the nearest `.env` above it, and in env files named in the start command or in the shell scripts (`.sh`), `Makefile` and `package.json` scripts it runs. A file counts as one when it's given with `--env-file` (also as the default in `${ENV_FILE:-config/local}`), or has `env` in its name or folder. A script in such a folder doesn't. Any script in `package.json` or part of the `Makefile` counts, not only the one that runs. Names are looked up from the folder the service starts in. If another file sets the variable, say one that only a justfile or your code names, the service goes without that value and the log doesn't say so: set the variable in Auxin too.
  - They aren't loaded when the start command, or a script it runs, sets `NODE_OPTIONS` or `PYTHONPATH` itself, when Python is told to ignore its environment (`-I`, `-E`), or when the service runs in a container.
  - `opentelemetry-instrument uvicorn … --reload` sends no spans at all with `opentelemetry-instrumentation` before 0.63, with or without this.
- Links the spans prove (a parent span in one service, a child in another; a consumer linked to a producer) go to the project map as *Seen in OpenTelemetry spans*. Two services with a queue between them are linked to the queue, and to each other only if one also called the other. The databases, caches and queues in the spans go there too, with a link from each service that used one ([map.md](map.md), *What traces add*). The providers of the models they asked go there too, as outside APIs, when the SDK names one (Langfuse doesn't).
- A linked trace can link on to more: a request is followed through up to 8 queues in a row and 200 traces. When there are more, failed ones come first, then the nearest and earliest. When one worker reads messages from several requests at once, the other requests' traces are left out, also when they read its replies: what a service sends to one whose message it had read before counts as a reply, and isn't followed. If the times don't say which came first, the one that began with a call has asked. If that doesn't say it either, they stay together. This isn't always told apart for services that each live in one long trace: a request can lack work that it asked for when the service that did it had earlier asked another one with a part in the same request, and two requests can show as one when it reads a message while it still works on another, or when a request that reached it through another service later asks it directly.
- **What is kept:** spans stay in memory only, the latest 50,000 or 64 MB; the oldest trace goes first. A span keeps up to 128 attributes (first those the journey reads, and the answer before a long history) and 32 events, and each value is cut at 16 KB. Secrets are masked before that: what looks like one in a value (also in JSON inside a JSON text) or in the name of a span or event, and every attribute with a word such as `password`, `token`, `api_key`, `private_key`, `passphrase` or `cookie` in its name. Token counts (`gen_ai.usage.*`, `max_tokens` and the like) are shown, as long as there is no text among them. One thing is changed on the way in: a BullMQ job that failed gets the status *error* and its reason, because BullMQ says so only in an event of the span.
- The Langfuse SDKs send the same data to `/api/public/otel/v1/traces`, which the receiver takes under the same rules as `/v1/traces`.
- **Traces no flow started** (`src/traces/`): the *Traces* screen lists the 100 traces received last, newest first, whether they came from your own frontend, a scheduled job, a script or a flow. Work that a message led to is part of its sender's line, not a line of its own: the span count, the time until everything ended, and *Has errors* cover it too, even beyond 200 traces. While any of it is still open, the line says *Running* instead of the time. Opening a line shows its journey and all its spans, as under a request, and says so when there are more than it shows. No request says when such a trace is over, so it counts as *finished*, with the notes on where its trail ends, 11 s after its last span ended: SDKs hold spans for up to 5 s, and for the 6 s after that nothing new came. If something does, those 11 s start again. While a span is open, it isn't over. Without the start helper, Auxin knows of an open span only once something inside it has ended and names a parent that isn't there. A worker's own trace has its sender's part too. An open trace stays up to date when its line goes, because 100 newer ones came or because it became part of its sender's line, which is then marked as open. The line under the pointer, the focused one or the open one stays where it is while new ones come in, and the top of the list says how many did. Opening one moves the focus to its Close button, right before its steps; that and Escape take it back to the line. Auxin asks for the list only while the screen is open, and reads an open trace's spans again only when there is something new in them.
- **Which services send traces** is on the same screen, and one service's state is in its settings: *Receiving traces* (with when the last spans came), *Set up, nothing received yet*, *Sends traces somewhere else* (its `.env` names another address, or it uses its own Langfuse), *Turned off in Auxin*, or *No OpenTelemetry found*. Spans that came in count more than settings. The latest 10 names in spans that match no service here are listed below, because a service whose code sets its own `service.name` is otherwise hard to find. This is kept until Auxin quits, even after the spans themselves are gone, for the latest 1,000 names.
- Services without an SDK still show up through log lines (§5.1–5.4), marked approximate. Adding zero-code instrumentation (`NODE_OPTIONS=--require @opentelemetry/auto-instrumentations-node/register`, `opentelemetry-instrument python …`) is a change to the start command you make yourself. ES modules in Node also need `--experimental-loader=@opentelemetry/instrumentation/hook.mjs` in there, for which `@opentelemetry/instrumentation` has to be installed. Without it, a server on `node:http` sends nothing, and one on Express or Fastify leaves out what it does with libraries such as `ioredis`. Leave it out for CommonJS services: `tsx` then loses the spans of their libraries. That `register` file also handles SIGTERM: it sends the last spans but keeps the service running, so Stop and Restart take 5 s, until Auxin kills it. If the service's code doesn't exit on SIGTERM already, add `process.once("SIGTERM", () => setTimeout(process.exit, 1000));` to it. The second is for the last spans, which are lost when it exits at once.
- Not supported: OTLP over gRPC (4317), and services started by neither Auxin nor `auxin run` (Docker containers, say), unless they're already configured to export to Auxin's port.

#### What a queue needs to pass the trace on

Measured on 2026-12-23 with the real libraries and brokers, set up without code changes (`@opentelemetry/auto-instrumentations-node` 0.85.0 in Node, `opentelemetry-distro` 0.67b2 in Python). `fixtures/journey/capture.mjs` does it again; the recorded spans are in `src/flows/fixtures/queues`.

| Between two services | What the worker does joins the request | Tried with |
|---|---|---|
| RabbitMQ, Node | with nothing changed | `amqplib` 2.4.4 |
| Kafka, Node | with nothing changed, message by message or in batches | `kafkajs` 2.2.4 |
| Celery | with nothing changed, over Redis and over RabbitMQ | `celery` 5.7.0 |
| SQS, Python | with nothing changed, as long as `opentelemetry-instrumentation-boto3sqs` is installed. `opentelemetry-bootstrap -a install` does that | `boto3` 1.45.7 |
| SQS, Node | after 2 lines in the worker. Sending and receiving show without them | `@aws-sdk/client-sqs` 3.1196.0 |
| BullMQ | with its telemetry option on both the `Queue` and the `Worker`. With neither, a job shows only as a Redis command; with the first alone, as a message nobody was seen picking up | `bullmq` 6.9.1, `bullmq-otel` 2.0.1 |
| A Redis list | after a few lines on both sides, since nothing carries the trace. Also from one list to the next | `ioredis` 6.2.0, `redis` 8.2.1 (Python). Without the lines also `redis` 6.4.0 (Node) |

The broker for Kafka was Redpanda, and SQS was a local stand-in (goaws), not Amazon's. Not run: `@confluentinc/kafka-javascript`. Neither it nor the Node instrumentations mention each other, so its messages are not expected to show at all.

The Node services in `fixtures/journey` are CommonJS. Rewritten as ES modules and started with the loader hook (see above), they gave the same journeys and notes in all 14 cases. Without the hook none of them can be relied on, BullMQ included: the API sent nothing until a library loaded `http` with `require`, which here was its first SQS call. The requests after that one showed, some only in part. That was run by hand, on 2026-12-24; `capture.mjs` doesn't do it.

### 5.1 Tagging the request

Every request Auxin sends gets `X-Request-ID: aux-<8 hex>` and a W3C `traceparent` header. Many frameworks log or forward these: Express/Nest middleware, FastAPI/Starlette, Spring, Go chi, OpenTelemetry. Both can be turned off per flow (`trace.injectHeaders`) for services that reject unknown headers.

### 5.2 Collecting lines

Lines come from the existing in-memory buffers (`src/state/logs.ts`, 10,000 lines per service), for every flow service Auxin is running. The **window** runs from send time − 50 ms to response time + `graceMs` (default 1.5 s, which catches async work). For a polling step, the window covers all its tries.

Services not started from Auxin, including those started with `auxin run`, show "logs not available: start it from Auxin to trace it". Tailing external log files is out of scope (§11).

### 5.3 Matching

Each line in the window gets the best of three tiers:

| Tier | Match | Shown as |
|---|---|---|
| 1 | contains the request id or traceparent trace-id | **exact**, highlighted |
| 2 | contains a correlation value (see below) | **value**, highlighted |
| 3 | no match, but in the window and from a flow service | **nearby**, hidden behind "Show nearby lines (N)" |

Correlation values have no spaces in them and are taken from:
- the request URL's path and query, the request and response bodies if they are JSON, and every `extract` value: UUIDs, numbers, and ids that mix letters and digits, from 6 characters on,
- query parameters and JSON fields named `id`, `*Id`, `*_id`, `uuid` or `guid`: any value from 4 characters on, except a JSON number that is a service's port.

So plain words, status codes and years don't count, unless a field named like an id has them.

The trace footer lists what actually matched ("Matched by: x-request-id aux-7f3a91 · jobId 8f2c1e"), so you can see why each line is there.

Matching runs in TypeScript in the webview over the buffers it already holds. Cost: about 1–2 ms for ten services × 10k lines.

### 5.4 Hops

- **Hop order:** by the first tier-1 or tier-2 line from each service. The entry service (the URL's target) is always first.
- **Hop time:** the span from that service's first to last matched line. The entry service uses the HTTP response time instead. Spans are labelled "≈" in the tooltip, because log timestamps show when a line was printed, not when work started or ended.
- **Hop failed** when a matched line is error-level (`error|exception|traceback|fatal|panic`, or stderr containing one of those) or the service crashed during the window. Its own log says so: Auxin adds a line there when a process ends by itself with an error code or by a signal.
- The canvas shows the hops for the open request (others dimmed). It plays them in order, once per send: amber, then green or red. Spans that come later update a service in place, or play the one they add.
- **With spans**, the path comes from the request's journey (`src/flows/path.ts`), also for a request that got no answer:
  - The databases, caches, queues and outside APIs it used are on the canvas while that request is shown, next to the service that used them first, if the project map has them. They are never written to the flow file, and neither is where you move one.
  - A queue shows how long the message waited in it, anything else its longest step.
  - A failure shows where it happened. When a query fails, the database and its link are red; the service is red only if its own work failed too.
  - While Auxin is listening, whatever is still running stays amber: a queue whose message nobody has picked up, for example. The label at the top says where the request is (*now at emails*), or else where it was seen last (*last seen at worker*).

## 6. HTTP client

Requests are sent from **Rust**, not from the webview's `fetch`. That means:
- no CORS;
- `Origin`, `Cookie` and `Host` can be set (your PATCH sets `origin`);
- accurate timings;
- no browser connection limits.

**Command:** `step_exec({ kind: "http", …req }) → { kind: "http", …response }`, cancelled with `step_cancel(id)`. Every step kind goes through these two commands.

- **Library:** `reqwest` (rustls, gzip/brotli, HTTP/1.1 only) on the Tauri async runtime.
- **Request:**
  - method, url, headers, and a body as text, base64 or a file path (read by Rust)
  - `timeoutMs` (default 30 s)
  - `followRedirects` (default true, max 10)
  - `insecureTls` (default false; per-environment toggle for self-signed local certs)
  - `cookieJar` id (one jar per run, so login-then-call flows work)
- **Response:**
  - status, status text, headers (ordered, duplicates kept)
  - body as UTF-8 text when possible, else base64 with the content-type
  - size
  - timings: time to response headers ("first byte") and total. A DNS/connect/TLS breakdown would need a custom connector, so it's deferred.
- **Large bodies:** of a response over 10 MB, the UI shows the first 10 MB. *Show full response in Finder* (or the file manager of your system) shows the file that has all of it.
- **Cancel:** `step_cancel(id)` aborts an in-flight request; Stop cancels every request in flight, including all of a parallel block's. A cancel that arrives before its request reaches the backend is remembered, so the request is never sent (`steps.rs`, `INFLIGHT`).
- **Network rules:** the environment's `network` (§2.2) is sent with each request and enforced in Rust (`netpolicy.rs`).
- **Content types:** JSON shows indented and in colour (over 200,000 characters without colour), other text as it came, and images as pictures, except SVG, which is text. Of anything else, such as a PDF, only the type and size show. A button copies a text body.

**curl:**
- Import (`src/lib/curl.ts`) reads commands from a terminal, API docs and a browser's "Copy as cURL", also Chrome's for the Windows command line:
  - Options in every form: `-XPOST`, `-sSL`, `--request=POST`. An option that has no say in the request, such as `--retry 3` or `-o file`, is skipped with its value.
  - Quotes as in bash, also `$'…'` with its escapes. The command ends at a pipe, `;` or `&&`, and at `--next`.
  - `-G` puts the data into the URL's query, and `--data-urlencode` encodes it. Other data goes as a form when no header says what it is, except that JSON goes as JSON. As in curl, `-H 'Name:'` leaves a header out and `-H 'Name;'` sends it without a value.
  - The preview says what it couldn't take over: an option such as `-F` or `-T`, by its name, and a body, headers or cookies that are in a file (`-d @file`), which it doesn't read. A quote left open is closed at the end of its line, and the preview says that too, and when an `Authorization` header has no token.
- A pasted `localhost:<port>` URL is rewritten to `{{alias}}` (prototype behaviour). The credential in a pasted `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key` or `X-Auth-Token` header is moved to a secret of the environment (`{{token}}`, `{{cookie}}`, `{{apiKey}}`…, or `{{token2}}` when `token` is taken), so it never lands in git. The preview names each one.
- Other values that look like secrets by their name, in the URL, a JSON or form body or another header, stay where they are. The preview lists those names, never the values, and says that they will be in the flow file.
- While the environment's files can't be read (§2.2), a request with such a credential can't be added. If its secret file can't be written, the flow file still has only `{{token}}`, a message says what went wrong, and the value is kept until Auxin quits.
- Export: "Copy as curl" gives a command for bash that sends what Auxin sends, with variables resolved. On Windows, a note next to the buttons says that it's for bash, such as Git Bash.
- Secrets, and values extracted into token-like variables or under a secret's name, stay `{{name}}` in that command and in its preview, in form bodies too. "Copy with secrets" fills them in.

## 7. UI

The UI follows the approved prototype:
- n8n-style canvas: paper nodes, links labelled by source, pan/zoom/fit, resizable height, edge panel with Keep/Remove, + Services, → Direction, Auto-arrange.
- Linear-style request rows that open into an Insomnia-style request | response split.
- Response tabs: Trace (default) · Response · Headers.

Additions beyond the prototype:
- the sample pass/fail switch is removed;
- request rows can be reordered by drag;
- step names are editable inline;
- ⌘↵ sends the open request; ⌘⇧↵ runs the flow;
- a run history drawer shows past runs with diffs of status and time, and each request's journey.

### 7.1 From the terminal

`auxin flow run <name>` runs a flow in the open app. It is the same run as the button's: the app shows it, it is saved in run history, and only one run of a flow goes at a time. Stopping the command (Ctrl-C) stops the run, and Stop in the app ends the command.

- The flow files are read again first, so a flow that a script has just written runs as it is on disk. Edits in the app that aren't saved yet count too.
- Each request is printed as it ends, with the checks that failed. Of the values read, only status and time are shown, as in the run's record. After the run comes each request's journey, as far as its spans have arrived once the log lines are matched.
- `--wait` prints each journey when it has ended (§5.0). That is never before the run's last request is over, because that one may be what gives the work its time. From then on it takes 6 s of quiet, or 2 minutes when something is still going on. It then also judges the work behind the responses (`failedWork` in `src/flows/journey.ts`), and the run hasn't passed if a message a request led to was not handled well in the end:
  - Its last attempt counts, and each service that reads it, or each consumer group of one, answers for itself. An attempt is a step *picked up a message*. What went wrong inside one that ended well was dealt with, and errors in the services a request called are for the checks on its response.
  - Another attempt is the same message read again by the same service: delivered again, sent again under the same id (as Celery does, also to another queue), or by way of a retry queue, known by its name (`orders-retry-2` for `orders`). Any other message in the same queue is work of its own, also when the failed attempt sent it. So is reading from a queue for dead letters: that doesn't undo the failure.
  - A message still being handled when the wait is over is *unfinished*, which isn't a pass either. So is one that Celery is still to try again, by default after 3 minutes. One that nobody was seen picking up is no failure, because its reader may send no traces.
  - It knows only what the traces show. A worker whose spans don't say how its handling went, such as one that reads SQS in Node, can't fail a run. An attempt that comes after the wait has ended doesn't count: SQS hands a failed message out again after 30 s by default. The wait lasts at least as long as the flow's `graceMs`, so set that to more than the pause between attempts.
  - The last line names the request, the service and the step, and says that the responses were fine if they were. When there are several, they are listed above it. The error stays in the app, because it can hold values.
- `--env <name>` uses another environment without changing the one picked in the app.
- `--json` prints the run's record (§2.3) and nothing else. With `--wait`, and only if there is any, it has the failed work too: `failedWork: [{ step, service, text, state }]`, where `step` is the request and `state` is `failed` or `unfinished`. The record's own `status`, and that of the run in the app and its history, still go by the responses alone.
- What a saved run hides (§2.3) is hidden in the journeys and the failed work too.
- The exit code is 0 when the flow passed, 1 when it failed or was stopped, and 2 when it couldn't run: no such flow or environment, a variable without a value, a run under way, or Auxin closed. With `--wait` it is also 1 when work behind the responses failed or didn't finish, or when another workspace was opened before that was known. Without it a journey has no say, because a step that shows as failed may be tried again.

The app does the work in its window, also when nobody sees that. macOS would hold back a page's timers then, for 17 s after a short while and for minutes later on, and with them every start and wait. So `backgroundThrottling` in `tauri.conf.json` is off, which takes macOS 14. Timers in a hidden window still go once a second at most.

## 8. Code layout

- **Rust** (`src-tauri/src/`):
  - `http.rs`: `http_send`, `http_cancel`
  - `deps.rs`: static scan
  - `flows.rs`: read, write and watch `.auxin/`, gitignore upkeep
  - `conns.rs` (phase 4b): connection sampling
- **TS:**
  - `src/flows/model.ts`: types matching §2
  - `src/flows/vars.ts`: resolution, path syntax, checks
  - `src/flows/runner.ts`: run, poll, cancel
  - `src/flows/trace.ts`: matching and hops
  - `src/flows/journey.ts`, `JourneyView.tsx`: a request's spans as plain steps (§5.0)
  - `src/flows/ai.ts`, `AiDetail.tsx`: what AI SDKs say in spans, and how a step shows it (§5.0)
  - `src/flows/path.ts`: a request's way over the flow's map
  - `src/flows/*.tsx`: UI
- **Tests:**
  - Rust unit tests for `http_send` against a local test server, plus `deps` against fixture folders
  - Vitest (new dev dependency) for `vars`, `trace` and `curl`
  - one end-to-end run against the dev mock backend

## 9. Migration

On first launch of the new version, each existing flow (a launch set in `auxin.json`) becomes a group with the same name and services. A one-time notice says "Flows now chain HTTP requests; your old flows are now groups". The old flow runner and `FlowView` are removed.

## 10. Build phases (one commit each; I stop after each for you to review and commit)

1. **Client:**
   - `http_send`/`http_cancel` and flow files (read, write, watch)
   - single request rows with the request/response split
   - curl import/export, environments and secrets
   - migration of old flows
2. **Chains:** variables, extract, checks, poll, Run flow, cancel, run history.
3. **Tracing:** header injection, line matching, hops, Trace tab, canvas playback.
4. **Service map:**
   - canvas with saved layout
   - static direction detection and traffic edges
   - edge panel
   - 4b: connection sampling, if wanted.

## 11. Out of scope for v1

- gRPC, WebSockets, queues (Kafka/SQS)
- tailing log files of services Auxin didn't start
- scripting (pre-request JS)
- OpenAPI import
- parallel steps
- load testing

Each can come later without changing the file format; `version` is bumped if it ever must change.

## 12. Decisions (settled 2026-10-24)

1. **Secrets:** gitignored `.auxin/env/<name>.secret.json`, added to `.gitignore` automatically. No Keychain in v1.
2. **Trace headers:** `X-Request-ID` and `traceparent` are injected by default; this can be turned off per flow.
3. **Run history:** kept in the workspace, at `.auxin/runs/` (gitignored).
4. **Connection sampling:** included, as phase 4b.

## 13. As built: differences from the draft

- **Rust module names:** `workspace_files.rs` (not `flows.rs`), plus `deps.rs` and `conns.rs`.
- **JSON bodies with unquoted placeholders** (`{"n": {{count}}}`) are saved as `{"jsonText": "…"}` so they round-trip exactly.
- **Remembered ports:** Auxin remembers the last port each service announced, unless something else has that port (`lastPort` in its settings), so `{{service}}` still resolves while the service is stopped and nothing else says which port it uses (§4.1). Another command makes it forget that.
- **Default pass/fail:** a request with no checks passes when its status is below 400 (shown as an implicit "status < 400" check). A failed `extract` also fails the request, so later requests never run with a missing value.
- **Single Send:** single Send reuses values extracted by earlier single sends, as well as by runs, so requests can be tried one by one.
- **Excluded trace lines:** a log line tagged with a *different* `aux-…` request id is excluded from a trace, even if it shares a value (e.g. a job id) with this request.
- **Unmapped flows:** when a flow has no service map, every running service counts as "in the flow" for nearby lines.
- **Connection edges:** connection-sampled and traced directions are added unconfirmed (dashed) until kept. Statically detected ones are added confirmed, with their evidence.
- **Not done:**
  - the per-file mtime cache for the static scan (scans are fast without it);
  - Windows connection sampling (returns nothing for now);
  - in the response viewer: search, folding, saving a body to a file, and a preview of PDFs;
  - a DNS/connect/TLS timing breakdown.
