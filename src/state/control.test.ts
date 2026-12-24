// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ControlRequest, HttpRequest, HttpResponse, LogEvent, Span, StartSpec, StatusEvent } from "../lib/api";
import type { DetectedService } from "../lib/types";

interface Reply {
  event?: string;
  data?: unknown;
  ok?: boolean;
  result?: unknown;
  error?: { code: string; message: string; suggestions?: string[]; data?: unknown };
}

/** Stands in for the Rust side: services, their logs, files, requests and spans, and the connections of the `auxin` command. */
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
  /** The workspace's `.auxin` folder. */
  files: new Map<string, string>(),
  answer: (_r: HttpRequest): Promise<HttpResponse> => Promise.reject(new Error("unset")),
  spans: [] as Span[],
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
    // As where the system can't tell who listens: an open port has to do.
    listeningPorts: vi.fn(async (pids: number[]) => Object.fromEntries(pids.map((pid) => [pid, null]))),
    openPorts: vi.fn(async () => [...rust.open]),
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
    httpSend: vi.fn((r: HttpRequest) => rust.answer(r)),
    httpCancel: vi.fn(async () => true),
    httpDropJar: vi.fn(async () => undefined),
    otelRevision: vi.fn(async () => performance.now()),
    otelSpans: vi.fn(async ([traceId]: string[]) => rust.spans.filter((s) => s.traceId === traceId)),
    auxinList: vi.fn(async () => [...rust.files].filter(([path]) => !path.startsWith("runs/")).map(([path, text]) => ({ path, text }))),
    auxinListDir: vi.fn(async (_root: string, dir: string) =>
      [...rust.files.keys()].filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
    ),
    auxinRead: vi.fn(async (_root: string, path: string) => rust.files.get(path) ?? Promise.reject(new Error("no such file"))),
    auxinWrite: vi.fn(async (_root: string, path: string, text: string) => void rust.files.set(path, text)),
    auxinDelete: vi.fn(async (_root: string, path: string) => void rust.files.delete(path)),
    auxinWatch: vi.fn(async () => undefined),
    onFilesChanged: vi.fn(async () => () => undefined),
    discoverTopology: vi.fn(async () => ({ nodes: [], edges: [] })),
    sampleConnections: vi.fn(async () => []),
  },
}));

import { blankStep, newFlow, serializeFlow, type FlowStep } from "../flows/model";
import { cancelRun, sendStep } from "../flows/runner";
import { activeEnvName, syncWorkspace, useFlows } from "../flows/store";
import { api } from "../lib/api";
import { initControl } from "./control";
import { clearLogs, getLogs } from "./logs";
import {
  boot,
  cancelGroupStart,
  forgetWorkspace,
  hideService,
  openWorkspace,
  restartService,
  setOverride,
  startGroup,
  startService,
  stopAll,
  useStore,
} from "./store";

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

