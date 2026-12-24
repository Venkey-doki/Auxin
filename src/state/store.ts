import { create } from "zustand";
import { confirm } from "@tauri-apps/plugin-dialog";
import { api, type Container, type ContainerFacts, type OtelStatus } from "../lib/api";
import type { Config, DetectedService, Group, GroupLayout, ProcStatus, ReadyRule, Runtime, Service, ServiceOverride, View, Workspace } from "../lib/types";
import { basename, composedContainer, deniedContainer, detectPorts, hashColor, refusedPort, takenPorts, uid, unfinishedContainer } from "../lib/util";
import { launchStages, normalizeStages, type LaunchResult } from "./launch";
import { appendLogs, getLogs, systemLog, type LogEntry } from "./logs";
import {
  ALIVE_MS,
  composeUp,
  containersOf,
  containersOn,
  factsOf,
  hasPort,
  isDebugger,
  isNoneOfIts,
  isUp,
  lackedPort,
  LAST_LINES_MS,
  likelyPort,
  lineOf,
  lookAtPorts,
  mayBeUp,
  movedPort,
  nameOf,
  onItsWay,
  openPorts,
  publishedPorts,
  publishes,
  ruledPort,
  toldPort,
  whyNotUp,
  type Expected,
  type Look,
  type OnPort,
} from "./ports";

export interface Toast {
  id: string;
  tone: "error" | "info";
  title: string;
  detail?: string;
}

interface State {
  ready: boolean;
  config: Config;
  detected: DetectedService[];
  scanning: boolean;
  scanError: string | null;
  runtime: Record<string, Runtime>;
  view: View;
  toasts: Toast[];
  paletteOpen: boolean;
  sidebarCollapsed: boolean;
  /** The OpenTelemetry receiver, once known. */
  otel: OtelStatus | null;
  /** Groups being started, by group id. */
  launches: Record<string, Launch>;
}

interface Launch {
  /** The current one, from 1. */
  stage: number;
  of: number;
  /** The ids of the services it waits for. */
  waitingFor: string[];
  /** Why services that the start went on with may not be ready, by id. */
  doubts?: Record<string, string | undefined>;
}

const EMPTY: Config = { version: 1, workspaces: [], activeWorkspaceId: null };

export const useStore = create<State>(() => ({
  ready: false,
  config: EMPTY,
  detected: [],
  scanning: false,
  scanError: null,
  runtime: {},
  view: { type: "overview" },
  toasts: [],
  paletteOpen: false,
  sidebarCollapsed: readPref("auxin.sidebarCollapsed") === "1",
  otel: null,
  launches: {},
}));

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

const set = useStore.setState;
const get = useStore.getState;

/* ---------- derived ---------- */

export function activeWorkspace(s: State = get()): Workspace | undefined {
  return s.config.workspaces.find((w) => w.id === s.config.activeWorkspaceId);
}

let cacheKey: unknown[] = [];
let cacheVal: Service[] = [];

/** Detection merged with the workspace's overrides; memoised on its inputs. */
export function selectServices(s: State): Service[] {
  const ws = activeWorkspace(s);
  const key = [s.detected, ws?.overrides, ws?.manual, ws?.hidden];
  if (key.every((k, i) => k === cacheKey[i])) return cacheVal;
  cacheKey = key;
  if (!ws) return (cacheVal = []);
  const manual: DetectedService[] = ws.manual
    .filter((m) => !s.detected.some((d) => d.id === m.id))
    .map((m) => ({ id: m.id, name: m.name, path: m.path, kind: "custom", framework: null, suggestions: [], defaultCommand: null, venv: null, portHint: null }));
  cacheVal = [...s.detected, ...manual]
    .filter((d) => !ws.hidden.includes(d.id))
    .map((d, index) => {
      const o: ServiceOverride = ws.overrides[d.id] ?? {};
      return {
        id: d.id,
        index: index + 1,
        name: o.name?.trim() || d.name,
        path: d.path,
        kind: d.kind,
        framework: d.framework,
        command: o.command ?? d.defaultCommand ?? "",
        detectedCommand: d.defaultCommand,
        suggestions: d.suggestions,
        savedCommands: o.savedCommands ?? [],
        cwd: o.cwd?.trim() || d.path,
        env: o.env ?? [],
        venv: d.venv,
        useVenv: o.useVenv ?? true,
        color: o.color ?? hashColor(d.id),
        // Of a compose command only its port rule says where it is on this machine.
        portHint:
          ruledPort(o.command ?? d.defaultCommand ?? "", o.ready) ??
          toldPort(o.command ?? d.defaultCommand ?? "", o.env, d.portHint) ??
          o.lastPort ??
          likelyPort(o.command ?? d.defaultCommand ?? ""),
        manual: ws.manual.some((m) => m.id === d.id),
        otel: d.otel === true,
        otelEndpoint: d.otelEndpoint === true,
        spanDelay: d.otelScheduleDelay || undefined,
        spanName: d.otelServiceName || o.name?.trim() || d.name,
        // A service that exports somewhere of its own keeps doing so unless you switch this on.
        sendTraces: o.otel ?? (d.otel === true && d.otelEndpoint !== true),
        ...langfuseState(d, o),
        live: o.live,
      };
    });
  return cacheVal;
}

/** The ports a service names in its log, as seen from this machine: a container only knows those inside it. */
function announcedPorts(id: string, plain: string): number[] {
  const ports = detectPorts(plain);
  if (!ports.length) return ports;
  const command = serviceById(id)?.command ?? "";
  const ruled = ruledPort(command, readyRule(id));
  if (ruled) return [ruled];
  const published = publishedPorts(command);
  return published ? published.filter(([, inside]) => ports.includes(inside)).map(([outside]) => outside) : ports;
}

function readyRule(id: string): ReadyRule | undefined {
  return activeWorkspace()?.overrides[id]?.ready;
}

export function serviceById(id: string): Service | undefined {
  return selectServices(get()).find((s) => s.id === id);
}

export function isLive(r?: Runtime): boolean {
  return !!r && (r.status === "running" || r.status === "starting" || r.status === "stopping");
}

/** Live, and Auxin's own process. One that runs outside Auxin is left alone. */
export function canStop(r?: Runtime): boolean {
  return isLive(r) && !r?.external;
}

/** Drops leading timestamps, pids and log levels so the line's message shows. */
function cleanLine(text: string): string {
  let t = text.trim();
  const prefixes = [
    /^\[?\d{4}-\d{2}-\d{2}[T ][\d:.,]+(Z|[+-]\d{2}:?\d{2})?\]?\s*/,
    /^\[?\d{2}:\d{2}:\d{2}([.,]\d+)?\]?\s*/,
    /^\[?(INFO|DEBUG|TRACE|WARN|WARNING|ERROR|NOTICE|info|debug|warn|error)\]?:?\s*/,
    /^\[Nest\]\s*\d+\s*-\s*/,
    /^\|\s*/,
    /^-\s+/,
  ];
  for (let changed = true; changed;) {
    changed = false;
    for (const re of prefixes) {
      const next = t.replace(re, "");
      if (next !== t) {
        t = next;
        changed = true;
      }
    }
  }
  return t;
}

/* ---------- persistence ---------- */

let saveTimer: number | undefined;
function persist() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    api.saveConfig(JSON.stringify(get().config, null, 2)).catch((e) => toast("error", "Couldn't save settings", String(e)));
  }, 300);
}

export function updateActiveWorkspace(fn: (w: Workspace) => Workspace) {
  const s = get();
  const id = s.config.activeWorkspaceId;
  if (!id) return;
  set({ config: { ...s.config, workspaces: s.config.workspaces.map((w) => (w.id === id ? fn(w) : w)) } });
  persist();
}

/* ---------- toasts ---------- */

