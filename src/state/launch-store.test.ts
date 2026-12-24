// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ContainerFacts, Containers, LogEvent, StartSpec, StatusEvent } from "../lib/api";
import type { DetectedService, ReadyRule } from "../lib/types";

/** Stands in for the Rust side: which ports accept connections, what was started, and its events. */
const rust = vi.hoisted(() => ({
  /** Who has each open port: a service, or another program (""). */
  ports: new Map<number, string>(),
  /** The process of each service that runs. */
  pids: {} as Record<string, number>,
  /** Services whose own ports can't be told, like those that leave the work to Docker; true for all of them. */
  unseen: new Set<string>() as Set<string> | true,
  /** What Docker says about a compose project: its services, and what they publish. */
  containers: null as Record<string, [number, number][] | null> | null,
  /** Those of them that aren't up: finished with code 0, or only just started, crashing or failed. */
  notUp: {} as Record<string, "done" | "down">,
  /** What `docker ps` lists, and the port each container publishes (null on this machine's own network, 0 for none). */
  docker: [] as { name: string; id?: string; port: number | null; state?: "down" }[] | null,
  /** Whether Docker tells the project of a container, "shop" for "shop-db-1", as it does for all that Compose has made. */
  labels: false,
  /** The ports that containers are meant to publish, where that's not 5433 for a database and none for others. */
  wants: {} as Record<string, number[]>,
  /** The containers that have been removed. */
  gone: new Set<string>(),
  projectOf: (name: string): string | null => (rust.labels && /^(.+)-[a-z]+-\d+$/.exec(name)?.[1]) || null,
  started: [] as string[],
  stopped: [] as string[],
  config: "",
  detected: [] as unknown[],
  logs: (_lines: LogEvent[]) => undefined as void,
  status: (_ev: StatusEvent) => undefined as void,
  /** Runs before a start returns; a test can hold it up or make it fail. */
  onStart: async (_id: string) => undefined as void,
  /** How much later than the start's reply the "running" event arrives. */
  eventLag: 0,
  /** How long a service takes to shut down. Null if the test says when it's gone. */
  stopTakes: null as number | null,
}));

vi.mock("../lib/api", () => ({
  api: {
    otelStatus: vi.fn(async () => ({ port: null, fallback: false, error: null, spans: 0 })),
    loadConfig: vi.fn(async () => rust.config),
    saveConfig: vi.fn(async () => undefined),
    scanWorkspace: vi.fn(async () => rust.detected),
    running: vi.fn(async () => []),
    onLogs: vi.fn(async (cb: typeof rust.logs) => void (rust.logs = cb)),
    onStatus: vi.fn(async (cb: typeof rust.status) => void (rust.status = cb)),
    checkPort: vi.fn(async (port: number) => rust.ports.has(port)),
    listeningPorts: vi.fn(async (pids: number[]) => {
      const own = (id: string) => [...rust.ports].filter(([, holder]) => holder === id).map(([port]) => port);
      const seen = (id: string) => rust.unseen !== true && !rust.unseen.has(id);
      const asked = Object.entries(rust.pids).filter(([, pid]) => pids.includes(pid));
      return Object.fromEntries(asked.map(([id, pid]) => [pid, seen(id) ? own(id) : null]));
    }),
    openPorts: vi.fn(async () => [...rust.ports.keys()]),
    composeContainers: vi.fn(async () => {
      const all = Object.entries(rust.containers ?? {}).map(([name, ports]) => [name, { state: rust.notUp[name] ?? "up", ports }]);
      return rust.containers && Object.fromEntries(all);
    }),
    runningContainers: vi.fn(async (_docker: string[], _env: [string, string][]) => {
      const all = rust.docker?.map(({ name, id = "1f0c", port, state = "up" }) => [
        `${name} ${id}`,
        { state, ports: port === null ? null : port ? [[port, 5432]] : [], project: rust.projectOf(name) },
      ]);
      return all ? Object.fromEntries(all) : null;
    }),
    inspectContainer: vi.fn(async (_docker: string[], name: string, _env: [string, string][]) => {
      const wants = rust.wants[name] ?? (/-db-\d+$/.test(name) ? [5433] : []);
      // As Docker Desktop does for one that runs without its port.
      const slow = wants.length && rust.docker?.some((c) => c.name === name && c.port === 0);
      if (slow) await new Promise((done) => setTimeout(done, 3_000));
      return rust.docker && !rust.gone.has(name) ? { project: rust.projectOf(name), wants } : null;
    }),
    start: vi.fn(async ({ id }: StartSpec) => {
      await rust.onStart(id);
      rust.started.push(id);
      if (rust.eventLag) setTimeout(() => emit(id, "running"), rust.eventLag);
      else emit(id, "running");
      return 1;
    }),
    stop: vi.fn(async (id: string) => {
      // As in Rust: there is nothing to stop until the process exists.
      if (!rust.pids[id]) throw "not running";
      rust.stopped.push(id);
      emit(id, "stopping");
      const pid = rust.pids[id];
      if (rust.stopTakes != null) setTimeout(() => rust.pids[id] === pid && emit(id, "stopped"), rust.stopTakes);
    }),
  },
}));

import { api } from "../lib/api";
import { clearLogs, getLogs } from "./logs";
import {
  boot,
  cancelGroupStart,
  deleteGroup,
  endedOutside,
  forgetWorkspace,
  openWorkspace,
  resetOverride,
  restartService,
  selectServices,
  setOverride,
  startedOutside,
  startGroup,
  startService,
  stopAll,
  stopService,
  updateGroup,
  useStore,
} from "./store";

let lastPid = 100;
function emit(id: string, status: StatusEvent["status"], code: number | null = null) {
  if (status === "running") rust.pids[id] = ++lastPid;
  const pid = rust.pids[id];
  if (status !== "running" && status !== "stopping") {
    delete rust.pids[id];
    for (const [port, holder] of rust.ports) if (holder === id) rust.ports.delete(port);
  }
  rust.status({ id, status, pid, code, ts: Date.now() });
}
/** The service's own processes listen on these ports from now on. */
const opens = (id: string, ...ports: number[]) => ports.forEach((p) => rust.ports.set(p, id));
/** Something that isn't one of Auxin's services has these ports. */
const taken = (...ports: number[]) => ports.forEach((p) => rust.ports.set(p, ""));
const print = (id: string, text: string, ts = Date.now(), stream: LogEvent["stream"] = "stdout") => rust.logs([{ id, stream, text, ts }]);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const launch = () => useStore.getState().launches.g;
const toasts = () => useStore.getState().toasts.map((t) => [t.title, t.detail]);

const service = (id: string, extra: Partial<DetectedService> = {}): DetectedService => ({
  id,
  name: id,
  path: `/w/${id}`,
  kind: "node",
  framework: null,
  suggestions: [],
  defaultCommand: "npm start",
  venv: null,
  portHint: null,
  ...extra,
});

/** A group "g" of these services; each stage is started in turn when `stages` is given. */
async function setup(
  services: DetectedService[],
  opts: { stages?: string[][]; ready?: Record<string, ReadyRule>; env?: Record<string, [string, string][]>; lastPort?: Record<string, number> } = {},
) {
  const overrides = Object.fromEntries(services.map((s) => [s.id, { ready: opts.ready?.[s.id], env: opts.env?.[s.id], lastPort: opts.lastPort?.[s.id] }]));
  const groups = [{ id: "g", name: "Shop", serviceIds: services.map((s) => s.id), layout: "columns", stages: opts.stages }];
  const workspace = { id: "w", root: "/w", name: "w", overrides, manual: [], hidden: [], groups };
  rust.config = JSON.stringify({ version: 1, activeWorkspaceId: "w", workspaces: [workspace, { ...workspace, id: "other", root: "/other", groups: [] }] });
  rust.detected = services;
  await boot();
}

/** Starts the group and keeps its result, so a test can check whether it's settled. */
function start() {
  const run = { result: undefined as Awaited<ReturnType<typeof startGroup>> | undefined };
  void startGroup("g").then((r) => (run.result = r));
  return run;
}

/** A service whose usual port is taken starts a little later, in case that's still its own last run. */
async function begun(id: string, times = 1) {
  for (let i = 0; i < 60 && rust.started.filter((x) => x === id).length < times; i++) await pass(50);
  expect(rust.started.filter((x) => x === id)).toHaveLength(times);
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  rust.ports.clear();
  rust.pids = {};
  rust.unseen = new Set();
  rust.containers = null;
  rust.notUp = {};
  rust.docker = [];
  rust.labels = false;
  rust.wants = {};
  rust.gone.clear();
  rust.started = [];
  rust.stopped = [];
  rust.onStart = async () => undefined;
  rust.eventLag = 0;
  rust.stopTakes = null;
  vi.mocked(api.checkPort).mockClear();
  useStore.setState({ runtime: {}, toasts: [], detected: [], view: { type: "overview" } });
});

afterEach(async () => {
  stopAll();
  await pass(60_000);
  clearLogs(["db", "orders", "api", "web", "admin"]);
  vi.useRealTimers();
});

