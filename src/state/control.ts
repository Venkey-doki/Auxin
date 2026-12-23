import { api, type ControlRequest } from "../lib/api";
import type { Group, Service } from "../lib/types";
import { getLogsSince, getMerged, onLogLines } from "./logs";
import { activeWorkspace, cancelGroupStart, isLive, selectServices, startGroup, stopAll, toast, useStore, waitFor } from "./store";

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

const COMMANDS = new Map<string, (args: Args, caller: Caller) => unknown>(Object.entries({ status, up, down, logs }));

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
  return {
    workspace: workspace ? { name: workspace.name, root: workspace.root } : null,
    groups: (workspace?.groups ?? []).map((g) => ({ id: g.id, name: g.name, services: members(g, services).map((s) => s.name) })),
    services: services.map(({ id, name }) => {
      const r = runtime[id];
      return {
        id,
        name,
        status: r?.status ?? "stopped",
        port: r?.port ?? null,
        pid: r?.pid ?? null,
        // Kept after a service ends, when it no longer says how long it has been up.
        startedAt: (isLive(r) && r.startedAt) || null,
        external: false,
      };
    }),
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

  let stage = 0;
  let waiting: string[] = [];
  const report = () => {
    const launch = useStore.getState().launches[group.id];
    if (!launch) return;
    if (launch.stage !== stage) void send([{ event: "stage", data: { stage: launch.stage, of: launch.of, services: launch.waitingFor.map(nameOf) } }]);
    else for (const id of waiting) if (!launch.waitingFor.includes(id)) void send([{ event: "ready", data: { service: nameOf(id) } }]);
    ({ stage, waitingFor: waiting } = launch);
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
    return { services: wanted.map((s) => s.name) };
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", cancel);
  }
}

async function down({ target }: Args) {
  const { services } = find(target);
  const live = () => services.filter((s) => isLive(useStore.getState().runtime[s.id])).map((s) => s.name);
  const stopped = live();
  stopAll(services.map((s) => s.id));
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

/* ---------- what a command is about ---------- */

function here() {
  const s = useStore.getState();
  // A folder that was just opened has no services until it has been read.
  if (s.scanning && !s.detected.length) throw new Refusal("not_ready", "Auxin is still looking for services in this folder. Try again in a moment.");
  return { workspace: activeWorkspace(s), services: selectServices(s) };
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
  const exact = all.filter((x) => x.name === target);
  const named = exact.length ? exact : all.filter((x) => x.name.toLowerCase() === target.toLowerCase());
  const [first, second] = named;
  if (!first) {
    const suggestions = similar(
      target,
      all.map((x) => x.name),
    );
    throw new Refusal("unknown_target", `There is no group or service called "${target}" in ${workspace.name}.`, suggestions.length ? { suggestions } : {});
  }
  // Groups come first, so a group and a service with one name is no question.
  if (second && !first.group === !second.group) throw new Refusal("bad_args", `More than one is called "${target}". Rename one of them in Auxin.`);
  if (first.group) return { group: first.group, services: members(first.group, services) };
  return together(first.service.id, first.service.name, [first.service]);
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