export function toast(tone: Toast["tone"], title: string, detail?: string) {
  const t = { id: uid("t"), tone, title, detail };
  set((s) => ({ toasts: [...s.toasts.slice(-3), t] }));
  window.setTimeout(() => dismissToast(t.id), tone === "error" ? 8000 : 4000);
}

export function dismissToast(id: string) {
  set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

/* ---------- boot & workspaces ---------- */

/**
 * Flows used to be sets of services started together; that is what groups do
 * now. Each old flow becomes a group with the same name and services.
 */
function migrateLegacyFlows(config: Config): Config {
  let moved = 0;
  const workspaces = config.workspaces.map((w) => {
    if (!w.flows?.length) return w;
    const groups = [...w.groups];
    for (const f of w.flows) {
      const serviceIds = [...new Set((f.steps ?? []).map((st) => st.serviceId).filter(Boolean))];
      if (!serviceIds.length) continue;
      const taken = groups.some((g) => g.name === f.name);
      groups.push({ id: uid("g"), name: taken ? `${f.name} (flow)` : f.name, serviceIds, layout: "columns" });
      moved++;
    }
    const { flows: _drop, ...rest } = w;
    return { ...rest, groups };
  });
  if (!moved) return config;
  const next = { ...config, workspaces };
  // Persist right away so the notice shows once.
  void api.saveConfig(JSON.stringify(next, null, 2));
  window.setTimeout(
    () => toast("info", "Flows now chain HTTP requests", `Your ${moved} earlier flow${moved > 1 ? "s are" : " is"} now under Groups, with the same services.`),
    600,
  );
  return next;
}

export async function boot() {
  // The receiver starts with the app; a missing one (older backend, browser preview) just means no spans.
  void api
    .otelStatus()
    .then((otel) => set({ otel }))
    .catch(() => undefined);
  try {
    const raw = await api.loadConfig();
    if (raw) {
      const parsed = JSON.parse(raw) as Config;
      if (parsed?.version === 1) set({ config: migrateLegacyFlows(parsed) });
    }
  } catch {
    toast("error", "Settings file was unreadable", "Starting with a fresh configuration.");
  }

  await api.onLogs((events) => {
    const added = appendLogs(events);
    const overrides = activeWorkspace()?.overrides;
    // Keep the last line and any announced port per service.
    const patch: Record<string, Partial<Runtime>> = {};
    const unchecked = new Set<string>();
    for (const e of added) {
      if (e.stream === "system" || !e.plain.trim()) continue;
      const p = (patch[e.id] ??= {});
      const line = cleanLine(e.plain);
      if (line) p.lastLine = line.slice(0, 200);
      const run = latestRun.get(e.id);
      if (run && !isFrom(run, e)) continue;
      const ready = overrides?.[e.id]?.ready;
      if (ready?.kind === "log" && run && printedIn(run, e, ready.text)) run.said = ready.text;
      takenPorts(e.plain).forEach((port) => run?.taken.add(port));
      const denied = deniedContainer(e.plain);
      if (denied) run?.denied.set(...denied);
      const container = composedContainer(e.plain) ?? denied?.[0];
      if (container && run) {
        run.containers.add(container);
        if (run.unfinished.delete(container)) run.facts.delete(container); // it's a new one
        run.saidAt = e.ts;
      }
      const unfinished = unfinishedContainer(e.plain);
      if (unfinished) run?.unfinished.add(unfinished);
      const attached = /^Attaching to (.+)/.exec(e.plain)?.[1];
      if (run && attached) run.attached = { ts: e.ts, to: attached.trim().split(", ") };
      const refused = refusedPort(e.plain);
      if (refused != null) {
        // A debugger's port isn't missed: the service runs on without it.
        if (run && !isDebugger(refused)) run.refused.set(refused, false);
        continue;
      }
      const ports = announcedPorts(e.id, e.plain);
      if (!ports.length) continue;
      p.port = ports[0];
      ports.forEach((port) => run?.refused.has(port) && run.refused.set(port, true));
      // A look has its price, and a log of requests can name a new port in every line: the client's.
      if (run && (run.found || run.named.size >= NAMED_MAX)) continue;
      if (run ? ports.some((port) => !run.named.has(port)) : !get().runtime[e.id]?.port) unchecked.add(e.id);
      ports.forEach((port) => run?.named.add(port));
    }
    if (Object.keys(patch).length) {
      set((s) => {
        const runtime = { ...s.runtime };
        for (const [id, p] of Object.entries(patch)) {
          const prev = runtime[id] ?? { status: "stopped" };
          // The last lines of one that has ended can still arrive.
          runtime[id] = { ...prev, ...p, port: prev.port ?? (isLive(prev) ? p.port : undefined) };
        }
        return { runtime };
      });
    }
    unchecked.forEach((id) => void checkShownPort(id));
  });

  await api.onStatus((ev) => {
    set((s) => {
      const prev = s.runtime[ev.id] ?? { status: "stopped" };
      const next: Runtime = { ...prev, status: ev.status, pid: ev.pid ?? undefined, code: ev.code };
      if (ev.status === "running") {
        next.startedAt = ev.ts;
        next.error = undefined;
      }
      if (ev.status === "stopped" || ev.status === "exited" || ev.status === "crashed") {
        next.pid = undefined;
        next.port = undefined;
      }
      return { runtime: { ...s.runtime, [ev.id]: next } };
    });
    if (ev.status === "crashed") {
      const svc = serviceById(ev.id);
      toast("error", `${svc?.name ?? basename(ev.id)} crashed`, ev.code != null ? `Exit code ${ev.code}` : "Terminated by a signal");
    }
  });

  // Webview reloads (dev) keep processes alive in Rust; re-adopt them.
  const running = await api.running().catch(() => [] as [string, number][]);
  if (running.length) {
    set((s) => {
      const runtime = { ...s.runtime };
      for (const [id, pid] of running) runtime[id] = { status: "running", pid, startedAt: Date.now() };
      return { runtime };
    });
  }

  set({ ready: true });
  if (activeWorkspace()) await rescan();
}

export async function openWorkspace(root: string) {
  if (activeWorkspace()?.root === root) {
    // Its services and a start of them go on as they are.
    set({ view: { type: "overview" } });
    return rescan();
  }
  cancelStarts();
  const s = get();
  let ws = s.config.workspaces.find((w) => w.root === root);
  if (!ws) {
    ws = { id: uid("w"), root, name: basename(root), overrides: {}, manual: [], hidden: [], groups: [] };
    set({ config: { ...s.config, workspaces: [...s.config.workspaces, ws] } });
  }
  set((st) => ({ config: { ...st.config, activeWorkspaceId: ws!.id }, view: { type: "overview" }, detected: [] }));
  persist();
  await rescan();
}

export function forgetWorkspace(id: string) {
  if (id === get().config.activeWorkspaceId) cancelStarts();
  set((s) => {
    const workspaces = s.config.workspaces.filter((w) => w.id !== id);
    const active = s.config.activeWorkspaceId === id ? (workspaces[0]?.id ?? null) : s.config.activeWorkspaceId;
    return { config: { ...s.config, workspaces, activeWorkspaceId: active } };
  });
  persist();
  void rescan();
}

let latestScan = 0;

export async function rescan() {
  const scan = ++latestScan;
  const ws = activeWorkspace();
  if (!ws) return set({ detected: [], scanning: false });
  set({ scanning: true, scanError: null });
  const found = await api.scanWorkspace(ws.root).then(
    (detected) => ({ detected }),
    (e) => ({ scanError: String(e) }),
  );
  // An earlier one may be of the folder that was open before.
  if (scan === latestScan) set({ ...found, scanning: false });
}

/* ---------- services ---------- */

export function setOverride(id: string, patch: Partial<ServiceOverride>) {
  // Where it was last time says nothing about another command.
  const forget = patch.command !== undefined && patch.command !== serviceById(id)?.command && { lastPort: undefined };
  updateActiveWorkspace((w) => ({ ...w, overrides: { ...w.overrides, [id]: { ...w.overrides[id], ...forget, ...patch } } }));
  // A port rule can say where a compose command really is.
  if (patch.ready && isLive(get().runtime[id])) void checkShownPort(id);
}

/**
 * Shows the port a service really listens on, and remembers it, so {{service}} resolves even while it's stopped.
 * What its log names first may be a port that's taken, or where something it uses runs. `ready`: it's up there.
 */
async function checkShownPort(id: string, ready = false): Promise<void> {
  const svc = serviceById(id);
  const status = get().runtime[id]?.status;
  // One that has finished may have left something running, but no other that has ended is on any port.
  if (!svc || !status || status === "crashed" || status === "stopped") return;
  const run = latestRun.get(id);
  const ruled = ruledPort(svc.command, readyRule(id));
  const look = await lookAt(svc, ruled ? { kind: "port", port: ruled } : { kind: "auto" });
  if (latestRun.get(id) !== run) return;
  if (get().runtime[id]?.status !== status) return checkShownPort(id, ready); // what was seen may no longer be so
  const { told, last, open, own, certain, containers, outside } = look;
  const shown = get().runtime[id]?.port;
  const named = [...(run?.named ?? [])];
  // A container's log names the port it has inside.
  const published = Object.values(containers ?? {}).flatMap(({ ports }) => ports?.find(([, inside]) => named.includes(inside))?.[0] ?? []);
  const candidates = [shown, ...published, ...named, ...last, movedPort(look), ...told].filter((p) => p != null);
  // A folder's .env can be meant for other services too. If it can't be told which of them has the port, the log has to say.
  const { runtime } = get();
  const others = selectServices(get()).filter((s) => s.id !== id && isLive(runtime[s.id]));
  const isIts = (p: number) => certain || named.includes(p) || !others.some((s) => expectedPort(s) === p);
  // The one it was told to use comes first, even if it has only just said that it's about to open it.
  const main = told.find((p) => (own.includes(p) ? isIts(p) : named.includes(p) && !open.includes(p)));
  const port = main ?? candidates.find((p) => own.includes(p)) ?? shown;
  if (!port || (status === "exited" && !own.includes(port))) return;
  if (port !== shown) set((s) => ({ runtime: { ...s.runtime, [id]: { ...s.runtime[id], port } } }));
  const elsewhere = !told.includes(port) && onItsWay(look);
  if (run && elsewhere) void lookAgain(id, run);
  else if (run && own.includes(port)) run.found = true;
  // Where its terminal may have told it to be says nothing about its next start here.
  if (elsewhere && (outside || !ready)) return;
  // Nor does where the old command is, if that still runs after a change.
  if (run && run.command !== serviceById(id)?.command) return;
  // One that's open without being its own is someone else's. A closed one may still be on its way.
  const foreign = open.includes(port) && !own.includes(port);
  const { lastPort } = activeWorkspace()?.overrides[id] ?? {};
  if (foreign ? lastPort === port : lastPort !== port) setOverride(id, { lastPort: foreign ? undefined : port });
}

/**
 * A service may get to the port it was told to use without a word, long after it named one for metrics. So as long
 * as another one is shown for it, this looks again: the longer it has been running, the less often.
 */
async function lookAgain(id: string, run: Run) {
  if (run.again) return;
  run.again = true;
  for (;;) {
    await new Promise((next) => window.setTimeout(next, Math.max(1_000, (Date.now() - run.ts) / 10)));
    if (run.found || latestRun.get(id) !== run || !isLive(get().runtime[id])) return;
    // A start that waits for it looks often enough by itself, and ends with what we need.
    if (!Object.values(get().launches).some((l) => l.waitingFor.includes(id))) await checkShownPort(id);
  }
}

export function resetOverride(id: string) {
  const { command, detectedCommand } = serviceById(id) ?? {};
  updateActiveWorkspace((w) => {
    // Saved commands survive a reset; everything else returns to detection.
    const overrides = { ...w.overrides };
    const { savedCommands } = overrides[id] ?? {};
    const lastPort = command === detectedCommand ? overrides[id]?.lastPort : undefined;
    if (savedCommands?.length || lastPort) overrides[id] = { savedCommands, lastPort };
    else delete overrides[id];
    return { ...w, overrides };
  });
}

export function hideService(id: string, hidden: boolean) {
  updateActiveWorkspace((w) => ({ ...w, hidden: hidden ? [...w.hidden, id] : w.hidden.filter((h) => h !== id) }));
  if (hidden && get().view.type === "service") set({ view: { type: "overview" } });
}

export async function addManualService(path: string) {
  const detected = await api.inspectFolder(path).catch(() => null);
  updateActiveWorkspace((w) => ({ ...w, manual: [...w.manual.filter((m) => m.id !== path), { id: path, name: basename(path), path }] }));
  if (detected) set((s) => ({ detected: s.detected.some((d) => d.id === detected.id) ? s.detected : [...s.detected, detected] }));
  set({ view: { type: "service", id: path } });
}

export function removeManualService(id: string) {
  updateActiveWorkspace((w) => ({ ...w, manual: w.manual.filter((m) => m.id !== id) }));
  set((s) => ({ detected: s.detected.filter((d) => d.id !== id || !d.path.startsWith(activeWorkspace()?.root ?? "\0")) }));
  set({ view: { type: "overview" } });
}

interface Run {
  /** The command set for the service when it began. */
  command?: string;
  /** Where it begins in the service's log. */
  seq: number;
  ts: number;
  /** The text its ready rule looks for, once printed: the log can be cleared. */
  said?: string;
  /** What its log says about ports: see `Expected`. */
  named: Set<number>;
  refused: Map<number, boolean>;
  taken: Set<number>;
  /** The names of the containers that Compose's output says are its own. */
  containers: Set<string>;
  /** Those it has begun to create or replace. */
  unfinished: Set<string>;
  /** Those that Docker couldn't give this port. */
  denied: Map<string, number>;
  /** What Docker said about some when it was asked, which can take it 3 s. */
  facts: Map<string, Promise<ContainerFacts | null>>;
  /** When it last named one. */
  saidAt?: number;
  /** Since when it's attached to some, and which. If its output can't be seen, since it began. */
  attached?: { ts: number; to: string[] };
  /** The containers it was ready with. */
  readyWith?: Set<string>;
  /** Whether the port shown for it is known to be its own. */
  found?: boolean;
  /** Whether `lookAgain` has it. */
  again?: boolean;
  /** While it has no process yet, so nothing to stop: whether it was stopped all the same. */
  creation?: { stopped: boolean };
  /** Ports that were open before it began. */
  before?: Set<number>;
  /** Whether a start went on with it without knowing that it's up. */
  doubted?: boolean;
  /** Whether it was started outside Auxin, with another command than the one set here. */
  other?: boolean;
}
/** A service says less than this about its own ports. */
const NAMED_MAX = 10;
const latestRun = new Map<string, Run>();
/** The containers that ran before a service was started, or before the first of several tries. */
const ranBefore = new Map<string, Set<string>>();

/** What was logged up to now belongs to an earlier run. */
function beginRun(id: string): Run {
  const lines = getLogs(id);
  const seq = lines[lines.length - 1]?.seq ?? 0;
  const command = serviceById(id)?.command;
  const ports = { named: new Set<number>(), refused: new Map(), taken: new Set<number>() };
  const containers = { containers: new Set<string>(), unfinished: new Set<string>(), denied: new Map(), facts: new Map() };
  const run: Run = { command, seq, ts: Date.now(), ...ports, ...containers };
  latestRun.set(id, run);
  return run;
}

/** Services being stopped only to start again. */
const restarting = new Set<string>();

export async function startService(id: string): Promise<boolean> {
  const svc = serviceById(id);
  if (!svc) return false;
  if (get().runtime[id]?.external) toast("info", `${svc.name} is already running outside Auxin`, "To start it here, stop it in its own terminal first.");
  if (isLive(get().runtime[id])) return true;
  if (!svc.command.trim()) {
    toast("error", `${svc.name} has no start command`, "Open the service and set one under Command.");
    set({ view: { type: "service", id } });
    return false;
  }
  // What the run before left running is its own. Of containers, Docker and Compose know better.
  const finished = get().runtime[id]?.status === "exited" && !composeUp(svc.command) ? latestRun.get(id) : undefined;
  set((s) => ({
    runtime: { ...s.runtime, [id]: { ...s.runtime[id], status: "starting", startedAt: Date.now(), code: undefined, error: undefined, port: undefined } },
  }));
  const run = beginRun(id);
  const creation = (run.creation = { stopped: false });
  try {
    let env = tracedEnv(svc);
    if (svc.langfuse === "proxy") env = await withLangfuseProxy(env, svc);
    const liveHelper = svc.live === true && canShowLive(svc);
    run.before = new Set(await openPorts());
    finished?.named.forEach((p) => !finished.before?.has(p) && run.before?.delete(p));
    if (!creation.stopped) await api.start({ id, command: svc.command, cwd: svc.cwd, env, venv: svc.useVenv ? svc.venv : null, liveHelper });
  } catch (e) {
    if (!creation.stopped) {
      const msg = String(e);
      systemLog(id, `Could not start: ${msg}`);
      set((s) => ({ runtime: { ...s.runtime, [id]: { ...s.runtime[id], status: "crashed", error: msg } } }));
      toast("error", `Couldn't start ${svc.name}`, msg);
      return false;
    }
  } finally {
    run.creation = undefined;
  }
  if (!creation.stopped) return true;
  // Now there is a process to stop, or it's certain that there won't be one.
  await stopProcess(id);
  return false;
}

/** The service's own variables, and those that send its traces to Auxin as its settings say. */
function tracedEnv(svc: Service): [string, string][] {
  const port = get().otel?.port ?? null;
  // Rust trims the names too, and there a second " NAME" would beat the one set here.
  const own = svc.env.map(([k, v]): [string, string] => [k.trim(), v]);
  const env = withOtelEnv(own, svc.spanName, svc.sendTraces ? port : null, svc.spanDelay);
  return svc.langfuse === "receive" ? withLangfuseEnv(env, svc.spanName, port, svc.spanDelay) : env;
}

/**
 * The tracing variables for a command that runs outside Auxin; its other variables are its terminal's.
 * Never the pass-through to its own Langfuse, which it would lose as soon as Auxin closes.
 */
export function outsideEnv(svc?: Service): [string, string][] {
  if (!svc) return withOtelEnv([], "", get().otel?.port ?? null).filter(([k]) => k !== "OTEL_SERVICE_NAME");
  return tracedEnv(svc).filter(([k]) => /^(OTEL|LANGFUSE)_/.test(k));
}

/**
 * Points a service's OpenTelemetry exporter at Auxin's receiver. These are the
 * standard variables every SDK reads; variables set on the service in Auxin win.
 * `name` and `delay` are the service's own OTEL_SERVICE_NAME and
 * OTEL_BSP_SCHEDULE_DELAY when its .env has them, because .env loaders leave
 * variables that are already set alone.
 */
export function withOtelEnv(env: [string, string][], name: string, port: number | null, delay = "200"): [string, string][] {
  if (!port) return env;
  const add: [string, string][] = [
    ["OTEL_EXPORTER_OTLP_ENDPOINT", `http://127.0.0.1:${port}`],
    ["OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf"],
    ["OTEL_SERVICE_NAME", name],
    // SDKs hold finished spans for up to 5 s by default, so a flow's trace would show up late.
    ["OTEL_BSP_SCHEDULE_DELAY", delay],
  ];
  return [...env, ...add.filter(([k]) => !env.some(([x]) => x === k))];
}

/** In the order the Python SDK prefers them. It never reads the last. */
const LANGFUSE_URLS = ["LANGFUSE_BASE_URL", "LANGFUSE_HOST", "LANGFUSE_BASEURL"];
/** The same for the JavaScript SDK, which never reads LANGFUSE_HOST. If only that is set, the service's code may read it. */
const LANGFUSE_URLS_JS = ["LANGFUSE_BASE_URL", "LANGFUSE_BASEURL", "LANGFUSE_HOST"];
const LANGFUSE_KEYS = ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"];

function langfuseState(d: DetectedService, o: ServiceOverride): Pick<Service, "langfuse" | "langfuseUrl"> {
  if (!d.langfuse) return {};
  // An address set here counts as its own too: placeholder keys must not be sent there.
  const own = d.langfuseKeys || (o.env ?? []).some(([k]) => [...LANGFUSE_URLS, ...LANGFUSE_KEYS].includes(k.trim()));
  if (!own) return { langfuse: o.langfuse === "receive" ? "receive" : "off" };
  const langfuseUrl = ownLangfuseUrl(d, o);
  return { langfuse: o.langfuse === "proxy" && langfuseUrl ? "proxy" : "own", langfuseUrl };
}

/** Where a service's own settings send its traces, without any login. Undefined if that isn't a web address. */
function ownLangfuseUrl(d: DetectedService, o: ServiceOverride): string | undefined {
  // A variable set here replaces the same one from .env or the shell, and no other. The last of two rows
  // for one variable is the one the service is started with.
  const own = new Map([...(d.langfuseUrls ?? []), ...(o.env ?? [])].map(([k, v]) => [k.trim(), v.trim()]));
  const set = (d.langfuseJs ? LANGFUSE_URLS_JS : LANGFUSE_URLS).map((k) => own.get(k)).find(Boolean);
  try {
    // Without an address, every SDK version uses Langfuse's cloud.
    const url = new URL(set ?? "https://cloud.langfuse.com");
    return /^https?:$/.test(url.protocol) ? url.origin + url.pathname.replace(/\/+$/, "") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Points a service's Langfuse SDK at Auxin's receiver, for a service with no Langfuse settings.
 *
 * Checked by running Python SDKs 2.60, 3.0, 3.15, 4.18 and 5.3, and JavaScript SDKs 3.39, 4.0,
 * 4.6, 5.14 and 6.2:
 * - Current versions of both read LANGFUSE_BASE_URL first. Python 2.60 and 3.0 read only
 *   LANGFUSE_HOST, and JavaScript 3 (the `langfuse` package) reads only LANGFUSE_BASEURL. All are
 *   set, because a version that finds none sends to Langfuse's cloud.
 * - Traces go to <address>/api/public/otel/v1/traces. Python 2 and JavaScript 3 use
 *   /api/public/ingestion instead, a format Auxin doesn't read.
 * - Python sends nothing without keys, so it gets placeholders.
 */
export function withLangfuseEnv(env: [string, string][], name: string, port: number | null, delay?: string): [string, string][] {
  if (!port) return env;
  return pointLangfuse(env, name, `http://127.0.0.1:${port}`, delay, LANGFUSE_KEYS);
}

/**
 * Has a service's Langfuse SDK go through Auxin to its own Langfuse, with its own keys. Everything is
 * passed on, because prompts, scores and datasets use the same address as traces.
 */
export async function withLangfuseProxy(env: [string, string][], svc: Service): Promise<[string, string][]> {
  const upstream = svc.langfuseUrl!;
  try {
    const port = await api.langfuseProxy(upstream);
    // The path stays in the address the SDK is given, so it asks for exactly what it would without Auxin.
    const url = `http://127.0.0.1:${port}${new URL(upstream).pathname.replace(/\/$/, "")}`;
    const others = env.filter(([k]) => !LANGFUSE_URLS.includes(k.trim()));
    return pointLangfuse(others, svc.spanName, url, svc.spanDelay);
  } catch (e) {
    systemLog(svc.id, `Its Langfuse traces won't show in Auxin this time: ${e}`);
    return env;
  }
}

function pointLangfuse(env: [string, string][], name: string, url: string, delay = "200", placeholders: string[] = []): [string, string][] {
  const add: [string, string][] = [
    ...LANGFUSE_URLS.map((k): [string, string] => [k, url]),
    ...placeholders.map((k): [string, string] => [k, "auxin-placeholder"]),
    // The SDK exports through OpenTelemetry, so these name its spans and send them soon rather than after 5 s.
    ["OTEL_SERVICE_NAME", name],
    ["OTEL_BSP_SCHEDULE_DELAY", delay],
  ];
  return [...env, ...add.filter(([k]) => !env.some(([x]) => x === k))];
}

/** Whether a service is started with its traces, or those of its Langfuse SDK, sent to Auxin. */
export function tracesReachAuxin(s: Service): boolean {
  return s.sendTraces || s.langfuse === "receive" || s.langfuse === "proxy";
}

/** Kinds of service that can run Node or Python, which have a start helper. */
const HELPED_KINDS = ["node", "python", "procfile", "make", "custom"];

/** Whether a service's steps can show while they run. Auxin has to get their ends too, or they would never seem to end. */
export function canShowLive(s: Service): boolean {
  return HELPED_KINDS.includes(s.kind) && tracesReachAuxin(s);
}

/** The workspace service a span's `service.name` belongs to. */
export function serviceForSpan(services: Service[], name: string): Service | undefined {
  const n = name.toLowerCase();
  return services.find((s) => s.spanName.toLowerCase() === n) ?? services.find((s) => s.name.toLowerCase() === n);
}

export async function stopService(id: string) {
  // The last word counts: a restart under way doesn't start it again.
  restarting.delete(id);
  await stopProcess(id);
}

async function stopProcess(id: string) {
  if (!canStop(get().runtime[id])) return;
  const settle = (status: ProcStatus) => set((s) => ({ runtime: { ...s.runtime, [id]: { ...s.runtime[id], status } } }));
  const creation = latestRun.get(id)?.creation;
  if (creation) {
    // Its start stops it. Until then it isn't "stopped", as another start would get in the way of this one.
    creation.stopped = true;
    return settle("stopping");
  }
  // Already gone: settle the UI.
  await api.stop(id).catch(() => settle("stopped"));
}

export async function restartService(id: string) {
  if (canStop(get().runtime[id])) {
    restarting.add(id);
    await stopProcess(id);
    await waitFor(() => !isLive(get().runtime[id]), 8000);
    if (!restarting.delete(id)) return;
  }
  await startService(id);
}

export function stopAll(ids?: string[]) {
  cancelStarts(ids);
  const runtime = get().runtime;
  (ids ?? Object.keys(runtime)).filter((id) => canStop(runtime[id])).forEach((id) => void stopService(id));
}

/** Shown for a service that runs outside Auxin, where its log would be. */
export const OUTPUT_ELSEWHERE = "Its output stays in its own terminal.";

/** A service that `auxin run` has started in a terminal shows as running. False if it already runs, here or there. */
export function startedOutside(id: string, pid: number, command: string): boolean {
  if (isLive(get().runtime[id])) return false;
  const words = (cmd = "") => cmd.replace(/["']/g, "").trim().split(/\s+/).join(" ");
  const run = beginRun(id);
  run.other = words(command) !== words(serviceById(id)?.command);
  run.attached = { ts: run.ts, to: [] };
  void openPorts().then((ports) => (run.before = new Set(ports)));
  set((s) => ({ runtime: { ...s.runtime, [id]: { status: "running", external: true, pid, startedAt: Date.now() } } }));
  // A script given to a shell can have many lines.
  systemLog(id, `$ ${command.replace(/\s+/g, " ")}`);
  systemLog(id, "Running outside Auxin.");
  systemLog(id, OUTPUT_ELSEWHERE);
  return true;
}

/** Exit codes after Ctrl-C (the last is Windows'), a closed terminal and `kill`: it was stopped, it didn't crash. */
const STOPPED_CODES = [130, 129, 143, -1073741510];

/** It has ended, with this exit code; or nobody can tell any more, when `auxin run` itself was killed. */
export function endedOutside(id: string, code?: number) {
  const status = code === 0 ? "exited" : code === undefined || STOPPED_CODES.includes(code) ? "stopped" : "crashed";
  systemLog(id, code === undefined ? "Lost touch with its terminal. It may still be running there." : `Process exited with code ${code}`);
  set((s) => ({ runtime: { ...s.runtime, [id]: { status, code, startedAt: s.runtime[id]?.startedAt } } }));
}

/** Resolves once `cond` holds after a change of the store; false if the time is up first. */
export function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (cond()) return resolve(true);
    const started = Date.now();
    const unsub = useStore.subscribe(() => {
      if (cond()) {
        unsub();
        resolve(true);
      } else if (Date.now() - started > timeoutMs) {
        unsub();
        resolve(false);
      }
    });
    window.setTimeout(() => {
      unsub();
      resolve(cond());
    }, timeoutMs);
  });
}

/* ---------- starting a group in order ---------- */

/** How long to wait for one service. Its rule may still come true later; it isn't stopped. */
const READY_LIMIT_MS = 60_000;
const LOOK_EVERY_MS = 250;
const LET_GO_MS = 2_000;

const starts = new Map<string, { serviceIds: string[]; abort: AbortController; result: Promise<LaunchResult> }>();

/**
 * Starts the group's services stage by stage; a second call joins the start under way. The group is
 * the saved one with this id, unless you pass one made for the occasion.
 */
export function startGroup(id: string, group = activeWorkspace()?.groups.find((g) => g.id === id)): Promise<LaunchResult> {
  const current = starts.get(id);
  if (current) return current.result;
  const ws = activeWorkspace();
  if (!ws || !group) return Promise.resolve({ status: "cancelled" });
  // A group can still list a service whose folder is gone or hidden.
  const services = new Map(selectServices(get()).map((s) => [s.id, s]));
  const stages = normalizeStages({ ...group, serviceIds: group.serviceIds.filter((sid) => services.has(sid)) });
  const abort = new AbortController();
  const result = runStages(group, stages, services, ws.overrides, abort).finally(() => {
    // Also ends the waits that a failure left behind. After a cancel, `id` may belong to a newer start.
    if (starts.get(id)?.abort === abort) cancelGroupStart(id);
  });
  starts.set(id, { serviceIds: stages.flat(), abort, result });
  return result;
}

/** Starts nothing more; services already started keep running. */
export function cancelGroupStart(id: string) {
  starts.get(id)?.abort.abort();
  starts.delete(id);
  set((s) => {
    const { [id]: _ended, ...launches } = s.launches;
    return { launches };
  });
}

/** Cancels the group starts these services are part of; all of them when none are named. */
function cancelStarts(serviceIds?: string[]) {
  for (const [id, start] of [...starts]) {
    if (!serviceIds || start.serviceIds.some((sid) => serviceIds.includes(sid))) cancelGroupStart(id);
  }
}

/** The order and `overrides` are as they were when the start began: a change made since applies from the next one. */
async function runStages(
  { id, name }: Group,
  stages: string[][],
  services: Map<string, Service>,
  overrides: Workspace["overrides"],
  abort: AbortController,
): Promise<LaunchResult> {
  const { signal } = abort;
  const ruleOf = (sid: string): ReadyRule => overrides[sid]?.ready ?? { kind: "auto" };
  const notStartedBecause = new Map<string, string>();
  const started = new Set<string>();

  const progress = (change: (launch: Launch) => Partial<Launch>) =>
    set((s) => ({ launches: { ...s.launches, [id]: { ...s.launches[id], ...change(s.launches[id]) } } }));

  const ready = new Set<string>();
  const becomeReady = async (sid: string): Promise<string | null> => {
    let doubt: string | undefined;
    const why = await waitReady(services.get(sid)!, ruleOf(sid), signal, (d) => (doubt = d));
    // Once cancelled, this group's progress is gone, or belongs to a newer start.
    if (why || signal.aborted) return why ?? "cancelled";
    ready.add(sid);
    progress(({ waitingFor, doubts }) => ({
      waitingFor: waitingFor.filter((x) => x !== sid),
      doubts: doubt || doubts ? { ...doubts, [sid]: doubt } : undefined,
    }));
    return null;
  };

  // One that was ready can still go down while others are waited for; what comes after it shouldn't start then.
  let lost: { serviceId: string; why: string } | undefined;
  const lose = (serviceId: string, why: string) => {
    lost = { serviceId, why };
    abort.abort();
  };
  /** Settles once every service that was restarted after it was ready is ready again. */
  let comingBack: Promise<unknown> = Promise.resolve();
  const unsubscribe = useStore.subscribe(() => {
    if (signal.aborted) return;
    for (const sid of ready) {
      const why = whyDown(services.get(sid)!);
      if (!why) continue;
      if (!restarting.has(sid)) return lose(sid, why);
      ready.delete(sid);
      const again = becomeReady(sid).then((problem) => void (problem && !signal.aborted && lose(sid, problem)));
      comingBack = Promise.all([comingBack, again]);
      progress(({ waitingFor }) => ({ waitingFor: [...waitingFor, sid] }));
    }
  });

  let result = await launchStages(stages, {
    cancelled: () => signal.aborted,
    start: async (sid) => {
      const stage = stages.findIndex((ids) => ids.includes(sid));
      progress(() => ({ stage: stage + 1, of: stages.length, waitingFor: stages[stage] }));
      // It starts with the command it has by now, which also says where to look for it.
      services.set(sid, serviceById(sid) ?? services.get(sid)!);
      const why = await startInOrder(services.get(sid)!, ruleOf(sid), signal);
      if (why) notStartedBecause.set(sid, why);
      else started.add(sid);
      return !why;
    },
    waitReady: async (sid) => {
      const why = await becomeReady(sid);
      if (why) return { ok: false, why };
      // Another one may be restarted while this waits.
      for (let seen; seen !== comingBack;) await (seen = comingBack);
      return { ok: true };
    },
  }).finally(unsubscribe);
  if (lost) {
    const { serviceId } = lost;
    // One whose process is still being created does start.
    const missed = stages.flat().filter((sid) => sid !== serviceId && !started.has(sid) && !isLive(get().runtime[sid]));
    result = { status: "failed", ...lost, notStarted: missed };
  }
  if (result.status !== "failed") return result;

  const why = notStartedBecause.get(result.serviceId) ?? result.why;
  // A crash has its own notice; say more only when it kept others from starting.
  if (result.notStarted.length || get().runtime[result.serviceId]?.status !== "crashed") {
    const missed = result.notStarted.map((sid) => services.get(sid)!.name).join(", ");
    // One service started by itself goes by its own id.
    toast(
      "error",
      id === result.serviceId ? `Couldn't start ${name}` : `Couldn't start all of ${name}`,
      missed ? `${why.replace(/\.$/, "")}. Not started: ${missed}` : why,
    );
  }
  return { ...result, why };
}

/** Why a service that was started is down, if it is. Finishing cleanly doesn't count: some are meant to. */
function whyDown({ id, name }: Service): string | null {
  const r = get().runtime[id];
  if (r.status === "crashed") return r.code != null ? `${name} crashed with exit code ${r.code}` : `${name} crashed`;
  return r.status === "stopping" || r.status === "stopped" ? `${name} was stopped` : null;
}

/** How long ago a service began to run. */
const upFor = (r: Runtime) => (r.status === "starting" ? 0 : Date.now() - (r.startedAt ?? 0));

/** Starts a service unless it's up already. Returns why it couldn't, if so. */
async function startInOrder(svc: Service, rule: ReadyRule, signal: AbortSignal): Promise<string | null> {
  const { id, name } = svc;
  // One that is still shutting down has to go before it can start again.
  if (get().runtime[id]?.status === "stopping") await waitFor(() => signal.aborted || !isLive(get().runtime[id]), 8000);
  if (isLive(get().runtime[id])) return null;
  if (!svc.command.trim()) return `${name} has no start command`;

  // After a stop, what's left of its last run can hold the port a little longer.
  const until = Date.now() + (latestRun.has(id) ? LET_GO_MS : 0);
  for (;;) {
    const { told, named, last, open, own, disputed, inUse } = await lookAt(svc, rule, true);
    if (signal.aborted) return "cancelled";
    if (isLive(get().runtime[id])) return null;
    // What starts containers or a daemon finishes, and leaves the port open.
    if (get().runtime[id]?.status === "exited" && (told.length ? told : named).some((p) => own.includes(p))) return null;
    // Another program's port can't become this service's. If a container has it, Compose has to say whose that is.
    const taken = [...told, ...last].find((p) => open.includes(p) && !own.includes(p));
    if (taken == null || disputed) break;
    if (Date.now() >= until) {
      if (told.includes(taken)) return inUse(taken);
      break; // where it was last time is only a guess: a dev server moves on to the next free port
    }
    await nextLook(id, signal);
  }

  if (await startService(id)) return null;
  const error = get().runtime[id]?.error;
  return error ? `${name} couldn't start: ${error}` : `${name} was stopped`;
}

/** Waits until a started service counts as ready. Returns why it doesn't, if so. Tells `inDoubt` why it may not be, if that's only likely. */
async function waitReady(svc: Service, rule: ReadyRule, signal: AbortSignal, inDoubt: (why: string) => void): Promise<string | null> {
  const { id, name } = svc;
  // Outside Auxin its output can't be seen, but its ports can. They only say something if it runs what we know.
  if (get().runtime[id].external && (rule.kind === "auto" || rule.kind === "log")) {
    rule = latestRun.get(id)?.other ? { kind: "delay", ms: ALIVE_MS } : { kind: "auto" };
  }
  let began = Date.now();
  // Up for longer than we'd wait: it counts as ready, as its log may no longer go back that far. One that a start went
  // on with in doubt is looked at once more, as nothing may have changed.
  if (rule.kind !== "exit" && get().runtime[id].status === "running" && upFor(get().runtime[id]) >= READY_LIMIT_MS) {
    if (rule.kind !== "auto" || !latestRun.get(id)?.doubted) return null;
    began = 0;
  }

  /** What there was to see, and since when. */
  let sight: { of: string; since: number } | undefined;
  for (;;) {
    const before = get().runtime[id]?.status;
    const auto = rule.kind === "auto";
    const look = auto || rule.kind === "port" ? await lookAt(svc, rule) : null;
    if (signal.aborted) return "cancelled";
    if (restarting.has(id)) {
      // It comes back with the command it has by then, and gets its full time again.
      svc = serviceById(id) ?? svc;
      began = Date.now();
      await nextLook(id, signal);
      continue;
    }
    const r = get().runtime[id];
    if (look && r.status !== before) continue; // what was seen may no longer be so
    const lacked = look ? lackedPort(look) : undefined;
    const down = whyDown(svc);
    if (down) return r.status === "crashed" && lacked != null ? `${down}. ${await look!.inUse(lacked)}` : down;

    // For one that listens on something, what else its log names, such as its clients' ports, changes nothing.
    const named = look?.own.length ? look.named.filter((p) => look.own.includes(p)) : look?.named;
    const of = [r.status, r.startedAt, named, look && movedPort(look), Object.keys(look?.containers ?? {}).sort()].join();
    if (sight?.of !== of) sight = { of, since: sight || r.status === "starting" ? Date.now() : (r.startedAt ?? 0) };
    const finished = r.status === "exited";
    const steady = Date.now() - sight.since;
    // What Compose says last, maybe whose container has the port, can come after the news that it ended.
    const early = finished && steady < LAST_LINES_MS && ruledPort(svc.command, rule);
    if (look && !early && isUp(look, { auto, finished, steady })) {
      const run = latestRun.get(id);
      if (run && look.containers) run.readyWith = new Set(Object.keys(look.containers));
      void checkShownPort(id, true);
      return null;
    }
    if (finished && !early && lacked != null) return `${name} finished early. ${await look!.inUse(lacked)}`;
    if (rule.kind === "delay" && upFor(r) >= rule.ms) return null;
    if (rule.kind === "exit" && finished) return null;
    if (rule.kind === "log") {
      if (hasPrinted(id, rule.text)) return null;
      if (finished && steady >= LAST_LINES_MS) return `${name} finished before its log said "${rule.text}"`;
    }

    if (rule.kind !== "delay" && Date.now() - began >= READY_LIMIT_MS) {
      let what = rule.kind === "log" ? `Waiting for its log to say "${rule.text}".` : "Waiting for it to finish.";
      if (look) what = lacked != null ? `${await look.inUse(lacked)}.` : whyNotUp(look);
      if (look && auto && r.status !== "starting" && (!began || mayBeUp(look, finished))) {
        const doubt = `${what} It${finished ? " finished without an error" : "'s still running"}, so the start went on after ${READY_LIMIT_MS / 1000} s.`;
        toast("info", `${name} may not be ready`, doubt);
        // The toast is gone within seconds.
        systemLog(id, `It may not be ready. ${doubt}`);
        inDoubt(doubt);
        const run = latestRun.get(id);
        if (run) run.doubted = true;
        return null;
      }
      return `${name} didn't become ready in ${READY_LIMIT_MS / 1000} s. ${what}`;
    }
    await nextLook(id, signal);
  }
}

/** Sees which of the ports a service may be on are open, and which it listens on itself. `before`: it's yet to be started. */
async function lookAt(svc: Service, rule: ReadyRule, before = false): Promise<Look> {
  const expected = expectedPorts(svc, rule);
  const { told, named, last, refused, taken } = expected;
  const pids = Object.values(get().runtime).flatMap((r) => (isLive(r) && r.pid ? [r.pid] : []));
  const [found, { open, listening }] = await Promise.all([containersFor(svc, expected, before), lookAtPorts([...told, ...named, ...last], pids)]);
  const { containers } = found;
  const { runtime } = get();
  const portsOf = (id: string) => {
    const r = runtime[id];
    if (!isLive(r)) return [];
    // One that has only just started isn't in there yet.
    const ports = listening && listening[r.pid ?? 0];
    return ports === undefined ? [] : ports;
  };
  const others = selectServices(get()).filter((s) => s.id !== svc.id);
  const holder = (port: number) => others.find((s) => portsOf(s.id)?.includes(port));
  const inUse = async (port: number) => {
    const claims = holder(port) || !port ? [] : await Promise.all(others.map((s) => publishes(s, port)));
    // Where neither the system nor Docker can tell, a service's log has to do.
    const by = holder(port) ?? others.find((s, i) => claims[i] ?? (portsOf(s.id) === null && runtime[s.id].port === port));
    return `${port ? `Port ${port}` : "The port it wants"} is already in use by ${by?.name ?? "another program"}`;
  };

  // When it can't be told what a service listens on, or it has finished and may have left something running,
  // all there is to go by is that a port is open and no other service has it.
  const finished = runtime[svc.id]?.status === "exited";
  const openBefore = latestRun.get(svc.id)?.before;
  // A port in the log of one that has finished may also be what it waited for.
  const left = (p: number) => !openBefore?.has(p) && !others.some((s) => runtime[s.id]?.port === p);
  // If no error says which port the system refused, it's the one the service was told to use, unless its log names that.
  const vague = refused.size === 1 && refused.has(0);
  const lost = (p: number) => taken.includes(p) || refused.get(p) === false || (vague && told.includes(p) && !named.includes(p));
  const likely = [...told, ...(finished ? named.filter(left) : named)].filter((p) => open.includes(p) && !holder(p) && !lost(p));
  const seen = finished ? null : portsOf(svc.id);
  const own = containers ? Object.values(containers).flatMap(({ ports }) => ports?.map(([outside]) => outside) ?? likely) : (seen ?? likely);
  const wanted = composeUp(svc.command)?.services ?? [];
  const disputed = found.disputed && (before || !holder(told[0]));
  return { ...expected, containers, disputed, open, own, certain: seen !== null, wanted, inUse };
}

/** The containers of a service that starts some with compose: see `Look`. */
async function containersFor(svc: Service, { told: [port], outside }: Expected, before: boolean): Promise<Pick<Look, "containers" | "disputed">> {
  const run = latestRun.get(svc.id);
  const up = composeUp(svc.command);
  if (run?.other || !up) return { containers: undefined, disputed: false };
  // If another program runs the command, Compose is asked without the variables that one sets, maybe about another project.
  // So it can't say whose container has the port of a port rule. The command's own output can.
  const its = port && up.wrapped ? null : await containersOf(svc);
  // Compose only lists what the last "up" names, not what those services depend on, nor what something else in the line
  // has started. And a terminal outside Auxin can set some variables too. So then it only counts if it has the port.
  const listsAll = !outside && !up.services.length && !lineOf(svc.command).others.length;
  const mayHavePort = (container: Container) => hasPort(container, port) || (!outside && !container.ports);
  if (!port || (its && (listsAll || Object.values(its).some(mayHavePort)))) return { containers: its, disputed: false };
  // Docker still knows which container has that port, but not whose it is.
  const found = await containersOn(port, svc);
  // If it can't say, what Compose knows is still better than to take whatever is open there for the service. One that is
  // open before the start isn't its own.
  if (!found) return { containers: outside ? null : its, disputed: !before };
  const all = Object.entries(found.on);
  if (before) {
    const triedAgain = get().runtime[svc.id] && run?.command === svc.command && !run?.readyWith;
    if (!triedAgain || !ranBefore.has(svc.id)) ranBefore.set(svc.id, new Set(Object.keys(found.running)));
    const own = all.filter(([container]) => run?.readyWith?.has(container));
    // Compose has named none yet, but it may know that the one on that port is of another project.
    return { containers: Object.fromEntries(own), disputed: own.length < all.length && !(await isNoneOfIts(port, svc)) };
  }
  const isOwn = await Promise.all(all.map(([container]) => !run || isIts(container, svc, port, found, run)));
  const own = all.filter((_, i) => isOwn[i]);
  // One that was left running is up at once, while the command may still fail over another, such as a job.
  const r = get().runtime[svc.id];
  if (isLive(r) && upFor(r) < ALIVE_MS) own.forEach(([, container]) => (container.state = "down"));
  return { containers: Object.fromEntries(own), disputed: isOwn.includes(undefined) };
}

/**
 * Whether a container that has the port of a compose command's port rule is the service's own. Undefined while that isn't
 * known: nobody is blamed without proof. The command's output names its containers, though maybe not all. Of the others,
 * Docker knows the project, and whether it's one of these that should have the port.
 */
async function isIts(container: string, svc: Service, port: number, { on, running }: OnPort, run: Run): Promise<boolean | undefined> {
  const name = nameOf(container);
  if (run.containers.has(name)) return true;
  const named = [...run.containers];
  const { others, reached, passed, attaches } = lineOf(svc.command);
  // A program that runs the "up" may start some too, but most only set variables.
  const alone = !others.length && !composeUp(svc.command)?.wrapped;
  const finished = get().runtime[svc.id]?.status === "exited";
  const settled = (since = Infinity) => Date.now() - since >= ALIVE_MS;

  const facts = (of: string) => {
    if (!run.facts.has(of)) run.facts.set(of, factsOf(of, svc));
    return run.facts.get(of)!;
  };
  // If its port is taken, Docker fails to start a container at first, and later starts it without.
  const lacksPort = async (of: string) =>
    !Object.keys(on).some((holder) => nameOf(holder) === of) && (run.denied.get(of) === port || !!(await facts(of))?.wants.includes(port));
  const thatLackPort = async (names: string[]) => {
    const lacks = await Promise.all(names.map(lacksPort));
    return names.filter((_, i) => lacks[i]);
  };
  // If the command has started one that Compose doesn't name, and that lacks the port, this one may be someone else's.
  const unlessOneLacksIt = async () => {
    const before = ranBefore.get(svc.id);
    const started = Object.keys(running).filter((other) => before && !before.has(other));
    return !(await thatLackPort(started.map(nameOf))).length || undefined;
  };

  // It names none while it pulls, builds or runs a job, and may still fail after that. If it never does, it has to do that
  // the command finished without an error, or that the port was free before.
  if (!named.length) return finished || (!run.before?.has(port) && settled(run.attached?.ts)) ? unlessOneLacksIt() : undefined;

  const listed = new Map(Object.entries(running).map(([other, { project }]) => [nameOf(other), project]));
  const project = listed.get(name);
  const projects = named.flatMap((other) => listed.get(other) ?? []);
  // An "up" only starts those of one project.
  if (alone && projects.length && !projects.includes(project!)) return false;
  projects.push(...(await Promise.all(named.map(facts))).flatMap((known) => known?.project ?? []));
  const isOfProject = !!project && projects.includes(project);

  // Unless it's of the same service, as with "--scale db=2".
  const service = (of: string) => of.replace(/[-_]\d+$/, "");
  const lacking = await thatLackPort(named);
  if (lacking.length && !(isOfProject && lacking.some((other) => service(other) === service(name)))) return false;
  // Compose may yet replace it, until it says no more.
  if (isOfProject) return finished || (!run.unfinished.size && settled(run.saidAt)) || undefined;
  if (!projects.length) return undefined; // Docker doesn't say
  if (!others.length) return alone ? false : undefined;

  // Something else in the line may have started it, if all went well. Before the last "up" attaches, a script may have done
  // so, to a job that's done by now. "web-1" is short for "shop-web-1".
  const { ts, to = [] } = run.attached ?? {};
  const isAttached = () => to.some((it) => listed.has(it) || projects.some((of) => listed.has(`${of}-${it}`)));
  return (finished ? passed : attaches && reached && settled(ts) && isAttached()) ? unlessOneLacksIt() : undefined;
}

let tick: Promise<unknown> | undefined;

/** Resolves when it's time to look again: at once when the service's state changes or the start is cancelled. */
function nextLook(id: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const status = get().runtime[id]?.status;
    const look = () => {
      unsubscribe();
      signal.removeEventListener("abort", look);
      resolve();
    };
    const unsubscribe = useStore.subscribe((s) => s.runtime[id]?.status !== status && look());
    signal.addEventListener("abort", look);
    // The same moment for all that wait, as they then share a look at the ports.
    tick ??= new Promise((next) => window.setTimeout(next, LOOK_EVERY_MS)).then(() => (tick = undefined));
    void tick.then(look);
  });
}

