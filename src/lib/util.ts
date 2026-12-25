/** Stable identity colours for services; tags only, never chrome. */
export const SERVICE_COLORS = ["#7aa2f7", "#e0b46c", "#c49bf2", "#4fc8d8", "#f08a9b", "#9fd36c", "#ff9f6b", "#6fd6bd", "#d9a3e0", "#a9b8d6"];

export function hashColor(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % SERVICE_COLORS.length;
}

export function uid(prefix = ""): string {
  return prefix + Math.random().toString(36).slice(2, 9);
}

const ANNOUNCE = /\b(listening|listen|running on|started|serving|server|ready|available)\b|\b(local|network):/i;
/** Also as Node and Go write "any address": ":::3000" and " :3000". */
const PORT_URL = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|::|\s):(\d{2,5})\b/g;
const PORT_WORD = /\bport\s*[:=]?\s*(\d{2,5})\b/gi;

/**
 * Pulls the port a dev server announces ("Listening on http://localhost:3000").
 * Only announcement lines count, so "Connected to Redis at :6379" is ignored; so is Node's
 * "Debugger listening on ws://127.0.0.1:9229". They needn't be the service's own: "Port 3000 is in use,
 * using available port 3001 instead" and "Worker started, polling localhost:7233" name others too.
 */
export function detectPorts(plain: string): number[] {
  if (!ANNOUNCE.test(plain) || /\b(connect(ed|ing)?|to redis|database|db at|debugger)\b/i.test(plain)) return [];
  return portsIn(plain, PORT_URL, PORT_WORD);
}

function portsIn(plain: string, ...forms: RegExp[]): number[] {
  return forms.flatMap((form) => [...plain.matchAll(form)].map((m) => Number(m[1]))).filter((n) => n >= 80 && n <= 65535);
}

/**
 * The port that the system wouldn't give a service, 0 if the line doesn't say which. This goes by the system's
 * own error, which reads the same whatever the service is written in.
 */
export function refusedPort(plain: string): number | undefined {
  if (!/\bEADDRINUSE\b|\baddress already in use\b/i.test(plain)) return undefined;
  // Python writes an address as ('127.0.0.1', 8000).
  return portsIn(plain, /['"], (\d{2,5})\b/g, PORT_WORD, PORT_URL).pop() ?? 0;
}

const TAKEN =
  /\b(in use|already (running|listening))\b|(\bport\W*\d*|:\d+)( (is|was|has|been|already))* (taken(?! from)|occupied|allocated|already (being )?used|being used by)\b/i;

/**
 * The ports a line says are taken: "Something is already running on port 3000", but not "Queue already exists: ...:4566".
 * Only good for telling why a service has quit: one that runs on may just as well mean something it uses.
 */
export function takenPorts(plain: string): number[] {
  return TAKEN.test(plain) ? portsIn(plain, PORT_WORD, PORT_URL) : [];
}

/** The container of its project that a line of Compose's output says is there: " Container shop-db-1  Running". */
export function composedContainer(plain: string): string | undefined {
  // "Creating" may still fail, and "Recreate" is about the one before. One that was only stopped begins with "Starting".
  return /\bContainer ([\w.-]+)\s+(Created|Recreated|Starting|Started|Running|Healthy)\b/.exec(plain)?.[1];
}

/** The container that Docker can't give its port, as another one has that, and the port. */
export function deniedContainer(plain: string): [name: string, port: number] | undefined {
  const m = /\bon endpoint ([\w.-]+) \(\w+\): Bind for \S+:(\d+) failed\b/.exec(plain);
  return m ? [m[1], Number(m[2])] : undefined;
}

/** The container that Compose begins to create or replace. It names those that depend on this one only once that's done. */
export function unfinishedContainer(plain: string): string | undefined {
  return /\bContainer ([\w.-]+)\s+(Creating|Recreate)\b/.exec(plain)?.[1];
}

export function formatUptime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function shortPath(path: string): string {
  return path.replace(/^\/(Users|home)\/[^/]+/, "~");
}

/** Windows' own begin with a drive, as in "C:\shop", or with a server, as in "\\nas\shop". */
const isWindowsPath = (path: string) => /^([a-z]:|\\\\)/i.test(path);

/** Also of another system, as files that a team shares can have one from there. */
export const isAbsolute = (path: string) => /^([\\/]|[a-z]:)/i.test(path);

/** The folders on the way to a path, and its own name. */
const partsOf = (path: string) => path.split(isWindowsPath(path) ? /[\\/]+/ : /\/+/).filter(Boolean);

export function basename(path: string): string {
  return partsOf(path).pop() ?? path;
}

/**
 * Where a path is in a folder, as the files that a team shares have it: with "/" on every system. Empty for the folder
 * itself, undefined for what isn't in it. On Windows, case doesn't count, and terminals show a path as it was typed.
 */
export function pathInside(folder: string, path: string): string | undefined {
  const [outer, inner] = [partsOf(folder), partsOf(path)];
  const same = (a: string, b = "") => a === b || (isWindowsPath(path) && a.toLowerCase() === b.toLowerCase());
  return outer.every((part, i) => same(part, inner[i])) ? inner.slice(outer.length).join("/") : undefined;
}

/** The whole path of what `pathInside` gives, as the system writes it. */
export function joinPath(folder: string, inside: string): string {
  const separator = isWindowsPath(folder) ? "\\" : "/";
  return [folder.replace(/[\\/]+$/, ""), ...inside.split("/")].join(separator);
}

/**
 * What files in `.auxin` call a service's folder: its path in the workspace, "." for the workspace itself, as each
 * teammate's is somewhere else. They used to have some whole paths, which mean the same. One outside the workspace, or
 * without a root to go by, stays as it is.
 */
export function folderKey(root: string, path: string): string {
  const inside = root && isAbsolute(path) ? pathInside(root, path) : undefined;
  return inside === "" ? "." : (inside ?? path);
}

/** The folder that `folderKey` gave this name. */
export function folderAt(root: string, key: string): string {
  if (key === ".") return root;
  return isAbsolute(key) ? key : joinPath(root, key);
}

/** The same for people to read. */
export const folderName = (key: string) => (key === "." ? "The workspace folder" : key);

export const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
export const isWindows = typeof navigator !== "undefined" && /^Win/i.test(navigator.platform);
/** What comes before a shortcut's key. */
export const MOD = isMac ? "⌘" : "Ctrl+";
export const FILE_MANAGER = isMac ? "Finder" : isWindows ? "File Explorer" : "file manager";
