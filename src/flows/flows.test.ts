import { describe, expect, it } from "vitest";
import { parseCurl, toCurl } from "../lib/curl";
import { blankStep, isStep, newFlow, parseEnv, parseFlow, serializeEnv, serializeFlow } from "./model";
import { resolve, resolveHidingSecrets, templatize, type VarSources } from "./vars";

const USER_PATCH = `curl --request PATCH \\
  --url http://localhost:4000/api/v1/projects/settings/v2/7d3f2a91-4c6e-4b8a-9f21-5e0c8d4a1b37 \\
  --header 'Authorization: Bearer  \\
  --header 'accept: */*' \\
  --header 'content-type: application/json' \\
  --header 'origin: https://app.example.com' \\
  --data '{"path":"settings.retries","value":3}'`;

describe("curl import", () => {
  it("parses the PATCH pasted with its token removed, and warns", () => {
    const r = parseCurl(USER_PATCH)!;
    expect(r.method).toBe("PATCH");
    expect(r.url).toBe("http://localhost:4000/api/v1/projects/settings/v2/7d3f2a91-4c6e-4b8a-9f21-5e0c8d4a1b37");
    expect(r.headers.map(([k]) => k)).toEqual(["Authorization", "accept", "content-type", "origin"]);
    expect(r.body).toBe('{"path":"settings.retries","value":3}');
    expect(r.warnings).toHaveLength(2);
  });

  it("handles --json, -d implying POST, and HEAD", () => {
    expect(parseCurl(`curl localhost:3001/a --json '{"a":1}'`)).toMatchObject({ method: "POST", url: "http://localhost:3001/a" });
    expect(parseCurl(`curl http://x/y -d 'a=1'`)!.method).toBe("POST");
    expect(parseCurl(`curl -I https://x`)!.method).toBe("HEAD");
    expect(parseCurl("not curl")).toBeNull();
  });

  it("round-trips through toCurl, quotes included", () => {
    const r = parseCurl(toCurl({ method: "PUT", url: "http://a/b", headers: [["X-Q", "it's"]], body: '{"x":"y"}' }))!;
    expect(r).toMatchObject({ method: "PUT", url: "http://a/b", body: '{"x":"y"}' });
    expect(r.headers[0]).toEqual(["X-Q", "it's"]);
  });

  it("reads headers as curl does: a name with a colon leaves it out, a name with a semicolon sends it empty", () => {
    const headers = (args: string) => parseCurl(`curl http://x ${args}`)!.headers;
    expect(headers(`-H 'Content-Type:' -H 'Accept: '`)).toEqual([]);
    expect(headers(`-H 'X-Empty;'`)).toEqual([["X-Empty", ""]]);
    expect(headers(`-H 'X-List: a;' -H 'nonsense' -H ';'`)).toEqual([["X-List", "a;"]]);
  });

  it("says so when the body is in a file, which it doesn't read", () => {
    const warnings = (args: string) => parseCurl(`curl http://x ${args}`)!.warnings;
    for (const flag of ["-d", "--data", "--data-ascii", "--data-binary", "--data-urlencode", "--json"])
      expect(warnings(`${flag} @a.json`)).toEqual([expect.stringContaining("@a.json")]);
    expect(warnings("--data-raw @a.json")).toBeUndefined();
    expect(warnings("-d a@b")).toBeUndefined();
  });
});