/** Where a service will be listening, as far as its rule goes by that. */
function expectedPorts(svc: Service, rule: ReadyRule): Expected {
  const { status, external } = get().runtime[svc.id] ?? {};
  const compose = composeUp(svc.command);
  const none: Expected = { told: [], named: [], last: [], refused: new Map(), taken: [], outside: !!(external || compose?.wrapped) };
  if (rule.kind === "port") return { ...none, told: [rule.port] };
  // Docker is asked which ports a compose project has; its log only knows the ones inside.
  if (rule.kind !== "auto" || compose) return none;
  const published = publishedPorts(svc.command);
  if (published) return { ...none, told: published.map(([outside]) => outside), outside: false };
  const list = (port: number | null | undefined) => (port ? [port] : []);
  const run = latestRun.get(svc.id);
  return {
    ...none,
    told: list(setPort(svc)),
    // What a service names before it crashes may be something it uses.
    named: status === "crashed" ? [] : [...(run?.named ?? [])],
    // One that has finished may have been started to do something else this time.
    last: status === "exited" ? [] : list(activeWorkspace()?.overrides[svc.id]?.lastPort),
    refused: run?.refused ?? none.refused,
    taken: status === "exited" ? [...(run?.taken ?? [])] : [],
  };
}

/** The port a service is, or will most likely be, on. What it announced beats what we expect. */
export function expectedPort(svc: Service): number | null {
  return get().runtime[svc.id]?.port ?? setPort(svc) ?? activeWorkspace()?.overrides[svc.id]?.lastPort ?? null;
}

