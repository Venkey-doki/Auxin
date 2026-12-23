/** Which port a service uses: what its command says, and what it really has open. */
import { api, type Listening, type Published } from "../lib/api";
import type { Service } from "../lib/types";

/* ---------- what a command says ---------- */

/** The port a command tells its service to use. */
export function portFromCommand(cmd: string): number | null {
  const published = publishedPorts(cmd);
  if (published) return published[0]?.[0] ?? null;
  // Not the end of a longer name: DB_PORT= is where something else runs.
  const m = /(?:^|\W)(?:--port|-p|PORT=)[\s=]?(\d{2,5})/.exec(cmd.replace(/\b(docker|podman)(-compose)?\s([^&|;]*\s)?(run|up)\s[^&|;]*/g, ""));
  return m ? Number(m[1]) : null;
}

/** Good enough to show, not to wait for: SERVER_PORT= is most likely the service's own, but it needn't be. */
export function likelyPort(cmd: string): number | null {
  return portFromCommand(cmd) ?? (Number(/PORT=(\d{2,5})/.exec(cmd)?.[1]) || null);
}

/** Whether a command comes down to containers. "docker compose up -d && npm run dev" comes down to what follows them. */
function runsContainers(cmd: string): boolean {
  return /\b(docker|podman)(-compose)?\s/.test(cmd.split(/&&|\|\|?|;/).pop()!);
}

/** What `docker run -p` publishes. Null for other commands, and where the container's own ports are this machine's. */
export function publishedPorts(cmd: string): Published[] | null {
  if (!runsContainers(cmd) || !/\b(docker|podman)( container|[ -]compose)? run\b/.test(cmd)) return null;
  if (/--net(work)?[= ]host\b|--service-ports\b/.test(cmd)) return null;
  // -p 5433:5432, -dp 127.0.0.1:5433:5432, --publish=[::1]:5433:5432/tcp
  const publish = /\s(?:-\w*p|--publish)[\s=]*["']?(?:(?:[\d.]+|\[[\da-f:]+\]):)?(\d{2,5}):(\d{2,5})\b/gi;
  return [...cmd.matchAll(publish)].map((m) => [Number(m[1]), Number(m[2])]);
}

/* ---------- what is really there ---------- */

let asked: { ports: Set<number>; pids: Set<number>; answer: Promise<{ open: number[]; listening: Listening | null }> } | undefined;

/**
 * Which of these ports accept connections, whoever is behind them, and what the services with these process
 * ids listen on themselves (null if that can't be told). A look takes about 50 ms, so those who ask at the
 * same time share one.
 */
export function lookAtPorts(ports: number[], pids: number[]) {
  asked ??= {
    ports: new Set(),
    pids: new Set(),
    answer: Promise.resolve().then(async () => {
      const [all, services] = [[...asked!.ports], [...asked!.pids]];
      asked = undefined;
      const accepts = await Promise.all(all.map((p) => api.checkPort(p).catch(() => false)));
      // After that, so whoever has only just opened one of them is in it.
      const listening = await api.listeningPorts(services).catch(() => null);
      return { open: all.filter((_, i) => accepts[i]), listening };
    }),
  };
  ports.forEach((p) => asked!.ports.add(p));
  pids.forEach((p) => asked!.pids.add(p));
  return asked.answer;
}

/** Whether a command starts the containers of a compose file, which may publish their ports as other ones. */
export function isCompose(cmd: string): boolean {
  return runsContainers(cmd) && /\bcompose\s(?:[^&|;]*\s)?(?:up|start)(?=\s|$)/.test(cmd);
}

/** The running containers of a service that starts a compose file. Null if that can't be told, undefined for other services. */
export async function containersOf({ command, cwd, env }: Service): Promise<Published[][] | null | undefined> {
  if (!isCompose(command)) return undefined;
  if (/\bpodman\b|--project-directory\b|\bcd\s/.test(command)) return null;
  const file = /\s(?:-f|--file)[\s=]+(\S+)/.exec(command)?.[1] ?? null;
  return api.composeContainers(cwd, file, env).catch(() => null);
}

/** Where debuggers listen, long before the service itself does: Chrome's and Node's, Java's, Python's and Go's. */
export function isDebugger(port: number): boolean {
  return (port >= 9222 && port <= 9239) || [5005, 5678, 2345].includes(port);
}

/* ---------- what that means for a service ---------- */

/** Where a service may be listening. */
export interface Expected {
  /** Where its rule, its command or its variables put it. */
  told: number[];
  /** What its log has named: its own port, but also one that's taken, or where something it uses runs. */
  named: number[];
  /** Where it was last time. */
  last: number[];
  /** What the system wouldn't give it, by its log. 0 if that doesn't say which port. */
  refused?: number;
}

/** What there is to see at one moment. */
export interface Look extends Expected {
  /** Ports that accept connections, whoever is behind them. */
  open: number[];
  /** What the service itself listens on. */
  own: number[];
  /** For one that starts a compose file: its running containers, if Docker can say. */
  containers: Published[][] | null | undefined;
  /** The name of another service that has this port. */
  holder(port: number): string | undefined;
}

/** Whether a service is up. `settled`: it has been as it is for a while. A port someone else has never counts. */
export function isUp(look: Look, { auto, finished, settled }: { auto: boolean; finished: boolean; settled: boolean }): boolean {
  const { told, named, last, refused, open, own, containers } = look;
  if (containers && auto) return containers.length > 0;
  if ([...told, ...named, ...last].some((p) => own.includes(p))) return true;
  if (!auto || !settled) return false;
  if (finished) return !told.length;
  // Nothing says that it will listen at all. A port in its log that someone else has is one it uses.
  const quiet = !told.length && !last.length && refused == null && named.every((p) => open.includes(p));
  return quiet || movedPort(look) != null;
}

/** The port that a service on none of the expected ones has moved to: the only one it has. */
export function movedPort({ told, open, own }: Look): number | undefined {
  const serving = own.filter((p) => !isDebugger(p));
  // As long as the port it was told to use is free, it's still on its way there.
  return serving.length === 1 && told.every((p) => open.includes(p)) ? serving[0] : undefined;
}

/** The port that keeps a service from being up, because someone else has it. 0 if it's not known which. */
export function lackedPort({ told, named, last, refused, open }: Look): number | undefined {
  if (refused != null) return refused || told[0] || 0;
  const expected = [told, named].find((ports) => ports.length) ?? last;
  return expected.find((p) => open.includes(p));
}

export function portInUse(port: number, by: string | undefined): string {
  return `${port ? `Port ${port}` : "The port it wants"} is already in use by ${by ?? "another program"}`;
}

/** Why a service isn't up yet. */
export function whyNotUp(look: Look): string {
  const { told, named, last, own, containers, holder } = look;
  if (containers && !told.length) return "Waiting for its containers.";
  const lacked = lackedPort(look);
  if (lacked != null) return `${portInUse(lacked, holder(lacked))}.`;
  const port = [...told, ...named, ...last][0];
  return `Waiting for ${port ? `port ${port}` : "it to settle on a port"}.${own.length ? ` It listens on port ${own.join(", ")}.` : ""}`;
}
