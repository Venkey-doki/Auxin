/** Parses a pasted `curl …` command into a request, and writes one. Covers what terminals, browsers and API docs give. */

export interface ParsedRequest {
  method: string;
  url: string;
  headers: [string, string][];
  body: string;
  /** Problems we recovered from, worth showing the user (e.g. an unclosed quote). */
  warnings?: string[];
}

/** The options of curl 8 that are followed by a value, so that it isn't taken for the URL. */
const WITH_VALUE = new Set(
  `abstract-unix-socket alt-svc aws-sigv4 cacert capath cert cert-type ciphers config connect-timeout connect-to continue-at cookie cookie-jar
  create-file-mode crlfile curves data data-ascii data-binary data-raw data-urlencode delegation dns-interface dns-ipv4-addr dns-ipv6-addr
  dns-servers doh-url dump-header ech egd-file engine etag-compare etag-save expect100-timeout form form-string ftp-account
  ftp-alternative-to-user ftp-method ftp-port ftp-ssl-ccc-mode happy-eyeballs-timeout-ms haproxy-clientip header hostpubmd5 hostpubsha256 hsts
  interface ip-tos ipfs-gateway json keepalive-cnt keepalive-time key key-type krb libcurl limit-rate local-port login-options mail-auth
  mail-from mail-rcpt max-filesize max-redirs max-time netrc-file noproxy oauth2-bearer output output-dir parallel-max parallel-max-host pass
  pinnedpubkey preproxy proto proto-default proto-redir proxy proxy-cacert proxy-capath proxy-cert proxy-cert-type proxy-ciphers proxy-crlfile
  proxy-header proxy-key proxy-key-type proxy-pass proxy-pinnedpubkey proxy-service-name proxy-tls13-ciphers proxy-tlsauthtype
  proxy-tlspassword proxy-tlsuser proxy-user proxy1.0 pubkey quote random-file range rate referer request request-target resolve retry
  retry-delay retry-max-time sasl-authzid service-name sigalgs socks4 socks4a socks5 socks5-gssapi-service socks5-hostname speed-limit
  speed-time stderr telnet-option tftp-blksize time-cond tls-max tls13-ciphers tlsauthtype tlspassword tlsuser trace trace-ascii trace-config
  unix-socket upload-file upload-flags url url-query user user-agent variable vlan-priority write-out`.split(/\s+/),
);

/** The long names of the short options that have a value, change the request or end it. */
// prettier-ignore
const LONG: Record<string, string> = {
  A: "user-agent", b: "cookie", c: "cookie-jar", C: "continue-at", d: "data", D: "dump-header", e: "referer", E: "cert", F: "form", g: "globoff",
  G: "get", H: "header", I: "head", K: "config", m: "max-time", n: "netrc", o: "output", P: "ftp-port", Q: "quote", r: "range", t: "telnet-option",
  T: "upload-file", u: "user", U: "proxy-user", w: "write-out", x: "proxy", X: "request", y: "speed-time", Y: "speed-limit", z: "time-cond", ":": "next",
};

/** Options that change the request, or the server it goes to, and that a request in a flow has no place for. */
const NOT_TAKEN_OVER = new Set(
  `abstract-unix-socket anyauth aws-sigv4 cert config connect-to digest form form-string negotiate netrc netrc-file ntlm request-target resolve
  unix-socket upload-file url-query`.split(/\s+/),
);

/** Chrome's "Copy as cURL (cmd)" on Windows: `^` escapes the next character, and stands at the end of a line that goes on. */
const FOR_CMD = /^\s*curl(\.exe)?\s([^'"\n]*\^"|[^'\n]*\s\^\r?\n)/i;
/** The same without the `^`. A line break in the text is written as two, because cmd drops one. */
const fromCmd = (text: string) => text.replace(/\^(?:\r?\n(\r?\n)?|(.))/g, (_, breaks?: string, char?: string) => char ?? (breaks ? "\n" : " "));

/**
 * Shell-style split: quotes, escapes and line continuations. Each continued
 * line is tokenized on its own, so a quote left open (often after deleting a
 * token from a header) is closed at the end of its line instead of
 * swallowing the rest of the command.
 */
function tokenize(input: string, warnings: string[]): string[] {
  const out: string[] = [];
  const lines = FOR_CMD.test(input) ? [fromCmd(input)] : input.split(/\\\r?\n/);
  for (const [n, line] of lines.entries()) {
    const { open, over } = tokenizeLine(line, out);
    if (open) warnings.push(`Line ${n + 1} has an unclosed ${open === "'" ? "single" : "double"} quote; it was closed at the end of the line.`);
    if (over) break;
  }
  return out;
}

