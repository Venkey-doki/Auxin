/**
 * Everything Auxin does, by area. Each area is a page; each group on it is a ticket.
 * `token` is what you'd see or type in the app (a label, a shortcut, a file), set in mono.
 * Keep this in step with the app: a feature removed there is removed here.
 */

export interface Feature {
  name: string;
  body: string;
  token?: string;
}

export interface FeatureGroup {
  title: string;
  items: Feature[];
}

export interface FeatureArea {
  slug: string;
  /** The page's short name, as in the tabs. */
  name: string;
  title: string;
  lede: string;
  /** Identity colour, shown only as a bar. */
  color: string;
  groups: FeatureGroup[];
}

export const AREAS: FeatureArea[] = [
  {
    slug: "run",
    name: "Run",
    title: "Run your whole stack",
    lede: "Open the folder that holds your repos. Auxin finds the services in it, starts them with one click, and prints every log where you can see it.",
    color: "#7aa2f7",
    groups: [
      {
        title: "Finding your services",
        items: [
          {
            name: "Reads the folder itself",
            body: "package.json scripts (npm, pnpm, yarn, bun), Python entry points such as main_local.py, uvicorn apps and Django, Makefile targets called dev, run, start, serve, up or local, Procfiles, go.mod, Cargo.toml, Maven, Gradle and compose files.",
            token: "Open folder…",
          },
          { name: "Suggests a start command", body: "Each service it finds gets a command to start with. You change it only where the guess is wrong." },
          {
            name: "Keeps your commands",
            body: "Commands you write are saved beside the ones it detected, so you can switch between them with a click.",
            token: "Your saved commands",
          },
          {
            name: "Finds virtualenvs",
            body: "Any folder with a pyvenv.cfg is used, whatever it's called, and can be turned off per service.",
            token: "py-env/",
          },
          {
            name: "Several workspaces",
            body: "Open more than one folder and switch between them from the top of the sidebar. Each keeps its own services, groups and flows.",
          },
          {
            name: "Add, rescan, hide",
            body: "Add a service folder it missed, pick up new repos, and hide the services you never run.",
            token: "Rescan folder",
          },
        ],
      },
      {
        title: "Running them",
        items: [
          { name: "One click", body: "Start or stop any service from its row or its ticket, and restart it from the ticket." },
          {
            name: "Your settings per service",
            body: "Start command, working folder, environment variables, the virtualenv switch, a name and a colour. Changes apply the next time it starts.",
          },
          { name: "Your shell's environment", body: "Commands run with your login shell's variables, so nvm, pyenv and the rest just work." },
          {
            name: "Ports found for you",
            body: "Taken from a service's settings or its log. Where the system can tell, Auxin also checks that the service itself is listening there, not another program.",
            token: "listening on :4000",
          },
          { name: "State on a stamp", body: "Starting, Running, Crashed, Exited or Stopped, shown by shape as well as colour." },
          {
            name: "No orphans",
            body: "Each service runs in its own process group. Stop ends the whole tree, politely and then by force after five seconds. Quitting Auxin stops every service and what it left running, by force after two and a half seconds. Only daemons and containers that detach go on.",
          },
        ],
      },
      {
        title: "Reading logs",
        items: [
          { name: "Live tail", body: "Follows the newest line; scroll up and a pill counts the new lines waiting below.", token: "12 new" },
          { name: "Filter and errors only", body: "Narrow a log to what you typed, or to error lines alone. Errors are highlighted either way." },
          { name: "Timestamps, wrap, colours", body: "Turn timestamps and line wrap on or off; ANSI colours print as the service meant them." },
          { name: "Type into a process", body: "Send input to a running service, for prompts and REPLs." },
          { name: "Kept in memory", body: "The last 10,000 lines of each service.", token: "10k lines" },
        ],
      },
      {
        title: "Groups and views",
        items: [
          { name: "Groups", body: "Save the services you run together, and start or stop them all with one button.", token: "Start all" },
          {
            name: "Start in order",
            body: "Give a group an order, and each service starts once those before it are ready. You see which ones it's waiting for, and why if one can't start.",
            token: "Starting 2 of 3: waiting for orders",
          },
          {
            name: "Ready when you say",
            body: "By default once its port is open, or after two seconds if no port is known. Or pick a port, a text in its log, a delay, or that it has finished.",
            token: "Ready when: log says listening",
          },
          {
            name: "Three layouts",
            body: "Columns and Grid give each service its own log; Merged prints them in one stream, tagged by colour.",
            token: "Columns · Grid · Merged",
          },
          { name: "Running now", body: "Only what's running at this moment, each as a ticket with its live log.", token: "⌘0" },
        ],
      },
      {
        title: "Getting around",
        items: [
          { name: "Jump to anything", body: "Any service, group or flow, by name. It also starts and stops services, and runs flows.", token: "⌘K" },
          { name: "Services by number", body: "Every service has a two-digit number; the first nine open with a key.", token: "⌘1 – ⌘9" },
          { name: "Sidebar", body: "Hide it when you need the room.", token: "⌘B" },
          { name: "Open in VS Code", body: "Jump from a service to its folder in VS Code, or show it in Finder." },
        ],
      },
      {
        title: "From the terminal",
        items: [
          {
            name: "The auxin command",
            body: "Comes with the app and controls it while it's open. Install it from ⌘K (Ctrl+K on Windows and Linux), or from the Auxin menu on macOS.",
            token: "Install command line tool",
          },
          {
            name: "Up and down",
            body: "Start a group in its order and wait until it's ready, or start and stop a single service.",
            token: "auxin up checkout · auxin down",
          },
          {
            name: "Status and logs",
            body: "What's running and on which port, as a table or as JSON, and the logs of a service, a group or everything.",
            token: "auxin status · auxin logs -f",
          },
          {
            name: "Run it in your own terminal",
            body: "Start a service there, and Auxin still shows it, as running outside Auxin, and gets its OpenTelemetry traces. Its log stays in your terminal.",
            token: "auxin run -- npm run dev",
          },
        ],
      },
    ],
  },
  {
    slug: "flows",
    name: "Flows",
    title: "Test requests across services",
    lede: "A flow is a chain of HTTP requests against your running services. Write it once, check every response, and run it again after each change.",
    color: "#c49bf2",
    groups: [
      {
        title: "Requests",
        items: [
          {
            name: "Paste a curl",
            body: "From your terminal, API docs or a browser's Copy as cURL. Auxin recognises the service a URL points at by its port, and puts tokens and cookies from its headers in your secrets.",
          },
          { name: "Names, not ports", body: "Write the service's name and Auxin fills in its address, in every environment.", token: "{{api-gateway}}/jobs" },
          { name: "Any body", body: "JSON, text, form fields or a file from the workspace, with headers of your own." },
          { name: "Copy as curl", body: "Any request, with its variables filled in, ready for a terminal. Secrets go in only if you ask." },
        ],
      },
      {
        title: "Chaining and checking",
        items: [
          { name: "Pass values along", body: "Take a value from one response and use it in the requests after it.", token: "body.jobId → {{jobId}}" },
          {
            name: "Checks",
            body: "On the status, the time, a header or any path in the body: equals, compares, contains, matches, exists, length.",
            token: "status == 202",
          },
          { name: "Poll", body: "Send again until a condition holds, for work that finishes in the background.", token: "until body.state == done" },
          { name: "Retry", body: "Re-send after errors and 5xx, or after any failure, up to five times with growing waits." },
          { name: "On failure", body: "Stop the flow at a failed request, or carry on to the rest." },
        ],
      },
      {
        title: "Shaping a flow",
        items: [
          { name: "If blocks", body: "Run one of two lanes of requests, depending on the previous response." },
          { name: "Parallel blocks", body: "Send several requests at the same time, up to four in flight." },
          {
            name: "Checked before it runs",
            body: "A request with no URL, a variable nothing provides in time, a service whose port isn't known yet: shown before anything is sent.",
          },
          { name: "Send, run, stop", body: "Send the open request, run the whole flow, or stop it halfway.", token: "⌘↵ · ⌘⇧↵" },
        ],
      },
      {
        title: "Environments and secrets",
        items: [
          {
            name: "Environments",
            body: "Variables and service addresses for local, staging or anything else. Run a flow once in another one without switching.",
          },
          { name: "Secrets", body: "Kept in a separate file Auxin adds to .gitignore, and hidden in everything it saves.", token: "*.secret.json" },
          {
            name: "Network rules",
            body: "Keep an environment off private addresses, or allow only the hosts you list. Cloud metadata addresses are always blocked.",
          },
        ],
      },
      {
        title: "History",
        items: [
          { name: "Every run saved", body: "The last 30 runs of each flow, with secrets and token-like fields hidden.", token: ".auxin/runs/" },
          {
            name: "The journey, too",
            body: "What each request led to is kept with the run, step by step in plain words, without prompts, answers or stored values.",
            token: "Journey · 12 steps",
          },
          { name: "Compared", body: "Each run is set against the one before it, request by request." },
          { name: "Replay", body: "Run a past run again exactly as it was sent, with today's environment." },
          { name: "Trends", body: "For each request: its response times over recent runs, the median, the 95th percentile and how often it failed." },
        ],
      },
      {
        title: "Files you can share",
        items: [
          { name: "Flows live in your repo", body: "One file per flow, ready to review and commit.", token: ".auxin/flows/*.flow.json" },
          { name: "Checked in your editor", body: "Auxin writes a schema into the project, so editors catch mistakes in a flow file offline." },
        ],
      },
      {
        title: "From the terminal",
        items: [
          {
            name: "Run a flow",
            body: "The same run as the button's, in the open app. It prints how each request went, then what each one led to.",
            token: "auxin flow run checkout",
          },
          {
            name: "Made for scripts",
            body: "Exits with 0 if the flow passed, 1 if it failed and 2 if it couldn't run. Pick an environment, wait for the work behind a queue and fail if it did, or print the run as JSON.",
            token: "--env staging · --wait · --json",
          },
        ],
      },
    ],
  },
  {
    slug: "trace",
    name: "Trace",
    title: "Follow one request through every service",
    lede: "Every request a flow sends is tagged, so Auxin can find it again in each service: in its log lines, or in its OpenTelemetry spans, which also tell what happened on the way.",
    color: "#e0b46c",
    groups: [
      {
        title: "From your logs",
        items: [
          {
            name: "Tagged requests",
            body: "Each request carries a request id and a trace header your services can pass on.",
            token: "X-Request-ID · traceparent",
          },
          { name: "Matched in every log", body: "Auxin finds those ids, and ids from the response such as a job id, in each service's log." },
          { name: "The path, in order", body: "Which services the request reached, how long each took, and the log lines that matched." },
          { name: "Honest timings", body: "Times read from log lines are approximate, and marked as such.", token: "≈50ms" },
        ],
      },
      {
        title: "From OpenTelemetry",
        items: [
          {
            name: "A receiver built in",
            body: "Nothing to install. It listens on your machine only, on port 4319 if another program has 4318.",
            token: "127.0.0.1:4318",
          },
          {
            name: "Wired up for you",
            body: "Services that use an OpenTelemetry SDK are pointed at it when Auxin starts them. Turn it on or off per service; OTEL variables you set yourself win.",
            token: "OTEL_EXPORTER_OTLP_ENDPOINT",
          },
          { name: "A waterfall of spans", body: "Every span of the request, nested under its parent on one time axis, failures marked." },
          { name: "Linked traces", body: "Work that started from a message the request caused follows under its own label." },
          { name: "Measured hops", body: "When spans arrive, their timings replace the ones read from logs." },
          { name: "Kept in memory", body: "Spans are never written to disk and are gone when you quit. Values that look like secrets are masked." },
        ],
      },
      {
        title: "The journey",
        items: [
          {
            name: "In plain words",
            body: "A line for each thing the request did: which service, what it did and how long it took. Open one for its spans and what the service logged meanwhile.",
            token: "stored user:42 in redis",
          },
          {
            name: "As it happens",
            body: "Steps show up as their spans arrive, even while a slow request is still waiting for its answer.",
            token: "Still running",
          },
          {
            name: "To the end of the work",
            body: "Auxin follows messages through queues to the workers that read them, until the work goes quiet. If nobody picks one up, it says so.",
            token: "nobody seen picking it up yet",
          },
          {
            name: "Live progress for Node and Python",
            body: "Turn it on for a service, and a step shows while it runs, not only once it's done. Auxin loads a small file of its own at start; your code isn't changed.",
            token: "Show steps while they run",
          },
          {
            name: "Where a trace stops",
            body: "Work picked up from a queue can lose its trace. Auxin points out where that happened and why, and shows the lines that continue it.",
          },
        ],
      },
      {
        title: "Agents and models",
        items: [
          {
            name: "Every step of an agent",
            body: "The models it asked, the tools it used and the calls those tools made, each under the step that led to it. Reads OpenTelemetry, Langfuse and OpenInference traces.",
            token: "used tool search_orders",
          },
          {
            name: "Tokens and cost",
            body: "In and out for each model call, added up for the agent and the whole request. Cost shows when the SDK reports it; Auxin doesn't guess.",
            token: "1,240 in · 310 out",
          },
          { name: "Prompts stay hidden", body: "The prompts and answers in a trace show only when you open them, and aren't saved." },
          {
            name: "Langfuse without a server",
            body: "A service that uses the Langfuse SDK but has no keys can send its traces straight to Auxin. Needs the Python SDK 3 or later, or @langfuse/otel for JavaScript.",
            token: "Receive Langfuse traces in Auxin",
          },
          {
            name: "Langfuse you already use",
            body: "Off until you turn it on for a service. Its requests to Langfuse then pass through Auxin unchanged, and Auxin shows the traces too. Needs the Python SDK 3 or later, or @langfuse/otel for JavaScript.",
            token: "Also show this service's Langfuse traces in Auxin",
          },
        ],
      },
      {
        title: "Every trace",
        items: [
          {
            name: "Not only flows",
            body: "The latest 100 traces, whatever started the work: your own frontend, a scheduled job, a script. Open one for its spans.",
            token: "Traces",
          },
          {
            name: "Which services send them",
            body: "For each service: receiving, set up but silent, turned off, sent somewhere else, or no OpenTelemetry found.",
            token: "Set up, nothing received yet",
          },
        ],
      },
      {
        title: "On the flow",
        items: [
          { name: "Hops light up", body: "The flow's map lights each service as the selected request reaches it, in order." },
          {
            name: "What it used, too",
            body: "With spans, the databases, caches, queues and model providers the request used join that map, and the label says where it is now.",
            token: "now at emails",
          },
        ],
      },
    ],
  },
  {
    slug: "map",
    name: "Map",
    title: "See who calls whom",
    lede: "The map draws your services and the databases, caches, queues and outside APIs they use, and says where it learned each link.",
    color: "#4fc8d8",
    groups: [
      {
        title: "Built from your project",
        items: [
          {
            name: "Config files",
            body: "docker-compose, .env files, Kubernetes manifests and other config: service addresses, database and cache URLs, broker lists.",
          },
          { name: "Source code, if you allow it", body: "Off until you turn it on.", token: "Read source code too" },
          { name: "What actually happened", body: "Calls seen in traces and, on macOS and Linux, live connections sampled while a flow runs." },
          {
            name: "Redis, databases, queues and models",
            body: "What a service used shows up from its spans, even if no file mentions it. Model providers do when the SDK names them.",
            token: "Seen in OpenTelemetry spans",
          },
        ],
      },
      {
        title: "Every link explained",
        items: [
          {
            name: "Where it was found",
            body: "Each link lists its evidence: the file and line, the trace, or the connection.",
            token: "api/.env:4  AUTH_URL=…",
          },
          { name: "Declared, inferred, observed", body: "How sure Auxin is, from what the files declare to what it watched happen." },
        ],
      },
      {
        title: "Yours to edit",
        items: [
          { name: "Keep or hide", body: "Keep a link even if the files stop mentioning it; hide one and scanning again won't bring it back." },
          { name: "Add your own", body: "Add a node nothing mentions, such as an outside API or a shared database, and links between nodes." },
          { name: "Shared through git", body: "Your edits are one file, so the whole team sees the same map.", token: ".auxin/topology.json" },
        ],
      },
      {
        title: "In every flow",
        items: [{ name: "The flow's own map", body: "Each flow shows the services it touches and the links between them, from the same project map." }],
      },
    ],
  },
];

