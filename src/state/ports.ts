/** Which port a service uses: what its command says, and what it really has open. */
import { api, type Container, type ContainerFacts, type Containers, type Listening, type Published } from "../lib/api";
import type { ReadyRule, Service } from "../lib/types";
import { isWindows } from "../lib/util";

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

/** The port a service is told to use: its command and the variables set in Auxin beat what its files say (`found`). */
export function toldPort(cmd: string, env: [string, string][] = [], found: number | null = null): number | null {
  return portFromCommand(cmd) ?? (Number(env.find(([k]) => k === "PORT")?.[1]) || found);
}

/** An "&" that doesn't stand between commands: "2>&1", "&> up.log", or one that is part of a name. */
const JOINED = isWindows ? /([<>|^])&|&(?=>)/g : /([<>|\\])&|&(?=>)/g;

/**
 * A line, no longer or shorter, in which "&", "|" and ";" only stand between commands: not in "2>&1", nor in quotes, unless
 * a command is in them: sh -c "…".
 */
function plainLine(cmd: string): string {
  const inQuotes = (text: string): string =>
    text.replace(/"[^"]*"|'[^']*'/g, (quoted) =>
      /\b(docker|podman)(-compose)?\s/.test(quoted) ? quoted[0] + inQuotes(quoted.slice(1, -1)) + quoted[0] : quoted.replace(/[&|;]/g, " "),
    );
  return inQuotes(cmd).replace(JOINED, "$1 ");
}

/** What does nothing but wait, for the commands before it or for a key: "docker compose up & wait". */
const WAITS = /^\s*(wait|pause)(?![\w.-])/;

/** Whether a command comes down to containers. "docker compose up -d && npm run dev" comes down to what follows them. */
function runsContainers(cmd: string): boolean {
  const parts = plainLine(cmd)
    .split(/&&|\|\||[;&]/)
    .filter((part) => /\w/.test(part) && !WAITS.test(part)); // "{ docker compose up; }"
  return /\b(docker|podman)(-compose)?\s/.test(parts.pop() ?? "");
}

/** A command that starts what's in a compose file. */
interface ComposeUp {
  /** Up to the word "up": the program, and which Docker, project and files it goes by. */
  command: string[];
  /** The services it names, if any. */
  services: string[];
  /** The variables it sets for itself. */
  env: [string, string][];
  /** Whether another program runs it, as in "dotenv -- docker compose up", and may have it use another project. */
  wrapped?: true;
}

