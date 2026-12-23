// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogEvent, StartSpec, StatusEvent } from "../lib/api";
import type { DetectedService, ReadyRule } from "../lib/types";

/** Stands in for the Rust side: which ports accept connections, what was started, and its events. */
const rust = vi.hoisted(() => ({
  open: new Set<number>(),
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
    checkPort: vi.fn(async (port: number) => rust.open.has(port)),
    start: vi.fn(async ({ id }: StartSpec) => {
      await rust.onStart(id);
      rust.started.push(id);
      if (rust.eventLag) setTimeout(() => emit(id, "running"), rust.eventLag);
      else emit(id, "running");
      return 1;
    }),
    stop: vi.fn(async (id: string) => {
      // As in Rust: there is nothing to stop until the process exists.
      if (!rust.started.includes(id)) throw "not running";
      rust.stopped.push(id);
      emit(id, "stopping");
    }),
  },
}));

import { api } from "../lib/api";
import { clearLogs } from "./logs";
import {
  boot,
  cancelGroupStart,
  deleteGroup,
  forgetWorkspace,
  openWorkspace,
  restartService,
  selectServices,
  setOverride,
  startGroup,
  startService,
  stopAll,
  stopService,
  updateGroup,
  useStore,
} from "./store";

const emit = (id: string, status: StatusEvent["status"], code: number | null = null) => rust.status({ id, status, pid: 1, code, ts: Date.now() });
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
  vi.useFakeTimers();
  rust.open.clear();
  rust.started = [];
  rust.stopped = [];
  rust.onStart = async () => undefined;
  rust.eventLag = 0;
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

    rust.open.add(4000);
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
    rust.open.add(9229);
    print("orders", "Debugger listening on ws://127.0.0.1:9229/6c1f");
    await pass(3_000);
    expect(run.result).toBeUndefined();
    rust.open.add(4000);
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
    rust.open.add(5432);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("looks for the port the user set on the service, not the one in its .env", async () => {
    rust.open.add(3000); // the first service, which has the same .env
    await setup([service("a", { portHint: 3000 }), service("b", { portHint: 3000, defaultCommand: "serve --port 3002" })], { env: { a: [["PORT", "3001"]] } });
    const run = start();
    await pass(100);
    expect(rust.started).toEqual(["a", "b"]);
    rust.open.add(3001).add(3002);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("doesn't take the port of something the service uses for its own", async () => {
    rust.open.add(5432).add(6379);
    await setup([
      service("orders", { portHint: 3000, defaultCommand: "DB_PORT=5432 node server.js" }),
      service("api", { defaultCommand: "REDIS_PORT=6379 PORT=3001 node server.js" }),
    ]);
    const run = start();
    await pass(3_000);
    expect(rust.started).toEqual(["orders", "api"]);
    expect(launch().waitingFor).toEqual(["orders", "api"]);
    rust.open.add(3000).add(3001);
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });
});

