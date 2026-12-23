// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ControlRequest, LogEvent, StartSpec, StatusEvent } from "../lib/api";
import type { DetectedService } from "../lib/types";

interface Reply {
  event?: string;
  data?: unknown;
  ok?: boolean;
  result?: unknown;
  error?: { code: string; message: string; suggestions?: string[]; data?: unknown };
}

/** Stands in for the Rust side: services, their logs, and the connections of the `auxin` command. */
const rust = vi.hoisted(() => ({
  config: "",
  detected: [] as unknown[],
  open: new Set<number>(),
  started: [] as string[],
  stopped: [] as string[],
  /** Requests that are gone before the window starts on them. */
  gone: new Set<number>(),
  replies: new Map<number, Reply[][]>(),
  /** Holds replies up, as a client that doesn't read does. */
  room: Promise.resolve(),
  problem: null as string | null,
  logs: (_lines: LogEvent[]) => undefined as void,
  status: (_ev: StatusEvent) => undefined as void,
  control: (_r: ControlRequest) => undefined as void,
  closed: (_call: number) => undefined as void,
}));

vi.mock("../lib/api", () => ({
  api: {
    otelStatus: vi.fn(async () => ({ port: 4318, fallback: false, error: null, spans: 0 })),
    loadConfig: vi.fn(async () => rust.config),
    saveConfig: vi.fn(async () => undefined),
    scanWorkspace: vi.fn(async () => rust.detected),
    running: vi.fn(async () => []),
    onLogs: vi.fn(async (cb: typeof rust.logs) => void (rust.logs = cb)),
    onStatus: vi.fn(async (cb: typeof rust.status) => void (rust.status = cb)),
    checkPort: vi.fn(async (port: number) => rust.open.has(port)),
    start: vi.fn(async ({ id }: StartSpec) => {
      rust.started.push(id);
      emit(id, "running");
      return 1;
    }),
    stop: vi.fn(async (id: string) => {
      rust.stopped.push(id);
      emit(id, "stopping");
    }),
    controlReady: vi.fn(async () => rust.problem),
    controlTake: vi.fn(async (call: number) => !rust.gone.has(call)),
    controlReply: vi.fn(async (call: number, replies: Reply[], _last: boolean) => {
      await rust.room;
      if (rust.gone.has(call)) return false;
      rust.replies.get(call)!.push(replies);
      return true;
    }),
    onControl: vi.fn(async (cb: typeof rust.control) => void (rust.control = cb)),
    onControlClosed: vi.fn(async (cb: typeof rust.closed) => void (rust.closed = cb)),
  },
}));

import { api } from "../lib/api";
import { initControl } from "./control";
import { clearLogs, getLogs } from "./logs";
import { boot, cancelGroupStart, forgetWorkspace, openWorkspace, restartService, setOverride, startGroup, startService, stopAll, useStore } from "./store";

const emit = (id: string, status: StatusEvent["status"], code: number | null = null) => rust.status({ id, status, pid: 7, code, ts: Date.now() });
const print = (id: string, ...texts: string[]) => rust.logs(texts.map((text) => ({ id, stream: "stdout", text, ts: Date.now() })));
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const log = (service: string, text: string) => ({ event: "log", data: { service, stream: "stdout", text, ts: expect.any(Number) as number } });
const launch = () => useStore.getState().launches.g;

const service = (name: string, extra: Partial<DetectedService> = {}): DetectedService => ({
  id: `/w/${name}`,
  name,
  path: `/w/${name}`,
  kind: "node",
  framework: null,
  suggestions: [],
  defaultCommand: "npm start",
  venv: null,
  portHint: null,
  ...extra,
});

const IDS = ["/w/db", "/w/orders", "/w/web"];

/** db, orders and web, and a group "Checkout" that starts db before orders. */
async function open(detected = [service("db"), service("orders"), service("web")]) {
  const groups = [{ id: "g", name: "Checkout", serviceIds: ["/w/db", "/w/orders", "/w/deleted"], layout: "columns", stages: [["/w/db"], ["/w/orders"]] }];
  const workspace = { id: "w", root: "/w", name: "shop", overrides: {}, manual: [], hidden: [], groups };
  rust.config = JSON.stringify({ version: 1, activeWorkspaceId: "w", workspaces: [workspace] });
  rust.detected = detected;
  await boot();
  await initControl();
}