/** The port a service is told to use. Null when all we have is where it last ran. */
function setPort(svc: Service): number | null {
  return toldPort(svc.command, svc.env, get().detected.find((d) => d.id === svc.id)?.portHint);
}

/** Whether the service's latest run printed this text. */
function hasPrinted(id: string, text: string): boolean {
  const run = latestRun.get(id);
  return run?.said === text || getLogs(id).some((l) => printedIn(run ?? { seq: 0, ts: 0 }, l, text));
}

function printedIn(run: Pick<Run, "seq" | "ts">, line: LogEntry, text: string): boolean {
  return isFrom(run, line) && line.plain.toLowerCase().includes(text.trim().toLowerCase());
}

function isFrom(run: Pick<Run, "seq" | "ts">, line: LogEntry): boolean {
  // By order and by time: lines of the run before can still arrive after a quick restart.
  return line.seq > run.seq && line.ts >= run.ts && line.stream !== "system";
}

/* ---------- navigation ---------- */

export function navigate(view: View) {
  set({ view, paletteOpen: false });
}

export function toggleSidebar() {
  const next = !get().sidebarCollapsed;
  set({ sidebarCollapsed: next });
  try {
    localStorage.setItem("auxin.sidebarCollapsed", next ? "1" : "0");
  } catch {
    /* per-machine convenience only */
  }
}

