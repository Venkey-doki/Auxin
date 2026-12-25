import { allSteps, type FlowStep } from "../flows/model";
import { flowIssues, harmlessGot, isRunning, runFlow, type FailedWork, type StepOutcome } from "../flows/runner";
import { activeEnvName, rereadFiles, useFlows } from "../flows/store";
import { api, type ControlRequest } from "../lib/api";
import type { Group, Service } from "../lib/types";
import { basename, pathInside, uid } from "../lib/util";
import { getLogsSince, getMerged, onLogLines } from "./logs";
import {
  activeWorkspace,
  cancelGroupStart,
  canStop,
  endedOutside,
  isLive,
  outsideEnv,
  selectServices,
  startedOutside,
  startGroup,
  stopAll,
  toast,
  useStore,
  waitFor,
} from "./store";

/**
 * Carries out what the `auxin` command asks for. Rust has the socket and the connections, and
 * describes the protocol (src-tauri/src/control.rs).
 */

type Args = Record<string, unknown>;

interface Caller {
  /** Aborted when nobody waits for the answer any more: the command ends what it was doing. */
  signal: AbortSignal;
  /** Resolves once the client has room for more. */
  send(events: { event: string; data: unknown }[]): Promise<void>;
}

/** An answer of "no". The codes are part of the protocol. */
class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly more: { suggestions?: string[]; data?: unknown } = {},
  ) {
    super(message);
  }
}

const COMMANDS = new Map<string, (args: Args, caller: Caller) => unknown>(
  Object.entries({ status, up, down, logs, "run.env": runEnv, "run.register": runRegister, "run.exit": runExit, "flow.run": flowRun }),
);

/** Requests being carried out, by call. */
const running = new Map<number, AbortController>();

/** Call this once the workspace has loaded: until then the command is told that Auxin is still opening. */
export async function initControl() {
  await api.onControl((request) => void carryOut(request));
  await api.onControlClosed((call) => running.get(call)?.abort());
  const problem = await api.controlReady();
  if (problem) toast("error", "The auxin command won't work", problem);
}

async function carryOut({ call, cmd, args }: ControlRequest) {
  const abort = new AbortController();
  running.set(call, abort);
  // One batch at a time: two under way at once could overtake each other.
  let sent = Promise.resolve();
  const reply = (replies: object[], last = false) =>
    (sent = sent.then(async () => {
      if (!(await api.controlReply(call, replies, last).catch(() => false))) abort.abort();
    }));
  try {
    if (!(await api.controlTake(call)) || abort.signal.aborted) return;
    const command = COMMANDS.get(cmd);
    if (!command) throw new Refusal("unknown_command", `This version of Auxin doesn't know the command "${cmd}".`);
    const result = await command(args, { signal: abort.signal, send: reply });
    await reply([{ ok: true, result }], true);
  } catch (e) {
    const error = e instanceof Refusal ? { code: e.code, message: e.message, ...e.more } : { code: "internal", message: String(e) };
    await reply([{ ok: false, error }], true);
  } finally {
    running.delete(call);
  }
}

/* ---------- commands ---------- */

function status() {
  const { workspace, services } = here();
  const { runtime, otel } = useStore.getState();
  const state = ({ id, name }: { id: string; name: string }) => {
    const r = runtime[id];
    return {
      id,
      name,
      status: r?.status ?? "stopped",
      port: r?.port ?? null,
      pid: r?.pid ?? null,
      // Kept after a service ends, when it no longer says how long it has been up.
      startedAt: (isLive(r) && r.startedAt) || null,
      external: !!r?.external,
    };
  };
  return {
    workspace: workspace ? { name: workspace.name, root: workspace.root } : null,
    groups: (workspace?.groups ?? []).map((g) => ({ id: g.id, name: g.name, services: members(g, services).map((s) => s.name) })),
    services: services.map(state),
    alsoRunning: unlisted()
      .filter(({ id }) => isLive(runtime[id]))
      .map((s) => ({ ...state(s), workspace: s.workspace })),
    otel: { port: otel?.port ?? null },
  };
}

