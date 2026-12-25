# Auxin

A desktop app for running a stack of local microservices from one window, instead of one editor window per service.

- **Detects services**: open a folder and Auxin lists every service repo inside it, each with a Start button, also when the folder itself is a service or has a compose file for the databases. It reads `package.json` scripts (npm/pnpm/yarn/bun), Python entry points (`main_local.py`, `uvicorn` apps, Django), virtualenvs (any folder with `pyvenv.cfg`, e.g. a custom-named `py-env`), Makefile targets (`dev`, `run`, `start`, `serve`, `up` or `local`), Procfiles, Go, Rust, Maven/Gradle and compose files.
- **Custom commands**: each service can have its own start command, working folder, env vars and virtualenv toggle. The commands you write are kept beside the detected ones, so you can switch between them. Commands run in your login shell's environment, so `nvm`, `pyenv` and friends work.
- **Groups**: put services side by side (Columns or Grid, one log column per service) or in one colour-tagged Merged stream. Set a **Start order** and each service starts once those before it are ready: when its port is open, or by a rule you pick (a port, a text in its log, a delay, or that it has finished). **Start all** shows which services it's still waiting for, and says why when one can't start.
- **Flows**: chain HTTP requests across your running services and see how each one went (`.auxin/flows/*.flow.json`, shareable through git):
  - paste a curl or build a request; `{{service-name}}` resolves to the service's address, `{{token}}`-style secrets live in a git-ignored file;
  - extract values from a response (`body.jobId`) into later requests, add checks (`status == 202`), and poll until a condition holds;
  - every request is traced through your services' logs (Auxin adds `X-Request-ID` / `traceparent` and also matches ids like job ids), shown as a waterfall of hops plus the matching lines;
  - services that send OpenTelemetry spans show the request's journey as it happens, in plain words (*stored order:42 in redis*), through queues and workers until the work ends; where a trace stops, Auxin says why and how to continue it;
  - Node and Python services can also show steps while they run, with a switch per service;
  - AI agents, model calls and tools are steps of that journey, with their tokens and cost; prompts and answers show only when you open them and are never saved from a trace;
  - an n8n-style map of the flow's services, with links from the project map (docker-compose, .env, Kubernetes and config files, code when allowed, traces and, on macOS and Linux, live connections);
  - a project Map of every service and the databases, caches, queues and outside APIs they use (docs/map.md);
  - run history with each request's journey, comparisons against the previous run, trends and replay (`.auxin/runs/`, git-ignored).
- **Traces**: a built-in OpenTelemetry receiver on `127.0.0.1:4318`. Services with an OpenTelemetry SDK are pointed at it when Auxin starts them. The Traces screen lists the latest traces, also those no flow started, and says which services send them. A service that uses the Langfuse SDK has a switch for its traces, off by default: without Langfuse keys they go to Auxin, with no Langfuse server needed; with keys they still go to its Langfuse, and Auxin shows them too. This needs the Python SDK 3 or later, or `@langfuse/otel` for JavaScript.
- **Logs**: follow-tail with a "N new" jump pill, a filter, an errors-only toggle, timestamps, wrap, ANSI colours, and stdin input for the selected service.
- **No orphans**: every service runs in its own process group. Stop kills the whole tree (SIGTERM, or Ctrl-C on Windows, then SIGKILL after 5 s), and quitting Auxin stops everything, with SIGKILL after 2.5 s. That includes what a service left running when it ended by itself, but not what leaves the group on purpose: daemons, and containers started with `docker compose up -d`. On macOS and Linux, a plain `kill` and Ctrl-C in the terminal Auxin was started from stop everything too.

Shortcuts: `⌘K` jump to anything · `⌘1`–`⌘9` open service by its number · `⌘0` Running now · `⌘B` sidebar · in a flow, `⌘↵` sends the open request and `⌘⇧↵` runs the flow.

## Command line

The `auxin` command controls the running app from a terminal. Install it once: in the menu under **Auxin → Install command line tool** on macOS, or on any system by picking that in `⌘K` / `Ctrl+K`. It goes into `~/.local/bin`, and Auxin tells you if your `PATH` doesn't have that folder. To remove it, delete `~/.local/bin/auxin` (`auxin.cmd` on Windows).

```bash
auxin up checkout          # start a group in its order, or a single service
auxin status               # what's running, and on which port
auxin logs -f checkout     # follow the logs
auxin down                 # stop everything Auxin started
auxin run -- npm run dev   # run a service in this terminal; Auxin still gets its traces
auxin flow run checkout    # run a flow, and show each request and what it led to
```

