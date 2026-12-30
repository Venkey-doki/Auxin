/**
 * `{{variable}}` resolution (docs/flows-spec.md §3). Phase 1 sources, in order:
 * secrets, environment vars, service base URLs, built-ins. Extracted values
 * (phase 2) slot in ahead of secrets via `extra`.
 */

/** `{{variable}}`, with what stands in the braces. `variable` says whether that is one. */
export const VAR_RE = /\{\{([^{}]+)\}\}/g;

/** What is taken for a name even if nothing has a value for it: words of letters, digits and _ . $ - */
const NAME = /^[\p{L}\p{M}\p{N}_.$-]+(?: +[\p{L}\p{M}\p{N}_.$-]+)*$/u;

export interface VarSources {
  extra?: Record<string, string>;
  secrets: Record<string, string>;
  vars: Record<string, string>;
  /** Service name → base URL (env override, else http://localhost:<port>). */
  serviceUrls: Record<string, string>;
}

export type VarOrigin = "extracted" | "secret" | "env" | "service" | "builtin";

const BUILTINS: Record<string, () => string> = {
  $uuid: () => crypto.randomUUID(),
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoDate: () => new Date().toISOString(),
  $randomInt: () => String(Math.floor(Math.random() * 1000)),
};

export function lookup(name: string, src: VarSources): { value: string; origin: VarOrigin } | undefined {
  if (src.extra && name in src.extra) return { value: src.extra[name], origin: "extracted" };
  if (name in src.secrets) return { value: src.secrets[name], origin: "secret" };
  if (name in src.vars) return { value: src.vars[name], origin: "env" };
  if (name in src.serviceUrls) return { value: src.serviceUrls[name], origin: "service" };
  if (name in BUILTINS) return { value: BUILTINS[name](), origin: "builtin" };
  return undefined;
}

/**
 * The variable that `{{braces}}` stand for, with its value if it has one. A service can be called anything, so any text
 * can be a name. Null for text that no value goes by and that looks like none: it may belong to a template that the
 * service gets, as in `{{#if paid}}`. A URL has no such text, so there everything counts.
 */
export function variable(braces: string, src: VarSources, inUrl = false): { name: string; hit: ReturnType<typeof lookup> } | null {
  const name = braces.trim();
  const hit = lookup(name, src);
  return hit || NAME.test(name) || (inUrl && name) ? { name, hit } : null;
}

export function resolve(text: string, src: VarSources, inUrl = false): { text: string; missing: string[]; usedSecrets: string[] } {
  const missing = new Set<string>();
  const usedSecrets = new Set<string>();
  const out = text.replace(VAR_RE, (m, braces: string) => {
    const found = variable(braces, src, inUrl);
    if (!found) return m;
    const { name, hit } = found;
    if (!hit) {
      missing.add(name);
      return m;
    }
    if (hit.origin === "secret") usedSecrets.add(name);
    return hit.value;
  });
  return { text: out, missing: [...missing], usedSecrets: [...usedSecrets] };
}

/** Names whose values are never shown. */
export const SENSITIVE_KEY = /token|secret|passw|api[-_ ]?key|authorization|cookie|session|jwt|credential|private[-_ ]?key/i;

/** Headers that hold a credential. */
export const SENSITIVE_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)$/i;

/** Whether a variable holds a secret: one of the environment's, or a value that a response gave for a token or the like. */
export const isSecret = (name: string, src: Pick<VarSources, "secrets" | "extra">) =>
  name in src.secrets || (!!src.extra && name in src.extra && SENSITIVE_KEY.test(name));

/** Like `resolve`, but keeps secrets as `{{name}}`. */
export function resolveHidingSecrets(text: string, src: VarSources): string {
  return text.replace(VAR_RE, (m, braces: string) => {
    const name = braces.trim();
    const hit = lookup(name, src);
    return !hit || isSecret(name, src) ? m : hit.value;
  });
}

/** What an Authorization header says before the credential. */
const SCHEME = /^(Bearer|Basic|Token)(?:\s+(.*))?$/is;

/** The variable for a header's credential: "token", or the header's own name (X-Api-Key → apiKey). */
const secretName = (header: string) =>
  /^authorization$/i.test(header)
    ? "token"
    : header
        .toLowerCase()
        .replace(/^x-/, "")
        .replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

