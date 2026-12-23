import { create } from "zustand";
import { confirm } from "@tauri-apps/plugin-dialog";
import { api, type OtelStatus } from "../lib/api";
import type { Config, DetectedService, Group, GroupLayout, ReadyRule, Runtime, Service, ServiceOverride, View, Workspace } from "../lib/types";
import { basename, detectPort, hashColor, saysPortTaken, uid } from "../lib/util";
import { launchStages, normalizeStages, type LaunchResult } from "./launch";
import { appendLogs, getLogs, systemLog, type LogEntry } from "./logs";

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
  /** Groups being started, by group id: the current stage (from 1) and the ids of the services it waits for. */
  launches: Record<string, { stage: number; of: number; waitingFor: string[] }>;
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
        portHint: d.portHint ?? o.lastPort ?? likelyPort(o.command ?? d.defaultCommand ?? ""),
        manual: ws.manual.some((m) => m.id === d.id),
        otel: d.otel === true,
        otelEndpoint: d.otelEndpoint === true,
        spanDelay: d.otelScheduleDelay || undefined,
        spanName: d.otelServiceName || o.name?.trim() || d.name,
        // A service that exports somewhere of its own keeps doing so unless you switch this on.
        sendTraces: o.otel ?? (d.otel === true && d.otelEndpoint !== true),
        ...langfuseState(d, o),
      };
    });
  return cacheVal;
}

/** The port a command tells its service to use. */
function portFromCommand(cmd: string): number | null {
  const published = publishedPorts(cmd);
  if (published) return published[0]?.outside ?? null;
  // Not the end of a longer name: DB_PORT= is where something else runs.
  const m = /(?:^|\W)(?:--port|-p|PORT=)[\s=]?(\d{2,5})/.exec(cmd);
  return m ? Number(m[1]) : null;
}

/** Good enough to show, not to wait for: SERVER_PORT= is most likely the service's own, but it needn't be. */
function likelyPort(cmd: string): number | null {
  return portFromCommand(cmd) ?? (Number(/PORT=(\d{2,5})/.exec(cmd)?.[1]) || null);
}