/** Text in $'…', up to its end or that of the line. */
const ANSI_C = /\$'([^'\\]*(?:\\.[^'\\]*)*)('?)/sy;
/** What ends a command: a pipe, or a ; or & that isn't inside a word, as in a URL without quotes. */
const COMMAND_END = /\||[;&]+(?=\s|$)/y;

/** Appends one line's tokens to `out`. Returns the quote left open, if any, and whether the command is over. */
function tokenizeLine(line: string, out: string[]): { open: '"' | "'" | null; over: boolean } {
  const s = line.trim();
  const at = (re: RegExp, i: number) => ((re.lastIndex = i), re.exec(s));
  let cur = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  let over = false;
  for (let i = 0; i < s.length && !over; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && /["\\$`]/.test(s[i + 1] ?? "")) cur += s[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      has = true;
    } else if (c === "\\" && i + 1 < s.length) {
      cur += s[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else if (c === "$" && s[i + 1] === "'") {
      const [all, text, end] = at(ANSI_C, i)!;
      cur += unescapeAnsiC(text);
      i += all.length - 1;
      if (!end) quote = "'";
      has = true;
    } else if (at(COMMAND_END, i)) {
      over = true;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has || cur) out.push(quote ? cur.trimEnd() : cur);
  return { open: quote, over };
}

const CONTROL: Record<string, string> = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

/** Reads the escapes of bash's $'…', which browsers use for text with a quote, a line break or a "!". */
function unescapeAnsiC(text: string): string {
  return text.replace(/(?:\\x[\da-fA-F]{1,2}|\\[0-7]{1,3})+|\\u([\da-fA-F]{1,4})|\\(.)/gs, (all, code?: string, char?: string) => {
    if (code) return String.fromCharCode(parseInt(code, 16));
    // As in bash, an unknown escape stays.
    if (char) return CONTROL[char] ?? (/['"\\?]/.test(char) ? char : all);
    const bytes = Array.from(all.matchAll(/\\(?:x(..?)|(\d+))/g), ([, hex, octal]) => (hex ? parseInt(hex, 16) : parseInt(octal, 8)));
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(new Uint8Array(bytes));
    } catch {
      // Firefox writes a character up to \xff that way.
      return bytes.map((byte) => String.fromCharCode(byte)).join("");
    }
  });
}

/** The options in one word: `--data=x`, `-dx`, or several short ones as in `-sSLo`. The last one's value may follow as a word of its own. */
function optionsIn(word: string): { shown: string; name: string; value?: string }[] {
  const long = /^--([^=]*)(?:=(.*))?$/s.exec(word);
  if (long) return [{ shown: `--${long[1]}`, name: long[1], value: long[2] }];
  const options: { shown: string; name: string }[] = [];
  for (let i = 1; i < word.length; i++) {
    const option = { shown: `-${word[i]}`, name: LONG[word[i]] ?? word[i] };
    if (WITH_VALUE.has(option.name)) return [...options, { ...option, value: word.slice(i + 1) || undefined }];
    options.push(option);
  }
  return options;
}

const base64 = (text: string) => btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));

/** Encodes `value`, `=value` or the value of `name=value`, as curl does. */
function urlencode(text: string): string {
  const name = /^[^=]*=/.exec(text)?.[0] ?? "";
  const value = encodeURIComponent(text.slice(name.length).replace(/[\ud800-\udfff]/gu, "\ufffd"))
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
  return name === "=" ? value : name + value;
}

export function parseCurl(input: string): ParsedRequest | null {
  const warnings: string[] = [];
  const words = tokenize(input, warnings);
  if (!/^curl(\.exe)?$/.test(words[0] ?? "")) return null;
  let method = "";
  let url = "";
  const headers: [string, string][] = [];
  const data: string[] = [];
  /** Whether -H says what the body is, or to leave that out. */
  let typed = false;
  /** The options it has, by long name, as they are written. */
  const given = new Map<string, string>();

  for (let i = 1; i < words.length; i++) {
    if (!words[i].startsWith("-")) {
      url ||= words[i].trim();
      continue;
    }
    for (const { shown, name, value: joined } of optionsIn(words[i])) {
      const value = WITH_VALUE.has(name) ? (joined ?? words[++i] ?? "") : "";
      if (name === "next") {
        warnings.push("The command sends several requests. Only the first one is read.");
        words.length = i + 1;
        break;
      }
      given.set(name, shown);
      if (name === "request") method = value.toUpperCase();
      else if (name === "url") url = value;
      else if (name === "header") {
        const k = value.indexOf(":");
        const v = value.slice(k + 1).trim();
        typed ||= /^content-type\s*[:;]/i.test(value);
        // As curl reads them: "Name:" leaves out a header of its own, "Name;" sends one without a value.
        if (k > 0 && v) headers.push([value.slice(0, k).trim(), v]);
        else if (/^[^:;]+;$/.test(value)) headers.push([value.slice(0, -1).trim(), ""]);
        else if (value.startsWith("@")) warnings.push(`Some headers are in a file (${value}), which isn't read here.`);
      } else if (name === "json" || /^data(-|$)/.test(name)) {
        const encode = name === "data-urlencode";
        const inFile = encode ? /^[^=]*@/.test(value) : name !== "data-raw" && value.startsWith("@");
        if (inFile) warnings.push(`The body is in a file (${value}), which isn't read here. Choose the file in the Body tab.`);
        data.push(encode && !inFile ? urlencode(value) : value);
      } else if (name === "user") headers.push(["Authorization", `Basic ${base64(value)}`]);
      else if (name === "oauth2-bearer") headers.push(["Authorization", `Bearer ${value}`]);
      else if (name === "user-agent") headers.push(["User-Agent", value]);
      else if (name === "referer") headers.push(["Referer", value.replace(/;auto$/, "")]);
      else if (name === "range") headers.push(["Range", `bytes=${value}`]);
      else if (name === "cookie") {
        const cookies = headers.find(([k]) => k.toLowerCase() === "cookie");
        if (!/=|\{\{/.test(value)) warnings.push(`${shown} names a file with cookies, which isn't read here.`);
        else if (cookies) cookies[1] += `; ${value}`;
        else headers.push(["Cookie", value]);
      }
    }
  }

  if (!url) return null;
  // Chrome puts a backslash before these, which are a pattern to curl otherwise.
  if (!given.has("globoff")) url = url.replace(/\\([[\]{}])/g, "$1");
  // With -G the data is part of the URL, and there is no body.
  const params = given.has("get") ? data.splice(0).filter(Boolean).join("&") : "";
  if (params) {
    const [, address, hash] = /^([^#]*)(.*)$/s.exec(url)!;
    url = address + (!address.includes("?") ? "?" : /[?&]$/.test(address) ? "" : "&") + params + hash;
  }
  // A placeholder at the start stands for a whole address.
  if (!/^([a-z]+:\/\/|\{\{)/i.test(url)) url = `http://${url}`;

  const body = data.join(given.has("json") ? "" : "&");
  if (given.has("json") && !typed) headers.push(["Content-Type", "application/json"]);
  if (given.has("json") && !headers.some(([k]) => k.toLowerCase() === "accept")) headers.push(["Accept", "application/json"]);
  // To curl all other data is a form. JSON is left out, because Auxin sends that as JSON, which is what's meant.
  if (body && !given.has("json") && !typed && !/^\s*[[{]/.test(body)) headers.push(["Content-Type", "application/x-www-form-urlencoded"]);
  for (const [k, v] of headers)
    if (/^authorization$/i.test(k) && /^(Bearer|Basic|Token)\s*$/i.test(v))
      warnings.push(`The ${k} header has no token. Add it, or use a {{variable}} like Bearer {{token}}.`);
  for (const [name, shown] of given) if (NOT_TAKEN_OVER.has(name)) warnings.push(`${shown} can't be taken over, so this request goes without it.`);

  if (!method) {
    if (given.has("head")) method = "HEAD";
    else if (data.length || given.has("form") || given.has("form-string")) method = "POST";
    else method = given.has("upload-file") ? "PUT" : "GET";
  }
  return { method, url, headers, body, warnings: warnings.length ? warnings : undefined };
}

/** A command for bash that sends what Auxin sends. `file` is the path of the file that holds the body, if one does. */
export function toCurl(r: ParsedRequest & { file?: string }): string {
  // A backslash at a line's end goes outside the quotes, as parseCurl takes it for a continued command.
  const q = (s: string) => `'${s.replace(/'|\\(?=\r?\n)/g, (c) => `'\\${c}'`)}'`;
  // curl doesn't encode a URL, or refuses it. Auxin encodes these characters, and leaves out line breaks and tabs.
  // Half of a character that takes two (an emoji cut in the middle) can't be encoded, so it stays. A {{placeholder}}
  // stays as well, for a command that is pasted back.
  const url = r.url
    .trim()
    .replace(/[\t\r\n]/g, "")
    .replace(/\{\{[^{}]+\}\}|[^\x21-\x7e\ud800-\udfff]|["<>]/gu, (c) => (c.startsWith("{{") ? c : encodeURIComponent(c)));
  const body = r.file ? `--data-binary ${q(`@${r.file}`)}` : r.body && `--data-raw ${q(r.body)}`;
  // With -X HEAD, curl waits for a body that never comes, but it refuses -I for a request that has a body itself.
  const method = r.method === "HEAD" && !body ? "-I" : `-X ${/^[A-Z-]+$/.test(r.method) ? r.method : q(r.method)}`;
  // Without -g, brackets and braces are patterns to curl.
  const parts = [`curl ${method} ${/[[\]{}]/.test(url) ? "-g " : ""}${q(url)}`];
  r.headers.forEach(([k, v]) => parts.push(`-H ${q(v.trim() ? `${k}: ${v}` : `${k};`)}`));
  if (body) {
    // curl would call it a form.
    if (!r.headers.some(([k]) => k.toLowerCase() === "content-type")) parts.push("-H 'Content-Type:'");
    parts.push(body);
  }
  return parts.join(" \\\n  ");
}