/** Opens another folder, whose one service is "pay". */
async function openOther(root = "/v") {
  rust.detected = [service("pay", { id: `${root}/pay`, path: `${root}/pay` })];
  await openWorkspace(root);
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

  it("says which service may not be ready, and why, as the app's own notice does", async () => {
    await open();
    const up = ask("up", { target: "checkout" });
    await pass(100);
    print("/w/db", "Starting server on http://localhost:3000"); // and nodemon stays up when that fails
    await pass(60_300);
    const why = "Waiting for port 3000. It's still running, so the start went on after 60 s.";
    expect(useStore.getState().toasts).toMatchObject([{ title: "db may not be ready", detail: why }]);
    const late = ask("up", { target: "checkout" });
    await pass(3000);
    expect(up.replies()).toEqual([
      { event: "stage", data: { stage: 1, of: 2, services: ["db"] } },
      { event: "doubt", data: { service: "db", why } },
      { event: "stage", data: { stage: 2, of: 2, services: ["orders"] } },
      { event: "ready", data: { service: "orders" } },
      { ok: true, result: { services: ["db", "orders"], inDoubt: ["db"] } },
    ]);
    // One that joins later has missed that, but not the result.
    expect(late.replies().slice(1)).toEqual(up.replies().slice(3));
  });

  it("says so again for as long as that hasn't changed", async () => {
    await open();
    ask("up", { target: "checkout" });
    await pass(100);
    print("/w/db", "Starting server on http://localhost:3000");
    await pass(66_000);
    for (let i = 0; i < 2; i++) {
      const again = ask("up", { target: "checkout" });
      await pass(300);
      expect(again.replies()[1]).toMatchObject({ event: "doubt", data: { service: "db" } });
      expect(again.replies().pop()).toEqual({ ok: true, result: { services: ["db", "orders"], inDoubt: ["db"] } });
    }
    rust.open.add(3000);
    const up = ask("up", { target: "checkout" });
    await pass(300);
    expect(up.replies()[1]).toEqual({ event: "ready", data: { service: "db" } });
    expect(up.replies().pop()).toEqual({ ok: true, result: { services: ["db", "orders"] } });
  });

  it("no longer doubts a service that got ready after a restart", async () => {
    await open();
    const up = ask("up", { target: "checkout" });
    await pass(100);
    print("/w/db", "Starting server on http://localhost:3000");
    await pass(60_300);
    print("/w/orders", "Starting server on http://localhost:4000");
    void restartService("/w/db");
    await pass(100);
    emit("/w/db", "stopped");
    await pass(100);
    print("/w/db", "Starting server on http://localhost:3000");
    rust.open.add(3000);
    await pass(300);
    rust.open.add(4000);
    await pass(300);
    expect(up.replies().slice(-3)).toEqual([
      { event: "ready", data: { service: "db" } },
      { event: "ready", data: { service: "orders" } },
      { ok: true, result: { services: ["db", "orders"] } },
    ]);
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

  it("without a name stops what other workspaces have running too, and says which one each is from", async () => {
    await open();
    setOverride("/w/orders", { name: "Orders API" });
    ["/w/db", "/w/orders", "/w/web"].forEach((id) => emit(id, "running"));
    hideService("/w/web", true);
    await openOther();
    emit("/v/pay", "running");
    const named = ask("down", { target: "pay" });
    await pass(0);
    expect(rust.stopped).toEqual(["/v/pay"]);
    expect(await refused("down", { target: "db" })).toMatchObject({ code: "unknown_target", message: 'There is no group or service called "db" in v.' });
    emit("/v/pay", "stopped");
    await pass(0);
    expect(named.replies()).toEqual([{ ok: true, result: { services: ["pay"] } }]);

    emit("/v/pay", "running");
    const all = ask("down");
    await pass(0);
    expect(rust.stopped).toEqual(["/v/pay", "/w/db", "/w/orders", "/w/web", "/v/pay"]);
    ["/w/db", "/w/orders", "/w/web"].forEach((id) => emit(id, "stopped"));
    await pass(0);
    expect(all.replies(), "still waits for the last one").toEqual([]);
    emit("/v/pay", "stopped");
    await pass(0);
    const services = ["pay", "db (workspace shop)", "Orders API (workspace shop)", "web (workspace shop)"];
    expect(all.replies()).toEqual([{ ok: true, result: { services } }]);
  });

  it("without a name stops a hidden service too, which is the open workspace's own", async () => {
    await open();
    emit("/w/web", "running");
    hideService("/w/web", true);
    const down = ask("down");
    await pass(0);
    emit("/w/web", "stopped");
    await pass(0);
    expect(down.replies()).toEqual([{ ok: true, result: { services: ["web"] } }]);
  });

  it("without a name works while a folder is still being read, and when none is open", async () => {
    await open();
    emit("/w/db", "running");
    vi.mocked(api.scanWorkspace).mockReturnValueOnce(new Promise(() => undefined));
    void openWorkspace("/v");
    expect((await refused("down", { target: "db" })).code).toBe("not_ready");
    const opening = ask("down");
    await pass(0);
    emit("/w/db", "stopped");
    await pass(0);
    expect(opening.replies()).toEqual([{ ok: true, result: { services: ["db (workspace shop)"] } }]);

    emit("/w/db", "running");
    useStore.getState().config.workspaces.forEach((w) => forgetWorkspace(w.id));
    expect((await refused("down", { target: "db" })).code).toBe("no_workspace");
    const closed = ask("down");
    await pass(0);
    emit("/w/db", "stopped");
    await pass(0);
    expect(closed.replies()).toEqual([{ ok: true, result: { services: ["db"] } }]);
  });

  it("without a name ends a start that has nothing to stop yet", async () => {
    await open();
    setOverride("/w/db", { ready: { kind: "delay", ms: 8000 } });
    const up = ask("up", { target: "checkout" });
    await pass(100);
    emit("/w/db", "exited", 0);
    const down = ask("down");
    await pass(10_000);
    expect(down.replies()).toEqual([{ ok: true, result: { services: [] } }]);
    expect(up.replies()[1].error?.code).toBe("cancelled");
    expect(rust.started).toEqual(["/w/db"]);
  });

  it("names a workspace inside another one when the service is that one's", async () => {
    await open([service("team/db", { name: "db" }), service("web")]);
    emit("/w/team/db", "running");
    emit("/w/web", "running");
    await openOther("/w/team");
    await openOther("/v");
    const down = ask("down");
    await pass(0);
    ["/w/team/db", "/w/web"].forEach((id) => emit(id, "stopped"));
    await pass(0);
    expect(down.replies()).toEqual([{ ok: true, result: { services: ["db (workspace team)", "web (workspace shop)"] } }]);
  });

  it("ends a restart too, so that what it says has stopped doesn't come back", async () => {
    await open();
    await startService("/w/web");
    void restartService("/w/web");
    await pass(500);
    const down = ask("down", { target: "web" });
    await pass(1500);
    expect(down.replies()).toEqual([]);
    emit("/w/web", "stopped");
    await pass(10_000);
    expect(down.replies()).toEqual([{ ok: true, result: { services: ["web"] } }]);
    expect(useStore.getState().runtime["/w/web"].status).toBe("stopped");
    expect(rust.started).toEqual(["/w/web"]);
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
          alsoRunning: [],
          otel: { port: 4318 },
        },
      },
    ]);
  });

  it("names what runs but isn't in the list: in other workspaces, or hidden", async () => {
    await open();
    emit("/w/db", "running");
    emit("/w/orders", "running");
    emit("/w/orders", "crashed", 1);
    await openOther();
    emit("/v/pay", "running");
    const other = ask("status");
    await pass(0);
    const db = { id: "/w/db", name: "db", status: "running", port: null, pid: 7, startedAt: Date.now(), external: false };
    expect(other.replies()[0].result).toMatchObject({ workspace: { name: "v" }, services: [{ name: "pay" }], alsoRunning: [{ ...db, workspace: "shop" }] });

    hideService("/v/pay", true);
    const hidden = ask("status");
    await pass(0);
    expect(hidden.replies()[0].result).toMatchObject({
      services: [],
      alsoRunning: [
        { name: "db", workspace: "shop" },
        { name: "pay", workspace: null },
      ],
    });
  });

  it("works without a workspace, unlike the commands that need one", async () => {
    await open();
    forgetWorkspace("w");
    const status = ask("status");
    await pass(0);
    expect(status.replies()[0].result).toMatchObject({ workspace: null, groups: [], services: [] });
    for (const cmd of ["up", "logs"]) expect((await refused(cmd, { follow: false, tail: 5 })).code).toBe("no_workspace");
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

  it("knows a folder on Windows however its path is written", async () => {
    const at = (name: string, path: string) => service(name, { id: path, path });
    await open([at("orders", "C:\\w\\orders"), at("orders-api", "C:\\w\\orders-api"), at("db", "C:\\w\\db")]);
    setOverride("C:\\w\\db", { cwd: "C:/w/infra/" });
    // A terminal shows the drive and the folders as someone typed them. VS Code's writes "c:".
    expect(await nameIn("c:\\w\\orders")).toBe("orders");
    expect(await nameIn("C:\\W\\Orders\\src")).toBe("orders");
    expect(await nameIn("C:\\w\\orders-api")).toBe("orders-api");
    expect(await nameIn("C:\\w\\infra")).toBe("db");
    expect(await nameIn("D:\\w\\orders")).toBeUndefined();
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

  it("has to finish with code 0 before the next stage when its rule says so, as a migration does", async () => {
    await open();
    setOverride("/w/db", { ready: { kind: "exit" } });
    const run = await runOutside("db");
    const up = ask("up", { target: "checkout" });
    await pass(10_000);
    expect(rust.started).toEqual([]);
    expect(launch()).toMatchObject({ stage: 1, waitingFor: ["/w/db"] });
    await exit(run.registration, 0);
    await pass(5000);
    expect(rust.started).toEqual(["/w/orders"]);
    expect(up.replies()[4]).toEqual({ ok: true, result: { services: ["db", "orders"] } });

    ask("down", { target: "orders" });
    emit("/w/orders", "stopped");
    const failing = await runOutside("db");
    const failed = ask("up", { target: "checkout" });
    await pass(10_000);
    await exit(failing.registration, 1);
    await pass(0);
    expect(failed.replies()[1].error).toMatchObject({ code: "start_failed", message: "db crashed with exit code 1", data: { notStarted: ["orders"] } });
    expect(rust.started).toEqual(["/w/orders"]);
  });

  it("isn't ready before the port of its rule is open", async () => {
    await open();
    setOverride("/w/db", { ready: { kind: "port", port: 5432 } });
    await runOutside("db");
    ask("up", { target: "checkout" });
    await pass(10_000);
    expect(rust.started).toEqual([]);
    rust.open.add(5432);
    await pass(500);
    expect(rust.started).toEqual(["/w/orders"]);
  });

  it("is given the time its rule asks for", async () => {
    await open();
    setOverride("/w/db", { ready: { kind: "delay", ms: 8000 } });
    const run = await runOutside("db");
    ask("up", { target: "checkout" });
    await pass(3000);
    // Also when the command only starts something and ends.
    await exit(run.registration, 0);
    await pass(4000);
    expect(rust.started).toEqual([]);
    await pass(1500);
    expect(rust.started).toEqual(["/w/orders"]);
  });

  it("isn't judged by what its last run in Auxin logged", async () => {
    await open();
    setOverride("/w/db", { ready: { kind: "port", port: 5432 } });
    await startService("/w/db");
    print("/w/db", "Error: listen EADDRINUSE: address already in use :::5432");
    emit("/w/db", "crashed", 1);
    await runOutside("db");
    const up = ask("up", { target: "checkout" });
    await pass(61_000);
    expect(up.replies()[1].error?.message).toBe("db didn't become ready in 60 s. Waiting for port 5432.");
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

describe("flow.run", () => {
  const PATH = "flows/checkout.flow.json";
  const res = (status: number, body: unknown = {}): HttpResponse => ({
    status,
    statusText: "",
    headers: [],
    contentType: "application/json",
    bodyText: JSON.stringify(body),
    bodyBase64: null,
    size: 2,
    truncated: false,
    fullBodyPath: null,
    firstByteMs: 5,
    totalMs: 12.4,
  });
  const step = (name: string, p: Partial<FlowStep> = {}): FlowStep => ({
    ...blankStep(1),
    id: name,
    name,
    method: "GET",
    url: `http://localhost:4000/${name}`,
    ...p,
  });
  const is = (left: string, right: string) => ({ left, op: "==" as const, right });
  const save = (name: string, steps: FlowStep[], path = PATH) => rust.files.set(path, serializeFlow({ ...newFlow(path, name), steps }).text);
  const traceOf = (r: HttpRequest) => r.headers.find(([k]) => k === "traceparent")![1].split("-")[1];
  const span = (traceId: string, spanId: string, p: Partial<Span> = {}): Span => ({
    traceId,
    spanId,
    parentSpanId: null,
    name: spanId,
    kind: "server",
    service: "orders",
    startMs: 1000,
    durationMs: 20,
    status: "unset",
    statusMessage: null,
    attributes: [],
    links: [],
    ...p,
  });
  const received = (traceId: string) =>
    span(traceId, "in", {
      attributes: [
        ["http.request.method", "POST"],
        ["http.route", "/orders"],
      ],
    });
  const redisSet = (traceId: string, key: string) =>
    span(traceId, "set", {
      parentSpanId: "in",
      kind: "client",
      startMs: 1005,
      durationMs: 1.2,
      attributes: [
        ["db.system.name", "redis"],
        ["db.query.text", `SET ${key} ?`],
      ],
    });
  const sent = () => vi.mocked(api.httpSend).mock.calls.map(([r]) => r.url);
  const run = (args: Record<string, unknown> = {}) => ask("flow.run", { flow: "checkout", wait: false, ...args });
  const last = (asked: { replies(): Reply[] }) => asked.replies()[asked.replies().length - 1];

  beforeEach(async () => {
    rust.files.clear();
    rust.spans = [];
    rust.answer = async () => res(200);
    save("Checkout", [step("Create order"), step("Get order")]);
    await open([service("orders", { otel: true, portHint: 4000 })]);
    await syncWorkspace("/w");
  });
  afterEach(async () => {
    cancelRun(PATH);
    await syncWorkspace(null);
    await pass(130_000);
  });

  it("reports each request as it ends, then what it led to, and answers with the saved record", async () => {
    let order = 0;
    rust.answer = async (r) => {
      const trace = traceOf(r);
      if (!order++) rust.spans.push(received(trace), redisSet(trace, "order:1"));
      return res(200);
    };
    const asked = run();
    await pass(100);
    expect(asked.replies()).toEqual([
      { event: "step", data: { name: "Create order", state: "passed", status: 200, ms: 12.4 } },
      { event: "step", data: { name: "Get order", state: "passed", status: 200, ms: 12.4 } },
    ]);
    await pass(3000);
    expect(asked.replies().slice(2, -1)).toEqual([
      {
        event: "journey",
        data: {
          step: "Create order",
          lines: [
            { service: "orders", kind: "received", text: "received POST /orders", ms: 20, ok: true },
            { service: "orders", kind: "cache", text: "stored order:1 in redis", ms: 1, ok: true },
          ],
        },
      },
    ]);
    const saved = [...rust.files].filter(([path]) => path.startsWith("runs/checkout/")).map(([, text]) => JSON.parse(text) as unknown);
    expect(saved).toHaveLength(1);
    expect(last(asked)).toMatchObject({ ok: true, result: { passed: true, record: { flow: "Checkout", status: "passed", env: "local" } } });
    expect(JSON.parse(JSON.stringify(last(asked).result))).toEqual({ passed: true, record: saved[0] });
    // The same run as the button's, so the app shows it too.
    expect(useFlows.getState().runs[PATH].status).toBe("passed");
  });

  it("says why a request failed, without giving away what was in the response", async () => {
    save("Checkout", [step("Create order", { checks: [is("status", "201"), is("body.token", "abc"), is("body.ok", "true")] }), step("Get order")]);
    rust.answer = async () => res(500, { token: "tok-55555", ok: true });
    const asked = run();
    await pass(3000);
    expect(asked.replies().slice(0, 2)).toEqual([
      { event: "step", data: { name: "Create order", state: "failed", status: 500, ms: 12.4, error: 'status == 201, got 500\nbody.token == "abc"' } },
      { event: "step", data: { name: "Get order", state: "skipped" } },
    ]);
    expect(last(asked)).toMatchObject({ ok: true, result: { passed: false, record: { status: "failed" } } });
    expect(JSON.stringify(asked.replies())).not.toContain("tok-55555");
  });

  it("says why a request got no answer", async () => {
    rust.answer = () => Promise.reject(new Error("connection reset"));
    const asked = run();
    await pass(3000);
    expect(asked.replies()[0].data).toMatchObject({ state: "error", error: expect.stringContaining("connection reset") as string });
    expect(last(asked).result).toMatchObject({ passed: false });
  });

  it("waits for the work to end only when asked to", async () => {
    save("Checkout", [step("Create order")]);
    let trace = "";
    rust.answer = async (r) => {
      trace = traceOf(r);
      rust.spans.push(
        received(trace),
        span(trace, "send", {
          parentSpanId: "in",
          kind: "producer",
          name: "emails send",
          attributes: [
            ["messaging.system", "aws_sqs"],
            ["messaging.destination.name", "emails"],
          ],
        }),
      );
      return res(202);
    };
    const quick = run();
    await pass(3000);
    const texts = (asked: { replies(): Reply[] }) =>
      asked.replies().flatMap((r) => (r.data as { lines?: { text: string }[] } | undefined)?.lines?.map((l) => l.text) ?? []);
    expect(last(quick).ok).toBe(true);
    expect(texts(quick)).toEqual(["received POST /orders", 'sent a message to "emails" (SQS)', "nobody seen picking it up yet"]);

    const patient = run({ wait: true });
    await pass(30_000);
    expect(patient.replies()).toHaveLength(1);
    rust.spans.push(
      span(trace, "work", {
        service: "mailer",
        kind: "consumer",
        parentSpanId: "send",
        startMs: 1400,
        durationMs: 90,
        attributes: [
          ["messaging.system", "aws_sqs"],
          ["messaging.destination.name", "emails"],
        ],
      }),
    );
    await pass(1000);
    expect(patient.replies()).toHaveLength(1);
    await pass(6000);
    expect(texts(patient)).toContain('picked up a message from "emails" (SQS)');
    expect(texts(patient)).not.toContain("nobody seen picking it up yet");
    // What came late is in the record as well.
    expect(last(patient).result).toMatchObject({ passed: true, record: { steps: [{ hops: [{ alias: "orders" }] }] } });
  });

  it("gives up waiting for a message that nobody picks up", async () => {
    save("Checkout", [step("Create order")]);
    rust.answer = async (r) => {
      rust.spans.push(
        span(traceOf(r), "send", {
          kind: "producer",
          attributes: [
            ["messaging.system", "aws_sqs"],
            ["messaging.destination.name", "emails"],
          ],
        }),
      );
      return res(202);
    };
    const asked = run({ wait: true });
    await pass(119_000);
    expect(asked.replies()).toHaveLength(1);
    await pass(3000);
    expect(asked.replies()[1].data).toMatchObject({ lines: [{}, { kind: "wait", text: "nobody seen picking it up yet", ms: null, ok: true }] });
    expect(last(asked).result).toMatchObject({ passed: true });
  });

  describe("what a worker made of it", () => {
    const queue = (name: string): Partial<Span> => ({
      attributes: [
        ["messaging.system", "aws_sqs"],
        ["messaging.destination.name", name],
      ],
    });
    /** A request that puts a message in "emails", which "mailer" picks up as told: the last thing each time is what a test is about. */
    const queued = (...attempts: Partial<Span>[]) => {
      rust.answer = async (r) => {
        const trace = traceOf(r);
        rust.spans.push(received(trace), span(trace, "send", { parentSpanId: "in", kind: "producer", startMs: 1005, ...queue("emails") }));
        attempts.forEach((p, i) =>
          rust.spans.push(
            span(trace, `try${i}`, { kind: "consumer", service: "mailer", parentSpanId: "send", startMs: 1100 + i * 100, ...queue("emails"), ...p }),
          ),
        );
        return res(202);
      };
    };
    const failed: Partial<Span> = { status: "error", statusMessage: "no such address: ann@example.com" };
    const text = 'picked up a message from "emails" (SQS)';

    beforeEach(() => save("Checkout", [step("Create order")]));

    it("fails a run that waited for it, and names the request, the worker and the step, but not the error", async () => {
      queued(failed, failed);
      const asked = run({ wait: true });
      await pass(10_000);
      const { passed, record } = last(asked).result as { passed: boolean; record: object };
      expect(passed).toBe(false);
      expect(record).toMatchObject({ status: "passed", failedWork: [{ step: "Create order", service: "mailer", text, state: "failed" }] });
      expect(JSON.stringify(asked.replies())).not.toContain("ann@example.com");
      // The app and its history go by the responses, as for any run.
      expect(useFlows.getState().runs[PATH].status).toBe("passed");
      const saved = [...rust.files].filter(([path]) => path.startsWith("runs/checkout/")).map(([, content]) => JSON.parse(content) as object);
      expect(saved).toEqual([{ ...JSON.parse(JSON.stringify(record)), failedWork: undefined }]);
    });

    it("isn't passed as fine when another workspace is opened before it's over", async () => {
      rust.answer = async (r) => {
        const trace = traceOf(r);
        rust.spans.push(received(trace), span(trace, "send", { parentSpanId: "in", kind: "producer", startMs: 1005, ...queue("emails") }));
        return res(202);
      };
      const asked = run({ wait: true });
      await pass(3000);
      await syncWorkspace("/other"); // as the window does then
      await pass(10_000);
      expect(last(asked).error).toMatchObject({ code: "cancelled", message: expect.stringContaining("Another workspace was opened in Auxin") });
    });

    it("changes nothing for a run that didn't wait", async () => {
      queued(failed);
      const asked = run();
      await pass(10_000);
      expect(last(asked).result).toMatchObject({ passed: true, record: { status: "passed" } });
      expect(last(asked).result).not.toHaveProperty("record.failedWork");
    });

    it("passes when another attempt went well", async () => {
      queued(failed, {});
      const asked = run({ wait: true });
      await pass(10_000);
      expect(asked.replies()[1].data).toMatchObject({ lines: [{}, {}, {}, { text, ok: false }, { text, ok: true }] });
      expect(last(asked).result).toMatchObject({ passed: true });
      expect(last(asked).result).not.toHaveProperty("record.failedWork");
    });

    it("counts an attempt made after a long pause only when the flow's grace period covers it", async () => {
      for (const [graceMs, passed] of [
        [1500, false],
        [40_000, true],
      ] as const) {
        rust.files.set(PATH, serializeFlow({ ...newFlow(PATH, "Checkout"), graceMs, steps: [step("Create order")] }).text);
        queued(failed);
        const asked = run({ wait: true });
        await pass(5000);
        // As with SQS, which gives a message to the next reader after 30 seconds.
        const again = { kind: "consumer" as const, service: "mailer", parentSpanId: "send", startMs: 31_000, ...queue("emails") };
        setTimeout(() => rust.spans.push(span(rust.spans[rust.spans.length - 1].traceId, "again", again)), 26_000);
        await pass(45_000);
        expect(last(asked).result, `${graceMs}`).toMatchObject({ passed });
      }
    });

    it("is unfinished when a worker is still busy after two minutes", async () => {
      queued(failed, { inProgress: true, durationMs: 0 });
      const asked = run({ wait: true });
      await pass(119_000);
      expect(asked.replies()).toHaveLength(1);
      await pass(3000);
      expect(last(asked).result).toMatchObject({ passed: false, record: { failedWork: [{ service: "mailer", text, state: "unfinished" }] } });
    });

    it("is unfinished when Celery is still to try again after two minutes", async () => {
      const retry = { attributes: [...queue("emails").attributes!, ["celery.state", "RETRY"]] as Span["attributes"] };
      queued(retry, { kind: "producer", parentSpanId: "try0" });
      const asked = run({ wait: true });
      await pass(125_000);
      expect(last(asked).result).toMatchObject({ passed: false, record: { failedWork: [{ service: "mailer", text, state: "unfinished" }] } });
    });

    describe("in a run that goes on, or isn't the only one", () => {
      /** The first request's message is picked up at these times after it was sent; all requests are answered at once unless `answer` says otherwise. */
      const pickedUp = (attempts: [number, Partial<Span>][], answer = async () => res(200)) => {
        let first = true;
        rust.answer = async (r) => {
          if (!first) return answer();
          first = false;
          const trace = traceOf(r);
          const mailer = (at: number): Partial<Span> => ({ kind: "consumer", service: "mailer", parentSpanId: "send", startMs: 1000 + at, ...queue("emails") });
          rust.spans.push(received(trace), span(trace, "send", { parentSpanId: "in", kind: "producer", startMs: 1005, ...queue("emails") }));
          for (const [at, p] of attempts) setTimeout(() => rust.spans.push(span(trace, `at${at}`, { ...mailer(at), ...p })), at);
          return res(202);
        };
      };

      it("counts an attempt made while a later request was waiting for it", async () => {
        save("Checkout", [step("Create order"), step("Get order")]);
        pickedUp(
          [
            [100, failed],
            [30_000, {}],
          ],
          () => new Promise((resolve) => setTimeout(() => resolve(res(200)), 35_000)),
        );
        const asked = run({ wait: true });
        await pass(45_000);
        expect(last(asked).result).toMatchObject({ passed: true });
        expect(asked.replies()[2].data).toMatchObject({ step: "Create order", lines: [{}, {}, {}, { text, ok: false }, { text, ok: true }] });
      });

      it("waits for the first of many requests as long as for the last", async () => {
        save(
          "Checkout",
          Array.from({ length: 30 }, (_, i) => step(`Request ${i}`)),
        );
        pickedUp([[4000, failed]]);
        const failing = run({ wait: true });
        await pass(20_000);
        expect(last(failing).result).toMatchObject({ passed: false, record: { failedWork: [{ step: "Request 0" }] } });

        pickedUp([
          [100, failed],
          [4000, {}],
        ]);
        const retried = run({ wait: true });
        await pass(20_000);
        expect(last(retried).result).toMatchObject({ passed: true });
      });

      it("goes on waiting when the flow is run once more meanwhile", async () => {
        pickedUp([
          [100, failed],
          [5000, {}],
        ]);
        const asked = run({ wait: true });
        await pass(3000);
        run();
        await pass(20_000);
        expect(last(asked).result).toMatchObject({ passed: true });
      });
    });

    it("is told for each request, also when a response failed", async () => {
      save("Checkout", [step("Create order"), step("Get order", { checks: [is("status", "200")] })]);
      queued(failed);
      const asked = run({ wait: true });
      await pass(10_000);
      expect(last(asked).result).toMatchObject({
        passed: false,
        record: { status: "failed", failedWork: [{ step: "Create order" }, { step: "Get order" }] },
      });
    });

    it("hides secrets in the names of the worker and of its queue", async () => {
      rust.files.set("env/local.secret.json", JSON.stringify({ vars: { key: "s3cret-key" } }));
      queued({ ...failed, service: "mailer-s3cret-key", ...queue("emails-s3cret-key") });
      const asked = run({ wait: true });
      await pass(10_000);
      expect(last(asked).result).toMatchObject({
        record: { failedWork: [{ service: "mailer-••••••", text: 'picked up a message from "emails-••••••" (SQS)' }] },
      });
    });

    it("leaves out what the worker did for other requests", async () => {
      const [earlier, batch] = ["e".repeat(32), "b".repeat(32)];
      const taken = (spanId: string, traceId: string, p: Partial<Span> = {}) =>
        span(batch, spanId, { kind: "consumer", service: "mailer", startMs: 1200, links: [{ traceId, spanId: "send" }], ...queue("emails"), ...p });
      rust.answer = async (r) => {
        const trace = traceOf(r);
        const send = (traceId: string) => span(traceId, "send", { kind: "producer", ...queue("emails") });
        // This request reads a message from an earlier one, whose trace comes along with it.
        rust.spans.push(span(earlier, "send", { kind: "producer", ...queue("orders") }), taken("theirs", earlier, failed));
        rust.spans.push(send(trace), taken("ours", trace), span(trace, "drain", { links: [{ traceId: earlier, spanId: "send" }] }));
        return res(200);
      };
      const ofItsTrace = vi.mocked(api.otelSpans).getMockImplementation()!;
      vi.mocked(api.otelSpans).mockImplementation(async () => [...rust.spans]);
      const asked = run({ wait: true });
      await pass(10_000);
      vi.mocked(api.otelSpans).mockImplementation(ofItsTrace);
      expect(last(asked).result).toMatchObject({ passed: true });
    });
  });

  it("hides secrets that turn up in what a request led to, and counts repeated commands", async () => {
    rust.files.set("env/local.secret.json", JSON.stringify({ vars: { key: "s3cret-key" } }));
    save("Checkout", [step("Log in", { extract: [{ key: "sessionId", value: "body.id" }] })]);
    rust.answer = async (r) => {
      const trace = traceOf(r);
      const more = Array.from({ length: 12 }, (_, i) => ({ ...redisSet(trace, "x"), spanId: `set${i}`, parentSpanId: "work", startMs: 1100 + i }));
      rust.spans.push(
        received(trace),
        redisSet(trace, "s3cret-key:sess-777"),
        span(trace, "work", { kind: "internal", parentSpanId: "in", startMs: 1099 }),
        ...more,
      );
      return res(200, { id: "sess-777" });
    };
    const asked = run();
    await pass(3000);
    const { lines } = asked.replies()[1].data as { lines: { text: string }[] };
    expect(lines.map((l) => l.text)).toEqual(["received POST /orders", "stored ••••••:•••••• in redis", "work", "stored x in redis × 12"]);
  });

  it("uses the environment it's given, and leaves the one picked in the app alone", async () => {
    rust.files.set("env/local.json", JSON.stringify({ vars: { host: "http://local.test" } }));
    rust.files.set("env/staging.json", JSON.stringify({ vars: { host: "http://staging.test" } }));
    save("Checkout", [step("Create order", { url: "{{host}}/orders" })]);
    const picked = run({ env: "STAGING" });
    await pass(3000);
    expect(last(picked).result).toMatchObject({ record: { env: "staging" } });
    run();
    await pass(3000);
    expect(sent()).toEqual(["http://staging.test/orders", "http://local.test/orders"]);
    expect(activeEnvName()).toBe("local");
    expect(await refused("flow.run", { flow: "checkout", wait: false, env: "stagin" })).toEqual({
      code: "unknown_target",
      message: 'There is no environment called "stagin" in shop.',
      suggestions: ["staging"],
    });
  });

  it("runs the file as it is on disk now, not as Auxin last read it", async () => {
    save("Checkout", [step("Changed")]);
    save("Refund", [step("Refund it")], "flows/refund.flow.json");
    run();
    await pass(3000);
    run({ flow: "refund" });
    await pass(3000);
    expect(sent()).toEqual(["http://localhost:4000/Changed", "http://localhost:4000/Refund it"]);
  });

  it("stops the run when the client leaves", async () => {
    let answer = (_r: HttpResponse) => {};
    rust.answer = () => new Promise((resolve) => (answer = resolve));
    const asked = run();
    await pass(100);
    asked.leave();
    await pass(0);
    expect(api.httpCancel).toHaveBeenCalledTimes(1);
    answer(res(200));
    await pass(3000);
    expect(sent()).toHaveLength(1);
    expect(asked.replies()).toEqual([]);
    expect(useFlows.getState().runs[PATH].status).toBe("cancelled");
  });

  it("doesn't start for a client that leaves while the files are being read", async () => {
    let read = () => {};
    vi.mocked(api.auxinList).mockImplementationOnce(() => new Promise((resolve) => (read = () => resolve([{ path: PATH, text: rust.files.get(PATH)! }]))));
    const asked = run();
    await pass(0);
    asked.leave();
    read();
    await pass(3000);
    expect(api.httpSend).not.toHaveBeenCalled();
  });

  it("says when the run was stopped in the app", async () => {
    let stop = (_e: Error) => {};
    rust.answer = () => new Promise((_, reject) => (stop = reject));
    const asked = run();
    await pass(100);
    cancelRun(PATH);
    stop(new Error("cancelled"));
    await pass(3000);
    expect(asked.replies().map((r) => (r.data as { state?: string } | undefined)?.state)).toEqual(["cancelled", "cancelled", undefined]);
    expect(last(asked).error).toEqual({ code: "cancelled", message: "The run of Checkout was stopped in Auxin." });
  });

  it("refuses a flow that can't run now, and sends nothing", async () => {
    const why = async (args: Record<string, unknown> = {}) => {
      const { code, message } = await refused("flow.run", { flow: "checkout", wait: false, ...args });
      return `${code}: ${message}`;
    };
    save("Checkout", []);
    expect(await why()).toBe("bad_args: Checkout has no requests yet.");
    save("Checkout", [step("a", { url: "{{nowhere}}/a" }), step("b", { url: "" })]);
    expect(await why()).toBe("bad_args: {{nowhere}} has no value in “local”. Add it under Environment.\nRequest 2 has no URL.");

    save("Checkout", [step("Create order")]);
    let answer = (_r: HttpResponse) => {};
    rust.answer = () => new Promise((resolve) => (answer = resolve));
    run();
    await pass(100);
    expect(await why()).toBe("bad_args: Checkout is already running in Auxin.");
    answer(res(200));
    await pass(3000);

    void sendStep(PATH, useFlows.getState().flows[PATH].steps[0] as FlowStep);
    await pass(100);
    expect(await why()).toBe("bad_args: A request of Checkout is still being sent in Auxin. Wait for it, then run the flow.");
    answer(res(200));
    expect(sent()).toHaveLength(2);

    for (const args of [{ flow: 5 }, { env: 5 }, { wait: "yes" }]) expect(await why(args)).toContain("bad_args");
    await syncWorkspace(null);
    forgetWorkspace("w");
    expect(await why()).toContain("no_workspace");
  });

  it("asks which flow is meant, and points to a file it couldn't read when there is none of that name", async () => {
    save("Refund", [step("a")], "flows/refund.flow.json");
    expect(await refused("flow.run", { flow: "refnd", wait: false })).toMatchObject({ code: "unknown_target", suggestions: ["Refund"] });
    save("Refund", [step("a")], "flows/refund-2.flow.json");
    expect(await refused("flow.run", { flow: "refund", wait: false })).toMatchObject({
      code: "bad_args",
      message: expect.stringContaining("Rename one") as string,
    });
    rust.files.set("flows/returns.flow.json", "{ nope");
    expect(await refused("flow.run", { flow: "returns", wait: false })).toMatchObject({
      code: "unknown_target",
      message: expect.stringMatching(/^There is no flow called "returns" in shop\.\n\.auxin\/flows\/returns\.flow\.json can't be read: /) as string,
    });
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