export function setPalette(open: boolean) {
  set({ paletteOpen: open });
}

/* ---------- groups ---------- */

export function createGroup(name = "New group", serviceIds: string[] = []): string {
  const g: Group = { id: uid("g"), name, serviceIds, layout: "columns" };
  updateActiveWorkspace((w) => ({ ...w, groups: [...w.groups, g] }));
  set({ view: { type: "group", id: g.id } });
  return g.id;
}

export function updateGroup(id: string, patch: Partial<Group>) {
  updateActiveWorkspace((w) => ({ ...w, groups: w.groups.map((g) => (g.id === id ? { ...g, ...patch } : g)) }));
}

export function setGroupLayout(id: string, layout: GroupLayout) {
  updateGroup(id, { layout });
}

/** Asks first; returns whether the group was deleted. */
export async function confirmDeleteGroup(id: string): Promise<boolean> {
  const g = activeWorkspace()?.groups.find((x) => x.id === id);
  if (!g) return false;
  const ok = await confirm(`Delete the group “${g.name}”? Its services are not stopped or changed.`, {
    title: "Delete group",
    kind: "warning",
    okLabel: "Delete",
    cancelLabel: "Cancel",
  });
  if (ok) deleteGroup(id);
  return ok;
}

export function deleteGroup(id: string) {
  cancelGroupStart(id);
  updateActiveWorkspace((w) => ({ ...w, groups: w.groups.filter((g) => g.id !== id) }));
  const v = get().view;
  if (v.type === "group" && v.id === id) set({ view: { type: "overview" } });
}