async function up({ target }: Args, { signal, send }: Caller) {
  const { group, services } = find(target);
  // A folder without a start command is no reason for "everything" to fail.
  const wanted = target === undefined ? services.filter((s) => s.command.trim()) : services;
  // Of all services: a start under way may include some that have left the group since.
  const names = new Map(here().services.map((s) => [s.id, s.name]));
  const nameOf = (id: string) => names.get(id) ?? id;

  /** The app went on with it, for the reason in `why` if it may not be ready. */
  const arrival = (service: string, why?: string) => (why ? { event: "doubt", data: { service, why } } : { event: "ready", data: { service } });
  let stage = 0;
  let waiting: string[] = [];
  let doubts: Record<string, string | undefined> = {};
  const report = () => {
    const launch = useStore.getState().launches[group.id];
    if (!launch) return;
    if (launch.stage !== stage) void send([{ event: "stage", data: { stage: launch.stage, of: launch.of, services: launch.waitingFor.map(nameOf) } }]);
    else for (const id of waiting) if (!launch.waitingFor.includes(id)) void send([arrival(nameOf(id), launch.doubts?.[id])]);
    ({ stage, waitingFor: waiting, doubts = {} } = launch);
  };
  const cancel = () => cancelGroupStart(group.id);
  // A start that someone else began isn't ours to cancel.
  if (!(group.id in useStore.getState().launches)) signal.addEventListener("abort", cancel);
  const unsubscribe = useStore.subscribe(report);
  try {
    const start = startGroup(group.id, { ...group, serviceIds: wanted.map((s) => s.id) });
    report();
    const result = await start;
    if (result.status === "cancelled") throw new Refusal("cancelled", `The start of ${group.name} was cancelled.`);
    if (result.status === "failed") {
      const { serviceId, why, notStarted } = result;
      throw new Refusal("start_failed", why, { data: { service: nameOf(serviceId), why, notStarted: notStarted.map(nameOf) } });
    }
    const inDoubt = wanted.filter((s) => doubts[s.id]).map((s) => s.name);
    return { services: wanted.map((s) => s.name), inDoubt: inDoubt.length ? inDoubt : undefined };
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", cancel);
  }
}

async function down({ target }: Args) {
  const everything = target === undefined;
  const services = everything ? everywhere() : find(target).services;
  const { runtime } = useStore.getState();
  const live = () => services.filter((s) => canStop(useStore.getState().runtime[s.id])).map((s) => s.name);
  const stopped = live();
  stopAll(everything ? undefined : services.map((s) => s.id));
  const outside = services.filter((s) => runtime[s.id]?.external).map((s) => s.name);
  if (!stopped.length && outside.length) {
    throw new Refusal("bad_args", `Running outside Auxin: ${outside.join(", ")}. Stop ${outside.length > 1 ? "them in their" : "it in its"} own terminal.`);
  }
  // Longer than the 5 s after which Rust kills what doesn't stop by itself.
  if (!(await waitFor(() => !live().length, 10_000))) throw new Refusal("internal", `Still running: ${live().join(", ")}`);
  return { services: stopped };
}

async function logs({ target, follow, tail }: Args, { signal, send }: Caller) {
  if (typeof follow !== "boolean" || !Number.isInteger(tail) || Number(tail) < 0) {
    throw new Refusal("bad_args", '"follow" has to be true or false, and "tail" a number of lines.');
  }
  const names = new Map(find(target).services.map((s) => [s.id, s.name]));
  const ids = [...names.keys()];
  const earlier = getMerged(ids);
  let seen = earlier[earlier.length - 1]?.seq ?? 0;
  let lines = earlier.slice(Math.max(0, earlier.length - Number(tail)));
  for (;;) {
    if (lines.length) await send(lines.map((l) => ({ event: "log", data: { service: names.get(l.id), stream: l.stream, text: l.text, ts: l.ts } })));
    if (!follow || signal.aborted) return {};
    // What arrived while the client was busy goes out together. The buffers limit how much that can be.
    lines = getLogsSince(ids, seen);
    if (lines.length) seen = lines[lines.length - 1].seq;
    else await nextLines(signal);
  }
}

function nextLines(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      unsubscribe();
      signal.removeEventListener("abort", done);
      resolve();
    };
    const unsubscribe = onLogLines(done);
    signal.addEventListener("abort", done);
  });
}

/* ---------- `auxin run`: a service in a terminal of its own ---------- */

function runEnv(args: Args) {
  const service = ranIn(args);
  return { service: service ? { id: service.id, name: service.name } : null, env: outsideEnv(service) };
}

/** Runs under way, by registration: what to call with the exit code. */
const runs = new Map<unknown, (code: number) => void>();

/**
 * The service shows as running for as long as this request lasts, so one whose `auxin run` was killed
 * doesn't stay on forever. That's why the registration is sent ahead, as an event, and not just as the result.
 */
async function runRegister(args: Args, { signal, send }: Caller) {
  const { command, pid } = args;
  if (typeof command !== "string" || !Number.isInteger(pid)) throw new Refusal("bad_args", '"command" has to be text, and "pid" a number.');
  const service = ranIn(args);
  if (!service) throw new Refusal("unknown_target", "This folder isn't one of the services open in Auxin.");
  const { id, name } = service;
  const { external } = useStore.getState().runtime[id] ?? {};
  if (!startedOutside(id, Number(pid), command)) {
    const where = external ? "in another terminal, so this run won't show in Auxin" : "in Auxin, so this run won't show there";
    throw new Refusal("bad_args", `${name} is already running ${where}.`);
  }
  const registered = { registration: uid("run"), service: { id, name }, env: outsideEnv(service) };
  const code = await new Promise<number | undefined>((resolve) => {
    runs.set(registered.registration, resolve);
    signal.addEventListener("abort", () => resolve(undefined));
    void send([{ event: "registered", data: registered }]);
  });
  runs.delete(registered.registration);
  endedOutside(id, code);
  return registered;
}