describe("ready: automatic", () => {
  it("waits for the announced port to accept connections, then starts the next stage", async () => {
    await setup([service("orders"), service("api")], { stages: [["orders"], ["api"]] });
    const run = start();
    await pass(100);
    print("orders", "Listening on http://localhost:4000");
    await pass(10_000);
    expect(rust.started).toEqual(["orders"]);
    expect(launch()).toEqual({ stage: 1, of: 2, waitingFor: ["orders"] });

    opens("orders", 4000);
    await pass(300);
    expect(rust.started).toEqual(["orders", "api"]);
    expect(launch()).toEqual({ stage: 2, of: 2, waitingFor: ["api"] });
    await pass(2_300);
    expect(run.result).toEqual({ status: "ready" });
    expect(launch()).toBeUndefined();
    expect(toasts()).toEqual([]);
  });

  it("doesn't take a debugger's port for the service's", async () => {
    await setup([service("orders", { portHint: 4000 })]);
    const run = start();
    await pass(100);
    opens("orders", 9229);
    print("orders", "Debugger listening on ws://127.0.0.1:9229/6c1f");
    await pass(3_000);
    expect(run.result).toBeUndefined();
    opens("orders", 4000);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("without a known port, waits until the service has stayed up for 2 s", async () => {
    await setup([service("worker")]);
    const run = start();
    await pass(1_700);
    expect(run.result).toBeUndefined();
    await pass(600);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("doesn't count the time before the process existed", async () => {
    // The first start of a session waits for the login shell's environment.
    rust.onStart = () => new Promise((r) => setTimeout(r, 5_000));
    rust.eventLag = 50;
    await setup([service("worker")]);
    const run = start();
    await pass(5_100);
    expect(run.result).toBeUndefined();
    await pass(2_200);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("takes a service that finished cleanly as done, unless it should have opened a port", async () => {
    await setup([service("build"), service("db", { portHint: 5432 })]);
    const run = start();
    await pass(100);
    emit("build", "exited", 0);
    emit("db", "exited", 0); // "docker compose up -d": the container carries on
    await pass(1_000);
    expect(launch().waitingFor).toEqual(["db"]);
    taken(5432);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("looks for the port the user set on the service, not the one in its .env", async () => {
    taken(3000); // the first service, which has the same .env
    await setup([service("a", { portHint: 3000 }), service("b", { portHint: 3000, defaultCommand: "serve --port 3002" })], { env: { a: [["PORT", "3001"]] } });
    const run = start();
    await pass(100);
    expect(rust.started).toEqual(["a", "b"]);
    opens("a", 3001);
    opens("b", 3002);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("doesn't take the port of something the service uses for its own", async () => {
    taken(5432, 6379);
    await setup([
      service("orders", { portHint: 3000, defaultCommand: "DB_PORT=5432 node server.js" }),
      service("api", { defaultCommand: "REDIS_PORT=6379 PORT=3001 node server.js" }),
    ]);
    const run = start();
    await pass(3_000);
    expect(rust.started).toEqual(["orders", "api"]);
    expect(launch().waitingFor).toEqual(["orders", "api"]);
    opens("orders", 3000);
    opens("api", 3001);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });
});

/** Every rule that goes by ports asks the system who listens where, so these are about what it answers. */
describe("ready: by the ports a service really listens on", () => {
  const twoStages = (web: Partial<DetectedService> = {}, opts: Parameters<typeof setup>[1] = {}) =>
    setup([service("web", web), service("api")], { stages: [["web"], ["api"]], ...opts });

  it("isn't fooled by the address of something it uses, printed before its own", async () => {
    // A config server: one of Auxin's own services, or something else.
    for (const byAuxin of [true, false]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await setup([service("db"), service("orders", { portHint: 8081 }), service("web")], { stages: [["db"], ["orders"], ["web"]] });
      const run = start();
      await pass(100);
      if (byAuxin) opens("db", 8888);
      else taken(8888);
      await begun("orders");
      print("orders", "Fetching config from server at : http://localhost:8888");
      await pass(5_000);
      expect(rust.started).toEqual(["db", "orders"]);
      expect(launch().waitingFor).toEqual(["orders"]);
      opens("orders", 8081);
      print("orders", "Tomcat started on port 8081 (http)");
      await pass(300);
      expect(rust.started).toEqual(["db", "orders", "web"]);
      expect(useStore.getState().runtime.orders.port).toBe(8081);
      await pass(2_300);
      expect(run.result).toEqual({ status: "ready" });
    }
  });

  it("a worker that only names what it uses is ready once it has stayed up", async () => {
    taken(7233);
    // Earlier versions remembered such a port as its own.
    for (const lastPort of [undefined, { web: 7233 }]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      await twoStages({}, { lastPort });
      start();
      await begun("web");
      await pass(1_000);
      print("web", "Worker started, polling localhost:7233");
      await pass(1_800);
      expect(rust.started).toEqual(["web"]);
      await pass(500);
      expect(rust.started).toEqual(["web", "api"]);
      expect(selectServices(useStore.getState())[0].portHint).toBeNull();
      stopAll();
      ["web", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("of two services that want the same port, only the one that gets it is ready", async () => {
    const both = [service("api", { portHint: 3000 }), service("web", { portHint: 3000 }), service("admin")];
    for (const stages of [undefined, [["api", "web"], ["admin"]]]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await setup(both, { stages });
      const run = start();
      await pass(100);
      expect([...rust.started].sort()).toEqual(stages ? ["api", "web"] : ["admin", "api", "web"]);
      opens("api", 3000); // without a word
      print("web", "Error: listen EADDRINUSE: address already in use :::3000"); // and nodemon stays up
      await pass(60_300);
      const why = "web didn't become ready in 60 s. Port 3000 is already in use by api.";
      expect(run.result).toEqual({ status: "failed", serviceId: "web", why, notStarted: stages ? ["admin"] : [] });
    }
  });

  it("says who has the port of a service that crashes or quits over it", async () => {
    const ends: [string, () => void, string][] = [
      ["crash", () => emit("web", "crashed", 1), "web crashed with exit code 1. Port 3000 is already in use by api"],
      ["quit", () => emit("web", "exited", 0), "web finished early. Port 3000 is already in use by api"],
    ];
    for (const [how, end, why] of ends) {
      useStore.setState({ runtime: {} });
      rust.ports.clear();
      await setup([service("api", { portHint: 3000 }), service("web", { portHint: 3000 })]);
      const run = start();
      await pass(100);
      opens("api", 3000);
      end();
      await pass(800);
      expect(run.result, how).toMatchObject({ serviceId: "web", why });
    }
  });

  it("doesn't blame a crash on something the service uses", async () => {
    taken(4001);
    await twoStages();
    const run = start();
    await pass(100);
    print("web", "Auth server: http://localhost:4001");
    await pass(100);
    emit("web", "crashed", 1);
    await pass(0);
    expect(run.result).toMatchObject({ why: "web crashed with exit code 1" });
  });

  it("a port the system refuses counts without knowing which", async () => {
    await twoStages();
    const run = start();
    await pass(100);
    print("web", "OSError: [Errno 48] Address already in use"); // and the reloader stays up
    await pass(60_300);
    expect(run.result).toMatchObject({ why: "web didn't become ready in 60 s. The port it wants is already in use by another program." });
  });

  it("does without a debugger whose port is taken", async () => {
    await twoStages();
    start();
    await pass(100);
    print("web", "Starting inspector on 127.0.0.1:9229 failed: address already in use");
    await pass(2_200);
    expect(rust.started).toEqual(["web", "api"]);
  });

  it("follows a server that moves to another port without a word, once it has stayed there", async () => {
    // Told to use 3000, or on it last time.
    for (const [web, opts] of [[{ portHint: 3000 }], [{}, { lastPort: { web: 3000 } }]] as [Partial<DetectedService>, object?][]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await twoStages(web, opts);
      start();
      await pass(500);
      taken(3000); // just before it got there
      await pass(3_000);
      opens("web", 9229, 3001);
      await pass(1_900);
      expect(rust.started).toEqual(["web"]);
      await pass(500);
      expect(rust.started).toEqual(["web", "api"]);
      await pass(100);
      expect(useStore.getState().runtime.web.port).toBe(3001);
      expect(selectServices(useStore.getState())[0].portHint).toBe(web.portHint ?? 3001);
      stopAll();
      ["web", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("doesn't take another port for its main one while that is still free, or when it has several", async () => {
    await twoStages({ portHint: 8081 });
    const free = start();
    await pass(100);
    opens("web", 9464); // metrics; the model behind 8081 is still loading
    await pass(60_300);
    expect(free.result).toMatchObject({ why: "web didn't become ready in 60 s. Waiting for port 8081. It listens on port 9464." });

    emit("web", "stopped");
    await twoStages({}, { lastPort: { web: 3000 } });
    rust.started = [];
    start();
    await pass(100);
    opens("web", 3001, 3002);
    await pass(59_000);
    expect(rust.started).toEqual(["web"]);
    // Port 3000 was only a guess, and it has been up all this time.
    await pass(1_300);
    expect(rust.started).toEqual(["web", "api"]);
  });

  it("one that announces another port than it was told to use is waited for a little longer, the first time", async () => {
    await twoStages({ portHint: 8081 });
    start();
    await pass(100);
    print("web", "Metrics server listening on :9090");
    opens("web", 9090); // and now its migrations run
    await pass(8_000);
    expect(rust.started).toEqual(["web"]);
    opens("web", 8081);
    await pass(300);
    expect(rust.started).toEqual(["web", "api"]);
    await pass(100);
    expect(useStore.getState().runtime.web.port).toBe(8081);

    // Vite doesn't care about PORT.
    stopAll();
    ["web", "api"].forEach((id) => emit(id, "stopped"));
    await twoStages({ portHint: 4000 });
    for (const wait of [10_500, 300]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      start();
      await pass(100);
      opens("web", 5173);
      print("web", "Local: http://localhost:5173/");
      await pass(wait);
      expect(rust.started, `${wait}`).toEqual(["web", "api"]);
      stopAll();
      ["web", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("a slow start doesn't have it taken for ready on its metrics port from then on", async () => {
    await twoStages({ portHint: 8081 });
    for (const slow of [13_000, 4_000, 4_000]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      start();
      await pass(100);
      opens("web", 9090);
      print("web", "Metrics server listening on :9090");
      await pass(slow - 100);
      if (slow < 10_000) expect(rust.started).toEqual(["web"]);
      opens("web", 8081);
      await pass(2_500);
      expect(rust.started).toEqual(["web", "api"]);
      expect(useStore.getState().runtime.web.port).toBe(8081);
      stopAll();
      ["web", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("one that was once remembered for its metrics port is taken for ready there only once more", async () => {
    await twoStages({ portHint: 4000 }, { lastPort: { web: 9090 } });
    for (const early of [true, false]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      start();
      await pass(100);
      opens("web", 9090); // without a word, then and later
      await pass(3_000);
      expect(rust.started).toEqual(early ? ["web", "api"] : ["web"]);
      opens("web", 4000);
      await pass(2_500);
      expect(rust.started).toEqual(["web", "api"]);
      expect(useStore.getState().runtime.web.port).toBe(4000);
      stopAll();
      ["web", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("a port rule is about that port only", async () => {
    await twoStages({}, { ready: { web: { kind: "port", port: 4000 } } });
    const run = start();
    await pass(100);
    opens("web", 4001);
    print("web", "Local: http://localhost:4001");
    taken(4000);
    await pass(30_000);
    expect(run.result).toBeUndefined();
    rust.ports.delete(4000);
    await pass(30_300);
    expect(run.result).toMatchObject({ why: "web didn't become ready in 60 s. Waiting for port 4000. It listens on port 4001." });
  });

  it("a server that is back where it was last time is ready at once, even without a word", async () => {
    await twoStages({}, { lastPort: { web: 5173 } });
    start();
    await pass(4_000);
    expect(rust.started).toEqual(["web"]);
    opens("web", 5173);
    await pass(300);
    expect(rust.started).toEqual(["web", "api"]);
  });

  it("one that isn't in the list yet isn't on its port yet, whoever is", async () => {
    await twoStages({ portHint: 3000 });
    start();
    await pass(100);
    delete rust.pids.web;
    taken(3000);
    await pass(3_000);
    expect(rust.started).toEqual(["web"]);
  });

  it("doesn't blame a crash on the port the service had itself a moment before", async () => {
    await twoStages({ portHint: 3000 });
    const run = start();
    await pass(200);
    vi.mocked(api.checkPort).mockImplementationOnce(async () => (await new Promise((r) => setTimeout(r, 20)), true)); // it was open when asked
    await pass(55);
    emit("web", "crashed", 1);
    await pass(300);
    expect(run.result).toMatchObject({ why: "web crashed with exit code 1" });
  });

  it("a restarted service still doesn't get another program's port", async () => {
    taken(3000);
    await twoStages({}, { lastPort: { web: 3000 } });
    start();
    await begun("web");
    void restartService("web");
    await pass(100);
    emit("web", "stopped");
    await pass(5_000);
    expect(rust.started).toEqual(["web", "web"]);
    opens("web", 3001);
    print("web", "Local: http://localhost:3001");
    await pass(300);
    expect(rust.started).toEqual(["web", "web", "api"]);
  });

  it("services that wait at the same time share a look instead of taking one each", async () => {
    const looks = async (services: number) => {
      const ids = ["a", "b", "c", "d", "e", "f"].slice(0, services);
      useStore.setState({ runtime: {} });
      await setup(ids.map((id, i) => service(id, { portHint: 3000 + i })));
      rust.onStart = (id) => new Promise((r) => setTimeout(r, 37 * ids.indexOf(id))); // out of step
      start();
      await pass(1_000);
      vi.mocked(api.listeningPorts).mockClear();
      await pass(5_000);
      cancelGroupStart("g");
      return vi.mocked(api.listeningPorts).mock.calls.length;
    };
    const listed = vi.mocked(api.listeningPorts).getMockImplementation()!;
    vi.mocked(api.listeningPorts).mockImplementation(async (pids) => (await new Promise((r) => setTimeout(r, 30)), listed(pids)));
    const alone = await looks(1);
    expect(alone).toBeGreaterThan(15); // about every 250 ms
    expect(await looks(6)).toBe(alone);
    vi.mocked(api.listeningPorts).mockImplementation(listed);
  });
});

/** Windows, no lsof, or a command like Gradle that leaves the work to a daemon. */
describe("ready: when it can't be told what a service listens on", () => {
  const cases: [string, () => void][] = [
    ["for this service", () => (rust.unseen = new Set(["web"]))],
    ["for any", () => (rust.unseen = true)],
    ["as the look fails", () => vi.mocked(api.listeningPorts).mockRejectedValue("no such command")],
  ];
  const listed = vi.mocked(api.listeningPorts).getMockImplementation()!;
  afterEach(() => void vi.mocked(api.listeningPorts).mockImplementation(listed));

  it.each(cases)("%s: its port being open has to do", async (_name, hide) => {
    await setup([service("web", { portHint: 3000 }), service("api")], { stages: [["web"], ["api"]] });
    hide();
    start();
    await pass(100);
    print("web", "Fetching config from server at : http://localhost:8888");
    taken(8888);
    await pass(3_000);
    expect(rust.started).toEqual(["web"]);
    opens("web", 3000);
    await pass(300);
    expect(rust.started).toEqual(["web", "api"]);
  });

  it.each(cases)("%s: else the one its log names, and not just the one it had last time", async (_name, hide) => {
    taken(3000);
    await setup([service("web"), service("api")], { stages: [["web"], ["api"]], lastPort: { web: 3000 } });
    hide();
    start();
    await begun("web");
    await pass(3_000);
    expect(rust.started).toEqual(["web"]);
    print("web", "Local: http://localhost:3001");
    await pass(3_000);
    expect(rust.started).toEqual(["web"]);
    opens("web", 3001);
    await pass(300);
    expect(rust.started).toEqual(["web", "api"]);
  });

  it.each(cases)("%s: a port that is taken before the start still keeps a service from starting", async (_name, hide) => {
    await setup([service("web", { portHint: 3000 })]);
    hide();
    await startService("web");
    emit("web", "stopped");
    taken(3000);
    const run = start();
    await pass(2_600);
    expect(run.result).toMatchObject({ why: "Port 3000 is already in use by another program" });
    expect(rust.started).toEqual(["web"]);
  });

  it.each(cases)("%s: a server that isn't where it was told to be is ready where it says it is", async (_name, hide) => {
    await setup([service("web", { portHint: 4000 }), service("api")], { stages: [["web"], ["api"]] });
    hide();
    start();
    await pass(100);
    opens("web", 5173);
    print("web", "Local: http://localhost:5173/");
    await pass(10_500);
    expect(rust.started).toEqual(["web", "api"]);
  });

  it("names the service whose log says it has the port", async () => {
    await setup([service("api"), service("web", { portHint: 3000 })], { stages: [["api"], ["web"]] });
    rust.unseen = true;
    const run = start();
    await pass(100);
    opens("api", 3000);
    print("api", "Listening on http://localhost:3000");
    await pass(3_000);
    expect(run.result).toMatchObject({ serviceId: "web", why: "Port 3000 is already in use by api" });
  });

  it("a port that another service is known to have doesn't count even then", async () => {
    await setup([service("api", { portHint: 3000 }), service("web", { portHint: 3000 })]);
    rust.unseen = new Set(["web"]);
    const run = start();
    await pass(100);
    opens("api", 3000);
    await pass(60_300);
    expect(run.result).toMatchObject({ serviceId: "web", why: "web didn't become ready in 60 s. Port 3000 is already in use by api." });
  });

  it.each(cases)("%s: a refused port doesn't rule out the others", async (_name, hide) => {
    const refused = (port: number) => `Error: listen EADDRINUSE: address already in use :::${port}`;
    const logs: [string, number | null, string[], number][] = [
      ["its metrics couldn't get theirs", 3000, [refused(9464), "Listening on http://localhost:3000"], 3000],
      ["the same, without a word about its own", 3000, [refused(9464)], 3000],
      ["the same, and Node prints the whole error", 3000, [`metrics failed ${refused(9464)}`, "  code: 'EADDRINUSE',", "  port: 9464"], 3000],
      ["the same, the code first", 3000, ["metrics: EADDRINUSE", refused(9464)], 3000],
      ["the same, and the error doesn't say which", 3000, ["OSError: [Errno 98] Address already in use", "Uvicorn running on http://0.0.0.0:3000"], 3000],
      ["it moved on", 3000, [refused(3000), "Listening on http://localhost:3001"], 3001],
      ["it moved on, and wasn't told where to be", null, [refused(3000), "Listening on http://localhost:3001"], 3001],
      ["it got the port after all", 3000, [refused(3000), "Listening on http://localhost:3000"], 3000],
    ];
    for (const [what, portHint, lines, port] of logs) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await setup([service("web", { portHint }), service("api")], { stages: [["web"], ["api"]] });
      hide();
      start();
      await pass(100);
      taken(9464);
      if (port === 3001) taken(3000);
      lines.forEach((line) => print("web", line));
      await pass(3_000);
      expect(rust.started, what).toEqual(["web"]);
      opens("web", port);
      await pass(300);
      expect(rust.started, what).toEqual(["web", "api"]);
      stopAll();
      ["web", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("nor does one that the system has refused it", async () => {
    await setup([service("web", { portHint: 3000 }), service("api")], { stages: [["web"], ["api"]] });
    rust.unseen = true;
    for (const lines of [
      ["Error: listen EADDRINUSE: address already in use :::3000"],
      ["OSError: [Errno 48] Address already in use"],
      ["Starting server on http://localhost:3000", "Error: listen EADDRINUSE: address already in use :::3000"],
      ["Error: listen EADDRINUSE: address already in use :::9464", "Error: listen EADDRINUSE: address already in use :::3000"],
    ]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      const run = start();
      await pass(50);
      lines.forEach((line) => print("web", line));
      taken(3000);
      await pass(60_300);
      expect(rust.started, lines[0]).toEqual(["web"]);
      expect(run.result, lines[0]).toMatchObject({ why: "web didn't become ready in 60 s. Port 3000 is already in use by another program." });
      emit("web", "stopped");
    }
  });
});

describe("the port shown for a running service", () => {
  const shown = (id: string) => useStore.getState().runtime[id].port;
  const remembered = (id: string) => useStore.getState().config.workspaces[0].overrides[id]?.lastPort;

  it("is the one it listens on, whatever its log names first", async () => {
    await setup([service("web"), service("orders")]);
    await startService("web");
    await startService("orders");
    taken(3000, 8888);
    opens("web", 3001);
    opens("orders", 8081, 9464);
    print("web", "Port 3000 is in use by process 4242, using available port 3001 instead.");
    print("orders", "Fetching config from server at : http://localhost:8888");
    await pass(100);
    expect([shown("web"), remembered("web")]).toEqual([3001, 3001]);
    expect(remembered("orders")).toBeUndefined(); // it could be either of two
    print("orders", "Tomcat started on port 8081 (http)");
    await pass(100);
    expect([shown("orders"), remembered("orders")]).toEqual([8081, 8081]);
  });

  it("is what the log says while the service isn't on it yet, or when it can't be told", async () => {
    await setup([service("web"), service("api")]);
    rust.unseen = new Set(["api"]);
    await startService("web");
    await startService("api");
    print("web", "Starting server on http://localhost:3000");
    print("api", "Listening on http://localhost:4000");
    await pass(100);
    expect([shown("web"), remembered("web")]).toEqual([3000, 3000]);
    expect([shown("api"), remembered("api")]).toEqual([4000, 4000]);
  });

  it("is the one it was told to use as soon as it's there, though its log only names the one for metrics", async () => {
    for (const unseen of [new Set<string>(), true] as const) {
      for (const [names, after] of [
        ["Metrics server listening on :9090", 2_000],
        ["Metrics on http://localhost:9090, server is starting", 13_000],
      ] as const) {
        useStore.setState({ runtime: {} });
        rust.ports.clear();
        await setup([service("web", { portHint: 8081 })]);
        rust.unseen = unseen;
        await startService("web");
        opens("web", 9090);
        print("web", names);
        await pass(after);
        opens("web", 8081); // without a word
        await pass(2_500);
        expect([shown("web"), remembered("web")]).toEqual([8081, 8081]);
        vi.mocked(api.listeningPorts).mockClear();
        await pass(60_000);
        expect(api.listeningPorts).not.toHaveBeenCalled();
        emit("web", "stopped");
      }
    }
  });

  it("isn't the one it was told to use when another service is there, told the same", async () => {
    for (const unseen of [new Set<string>(), true] as const) {
      for (const first of ["api", "web"]) {
        useStore.setState({ runtime: {} });
        rust.ports.clear();
        await setup([service("web", { portHint: 4000 }), service("api", { portHint: 4000 })]); // one .env for both
        rust.unseen = unseen;
        for (const id of first === "api" ? ["api", "web"] : ["web", "api"]) {
          await startService(id);
          opens(id, id === "api" ? 4000 : 5173);
          if (id === "web") print("web", "Local: http://localhost:5173/"); // the other says nothing
          await pass(5_000);
        }
        expect([shown("web"), remembered("web")], first).toEqual([5173, 5173]);
        ["web", "api"].forEach((id) => emit(id, "stopped"));
      }
    }
  });

  it("is the one it was told to use once it's there, also when another service is told the same", async () => {
    // Copies of one .env, and the worker listens on nothing. Where that can't be told, the log has to say who is there.
    for (const [unseen, lines] of [
      [new Set<string>(), []],
      [new Set<string>(), ["API listening on :8081"]],
      [true, ["API listening on :8081"]],
    ] as const) {
      useStore.setState({ runtime: {} });
      rust.ports.clear();
      const services = [service("web", { portHint: 8081 }), service("worker", { portHint: 8081 }), service("api")];
      await setup(services, { stages: [["web"], ["api"]] });
      updateGroup("g", { serviceIds: ["web", "api"] });
      rust.unseen = unseen === true || new Set(unseen);
      await startService("worker");
      for (let i = 0; i < 3; i++) {
        rust.started = [];
        start();
        await pass(100);
        opens("web", 9090);
        print("web", "Metrics server listening on :9090");
        await pass(2_900);
        expect(rust.started, `start ${i}`).toEqual(["web"]);
        opens("web", 8081);
        lines.forEach((line) => print("web", line));
        await pass(2_500);
        expect(rust.started, `start ${i}`).toEqual(["web", "api"]);
        expect([shown("web"), remembered("web")]).toEqual([8081, 8081]);
        stopAll(["web", "api"]);
        ["web", "api"].forEach((id) => emit(id, "stopped"));
      }
      emit("worker", "stopped");
    }
  });

  it("stays the one its log names if it never gets to the other, at the price of a look now and then", async () => {
    await setup([service("web", { portHint: 4000 })]);
    await startService("web");
    opens("web", 5173);
    print("web", "Local: http://localhost:5173/");
    await pass(100);
    expect(shown("web")).toBe(5173);
    await pass(3_600_000);
    expect(shown("web")).toBe(5173);
    expect(vi.mocked(api.listeningPorts).mock.calls.length).toBeLessThan(100);
    // Nor does it go on for a run that has ended.
    emit("web", "stopped");
    await startService("web");
    vi.mocked(api.listeningPorts).mockClear();
    await pass(3_600_000);
    expect(api.listeningPorts).not.toHaveBeenCalled();
  });

  it("doesn't ask again for every line that names the same port", async () => {
    await setup([service("web")]);
    await startService("web");
    opens("web", 3000);
    vi.mocked(api.listeningPorts).mockClear();
    for (let i = 0; i < 5; i++) {
      print("web", "server: GET http://localhost:3000/health");
      await pass(100);
    }
    expect(api.listeningPorts).toHaveBeenCalledTimes(1);
  });
});

describe("the port shown for a service that has ended", () => {
  const web = () => useStore.getState().runtime.web;

  beforeEach(async () => {
    // A look at the ports takes a moment.
    const listed = vi.mocked(api.listeningPorts).getMockImplementation()!;
    vi.mocked(api.listeningPorts).mockImplementation(async (pids) => {
      const seen = await listed(pids);
      await new Promise((r) => setTimeout(r, 60));
      return seen;
    });
    onTestFinished(() => void vi.mocked(api.listeningPorts).mockImplementation(listed));
    await setup([service("web", { portHint: 3000 })]);
  });

  it("is none, also when it ends while Auxin looks where it is", async () => {
    const ends: [string, () => void][] = [
      ["crashed", () => emit("web", "crashed", 1)],
      ["stopped", () => emit("web", "stopped")],
      ["exited", () => emit("web", "exited", 0)],
    ];
    for (const [status, end] of ends) {
      await startService("web");
      print("web", "Listening on http://localhost:3000"); // it's about to
      await pass(20);
      expect(web()).toMatchObject({ status: "running", port: 3000 });
      end();
      await pass(3_000);
      expect(web().status).toBe(status);
      expect(web().port, status).toBeUndefined();
    }
  });

  it("is none, also when that was outside Auxin", async () => {
    startedOutside("web", 7, "npm start");
    rust.pids.web = 7;
    opens("web", 3000);
    setOverride("web", { ready: { kind: "auto" } }); // has it looked at
    await pass(20);
    rust.ports.clear();
    endedOutside("web", 0);
    await pass(3_000);
    expect(web().status).toBe("exited");
    expect(web().port).toBeUndefined();
  });

  it("is none, also when its last lines come after the news of its end", async () => {
    await startService("web");
    await pass(10);
    const before = Date.now();
    emit("web", "crashed", 1);
    print("web", "Listening on http://localhost:3000", before);
    print("web", "Error: no database", before);
    await pass(3_000);
    expect(web()).toMatchObject({ status: "crashed", lastLine: "Error: no database" });
    expect(web().port).toBeUndefined();
  });

  it("isn't handed to its next run", async () => {
    await startService("web");
    print("web", "Listening on http://localhost:3000");
    await pass(20);
    emit("web", "crashed", 1);
    setOverride("web", { command: "serve --port 4000" });
    void startService("web");
    await pass(200);
    expect(web().status).toBe("running");
    expect(web().port).toBeUndefined();
  });

  it("is the one it left open, if it finished and what it started runs on", async () => {
    await startService("web");
    print("web", "Started in the background on http://localhost:3000");
    emit("web", "exited", 0);
    taken(3000);
    await pass(200);
    expect(web()).toMatchObject({ status: "exited", port: 3000 });
  });
});

describe("a service that logs its clients' ports, each one new", () => {
  const request = (id: string, i: number) => print(id, `INFO:     127.0.0.1:${50_000 + i} - "GET /ready HTTP/1.1" 200 OK`);
  const asked = () => [api.listeningPorts, api.checkPort, api.composeContainers].map((f) => vi.mocked(f).mock.calls.length);
  const forget = () => [api.listeningPorts, api.checkPort, api.composeContainers].forEach((f) => vi.mocked(f).mockClear());

  it("isn't looked at again once its own port is known", async () => {
    await setup([service("web", { portHint: 8000 }), service("api"), service("db", { defaultCommand: "docker compose up" })]);
    rust.unseen = new Set(["db"]);
    rust.containers = { db: [[5433, 5432]] };
    const own: [string, number][] = [
      ["web", 8000],
      ["api", 3000],
      ["db", 5432],
    ];
    for (const [id, port] of own) {
      await startService(id);
      if (id !== "db") opens(id, port);
      print(id, `Listening on http://localhost:${port}`);
      await pass(100);
      forget();
      for (let i = 0; i < 300; i++) request(id, i);
      await pass(1_000);
      expect(asked(), id).toEqual([0, 0, 0]);
    }
    expect(own.map(([id]) => useStore.getState().runtime[id].port)).toEqual([8000, 3000, 5433]);
  });

  it("is soon left alone if its own port never shows", async () => {
    await setup([service("web")]);
    await startService("web");
    forget();
    for (let i = 0; i < 300; i++) {
      request("web", i);
      await pass(100);
    }
    const [looks, checks] = asked();
    expect(looks).toBeLessThanOrEqual(10);
    expect(checks).toBeLessThanOrEqual(100);
  });

  it("still gets ready, and costs no more per look", async () => {
    await setup([service("web"), service("api")], { stages: [["web"], ["api"]] });
    start();
    await pass(100);
    opens("web", 3000); // without a word
    for (let i = 0; i < 50; i++) {
      request("web", i);
      await pass(100);
    }
    expect(rust.started).toEqual(["web", "api"]);

    emit("web", "stopped");
    await setup([service("web", { portHint: 4000 })]);
    start();
    await pass(100);
    for (let i = 0; i < 100; i++) request("web", i);
    await pass(1_000);
    forget();
    await pass(2_500);
    const [looks, checks] = asked();
    expect(looks).toBeLessThanOrEqual(11);
    expect(checks / looks).toBeLessThanOrEqual(12);
  });

  it("doesn't have to start its 10 s on another port again for each of them", async () => {
    await setup([service("web", { portHint: 4000 }), service("api")], { stages: [["web"], ["api"]] });
    start();
    await pass(100);
    opens("web", 5173);
    print("web", "Local: http://localhost:5173/");
    for (let i = 0; i < 4; i++) {
      await pass(2_400);
      request("web", i);
    }
    expect(rust.started).toEqual(["web"]);
    await pass(1_000);
    expect(rust.started).toEqual(["web", "api"]);
  });
});

describe("ready: a port that is only likely", () => {
  it("isn't waited for: DB_PORT= may be all there is", async () => {
    taken(5432);
    await setup([service("worker", { defaultCommand: "DB_PORT=5432 node worker.js" })]);
    const run = start();
    await pass(1_700);
    expect(run.result).toBeUndefined();
    await pass(600);
    expect(run.result).toEqual({ status: "ready" });
  });
});

describe("ready: containers", () => {
  const docker = (id: string, defaultCommand: string) => service(id, { kind: "docker", defaultCommand });

  it("docker run: goes by the published port, not the one inside the container", async () => {
    const commands: [string, number, number][] = [
      ["docker run --rm -p 127.0.0.1:4566:4566 localstack/localstack", 4566, 4566],
      ["docker run -p 5433:5432 postgres:16", 5433, 5432],
      ["docker run -e PORT=3000 --publish=127.0.0.1:8080:3000 shop/web", 8080, 3000],
      ["docker run -dp '[::1]:8081:80/tcp' nginx && docker logs -f web", 8081, 80],
      ["docker compose run -p 8082:80 web", 8082, 80],
      ["podman run -p 9090:9090 -p 5434:5432 postgres:16", 5434, 5432],
      ["docker run --network host postgres:16", 5432, 5432],
      ["docker run --rm -p 5433:5432 postgres 2>&1 | tee pg.log", 5433, 5432],
      ["docker compose run --rm -p 3001:3000 web npm start", 3001, 3000],
      ["docker run -p 3001:3000 node:24 sh -c 'npm ci && npm start'", 3001, 3000],
    ];
    for (const [command, outside, inside] of commands) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await setup([docker("db", command), service("api")], { stages: [["db"], ["api"]] });
      rust.unseen = new Set(["db"]);
      const run = start();
      await pass(100);
      print("db", `listening on IPv4 address "0.0.0.0", port ${inside}`);
      expect(useStore.getState().runtime.db.port, command).toBe(outside);
      if (inside !== outside) taken(inside); // a local server, the usual reason to publish elsewhere
      await pass(3_000);
      expect(rust.started, command).toEqual(["db"]);
      taken(outside);
      await pass(2_600);
      expect(run.result, command).toEqual({ status: "ready" });
    }
  });

  it("docker run: without a published port, staying up has to do", async () => {
    await setup([docker("worker", "docker run -p 5432 shop/worker"), service("api")], { stages: [["worker"], ["api"]] });
    start();
    await pass(100);
    print("worker", "listening on port 5432"); // can't be reached from here
    await pass(2_200);
    expect(rust.started).toEqual(["worker", "api"]);
    expect(useStore.getState().runtime.worker.port).toBeUndefined();
  });

  /** A group with a compose file that is started first, and what Docker says its containers publish. */
  async function compose(ready?: ReadyRule, command = "docker compose up") {
    await setup([docker("db", command), service("api")], { stages: [["db"], ["api"]], lastPort: { db: 5432 }, ready: ready && { db: ready } });
    rust.unseen = new Set(["db"]);
    rust.containers = {};
  }

  it("docker compose up: is ready once its containers run, whatever is on the port they have inside", async () => {
    taken(5432); // a local Postgres, the usual reason to publish the container's on 5433
    await compose();
    const run = start();
    await pass(100);
    print("db", 'db-1  | LOG:  listening on IPv4 address "0.0.0.0", port 5432');
    await pass(5_000);
    expect(rust.started).toEqual(["db"]);
    rust.containers = { worker: [], cache: [[6380, 6379]], db: [[5433, 5432]] };
    await pass(2_600);
    expect(rust.started).toEqual(["db", "api"]);
    expect(run.result).toEqual({ status: "ready" });
    expect(useStore.getState().runtime.db.port).toBe(5433);
    expect(vi.mocked(api.composeContainers).mock.lastCall).toEqual(["/w/db", ["docker", "compose"], [], []]);
  });

  it("docker compose up -d: is up while its containers are, however often it's started", async () => {
    await compose(undefined, "docker compose -f ../infra/dev.yml up -d");
    for (const running of [{}, { db: [[5433, 5432]] }] as (typeof rust.containers)[]) {
      rust.containers = running; // still up from an earlier session, the second time
      const run = start();
      await pass(500);
      emit("db", "exited", 0);
      await pass(500);
      expect(run.result).toBeUndefined();
      rust.containers = { db: [[5433, 5432]] };
      await pass(2_600);
      expect(run.result).toEqual({ status: "ready" });
      emit("api", "stopped");
    }
    expect(vi.mocked(api.composeContainers).mock.lastCall).toEqual(["/w/db", ["docker", "compose", "-f", "../infra/dev.yml"], [], []]);
  });

  it("docker compose up: with a port rule, its own containers have to publish that port", async () => {
    await compose({ kind: "port", port: 5432 });
    taken(5432);
    const blocked = start();
    await pass(2_600);
    expect(blocked.result).toMatchObject({ why: "Port 5432 is already in use by another program" });
    expect(rust.started).toEqual([]);

    rust.containers = { db: [[5432, 5432]] }; // left running from before Auxin was opened
    start();
    await pass(300);
    expect(rust.started).toEqual(["db", "api"]);
  });

  it("docker compose up: says when it's the containers that don't come up", async () => {
    await compose();
    const run = start();
    await pass(60_300);
    expect(run.result).toMatchObject({ why: "db didn't become ready in 60 s. Waiting for its containers." });
  });

  it("docker compose up: goes by the services that the command names, if it does", async () => {
    // What runs at first is there already, for another service that starts the same file.
    const cases: [string, string[], boolean][] = [
      ["docker compose up web", ["db"], false],
      ["docker compose --profile dev -f dev.yml up --scale web=2 -d web", ["db"], false],
      ["docker compose up web 2>&1 | tee web.log", ["db"], false],
      ["docker compose up -d web && docker compose logs -f web", ["db"], false],
      ["docker compose up -d db && docker compose up web", ["db"], false],
      ["docker compose up web proxy", ["db", "web"], false], // "proxy" may take a while to build
      ["docker compose up", ["db"], true],
      ["docker-compose start db", ["db"], true],
      ["docker compose up 2>&1 | tee all.log", ["db"], true],
      ["(docker compose up web)", ["db"], false],
      ["{ docker compose up web; }", ["db"], false],
      ["(docker compose up)", ["db"], true],
      ["docker compose up;", ["db"], true],
    ];
    for (const [command, running, enough] of cases) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      await compose(undefined, command);
      rust.containers = Object.fromEntries(running.map((name) => [name, []]));
      start();
      await pass(2_300);
      expect(rust.started, command).toEqual(enough ? ["db", "api"] : ["db"]);
      rust.containers = { ...rust.containers, web: [], proxy: [] };
      await pass(300);
      expect(rust.started, command).toEqual(["db", "api"]);
      stopAll();
      ["db", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("docker compose up: is asked about with the files it names, as a folder can have several", async () => {
    const services = [
      docker("db", "docker compose -f db.yml up"),
      docker("web", "DOCKER_HOST=tcp://10.0.0.5:2375 docker compose -f app.yml up"),
      service("api"),
    ];
    await setup(services, { stages: [["db"], ["web"], ["api"]], env: { web: [["TAG", "dev"]] } });
    const up: Record<string, Containers> = { "db.yml": { db: { state: "up", ports: [] } }, "app.yml": {} };
    const answer = vi.mocked(api.composeContainers).getMockImplementation()!;
    onTestFinished(() => void vi.mocked(api.composeContainers).mockImplementation(answer));
    vi.mocked(api.composeContainers).mockImplementation(async (_cwd, command) => up[command[3]]);
    start();
    await pass(5_000);
    expect(rust.started).toEqual(["db", "web"]);
    const env = [
      ["TAG", "dev"],
      ["DOCKER_HOST", "tcp://10.0.0.5:2375"],
    ];
    expect(vi.mocked(api.composeContainers).mock.lastCall).toEqual(["/w/web", ["docker", "compose", "-f", "app.yml"], [], env]);
    up["app.yml"] = { web: { state: "up", ports: [] } };
    await pass(300);
    expect(rust.started).toEqual(["db", "web", "api"]);
  });

  it("docker compose up: waits for all the services it names while they come up", async () => {
    await compose(undefined, "docker compose up web db");
    start();
    await pass(500);
    rust.containers = { db: [] };
    await pass(1_000);
    expect(rust.started).toEqual(["db"]);
    rust.containers = { db: [], web: [] };
    await pass(300);
    expect(rust.started).toEqual(["db", "api"]);
  });

  it("docker compose up: a job that has done its work doesn't hold up the service it was for", async () => {
    await compose(undefined, "docker compose up migrate web");
    rust.containers = { migrate: [] };
    rust.notUp = { migrate: "down" }; // "Up 1 second"
    start();
    await pass(3_000);
    expect(rust.started).toEqual(["db"]);
    rust.containers = { migrate: [], web: [] };
    rust.notUp = { migrate: "done" };
    await pass(2_600);
    expect(rust.started).toEqual(["db", "api"]);
  });

  it("docker compose up: a job is done once the command has finished, if Docker doesn't say that it failed", async () => {
    const cases: [string, Record<string, "up" | "done" | "down">, boolean][] = [
      ["docker compose up migrate", { migrate: "done" }, true],
      ["docker compose up migrate", { migrate: "done", db: "up" }, true],
      ["docker compose up -d web migrate; docker compose rm -f migrate", { web: "up" }, true],
      ["docker compose up -d migrate seed", { migrate: "done", seed: "done", old: "down" }, true],
      ["docker compose up", { migrate: "done" }, true],
      ["docker compose up migrate; docker compose rm -f migrate", { db: "up" }, true],
      ["docker compose up migrate; docker compose down", {}, true],
      // Compose itself doesn't mind: it finishes with code 0 all the same.
      ["docker compose up migrate", { migrate: "down" }, false],
      ["docker compose up migrate", { migrate: "down", db: "up" }, false],
      ["docker compose up -d web migrate", { migrate: "done", web: "down" }, false],
      ["docker compose up", { migrate: "down" }, false],
    ];
    for (const [command, containers, enough] of cases) {
      const what = `${command} ${JSON.stringify(containers)}`;
      useStore.setState({ runtime: {} });
      rust.started = [];
      await compose(undefined, command);
      rust.containers = Object.fromEntries(Object.keys(containers).map((name) => [name, []]));
      rust.notUp = Object.fromEntries(Object.entries(containers).filter(([, state]) => state !== "up")) as typeof rust.notUp;
      const run = start();
      await pass(5_000);
      expect(rust.started, what).toEqual(["db"]);
      emit("db", "exited", 0);
      await pass(2_600);
      expect(rust.started, what).toEqual(enough ? ["db", "api"] : ["db"]);
      await pass(60_000);
      if (!enough) expect(run.result, what).toMatchObject({ why: "db didn't become ready in 60 s. Waiting for its containers." });
      stopAll();
      emit("api", "stopped");
    }
  });

  it("docker compose up: one that has only just started, or keeps crashing, isn't up yet", async () => {
    for (const [ready, command] of [
      [undefined, "docker compose up web"],
      [undefined, "docker compose up web cache"], // the other one alone won't do
      [undefined, "docker compose up -d web"],
      [{ kind: "port", port: 8080 }, "docker compose up web"],
      [{ kind: "port", port: 8080 }, "docker compose up -d web"],
    ] as [ReadyRule | undefined, string][]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await compose(ready, command);
      const run = start();
      await pass(500);
      rust.containers = { web: [[8080, 80]], cache: [] };
      rust.notUp = { web: "down" };
      taken(8080);
      if (command.includes("-d")) emit("db", "exited", 0);
      await pass(5_000);
      expect(rust.started, command).toEqual(["db"]);
      if (command.endsWith("cache")) {
        rust.notUp = {};
        await pass(300);
        expect(rust.started, command).toEqual(["db", "api"]);
      } else {
        await pass(60_000);
        expect(run.result, command).toMatchObject({ why: "db didn't become ready in 60 s. Waiting for its containers." });
      }
      stopAll();
      ["db", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("docker compose up: shows the port a container publishes even when that has only just started", async () => {
    await compose();
    await startService("db");
    rust.containers = { db: [[5433, 5432]] };
    rust.notUp = { db: "down" };
    print("db", "db-1 | listening on port 5432");
    await pass(100);
    expect(useStore.getState().runtime.db.port).toBe(5433);
  });

  it("docker compose up: one on this machine's own network has the port it's meant to if that's open", async () => {
    await compose({ kind: "port", port: 5432 });
    start();
    await pass(100);
    rust.containers = { db: null };
    await pass(3_000);
    expect(rust.started).toEqual(["db"]);
    taken(5432);
    await pass(300);
    expect(rust.started).toEqual(["db", "api"]);
  });

  it("docker compose up: is named as the one that has a port its containers publish", async () => {
    const services = [docker("infra", "docker compose up -d cache"), docker("db", "docker compose up -d db"), service("web", { portHint: 3000 })];
    await setup(services, { stages: [["web"]] });
    rust.containers = { cache: [[6379, 6379]], db: [[3000, 5432]] };
    taken(3000);
    updateGroup("g", { serviceIds: ["web"] });
    const run = start();
    await pass(2_600);
    expect(run.result).toMatchObject({ why: "Port 3000 is already in use by db" });
  });

  it("compose: staying up has to do when Docker can't be asked", async () => {
    const commands = [
      "docker compose up",
      "podman compose up",
      "cd infra && docker compose up",
      "(cd infra && docker compose up)",
      "{ cd infra; docker compose up; }",
      // Only a shell knows what these come to.
      "docker compose -f $INFRA/compose.yml up",
      "docker compose -f ~/infra/compose.yml up",
      "docker compose -f ../My\\ Infra/compose.yml up",
      "DOCKER_HOST=$REMOTE docker compose up",
      "export COMPOSE_PROJECT_NAME=shop && docker compose up",
      "set -a; . ./dev.env; docker compose up",
      "source dev.env && docker compose up",
      'sh -c "source dev.env; docker compose up"',
      "if [ -f dev.env ]; then . ./dev.env; fi; docker compose up",
      'eval "$(direnv export bash)" && docker compose up',
      "unset DOCKER_HOST; docker compose up",
    ];
    for (const command of commands) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      await compose(undefined, command);
      rust.containers = command === "docker compose up" ? null : {};
      start();
      await pass(100);
      print("db", "db-1 | listening on port 5432"); // published as another one, for all we know
      await pass(1_600);
      expect(rust.started, command).toEqual(["db"]);
      await pass(500);
      expect(rust.started, command).toEqual(["db", "api"]);
      stopAll();
      emit("db", "stopped");
    }
  });

  /**
   * Runs a test for commands that may have been told to use another project than the one Compose is asked about. What it
   * says then is nothing, or what was left behind when that one was last used.
   */
  async function inAnotherProject(test: (begin: (ready?: ReadyRule) => Promise<ReturnType<typeof start>>, what: string) => Promise<void>) {
    const commands = [
      ["dotenv -e dev.env -- docker compose up", false],
      ["docker compose up", true], // its terminal may have a COMPOSE_PROJECT_NAME
    ] as const;
    for (const [command, outside] of commands) {
      for (const left of [undefined, "done", "down"] as const) {
        useStore.setState({ runtime: {}, toasts: [] });
        rust.started = [];
        rust.ports.clear();
        const begin = async (ready?: ReadyRule) => {
          await compose(ready, command);
          if (left) [rust.containers, rust.notUp] = [{ db: [] }, { db: left }];
          if (outside) startedOutside("db", (rust.pids.db = ++lastPid), command);
          return start();
        };
        await test(begin, `${command}, ${left}`);
        stopAll();
        ["db", "api"].forEach((id) => emit(id, "stopped"));
      }
    }
  }

  it("compose: isn't failed over what Compose says when it may have been told to use another project", async () => {
    await inAnotherProject(async (begin, what) => {
      const run = await begin();
      await pass(59_000);
      expect(rust.started, what).not.toContain("api");
      await pass(3_500);
      expect(run.result, what).toEqual({ status: "ready" });
      const doubt = "Waiting for its containers. It's still running, so the start went on after 60 s.";
      expect(toasts(), what).toEqual([["db may not be ready", doubt]]);
    });
  });

  it("compose: nor when the command has finished by then", async () => {
    await compose(undefined, "dotenv -- docker compose up -d");
    rust.containers = { db: [] };
    rust.notUp = { db: "down" };
    const run = start();
    await pass(100);
    emit("db", "exited", 0);
    await pass(63_000);
    expect(run.result).toEqual({ status: "ready" });
    const doubt = "Waiting for its containers. It finished without an error, so the start went on after 60 s.";
    expect(toasts()).toEqual([["db may not be ready", doubt]]);
  });

  /** A container has this port. */
  function published(name: string, port: number, id?: string) {
    taken(port);
    rust.docker!.push({ name, port, id });
  }
  /** Compose's own output about a container of the project. */
  const says = (name: string, word: string) => print("db", ` Container ${name}  ${word}`, Date.now(), "stderr");
  /** Compose has started its container, which gets this port. */
  function comesUp(name: string, port: number) {
    published(name, port);
    says(name, "Started");
  }
  const THEIRS = "Port 5433 is already in use by another program";
  const on5433: ReadyRule = { kind: "port", port: 5433 };
  /** Which project these use can't be told, or Compose doesn't answer. */
  const UNSURE = [
    "cd infra && docker compose up",
    "export COMPOSE_PROJECT_NAME=shop && docker compose up -d",
    "dotenv -- docker compose up",
    "docker compose -f $INFRA/dev.yml up",
    "docker compose up",
  ];
  /** Runs a test for each of these commands, from a clean slate. */
  async function each(commands: string[], test: (command: string) => Promise<void>) {
    for (const command of commands) {
      useStore.setState({ runtime: {}, toasts: [] });
      rust.started = [];
      rust.ports.clear();
      rust.docker = [];
      await compose(on5433, command);
      if (command === "docker compose up") rust.containers = null;
      await test(command);
      stopAll();
      ["db", "api"].forEach((id) => emit(id, "stopped"));
      await pass(300);
    }
  }

  it("compose: with a port rule, goes by the container on that port when it may have been told to use another project", async () => {
    await inAnotherProject(async (begin, what) => {
      rust.docker = [];
      const run = await begin(on5433);
      await pass(5_000);
      expect(rust.started, what).not.toContain("api");
      if (rust.started.includes("db")) comesUp("infra-db-1", 5433);
      else published("infra-db-1", 5433); // its output is in its own terminal
      await pass(300);
      expect(rust.started, what).toContain("api");
      await pass(2_300);
      expect(run.result, what).toEqual({ status: "ready" });
      expect(toasts(), what).toEqual([]);
    });
    // The user has said where it will be, so that is no guess.
    await inAnotherProject(async (begin, what) => {
      rust.docker = [];
      const run = await begin(on5433);
      await pass(60_300);
      expect(run.result, what).toMatchObject({ why: "db didn't become ready in 60 s. Waiting for port 5433." });
    });
  });

  it("compose: with a port rule, one that keeps crashing isn't up, though its port is open", async () => {
    await each(UNSURE, async (command) => {
      const run = start();
      await pass(100);
      taken(5433);
      says("infra-db-1", "Started");
      rust.docker = [{ name: "infra-db-1", port: 5433, state: "down" }];
      await pass(5_000);
      expect(rust.started, command).toEqual(["db"]);
      rust.docker = [{ name: "infra-db-1", port: 5433 }];
      await pass(2_600);
      expect(run.result, command).toEqual({ status: "ready" });
    });
  });

  it("compose: with a port rule, says so when it's the service's own container that never gets up", async () => {
    await each(UNSURE, async (command) => {
      const run = start();
      await pass(100);
      taken(5433);
      says("infra-db-1", "Started");
      rust.docker = [{ name: "infra-db-1", port: 5433, state: "down" }];
      await pass(60_300);
      expect(run.result, command).toMatchObject({ why: "db didn't become ready in 60 s. Waiting for its containers." });
    });
  });

  it("compose: with a port rule, a port that another program has is not ready, whatever the command", async () => {
    // Docker can publish a port that another program has on 127.0.0.1, and that one gets the requests.
    const cases: [string, () => void][] = [
      ["no container has it", () => (rust.docker = [{ name: "infra-db-1", port: 5432 }])],
      ["Docker doesn't run", () => (rust.docker = null)],
      ["it may be one on this machine's own network", () => (rust.docker = [{ name: "infra-db-1", port: null }])],
    ];
    for (const [what, act] of cases) {
      await each([...UNSURE, "podman compose up"], async (command) => {
        taken(5433);
        act();
        const run = start();
        await pass(2_600);
        expect(run.result, `${command}, ${what}`).toEqual({ status: "failed", serviceId: "db", why: THEIRS, notStarted: ["api"] });
        expect(rust.started, `${command}, ${what}`).toEqual([]);
      });
    }
  });

  it("compose: with a port rule, nor is one that another program takes after the start", async () => {
    await each(UNSURE, async (command) => {
      const run = start();
      await pass(3_000); // it's still building
      taken(5433);
      await pass(58_000);
      expect(run.result, command).toMatchObject({ why: `db didn't become ready in 60 s. ${THEIRS}.`, notStarted: ["api"] });
    });
  });

  it("compose: with a port rule, another project's container is not its own, however long Compose takes to fail over it", async () => {
    // It may first have to pull an image, or to run a job.
    const cases: [string, (name: string) => void][] = [
      ["pulling", (name) => published(name, 5433)],
      ["running a job", (name) => (published(name, 5433), says("infra-job-1", "Started"), says("infra-db-1", "Created"))],
      ["started together", (name) => (says("infra-db-1", "Created"), published(name, 5433))],
    ];
    const commands = [...UNSURE, "cd infra && docker compose up -d && docker compose logs -f"];
    for (const [what, act] of cases) {
      await each(commands, async (command) => {
        if (what !== "started together") published("old-db-1", 5433);
        const run = start();
        await pass(100);
        rust.docker = [];
        act("old-db-1");
        await pass(20_000);
        expect(rust.started, `${command}, ${what}`).toEqual(["db"]);
        says("infra-db-1", "Created"); // Compose gets this far before it fails over the port
        emit("db", "crashed", 1); // "Bind for 0.0.0.0:5433 failed: port is already allocated"
        await pass(300);
        const why = `db crashed with exit code 1. ${THEIRS}`;
        expect(run.result, `${command}, ${what}`).toEqual({ status: "failed", serviceId: "db", why, notStarted: ["api"] });
      });
    }
  });

  it("compose: with a port rule, nor is one that takes the port while Compose still pulls or builds", async () => {
    await each([...UNSURE, "cd infra && docker compose up -d", "export TAG=dev && docker compose up"], async (command) => {
      const run = start();
      await pass(100);
      print("db", " Image postgres:17 Pulling ", Date.now(), "stderr"); // it names no container until that's done
      await pass(3_000);
      published("orders-db-1", 5433);
      await pass(20_000);
      expect(rust.started, command).toEqual(["db"]);
      says("infra-db-1", "Created");
      emit("db", "crashed", 1);
      await pass(300);
      const why = `db crashed with exit code 1. ${THEIRS}`;
      expect(run.result, command).toEqual({ status: "failed", serviceId: "db", why, notStarted: ["api"] });
    });
  });

  it("compose: with a port rule, nor is one of the project that Compose knows, if another program has it use another", async () => {
    await each(["dotenv -e .env.test -- docker compose up -d", "dotenv -e .env.test -- docker compose up"], async (command) => {
      rust.containers = { db: [[5433, 5432]] }; // asked without the variables of .env.test
      published("shop-db-1", 5433);
      const first = start();
      await pass(20_000); // pulling
      expect(rust.started, command).toEqual(["db"]);
      says("shop-test-db-1", "Created");
      await pass(800);
      emit("db", "crashed", 1);
      await pass(300);
      const failed = { status: "failed", serviceId: "db", notStarted: ["api"] };
      expect(first.result, command).toEqual({ ...failed, why: `db crashed with exit code 1. ${THEIRS}` });

      // Now Docker starts its container without the port, and that is no error.
      const second = start();
      await pass(100);
      says("shop-test-db-1", "Started");
      emit("db", "exited", 0);
      await pass(1_000);
      expect(second.result, command).toEqual({ ...failed, why: `db finished early. ${THEIRS}` });
      start(); // nor is it up already
      await pass(100);
      expect(rust.started, command).toEqual(["db", "db", "db"]);
    });
  });

  it("compose: with a port rule, nor is it once the command has finished without an error", async () => {
    // Docker fails to start a container whose port is taken. The next time, it starts it without the port.
    await each(UNSURE, async (command) => {
      published("old-db-1", 5433);
      const run = start();
      await pass(100);
      says("infra-db-1", "Starting");
      emit("db", "exited", 0);
      await pass(100);
      says("infra-db-1", "Started"); // the last lines come late
      await pass(700);
      expect(run.result, command).toMatchObject({ why: `db finished early. ${THEIRS}`, notStarted: ["api"] });
    });
  });

  it("compose: with a port rule, nor is one that took the port after the service's own had gone", async () => {
    const own = "infra-db-1";
    const failed = "db crashed with exit code 1";
    const others: [string, string, string][] = [
      ["old-db-1", "77aa", `${failed}. ${THEIRS}`],
      [own, "77aa", failed], // from a folder with the same name in another workspace: for Compose that's the same project
    ];
    for (const [name, id, why] of others) {
      await each(["cd infra && docker compose up -d", "export TAG=dev && docker compose up -d", "dotenv -- docker compose up -d"], async (command) => {
        const first = start();
        await pass(500);
        published(own, 5433);
        says(own, "Started");
        emit("db", "exited", 0);
        await pass(3_000);
        expect(first.result, command).toEqual({ status: "ready" });
        emit("api", "stopped");
        rust.docker = [];
        published(name, 5433, id);
        const again = start();
        await pass(5_000);
        expect(rust.started, command).toEqual(["db", "api", "db"]);
        says(own, "Created");
        emit("db", "crashed", 1);
        await pass(300);
        expect(again.result, command).toMatchObject({ why, notStarted: ["api"] });
      });
    }
  });

  it("compose: with a port rule, nor is one that took it after a run whose log named it", async () => {
    await each(["cd infra && docker compose up"], async () => {
      await startService("db");
      print("db", "db-1  | listening on port 5432");
      emit("db", "exited", 0); // "docker compose stop", in a terminal
      published("old-db-1", 5433);
      start();
      await pass(20_000);
      expect(rust.started).toEqual(["db", "db"]);
    });
  });

  it("compose: with a port rule, nor is one that was there when it was started outside Auxin, unless Compose knows it", async () => {
    await each(["cd infra && docker compose up", "dotenv -- docker compose up", "docker compose up"], async (command) => {
      published("old-db-1", 5433);
      startedOutside("db", (rust.pids.db = ++lastPid), command);
      start();
      await pass(20_000);
      expect(rust.started, command).toEqual([]);
      rust.containers = { db: [[5433, 5432]] };
      await pass(300);
      expect(rust.started, command).toEqual(command === "docker compose up" ? ["api"] : []);
    });
  });

  it("compose: with a port rule, nobody is blamed for having the port when it fails before Compose says whose that is", async () => {
    const cases: [string, () => void][] = [
      ["can't pull", () => print("db", "Error response from daemon: failed to resolve reference", Date.now(), "stderr")],
      // The one that has the port, which is left as it was
      ["can't replace its container", () => (says("infra-cache-1", "Running"), says("infra-db-1", "Recreate"))],
    ];
    for (const [what, act] of cases) {
      await each([...UNSURE, "dotenv -- docker compose up -d", "cd infra && docker compose up -d"], async (command) => {
        published("infra-db-1", 5433); // since yesterday
        const run = start();
        await pass(1_000);
        act();
        emit("db", "crashed", 1);
        await pass(300);
        const why = "db crashed with exit code 1";
        expect(run.result, `${command}, ${what}`).toEqual({ status: "failed", serviceId: "db", why, notStarted: ["api"] });
        expect(toasts(), `${command}, ${what}`).toContainEqual(["Couldn't start all of Shop", `${why}. Not started: api`]);
      });
    }
  });

  it("compose: with a port rule, nor when it fails after what may be its own container has come up", async () => {
    const cases: [string[], typeof rust.docker][] = [
      [["cd infra && docker compose --progress quiet up -d"], [{ name: "infra-db-1", port: 5433 }]],
      [["podman compose up -d"], []],
      [UNSURE, null],
    ];
    for (const [commands, docker] of cases) {
      await each(commands, async (command) => {
        rust.docker = docker && [];
        const run = start();
        await pass(3_000);
        taken(5433);
        rust.docker = docker;
        emit("db", "crashed", 1);
        await pass(300);
        expect(run.result, command).toMatchObject({ why: "db crashed with exit code 1", notStarted: ["api"] });
      });
    }
  });

  /** What Docker says when it can't give a container its port. It's the last thing before Compose fails. */
  const refuses = (container: string) => {
    rust.wants[container] = [5433];
    print("db", `Error response from daemon: … on endpoint ${container} (2ea5): Bind for 0.0.0.0:5433 failed: port is already allocated`, Date.now(), "stderr");
  };

  it("compose: with a port rule, says who has the port when the service's own container was only stopped", async () => {
    const commands = [
      "cd infra && docker compose up -d",
      "cd infra && docker compose up",
      "dotenv -- docker compose up -d",
      "export TAG=dev && docker compose up -d",
    ];
    for (const by of ["another program", "shop"]) {
      for (const command of commands) {
        useStore.setState({ runtime: {}, toasts: [] });
        rust.ports.clear();
        rust.docker = [];
        const services = [docker("db", command), docker("shop", by === "shop" ? "docker compose up -d" : "npm start"), service("api")];
        await setup(services, { stages: [["db"], ["api"]], ready: { db: on5433 } });
        updateGroup("g", { serviceIds: ["db", "api"] });
        rust.unseen = new Set(["db"]);
        rust.containers = { postgres: [[5433, 5432]] }; // what Compose says of the service "shop"
        published("shop-postgres-1", 5433);
        const run = start();
        await pass(1_000);
        says("infra-db-1", "Starting"); // it doesn't have to be created
        refuses("infra-db-1");
        emit("db", "crashed", 1);
        await pass(300);
        const why = `db crashed with exit code 1. Port 5433 is already in use by ${by}`;
        expect(run.result, command).toEqual({ status: "failed", serviceId: "db", why, notStarted: ["api"] });
        stopAll();
      }
    }
  });

  it("compose: with a port rule, isn't misled by another container whose name is nearly its own", async () => {
    for (const other of ["infra", "infra-db", "infra-db-1-old"]) {
      await each([...UNSURE, "cd infra && docker compose up -d"], async (command) => {
        published(other, 5433); // docker run --name infra -p 5433:5432 postgres
        const failed = start();
        await pass(1_000);
        ["Creating", "Created", "Starting"].forEach((word) => says("infra-db-1", word));
        refuses("infra-db-1");
        emit("db", "crashed", 1);
        await pass(300);
        expect(failed.result, `${command}, ${other}`).toMatchObject({ why: `db crashed with exit code 1. ${THEIRS}` });

        // Now Docker starts it without the port.
        const early = start();
        await pass(1_000);
        ["Starting", "Started"].forEach((word) => says("infra-db-1", word));
        emit("db", "exited", 0);
        await pass(1_000);
        expect(early.result, `${command}, ${other}`).toMatchObject({ why: `db finished early. ${THEIRS}` });
      });
    }
  });

  it("compose: with a port rule, nobody is blamed when it fails before Compose has got to all of its containers", async () => {
    const two = "cd infra && docker compose up -d cache && docker compose up -d db";
    const elsewhere = "cd infra && docker compose up -d && cd ../db && docker compose up -d";
    // What the first one says. The second can't pull its image, and then names none.
    const first: string[][] = [["cache-1 Running"], ["cache-1 Created", "cache-1 Starting", "cache-1 Started"]];
    // The database comes after what it depends on, and one of those can't be replaced.
    const one: string[][] = [
      ["job-1 Running", "cache-1 Recreate"],
      ["job-1 Recreate", "job-1 Recreated", "cache-1 Recreate"],
      ["job-1 Creating", "job-1 Created", "cache-1 Creating"],
    ];
    const cases: [string[], string[][]][] = [
      [[two, elsewhere], first],
      [[...UNSURE, "cd infra && docker compose up -d"], one],
    ];
    for (const [commands, outputs] of cases) {
      for (const output of outputs) {
        await each(commands, async (command) => {
          published("infra-db-1", 5433); // since yesterday
          const run = start();
          await pass(1_000);
          output.map((said) => said.split(" ")).forEach(([name, word]) => says(`infra-${name}`, word));
          print("db", "Error response from daemon: No such image: postgres:99", Date.now(), "stderr");
          emit("db", "crashed", 1);
          await pass(300);
          expect(run.result, `${command}, ${output}`).toMatchObject({ why: "db crashed with exit code 1", notStarted: ["api"] });
        });
      }
    }
  });

  it("compose: with a port rule, of two compose commands the first can't say whose the port is, but Docker can", async () => {
    const two = "cd infra && docker compose up -d cache && docker compose up -d db";
    await each([two], async () => {
      published("old-db-1", 5433);
      const failed = start();
      await pass(1_000);
      says("infra-cache-1", "Running");
      says("infra-db-1", "Starting");
      refuses("infra-db-1");
      emit("db", "crashed", 1);
      await pass(300);
      expect(failed.result).toMatchObject({ why: `db crashed with exit code 1. ${THEIRS}` });

      const early = start(); // without the port
      await pass(1_000);
      says("infra-cache-1", "Running");
      says("infra-db-1", "Started");
      emit("db", "exited", 0); // so both went well, and named all they have
      await pass(1_000);
      expect(early.result).toMatchObject({ why: `db finished early. ${THEIRS}` });
    });
    const unclear = "db didn't become ready in 60 s. Port 5433 is open, but Auxin couldn't tell whether this service has it.";
    const cases: [string, boolean][] = [
      [two, false], // it still pulls
      ["cd infra; docker compose up -d db; docker compose up -d cache", true], // the first may have failed
      ["cd infra && docker compose up -d db || docker compose up -d cache", true],
    ];
    for (const [command, finishes] of cases) {
      await each([command], async () => {
        published("infra-db-1", 5433); // since yesterday
        const run = start();
        await pass(1_000);
        says("infra-cache-1", "Running");
        if (finishes) emit("db", "exited", 0);
        await pass(60_300);
        expect(run.result, command).toMatchObject({ why: expect.stringContaining(unclear) });
      });
    }
  });

  const UNCLEAR =
    "db didn't become ready in 60 s. Port 5433 is open, but Auxin couldn't tell whether this service has it. " +
    'If its command hides Compose\'s output, use a delay: Ready when "time is up".';

  it("compose: with a port rule, nobody is blamed while the containers named may be another command's", async () => {
    // "run" names what its service depends on and the container for the job, but not the database that runs.
    const commands = [
      "cd infra && docker compose run --rm migrate && docker compose up -d",
      "cd infra && docker compose run --rm migrate && docker compose up",
      "cd infra && docker compose restart cache && docker compose up -d",
      "make migrate && cd infra && docker compose up -d",
      "cd infra; docker compose up -d; docker compose run --rm migrate", // the first may have failed
    ];
    const migrates = () => {
      says("infra-cache-1", "Running");
      says("infra-migrate-run-7f50be6bca9a", "Creating");
      says("infra-migrate-run-7f50be6bca9a", "Created");
    };
    await each(commands, async (command) => {
      published("infra-db-1", 5433); // since yesterday
      const failed = start();
      await pass(1_000);
      migrates();
      emit("db", "crashed", 1);
      await pass(300);
      expect(failed.result, command).toMatchObject({ why: "db crashed with exit code 1", notStarted: ["api"] });

      const slow = start();
      await pass(1_000);
      migrates();
      await pass(60_000);
      expect(slow.result, command).toMatchObject({ why: UNCLEAR, notStarted: ["api"] });
    });
  });

  it("compose: with a port rule, someone else is still blamed after another command, once that's known", async () => {
    const commands = ["cd infra && docker compose run --rm migrate && docker compose up -d", "npm run build && cd infra && docker compose up -d"];
    await each(commands, async (command) => {
      published("old-db-1", 5433);
      const failed = start();
      await pass(1_000);
      ["Creating", "Created", "Starting"].forEach((word) => says("infra-db-1", word));
      refuses("infra-db-1");
      emit("db", "crashed", 1);
      await pass(300);
      expect(failed.result, command).toMatchObject({ why: `db crashed with exit code 1. ${THEIRS}` });

      const early = start(); // without the port
      await pass(1_000);
      says("infra-db-1", "Started");
      emit("db", "exited", 0);
      await pass(1_000);
      expect(early.result, command).toMatchObject({ why: `db finished early. ${THEIRS}` });
    });
  });

  it("compose: with a port rule, nobody is blamed when Compose may not have named all that run", async () => {
    const commands = [
      // "start" says nothing of those that run already.
      "cd infra && docker compose start",
      "cd infra && docker compose start db && docker compose up -d cache",
      "cd infra && docker compose --progress quiet up -d db && docker compose up -d cache",
      "cd infra && docker compose up -d db 2> /dev/null && docker compose up -d cache",
    ];
    await each(commands, async (command) => {
      published("infra-db-1", 5433); // it came back by itself when Docker was restarted
      const run = start();
      await pass(1_000);
      says("infra-cache-1", "Starting");
      says("infra-cache-1", "Started");
      emit("db", "exited", 0);
      await pass(60_300);
      expect(run.result, command).toMatchObject({ why: UNCLEAR, notStarted: ["api"] });

      setOverride("db", { ready: { kind: "delay", ms: 3_000 } });
      const again = start();
      await pass(500);
      emit("db", "exited", 0);
      await pass(5_000);
      expect(again.result, command).toEqual({ status: "ready" });
    });
    await each(["cd infra && docker compose start"], async (command) => {
      published("old-db-1", 5433);
      const run = start();
      await pass(1_000);
      says("infra-db-1", "Starting");
      refuses("infra-db-1");
      emit("db", "crashed", 1);
      await pass(300);
      expect(run.result, command).toMatchObject({ why: `db crashed with exit code 1. ${THEIRS}` });
    });
  });

  it("compose: with a port rule, of two compose commands one that stays attached has named its containers", async () => {
    const attaches = "cd infra && docker compose up -d && cd ../app && docker compose up";
    const cases: [string, string[], string][] = [
      // Docker starts its container without the port.
      [attaches, ["Attaching to db-1", "app-db-1 Starting", "app-db-1 Started"], `db didn't become ready in 60 s. ${THEIRS}.`],
      ["cd infra; docker compose run --rm migrate; docker compose up", ["Attaching to db-1", "app-db-1 Started"], `db didn't become ready in 60 s. ${THEIRS}.`],
      [attaches, [], UNCLEAR], // it still pulls
      [attaches.replace("compose up", "compose --progress quiet up"), ["Attaching to db-1"], UNCLEAR],
      // The first one attaches as well, and so may what "make" runs.
      ["cd infra && docker compose up migrate && docker compose up", ["Attaching to migrate-1", "infra-migrate-1 Started"], UNCLEAR],
      ["make migrate && docker compose -f $INFRA/dev.yml up", ["Attaching to migrate-1", "infra-migrate-1 Started"], UNCLEAR],
    ];
    for (const [command, output, why] of cases) {
      await each([command], async () => {
        published("old-db-1", 5433);
        const run = start();
        await pass(1_000);
        says("infra-cache-1", "Running");
        await pass(1_000);
        output.forEach((line) => (line.startsWith("Attaching") ? print("db", line) : says(line.split(" ")[0], line.split(" ")[1])));
        await pass(58_300);
        expect(run.result, `${command}, ${output}`).toMatchObject({ why, notStarted: ["api"] });
      });
    }
  });

  /** As `each`, for a Docker that tells which project a container is of, and what `docker run --name pg -p 5433:5432` is meant to have. */
  async function eachLabelled(commands: string[], test: (command: string) => Promise<void>) {
    rust.labels = true;
    rust.wants = { pg: [5433] };
    await each(commands, test);
  }
  const FILTERED = ["cd infra && docker compose up -d 2>&1 | tail -n 1", "export TAG=dev && docker compose up -d 2>&1 | grep -v Creat"];
  /** What else in a line can start the container with the port. */
  const HELPED = [
    "make db && docker compose -f app.yml up -d",
    "docker start pg && cd app && docker compose up -d",
    "cd app && docker compose up -d && ./db.sh && docker compose ps",
  ];

  it("compose: with a port rule, its own container is known by its project when the output is filtered", async () => {
    await eachLabelled(FILTERED, async (command) => {
      published("infra-db-1", 5433); // since yesterday
      const run = start();
      await pass(1_000);
      says("infra-cache-1", "Running"); // which one comes last is up to chance
      emit("db", "exited", 0);
      await pass(3_000);
      expect(run.result, command).toEqual({ status: "ready" });
    });
    // "grep" fails if it has nothing to say.
    await eachLabelled(["cd infra && docker compose up -d 2>&1 | grep -v Running"], async (command) => {
      for (const times of [1, 2]) {
        if (times === 1) published("infra-db-1", 5433);
        const run = start();
        await pass(1_000);
        if (times === 2) says("infra-cache-1", "Started");
        emit("db", "crashed", 1);
        await pass(300);
        expect(run.result, command).toMatchObject({ why: "db crashed with exit code 1" });
        expect(rust.started, command).toHaveLength(times);
      }
    });
  });

  it("compose: with a port rule, one of its project counts once Compose is through with all, if the command runs on", async () => {
    await eachLabelled(["cd infra && docker compose up -d 2>&1 | grep -v Running && docker compose logs -f"], async (command) => {
      published("infra-db-1", 5433);
      const run = start();
      await pass(3_000);
      says("infra-cache-1", "Recreate");
      says("infra-cache-1", "Recreated");
      await pass(1_500);
      says("infra-job-1", "Created");
      await pass(1_000);
      says("infra-db-1", "Recreate"); // it's the next to go, which can take a while
      await pass(5_000);
      expect(rust.started, command).toEqual(["db"]);
      rust.docker = [];
      rust.ports.clear();
      says("infra-db-1", "Recreated");
      await pass(500);
      comesUp("infra-db-1", 5433);
      await pass(2_600);
      expect(run.result, command).toEqual({ status: "ready" });
    });
    await eachLabelled(["cd infra && docker compose up -d 2>&1 | tail -n 1 && docker compose logs -f"], async (command) => {
      published("infra-db-1", 5433);
      start();
      await pass(3_000);
      says("infra-cache-1", "Running");
      await pass(1_500);
      expect(rust.started, command).toEqual(["db"]);
      await pass(800);
      expect(rust.started, command).toEqual(["db", "api"]);
    });
  });

  it("compose: with a port rule, someone else's container is known by its project when the output is filtered", async () => {
    for (const other of ["old-db-1", "pg"]) {
      await eachLabelled(FILTERED, async (command) => {
        published(other, 5433);
        const refused = start();
        await pass(1_000);
        refuses("infra-db-1"); // all there is to see
        emit("db", "exited", 0); // that of "tail"
        await pass(1_000);
        expect(refused.result, `${command}, ${other}`).toMatchObject({ why: `db finished early. ${THEIRS}`, notStarted: ["api"] });

        // Now Docker starts it without the port. The last line may be about another one.
        for (const last of ["infra-db-1", "infra-cache-1"]) {
          const early = start();
          await pass(1_000);
          says(last, "Started");
          emit("db", "exited", 0);
          await pass(1_000);
          expect(early.result, `${command}, ${other}, ${last}`).toMatchObject({ why: `db finished early. ${THEIRS}` });
        }
      });
    }
  });

  it("compose: with a port rule, a container that something else in the line has started is its own once all went well", async () => {
    for (const [name, port] of [
      ["infra-db-1", 5433],
      ["pg", 5433],
    ] as const) {
      await eachLabelled(HELPED, async (command) => {
        // Compose can be asked about the first, and knows nothing of the port.
        rust.containers = command.startsWith("make") ? { web: [] } : null;
        for (const time of ["first", "left running"]) {
          useStore.setState({ runtime: {} });
          rust.started = [];
          const run = start();
          await pass(500);
          if (time === "first") published(name, port);
          await pass(500);
          says("app-web-1", time === "first" ? "Started" : "Running");
          await pass(3_000);
          expect(rust.started, `${command}, ${name}, ${time}`).toEqual(["db"]); // it may yet fail
          emit("db", "exited", 0);
          await pass(3_000);
          expect(run.result, `${command}, ${name}, ${time}`).toEqual({ status: "ready" });
          emit("api", "stopped");
        }
      });
    }
  });

  it("compose: with a port rule, that one is also its own once the last 'up' has attached to its containers", async () => {
    await eachLabelled(["make db && docker compose -f app.yml up", "docker start pg && cd app && docker compose up"], async (command) => {
      published("pg", 5433);
      const run = start();
      await pass(5_000);
      published("app-web-1", 8080);
      says("app-web-1", "Created");
      print("db", "Attaching to web-1");
      says("app-web-1", "Started");
      await pass(1_700);
      expect(rust.started, command).toEqual(["db"]);
      await pass(600);
      expect(rust.started, command).toEqual(["db", "api"]);
      await pass(2_300);
      expect(run.result, command).toEqual({ status: "ready" });
    });
    // A script may have attached to a job before that, and Compose can still fail right after it attaches.
    await eachLabelled(["make migrate && docker start pg && cd infra && docker compose up"], async (command) => {
      published("pg", 5433);
      start();
      await pass(1_000);
      says("infra-migrate-1", "Created");
      print("db", "Attaching to migrate-1");
      await pass(10_000);
      published("infra-web-1", 8080);
      print("db", "Attaching to web-1");
      await pass(1_700);
      expect(rust.started, command).toEqual(["db"]);
      await pass(600);
      expect(rust.started, command).toEqual(["db", "api"]);
    });
    // But this can be about what came before, such as a job.
    const others = [
      "make migrate && docker compose up",
      "docker compose up migrate && docker compose up",
      "make db && docker compose up -d && docker compose logs -f",
    ];
    await eachLabelled(
      others.map((command) => `cd infra && ${command}`),
      async (command) => {
        published("old-db-1", 5433);
        const run = start();
        await pass(1_000);
        says("infra-migrate-1", "Created");
        print("db", "Attaching to migrate-1");
        if (!command.includes("make migrate")) published("infra-migrate-1", 8080); // it still runs
        await pass(60_000);
        expect(run.result, command).toMatchObject({ why: UNCLEAR, notStarted: ["api"] });
      },
    );
  });

  it("compose: with a port rule, nobody is blamed for a container that something else in the line may have started", async () => {
    await eachLabelled([...HELPED, ...HELPED.map((command) => `${command} 2>&1 | tail -n 1`)], async (command) => {
      published("pg", 5433);
      for (const times of [1, 2]) {
        const run = start();
        await pass(1_000);
        says("app-web-1", "Created");
        emit("db", "crashed", 1); // the image has no such command
        await pass(300);
        expect(run.result, command).toMatchObject({ why: "db crashed with exit code 1", notStarted: ["api"] });
        expect(rust.started, command).toHaveLength(times);
      }
    });
    // What comes before ";" may have failed.
    await eachLabelled(["docker start pg; docker compose -f $APP/dev.yml up -d", "make db || true; cd app && docker compose up -d"], async (command) => {
      published("old-db-1", 5433);
      const run = start();
      await pass(1_000);
      says("app-web-1", "Started");
      emit("db", "exited", 0);
      await pass(60_300);
      expect(run.result, command).toMatchObject({ why: UNCLEAR, notStarted: ["api"] });
    });
  });

  it("compose: with a port rule, isn't ready when what the line has started runs without its port", async () => {
    // "make db" and "docker start" fail if someone else has the port, but only once.
    await eachLabelled(["make db && docker compose -f $APP/dev.yml up -d", "docker start pg && cd app && docker compose up -d"], async (command) => {
      published("old-db-1", 5433);
      if (command.startsWith("docker")) {
        const refused = start();
        await pass(500);
        refuses("pg");
        emit("db", "crashed", 1);
        await pass(300);
        expect(refused.result, command).toMatchObject({ why: `db crashed with exit code 1. ${THEIRS}` });
      }
      for (const time of ["started", "running already"]) {
        const run = start();
        await pass(1_000);
        if (time === "started") rust.docker!.push({ name: command.startsWith("make") ? "infra-db-1" : "pg", port: 0 });
        says("app-web-1", "Started");
        emit("db", "exited", 0);
        await pass(60_300);
        expect(run.result, `${command}, ${time}`).toMatchObject({ why: UNCLEAR, notStarted: ["api"] });
      }
    });
    // Nor when Compose names none.
    await eachLabelled(["cd infra && docker compose --progress quiet up -d"], async (command) => {
      published("old-db-1", 5433);
      for (const time of ["started", "running already"]) {
        const run = start();
        await pass(1_000);
        if (time === "started") rust.docker!.push({ name: "infra-db-1", port: 0 });
        emit("db", "exited", 0);
        await pass(60_300);
        expect(run.result, `${command}, ${time}`).toMatchObject({ why: UNCLEAR, notStarted: ["api"] });
      }
    });
  });

  it("compose: with a port rule, someone else is blamed whatever is in the line, if a container of its own can't have the port", async () => {
    const commands = [
      "npm run build && docker compose up -d",
      "./seed.sh; cd infra && docker compose up -d",
      "cd infra && docker compose up -d && ./wait.sh && docker compose ps",
    ];
    await eachLabelled(commands, async (command) => {
      rust.containers = command.startsWith("npm") ? { db: [] } : null;
      published("old-db-1", 5433);
      const failed = start();
      await pass(1_000);
      says("infra-db-1", "Starting");
      refuses("infra-db-1");
      emit("db", "crashed", 1);
      await pass(300);
      expect(failed.result, command).toMatchObject({ why: `db crashed with exit code 1. ${THEIRS}` });

      const early = start();
      await pass(1_000);
      says("infra-db-1", "Started");
      emit("db", "exited", 0);
      await pass(1_000);
      expect(early.result, command).toMatchObject({ why: `db finished early. ${THEIRS}` });
    });
    // A port that no container has isn't one that the line could have started.
    await eachLabelled(HELPED, async (command) => {
      taken(5433);
      const run = start();
      await pass(2_600);
      expect(run.result, command).toMatchObject({ why: THEIRS });
      expect(rust.started, command).toEqual([]);
    });
  });

  it("compose: with a port rule, nobody is blamed when Docker knows nothing more of a container", async () => {
    const answer = vi.mocked(api.inspectContainer).getMockImplementation()!;
    onTestFinished(() => void vi.mocked(api.inspectContainer).mockImplementation(answer));
    const answers: (ContainerFacts | null)[] = [{ project: null, wants: [] }, null];
    for (const said of answers) {
      vi.mocked(api.inspectContainer).mockImplementation(async () => said);
      await each(["cd infra && docker compose up -d", "make db && docker compose -f $APP/dev.yml up -d"], async (command) => {
        published("infra-db-1", 5433);
        const run = start();
        await pass(1_000);
        says("infra-cache-1", "Started");
        emit("db", "crashed", 1);
        await pass(300);
        expect(run.result, command).toMatchObject({ why: "db crashed with exit code 1" });
      });
    }
  });

  it("compose: with a port rule, nobody else is blamed when two containers of a service want the same port", async () => {
    await eachLabelled(["cd infra && docker compose up -d --scale db=2"], async (command) => {
      const run = start();
      await pass(1_000);
      published("infra-db-2", 5433);
      says("infra-db-1", "Starting");
      refuses("infra-db-1");
      emit("db", "crashed", 1);
      await pass(300);
      expect(run.result, command).toMatchObject({ why: "db crashed with exit code 1" });
    });
  });

  it("compose: with a port rule, Docker is only asked for more about a container that Compose hasn't named", async () => {
    await eachLabelled(["cd infra && docker --context dev compose up"], async () => {
      const asked = vi.mocked(api.inspectContainer).mockClear();
      start();
      await pass(500);
      published("infra-cache-1", 6379);
      comesUp("infra-db-1", 5433);
      await pass(5_000);
      expect(rust.started).toEqual(["db", "api"]);
      expect(asked).not.toHaveBeenCalled();

      ["db", "api"].forEach((id) => emit(id, "stopped"));
      start();
      await pass(1_000);
      expect(asked).not.toHaveBeenCalled(); // it has named none yet
      says("infra-cache-1", "Running");
      await pass(5_000);
      expect(asked.mock.calls).toEqual([[["docker", "--context", "dev"], "infra-cache-1", []]]); // once
    });
  });

  it("compose: with a port rule, others that have long been running without their port change nothing", async () => {
    // Of other projects that were started while someone else had it. Docker takes 3 s to tell what each should have.
    const bystanders = () => ["old-db-2", "test-db-1"].forEach((name) => rust.docker!.push({ name, port: 0 }));
    const asked = vi.mocked(api.inspectContainer).mockClear();
    await eachLabelled(["cd infra && docker compose up -d", "cd infra && docker compose up -d 2>&1 | tail -n 2"], async (command) => {
      bystanders();
      published("old-db-1", 5433);
      const failed = start();
      await pass(1_000);
      says("infra-cache-1", "Started");
      refuses("infra-db-1");
      emit("db", command.endsWith("-d") ? "crashed" : "exited", 1);
      await pass(800);
      expect(failed.result, command).toMatchObject({ why: expect.stringContaining(THEIRS) });

      const early = start();
      await pass(1_000);
      rust.docker!.push({ name: "infra-db-1", port: 0 });
      says("infra-db-1", "Started");
      emit("db", "exited", 0);
      await pass(1_000); // whose the other one is, its project says at once
      expect(early.result, command).toMatchObject({ why: `db finished early. ${THEIRS}` });
    });
    const own = [
      "cd infra && docker compose up -d 2>&1 | grep cache",
      "docker start pg && cd infra && docker compose up -d",
      "cd infra && docker compose --progress quiet up -d",
    ];
    await eachLabelled(own, async (command) => {
      bystanders();
      published(command.startsWith("docker") ? "pg" : "infra-db-1", 5433);
      const run = start();
      await pass(1_000);
      if (!command.includes("quiet")) says("infra-cache-1", "Running");
      emit("db", "exited", 0);
      await pass(3_000);
      expect(run.result, command).toEqual({ status: "ready" });
    });
    expect(asked.mock.calls.map(([, name]) => name)).not.toEqual(expect.arrayContaining(["old-db-2"]));
  });

  it("compose: with a port rule, what the output is piped through starts nothing, but can hide that the command failed", async () => {
    const filters = ['grep -E "Started|Running"', "sort | grep Started", "cut -c1-60", "awk '{ print; fflush() }'"];
    const commands = filters.map((filter) => `cd infra && docker compose up -d 2>&1 | ${filter} `);
    await eachLabelled(commands, async (command) => {
      published("old-db-1", 5433);
      for (const times of [1, 2]) {
        const run = start();
        await pass(1_000);
        says("infra-cache-1", "Started"); // but not that Docker wouldn't start the other
        emit("db", "exited", 0);
        await pass(1_000);
        expect(run.result, command).toMatchObject({ why: `db finished early. ${THEIRS}`, notStarted: ["api"] });
        expect(rust.started, command).toHaveLength(times);
      }
    });
    await eachLabelled(
      commands.map((command) => `${command}&& docker compose logs -f`),
      async (command) => {
        published("infra-db-1", 5433);
        const run = start();
        await pass(1_000);
        says("infra-cache-1", "Running");
        await pass(5_000);
        expect(run.result, command).toEqual({ status: "ready" });
      },
    );
  });

  it("compose: with a port rule, code 0 proves nothing if something in the line can hide a failure", async () => {
    const commands = [
      "make db 2>&1 | tail -n 1 && cd app && docker compose up -d",
      "docker start pg 2>/dev/null | cat && cd app && docker compose up -d 2>&1 | grep Started",
      "./build.sh && cd app && docker compose up -d 2>&1 | grep Started",
      "make db & cd app && docker compose up -d",
      "./with-db.sh docker compose up -d",
      "make db && cd app && docker compose up -d; docker compose ps",
    ];
    for (const other of ["old-db-1", "postgres"]) {
      await eachLabelled(commands, async (command) => {
        published(other, 5433);
        for (const times of [1, 2]) {
          const run = start();
          await pass(1_000);
          says("app-web-1", "Started");
          emit("db", "exited", 0);
          await pass(60_300);
          expect(run.result, `${command}, ${other}`).toMatchObject({ why: UNCLEAR, notStarted: ["api"] });
          expect(rust.started, `${command}, ${other}`).toHaveLength(times);
        }
      });
    }
  });

  it("compose: with a port rule, someone else is blamed though the containers are gone by the end", async () => {
    const commands = [
      "cd infra && docker compose up; docker compose down",
      "cd infra && docker compose up -d || docker compose down",
      "cd infra && docker compose up; docker compose rm -sf",
    ];
    await eachLabelled(commands, async (command) => {
      published("old-db-1", 5433);
      const run = start();
      await pass(1_000);
      ["Creating", "Created", "Starting"].forEach((word) => says("infra-db-1", word));
      refuses("infra-db-1");
      rust.gone.add("infra-db-1");
      emit("db", "exited", 0);
      await pass(1_000);
      expect(run.result, command).toMatchObject({ why: `db finished early. ${THEIRS}`, notStarted: ["api"] });
    });
  });

  it("compose: with a port rule, isn't ready when another service of its project has the port", async () => {
    await eachLabelled(["cd infra && docker compose up -d", "make db && docker compose -f $APP/dev.yml up -d"], async (command) => {
      published("infra-dbtest-1", 5433); // of another file or profile
      const failed = start();
      await pass(1_000);
      says("infra-db-1", "Starting");
      refuses("infra-db-1");
      emit("db", "crashed", 1);
      await pass(300);
      expect(failed.result, command).toMatchObject({ why: `db crashed with exit code 1. ${THEIRS}` });

      const early = start();
      await pass(1_000);
      says("infra-db-1", "Starting");
      rust.docker!.push({ name: "infra-db-1", port: 0 });
      await pass(300);
      says("infra-db-1", "Started");
      if (command.startsWith("make")) says("app-web-1", "Started");
      await pass(500);
      emit("db", "exited", 0);
      await pass(3_500); // Docker is slow to tell which port that one should have, but only has to once
      expect(early.result, command).toMatchObject({ why: `db finished early. ${THEIRS}`, notStarted: ["api"] });
    });
    // But two containers of one service can want the same port, and one of them has it.
    await eachLabelled(["cd infra && docker compose up -d --scale db=2 2>&1 | tail -n 1"], async (command) => {
      published("infra-db-2", 5433);
      rust.docker!.push({ name: "infra-db-1", port: 0 });
      const run = start();
      await pass(1_000);
      says("infra-db-1", "Running");
      emit("db", "exited", 0);
      await pass(6_000);
      expect(run.result, command).toEqual({ status: "ready" });
    });
  });

  it("compose: with a port rule, Docker is asked again about a container that has been replaced", async () => {
    await eachLabelled(["cd infra && docker compose up -d cache && docker compose -f new.yml up -d"], async (command) => {
      published("old-db-1", 5433);
      const run = start();
      await pass(1_000);
      says("infra-cache-1", "Running");
      await pass(1_000);
      says("infra-cache-1", "Recreate");
      rust.wants["infra-cache-1"] = [5433]; // by the other file
      says("infra-cache-1", "Recreated");
      says("infra-cache-1", "Started");
      emit("db", "exited", 0);
      await pass(1_000);
      expect(run.result, command).toMatchObject({ why: `db finished early. ${THEIRS}`, notStarted: ["api"] });
    });
  });

  it("compose: with a port rule, one of its project counts whatever else is in the line", async () => {
    await eachLabelled(["./db.sh && cd infra && docker compose up -d cache && docker compose logs -f"], async (command) => {
      const run = start();
      await pass(1_000);
      published("infra-db-1", 5433); // the script doesn't say so
      says("infra-cache-1", "Started");
      await pass(5_000);
      expect(run.result, command).toEqual({ status: "ready" });
    });
  });

  it("compose: with a port rule, a container can also be of another 'up', or what one depends on", async () => {
    const commands = [
      "docker compose up -d db && docker compose up -d cache",
      "docker compose -f db.yml up -d && docker compose -f app.yml up -d",
      "docker compose --profile dev up -d migrate",
    ];
    /** What Compose says of all there is. What the last one starts, a cache or a job, doesn't have the port. */
    let project: Containers | null = {};
    const answer = vi.mocked(api.composeContainers).getMockImplementation()!;
    onTestFinished(() => void vi.mocked(api.composeContainers).mockImplementation(answer));
    vi.mocked(api.composeContainers).mockImplementation(async (_cwd, command) => (command.includes("*") ? project : {}));
    const its: Containers = { db: { state: "up", ports: [[5433, 5432]] } };

    await each(commands, async (command) => {
      project = {};
      const first = start();
      await pass(1_000);
      project = its;
      comesUp("infra-db-1", 5433);
      says("infra-cache-1", "Started");
      emit("db", "exited", 0);
      await pass(3_000);
      expect(first.result, command).toEqual({ status: "ready" });

      emit("api", "stopped");
      const again = start();
      await pass(3_000);
      expect(again.result, command).toEqual({ status: "ready" });
      expect(rust.started, command).toEqual(["db", "api", "api"]); // it was up
    });
    // Left running from before Auxin was opened. Compose may be too busy to say so.
    for (const said of [its, { proxy: { state: "up", ports: null } } as Containers, null]) {
      await each(commands, async (command) => {
        project = said;
        published("infra-db-1", 5433, `77a${++lastPid}`); // not the one it was ready with
        const run = start();
        await pass(1_000);
        says("infra-db-1", "Running");
        says("infra-cache-1", "Running");
        emit("db", "exited", 0);
        await pass(3_000);
        expect(run.result, command).toEqual({ status: "ready" });
      });
    }
    const last = vi
      .mocked(api.composeContainers)
      .mock.calls.filter(([, command]) => command.includes("*"))
      .pop();
    expect(last).toEqual(["/w/db", ["docker", "compose", "--profile", "dev", "--profile", "*"], [], []]);
  });

  it("compose: with a port rule, doesn't run the command if Compose knows that none of the project's has the port", async () => {
    const commands = [
      "docker compose up",
      "docker compose up web",
      "docker compose up -d migrate",
      "docker compose -f db.yml up -d && docker compose -f app.yml up -d web",
    ];
    await each(commands, async (command) => {
      rust.containers = { web: [[3000, 3000]] };
      published("old-db-1", 5433);
      const run = start();
      await pass(2_600);
      expect(run.result, command).toEqual({ status: "failed", serviceId: "db", why: THEIRS, notStarted: ["api"] });
      expect(rust.started, command).toEqual([]);
    });
    // It takes the port while the image is pulled.
    await each(commands.slice(1), async (command) => {
      rust.containers = {};
      const run = start();
      await pass(3_000);
      published("old-db-1", 5433);
      await pass(5_000);
      expect(run.result, command).toBeUndefined();
      says("infra-web-1", "Created");
      refuses("infra-web-1");
      emit("db", "crashed", 1);
      await pass(300);
      expect(run.result, command).toMatchObject({ why: `db crashed with exit code 1. ${THEIRS}` });
    });
  });

  it("compose: with a port rule, what Compose knows still counts when Docker can't say who has the port", async () => {
    // Any container on this machine's own network could have it, or Docker doesn't answer.
    for (const said of [[{ name: "exporter-1", port: null }], null])
      await each(["docker compose up -d db", "docker compose -f db.yml up -d && docker compose -f app.yml up -d web"], async (command) => {
        rust.containers = {};
        const first = start();
        await pass(1_000);
        rust.containers = { db: [[5433, 5432]] };
        comesUp("infra-db-1", 5433);
        emit("db", "exited", 0);
        await pass(3_000);
        expect(first.result, command).toEqual({ status: "ready" });

        // "docker compose down" in a terminal, and then something else listens there.
        rust.containers = {};
        rust.docker = said;
        taken(5433);
        emit("api", "stopped");
        const again = start();
        await pass(3_000);
        expect(again.result, command).toEqual({ status: "failed", serviceId: "db", why: THEIRS, notStarted: ["api"] });
        expect(rust.started, command).toEqual(["db", "api"]);
      });
  });

  it("compose: with a port rule, one that it names on this machine's own network is up already", async () => {
    await each(["docker compose up -d db"], async (command) => {
      rust.containers = { db: null };
      rust.docker = [{ name: "infra-db-1", port: null }];
      taken(5433);
      const run = start();
      await pass(300);
      expect(rust.started, command).toEqual(["db", "api"]);
      await pass(2_300);
      expect(run.result, command).toEqual({ status: "ready" });
    });
  });

  it("compose: with a port rule, another service that is known to have the port is still named", async () => {
    for (const command of ["podman compose up", "cd infra && docker compose up"]) {
      await each([command], async () => {
        const apiHasIt = async () => {
          await startService("api");
          opens("api", 5433);
        };
        const podman = command.startsWith("podman");
        if (!podman) {
          await apiHasIt();
          rust.docker = [{ name: "infra-db-1", port: 5433 }]; // Docker Desktop publishes it all the same
        }
        const run = start();
        await pass(1_000);
        if (podman) await apiHasIt();
        expect(rust.started, command).toContain("db");
        emit("db", "crashed", 1);
        await pass(300);
        expect(run.result, command).toMatchObject({ why: "db crashed with exit code 1. Port 5433 is already in use by api" });
      });
    }
  });

  it("compose: with a port rule, says what helps when a command hides whose container has the port", async () => {
    const hidden = [
      "cd infra && docker compose --progress quiet up -d && docker compose logs -f",
      "cd infra && docker compose up 2>&1 | grep -v noise",
      "cd infra && docker compose up > up.log 2>&1",
    ];
    await each(hidden, async (command) => {
      const run = start();
      await pass(1_000);
      published("infra-db-1", 5433);
      await pass(58_000);
      expect(run.result, command).toBeUndefined();
      await pass(1_300);
      expect(run.result, command).toEqual({ status: "failed", serviceId: "db", why: UNCLEAR, notStarted: ["api"] });

      emit("db", "stopped");
      setOverride("db", { ready: { kind: "delay", ms: 5_000 } });
      start();
      await pass(5_300);
      expect(rust.started, command).toEqual(["db", "db", "api"]);
    });
    await each(["cd infra && docker compose up"], async (command) => {
      published("infra-db-1", 5433);
      startedOutside("db", (rust.pids.db = ++lastPid), command);
      const run = start();
      await pass(60_300);
      expect(run.result).toMatchObject({ why: UNCLEAR });
    });
    await each([...hidden, "podman compose up"], async (command) => {
      const run = start();
      await pass(60_300);
      expect(run.result, command).toMatchObject({ why: "db didn't become ready in 60 s. Waiting for port 5433." });
    });
  });

  it("compose: with a port rule, the port being open has to do when Docker can't tell whose it is", async () => {
    for (const [commands, docker] of [
      [["podman compose up"], []],
      [UNSURE, null],
      [UNSURE, [{ name: "infra-db-1", port: null }]],
      // It may go by another Docker than the one that was asked.
      [['eval "$(direnv export bash)" && docker compose up'], [{ name: "old-db-1", port: 5432 }]],
    ] as [string[], typeof rust.docker][]) {
      await each(commands, async (command) => {
        rust.docker = docker;
        start();
        await pass(3_000);
        expect(rust.started, command).toEqual(["db"]);
        taken(5433);
        await pass(300);
        expect(rust.started, command).toEqual(["db", "api"]);
      });
    }
  });

  it("compose: with a port rule, containers left running are its own once Compose says so, wherever its compose file is", async () => {
    const elsewhere = ["cd ../infra && docker compose up -d", "dotenv -- docker compose -f ../infra/dev.yml up"];
    await each([...UNSURE, ...elsewhere], async (command) => {
      published("infra-db-1", 5433); // from before Auxin was opened
      const run = start();
      await pass(1_700);
      expect(rust.started, command).toEqual(["db"]); // Compose may yet fail, if it's another project's
      says("infra-cache-1", "Running");
      if (command.endsWith("-d")) emit("db", "exited", 0);
      await pass(100);
      says("infra-db-1", "Running");
      await pass(2_900);
      expect(run.result, command).toEqual({ status: "ready" });
      expect(rust.started, command).toEqual(["db", "api"]);
    });
  });

  it("compose: with a port rule, finishing without an error has to do if Compose names no container", async () => {
    await each(["cd infra && docker compose start db", "cd infra && docker compose --progress quiet up -d"], async (command) => {
      published("infra-db-1", 5433);
      start();
      await pass(1_000);
      emit("db", "exited", 0);
      await pass(800);
      expect(rust.started, command).toEqual(["db", "api"]);
    });
  });

  it("compose: with a port rule, that the port was free has to do if Compose attaches to its containers without naming them", async () => {
    await each(["cd infra && docker compose --progress quiet up", "dotenv -- docker compose up 2>/dev/null"], async (command) => {
      const attach = () => print("db", "Attaching to cache-1, db-1");
      const run = start();
      await pass(5_000);
      published("infra-db-1", 5433);
      attach();
      await pass(1_700);
      expect(rust.started, command).toEqual(["db"]); // it fails right after this line if it can't have the port
      await pass(600);
      expect(rust.started, command).toEqual(["db", "api"]);
      await pass(2_300);
      expect(run.result, command).toEqual({ status: "ready" });

      ["db", "api"].forEach((id) => emit(id, "stopped"));
      start(); // the port isn't free now
      await pass(100);
      attach();
      await pass(20_000);
      expect(rust.started, command).toEqual(["db", "api", "db"]);
    });
  });

  it("compose: with a port rule, is up while its containers are, wherever its compose file is", async () => {
    await each(["cd ~/infra && docker compose up -d"], async () => {
      const first = start();
      await pass(500);
      published("infra-db-1", 5433);
      emit("db", "exited", 0);
      await pass(2_600);
      expect(first.result).toEqual({ status: "ready" });
      emit("api", "stopped");
      const again = start();
      await pass(2_600);
      expect(again.result).toEqual({ status: "ready" });
      expect(rust.started).toEqual(["db", "api", "api"]);
    });
  });

  it("compose: with a port rule, starts again after a job has failed and left the others running", async () => {
    await each(UNSURE, async (command) => {
      for (let i = 0; i < 2; i++) {
        const failed = start();
        await pass(600);
        if (!i) published("infra-db-1", 5433);
        says("infra-db-1", i ? "Running" : "Started");
        await pass(600);
        emit("db", "crashed", 1);
        await pass(300);
        expect(failed.result, command).toEqual({ status: "failed", serviceId: "db", why: "db crashed with exit code 1", notStarted: ["api"] });
      }
      const fixed = start();
      await pass(600);
      says("infra-db-1", "Running");
      await pass(5_000);
      expect(fixed.result, command).toEqual({ status: "ready" });
      expect(rust.started, command).toEqual(["db", "db", "db", "api"]);
    });
  });

  it("compose: a start that waits for a port ends when its workspace is forgotten", async () => {
    await each(["cd infra && docker compose up"], async () => {
      await startService("db");
      emit("db", "crashed", 1);
      taken(5433); // maybe still by what's left of that run
      const run = start();
      await pass(300);
      ["w", "other"].forEach(forgetWorkspace);
      await pass(300);
      expect(run.result).toEqual({ status: "cancelled" });
    });
  });

  it("compose: asks the Docker that the command goes by about the port", async () => {
    const cases: [string, string[], [string, string][]][] = [
      ["cd infra && docker --context dev compose -f a.yml up", ["docker", "--context", "dev"], []],
      ["cd infra && DOCKER_HOST=unix:///d.sock docker compose up", ["docker"], [["DOCKER_HOST", "unix:///d.sock"]]],
      ["cd infra && docker-compose -p compose up", ["docker"], []],
      ["export DOCKER_CONTEXT=colima && docker compose up", ["docker"], [["DOCKER_CONTEXT", "colima"]]],
      [
        // Another PATH, as only a shell knows it, would keep Docker from being found.
        'export PATH=$HOME/bin:$PATH DOCKER_HOST="unix:///d.sock"; docker compose up',
        ["docker"],
        [["DOCKER_HOST", "unix:///d.sock"]],
      ],
    ];
    for (const [command, docker, env] of cases) {
      await each([command], async () => {
        vi.mocked(api.runningContainers).mockClear();
        start();
        await pass(300);
        expect(vi.mocked(api.runningContainers).mock.lastCall, command).toEqual([docker, env]);
      });
    }
  });

  it("compose: with a port rule, shows and remembers that port, not the one its log has inside the container", async () => {
    const port = () => [useStore.getState().runtime.db.port, useStore.getState().config.workspaces[0].overrides.db.lastPort];
    const hint = () => selectServices(useStore.getState()).find((s) => s.id === "db")!.portHint;
    await each([...UNSURE, "podman compose up"], async (command) => {
      expect(hint(), command).toBe(5433); // for flows, also while it's stopped
      start();
      await pass(100);
      taken(3000); // some other service
      print("db", "web-1  | Listening on http://0.0.0.0:3000");
      await pass(100);
      expect(port()[0], command).toBe(5433);
      comesUp("infra-db-1", 5433);
      await pass(2_600);
      expect(rust.started, command).toContain("api");
      expect(port(), command).toEqual([5433, 5433]);
    });
    // Also when the rule is set only once that shows.
    await each(UNSURE, async (command) => {
      setOverride("db", { ready: undefined });
      await startService("db");
      print("db", "web-1  | Listening on http://0.0.0.0:3000");
      comesUp("infra-db-1", 5433);
      await pass(2_600);
      expect(port()[0], command).toBe(3000);
      setOverride("db", { ready: on5433 });
      await pass(100);
      expect(port(), command).toEqual([5433, 5433]);
    });
    // And without a word in its log.
    await each([...UNSURE, "podman compose up"], async (command) => {
      start();
      await pass(100);
      comesUp("infra-db-1", 5433);
      await pass(2_600);
      expect(port(), command).toEqual([5433, 5433]);
    });
  });

  it("a container that names the port it has inside doesn't keep another service off that port", async () => {
    const rules: (ReadyRule | undefined)[] = [undefined, { kind: "port", port: 3000 }];
    for (const ready of rules) {
      for (const stages of [[["infra"], ["api"], ["web"]], undefined]) {
        useStore.setState({ runtime: {}, toasts: [] });
        rust.started = [];
        rust.ports.clear();
        await setup([docker("infra", "docker compose up"), service("api"), service("web")], { stages, ready: ready && { api: ready } });
        rust.unseen = new Set(["infra"]);
        rust.containers = { grafana: [[3001, 3000]] };
        const run = start();
        await pass(100);
        print("infra", 'grafana-1 | msg="HTTP Server Listen" address=[::]:3000');
        await pass(100);
        expect(useStore.getState().runtime.infra.port).toBe(3001);
        opens("api", 3000);
        print("api", "Local: http://localhost:3000");
        await pass(300);
        expect([...rust.started].sort()).toEqual(["api", "infra", "web"]);
        await pass(2_300);
        expect(run.result).toEqual({ status: "ready" });
        expect(toasts()).toEqual([]);
      }
    }
  });

  it("isn't what a command is about when something else follows them", async () => {
    for (const command of ["docker compose up -d && npm run dev", "docker run -d -p 6379:6379 redis; PORT=3000 npm run dev"]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await setup([service("web", { defaultCommand: command, portHint: 3000 }), service("api")], { stages: [["web"], ["api"]] });
      rust.containers = { redis: [[6379, 6379]] };
      taken(6379);
      start();
      await pass(5_000);
      expect(rust.started, command).toEqual(["web"]);
      opens("web", 3000);
      await pass(300);
      expect(rust.started, command).toEqual(["web", "api"]);
      stopAll();
      ["web", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("docker compose run --service-ports: shows the port its log names", async () => {
    await setup([docker("web", "docker compose run --rm --service-ports web")]);
    await startService("web");
    print("web", "Listening on http://0.0.0.0:3000");
    expect(useStore.getState().runtime.web.port).toBe(3000);
  });
});

describe("the port shown for a service that hasn't run yet", () => {
  it("comes from its command, and prefers the service's own variable", async () => {
    const commands: [string, number | null][] = [
      ["SERVER_PORT=8080 ./gradlew bootRun", 8080],
      ["APP_PORT=4000 node server.js", 4000],
      ["DB_PORT=5432 PORT=3001 node server.js", 3001],
      ["next dev -p 3002", 3002],
      ["docker run -p 127.0.0.1:4566:4566 localstack/localstack", 4566],
      ["npm start", null],
    ];
    await setup(commands.map(([defaultCommand], i) => service(`s${i}`, { defaultCommand })));
    expect(selectServices(useStore.getState()).map((s) => [s.command, s.portHint])).toEqual(commands);
  });
});

describe("ready: other rules", () => {
  it("port: waits for that port", async () => {
    await setup([service("db")], { ready: { db: { kind: "port", port: 5432 } } });
    const run = start();
    await pass(5_000);
    expect(run.result).toBeUndefined();
    opens("db", 5432);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("log: matches in any case, but not the start command Auxin prints itself", async () => {
    await setup([service("api")], { ready: { api: { kind: "log", text: "Server READY" } } });
    const run = start();
    await pass(100);
    print("api", "$ start --until 'server ready'", Date.now(), "system");
    await pass(3_000);
    expect(run.result).toBeUndefined();
    print("api", "[32mserver ready[39m on 4000");
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("log: finds a line printed before the waiting began", async () => {
    await setup([service("api"), service("slow")], { ready: { api: { kind: "log", text: "listening" } }, stages: [["api"]] });
    rust.onStart = async (id) => {
      if (id !== "api") return;
      print("api", "listening");
      await new Promise((r) => setTimeout(r, 500));
    };
    const run = start();
    await pass(400);
    expect(run.result).toBeUndefined();
    await pass(2_500);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("log: ignores the run before, even its lines that arrive late", async () => {
    await setup([service("api")], { ready: { api: { kind: "log", text: "listening" } } });
    await startService("api");
    print("api", "listening");
    emit("api", "crashed", 1);
    const run = start(); // within the same millisecond
    await pass(50);
    print("api", "listening", Date.now() - 60);
    await pass(3_000);
    expect(run.result).toBeUndefined();
    print("api", "listening");
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("log: remembers a line that was printed before the log was cleared", async () => {
    await setup([service("db"), service("api")], { stages: [["db"], ["api"]], ready: { db: { kind: "log", text: "Listening" } } });
    await startService("db");
    print("db", "listening");
    clearLogs(["db"]);
    start();
    await pass(300);
    expect(rust.started).toEqual(["db", "api"]);

    // Only for that run: the next one has to print it again.
    stopAll();
    emit("db", "stopped");
    emit("api", "stopped");
    start();
    await pass(5_000);
    expect(rust.started).toEqual(["db", "api", "db"]);
  });

  it("log: a cleared log alone doesn't make a service ready", async () => {
    await setup([service("db")], { ready: { db: { kind: "log", text: "listening" } } });
    const run = start();
    await pass(100);
    print("db", "starting up");
    clearLogs(["db"]);
    await pass(5_000);
    expect(run.result).toBeUndefined();
  });

  it("log: a service that finishes gets a moment for its last lines to arrive", async () => {
    await setup([service("db"), service("api")], {
      stages: [["db"], ["api"]],
      ready: { db: { kind: "log", text: "seeded" }, api: { kind: "log", text: "up" } },
    });
    const run = start();
    await pass(100);
    emit("db", "exited", 0);
    await pass(80);
    print("db", "Seeded 20 rows");
    await pass(300);
    expect(rust.started).toEqual(["db", "api"]);
    emit("api", "exited", 0);
    await pass(1_000);
    expect(run.result).toEqual({ status: "failed", serviceId: "api", why: 'api finished before its log said "up"', notStarted: [] });
  });

  it("delay: waits that long, even past the 60 s limit", async () => {
    await setup([service("db")], { ready: { db: { kind: "delay", ms: 90_000 } } });
    const run = start();
    await pass(89_000);
    expect(run.result).toBeUndefined();
    await pass(1_300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("exit: needs code 0", async () => {
    await setup([service("db"), service("api")], { stages: [["db"], ["api"]], ready: { db: { kind: "exit" } } });
    const first = start();
    await pass(5_000);
    expect(rust.started).toEqual(["db"]);
    emit("db", "crashed", 2);
    await pass(0);
    expect(first.result).toEqual({ status: "failed", serviceId: "db", why: "db crashed with exit code 2", notStarted: ["api"] });

    start();
    await pass(5_000);
    emit("db", "exited", 0);
    await pass(0);
    expect(rust.started).toEqual(["db", "db", "api"]);
  });
});

describe("when a service doesn't become ready", () => {
  it("a crash while waiting fails at once, and leaves the others running", async () => {
    await setup([service("db"), service("orders", { portHint: 4000 }), service("api")], { stages: [["db", "orders"], ["api"]] });
    const run = start();
    await pass(1_010); // between two looks at the port
    emit("orders", "crashed", 1);
    await pass(0);
    expect(run.result).toEqual({ status: "failed", serviceId: "orders", why: "orders crashed with exit code 1", notStarted: ["api"] });
    expect(launch()).toBeUndefined();
    expect(rust.stopped).toEqual([]);
    expect(toasts()).toContainEqual(["Couldn't start all of Shop", "orders crashed with exit code 1. Not started: api"]);

    // Nothing keeps looking after the end.
    vi.mocked(api.checkPort).mockClear();
    await pass(5_000);
    expect(api.checkPort).not.toHaveBeenCalled();
  });

  it("a service that was ready and then goes down ends the start too", async () => {
    const ends: [string, () => unknown, string][] = [
      ["crash", () => emit("db", "crashed", 1), "db crashed with exit code 1"],
      ["stop", () => stopService("db"), "db was stopped"],
    ];
    const orders: [string[][], string[]][] = [
      [[["db", "cache"], ["api"]], ["api"]],
      [[["db"], ["cache"], ["api"]], ["api"]],
      [[["db", "cache", "api"]], []],
    ];
    for (const [how, goDown, why] of ends) {
      for (const [stages, notStarted] of orders) {
        useStore.setState({ runtime: {} });
        rust.started = [];
        rust.ports.clear();
        await setup([service("db"), service("cache", { portHint: 6379 }), service("api", { portHint: 3000 })], { stages });
        const run = start();
        await pass(3_000); // "db" counts as ready after 2 s, "cache" is still getting there
        expect(launch().waitingFor, how).not.toContain("db");
        void goDown();
        await pass(0);
        expect(run.result, how).toEqual({ status: "failed", serviceId: "db", why, notStarted });
        expect(launch()).toBeUndefined();
        opens("cache", 6379);
        await pass(3_000);
        expect(rust.started).toEqual(stages.flat().filter((id) => !notStarted.includes(id)));
      }
    }
  });

  it("doesn't call a service not started while its process is still being created", async () => {
    await setup([service("db"), service("cache"), service("orders", { portHint: 4000 }), service("api")], {
      stages: [["db", "cache", "orders"], ["api"]],
    });
    let created = () => undefined as void;
    rust.onStart = (id) => (id === "cache" ? new Promise<void>((r) => (created = r)) : Promise.resolve());
    const run = start();
    await pass(3_000);
    emit("db", "crashed", 1);
    await pass(0);
    expect(run.result).toMatchObject({ serviceId: "db", notStarted: ["api"] });
    created();
    await pass(0);
    expect(rust.started).toEqual(["db", "orders", "cache"]);
  });

  it("a service that was ready may still finish cleanly", async () => {
    await setup([service("build"), service("api", { portHint: 3000 })]);
    const run = start();
    await pass(3_000);
    emit("build", "exited", 0);
    await pass(1_000);
    expect(launch().waitingFor).toEqual(["api"]);
    opens("api", 3000);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("says so when a signal ended it, without repeating the crash notice", async () => {
    await setup([service("orders", { portHint: 4000 })]);
    const run = start();
    await pass(100);
    emit("orders", "crashed", null);
    await pass(0);
    expect(run.result).toMatchObject({ why: "orders crashed" });
    expect(toasts()).toEqual([["orders crashed", "Terminated by a signal"]]);
  });

  it("a port someone else holds is not ready", async () => {
    taken(4000);
    await setup([service("checkout", { portHint: 4000 }), service("api")], { stages: [["checkout"], ["api"]] });
    const run = start();
    await pass(0);
    expect(run.result).toEqual({
      status: "failed",
      serviceId: "checkout",
      why: "Port 4000 is already in use by another program",
      notStarted: ["api"],
    });
    expect(rust.started).toEqual([]);
    expect(toasts()).toEqual([["Couldn't start all of Shop", "Port 4000 is already in use by another program. Not started: api"]]);
  });

  it("gives what's left of its own last run a moment to let go of the port", async () => {
    taken(4000);
    await setup([service("orders", { portHint: 4000 })]);
    await startService("orders");
    emit("orders", "stopped"); // the shell is gone, its child still closing connections
    start();
    await pass(1_000);
    expect(rust.started).toEqual(["orders"]);
    rust.ports.delete(4000);
    await pass(300);
    expect(rust.started).toEqual(["orders", "orders"]);

    emit("orders", "stopped");
    cancelGroupStart("g");
    taken(4000);
    const run = start();
    await pass(2_600);
    expect(run.result).toMatchObject({ why: "Port 4000 is already in use by another program" });
  });

  it("names the service that holds the port when it's one of Auxin's", async () => {
    await setup([service("db"), service("orders"), service("api")], {
      stages: [["db"], ["orders"]],
      ready: { orders: { kind: "port", port: 4000 }, api: { kind: "port", port: 4000 } },
    });
    await startService("api");
    print("api", "listening on port 4000");
    opens("api", 4000);
    const run = start();
    await pass(5_000);
    expect(run.result).toMatchObject({ serviceId: "orders", why: "Port 4000 is already in use by api" });
  });

  it("starts a service whose port is only remembered from last time, as it may move to another", async () => {
    await setup([service("web"), service("admin"), service("api")], { stages: [["web"], ["admin"], ["api"]], lastPort: { web: 5173, admin: 5173 } });
    const run = start();
    await pass(100);
    opens("web", 5173);
    print("web", "Local: http://localhost:5173/");
    await pass(3_000);
    expect(rust.started).toEqual(["web", "admin"]);
    expect(launch().waitingFor).toEqual(["admin"]);
    opens("admin", 5174);
    print("admin", "Local: http://localhost:5174/");
    await pass(300);
    expect(rust.started).toEqual(["web", "admin", "api"]);
    await pass(2_300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("never calls it ready for what another program has on the remembered port", async () => {
    taken(5173);
    const remembered = () => setup([service("web")], { lastPort: { web: 5173 } });
    await remembered();
    const moved = start();
    await pass(10_000);
    expect(rust.started).toEqual(["web"]);
    expect(moved.result).toBeUndefined();
    opens("web", 5174);
    print("web", "Local: http://localhost:5174/");
    await pass(300);
    expect(moved.result).toEqual({ status: "ready" });

    // One that can't move crashes, and the port is most likely why.
    emit("web", "stopped");
    await remembered();
    const stuck = start();
    await pass(3_000);
    emit("web", "crashed", 1);
    await pass(0);
    expect(stuck.result).toMatchObject({ why: "web crashed with exit code 1. Port 5173 is already in use by another program" });

    await remembered();
    const silent = start();
    await pass(63_000);
    expect(silent.result).toMatchObject({ why: "web didn't become ready in 60 s. Port 5173 is already in use by another program." });

    // The other program went away in time after all.
    emit("web", "stopped");
    await remembered();
    const same = start();
    await pass(3_000);
    opens("web", 5173);
    print("web", "Local: http://localhost:5173/");
    await pass(300);
    expect(same.result).toEqual({ status: "ready" });
  });

  it("follows a dev server that moves on because its usual port is taken", async () => {
    for (const lastPort of [undefined, { webb: 3000 }]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await setup([service("web"), service("webb"), service("api")], { stages: [["web"], ["webb"], ["api"]], lastPort });
      const run = start();
      await pass(100);
      opens("web", 3000);
      print("web", "- Local:        http://localhost:3000");
      await begun("webb");
      print("webb", "Port 3000 is in use by process 4242, using available port 3001 instead.");
      print("webb", "- Local:        http://localhost:3001");
      await pass(5_000);
      expect(rust.started).toEqual(["web", "webb"]);
      opens("webb", 3001);
      await pass(300);
      expect(rust.started).toEqual(["web", "webb", "api"]);
      expect(useStore.getState().runtime.webb.port).toBe(3001);
      await pass(2_300);
      expect(run.result).toEqual({ status: "ready" });
    }
  });

  it("a dev server that says where it moves to isn't ready before it's there", async () => {
    // The port is taken before the start, or by a service of the same stage just after.
    for (const [when, lastPort] of [
      ["before", { web: 3000 }],
      ["after", { web: 3000 }],
      ["after", undefined],
    ] as const) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      if (when === "before") taken(3000);
      await setup([service("db"), service("web"), service("api")], { stages: [["db", "web"], ["api"]], lastPort });
      start();
      await begun("web");
      if (when === "after") opens("db", 3000);
      print("web", "Port 3000 is in use by process 4242, using available port 3001 instead.");
      await pass(5_000);
      expect([...rust.started].sort(), when).toEqual(["db", "web"]);
      opens("web", 3001);
      await pass(300);
      expect(rust.started, when).toContain("api");
      expect(useStore.getState().runtime.web.port).toBe(3001);
      stopAll();
      rust.started.forEach((id) => emit(id, "stopped"));
    }
  });

  it("a service that says its port is taken isn't ready for staying up", async () => {
    for (const lastPort of [undefined, { web: 4000 }]) {
      taken(4000);
      useStore.setState({ runtime: {}, toasts: [] });
      rust.started = [];
      await setup([service("web"), service("api")], { stages: [["web"], ["api"]], lastPort });
      const run = start();
      await begun("web");
      print("web", "Error: listen EADDRINUSE: address already in use 0.0.0.0:4000"); // nodemon waits for a change
      print("web", "  code: 'EADDRINUSE',");
      await pass(61_000);
      const why = "web didn't become ready in 60 s. Port 4000 is already in use by another program.";
      expect(run.result).toEqual({ status: "failed", serviceId: "web", why, notStarted: ["api"] });
      expect(rust.started).toEqual(["web"]);

      // The port came free and it started after all.
      emit("web", "stopped");
      const again = start();
      await begun("web", 2);
      print("web", "Error: listen EADDRINUSE: address already in use 0.0.0.0:4000");
      await pass(3_000);
      opens("web", 4000);
      print("web", "Listening on http://localhost:4000");
      await pass(2_600);
      expect(again.result).toEqual({ status: "ready" });
      emit("web", "stopped");
    }
  });

  it("a service that quits without an error because its port is taken isn't ready", async () => {
    taken(3000);
    const line = "Something is already running on port 3000.";
    // The line can arrive a little after the news that it ended.
    const orders: [string, () => Promise<unknown>][] = [
      ["line first", async () => (print("web", line), await pass(50), emit("web", "exited", 0))],
      ["line last", async () => (emit("web", "exited", 0), await pass(80), print("web", line))],
      ["line at the last moment", async () => (emit("web", "exited", 0), await pass(490), print("web", line))],
    ];
    for (const lastPort of [undefined, { web: 3000 }]) {
      for (const [order, quit] of orders) {
        useStore.setState({ runtime: {}, toasts: [] });
        rust.started = [];
        await setup([service("web"), service("api")], { stages: [["web"], ["api"]], lastPort });
        const run = start();
        await begun("web");
        await quit();
        await pass(800);
        const why = "web finished early. Port 3000 is already in use by another program";
        expect(run.result, order).toEqual({ status: "failed", serviceId: "web", why, notStarted: ["api"] });

        // The port it couldn't have doesn't make it "up already" the next time.
        const again = start();
        await begun("web", 2);
        cancelGroupStart("g");
        expect(again.result).toBeUndefined();
      }
    }
  });

  it("one that quit without an error because its port is taken isn't up already, but a daemon that was there before is", async () => {
    const quits = ["Something is already running on port 3000.", "Port 3000 is in use, giving up"];
    for (const [line, up] of [...quits.map((quit) => [quit, false] as const), ["Containers are up", true] as const]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      await setup([service("web", { portHint: 3000 }), service("api")], { stages: [["web"], ["api"]] });
      taken(3000);
      await startService("web");
      print("web", line);
      emit("web", "exited", 0);
      clearLogs(["web"]); // that says nothing about the service
      const run = start();
      await pass(4_600);
      const failed = { status: "failed", serviceId: "web", why: "Port 3000 is already in use by another program", notStarted: ["api"] };
      expect(run.result, line).toEqual(up ? { status: "ready" } : failed);
      expect(rust.started, line).toEqual(up ? ["web", "api"] : ["web"]);
    }
  });

  it("a job that names what it waited for has done its work, and does it again the next time", async () => {
    taken(5432, 8080);
    await setup([service("migrate"), service("api")], { stages: [["migrate"], ["api"]] });
    for (let i = 1; i <= 2; i++) {
      const run = start();
      await begun("migrate", i);
      print("migrate", "wait-for-it.sh: localhost:5432 is available after 0 seconds");
      print("migrate", "Schema server at http://localhost:8080 is ready");
      emit("migrate", "exited", 0);
      await pass(2_900);
      expect(run.result).toEqual({ status: "ready" });
      emit("api", "stopped");
    }
  });

  it("a job that says what is there already has done its work", async () => {
    const logs = [
      ["LocalStack is ready at http://localhost:4566", "Queue already exists: http://localhost:4566/000000000000/emails"],
      ["Schema server at localhost:4566 is already up to date"],
      ["Server already started on port 4566"],
      ["wait-for-it.sh: localhost:4566 is available after 0 seconds", "Migrated localhost:4566, time taken: 1.2 s"],
    ];
    for (const lines of logs) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await setup([service("localstack", { portHint: 4566 }), service("init"), service("api")], { stages: [["localstack"], ["init"], ["api"]] });
      const run = start();
      await pass(100);
      opens("localstack", 4566);
      await begun("init");
      lines.forEach((line) => print("init", line));
      emit("init", "exited", 0);
      await pass(3_000);
      expect(run.result, lines[0]).toEqual({ status: "ready" });
      stopAll();
      ["localstack", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("a job that waited for another service to come up runs again the next time", async () => {
    await setup([service("db", { defaultCommand: "docker compose up" }), service("migrate")]); // both at once
    rust.unseen = new Set(["db"]);
    rust.containers = {};
    for (let i = 1; i <= 2; i++) {
      const run = start();
      await begun("migrate", i);
      rust.containers = { db: [[5432, 5432]] };
      taken(5432);
      print("db", "db-1 | listening on port 5432");
      print("migrate", "wait-for-it.sh: localhost:5432 is available after 3 seconds");
      emit("migrate", "exited", 0);
      await pass(2_600);
      expect(run.result).toEqual({ status: "ready" });
    }
  });

  it("a taken port of the run before says nothing about this one", async () => {
    await setup([service("web")]);
    await startService("web");
    emit("web", "crashed", 1);
    await pass(100);
    const run = start();
    await pass(50);
    print("web", "Error: listen EADDRINUSE: address already in use :::4000", Date.now() - 60);
    await pass(2_300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("doesn't take a neighbour's open port for its own", async () => {
    await setup([service("orders", { portHint: 4000 }), service("api", { portHint: 4000 })]);
    const run = start();
    await pass(100);
    print("orders", "listening on port 4000");
    opens("orders", 4000);
    await pass(3_000);
    expect(launch().waitingFor).toEqual(["api"]);
    print("api", "listening on port 4001");
    opens("api", 4001);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("gives up after 60 s and says what it was waiting for", async () => {
    const rules: [ReadyRule, string][] = [
      [{ kind: "port", port: 4000 }, "orders didn't become ready in 60 s. Waiting for port 4000."],
      [{ kind: "log", text: "listening" }, 'orders didn\'t become ready in 60 s. Waiting for its log to say "listening".'],
      [{ kind: "exit" }, "orders didn't become ready in 60 s. Waiting for it to finish."],
    ];
    for (const [ready, why] of rules) {
      useStore.setState({ runtime: {}, toasts: [] });
      await setup([service("orders")], { ready: { orders: ready } });
      const run = start();
      await pass(59_000);
      expect(run.result).toBeUndefined();
      await pass(1_300);
      expect(run.result).toEqual({ status: "failed", serviceId: "orders", why, notStarted: [] });
      expect(toasts()).toEqual([["Couldn't start all of Shop", why]]);
    }
  });

  it("doesn't fail one that stays up over what its log or its last time make us expect", async () => {
    const cases: [string, Parameters<typeof setup>[1], () => void, number][] = [
      ["a worker names what it can't reach yet", {}, () => print("orders", "Worker started, polling localhost:7233"), 0],
      ["it has a second server that we know nothing about", { lastPort: { orders: 3000 } }, () => opens("orders", 3001, 3002), 0],
      ["it was a server last time", { lastPort: { orders: 3000 } }, () => undefined, 0],
      ["it does without its metrics", {}, () => (print("orders", "Error: listen EADDRINUSE: address already in use :::9464"), opens("orders", 3001, 3002)), 0],
    ];
    for (const [what, opts, act] of cases) {
      useStore.setState({ runtime: {}, toasts: [] });
      rust.started = [];
      rust.ports.clear();
      await setup([service("orders"), service("api")], { stages: [["orders"], ["api"]], ...opts });
      const run = start();
      await pass(100);
      act();
      await pass(58_000);
      expect(rust.started, what).toEqual(["orders"]);
      await pass(4_500);
      expect(rust.started, what).toEqual(["orders", "api"]);
      expect(run.result, what).toEqual({ status: "ready" });
      ["orders", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("says so when it goes on with one that doesn't listen where its log or its last time make us expect it", async () => {
    // nodemon stays up when the server it runs can't start
    const cases: [string, Parameters<typeof setup>[1], () => void, string][] = [
      ["by its log", {}, () => print("orders", "Starting server on http://localhost:3000"), "Waiting for port 3000."],
      ["by its last time", { lastPort: { orders: 3000 } }, () => undefined, "Waiting for port 3000."],
      ["it is elsewhere", { lastPort: { orders: 3000 } }, () => opens("orders", 3001, 3002), "Waiting for port 3000. It listens on port 3001, 3002."],
    ];
    for (const [what, opts, act, doubt] of cases) {
      useStore.setState({ runtime: {}, toasts: [] });
      rust.started = [];
      rust.ports.clear();
      await setup([service("orders"), service("api")], { stages: [["orders"], ["api"]], ...opts });
      const run = start();
      await pass(100);
      act();
      await pass(59_000);
      expect(toasts(), what).toEqual([]);
      await pass(1_300);
      expect(rust.started, what).toEqual(["orders", "api"]);
      const detail = `${doubt} It's still running, so the start went on after 60 s.`;
      expect(toasts(), what).toEqual([["orders may not be ready", detail]]);
      expect(getLogs("orders").pop(), what).toMatchObject({ stream: "system", plain: `It may not be ready. ${detail}` });
      await pass(2_300);
      expect(run.result, what).toEqual({ status: "ready" });
      ["orders", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("never fails the next start over what an earlier one went on with", async () => {
    await setup([service("orders"), service("api")], { stages: [["orders"], ["api"]], lastPort: { orders: 3000 } });
    start();
    await pass(63_000);
    expect(rust.started).toEqual(["orders", "api"]);
    taken(3000);
    const again = start();
    await pass(300);
    expect(again.result).toEqual({ status: "ready" });
    expect(toasts().pop()).toEqual([
      "orders may not be ready",
      "Port 3000 is already in use by another program. It's still running, so the start went on after 60 s.",
    ]);
    // Restarted, it's a new run, which gets its own 60 s.
    void restartService("orders");
    emit("orders", "stopped");
    rust.ports.delete(3000);
    const restarted = start();
    await pass(50_000);
    expect(restarted.result).toBeUndefined();
    opens("orders", 3000);
    await pass(300);
    expect(restarted.result).toEqual({ status: "ready" });
  });

  it("one that names another port no longer wants the one it had last time, whoever has that now", async () => {
    taken(3000, 7233);
    await setup([service("jobs"), service("api")], { stages: [["jobs"], ["api"]], lastPort: { jobs: 3000 } });
    const run = start();
    await begun("jobs");
    print("jobs", "Worker started, polling localhost:7233");
    await pass(62_500);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("where it was last time says nothing about another command", async () => {
    for (const change of [() => setOverride("jobs", { command: "npm run worker" }), () => resetOverride("jobs")]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await setup([service("web", { portHint: 3000 }), service("jobs"), service("api")], { stages: [["web"], ["jobs"], ["api"]] });
      setOverride("jobs", { command: "npm run dev" });
      setOverride("jobs", { lastPort: 3000 });
      setOverride("jobs", { command: "npm run dev", ready: { kind: "auto" } }); // the same one
      expect(useStore.getState().config.workspaces[0].overrides.jobs.lastPort).toBe(3000);
      change();
      start();
      await pass(100);
      opens("web", 3000);
      await pass(3_000);
      expect(rust.started).toEqual(["web", "jobs", "api"]);
      stopAll();
      ["web", "jobs", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("nor does where the old command still is, when that runs on after a change", async () => {
    const lastPort = () => useStore.getState().config.workspaces[0].overrides.web.lastPort;
    await setup([service("web"), service("api")], { stages: [["web"], ["api"]] });
    for (const outside of [false, true]) {
      setOverride("web", { command: "npm run dev" });
      if (outside) startedOutside("web", (rust.pids.web = ++lastPid), "npm run dev");
      const first = start();
      await pass(100);
      opens("web", 3000);
      await pass(5_000);
      expect([first.result, lastPort()]).toEqual([{ status: "ready" }, 3000]);

      setOverride("web", { command: "npm run worker" });
      const again = start();
      await pass(5_000);
      expect([again.result, lastPort()]).toEqual([{ status: "ready" }, undefined]);
      expect(useStore.getState().runtime.web.port).toBe(3000);
      ["web", "api"].forEach((id) => emit(id, "stopped"));

      rust.started = [];
      const worker = start();
      await pass(2_600);
      expect(rust.started).toEqual(["web", "api"]);
      await pass(2_600);
      expect(worker.result).toEqual({ status: "ready" });
      ["web", "api"].forEach((id) => emit(id, "stopped"));
    }
  });

  it("explains a service that can't be started at all", async () => {
    await setup([service("db", { defaultCommand: null }), service("api")], { stages: [["db"], ["api"]] });
    const noCommand = start();
    await pass(0);
    expect(noCommand.result).toMatchObject({ serviceId: "db", why: "db has no start command", notStarted: ["api"] });

    await setup([service("api")]);
    rust.onStart = () => Promise.reject("folder not found: /w/api");
    const noFolder = start();
    await pass(0);
    expect(noFolder.result).toMatchObject({ serviceId: "api", why: "api couldn't start: folder not found: /w/api" });
  });

  it("a service stopped by hand ends the start", async () => {
    await setup([service("db", { portHint: 5432 }), service("api")], { stages: [["db"], ["api"]] });
    const run = start();
    await pass(100);
    void stopService("db");
    await pass(0);
    expect(run.result).toEqual({ status: "failed", serviceId: "db", why: "db was stopped", notStarted: ["api"] });
  });
});

describe("services that are already up", () => {
  it("already running services count as ready", async () => {
    await setup([service("db", { portHint: 5432 }), service("orders"), service("api")], {
      stages: [["db", "orders"], ["api"]],
      ready: { orders: { kind: "log", text: "listening" } },
    });
    await startService("db");
    await startService("orders");
    opens("db", 5432); // its own port, not another program's
    await pass(70_000);
    const run = start();
    await pass(0);
    // The log line may be long gone, so having been up for a while is enough.
    expect(rust.started).toEqual(["db", "orders", "api"]);
    await pass(2_300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("one that finished but left its port open is up, like the containers of docker compose up -d", async () => {
    const rules: Record<string, ReadyRule>[] = [{}, { db: { kind: "port", port: 5432 } }];
    for (const ready of rules) {
      useStore.setState({ runtime: {}, toasts: [] });
      rust.started = [];
      rust.ports.clear();
      await setup([service("db", { portHint: 5432 }), service("api")], { stages: [["db"], ["api"]], ready });
      const first = start();
      await pass(100);
      emit("db", "exited", 0);
      taken(5432);
      await pass(2_600);
      expect(first.result).toEqual({ status: "ready" });

      // "Start the rest" after a crash, then "Stop all" and "Start all".
      emit("api", "crashed", 1);
      const rest = start();
      await pass(2_600);
      expect(rest.result).toEqual({ status: "ready" });
      stopAll();
      emit("api", "stopped");
      const again = start();
      await pass(2_600);
      expect(again.result).toEqual({ status: "ready" });
      expect(rust.started).toEqual(["db", "api", "api", "api"]);

      // Its containers are gone: now it does have to start.
      rust.ports.clear();
      start();
      await pass(100);
      expect(rust.started).toEqual(["db", "api", "api", "api", "db"]);
      stopAll();
    }
  });

  it("one that finished and left a server running on the port it named is up, however often it's started", async () => {
    await setup([service("db"), service("api")], { stages: [["db"], ["api"]] });
    const first = start();
    await pass(100);
    print("db", 'listening on IPv4 address "127.0.0.1", port 5432'); // pg_ctl start
    taken(5432);
    emit("db", "exited", 0);
    await pass(2_600);
    expect(first.result).toEqual({ status: "ready" });

    stopAll();
    emit("api", "stopped");
    const again = start();
    await pass(2_600);
    expect(again.result).toEqual({ status: "ready" });
    expect(rust.started).toEqual(["db", "api", "api"]);

    // Started by hand, it runs again and says the same.
    await startService("db");
    print("db", 'listening on IPv4 address "127.0.0.1", port 5432');
    emit("db", "exited", 0);
    emit("api", "stopped");
    const byHand = start();
    await pass(2_600);
    expect(byHand.result).toEqual({ status: "ready" });
  });

  it("one that finishes with its remembered port open is up, even if that was open before", async () => {
    // Its containers were still there from before Auxin was opened.
    taken(5432);
    await setup([service("db")], { lastPort: { db: 5432 } });
    const run = start();
    await pass(3_000);
    expect(rust.started).toEqual(["db"]);
    expect(run.result).toBeUndefined();
    emit("db", "exited", 0);
    await pass(600); // its last lines could still say that the port is taken
    expect(run.result).toEqual({ status: "ready" });
  });

  it("one started by hand while its port was being checked isn't blocked by that port", async () => {
    await setup([service("db", { portHint: 5432 })]);
    vi.mocked(api.checkPort).mockImplementationOnce(() => new Promise((r) => setTimeout(() => r(true), 300)));
    const run = start();
    await startService("db");
    opens("db", 5432);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
    expect(rust.started).toEqual(["db"]);
  });

  it("one that finished isn't up because a neighbour has its port", async () => {
    await setup([service("db", { portHint: 5432 }), service("api")], { stages: [["db"]] });
    updateGroup("g", { serviceIds: ["db"] });
    await startService("db");
    emit("db", "exited", 0);
    await startService("api");
    print("api", "listening on port 5432");
    opens("api", 5432);
    const run = start();
    await pass(2_600);
    expect(run.result).toMatchObject({ status: "failed", why: "Port 5432 is already in use by api" });
  });

  it("one that is still booting is waited for", async () => {
    await setup([service("db", { portHint: 5432 }), service("api")], { stages: [["db"], ["api"]] });
    await startService("db");
    await pass(500);
    start();
    await pass(5_000);
    expect(rust.started).toEqual(["db"]);
    opens("db", 5432);
    await pass(300);
    expect(rust.started).toEqual(["db", "api"]);
  });

  it("one that is meant to finish has to, however long it has been running", async () => {
    await setup([service("db"), service("api")], { stages: [["db"], ["api"]], ready: { db: { kind: "exit" } } });
    await startService("db");
    await pass(70_000);
    start();
    await pass(1_000);
    expect(rust.started).toEqual(["db"]);
    emit("db", "exited", 0);
    await pass(0);
    expect(rust.started).toEqual(["db", "api"]);
  });

  it("one that is shutting down is started again once it's gone", async () => {
    await setup([service("db")]);
    await startService("db");
    void stopService("db");
    const run = start();
    await pass(1_000);
    expect(rust.started).toEqual(["db"]);
    emit("db", "stopped");
    await pass(0);
    expect(rust.started).toEqual(["db", "db"]);
    await pass(2_300);
    expect(run.result).toEqual({ status: "ready" });
  });
});

describe("a service that runs outside Auxin", () => {
  /** `auxin run` has started it in a terminal, and then its group starts. */
  async function outside(command: string, web: Partial<DetectedService> = {}, ready?: ReadyRule) {
    cancelGroupStart("g");
    useStore.setState({ runtime: {} });
    rust.started = [];
    rust.ports.clear();
    await setup([service("web", web), service("api")], { stages: [["web"], ["api"]], ready: ready && { web: ready } });
    rust.pids.web = ++lastPid;
    startedOutside("web", lastPid, command);
    return start();
  }
  const log: ReadyRule = { kind: "log", text: "listening" };
  const lastPort = () => useStore.getState().config.workspaces[0].overrides.web?.lastPort;

  it("is judged by its ports like any other, when it runs the command set here", async () => {
    // Its log can't be seen, so a rule about that comes down to the same.
    for (const ready of [undefined, log]) {
      for (const unseen of [false, true]) {
        const run = await outside("npm  start", { portHint: 4000 }, ready);
        rust.unseen = unseen || new Set();
        await pass(5_000);
        expect(rust.started).toEqual([]);
        opens("web", 4000);
        await pass(300);
        expect(rust.started).toEqual(["api"]);
        await pass(2_300);
        expect(run.result).toEqual({ status: "ready" });
        expect(useStore.getState().runtime.web.port).toBe(4000);
      }
    }
  });

  it("is ready where it is: its terminal may have given it another port", async () => {
    await outside("npm start", { portHint: 4000 });
    opens("web", 5000);
    await pass(1_700);
    expect(rust.started).toEqual([]);
    await pass(600);
    expect(rust.started).toEqual(["api"]);
    expect(useStore.getState().runtime.web.port).toBe(5000);
  });

  it("is shown on its own port as soon as that opens, and only that one is remembered", async () => {
    await outside("npm start", { portHint: 4000 });
    opens("web", 9090); // for metrics, or where its terminal told it to be
    await pass(5_000);
    expect(rust.started).toEqual(["api"]);
    expect([useStore.getState().runtime.web.port, lastPort()]).toEqual([9090, undefined]);
    opens("web", 4000);
    await pass(3_000);
    expect([useStore.getState().runtime.web.port, lastPort()]).toEqual([4000, 4000]);
  });

  it("says nothing about where it will be when Auxin starts it", async () => {
    await outside("npm start", { portHint: 4000 });
    opens("web", 9090);
    await pass(5_000);
    endedOutside("web", 130);
    emit("api", "stopped");
    rust.ports.clear();
    rust.started = [];
    start();
    await pass(100);
    opens("web", 9090);
    await pass(3_000);
    expect(rust.started).toEqual(["web"]);
    opens("web", 4000);
    await pass(300);
    expect(rust.started).toEqual(["web", "api"]);
  });

  it("isn't failed for a port that is only likely, but it is for one that something else has", async () => {
    for (const unseen of [false, true]) {
      await outside("npm start", { portHint: 4000 });
      rust.unseen = unseen || new Set();
      await pass(58_000);
      expect(rust.started).toEqual([]);
      await pass(2_500);
      expect(rust.started).toEqual(["api"]);
    }
    const run = await outside("npm start", { portHint: 4000 });
    rust.unseen = new Set();
    taken(4000);
    await pass(60_300);
    expect(run.result).toMatchObject({ serviceId: "web", why: "web didn't become ready in 60 s. Port 4000 is already in use by another program." });
  });

  it("is ready once it has stayed up, when it has another command or no known port", async () => {
    for (const [command, web] of [
      ["npm run worker", { portHint: 4000 }],
      ["npm run worker", { defaultCommand: "docker compose up" }],
      ["npm start", {}],
    ] as [string, Partial<DetectedService>][]) {
      rust.containers = {};
      await outside(command, web);
      await pass(1_700);
      expect(rust.started, command).toEqual([]);
      await pass(600);
      expect(rust.started, command).toEqual(["api"]);
    }
  });

  it("with a port rule, has to be on that port itself, whatever its command", async () => {
    rust.containers = {};
    await outside("npm run other", { defaultCommand: "docker compose up" }, { kind: "port", port: 4000 });
    taken(4000);
    await pass(5_000);
    expect(rust.started).toEqual([]);
    opens("web", 4000);
    await pass(300);
    expect(rust.started).toEqual(["api"]);
  });

  it("ends the start when it is stopped in its terminal", async () => {
    const run = await outside("npm start", { portHint: 4000 });
    await pass(1_000);
    endedOutside("web", 130);
    await pass(0);
    expect(run.result).toMatchObject({ serviceId: "web", why: "web was stopped", notStarted: ["api"] });
  });
});

describe("a service restarted while its group starts", () => {
  const goes = async (id: string) => {
    await pass(200);
    emit(id, "stopped");
    await pass(0);
  };

  it("has to be ready again before the next stage starts", async () => {
    const orders: string[][][] = [
      [["db", "cache"], ["api"]],
      [["db"], ["cache"], ["api"]],
    ];
    for (const stages of orders) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.ports.clear();
      await setup([service("db", { portHint: 5432 }), service("cache", { portHint: 6379 }), service("api")], { stages });
      const run = start();
      await pass(100);
      opens("db", 5432);
      await pass(1_000);
      expect(launch().waitingFor).toEqual(["cache"]);

      void restartService("db");
      await pass(0);
      expect([...launch().waitingFor].sort()).toEqual(["cache", "db"]);
      rust.ports.delete(5432);
      await goes("db");
      opens("cache", 6379);
      await pass(5_000);
      expect(rust.started).toEqual(["db", "cache", "db"]);
      expect(launch().waitingFor).toEqual(["db"]);

      opens("db", 5432);
      await pass(300);
      expect(rust.started).toEqual(["db", "cache", "db", "api"]);
      await pass(2_300);
      expect(run.result).toEqual({ status: "ready" });
      expect(toasts()).toEqual([]);
    }
  });

  it("can be one that wasn't ready yet, and gets its full time again, with the command it has now", async () => {
    await setup([service("db", { defaultCommand: "serve --port 4000" }), service("api")], { stages: [["db"], ["api"]] });
    const run = start();
    await pass(50_000);
    setOverride("db", { command: "serve --port 4001" });
    void restartService("db");
    await goes("db");
    await pass(50_000);
    expect(run.result).toBeUndefined();
    opens("db", 4001);
    await pass(300);
    expect(rust.started).toEqual(["db", "db", "api"]);
  });

  it("has to stay up as long again, however quickly it's back", async () => {
    const listed = vi.mocked(api.listeningPorts).getMockImplementation()!;
    vi.mocked(api.listeningPorts).mockImplementation(async (pids) => (await new Promise((r) => setTimeout(r, 50)), listed(pids)));
    onTestFinished(() => void vi.mocked(api.listeningPorts).mockImplementation(listed));
    await setup([service("db"), service("api")], { stages: [["db"], ["api"]] });
    rust.onStart = () => new Promise((r) => setTimeout(r, 20)); // so between two looks
    start();
    await pass(1_700);
    void restartService("db");
    await goes("db");
    await pass(1_900);
    expect(rust.started).toEqual(["db", "db"]);
    await pass(500);
    expect(rust.started).toEqual(["db", "db", "api"]);
  });

  it("ends the start when it doesn't come back", async () => {
    await setup([service("db"), service("cache", { portHint: 6379 }), service("api")], { stages: [["db", "cache"], ["api"]] });
    const crashes = start();
    await pass(3_000);
    void restartService("db");
    await goes("db");
    expect(crashes.result).toBeUndefined();
    emit("db", "crashed", 1);
    await pass(0);
    expect(crashes.result).toEqual({ status: "failed", serviceId: "db", why: "db crashed with exit code 1", notStarted: ["api"] });

    // It ignores the request to stop, so the restart gives up.
    emit("cache", "stopped");
    const hangs = start();
    await pass(3_000);
    void restartService("db");
    await pass(8_300);
    expect(hangs.result).toMatchObject({ serviceId: "db", why: "db was stopped" });
  });
});

describe("a service stopped or restarted at an awkward moment", () => {
  /** A start first lists the open ports, then has the process created. Either can take a while. */
  const slow: [string, () => void][] = [
    [
      "while the open ports are listed",
      () => {
        const listed = vi.mocked(api.openPorts).getMockImplementation()!;
        vi.mocked(api.openPorts).mockImplementation(async () => (await new Promise((r) => setTimeout(r, 100)), listed()));
        onTestFinished(() => void vi.mocked(api.openPorts).mockImplementation(listed));
      },
    ],
    ["while its process is created", () => creating(() => undefined)],
  ];
  /** Its process takes 100 ms to create, and `then` can still make that fail. */
  const creating = (then: () => void) => {
    const refuse = rust.onStart;
    rust.onStart = async (id) => (await new Promise((r) => setTimeout(r, 100)), then(), refuse(id));
  };
  const web = () => useStore.getState().runtime.web;

  beforeEach(async () => {
    rust.stopTakes = 200;
    rust.onStart = async (id) => {
      if (rust.pids[id]) throw `already running (pid ${rust.pids[id]})`;
    };
    await setup([service("web"), service("api")]);
  });

  it.each(slow)("a restart %s ends with one process, shown as running", async (_when, delay) => {
    delay();
    void startService("web");
    await pass(50);
    void restartService("web");
    await pass(3_000);
    expect(rust.pids.web).toBeDefined();
    expect(web()).toMatchObject({ status: "running", pid: rust.pids.web });
    expect(toasts()).toEqual([]);

    void stopService("web");
    await pass(300);
    expect(rust.pids.web).toBeUndefined();
    expect(web().status).toBe("stopped");
  });

  it.each(slow)("a stop %s is under way until no process can come of it", async (_when, delay) => {
    delay();
    const started = startService("web");
    await pass(50);
    void stopService("web");
    await pass(0);
    expect(web().status).toBe("stopping");
    // Nothing offers this now, and it changes nothing.
    void startService("web");
    await pass(3_000);
    expect(await started).toBe(false);
    expect(rust.pids.web).toBeUndefined();
    expect(web().status).toBe("stopped");
    expect(toasts()).toEqual([]);

    void startService("web");
    await pass(200);
    expect(rust.pids.web).toBeDefined();
    expect(web()).toMatchObject({ status: "running", pid: rust.pids.web });
  });

  it("one that couldn't have been started anyway is stopped, not crashed", async () => {
    creating(() => {
      throw "folder not found: /w/web";
    });
    void startService("web");
    await pass(50);
    void stopService("web");
    await pass(100);
    expect(web()).toMatchObject({ status: "stopped", error: undefined });
    expect(toasts()).toEqual([]);
  });

  it("isn't asked to stop twice: some take that as an order to quit at once", async () => {
    creating(() => undefined);
    void startService("web");
    await pass(50);
    void stopService("web");
    void stopService("web");
    await pass(3_000);
    expect(rust.stopped).toEqual(["web"]);
  });

  it("a stop ends a restart that is under way", async () => {
    rust.stopTakes = 2_000;
    const ways: [string, () => unknown][] = [
      ["stop", () => stopService("web")],
      ["stop all", () => stopAll()],
      ["stop some", () => stopAll(["web"])],
    ];
    for (const [name, stop] of ways) {
      rust.started = [];
      await startService("web");
      void restartService("web");
      await pass(500);
      void stop();
      await pass(10_000);
      expect(rust.started, name).toEqual(["web"]);
      expect(web().status, name).toBe("stopped");
    }
  });

  it("stopping others doesn't end it, and a second restart counts as one with it", async () => {
    rust.stopTakes = 2_000;
    await startService("web");
    void restartService("web");
    await pass(500);
    void restartService("web");
    stopAll(["api"]);
    await pass(10_000);
    expect(rust.started).toEqual(["web", "web"]);
    expect(web().status).toBe("running");
  });

  it("a restart asked for after the stop still happens", async () => {
    rust.stopTakes = 2_000;
    await startService("web");
    void restartService("web");
    await pass(500);
    void stopService("web");
    await pass(500);
    void restartService("web");
    await pass(10_000);
    expect(rust.started).toEqual(["web", "web"]);
    expect(web().status).toBe("running");
  });
});

describe("ending a start early", () => {
  const twoStages = () => setup([service("db", { portHint: 5432 }), service("api")], { stages: [["db"], ["api"]] });

  it("cancel starts nothing more and leaves running services alone", async () => {
    await twoStages();
    const run = start();
    await pass(100);
    cancelGroupStart("g");
    expect(launch()).toBeUndefined();
    await pass(0);
    expect(run.result).toEqual({ status: "cancelled" });
    opens("db", 5432);
    await pass(5_000);
    expect(rust.started).toEqual(["db"]);
    expect(rust.stopped).toEqual([]);
    expect(toasts()).toEqual([]);
    cancelGroupStart("g"); // nothing left to cancel
  });

  it("can be started again right after a cancel", async () => {
    await twoStages();
    const first = start();
    await pass(100);
    cancelGroupStart("g");
    const second = start();
    await pass(0);
    expect(first.result).toEqual({ status: "cancelled" });
    expect(launch()).toEqual({ stage: 1, of: 2, waitingFor: ["db"] });
    opens("db", 5432);
    await pass(3_000);
    expect(second.result).toEqual({ status: "ready" });
  });

  it("cancel in the very moment a running service turns out ready", async () => {
    await setup([service("db")]);
    await startService("db");
    await pass(70_000);
    const run = start();
    cancelGroupStart("g");
    await pass(0);
    expect(run.result).toEqual({ status: "cancelled" });
    expect(launch()).toBeUndefined();
  });

  it("stop all cancels the start", async () => {
    await twoStages();
    const run = start();
    await pass(100);
    stopAll();
    await pass(0);
    expect(run.result).toEqual({ status: "cancelled" });
    expect(rust.stopped).toEqual(["db"]);
    expect(toasts()).toEqual([]);
  });

  it("stop all is no failure of the services that were ready already", async () => {
    await setup([service("db"), service("api", { portHint: 3000 })]);
    const run = start();
    await pass(3_000);
    expect(launch().waitingFor).toEqual(["api"]);
    stopAll();
    await pass(0);
    expect(run.result).toEqual({ status: "cancelled" });
    expect(toasts()).toEqual([]);
  });

  it("stop all cancels only starts that involve the services it stops", async () => {
    await twoStages();
    start();
    await pass(100);
    stopAll(["something-else"]);
    expect(launch()).toBeDefined();
    stopAll(["api"]);
    expect(launch()).toBeUndefined();
  });

  it("stop all reaches a service whose process is only just being created", async () => {
    await twoStages();
    let created = () => undefined as void;
    rust.onStart = () => new Promise<void>((r) => (created = r));
    start();
    await pass(100);
    stopAll();
    await pass(100);
    expect(rust.stopped).toEqual([]);
    created();
    await pass(0);
    expect(rust.stopped).toEqual(["db"]);
  });

  it("stop all while a port is being checked keeps the service from starting", async () => {
    await twoStages();
    vi.mocked(api.checkPort).mockImplementationOnce(() => new Promise((r) => setTimeout(() => r(false), 300)));
    start();
    stopAll();
    await pass(1_000);
    expect(rust.started).toEqual([]);
  });

  it("switching workspace, or deleting the group, cancels it", async () => {
    const ways: [string, () => unknown][] = [
      ["open another", () => openWorkspace("/other")],
      ["forget this one", () => forgetWorkspace("w")],
      ["delete the group", () => deleteGroup("g")],
    ];
    for (const [name, leave] of ways) {
      useStore.setState({ runtime: {} });
      await twoStages();
      const run = start();
      await pass(100);
      void leave();
      await pass(0);
      expect(run.result, name).toEqual({ status: "cancelled" });
    }
  });
});

describe("opening a folder", () => {
  const listed = () => selectServices(useStore.getState()).map((s) => s.name);
  /** Scans end when the test says so, with these services or an error. */
  const heldScans = () => {
    const end: Record<string, (found: DetectedService[] | Error) => Promise<void>> = {};
    vi.mocked(api.scanWorkspace).mockImplementation(
      (root) =>
        new Promise((resolve, reject) => {
          end[root] = async (found) => {
            if (found instanceof Error) reject(found);
            else resolve(found);
            await pass(0);
          };
        }),
    );
    onTestFinished(() => void vi.mocked(api.scanWorkspace).mockImplementation(async () => rust.detected as DetectedService[]));
    return end;
  };

  it("a slow look at the folder you left changes nothing in the one you're in", async () => {
    await setup([]);
    const end = heldScans();
    for (const late of [[service("db")], new Error("gone")]) {
      void openWorkspace("/w");
      void openWorkspace("/other");
      await end["/w"](late);
      expect(useStore.getState()).toMatchObject({ detected: [], scanning: true, scanError: null });

      void openWorkspace("/w");
      void openWorkspace("/other");
      await end["/other"]([service("web")]);
      await end["/w"](late);
      expect(listed()).toEqual(["web"]);
      expect(useStore.getState()).toMatchObject({ scanning: false, scanError: null });
    }
  });

  it("says why it couldn't be looked at", async () => {
    await setup([]);
    const end = heldScans();
    void openWorkspace("/other");
    await end["/other"](new Error("no such folder"));
    expect(useStore.getState()).toMatchObject({ scanning: false, scanError: "Error: no such folder" });
  });

  it("nor once no folder is open any more", async () => {
    await setup([]);
    const end = heldScans();
    forgetWorkspace("w");
    forgetWorkspace("other");
    await end["/other"]([service("web")]);
    expect(useStore.getState()).toMatchObject({ detected: [], scanning: false });
  });

  it("the one that's open already is only looked at again, and a start in it goes on", async () => {
    await setup([service("db"), service("web")], { stages: [["db"], ["web"]] });
    const run = start();
    await pass(1_000);
    useStore.setState({ view: { type: "map" } });
    const end = heldScans();
    void openWorkspace("/w");
    expect(useStore.getState().view).toEqual({ type: "overview" });
    await pass(1_500);
    expect(rust.started).toEqual(["db", "web"]);
    await end["/w"]([service("db"), service("web"), service("api")]);
    expect(listed()).toEqual(["db", "web", "api"]);
    await pass(3_000);
    expect(run.result).toEqual({ status: "ready" });
  });
});

describe("a service changed while its group starts", () => {
  it("a rule applies from the next start", async () => {
    await setup([service("db", { portHint: 5432 }), service("api"), service("web")], { stages: [["db"], ["api"], ["web"]] });
    const run = start();
    await pass(1_000);
    setOverride("db", { ready: { kind: "log", text: "ready to accept" } });
    setOverride("api", { ready: { kind: "exit" } });
    await pass(3_000);
    expect(rust.started).toEqual(["db"]);
    opens("db", 5432);
    await pass(5_000);
    expect(run.result).toEqual({ status: "ready" });

    stopAll();
    for (const id of ["db", "api", "web"]) emit(id, "stopped");
    start();
    await pass(5_000);
    expect(rust.started).toEqual(["db", "api", "web", "db"]);
    print("db", "ready to accept connections");
    await pass(5_000);
    expect(launch().waitingFor).toEqual(["api"]);
  });

  it("a changed command counts from the moment its service is started", async () => {
    await setup([service("db", { portHint: 5432 }), service("api", { defaultCommand: "serve --port 3000" })], { stages: [["db"], ["api"]] });
    const run = start();
    await pass(1_000);
    setOverride("api", { command: "serve --port 3001" });
    opens("db", 5432);
    await pass(300);
    expect(vi.mocked(api.start).mock.lastCall?.[0]).toMatchObject({ id: "api", command: "serve --port 3001" });
    setOverride("api", { command: "serve --port 3002" }); // too late for this one
    opens("api", 3001);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("a start that runs out of time names what it was really waiting for", async () => {
    await setup([service("db")], { ready: { db: { kind: "port", port: 4000 } } });
    const run = start();
    await pass(1_000);
    setOverride("db", { ready: { kind: "log", text: "listening" } });
    print("db", "listening");
    await pass(60_000);
    expect(run.result).toMatchObject({ why: "db didn't become ready in 60 s. Waiting for port 4000." });
  });
});

describe("startGroup", () => {
  it("joins a start that is already under way", async () => {
    await setup([service("db")]);
    expect(startGroup("g")).toBe(startGroup("g"));
    await pass(2_300);
    expect(rust.started).toEqual(["db"]);
  });

  it("skips services that are no longer in the workspace", async () => {
    await setup([service("db")]);
    updateGroup("g", { serviceIds: ["gone", "db"], stages: [["gone"], ["db"]] });
    const run = start();
    await pass(0);
    expect(launch()).toEqual({ stage: 1, of: 1, waitingFor: ["db"] });
    await pass(2_300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("does nothing for a group that is gone", async () => {
    await setup([]);
    expect(await startGroup("nope")).toEqual({ status: "cancelled" });
  });

  it("copes with a port check that errors", async () => {
    await setup([service("db", { portHint: 5432 })]);
    vi.mocked(api.checkPort).mockRejectedValueOnce("bridge down").mockRejectedValueOnce("bridge down");
    opens("db", 5432);
    const run = start();
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });
});