The command works on the workspace that's open in Auxin. Only `auxin down` without a name reaches further: like **Stop all** in the sidebar, it stops what Auxin started in every workspace. `auxin status` has a line for services that run elsewhere.

`auxin up` returns once everything is ready. If a service can't start, or isn't ready within a minute, it exits with 1 and says why. Only if Auxin was just guessing the service's port, from its log or its last run, does the start go on; the service is then named with the reason and doesn't count as a failure.

`auxin flow run` exits with 0 if the flow passed, 1 if it failed and 2 if it couldn't be run, so scripts and coding agents can use it. `--env staging` picks an environment, `--wait` waits until the work the requests started has ended (in a queue's worker, say) and exits with 1 if that failed, and `--json` prints the run's record with secrets hidden. `auxin help` and `auxin up --help` explain the rest.

## Develop

Requirements: Rust (stable), Node 22.12 or newer, and on macOS the Xcode Command Line Tools. On Linux, a C compiler, `lsof` and the libraries Tauri builds against, on Debian and Ubuntu: `sudo apt install build-essential lsof libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`.

```bash
npm install
npm run tauri dev     # desktop app with hot reload
npm run dev           # UI only, in a browser, with a fake backend (src/dev/mockBackend.ts)
npm run build:app     # .app / .dmg, or .deb / .rpm, in src-tauri/target/release/bundle, with the command line tool in it
```

Checks, git hooks and the commit message format: see [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
AUXIN_SCAN_ROOT=~/code cargo test --manifest-path src-tauri/Cargo.toml scan_prints -- --nocapture --ignored   # print what the scanner detects
```

## Layout

- `src-tauri/src/scan.rs`: service detection and command suggestions
- `src-tauri/src/process.rs`: spawning, process groups (on Windows jobs, in `job.rs`), batched log streaming, login-shell env capture
- `src-tauri/src/lib.rs`: Tauri commands, config persistence (`~/Library/Application Support/io.github.venkey-doki.auxin/auxin.json`; copied once from the old `com.auxin.app` folder), shutdown on exit
- `src-tauri/helpers/`: the files loaded into Node and Python services that show their steps while they run (§5.0 of `docs/flows-spec.md`)
- `src-tauri/src/http.rs`: HTTP client for flows (reqwest; cancel, cookie jars, large bodies)
- `src-tauri/src/workspace_files.rs`: the workspace's `.auxin/` folder (atomic writes, watcher, `.gitignore` upkeep)
- `src-tauri/src/control.rs`: the local socket (a named pipe on Windows) that the `auxin` command talks to, and its protocol; `src/state/control.ts` carries the commands out
- `src-tauri/src/deps.rs`, `conns.rs`: call-direction detection (static scan; `lsof` connection sampling), and which ports a service listens on
- `src-tauri/src/otel.rs`, `langfuse_proxy.rs`: the trace receiver, and the pass-through to a service's own Langfuse
- `src-tauri/src/topology.rs`: what the Map finds in the project's files
- `src-tauri/src/install_cli.rs`: puts the `auxin` command into `~/.local/bin`
- `cli/`: the `auxin` command line tool, a thin client of the running app. `npm run build:app` builds it first (`scripts/build-cli.mjs`) and packages it as `auxin-cli`; everything else (`tauri dev`, the tests) works without it
- `src/state/store.ts`: app state, workspaces, groups
- `src/state/ports.ts`: which port a service is on, and when that makes it ready
- `src/flows/`: flows: model and file format, variables, checks/paths, runner, tracing, screens
- `src/map/`, `src/traces/`: the Map and Traces screens
- `src/state/logs.ts`: per-service ring buffers (10k lines each), kept outside React state
- `src/components/`: UI (Tailwind v4; design tokens live in `src/theme.css`)
- `website/`: the public website, a Vite app of its own (`npm run dev` there; the live demo in it needs `npm run build:demo` here first). `src/content/` has its texts: the docs, the examples and the developer's details. `src/lib/features.ts` lists what Auxin does, and `src/chart/` draws the river behind the pages

Tests: `npm test` (Vitest: curl import, variables, checks, tracing, the runner against a fake HTTP layer), `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=1` and `cargo test --manifest-path cli/Cargo.toml`.

Design context: `PRODUCT.md`, and the direction contract in `.impeccable/surfaces/`.