export const featureCount = (a: FeatureArea) => a.groups.reduce((n, g) => n + g.items.length, 0);

/** True everywhere in the app. */
export const PROMISES: Feature[] = [
  {
    name: "No account, no cloud",
    body: "Auxin makes no network calls of its own, and everything it stores stays on your machine. If you switch it on for a service, that service's requests to its own Langfuse pass through Auxin.",
  },
  { name: "Your work is files", body: "Flows, environments and the map live in your repo, ready to commit and share.", token: ".auxin/" },
  { name: "Secrets stay out of git", body: "Auxin adds the files that hold them to .gitignore and hides them in saved runs." },
  {
    name: "Any language",
    body: "Node, Python, Go, Rust, Java or anything with a start command. Your services need no changes; those that use OpenTelemetry show more.",
  },
];

/** What it doesn't do, said plainly. */
export const NOT_YET: Feature[] = [
  { name: "Only HTTP in flows", body: "Flows send HTTP requests. There are no steps for message queues, databases or gRPC yet." },
  { name: "Traces over HTTP only", body: "The receiver doesn't take OpenTelemetry's gRPC, and services in containers aren't pointed at it for you." },
  {
    name: "The app has to be open",
    body: "The auxin command asks the running app to do the work, so it can't start services or run flows on a server or in CI.",
  },
  { name: "No automatic updates", body: "Download each new version from the releases page." },
  { name: "Not signed yet", body: "macOS and Windows ask once whether to open Auxin. The download page shows how." },
];