function runExit({ registration, code }: Args) {
  const end = runs.get(registration);
  if (!end || !Number.isInteger(code)) throw new Refusal("bad_args", '"registration" has to be a run that is still going, and "code" its exit code.');
  end(Number(code));
  return {};
}

/** The service that `auxin run` starts: the one with this name, or else the one whose folder it was run in. */
function ranIn({ cwd, name }: Args): Service | undefined {
  const { workspace, services } = here();
  if (!workspace) throw new Refusal("no_workspace", "No folder is open in Auxin.");
  if (name !== undefined) {
    if (typeof name !== "string") throw new Refusal("bad_args", '"name" has to be the name of a service.');
    const [first, second] = called(name, services);
    if (!first) throw unknown("service", name, workspace.name, services);
    if (second) throw ambiguous(name);
    return first;
  }
  if (typeof cwd !== "string") throw new Refusal("bad_args", '"cwd" has to be a folder.');
  const own = services.find((s) => pathInside(s.path, cwd) === "");
  if (own) return own;
  const [told, another] = services.filter((s) => pathInside(s.cwd, cwd) === "");
  if (another) throw new Refusal("bad_args", `More than one service runs in this folder. Say which with --name, for example --name "${told.name}".`);
  // Else the folder is inside a service's, and the innermost one counts.
  const around = services.filter((s) => pathInside(s.path, cwd) !== undefined);
  return told ?? around.sort((a, b) => b.path.length - a.path.length)[0];
}

/* ---------- `auxin flow run` ---------- */

/** The same run as the button's, so the app shows it too. It stops when the client leaves. */
async function flowRun({ flow: name, env: envName, wait }: Args, { signal, send }: Caller) {
  if (typeof name !== "string" || typeof wait !== "boolean" || (envName !== undefined && typeof envName !== "string")) {
    throw new Refusal("bad_args", '"flow" has to be the name of a flow, "env" that of an environment, and "wait" true or false.');
  }
  // A script may have only just written the flow, and right after Auxin opens nothing has been read yet.
  await rereadFiles();
  if (signal.aborted) return;
  const { workspace } = here();
  if (!workspace) throw new Refusal("no_workspace", "No folder is open in Auxin.");
  const { flows, envs, broken } = useFlows.getState();
  const named = <T extends { name: string }>(what: string, folder: string, wanted: string, all: T[]): T => {
    const [first, second] = called(wanted, all);
    if (second) throw ambiguous(wanted);
    if (first) return first;
    // It may be in one of the files that can't be read.
    const unread = Object.entries(broken).filter(([path]) => path.startsWith(folder));
    throw unknown(what, wanted, workspace.name, all, unread.map(([path, why]) => `\n.auxin/${path} can't be read: ${why}`).join(""));
  };
  const flow = named("flow", "flows/", name, Object.values(flows));
  const env = envName === undefined ? activeEnvName() : named("environment", "env/", envName, Object.values(envs)).name;

  if (!allSteps(flow.steps).length) throw new Refusal("bad_args", `${flow.name} has no requests yet.`);
  if (isRunning(flow.path)) throw new Refusal("bad_args", `${flow.name} is already running in Auxin.`);
  const problems = flowIssues(flow, env).filter((issue) => issue.level === "error");
  if (problems.length) throw new Refusal("bad_args", problems.map((issue) => issue.message).join("\n"));

  const run = await runFlow(flow.path, { env, signal, wait: !!wait, onStep: (step, o) => void send([{ event: "step", data: stepEvent(step, o) }]) });
  if (!run) throw new Refusal("bad_args", `A request of ${flow.name} is still being sent in Auxin. Wait for it, then run the flow.`);
  const { record, journeys } = run;
  if (record.status === "cancelled") throw new Refusal("cancelled", `The run of ${flow.name} was stopped in Auxin.`);
  const failedWork: FailedWork[] = [];
  for (const { step, lines, failed, ended } of journeys) {
    if (wait) await ended;
    const seen = lines();
    if (seen.length) await send([{ event: "journey", data: { step, lines: seen } }]);
    // Without waiting, work that isn't over says nothing, and what failed may be tried again.
    if (wait) failedWork.push(...failed());
  }
  if (failedWork.length) return { passed: false, record: { ...record, failedWork } };
  if (wait && record.status === "passed" && journeys.some(({ stopped }) => stopped()))
    throw new Refusal(
      "cancelled",
      "Another workspace was opened in Auxin, so it couldn't see how the work behind the requests ended. The responses were fine.",
    );
  return { passed: record.status === "passed", record };
}