describe("curl export", () => {
  const request = { method: "GET", url: "http://a/b", headers: [] as [string, string][], body: "" };

  it("stops curl from calling a body a form when it has no content type", () => {
    const post = { ...request, method: "POST" };
    expect(toCurl({ ...post, body: "hello" })).toBe("curl -X POST 'http://a/b' \\\n  -H 'Content-Type:' \\\n  --data-raw 'hello'");
    expect(toCurl({ ...post, file: "/w/a.json" })).toBe("curl -X POST 'http://a/b' \\\n  -H 'Content-Type:' \\\n  --data-binary '@/w/a.json'");
    expect(toCurl(post)).toBe("curl -X POST 'http://a/b'");
    expect(toCurl({ ...post, headers: [["content-type", "text/plain"]], body: "hello" })).not.toContain("Content-Type:");
  });

  it.each([
    ["http://a/b?x=1", "-X GET 'http://a/b?x=1'"],
    ["http://a/b?filter[status]=open", "-X GET -g 'http://a/b?filter[status]=open'"],
    ["http://a/{id}", "-X GET -g 'http://a/{id}'"],
    ["http://a/b?t={{pin}}", "-X GET -g 'http://a/b?t={{pin}}'"],
    ["http://a/b c?q=hello world", "-X GET 'http://a/b%20c?q=hello%20world'"],
    [" http://a/b\t?q=1\n2 ", "-X GET 'http://a/b?q=12'"],
    ['http://a/é?q="ü"&r=<1>', "-X GET 'http://a/%C3%A9?q=%22%C3%BC%22&r=%3C1%3E'"],
    ["http://a/b%20c?q=100%", "-X GET 'http://a/b%20c?q=100%'"],
  ])("writes the URL %j so that curl sends it as Auxin does", (url, written) => {
    expect(toCurl({ ...request, url })).toBe(`curl ${written}`);
  });

  it("asks for HEAD in a way that doesn't wait for a body", () => {
    expect(toCurl({ ...request, method: "HEAD" })).toBe("curl -I 'http://a/b'");
    // curl refuses -I together with a body.
    expect(toCurl({ ...request, method: "HEAD", body: "x" })).toContain("curl -X HEAD 'http://a/b'");
  });

  it("quotes a method that isn't a plain word, as a flow file from elsewhere can have anything there", () => {
    expect(toCurl({ ...request, method: "GET; ID #" })).toBe("curl -X 'GET; ID #' 'http://a/b'");
    expect(toCurl({ ...request, method: "M-SEARCH" })).toBe("curl -X M-SEARCH 'http://a/b'");
  });

  it("sends a header without a value too", () => {
    const headers: [string, string][] = [
      ["X-Empty", ""],
      ["X-Blank", "  "],
    ];
    expect(toCurl({ ...request, headers })).toBe("curl -X GET 'http://a/b' \\\n  -H 'X-Empty;' \\\n  -H 'X-Blank;'");
  });

  it.each([
    { name: "quotes", method: "PUT", headers: [["X-Q", `it's "it"`]], body: `{"x":"it's"}` },
    { name: "text without a content type", method: "POST", body: "hello" },
    { name: "a line that ends in a backslash", method: "POST", body: "a\\\nb\\\\\r\n--url $'x' \\" },
    { name: "a body that starts with @", method: "POST", body: "@a.json" },
    { name: "brackets, braces and an encoded space", url: `http://a/{b}/c%20d?filter[x]=1&t={{pin}}` },
    { name: "a URL that starts with a placeholder", url: "{{base}}/users" },
    { name: "HEAD", method: "HEAD", headers: [["X-A", "1"]] },
    { name: "HEAD with a body", method: "HEAD", body: "x" },
    { name: "empty headers", headers: [["X-Empty", ""], ["X-Semi", "a;"], ["X-Colon", "a:b"]] }, // prettier-ignore
    { name: "an empty content type", method: "POST", headers: [["Content-Type", ""]], body: "x" },
  ] as (Partial<typeof request> & { name: string })[])("can be pasted back: $name", ({ name: _, ...rest }) => {
    const sent = { ...request, ...rest };
    expect(parseCurl(toCurl(sent))).toEqual(sent);
  });
});

describe("templatize", () => {
  it("maps a service port to {{service}} and moves the token to a secret", () => {
    const t = templatize({ url: "http://localhost:4000/jobs?x=1", headers: [["Authorization", "Bearer abc.def"]] }, { 4000: "api-gateway" }, {});
    expect(t.url).toBe("{{api-gateway}}/jobs?x=1");
    expect(t.headers).toEqual([["Authorization", "Bearer {{token}}"]]);
    expect(t.newSecrets).toEqual({ token: "abc.def" });
  });

  it("reuses a secret with the same value and avoids clobbering a different one", () => {
    expect(templatize({ url: "http://x", headers: [["authorization", "Bearer same"]] }, {}, { auth: "same" }).headers[0][1]).toBe("Bearer {{auth}}");
    const t = templatize({ url: "http://x", headers: [["Authorization", "Bearer new"]] }, {}, { token: "old" });
    expect(t.newSecrets).toEqual({ token2: "new" });
  });

  it("an empty credential still becomes a placeholder, with nothing stored", () => {
    const t = templatize({ url: "http://localhost:9999/x", headers: [["Authorization", "Bearer"]] }, { 4000: "api" }, {});
    expect(t.url).toBe("http://localhost:9999/x");
    expect(t.headers[0][1]).toBe("Bearer {{token}}");
    expect(t.newSecrets).toEqual({});
  });
});

