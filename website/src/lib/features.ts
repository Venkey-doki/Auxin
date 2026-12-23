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
            body: "package.json scripts (npm, pnpm, yarn, bun), Python entry points such as main_local.py, uvicorn apps and Django, Makefile targets, Procfiles, go.mod, Cargo.toml, Maven, Gradle and docker-compose.",
            token: "Open folder…",
          },
          { name: "Suggests a start command", body: "Each service it finds gets a command to start with. You change it only where the guess is wrong." },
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
          { name: "One click", body: "Start, stop or restart any service from its row or its ticket." },
          {
            name: "Your settings per service",
            body: "Start command, working folder, environment variables, the virtualenv switch and a colour. Changes apply the next time it starts.",
          },
          { name: "Your shell's environment", body: "Commands run with your login shell's variables, so nvm, pyenv and the rest just work." },
          { name: "Ports found for you", body: "Auxin reads the port a service announces in its log and checks that it's open.", token: "listening on :4000" },
          { name: "State on a stamp", body: "Starting, Running, Crashed, Exited or Stopped, shown by shape as well as colour." },
          {
            name: "No orphans",
            body: "Each service runs in its own process group. Stop ends the whole tree, politely and then by force after five seconds, and quitting Auxin stops everything it started.",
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
          { name: "Groups", body: "Save the services you run together and start them all at once." },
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
          { name: "Jump to anything", body: "Any service, group or flow, by name.", token: "⌘K" },
          { name: "Services by number", body: "Every service has a two-digit number; the first nine open with a key.", token: "⌘1 – ⌘9" },
          { name: "Sidebar", body: "Hide it when you need the room.", token: "⌘B" },
          { name: "Open in your editor", body: "Jump from a service to its folder in your editor." },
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
          { name: "Paste a curl", body: "From your terminal, API docs or a browser's Copy as cURL. Auxin recognises the service a URL points at by its port." },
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
    ],
  },
  {
    slug: "trace",
    name: "Trace",
    title: "Follow one request through every service",
    lede: "Every request a flow sends is tagged, so Auxin can find it again in each service: in its log lines, or in its OpenTelemetry spans.",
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
          { name: "Honest timings", body: "Hops matched from log lines are approximate, drawn dashed, and say so." },
        ],
      },
      {
        title: "From OpenTelemetry",
        items: [
          { name: "A receiver built in", body: "Nothing to install. It listens on your machine only.", token: "127.0.0.1:4318" },
          {
            name: "Wired up for you",
            body: "Services Auxin starts are pointed at it. Turn it on or off per service; OTEL variables you set yourself win.",
            token: "OTEL_EXPORTER_OTLP_ENDPOINT",
          },
          { name: "A waterfall of spans", body: "Every span of the request, nested under its parent on one time axis, failures marked." },
          { name: "Linked traces", body: "Work that started from a message the request caused follows under its own label." },
          { name: "Measured hops", body: "When spans arrive, their timings replace the ones read from logs, drawn solid." },
        ],
      },
      {
        title: "On the flow",
        items: [{ name: "Hops light up", body: "The flow's map lights each service as the selected request reaches it, in order." }],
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
          { name: "What actually happened", body: "Calls seen in traces, and live connections sampled while a flow runs." },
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
  { name: "No account, no cloud", body: "Auxin makes no network calls of its own. Everything it stores stays on your machine." },
  { name: "Your work is files", body: "Flows, environments and the map live in your repo, ready to commit and share.", token: ".auxin/" },
  { name: "Secrets stay out of git", body: "Auxin adds the files that hold them to .gitignore and hides them in saved runs." },
  { name: "Any language", body: "Node, Python, Go, Rust, Java or anything with a start command. Your services need no changes." },
];

/** What it doesn't do, said plainly. */
export const NOT_YET: Feature[] = [
  { name: "Only HTTP in flows", body: "Flows send HTTP requests. There are no steps for message queues, databases or gRPC yet." },
  { name: "No automatic updates", body: "Download each new version from the releases page." },
  { name: "Not signed yet", body: "macOS and Windows ask once whether to open Auxin. The download page shows how." },
];
