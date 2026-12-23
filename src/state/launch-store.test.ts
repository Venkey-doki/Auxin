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
  opts: { stages?: string[][]; ready?: Record<string, ReadyRule>; env?: Record<string, [string, string][]> } = {},
) {
  const overrides = Object.fromEntries(services.map((s) => [s.id, { ready: opts.ready?.[s.id], env: opts.env?.[s.id] }]));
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
  clearLogs(["db", "orders", "api"]);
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