describe("variables", () => {
  const src: VarSources = {
    secrets: { token: "s3cret" },
    vars: { region: "eu-west", token: "not-this" },
    serviceUrls: { "api-gateway": "http://localhost:4000" },
  };

  it("resolves by precedence and reports what's missing", () => {
    const r = resolve("{{api-gateway}}/jobs/{{region}}?t={{token}}&id={{jobId}}", src);
    expect(r.text).toBe("http://localhost:4000/jobs/eu-west?t=s3cret&id={{jobId}}");
    expect(r.missing).toEqual(["jobId"]);
    expect(r.usedSecrets).toEqual(["token"]);
  });

  it("built-ins resolve and secrets can be kept hidden", () => {
    expect(resolve("{{$uuid}}", src).text).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveHidingSecrets("Bearer {{token}} {{region}}", src)).toBe("Bearer {{token}} eu-west");
  });

  it("keeps values hidden that a response gave for a token or a secret", () => {
    const extra = { accessToken: "eyJ-live", pin: "rotated", jobId: "42" };
    expect(resolveHidingSecrets("{{accessToken}} {{pin}} {{jobId}}", { ...src, extra, secrets: { pin: "s3cret" } })).toBe("{{accessToken}} {{pin}} 42");
  });
});

describe("flow files", () => {
  it("round-trips, preserving fields later phases own", () => {
    const text = JSON.stringify({
      version: 1,
      name: "E2E",
      services: [{ ref: "gw", alias: "gw" }],
      directions: [],
      trace: { injectHeaders: false, graceMs: 900 },
      steps: [
        {
          id: "a",
          name: "Submit",
          method: "post",
          url: "{{gw}}/jobs",
          headers: { "Content-Type": "application/json" },
          body: { json: { n: 1 } },
          extract: { jobId: "body.jobId" },
        },
        { id: "b", name: "File", method: "POST", url: "{{gw}}/x", body: { file: "payloads/a.json" } },
      ],
    });
    const doc = parseFlow("flows/e2e.flow.json", text);
    expect(doc.injectHeaders).toBe(false);
    expect(doc.steps.filter(isStep)[0]).toMatchObject({ method: "POST", body: { kind: "json" }, extract: [{ key: "jobId", value: "body.jobId" }] });
    expect(doc.steps.filter(isStep)[1].body).toMatchObject({ kind: "file", file: "payloads/a.json" });
    const again = JSON.parse(serializeFlow(doc).text);
    expect(again.services).toEqual([{ ref: "gw", alias: "gw" }]);
    expect(again.steps.filter(isStep)[0].extract).toEqual({ jobId: "body.jobId" });
    expect(again.steps[0].http.body).toEqual({ json: { n: 1 } });
    expect(again.trace).toEqual({ injectHeaders: false, graceMs: 900 });
  });

  it("never writes invalid JSON bodies; keeps the last valid one", () => {
    const prev = newFlow("flows/x.flow.json", "X");
    prev.steps = [{ ...blankStep(1), id: "s", body: { kind: "json", text: '{"ok":true}', form: [], file: "" } }];
    const edited = { ...prev, steps: [{ ...prev.steps[0], body: { ...prev.steps.filter(isStep)[0].body, text: '{"ok":' } }] };
    const out = serializeFlow(edited, prev);
    expect(out.invalid).toEqual(["s"]);
    expect(JSON.parse(out.text).steps[0].http.body).toEqual({ json: { ok: true } });
  });

  it("keeps JSON bodies with unquoted {{vars}} as source text", () => {
    const f = newFlow("flows/v.flow.json", "V");
    f.steps = [{ ...blankStep(1), id: "s", body: { kind: "json", text: '{"count": {{n}}}', form: [], file: "" } }];
    const saved = serializeFlow(f).text;
    expect(JSON.parse(saved).steps[0].http.body).toEqual({ jsonText: '{"count": {{n}}}' });
    expect(parseFlow("flows/v.flow.json", saved).steps.filter(isStep)[0].body).toMatchObject({ kind: "json", text: '{"count": {{n}}}' });
  });

  it("empty JSON bodies and long integers survive a save and reload unchanged", () => {
    const f = newFlow("flows/j.flow.json", "J");
    f.steps = [
      { ...blankStep(1), id: "e", body: { kind: "json", text: "", form: [], file: "" } },
      { ...blankStep(2), id: "n", body: { kind: "json", text: '{"id": 1234567890123456789}', form: [], file: "" } },
      { ...blankStep(3), id: "s", body: { kind: "json", text: '{"small": 42, "name": "1234567890123456789"}', form: [], file: "" } },
    ];
    const back = parseFlow("flows/j.flow.json", serializeFlow(f).text);
    expect(back.steps.filter(isStep)[0].body).toMatchObject({ kind: "json", text: "" });
    expect(back.steps.filter(isStep)[1].body.text).toBe('{"id": 1234567890123456789}');
    const mixed = {
      ...f,
      steps: [{ ...blankStep(1), id: "m", body: { kind: "json" as const, text: '{"ref":"1111111111111111","id":12345678901234567890}', form: [], file: "" } }],
    };
    expect(parseFlow("flows/j.flow.json", serializeFlow(mixed).text).steps.filter(isStep)[0].body.text).toContain("12345678901234567890");
    // Long digits inside a string are safe, so it's stored as parsed JSON.
    expect(JSON.parse(serializeFlow(f).text).steps[2].http.body).toEqual({ json: { small: 42, name: "1234567890123456789" } });
  });

  it("loads a version 1 file and saves it as version 2", () => {
    const v1 = JSON.stringify({
      version: 1,
      name: "Old",
      steps: [
        {
          id: "a",
          name: "Wait",
          method: "get",
          url: "{{gw}}/jobs",
          headers: { Accept: "*/*" },
          body: { text: "hi" },
          timeoutMs: 5000,
          poll: { until: { left: "body.done", op: "==", right: true }, everyMs: 200, maxTries: 3 },
          note: "kept",
        },
      ],
    });
    const out = JSON.parse(serializeFlow(parseFlow("flows/old.flow.json", v1)).text);
    expect(out.version).toBe(2);
    expect(out.steps.filter(isStep)[0]).toEqual({
      id: "a",
      type: "http",
      name: "Wait",
      http: { method: "GET", url: "{{gw}}/jobs", headers: { Accept: "*/*" }, body: { text: "hi" }, timeoutMs: 5000 },
      extract: {},
      checks: [],
      wait: { until: [{ left: "body.done", op: "==", right: true }], everyMs: 200, maxTries: 3 },
      note: "kept",
    });
  });

  it("version 2 files round-trip unchanged, without a wait when there's none", () => {
    const f = newFlow("flows/v2.flow.json", "V2");
    f.steps = [{ ...blankStep(1), id: "s", method: "POST", url: "{{gw}}/x", body: { kind: "json", text: '{"a":1}', form: [], file: "" } }];
    const once = serializeFlow(f).text;
    expect(JSON.parse(once).steps.filter(isStep)[0]).not.toHaveProperty("wait");
    expect(JSON.parse(once).steps.filter(isStep)[0]).not.toHaveProperty("method");
    expect(serializeFlow(parseFlow("flows/v2.flow.json", once)).text).toBe(once);
  });

  it("old environments with brokers still load, and the brokers aren't written back", () => {
    const env = parseEnv("local", JSON.stringify({ vars: { a: "1" }, brokers: { rabbit: { type: "rabbitmq", url: "amqp://localhost" } } }));
    expect(JSON.parse(serializeEnv(env).shared)).toEqual({ vars: { a: "1" }, baseUrls: {} });
  });

  it("environments keep secrets out of the shared file", () => {
    const env = parseEnv("local", '{"vars":{"region":"EU"}}', '{"vars":{"token":"t"}}');
    const { shared, secret } = serializeEnv(env);
    expect(shared).not.toContain('"t"');
    expect(JSON.parse(secret)).toEqual({ vars: { token: "t" } });
  });
});