describe("ready: a port that is only likely", () => {
  it("isn't waited for: DB_PORT= may be all there is", async () => {
    rust.open.add(5432);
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
    ];
    for (const [command, outside, inside] of commands) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.open.clear();
      await setup([docker("db", command), service("api")], { stages: [["db"], ["api"]] });
      const run = start();
      await pass(100);
      print("db", `listening on IPv4 address "0.0.0.0", port ${inside}`);
      expect(useStore.getState().runtime.db.port, command).toBe(outside);
      if (inside !== outside) rust.open.add(inside); // a local server, the usual reason to publish elsewhere
      await pass(3_000);
      expect(rust.started, command).toEqual(["db"]);
      rust.open.add(outside);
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

  it("docker compose up: what a container announces is enough, as it may be published on another port", async () => {
    rust.open.add(5432); // a local Postgres; the container's is published on 5433
    await setup([docker("db", "docker compose up"), service("api")], { stages: [["db"], ["api"]], lastPort: { db: 5432 } });
    const run = start();
    await pass(5_000);
    expect(rust.started).toEqual(["db"]);
    rust.open.clear();
    print("db", 'db-1  | LOG:  listening on IPv4 address "0.0.0.0", port 5432');
    await pass(2_600);
    expect(rust.started).toEqual(["db", "api"]);
    expect(run.result).toEqual({ status: "ready" });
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
    rust.open.add(5432);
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
        rust.open.clear();
        await setup([service("db"), service("cache", { portHint: 6379 }), service("api", { portHint: 3000 })], { stages });
        const run = start();
        await pass(3_000); // "db" counts as ready after 2 s, "cache" is still getting there
        expect(launch().waitingFor, how).not.toContain("db");
        void goDown();
        await pass(0);
        expect(run.result, how).toEqual({ status: "failed", serviceId: "db", why, notStarted });
        expect(launch()).toBeUndefined();
        rust.open.add(6379);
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
    rust.open.add(3000);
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
    rust.open.add(4000);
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
    rust.open.add(4000);
    await setup([service("orders", { portHint: 4000 })]);
    await startService("orders");
    emit("orders", "stopped"); // the shell is gone, its child still closing connections
    start();
    await pass(1_000);
    expect(rust.started).toEqual(["orders"]);
    rust.open.delete(4000);
    await pass(300);
    expect(rust.started).toEqual(["orders", "orders"]);

    emit("orders", "stopped");
    cancelGroupStart("g");
    rust.open.add(4000);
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
    rust.open.add(4000);
    const run = start();
    await pass(5_000);
    expect(run.result).toMatchObject({ serviceId: "orders", why: "Port 4000 is already in use by api" });
  });

  it("starts a service whose port is only remembered from last time, as it may move to another", async () => {
    await setup([service("web"), service("admin"), service("api")], { stages: [["web"], ["admin"], ["api"]], lastPort: { web: 5173, admin: 5173 } });
    const run = start();
    await pass(100);
    rust.open.add(5173);
    print("web", "Local: http://localhost:5173/");
    await pass(3_000);
    expect(rust.started).toEqual(["web", "admin"]);
    expect(launch().waitingFor).toEqual(["admin"]);
    rust.open.add(5174);
    print("admin", "Local: http://localhost:5174/");
    await pass(300);
    expect(rust.started).toEqual(["web", "admin", "api"]);
    await pass(2_300);
    expect(run.result).toEqual({ status: "ready" });
  });

  it("never calls it ready for what another program has on the remembered port", async () => {
    rust.open.add(5173);
    const remembered = () => setup([service("web")], { lastPort: { web: 5173 } });
    await remembered();
    const moved = start();
    await pass(10_000);
    expect(rust.started).toEqual(["web"]);
    expect(moved.result).toBeUndefined();
    rust.open.add(5174);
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
    expect(silent.result).toMatchObject({ why: "web didn't become ready in 60 s. Waiting for it to say which port it uses." });

    // The other program went away in time after all.
    emit("web", "stopped");
    await remembered();
    const same = start();
    await pass(3_000);
    print("web", "Local: http://localhost:5173/");
    await pass(300);
    expect(same.result).toEqual({ status: "ready" });
  });

  it("follows a dev server that moves on because its usual port is taken", async () => {
    for (const lastPort of [undefined, { webb: 3000 }]) {
      useStore.setState({ runtime: {} });
      rust.started = [];
      rust.open.clear();
      await setup([service("web"), service("webb"), service("api")], { stages: [["web"], ["webb"], ["api"]], lastPort });
      const run = start();
      await pass(100);
      rust.open.add(3000);
      print("web", "- Local:        http://localhost:3000");
      await begun("webb");
      print("webb", "Port 3000 is in use by process 4242, using available port 3001 instead.");
      print("webb", "- Local:        http://localhost:3001");
      await pass(5_000);
      expect(rust.started).toEqual(["web", "webb"]);
      rust.open.add(3001);
      await pass(300);
      expect(rust.started).toEqual(["web", "webb", "api"]);
      expect(useStore.getState().runtime.webb.port).toBe(3001);
      await pass(2_300);
      expect(run.result).toEqual({ status: "ready" });
    }
  });

  it("a service that says its port is taken isn't ready for staying up", async () => {
    rust.open.add(4000);
    for (const lastPort of [undefined, { web: 4000 }]) {
      useStore.setState({ runtime: {}, toasts: [] });
      rust.started = [];
      await setup([service("web"), service("api")], { stages: [["web"], ["api"]], lastPort });
      const run = start();
      await begun("web");
      print("web", "Error: listen EADDRINUSE: address already in use 0.0.0.0:4000"); // nodemon waits for a change
      print("web", "  code: 'EADDRINUSE',");
      await pass(61_000);
      const why =
        'web didn\'t become ready in 60 s. Waiting for it to say which port it uses. Its log says "Error: listen EADDRINUSE: address already in use 0.0.0.0:4000".';
      expect(run.result).toEqual({ status: "failed", serviceId: "web", why, notStarted: ["api"] });
      expect(rust.started).toEqual(["web"]);

      // The port came free and it started after all.
      emit("web", "stopped");
      const again = start();
      await begun("web", 2);
      print("web", "Error: listen EADDRINUSE: address already in use 0.0.0.0:4000");
      await pass(3_000);
      print("web", "Listening on http://localhost:4000");
      await pass(2_600);
      expect(again.result).toEqual({ status: "ready" });
      emit("web", "stopped");
    }
  });

  it("a service that quits without an error because its port is taken isn't ready", async () => {
    rust.open.add(3000);
    const line = "Something is already running on port 3000.";
    // The line can arrive a little after the news that it ended.
    const orders: [string, () => Promise<unknown>][] = [
      ["line first", async () => (print("web", line), await pass(50), emit("web", "exited", 0))],
      ["line last", async () => (emit("web", "exited", 0), await pass(80), print("web", line))],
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
        const why = `web finished early. Its log says "Something is already running on port 3000".`;
        expect(run.result, order).toEqual({ status: "failed", serviceId: "web", why, notStarted: ["api"] });

        // The port it couldn't have doesn't make it "up already" the next time.
        const again = start();
        await begun("web", 2);
        cancelGroupStart("g");
        expect(again.result).toBeUndefined();
      }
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
    rust.open.add(4000);
    await pass(3_000);
    expect(launch().waitingFor).toEqual(["api"]);
    print("api", "listening on port 4001");
    rust.open.add(4001);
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
    rust.open.add(5432); // its own port, not another program's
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
      rust.open.clear();
      await setup([service("db", { portHint: 5432 }), service("api")], { stages: [["db"], ["api"]], ready });
      const first = start();
      await pass(100);
      emit("db", "exited", 0);
      rust.open.add(5432);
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
      rust.open.clear();
      start();
      await pass(100);
      expect(rust.started).toEqual(["db", "api", "api", "api", "db"]);
      stopAll();
    }
  });

  it("one that finishes with its remembered port open is up, even if that was open before", async () => {
    // Its containers were still there from before Auxin was opened.
    rust.open.add(5432);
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
    rust.open.add(5432);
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
    rust.open.add(5432);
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
    rust.open.add(5432);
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
      rust.open.clear();
      await setup([service("db", { portHint: 5432 }), service("cache", { portHint: 6379 }), service("api")], { stages });
      const run = start();
      rust.open.add(5432);
      await pass(1_000);
      expect(launch().waitingFor).toEqual(["cache"]);

      void restartService("db");
      await pass(0);
      expect([...launch().waitingFor].sort()).toEqual(["cache", "db"]);
      rust.open.delete(5432);
      await goes("db");
      rust.open.add(6379);
      await pass(5_000);
      expect(rust.started).toEqual(["db", "cache", "db"]);
      expect(launch().waitingFor).toEqual(["db"]);

      rust.open.add(5432);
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
    rust.open.add(4001);
    await pass(300);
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
    rust.open.add(5432);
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
    rust.open.add(5432);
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

describe("a service changed while its group starts", () => {
  it("a rule applies from the next start", async () => {
    await setup([service("db", { portHint: 5432 }), service("api"), service("web")], { stages: [["db"], ["api"], ["web"]] });
    const run = start();
    await pass(1_000);
    setOverride("db", { ready: { kind: "log", text: "ready to accept" } });
    setOverride("api", { ready: { kind: "exit" } });
    await pass(3_000);
    expect(rust.started).toEqual(["db"]);
    rust.open.add(5432);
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
    rust.open.add(5432);
    await pass(300);
    expect(vi.mocked(api.start).mock.lastCall?.[0]).toMatchObject({ id: "api", command: "serve --port 3001" });
    setOverride("api", { command: "serve --port 3002" }); // too late for this one
    rust.open.add(3001);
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
    rust.open.add(5432);
    const run = start();
    await pass(300);
    expect(run.result).toEqual({ status: "ready" });
  });
});