function stepEvent({ name }: FlowStep, { state, res, error, checks }: StepOutcome) {
  const failed = checks.filter((c) => !c.ok).map((c) => c.label + (harmlessGot(c) && `, got ${c.got}`));
  return { name, state, status: res?.status, ms: res?.totalMs, error: error ?? (failed.join("\n") || undefined) };
}

/* ---------- what a command is about ---------- */

function here() {
  const s = useStore.getState();
  // A folder that was just opened has no services until it has been read.
  if (s.scanning && !s.detected.length) throw new Refusal("not_ready", "Auxin is still looking for services in this folder. Try again in a moment.");
  return { workspace: activeWorkspace(s), services: selectServices(s) };
}

/**
 * What has run but isn't among the open workspace's services: those of other workspaces, with the workspace's name,
 * and those that were hidden or whose workspace was removed.
 */
function unlisted(): { id: string; name: string; workspace: string | null }[] {
  const { runtime, config } = useStore.getState();
  const listed = new Set(selectServices(useStore.getState()).map((s) => s.id));
  // Of folders inside each other, the innermost counts.
  const workspaces = [...config.workspaces].sort((a, b) => b.root.length - a.root.length);
  return Object.keys(runtime).flatMap((id) => {
    if (listed.has(id)) return [];
    const from = workspaces.find((w) => pathInside(w.root, id) !== undefined || w.manual.some((m) => m.id === id));
    const elsewhere = from && from.id !== config.activeWorkspaceId;
    // Only the open folder has been scanned. The scan names a service after its folder, too.
    return { id, name: from?.overrides[id]?.name?.trim() || basename(id), workspace: elsewhere ? from.name : null };
  });
}

/** The open workspace's services, then all others that have run. Those of another workspace say which. */
function everywhere(): { id: string; name: string }[] {
  const others = unlisted().map(({ id, name, workspace }) => ({ id, name: workspace ? `${name} (workspace ${workspace})` : name }));
  return [...selectServices(useStore.getState()), ...others];
}

/** The group's services that still exist, in its order. */
function members(group: Group, services: Service[]): Service[] {
  return group.serviceIds.flatMap((id) => services.find((s) => s.id === id) ?? []);
}

/** The group with this name, or the service, or everything if there is no name. The last two as a group made for the occasion. */
function find(target: unknown): { group: Group; services: Service[] } {
  const { workspace, services } = here();
  if (!workspace) throw new Refusal("no_workspace", "No folder is open in Auxin.");
  const together = (id: string, name: string, some: Service[]) => ({
    group: { id, name, serviceIds: some.map((s) => s.id), layout: "columns" as const },
    services: some,
  });
  if (target === undefined) return together(workspace.id, workspace.name, services);
  if (typeof target !== "string") throw new Refusal("bad_args", '"target" has to be the name of a group or a service.');

  const all = [
    ...workspace.groups.map((group) => ({ name: group.name, group, service: undefined })),
    ...services.map((service) => ({ name: service.name, group: undefined, service })),
  ];
  const [first, second] = called(target, all);
  if (!first) throw unknown("group or service", target, workspace.name, all);
  // Groups come first, so a group and a service with one name is no question.
  if (second && !first.group === !second.group) throw ambiguous(target);
  if (first.group) return { group: first.group, services: members(first.group, services) };
  return together(first.service.id, first.service.name, [first.service]);
}

/** Those with exactly this name, or else with this name in any case. */
function called<T extends { name: string }>(name: string, all: T[]): T[] {
  const exact = all.filter((x) => x.name === name);
  return exact.length ? exact : all.filter((x) => x.name.toLowerCase() === name.toLowerCase());
}

function unknown(what: string, name: string, workspace: string, all: { name: string }[], more = ""): Refusal {
  const suggestions = similar(
    name,
    all.map((x) => x.name),
  );
  return new Refusal("unknown_target", `There is no ${what} called "${name}" in ${workspace}.${more}`, suggestions.length ? { suggestions } : {});
}

function ambiguous(name: string): Refusal {
  return new Refusal("bad_args", `More than one is called "${name}". Rename one of them in Auxin.`);
}

/** The names that `wanted` may be a slip for, the closest first. */
function similar(wanted: string, names: string[]): string[] {
  const typed = wanted.toLowerCase();
  const near = names.map((name) => ({ name, off: name.toLowerCase().includes(typed) ? 0 : edits(typed, name.toLowerCase()) }));
  const close = near.filter((n) => n.off <= Math.ceil(typed.length / 3)).sort((a, b) => a.off - b.off);
  return [...new Set(close.map((n) => n.name))].slice(0, 5);
}

/** How many letters have to be added, removed or changed to get from one word to the other. */
function edits(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
