import { describe, expect, it } from "vitest";
import { parseCurl, toCurl } from "../lib/curl";
import { blankStep, isStep, newFlow, parseEnv, parseFlow, serializeEnv, serializeFlow } from "./model";
import { resolve, resolveHidingSecrets, templatize, valuesInClear, type VarSources } from "./vars";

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

  const request = { method: "GET", url: "http://a/b", headers: [] as [string, string][], body: "", warnings: undefined };
  const FORM: [string, string] = ["Content-Type", "application/x-www-form-urlencoded"];

  // prettier-ignore
  it.each([
    [`curl -XPOST http://a/b`, { method: "POST" }],
    [`curl -sSL http://a/b`, {}],
    [`curl -sSfLo /dev/null -w '%{http_code}' a/b`, {}],
    [`curl -sSXPUT http://a/b -HX-A:1 -d'x=1'`, { method: "PUT", headers: [["X-A", "1"], FORM], body: "x=1" }],
    [`curl --request=POST --header='X-A: b=c' --data=x=1 --url=http://a/b`, { method: "POST", headers: [["X-A", "b=c"], FORM], body: "x=1" }],
    [`curl -uann:pw http://a/b`, { headers: [["Authorization", "Basic YW5uOnB3"]] }],
    [`curl -u 'ann:pä€' http://a/b`, { headers: [["Authorization", "Basic YW5uOnDDpOKCrA=="]] }],
    [`curl --oauth2-bearer abc http://a/b`, { headers: [["Authorization", "Bearer abc"]] }],
    [`curl -A me -e 'http://r/;auto' -r 0-9 -b a=1 http://a/b`, { headers: [["User-Agent", "me"], ["Referer", "http://r/"], ["Range", "bytes=0-9"], ["Cookie", "a=1"]] }],
    [`curl -b '{{cookie}}' http://a/b`, { headers: [["Cookie", "{{cookie}}"]] }],
    // One header, as curl sends it. The flow file keeps one of each name.
    [`curl -b a=1 -b b=2 http://a/b`, { headers: [["Cookie", "a=1; b=2"]] }],
    // -X says the method, whatever else is there.
    [`curl -I -X GET http://a/b`, {}],
  ] as [string, Partial<typeof request>][])("reads short options that are joined, and values after a =: %s", (command, expected) => {
    expect(parseCurl(command)).toEqual({ ...request, ...expected });
  });

  it.each([
    "--retry 3 --retry-delay 1",
    "--max-time 5 --connect-timeout 2 -m 5",
    "-o out.json --output out.json -D headers.txt",
    "-w '%{http_code}'",
    "--cacert ca.pem --key k.pem --tls-max 1.2",
    "-x http://proxy:3128 --proxy http://proxy:3128 --noproxy '*'",
    "-c jar.txt -C - -z yesterday",
    "--compressed --insecure -k -v --http1.1 --fail-with-body --no-progress-meter",
    "--not-an-option --nor=this -",
  ])("never takes an option or its value for the URL: %s", (options) => {
    expect(parseCurl(`curl ${options} http://a/b`)).toEqual(request);
    expect(parseCurl(`curl ${options}`)).toBeNull();
  });

  it("reads the text of a browser's copy for bash, with its escapes", () => {
    const body = (text: string) => parseCurl(`curl 'http://a/b' \\\n  --data-raw ${text} \\\n  --insecure`)!.body;
    expect(body(String.raw`$'{"text":"it\'s fine\u0021","n":1}'`)).toBe(`{"text":"it's fine!","n":1}`);
    expect(body(String.raw`$'{"a":"x\\ny"}\n\tb \"q\"'`)).toBe('{"a":"x\\ny"}\n\tb "q"');
    // Bytes of UTF-8, as a shell writes them, and single characters, as Firefox does.
    expect(body(String.raw`$'\xc3\xa9 \303\251 \xe9 \ud83d\ude00'`)).toBe("é é é 😀");
    expect(body(String.raw`$'a\qb'`)).toBe("a\\qb");
    expect(body(String.raw`a$'\'b'"c"`)).toBe("a'bc");
    expect(body("$x")).toBe("$x");
  });

  it("closes a $'…' that is left open at the end of its line, as other quotes", () => {
    const r = parseCurl("curl http://a/b -H $'X-A: it\\'s \\\n  -d x")!;
    expect(r).toMatchObject({ headers: [["X-A", "it's"], FORM], body: "x", warnings: [expect.stringContaining("Line 1 has an unclosed single quote")] });
  });

  it("keeps a backslash in double quotes, unless it escapes something there", () => {
    expect(parseCurl(String.raw`curl http://a/b -d "{\"a\":\"x\ny \\ \$5\"}"`)!.body).toBe(String.raw`{"a":"x\ny \ $5"}`);
  });

  it("takes away the backslashes that browsers put before brackets in a URL, unless -g says they are part of it", () => {
    expect(parseCurl(String.raw`curl 'http://a/\{b\}?f\[x\]=1'`)!.url).toBe("http://a/{b}?f[x]=1");
    expect(parseCurl(String.raw`curl -g 'http://a/?f\[x\]=1'`)!.url).toBe(String.raw`http://a/?f\[x\]=1`);
  });

  it("puts the data into the query with -G", () => {
    const url = (args: string) => {
      const r = parseCurl(`curl -G ${args}`)!;
      expect(r).toMatchObject({ method: "GET", body: "", warnings: undefined });
      return r.url;
    };
    expect(url(`http://a/b -d x=1 --data-urlencode 'q=a b'`)).toBe("http://a/b?x=1&q=a+b");
    expect(url(`'http://a/b?z=0#top' -d x=1`)).toBe("http://a/b?z=0&x=1#top");
    expect(url(`'http://a/b?' -d x=1`)).toBe("http://a/b?x=1");
    expect(url(`http://a/b -d ''`)).toBe("http://a/b");
    expect(parseCurl(`curl --get --head http://a/b -d x=1`)).toMatchObject({ method: "HEAD", url: "http://a/b?x=1" });
  });

  it("encodes --data-urlencode as curl does", () => {
    const body = (value: string) => parseCurl(`curl http://a/b --data-urlencode ${value}`)!.body;
    expect(body(`'q=a b&c!()*~é'`)).toBe("q=a+b%26c%21%28%29%2A~%C3%A9");
    expect(body(`'a b'`)).toBe("a+b");
    expect(body(`'=a=b'`)).toBe("a%3Db");
    expect(body(`'q=\ud83d'`)).toBe("q=%EF%BF%BD");
  });

  it("names an option that it can't take over", () => {
    const read = (args: string) => parseCurl(`curl ${args} http://a/b`)!;
    expect(read("-F file=@a.png -F name=ann")).toMatchObject({ method: "POST", url: "http://a/b", warnings: [expect.stringMatching(/^-F /)] });
    expect(read("--form 'secret=s3cret'").warnings).toEqual([expect.stringMatching(/^--form (?!.*s3cret)/)]);
    expect(read("-T a.bin")).toMatchObject({ method: "PUT", warnings: [expect.stringMatching(/^-T /)] });
    expect(read("--digest -u ann:pw").warnings).toEqual([expect.stringMatching(/^--digest /)]);
    expect(read("-H @headers.txt").warnings).toEqual([expect.stringContaining("@headers.txt")]);
    // Without a "=" it's a file of cookies.
    expect(read("-b jar.txt")).toMatchObject({ headers: [], warnings: [expect.stringMatching(/^-b /)] });
  });

  it("stops where the command ends", () => {
    for (const rest of ["| grep -d x", "|jq -r .a", "; curl -d x http://c", "&& echo -d x", "&"]) expect(parseCurl(`curl http://a/b ${rest}`)).toEqual(request);
    expect(parseCurl("curl http://a/b?x=1&y=2;z")!.url).toBe("http://a/b?x=1&y=2;z");
    const two = parseCurl("curl http://a/b --next -d x http://c")!;
    expect(two).toMatchObject({ method: "GET", url: "http://a/b", body: "", warnings: [expect.stringContaining("Only the first one")] });
    expect(parseCurl("curl http://a/b -s: http://c")).toMatchObject({ url: "http://a/b", warnings: [expect.stringContaining("Only the first one")] });
  });

  it.each(["-:", "--next", "-", "|", "; x", "-X"])("takes the value of an option as it is, also one that means something elsewhere: %s", (body) => {
    const sent = { ...request, method: "POST", headers: [["X-A", body]] as [string, string][], body };
    expect(parseCurl(toCurl(sent))).toEqual(sent);
  });

  it("sends data as a form when nothing says what it is, as curl does", () => {
    const type = (args: string) => parseCurl(`curl http://a/b ${args}`)!.headers.find(([k]) => /^content-type$/i.test(k))?.[1];
    expect(type("-d grant_type=password -d user=ann")).toBe(FORM[1]);
    expect(type("--data-urlencode 'q=a b'")).toBe(FORM[1]);
    expect(type("-H 'content-type: text/plain' -d x")).toBe("text/plain");
    // A name without a value leaves the header out.
    expect(type("-H 'Content-Type:' -d x=1")).toBeUndefined();
    expect(type("-H 'Content-Type:' --json 1")).toBeUndefined();
    expect(type("-G -d x=1")).toBeUndefined();
    expect(type("-d ''")).toBeUndefined();
    // curl calls this a form too, but hardly anyone means that. Auxin sends JSON as JSON.
    expect(type(`-d ' {"a":1}'`)).toBeUndefined();
    expect(type(`-d '[1]'`)).toBeUndefined();
  });

  it("reads a long run of bytes in $'…', as in a copied upload", () => {
    expect(parseCurl(`curl http://a/b --data-raw $'${String.raw`\xe9`.repeat(200_000)}'`)!.body).toBe("é".repeat(200_000));
  });

  it("reads what Chrome copies for the Windows command line", () => {
    const lines = [
      String.raw`curl ^"http://a/b?q=100^%^25^&f^\[x^\]=1^" ^`,
      String.raw`  -H ^"accept: */*^" ^`,
      String.raw`  --data-raw ^"^{^\^"text^\^":^\^"it's a^\^\nb^\^",^\^"n^\^":1^}^"`,
    ];
    const expected = {
      ...request,
      method: "POST",
      url: "http://a/b?q=100%25&f[x]=1",
      headers: [["accept", "*/*"]],
      body: String.raw`{"text":"it's a\nb","n":1}`,
    };
    expect(parseCurl(lines.join("\n"))).toEqual(expected);
    expect(parseCurl(lines.join("\r\n"))).toEqual(expected);
    // A line break in the text, and quotes without a ^, as older versions wrote them.
    expect(parseCurl('curl "http://a/b" ^\r\n  --data-raw "a^\r\n\r\nb"')).toEqual({ ...request, method: "POST", headers: [FORM], body: "a\nb" });
    expect(parseCurl("curl.exe http://a/b")).toEqual(request);
    // A ^ in a command for bash is only that.
    expect(parseCurl(`curl http://a/b -d '^"x^"'`)!.body).toBe('^"x^"');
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

  it("writes only names that can be read again, whatever a service is called", () => {
    for (const name of ["DEMAND PROFILE", "orders (old)", "Café & Bar", "web/api", "C++ | worker", "#1"]) {
      const { url, service } = templatize({ url: "http://localhost:8003/status?x=1", headers: [] }, { 8003: name }, {});
      expect({ url, service }).toEqual({ url: `{{${name}}}/status?x=1`, service: name });
      const sent = resolve(url, { secrets: {}, vars: {}, serviceUrls: { [name]: "http://localhost:8003" } });
      expect(sent).toEqual({ text: "http://localhost:8003/status?x=1", missing: [], usedSecrets: [] });
    }
    // Braces would end the name too early.
    expect(templatize({ url: "http://localhost:8003/status", headers: [] }, { 8003: "a}}b" }, {})).toMatchObject({
      url: "http://localhost:8003/status",
      service: undefined,
    });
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

  const move = (headers: [string, string][], secrets: Record<string, string> = {}, taken = {}) => templatize({ url: "http://x", headers }, {}, secrets, taken);

  it("moves every header that holds a credential, under a name that says what it is", () => {
    const t = move([
      ["Cookie", "a=1; b=2"],
      ["x-api-key", "key"],
      ["X-Auth-Token", "auth"],
      ["Proxy-Authorization", "Basic cHJveHk="],
      ["Accept", "*/*"],
    ]);
    expect(t.headers).toEqual([
      ["Cookie", "{{cookie}}"],
      ["x-api-key", "{{apiKey}}"],
      ["X-Auth-Token", "{{authToken}}"],
      ["Proxy-Authorization", "Basic {{proxyAuthorization}}"],
      ["Accept", "*/*"],
    ]);
    expect(t.newSecrets).toEqual({ cookie: "a=1; b=2", apiKey: "key", authToken: "auth", proxyAuthorization: "cHJveHk=" });
    expect(t.moved.map((m) => m.header)).toEqual(["Cookie", "x-api-key", "X-Auth-Token", "Proxy-Authorization"]);
  });

  it.each(["ApiKey abc", 'Digest username="ann", response="1f"', "tokenabc", "basic-looking"])("moves an Authorization of any scheme whole: %s", (value) => {
    const t = move([["Authorization", value]]);
    expect(t.headers).toEqual([["Authorization", "{{token}}"]]);
    expect(t.newSecrets).toEqual({ token: value });
  });

  it("gives each value a name of its own, and one value one name", () => {
    const t = move(
      [
        ["Authorization", "Bearer one"],
        ["authorization", "Bearer two"],
        ["X-Auth-Token", "one"],
        ["X-Api-Key", "key"],
      ],
      { token: "old" },
      // A secret would hide a variable or a service of the same name.
      { apiKey: "a variable", token2: "http://localhost:4000" },
    );
    expect(t.newSecrets).toEqual({ token3: "one", token4: "two", apiKey2: "key" });
    expect(t.headers.map(([, v]) => v)).toEqual(["Bearer {{token3}}", "Bearer {{token4}}", "{{token3}}", "{{apiKey2}}"]);
  });

  it("leaves a header alone that has a variable already, or no value", () => {
    const headers: [string, string][] = [
      ["Cookie", "a={{session}}"],
      ["X-Api-Key", ""],
    ];
    expect(move(headers)).toMatchObject({ headers, newSecrets: {}, moved: [] });
  });
});

describe("values in clear", () => {
  const names = (p: Partial<Parameters<typeof valuesInClear>[0]>) => valuesInClear({ url: "http://a/b", headers: [], body: "", ...p });

  it("names what looks like a secret in the URL", () => {
    expect(names({ url: "http://a/token?access_token=abc&q=x&API-KEY=1#id_token=y" })).toEqual(["access_token", "API-KEY", "id_token"]);
    expect(names({ url: "http://ann:pw@a/b" })).toEqual(["password"]);
    expect(names({ url: "{{gw}}/b?token={{token}}&secret=" })).toEqual([]);
  });

  it("names what looks like a secret in a JSON body, at any depth", () => {
    expect(names({ body: '{"user":{"password":"pw"},"keys":[{"private_key":"k"}],"tokens":["a"],"session":{"id":1}}' })).toEqual([
      "password",
      "private_key",
      "tokens",
    ]);
    expect(names({ body: '{"password":"{{pw}}","token":null,"secret":"","use_cookies":true}' })).toEqual([]);
    // How many tokens a model may use is no secret, but a code can be a number.
    expect(names({ body: '{"max_tokens":100,"apiKey":123456}' })).toEqual(["apiKey"]);
  });

  it("names what looks like a secret in a form, and shows nothing of any other text", () => {
    expect(names({ body: "grant_type=password&client_secret=abc&password=a%20b" })).toEqual(["client_secret", "password"]);
    expect(names({ body: "<a><token>abc</token><b c='d'/></a>" })).toEqual([]);
    expect(names({ body: "my token is abc=" })).toEqual([]);
  });

  it("names what looks like a secret in a multipart form, as a browser copies one", () => {
    const part = (head: string, value: string) => `------X\r\nContent-Disposition: form-data; ${head}\r\n\r\n${value}\r\n`;
    const body = [
      part('name="user"', "ann"),
      part('name="password"', "pw"),
      part('name="api_key"\r\nContent-Type: text/plain', "key"),
      part('name="token"', "{{token}}"),
      part('name="secret"', ""),
      part('name="cookies"; filename="cookies.txt"\r\nContent-Type: text/plain', "a"),
    ];
    expect(names({ body: `${body.join("")}------X--\r\n` })).toEqual(["password", "api_key"]);
    // Chrome's copy for the Windows command line has single line breaks.
    expect(names({ body: body.join("").replace(/\r/g, "") })).toEqual(["password", "api_key"]);
  });

  it("names a value that only stands in braces, such as a password", () => {
    expect(names({ headers: [["X-Csrf-Token", "{{S3cr3t!}}"]], body: '{"api key":"{{c2Vj+/x==}}"}' })).toEqual(["X-Csrf-Token", "api key"]);
  });

  it("takes a variable for one, also with a space in its name", () => {
    expect(
      valuesInClear({ url: "http://a/?api_key={{my key}}", headers: [["X-Csrf-Token", "{{csrf token}}"]], body: '{"password":"{{ my password }}"}' }),
    ).toEqual([]);
  });

  it("names a header that isn't moved to the secrets", () => {
    expect(
      names({
        headers: [
          ["X-Csrf-Token", "abc"],
          ["Accept", "token"],
          ["Authorization", "Bearer {{token}}"],
          ["X-Auth-Token", "{{authToken}}"],
        ],
      }),
    ).toEqual(["X-Csrf-Token"]);
    const cookie = (value: string) => names({ headers: [["Cookie", value]] });
    expect(cookie("a={{a}}; b={{b}}")).toEqual([]);
    expect(cookie("{{cookie}}")).toEqual([]);
    expect(cookie("a={{a}}; b=abc")).toEqual(["Cookie"]);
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

  describe("with spaces and signs in their names", () => {
    const named: VarSources = {
      extra: { "order id": "42" },
      secrets: { "my key": "s3cret" },
      vars: { "Straße 1": "Hauptstraße" },
      serviceUrls: { "DEMAND PROFILE": "http://localhost:8003", "orders (old)": "http://localhost:8004" },
    };

    it("resolve like any other", () => {
      const r = resolve("{{DEMAND PROFILE}}/{{ order id }}?k={{my key}}&s={{Straße 1}}&u={{orders (old)}}", named);
      expect(r).toEqual({ text: "http://localhost:8003/42?k=s3cret&s=Hauptstraße&u=http://localhost:8004", missing: [], usedSecrets: ["my key"] });
      expect(resolveHidingSecrets("{{DEMAND PROFILE}}?k={{my key}}", named)).toBe("http://localhost:8003?k={{my key}}");
    });

    it("are missing when nothing has a value for them", () => {
      expect(resolve("{{DEMAND  PROFILE}} {{ job id }}\n{{\n  other\n}}", named).missing).toEqual(["DEMAND  PROFILE", "job id", "other"]);
      expect(resolve("{{हिन्दी}} {{పేరు}} {{Cafe\u0301}}", named).missing).toEqual(["हिन्दी", "పేరు", "Cafe\u0301"]);
    });

    it("leave the text of a template alone that the service gets", () => {
      const template = "{{#if paid}}{{price | usd}}{{/if}} {{> footer}} {{t('hi')}} {{}} {{ }} {{{raw}}} {{a\n";
      expect(resolve(template, { ...named, vars: { raw: "no" } })).toEqual({ text: template.replace("{{raw}}", "no"), missing: [], usedSecrets: [] });
    });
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