/**
 * Turns a pasted request into a portable one: a localhost URL whose port
 * belongs to a workspace service becomes `{{service}}`, and the credential in
 * a header such as Authorization or Cookie moves to a secret, so it never
 * lands in a shared file. `taken` has the other names a secret must not hide.
 */
export function templatize(
  req: { url: string; headers: [string, string][] },
  portToService: Record<number, string>,
  secrets: Record<string, string>,
  taken: object = {},
): { url: string; headers: [string, string][]; service?: string; newSecrets: Record<string, string>; moved: { header: string; name: string }[] } {
  let url = req.url;
  let service: string | undefined;
  const m = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})(?=\/|\?|#|$)/i.exec(url);
  const owner = m && portToService[Number(m[1])];
  // A name with braces couldn't be read again.
  if (owner && !/[{}]/.test(owner)) {
    service = owner;
    url = `{{${service}}}${url.slice(m[0].length)}`;
  }

  const newSecrets: Record<string, string> = {};
  const moved: { header: string; name: string }[] = [];
  const headers = req.headers.map(([k, v]): [string, string] => {
    if (!SENSITIVE_HEADER.test(k)) return [k, v];
    const auth = /authorization$/i.test(k) ? SCHEME.exec(v.trim()) : null;
    const scheme = auth ? `${auth[1]} ` : "";
    const cred = (auth ? (auth[2] ?? "") : v).trim();
    // A scheme without its credential still becomes a placeholder, to be filled in.
    if (cred.includes("{{") || (!cred && !scheme)) return [k, v];
    // Reuse an existing secret holding the same value; otherwise token, token2, …
    const known: Record<string, string> = { ...secrets, ...newSecrets };
    let name = cred && Object.keys(known).find((n) => known[n] === cred);
    if (!name) {
      name = secretName(k);
      for (let i = 2; (name in known && known[name] !== cred) || name in taken; i++) name = `${secretName(k)}${i}`;
      if (cred) {
        newSecrets[name] = cred;
        moved.push({ header: k, name });
      }
    }
    return [k, `${scheme}{{${name}}}`];
  });
  return { url, headers, service, newSecrets, moved };
}

/**
 * The names of the values in a request that look like secrets, and that a flow
 * file would hold as they are: in the URL, the body, and a header that
 * `templatize` leaves alone. Only names, because they are shown.
 */
export function valuesInClear({ url, headers, body }: { url: string; headers: [string, string][]; body: string }): string[] {
  const names = new Set<string>();
  // Only what is surely a variable: any other text in braces may be the value itself.
  const literal = (text: string) => !!text.replace(VAR_RE, (m, braces: string) => (NAME.test(braces.trim()) ? "" : m)).trim();
  const look = (name: string, value: string) => {
    const isCount = /tokens/i.test(name) && /^\d+$/.test(value);
    if (SENSITIVE_KEY.test(name) && literal(value) && !isCount) names.add(name);
  };
  const lookInForm = (text: string) => {
    // A browser copies a multipart form as it was sent. Its files don't count.
    const parts = Array.from(text.matchAll(/; name="([\w.[\]$-]+)"\r?\n(?:.+\r?\n){0,5}\r?\n(.*)/g), ([, name, value]) => [name, value]);
    // Text that is no form can end up in a name, so only what looks like one counts.
    for (const [name, value] of parts.length ? parts : new URLSearchParams(text)) if (/^[\w.[\]$-]+$/.test(name)) look(name, value);
  };
  const lookInJson = (value: unknown, name = "") => {
    if (Array.isArray(value)) value.forEach((v) => lookInJson(v, name));
    else if (value && typeof value === "object") Object.entries(value).forEach(([k, v]) => lookInJson(v, k));
    else if (typeof value === "string" || typeof value === "number") look(name, String(value));
  };

  look("password", /^\w+:\/\/[^/?#@]*?:([^/?#@]+)@/.exec(url)?.[1] ?? "");
  url.split(/[?#]/).slice(1).forEach(lookInForm);
  for (const [k, v] of headers) {
    const values = /cookie$/i.test(k) ? v.split(";").map((pair) => pair.slice(pair.indexOf("=") + 1)) : [v.replace(/^[\w-]+\s+(?=\{\{)/, "")];
    values.forEach((value) => look(k, value));
  }
  try {
    lookInJson(JSON.parse(body));
  } catch {
    lookInForm(body);
  }
  return [...names];
}