/** What `docker run -p` publishes: each port on this machine, and the one inside the container it leads to. */
function publishedPorts(cmd: string): { outside: number; inside: number }[] | null {
  if (!/\b(docker|podman)( container|[ -]compose)? run\b/.test(cmd) || /--net(work)?[= ]host\b/.test(cmd)) return null;
  // -p 5433:5432, -dp 127.0.0.1:5433:5432, --publish=[::1]:5433:5432/tcp
  const publish = /\s(?:-\w*p|--publish)[\s=]*["']?(?:(?:[\d.]+|\[[\da-f:]+\]):)?(\d{2,5}):(\d{2,5})\b/gi;
  return [...cmd.matchAll(publish)].map((m) => ({ outside: Number(m[1]), inside: Number(m[2]) }));
}

/** The port a service announced, as seen from this machine: a container only knows the one inside it. */
function announcedPort(id: string, plain: string): number | undefined {
  const port = detectPort(plain);
  const published = port && publishedPorts(serviceById(id)?.command ?? "");
  return published ? published.find((p) => p.inside === port)?.outside : port;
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
    for (const e of added) {
      if (e.stream === "system" || !e.plain.trim()) continue;
      const p = (patch[e.id] ??= {});
      const line = cleanLine(e.plain);
      if (line) p.lastLine = line.slice(0, 200);
      const port = announcedPort(e.id, e.plain);
      if (port) p.port = port;
      const ready = overrides?.[e.id]?.ready;
      const run = latestRun.get(e.id);
      if (ready?.kind === "log" && run && printedIn(run, e, ready.text)) run.said = ready.text;
      if (run && isFrom(run, e) && saysPortTaken(e.plain)) run.refused ??= line.slice(0, 200).replace(/\.$/, "");
    }
    if (Object.keys(patch).length) {
      set((s) => {
        const runtime = { ...s.runtime };
        for (const [id, p] of Object.entries(patch)) {
          const prev = runtime[id] ?? { status: "stopped" };
          runtime[id] = { ...prev, ...p, port: prev.port ?? p.port };
        }
        return { runtime };
      });
      // Remember each service's announced port, so {{service}} resolves even while it's stopped.
      const ws = activeWorkspace();
      for (const [id, p] of Object.entries(patch)) {
        if (p.port && ws && ws.overrides[id]?.lastPort !== p.port && get().runtime[id]?.port === p.port) setOverride(id, { lastPort: p.port });
      }
    }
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

export async function rescan() {
  const ws = activeWorkspace();
  if (!ws) return set({ detected: [] });
  set({ scanning: true, scanError: null });
  try {
    const detected = await api.scanWorkspace(ws.root);
    set({ detected, scanning: false });
  } catch (e) {
    set({ scanning: false, scanError: String(e) });
  }
}

/* ---------- services ---------- */

export function setOverride(id: string, patch: Partial<ServiceOverride>) {
  updateActiveWorkspace((w) => ({ ...w, overrides: { ...w.overrides, [id]: { ...w.overrides[id], ...patch } } }));
}

export function resetOverride(id: string) {
  updateActiveWorkspace((w) => {
    // Saved commands survive a reset; everything else returns to detection.
    const overrides = { ...w.overrides };
    const { savedCommands, lastPort } = overrides[id] ?? {};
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
  /** Where it begins in the service's log. */
  seq: number;
  ts: number;
  /** The text its ready rule looks for, once printed: the log can be cleared. */
  said?: string;
  /** The port it had last time, when that was open before this run began. */
  taken?: number;
  /** Its first line saying that a port it wanted is taken. */
  refused?: string;
}
const latestRun = new Map<string, Run>();

/** What was logged up to now belongs to an earlier run. */
function beginRun(id: string) {
  const lines = getLogs(id);
  latestRun.set(id, { seq: lines[lines.length - 1]?.seq ?? 0, ts: Date.now() });
}

/** Services being stopped only to start again. */
const restarting = new Set<string>();
/** Services stopped while their process was still being created, when there is nothing to stop yet. */
const stopOnceStarted = new Set<string>();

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
  set((s) => ({
    runtime: { ...s.runtime, [id]: { ...s.runtime[id], status: "starting", startedAt: Date.now(), code: undefined, error: undefined, port: undefined } },
  }));
  beginRun(id);
  stopOnceStarted.delete(id);
  try {
    let env = tracedEnv(svc);
    if (svc.langfuse === "proxy") env = await withLangfuseProxy(env, svc);
    await api.start({ id, command: svc.command, cwd: svc.cwd, env, venv: svc.useVenv ? svc.venv : null });
    if (stopOnceStarted.delete(id)) {
      await api.stop(id).catch(() => undefined);
      return false;
    }
    return true;
  } catch (e) {
    const msg = String(e);
    systemLog(id, `Could not start: ${msg}`);
    set((s) => ({ runtime: { ...s.runtime, [id]: { ...s.runtime[id], status: "crashed", error: msg } } }));
    toast("error", `Couldn't start ${svc.name}`, msg);
    return false;
  }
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

/** The workspace service a span's `service.name` belongs to. */
export function serviceForSpan(services: Service[], name: string): Service | undefined {
  const n = name.toLowerCase();
  return services.find((s) => s.spanName.toLowerCase() === n) ?? services.find((s) => s.name.toLowerCase() === n);
}

export async function stopService(id: string) {
  const r = get().runtime[id];
  if (!r || !canStop(r)) return;
  try {
    await api.stop(id);
  } catch {
    if (r.status === "starting") stopOnceStarted.add(id);
    // Already gone: settle the UI.
    set((s) => ({ runtime: { ...s.runtime, [id]: { ...s.runtime[id], status: "stopped" } } }));
  }
}

export async function restartService(id: string) {
  if (canStop(get().runtime[id])) {
    restarting.add(id);
    await stopService(id);
    await waitFor(() => !isLive(get().runtime[id]), 8000);
    restarting.delete(id);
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
  beginRun(id);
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
/** Staying up this long is enough when there's nothing better to go by. */
const ALIVE_MS = 2_000;
const LOOK_EVERY_MS = 250;
/** A service's last lines arrive a little after the news that it ended. */
const LAST_LINES_MS = 500;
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

  const waitingFor = (change: (ids: string[]) => string[]) =>
    set((s) => ({ launches: { ...s.launches, [id]: { ...s.launches[id], waitingFor: change(s.launches[id].waitingFor) } } }));

  const ready = new Set<string>();
  const becomeReady = async (sid: string): Promise<string | null> => {
    const why = await waitReady(services.get(sid)!, ruleOf(sid), signal);
    // Once cancelled, this group's progress is gone, or belongs to a newer start.
    if (why || signal.aborted) return why ?? "cancelled";
    ready.add(sid);
    waitingFor((ids) => ids.filter((x) => x !== sid));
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
      waitingFor((ids) => [...ids, sid]);
    }
  });

  let result = await launchStages(stages, {
    cancelled: () => signal.aborted,
    start: async (sid) => {
      const stage = stages.findIndex((ids) => ids.includes(sid));
      set((s) => ({ launches: { ...s.launches, [id]: { stage: stage + 1, of: stages.length, waitingFor: stages[stage] } } }));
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

/** Starts a service unless it's up already. Returns why it couldn't, if so. */
async function startInOrder(svc: Service, rule: ReadyRule, signal: AbortSignal): Promise<string | null> {
  const { id, name } = svc;
  // One that is still shutting down has to go before it can start again.
  if (get().runtime[id]?.status === "stopping") await waitFor(() => signal.aborted || !isLive(get().runtime[id]), 8000);
  if (isLive(get().runtime[id])) return null;
  if (!svc.command.trim()) return `${name} has no start command`;

  // A port that's open already would pass for the service being ready.
  const port = readyPort(svc, rule);
  let taken = port != null && (await portOpen(port));
  // Unless the service itself left it open: "docker compose up -d" finishes, and its containers stay up.
  if (taken && get().runtime[id]?.status === "exited" && !portOwner(port!, id) && !latestRun.get(id)?.refused) return null;
  // After a stop, what's left of its last run can hold the port a little longer.
  const until = Date.now() + (latestRun.has(id) ? LET_GO_MS : 0);
  while (taken && Date.now() < until && !signal.aborted && !isLive(get().runtime[id])) {
    await nextLook(id, signal);
    taken = await portOpen(port!);
  }
  if (signal.aborted) return "cancelled";
  if (isLive(get().runtime[id])) return null;
  // The port it had last time is no such reason: a dev server moves on to the next free one.
  if (taken && (rule.kind === "port" || setPort(svc) != null)) return portInUse(port!, id);

  if (await startService(id)) {
    if (taken) latestRun.get(id)!.taken = port!;
    return null;
  }
  const error = get().runtime[id]?.error;
  return error ? `${name} couldn't start: ${error}` : `${name} was stopped`;
}

/** Waits until a started service counts as ready. Returns why it doesn't, if so. */
async function waitReady(svc: Service, rule: ReadyRule, signal: AbortSignal): Promise<string | null> {
  const { id, name } = svc;
  // Outside Auxin, its output can't be seen, nor which port it chose. Staying up has to be enough for the rules that go by those.
  if (get().runtime[id].external && (rule.kind === "auto" || rule.kind === "log")) rule = { kind: "delay", ms: ALIVE_MS };
  let began = Date.now();
  const upFor = (r: Runtime) => (r.status === "starting" ? 0 : Date.now() - (r.startedAt ?? 0));
  // Up for longer than we'd wait: it counts as ready, as its log may no longer go back that far.
  if (rule.kind !== "exit" && get().runtime[id].status === "running" && upFor(get().runtime[id]) >= READY_LIMIT_MS) return null;

  let finishedAt = 0;
  for (;;) {
    const port = readyPort(svc, rule);
    // A neighbour's port says nothing about this service.
    const open = port != null && !portOwner(port, id) && (await portOpen(port));
    // Everything below is read after that check, so the service hasn't ended in the meantime.
    if (signal.aborted) return "cancelled";
    if (restarting.has(id)) {
      // It comes back with the command it has by then, and gets its full time again.
      svc = serviceById(id) ?? svc;
      began = Date.now();
      await nextLook(id, signal);
      continue;
    }
    const r = get().runtime[id];
    const { taken, refused } = latestRun.get(id) ?? {};
    const finished = r.status === "exited";
    finishedAt = finished ? finishedAt || Date.now() : 0;
    const saidAll = finished && Date.now() - finishedAt >= LAST_LINES_MS;
    // Something else was on this port first, so it only counts once the service says it's there, or finishes without complaint.
    const foreign = port != null && port === taken && port !== r.port && (!saidAll || !!refused);
    const down = whyDown(svc);
    if (down) return foreign && r.status === "crashed" ? `${down}. ${portInUse(port, id)}` : down;

    // With a port to go by, finishing cleanly settles nothing: "docker compose up -d" leaves its containers running.
    if (open && !foreign) return null;
    if (rule.kind === "auto") {
      // Its containers announce the port they have inside; the compose file may publish that as another one.
      if (r.port != null && /\bcompose\b.*\bup\b/.test(svc.command)) return null;
      if (finished && refused) return `${name} finished early. Its log says "${refused}".`;
      if (port == null && !refused && (finished ? saidAll : upFor(r) >= ALIVE_MS)) return null;
    }
    if (rule.kind === "delay" && upFor(r) >= rule.ms) return null;
    if (rule.kind === "exit" && finished) return null;
    if (rule.kind === "log") {
      if (hasPrinted(id, rule.text)) return null;
      if (saidAll) return `${name} finished before its log said "${rule.text}"`;
    }

    if (rule.kind !== "delay" && Date.now() - began >= READY_LIMIT_MS) {
      let what = foreign || port == null ? "it to say which port it uses" : `port ${port}`;
      if (rule.kind === "log") what = `its log to say "${rule.text}"`;
      if (rule.kind === "exit") what = "it to finish";
      return `${name} didn't become ready in ${READY_LIMIT_MS / 1000} s. Waiting for ${what}.${refused ? ` Its log says "${refused}".` : ""}`;
    }
    await nextLook(id, signal);
  }
}

/** Resolves when it's time to look again: at once when the service's state changes or the start is cancelled. */
function nextLook(id: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const status = get().runtime[id]?.status;
    const look = () => {
      window.clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", look);
      resolve();
    };
    const timer = window.setTimeout(look, LOOK_EVERY_MS);
    const unsubscribe = useStore.subscribe((s) => s.runtime[id]?.status !== status && look());
    signal.addEventListener("abort", look);
  });
}

/** The port that shows the service is ready, if its rule goes by one. */
function readyPort(svc: Service, rule: ReadyRule): number | null {
  if (rule.kind === "port") return rule.port;
  return rule.kind === "auto" ? expectedPort(svc) : null;
}

/** The port a service is, or will most likely be, on. What it announced beats what we expect. */
export function expectedPort(svc: Service): number | null {
  return get().runtime[svc.id]?.port ?? setPort(svc) ?? activeWorkspace()?.overrides[svc.id]?.lastPort ?? null;
}

/** The port a service is told to use. Null when all we have is where it last ran. */
function setPort(svc: Service): number | null {
  // Its command and variables override the .env file.
  const own = Number(svc.env.find(([k]) => k === "PORT")?.[1]);
  return portFromCommand(svc.command) ?? (own || (get().detected.find((d) => d.id === svc.id)?.portHint ?? null));
}

/** Another of Auxin's services that announced this port. */
function portOwner(port: number, exceptId: string): Service | undefined {
  const { runtime } = get();
  return selectServices(get()).find((s) => s.id !== exceptId && runtime[s.id]?.port === port);
}

function portInUse(port: number, id: string): string {
  return `Port ${port} is already in use by ${portOwner(port, id)?.name ?? "another program"}`;
}

function portOpen(port: number): Promise<boolean> {
  return api.checkPort(port).catch(() => false);
}

/** Whether the service's latest run printed this text. */
function hasPrinted(id: string, text: string): boolean {
  const run = latestRun.get(id) ?? { seq: 0, ts: 0 };
  return run.said === text || getLogs(id).some((l) => printedIn(run, l, text));
}

function printedIn(run: Run, line: LogEntry, text: string): boolean {
  return isFrom(run, line) && line.plain.toLowerCase().includes(text.trim().toLowerCase());
}

function isFrom(run: Run, line: LogEntry): boolean {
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