let calls = 0;

/** Sends a command as the `auxin` command does, and collects the replies. */
function ask(cmd: string, args: Record<string, unknown> = {}) {
  const call = ++calls;
  const batches: Reply[][] = [];
  rust.replies.set(call, batches);
  rust.control({ call, cmd, args });
  return {
    call,
    batches,
    replies: () => batches.flat(),
    /** The client hangs up. */
    leave: () => {
      rust.gone.add(call);
      rust.closed(call);
    },
  };
}

/** The error a command ends with. */
async function refused(cmd: string, args?: Record<string, unknown>) {
  const asked = ask(cmd, args);
  await pass(0);
  expect(asked.replies()).toHaveLength(1);
  expect(asked.replies()[0].ok).toBe(false);
  return asked.replies()[0].error!;
}

beforeEach(() => {
  vi.useFakeTimers();
  rust.open.clear();
  rust.gone.clear();
  rust.started = [];
  rust.stopped = [];
  rust.room = Promise.resolve();
  rust.problem = null;
  useStore.setState({ runtime: {}, toasts: [], detected: [], view: { type: "overview" } });
});

afterEach(async () => {
  stopAll();
  // Ends the runs outside Auxin as well.
  rust.replies.forEach((_, call) => rust.closed(call));
  IDS.forEach((id) => emit(id, "stopped"));
  await pass(60_000);
  clearLogs(IDS);
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("up", () => {
  it("starts a group in its order and reports every step", async () => {
    await open();
    const up = ask("up", { target: "checkout" });
    await pass(100);
    expect(rust.started).toEqual(["/w/db"]);
    expect(up.replies()).toEqual([{ event: "stage", data: { stage: 1, of: 2, services: ["db"] } }]);
    expect(launch()).toMatchObject({ stage: 1, of: 2 });

    await pass(5000);
    expect(up.replies().slice(1)).toEqual([
      { event: "ready", data: { service: "db" } },
      { event: "stage", data: { stage: 2, of: 2, services: ["orders"] } },
      { event: "ready", data: { service: "orders" } },
      { ok: true, result: { services: ["db", "orders"] } },
    ]);
    expect(vi.mocked(api.controlReply).mock.lastCall?.[2]).toBe(true);
  });

  it("is the same start as the button's: it joins one under way, and leaves it running when the client goes", async () => {
    await open();
    void startGroup("g");
    await pass(100);
    const up = ask("up", { target: "Checkout" });
    const leaver = ask("up", { target: "Checkout" });
    await pass(100);
    leaver.leave();
    await pass(5000);
    expect(rust.started).toEqual(["/w/db", "/w/orders"]);
    expect(up.replies()[0]).toEqual({ event: "stage", data: { stage: 1, of: 2, services: ["db"] } });
    expect(up.replies()[4]).toEqual({ ok: true, result: { services: ["db", "orders"] } });
  });

  it("starts nothing more once the client that asked has gone", async () => {
    await open();
    const up = ask("up", { target: "checkout" });
    await pass(100);
    up.leave();
    await pass(10_000);
    expect(rust.started).toEqual(["/w/db"]);
    expect(launch()).toBeUndefined();
    expect(rust.stopped).toEqual([]);
  });

  it("starts one service, whatever the case of its name, and waits for it", async () => {
    await open();
    const up = ask("up", { target: "ORDERS" });
    await pass(1000);
    expect(up.replies()).toEqual([{ event: "stage", data: { stage: 1, of: 1, services: ["orders"] } }]);
    await pass(5000);
    expect(up.replies()[2]).toEqual({ ok: true, result: { services: ["orders"] } });
    expect(rust.started).toEqual(["/w/orders"]);
  });

  it("without a name starts every service that has a command", async () => {
    await open([service("db"), service("orders"), service("notes", { defaultCommand: null })]);
    const up = ask("up");
    await pass(5000);
    expect(rust.started).toEqual(["/w/db", "/w/orders"]);
    expect(up.replies()[3]).toEqual({ ok: true, result: { services: ["db", "orders"] } });
  });

  it("names the service that failed and those that weren't started", async () => {
    await open();
    const up = ask("up", { target: "checkout" });
    await pass(100);
    emit("/w/db", "crashed", 3);
    await pass(100);
    expect(up.replies()[1]).toEqual({
      ok: false,
      error: {
        code: "start_failed",
        message: "db crashed with exit code 3",
        data: { service: "db", why: "db crashed with exit code 3", notStarted: ["orders"] },
      },
    });
  });

  it("names a single service in the app's own notice", async () => {
    await open([service("db", { defaultCommand: null })]);
    const up = ask("up", { target: "db" });
    await pass(100);
    expect(up.replies()[1].error?.data).toEqual({ service: "db", why: "db has no start command", notStarted: [] });
    expect(useStore.getState().toasts).toMatchObject([{ title: "Couldn't start db", detail: "db has no start command" }]);
  });

  it("says when the start was cancelled in the app", async () => {
    await open();
    const up = ask("up", { target: "checkout" });
    await pass(100);
    cancelGroupStart("g");
    await pass(100);
    expect(up.replies()[1].error?.code).toBe("cancelled");
  });
});

describe("down", () => {
  it("stops what runs, and answers once it has stopped", async () => {
    await open();
    ask("up");
    await pass(5000);
    emit("/w/web", "exited", 0);
    const down = ask("down");
    await pass(1000);
    expect(rust.stopped).toEqual(["/w/db", "/w/orders"]);
    expect(down.replies()).toEqual([]);
    emit("/w/db", "stopped");
    emit("/w/orders", "stopped");
    await pass(0);
    expect(down.replies()).toEqual([{ ok: true, result: { services: ["db", "orders"] } }]);
  });

  it("stops only the group or service it was asked to, and a start of it", async () => {
    await open();
    ask("up", { target: "web" });
    const up = ask("up", { target: "checkout" });
    await pass(100);
    const down = ask("down", { target: "checkout" });
    await pass(100);
    emit("/w/db", "stopped");
    await pass(5000);
    expect(down.replies()).toEqual([{ ok: true, result: { services: ["db"] } }]);
    expect(rust.stopped).toEqual(["/w/db"]);
    expect(rust.started).toEqual(["/w/web", "/w/db"]);
    expect(up.replies()[1].ok).toBe(false);
  });

  it("says when nothing was running, and when something won't stop", async () => {
    await open();
    const idle = ask("down");
    await pass(0);
    expect(idle.replies()).toEqual([{ ok: true, result: { services: [] } }]);

    emit("/w/web", "running");
    const stuck = ask("down");
    await pass(60_000);
    expect(stuck.replies()).toEqual([{ ok: false, error: { code: "internal", message: "Still running: web" } }]);
  });
});

describe("status", () => {
  it("lists groups and services by name, with null for what isn't known", async () => {
    await open([service("db"), service("orders")]);
    emit("/w/db", "running");
    print("/w/db", "Listening on http://localhost:5000");
    emit("/w/orders", "running");
    emit("/w/orders", "crashed", 1);
    const status = ask("status");
    await pass(0);
    const none = { port: null, pid: null, startedAt: null, external: false };
    expect(status.replies()).toEqual([
      {
        ok: true,
        result: {
          workspace: { name: "shop", root: "/w" },
          groups: [{ id: "g", name: "Checkout", services: ["db", "orders"] }],
          services: [
            { ...none, id: "/w/db", name: "db", status: "running", port: 5000, pid: 7, startedAt: Date.now() },
            { ...none, id: "/w/orders", name: "orders", status: "crashed" },
          ],
          otel: { port: 4318 },
        },
      },
    ]);
  });

  it("works without a workspace, unlike the commands that need one", async () => {
    await open();
    forgetWorkspace("w");
    const status = ask("status");
    await pass(0);
    expect(status.replies()[0].result).toMatchObject({ workspace: null, groups: [], services: [] });
    for (const cmd of ["up", "down", "logs"]) expect((await refused(cmd, { follow: false, tail: 5 })).code).toBe("no_workspace");
  });
});

describe("logs", () => {
  it("shows the last lines of all services together", async () => {
    await open();
    print("/w/db", "one", "two");
    print("/w/web", "three");
    print("/w/db", "four");
    const logs = ask("logs", { follow: false, tail: 3 });
    const group = ask("logs", { target: "checkout", follow: false, tail: 100 });
    const none = ask("logs", { follow: false, tail: 0 });
    await pass(0);
    expect(logs.replies()).toEqual([log("db", "two"), log("web", "three"), log("db", "four"), { ok: true, result: {} }]);
    expect(group.replies()).toEqual([log("db", "one"), log("db", "two"), log("db", "four"), { ok: true, result: {} }]);
    expect(none.replies()).toEqual([{ ok: true, result: {} }]);
  });

  it("follows until the client leaves", async () => {
    await open();
    print("/w/db", "before");
    const logs = ask("logs", { target: "db", follow: true, tail: 0 });
    await pass(0);
    expect(logs.replies()).toEqual([]);
    print("/w/web", "someone else");
    print("/w/db", "after");
    await pass(0);
    expect(logs.replies()).toEqual([log("db", "after")]);

    logs.leave();
    const sent = vi.mocked(api.controlReply).mock.calls.length;
    print("/w/db", "too late");
    await pass(0);
    expect(logs.replies()).toEqual([log("db", "after")]);
    expect(vi.mocked(api.controlReply).mock.calls.length).toBeLessThanOrEqual(sent + 1);
  });

  it("sends what has piled up in one go once a slow client reads again", async () => {
    await open();
    let read = () => {};
    rust.room = new Promise((resolve) => (read = resolve));
    const logs = ask("logs", { follow: true, tail: 0 });
    await pass(0);
    for (const text of ["1", "2", "3", "4"]) {
      print("/w/db", text);
      await pass(10);
    }
    expect(vi.mocked(api.controlReply)).toHaveBeenCalledTimes(1);
    read();
    await pass(0);
    expect(logs.batches).toEqual([[log("db", "1")], [log("db", "2"), log("db", "3"), log("db", "4")]]);
  });
});

describe("run.env", () => {
  const env = async (args: Record<string, unknown>) => {
    const asked = ask("run.env", args);
    await pass(0);
    return asked.replies()[0].result as { service: { id: string; name: string } | null; env: [string, string][] };
  };
  const nameIn = async (cwd: string) => (await env({ cwd })).service?.name;

  it("goes by the folder: the service's own, or one inside it", async () => {
    await open([service("orders"), service("orders-api"), service("admin", { id: "/w/orders/admin", path: "/w/orders/admin" })]);
    expect((await env({ cwd: "/w/orders" })).service).toEqual({ id: "/w/orders", name: "orders" });
    expect(await nameIn("/w/orders/src/db")).toBe("orders");
    expect(await nameIn("/w/orders/admin/src")).toBe("admin");
    expect(await nameIn("/w/orders-api")).toBe("orders-api");
    expect(await nameIn("/w")).toBeUndefined();
    expect(await nameIn("/elsewhere")).toBeUndefined();
  });

  it("knows the working folder a service was given, and asks for a name when that fits several", async () => {
    await open();
    setOverride("/w/db", { cwd: "/w/infra" });
    expect(await nameIn("/w/infra")).toBe("db");
    setOverride("/w/orders", { cwd: "/w/web" });
    expect(await nameIn("/w/web")).toBe("web");
    setOverride("/w/orders", { cwd: "/w/infra" });
    const error = await refused("run.env", { cwd: "/w/infra" });
    expect(error).toMatchObject({ code: "bad_args", message: expect.stringContaining("--name") as string });
  });

  it("goes by the name instead when there is one, and never takes a group for a service", async () => {
    await open();
    expect((await env({ cwd: "/w/db", name: "ORDERS" })).service?.name).toBe("orders");
    expect(await refused("run.env", { cwd: "/w/db", name: "order" })).toEqual({
      code: "unknown_target",
      message: 'There is no service called "order" in shop.',
      suggestions: ["orders"],
    });
    expect((await refused("run.env", { cwd: "/w/db", name: "checkout" })).code).toBe("unknown_target");
    setOverride("/w/web", { name: "Orders" });
    expect((await env({ cwd: "/w/db", name: "orders" })).service?.id).toBe("/w/orders");
    expect((await refused("run.env", { cwd: "/w/db", name: "ORDERS" })).code).toBe("bad_args");
  });

  it("gives the tracing variables Auxin would start it with, and nothing else set on it", async () => {
    await open([service("orders", { otel: true }), service("planner", { langfuse: true }), service("web")]);
    const own: [string, string][] = [
      ["DATABASE_URL", "postgres://secret"],
      [" OTEL_SERVICE_NAME ", "orders-svc"],
      ["", ""],
    ];
    setOverride("/w/orders", { env: own });
    setOverride("/w/planner", { langfuse: "receive" });
    expect((await env({ cwd: "/w/orders" })).env).toEqual([
      ["OTEL_SERVICE_NAME", "orders-svc"],
      ["OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:4318"],
      ["OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf"],
      ["OTEL_BSP_SCHEDULE_DELAY", "200"],
    ]);
    const planner = new Map((await env({ cwd: "/w/planner" })).env);
    expect(planner.get("LANGFUSE_BASE_URL")).toBe("http://127.0.0.1:4318");
    expect(planner.has("OTEL_EXPORTER_OTLP_ENDPOINT")).toBe(false);
    // Its switch is off, as Auxin found no SDK.
    expect((await env({ cwd: "/w/web" })).env).toEqual([]);
  });

  it("never sends a service's Langfuse traffic through Auxin, which may close first", async () => {
    await open([service("planner", { langfuse: true, langfuseKeys: true })]);
    setOverride("/w/planner", { langfuse: "proxy" });
    expect((await env({ cwd: "/w/planner" })).env).toEqual([]);
  });

  it("has traces sent from any other folder too, without a name for them", async () => {
    await open();
    expect(await env({ cwd: "/elsewhere" })).toEqual({
      service: null,
      env: [
        ["OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:4318"],
        ["OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf"],
        ["OTEL_BSP_SCHEDULE_DELAY", "200"],
      ],
    });
  });
});

/** Runs a service in a terminal, as `auxin run` does once its command has started. */
async function runOutside(name: string) {
  const run = ask("run.register", { cwd: `/w/${name}`, command: "npm\n  run dev", pid: 4242 });
  await pass(0);
  const data = run.replies()[0]?.data as { registration: string } | undefined;
  return { ...run, registration: data?.registration };
}

describe("run.register", () => {
  const runtime = (name: string) => useStore.getState().runtime[`/w/${name}`];
  const lines = (name: string) => getLogs(`/w/${name}`).map((l) => l.text);
  const exit = async (registration: string | undefined, code: number) => {
    const asked = ask("run.exit", { registration, code });
    await pass(0);
    return asked.replies()[0];
  };

  it("shows the service as running outside Auxin until its command ends", async () => {
    await open([service("orders", { otel: true })]);
    const run = await runOutside("orders");
    const registered = { registration: expect.any(String) as string, service: { id: "/w/orders", name: "orders" }, env: expect.any(Array) as unknown };
    expect(run.replies()).toEqual([{ event: "registered", data: registered }]);
    expect((run.replies()[0].data as { env: unknown[] }).env).toContainEqual(["OTEL_SERVICE_NAME", "orders"]);

    const status = ask("status");
    await pass(0);
    expect(status.replies()[0].result).toMatchObject({
      services: [{ name: "orders", status: "running", external: true, pid: 4242, port: null, startedAt: Date.now() }],
    });
    expect(lines("orders")).toEqual(["$ npm run dev", "Running outside Auxin.", "Its output stays in its own terminal."]);

    expect(await exit(run.registration, 0)).toEqual({ ok: true, result: {} });
    expect(run.replies()[1]).toEqual({ ok: true, result: registered });
    expect(runtime("orders")).toMatchObject({ status: "exited", code: 0 });
    expect(runtime("orders").external).toBeFalsy();
    expect(runtime("orders").pid).toBeUndefined();
    expect(lines("orders")[3]).toBe("Process exited with code 0");
  });

  it("tells a crash from being stopped with Ctrl-C", async () => {
    await open();
    for (const [code, status] of [
      [1, "crashed"],
      [130, "stopped"],
      [143, "stopped"],
      [137, "crashed"],
    ] as const) {
      const run = await runOutside("db");
      await exit(run.registration, code);
      expect(runtime("db")).toMatchObject({ status, code });
    }
    expect(useStore.getState().toasts).toEqual([]);
  });

  it("doesn't stay running when the auxin command is killed", async () => {
    await open();
    const run = await runOutside("db");
    run.leave();
    await pass(0);
    expect(runtime("db")).toMatchObject({ status: "stopped" });
    expect(lines("db")[3]).toContain("may still be running");
    expect((await exit(run.registration, 0)).error?.code).toBe("bad_args");
    // The same service can be run again, by either.
    expect((await runOutside("db")).registration).toBeDefined();
  });

  it("refuses a second run of a service, and leaves the first alone", async () => {
    await open();
    emit("/w/web", "running");
    const inAuxin = await runOutside("web");
    expect(inAuxin.replies()).toEqual([{ ok: false, error: { code: "bad_args", message: "web is already running in Auxin, so this run won't show there." } }]);

    const first = await runOutside("db");
    const second = await runOutside("db");
    expect(second.replies()[0].error?.message).toBe("db is already running in another terminal, so this run won't show in Auxin.");
    second.leave();
    await pass(0);
    expect(runtime("db")).toMatchObject({ status: "running", external: true });
    await exit(first.registration, 0);
    expect(runtime("db").status).toBe("exited");
  });

  it("refuses what makes no sense", async () => {
    await open();
    const good = { cwd: "/w/db", command: "x", pid: 1 };
    for (const args of [{}, { ...good, cwd: 5 }, { ...good, name: 5 }, { ...good, pid: "1" }, { ...good, command: undefined }]) {
      expect((await refused("run.register", args)).code, JSON.stringify(args)).toBe("bad_args");
    }
    expect((await refused("run.register", { ...good, cwd: "/elsewhere" })).code).toBe("unknown_target");
    const run = await runOutside("db");
    expect((await refused("run.exit", { registration: run.registration, code: "0" })).code).toBe("bad_args");
    expect(runtime("db").status).toBe("running");
    forgetWorkspace("w");
    for (const cmd of ["run.env", "run.register"]) expect((await refused(cmd, good)).code).toBe("no_workspace");
  });

  it("is never stopped by Auxin", async () => {
    await open();
    await runOutside("db");
    ask("up", { target: "web" });
    await pass(3000);
    const all = ask("down");
    await pass(0);
    emit("/w/web", "stopped");
    await pass(0);
    expect(all.replies()).toEqual([{ ok: true, result: { services: ["web"] } }]);
    await restartService("/w/db");
    stopAll();
    expect(rust.stopped).toEqual(["/w/web"]);
    expect(runtime("db")).toMatchObject({ status: "running", external: true });

    const only = await refused("down", { target: "db" });
    expect(only).toEqual({ code: "bad_args", message: "Running outside Auxin: db. Stop it in its own terminal." });
  });

  it("isn't started again: Start says that it's running", async () => {
    await open();
    await runOutside("db");
    expect(await startService("/w/db")).toBe(true);
    expect(rust.started).toEqual([]);
    expect(useStore.getState().toasts).toMatchObject([{ tone: "info", title: "db is already running outside Auxin" }]);
  });

  it("counts as running when its group starts, whatever its log or port would have to show", async () => {
    await open([service("db", { portHint: 5432 }), service("orders")]);
    setOverride("/w/db", { ready: { kind: "log", text: "accepting connections" } });
    await runOutside("db");
    const up = ask("up", { target: "checkout" });
    await pass(1900);
    expect(rust.started).toEqual([]);
    await pass(5000);
    expect(rust.started).toEqual(["/w/orders"]);
    expect(up.replies()[4]).toEqual({ ok: true, result: { services: ["db", "orders"] } });
  });

  it("ends a group's start when it goes down before the others are ready, and doesn't hold up a cancel", async () => {
    await open();
    const run = await runOutside("db");
    const up = ask("up", { target: "checkout" });
    await pass(500);
    await exit(run.registration, 1);
    await pass(0);
    expect(up.replies()[1].error).toMatchObject({ code: "start_failed", message: "db crashed with exit code 1" });

    await runOutside("db");
    const cancelled = ask("up", { target: "checkout" });
    await pass(500);
    cancelGroupStart("g");
    await pass(0);
    expect(cancelled.replies()[1].error?.code).toBe("cancelled");
    expect(rust.started).toEqual([]);
  });
});

describe("names and arguments", () => {
  it("offers similar names for one that doesn't exist", async () => {
    await open([service("db"), service("orders"), service("checkout-api")]);
    for (const cmd of ["up", "down", "logs"]) {
      const error = await refused(cmd, { target: "chekout", follow: false, tail: 5 });
      expect(error).toEqual({ code: "unknown_target", message: 'There is no group or service called "chekout" in shop.', suggestions: ["Checkout"] });
    }
    expect((await refused("up", { target: "check" })).suggestions).toEqual(["Checkout", "checkout-api"]);
    expect((await refused("up", { target: "ordres" })).suggestions).toEqual(["orders"]);
    expect(await refused("up", { target: "payments" })).not.toHaveProperty("suggestions");
    expect(rust.started).toEqual([]);
  });

  it("takes the exact name first, then a group before a service", async () => {
    await open([service("db"), service("checkout"), service("orders")]);
    const stopped = async (target: string) => {
      ["/w/db", "/w/checkout"].forEach((id) => emit(id, "running"));
      rust.stopped = [];
      ask("down", { target });
      await pass(0);
      ["/w/db", "/w/checkout"].forEach((id) => emit(id, "stopped"));
      return rust.stopped;
    };
    expect(await stopped("checkout")).toEqual(["/w/checkout"]);
    expect(await stopped("Checkout")).toEqual(["/w/db"]);
    expect(await stopped("CHECKOUT")).toEqual(["/w/db"]);
  });

  it("doesn't guess between two services with one name", async () => {
    await open([service("api"), service("api", { id: "/w/old/api" })]);
    expect(await refused("up", { target: "api" })).toEqual({ code: "bad_args", message: 'More than one is called "api". Rename one of them in Auxin.' });
  });

  it("refuses arguments of the wrong kind", async () => {
    await open();
    emit("/w/db", "running");
    const wrong: [string, Record<string, unknown>][] = [
      ["down", { target: null }],
      ["up", { target: 5 }],
      ["logs", { follow: "yes", tail: 5 }],
      ["logs", { follow: false, tail: -1 }],
      ["logs", { follow: false }],
    ];
    for (const [cmd, args] of wrong) expect((await refused(cmd, args)).code).toBe("bad_args");
    expect(rust.stopped).toEqual([]);
  });

  it("answers a command it doesn't have", async () => {
    await open();
    expect(await refused("toString")).toMatchObject({ code: "unknown_command", message: expect.stringContaining('"toString"') as string });
  });

  it("isn't ready while it reads a folder that was just opened", async () => {
    await open();
    let found = (_d: DetectedService[]) => {};
    vi.mocked(api.scanWorkspace).mockImplementationOnce(() => new Promise((resolve) => (found = resolve)));
    const opened = openWorkspace("/other");
    for (const cmd of ["status", "up"]) expect((await refused(cmd)).code).toBe("not_ready");
    found([service("db")]);
    await opened;
    const status = ask("status");
    await pass(0);
    expect(status.replies()[0].result).toMatchObject({ workspace: { root: "/other" }, services: [{ name: "db" }] });
  });
});

describe("the connection", () => {
  it("does nothing for a client that left before the window got to it", async () => {
    await open();
    rust.gone.add(calls + 1);
    ask("up");
    // This one leaves while the window is asking whether it's still there.
    const up = ask("up");
    rust.closed(up.call);
    await pass(5000);
    expect(rust.started).toEqual([]);
    expect(api.controlReply).not.toHaveBeenCalled();
  });

  it("reports a failure of its own as internal", async () => {
    await open();
    vi.mocked(api.controlTake).mockRejectedValueOnce(new Error("boom"));
    expect(await refused("status")).toEqual({ code: "internal", message: "Error: boom" });
  });

  it("tells the user when the command can't reach this window", async () => {
    rust.problem = "The path is too long.";
    await open();
    expect(useStore.getState().toasts).toMatchObject([{ tone: "error", title: "The auxin command won't work", detail: "The path is too long." }]);
  });
});