/** What has a shell run the rest of a command elsewhere, or with other variables: "export TAG=dev && ". */
const CHANGES_SHELL = /(?:^|[;&|({"']|\b(?:then|do|else)\s)\s*(?:cd|pushd|export|source|\.|set|unset|eval)\s/;
/** The same for cmd, which ignores case, needs no space and has no "then": "SET TAG=dev&& ", "cd..\infra && ", "if exist x cd x && ". */
const CHANGES_CMD = /(?:^|[&|(@"']|\b(?:do|else|if\s[^&|]*)\s)\s*(?:cd|chdir|pushd|set)(?![\w-])/i;
const changesShell = (cmd: string) => CHANGES_SHELL.test(cmd) || (isWindows && CHANGES_CMD.test(cmd));

/** A batch file that cmd runs before an "up" can do that too, and anything else: "call env.bat && ". */
const BATCH_FIRST = /(?:\bcall\s|\.(?:bat|cmd)\b).*[&|].*\b(?:up|start)\b/i;

/** Options of docker and compose that are followed by a value. */
const TAKES_VALUE =
  /^(-[cfpt]|--(context|config|file|project-name|project-directory|profile|env-file|ansi|progress|parallel|scale|timeout|attach|no-attach|exit-code-from|pull|wait-timeout))$/;

/** The commands in a line, as they are written there. */
function commandsIn(cmd: string): string[] {
  let at = 0;
  const parts = plainLine(cmd)
    .split(/(&&|\|\|?|[;&])/)
    .map((part) => cmd.slice(at, (at += part.length)));
  return parts.filter((_, i) => i % 2 === 0);
}

/** Of two in a line, the last: the first has done its work when that begins. */
export function composeUp(cmd: string): ComposeUp | null {
  return composeUps(cmd).pop() ?? null;
}

/** All of them in a line. "docker compose up -d && docker compose logs -f" has one too. */
export function composeUps(cmd: string): ComposeUp[] {
  const unquoted = (s: string) => s.replace(/["']/g, "");
  const ups: ComposeUp[] = [];
  for (const part of runsContainers(cmd) ? commandsIn(cmd) : []) {
    const found = /^(.*?)\b((?:docker|podman)(?:-compose)?)\s(.*)/.exec(part.replace(/[(){}]|\s[\d&]*>.*/g, " "));
    if (!found) continue;
    const [, before, program, rest] = found;
    const args = (rest.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? []).map(unquoted);
    const names = [...args.keys()].filter((i) => /^\w[\w.-]*$/.test(args[i]) && !TAKES_VALUE.test(args[i - 1]));
    if (!program.endsWith("-compose") && args[names.shift() ?? 0] !== "compose") continue;
    const [verb, ...services] = names;
    if (args[verb] !== "up" && args[verb] !== "start") continue;
    const sets = /(\w+)=("[^"]*"|'[^']*'|\S*)/g;
    const env = [...before.matchAll(sets)].map(([, name, value]): [string, string] => [name, unquoted(value)]);
    // A shell doesn't count: sh -c "docker compose up".
    const wrapped = /\w\s/.test(before.replace(sets, "").replace(/\w*sh\s+-\w+\s/, "")) || undefined;
    ups.push({ command: [program, ...args.slice(0, verb)], services: services.map((i) => args[i]), env, wrapped });
  }
  return ups;
}

/** What a line with an "up" in it says about the containers that Compose doesn't name. */
export interface Line {
  /** What else than its last "up" can start containers: another one, a script, "docker start". */
  others: string[];
  /** Whether all of those had to go well for the last "up" to begin. */
  reached: boolean;
  /** Whether they and that "up" had to go well for the line to end with code 0. */
  passed: boolean;
  /** Whether the last "up" stays attached to its containers, and no other does. */
  attaches: boolean;
}

export function lineOf(cmd: string): Line {
  const isUp = (part: string) => composeUps(part).length > 0;
  const attaches = (part: string) => isUp(part) && !/\s(start|up\s(.*\s)?(-\w*d|--detach|--wait))\b/.test(part);
  // Not the one that ends a line, as in "{ cd infra; docker compose up; }".
  const parts = plainLine(cmd)
    .replace(/[\s;})"']+$/, "")
    .split(/(&&|\|\|?|;|&)/);
  const [commands, between] = [0, 1].map((odd) => parts.filter((_, i) => i % 2 === odd));
  const last = commands.map(isUp).lastIndexOf(true);
  // What its output is piped through only filters that.
  let filters = last;
  while (between[filters] === "|") filters++;
  const isOther = (command: string, i: number) => (i < last || i > filters) && !startsNothing(command);
  const others = commands.filter(isOther);
  const first = commands.findIndex((command, i) => i === last || isOther(command, i));
  // A pipe hides a failure just as ";" does.
  const chained = (to?: number) => between.slice(first, to).every((by) => by === "&&");
  return { others, reached: chained(last), passed: chained(), attaches: attaches(commands[last] ?? "") && !others.some(attaches) };
}

/** Whether a command in a line can't start containers: "cd infra", "docker compose pull", "grep -v Running". */
function startsNothing(part: string): boolean {
  // Not "make docker" or "./docker/seed.sh".
  if (/\b(docker|podman)(-compose)?\s+\S/.test(part)) return !/\s(up|start|run|restart|scale|watch)\b|\bcompose\b.*\screate\b/.test(part);
  // "source dev.env" sets variables, but "source db.sh" can do anything.
  if (/^\s*(source|\.)\s+(?!\S*env)/.test(part)) return false;
  return (
    !/\w/.test(part) || WAITS.test(part) || changesShell(part) || /^\s*(true|test|\[|echo|sleep|mkdir|cp|rm|cat|grep|head|sed|awk|tail|tee)(\s|$)/.test(part)
  );
}

/** Where a compose command has its service, by its port rule. A container's log only names the port it has inside. */
export function ruledPort(cmd: string, rule: ReadyRule | undefined): number | undefined {
  return rule?.kind === "port" && composeUp(cmd) ? rule.port : undefined;
}

/** What `docker run -p` publishes. Null for other commands, and where the container's own ports are this machine's. */
export function publishedPorts(cmd: string): Published[] | null {
  if (!runsContainers(cmd) || composeUp(cmd) || !/\b(docker|podman)( container|[ -]compose)? run\b/.test(cmd)) return null;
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

/** Every port that's open, whoever has it. None when that can't be told. */
export async function openPorts(): Promise<number[]> {
  try {
    return await api.openPorts();
  } catch {
    return [];
  }
}

/** The containers that a service starts with compose. Null if that can't be told, undefined for other services. */
export async function containersOf(svc: Service): Promise<Containers | null | undefined> {
  const up = composeUp(svc.command);
  return up ? askCompose(svc, up) : undefined;
}

/** The containers of the services that a compose command names, or of its whole project. Null if Compose can't say. */
async function askCompose({ command, cwd, env }: Service, up: ComposeUp, project = false): Promise<Containers | null> {
  // What a shell makes of these is beyond us. For Windows' own, a backslash is just part of a path.
  const signs = isWindows ? /[%^]/ : /[$`*\\]|^~/;
  const forShell = [...up.command, ...up.env.map(([, value]) => value)].some((word) => signs.test(word));
  if (forShell || changesShell(command) || (isWindows && BATCH_FIRST.test(command)) || /\bpodman\b/.test(command)) return null;
  // What a named service depends on can be of a profile that is only active with it.
  const [asked, services] = project ? [[...up.command, "--profile", "*"], []] : [up.command, up.services];
  return api.composeContainers(cwd, asked, services, [...env, ...up.env]).catch(() => null);
}

/** Whether Compose knows that a port isn't that of any container that a service's command can start. */
export async function isNoneOfIts(port: number, svc: Service): Promise<boolean> {
  if (lineOf(svc.command).others.some((part) => !composeUps(part).length)) return false;
  const projects = await Promise.all(composeUps(svc.command).map((up) => (up.wrapped ? null : askCompose(svc, up, true))));
  return projects.every((its) => its && Object.values(its).every((container) => container.ports && !hasPort(container, port)));
}

export function hasPort({ ports }: Container, port: number): boolean {
  return !!ports?.some(([outside]) => outside === port);
}

/** The Docker that a compose command goes by, as far as that can be told, and the variables to ask it with. Null for podman. */
function dockerOf({ command, env }: Service): [string[], [string, string][]] | null {
  const up = composeUp(command);
  if (!up || /\bpodman\b/.test(command)) return null;
  // "docker --context dev compose", or "docker-compose"
  const docker = up.command[0] === "docker" ? up.command.slice(0, up.command.indexOf("compose")) : ["docker"];
  // "export DOCKER_CONTEXT=dev && docker compose up"
  const chosen = [...command.matchAll(/\b(DOCKER_\w+)=("[^"]*"|'[^']*'|[^\s;&|"']*)/g)];
  return [docker, [...env, ...chosen.map(([, name, value]): [string, string] => [name, value.replace(/["']/g, "")])]];
}

/** The containers of any project that have a port, and all that run. */
export interface OnPort {
  on: Containers;
  running: Containers;
}

/** Which containers have a port, for a compose command whose own can't be told. Null if Docker can't say. */
export async function containersOn(port: number, svc: Service): Promise<OnPort | null> {
  const docker = dockerOf(svc);
  const running = docker && (await api.runningContainers(...docker).catch(() => null));
  if (!running) return null;
  const on = Object.entries(running).filter(([, container]) => hasPort(container, port));
  // One on this machine's own network can have any port, and Docker doesn't know which. And after an "eval", as for
  // direnv, the command may go by another Docker.
  const certain = Object.values(running).every(({ ports }) => ports) && !/\b(eval|unset)\s/.test(svc.command);
  return on.length || certain ? { on: Object.fromEntries(on), running } : null;
}

/** Docker lists containers by name and id. */
export function nameOf(container: string): string {
  return container.split(" ")[0];
}

/** What Docker knows of a container that its list leaves out. Null if it isn't there, or Docker can't say. */
export async function factsOf(name: string, svc: Service): Promise<ContainerFacts | null> {
  const docker = dockerOf(svc);
  return docker && api.inspectContainer(docker[0], name, docker[1]).catch(() => null);
}

/** Whether a service's own containers publish a port. Undefined if it has none, or that can't be told. */
export async function publishes(svc: Service, port: number): Promise<boolean | undefined> {
  const named = composeUp(svc.command)?.services ?? [];
  const its = Object.entries((await containersOf(svc)) ?? {}).filter(([name]) => !named.length || named.includes(name));
  return its.length ? its.some(([, container]) => hasPort(container, port)) : undefined;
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
  /** What the system wouldn't give it, by its log, and whether that has named it since. 0 if it doesn't say which port. */
  refused: Map<number, boolean>;
  /** For one that has finished: what is taken, by its log. */
  taken: number[];
  /** Whether its terminal, outside Auxin, or what runs its Compose command may well have told it something else. */
  outside: boolean;
}

/** Staying up this long is enough when there's nothing better to go by. */
export const ALIVE_MS = 2_000;
/** A service's last lines arrive a little after the news that it ended. */
export const LAST_LINES_MS = 500;
/** How long one may stay on another port than it was told to use before that's taken for the one it serves on. */
const ELSEWHERE_MS = 10_000;

/** What there is to see at one moment. */
export interface Look extends Expected {
  /** Ports that accept connections, whoever is behind them. */
  open: number[];
  /** What the service itself listens on, or is taken to when that can't be told. */
  own: number[];
  /** Whether `own` is what the system says. */
  certain: boolean;
  /** For one that starts a compose file: its containers, or with a port rule maybe just those that have the port, if Docker can say. */
  containers: Containers | null | undefined;
  /** Whether it can't be told yet if its own container or someone else has the port of its port rule. */
  disputed: boolean;
  /** The services of that file that its command names. */
  wanted: string[];
  /** Says who has a port. */
  inUse(port: number): Promise<string>;
}

/** Whether the port a service was told to use is still free, so that it may yet get there. */
export function onItsWay({ told, open }: Look): boolean {
  return told.some((p) => !open.includes(p));
}

/** Whether a service is up, having been as it is for `steady` ms. A port someone else has never counts. */
export function isUp(look: Look, { auto, finished, steady }: { auto: boolean; finished: boolean; steady: number }): boolean {
  const { told, named, last, refused, open, own, containers, wanted } = look;
  if (containers && auto) {
    const states = (wanted.length ? wanted : Object.keys(containers)).map((name) => containers[name]?.state);
    const up = states.filter((s) => s === "up").length;
    if (up && (up === states.length || !wanted.length)) return true;
    // The others may be jobs that are done. One that isn't there has yet to be created, unless the command has finished:
    // then it's been cleared away. Compose finishes with code 0 even if a job fails.
    return (finished || (up > 0 && states.every(Boolean))) && steady >= ALIVE_MS && !states.includes("down");
  }
  // The port of a port rule is open even while the container behind it keeps crashing.
  const behind = Object.values(containers ?? {}).filter(({ ports }) => !ports || ports.some(([outside]) => told.includes(outside)));
  if (containers && !behind.some(({ state }) => state === "up")) return false;
  const has = (ports: number[]) => ports.some((p) => own.includes(p));
  // Another port than the one it was told to use may be for metrics, unless that's where it was last time.
  if (has(told) || has(last) || (has(named) && (!onItsWay(look) || steady >= ELSEWHERE_MS))) return true;
  if (!auto || steady < (finished ? LAST_LINES_MS : ALIVE_MS)) return false;
  if (finished) return !told.length;
  // Nothing says that it will listen at all. A port in its log that someone else has is one it uses.
  const quiet = !told.length && !last.length && !refused.size && named.every((p) => open.includes(p));
  return quiet || movedPort(look) != null;
}

/** The port that a service on none of the expected ones has moved to, or was told to use elsewhere: the only one it has. */
export function movedPort(look: Look): number | undefined {
  const serving = look.own.filter((p) => !isDebugger(p));
  return serving.length === 1 && (look.outside || !onItsWay(look)) ? serving[0] : undefined;
}

/** The port that keeps a service from being up, because someone else is known to have it. 0 if it's not known which. */
export function lackedPort({ told, named, last, refused, taken, open, own, disputed }: Look): number | undefined {
  if (disputed) return undefined;
  if (refused.size) return told.find((p) => refused.has(p)) ?? [...refused.keys()].find(Boolean) ?? told[0] ?? 0;
  // Once it has named another port, it no longer wants the one it had last time.
  const expected = [told, taken].find((ports) => ports.length) ?? (named.length ? [] : last);
  return expected.find((p) => open.includes(p) && !own.includes(p));
}

/**
 * Whether a service on automatic that hasn't crashed in all this time may well be up: we don't know for sure of a port
 * it was told to use, or of its containers, so all that speaks against it is a guess. Not if it's plain that it couldn't
 * have a port.
 */
export function mayBeUp(look: Look, finished: boolean): boolean {
  const { told, containers, outside, certain, own } = look;
  if (containers) return outside; // Compose may have been asked about another project
  if (finished || (told.length && !outside)) return false;
  return !certain || own.length > 0 || lackedPort(look) === undefined;
}

/** Why a service isn't up yet, if it isn't for a port that someone else is known to have. */
export function whyNotUp({ told, named, last, open, own, containers, disputed }: Look): string {
  if (disputed && open.includes(told[0])) {
    const unclear = `Port ${told[0]} is open, but Auxin couldn't tell whether this service has it.`;
    return `${unclear} If its command hides Compose's output, use a delay: Ready when "time is up".`;
  }
  if (containers && told.every((p) => own.includes(p))) return "Waiting for its containers.";
  const port = [...told, ...named, ...last][0];
  return `Waiting for ${port ? `port ${port}` : "it to settle on a port"}.${own.length ? ` It listens on port ${own.join(", ")}.` : ""}`;
}
