// Runs real Node programs with the helper loaded, the way Auxin loads it. Their SDK here is a stand-in
// with the parts the helper touches; `real_node_sdk_says_when_a_job_begins` in process.rs uses the real one.
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HELPER = fileURLToPath(new URL("./auxin-live.cjs", import.meta.url));
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";

const PARTS = `
const TO_AUXIN = "http://127.0.0.1:" + process.env.AUXIN_LIVE_PORTS.split(",")[0] + "/v1/traces";
class Tracer {
  startSpan(name, more = {}) {
    const id = { traceId: "${TRACE}", spanId: "00f067aa0ba902b" + (Tracer.count = (Tracer.count || 0) + 1), traceFlags: 1 };
    return {
      name, kind: 0, startTime: [1700000000, 500000], attributes: {}, links: [], ended: false,
      resource: { attributes: { "service.name": "jobs" } },
      spanContext: () => id,
      isRecording() { return !this.ended; },
      end() { this.ended = true; },
      _spanProcessor: { _spanProcessors: [exportingTo(TO_AUXIN)] },
      ...more,
    };
  }
}
const exportingTo = (url) => ({ _exporter: { _delegate: { _transport: { _transport: { _parameters: { url } } } } } });
/** What @opentelemetry/api does when an SDK is registered with it. */
function register(provider) {
  const key = Symbol.for("opentelemetry.js.api.1");
  const api = (globalThis[key] = globalThis[key] || { version: "1.9.1" });
  api.trace = {};
  api.trace._delegate = provider;
}
`;
const SDK = `${PARTS} const tracer = new Tracer(); register({ getTracer: () => tracer });`;

let auxin: Server;
let starts: Record<string, unknown>[];
let requests: { url?: string; type?: string; at: number }[];
let answer: boolean;
const sockets = new Set<Socket>();

beforeEach(async () => {
  [starts, requests, answer] = [[], [], true];
  auxin = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => {
      requests.push({ url: req.url, type: req.headers["content-type"], at: performance.now() });
      starts.push(...(JSON.parse(Buffer.concat(parts).toString()) as typeof starts));
      if (answer) res.end("{}");
    });
  });
  auxin.on("connection", (socket) => sockets.add(socket));
  await new Promise<void>((ready) => auxin.listen(0, "127.0.0.1", ready));
});
afterEach(() => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  auxin.close();
});

const port = () => (auxin.address() as AddressInfo).port;

function run(program: string, { ports = String(port()), options = `--require "${HELPER}"` } = {}) {
  return new Promise<{ code: number | null; out: string; err: string; ms: number; pid?: number }>((done) => {
    const began = performance.now();
    const env = { ...process.env, NODE_OPTIONS: options, AUXIN_LIVE_PORTS: ports };
    const child = spawn(process.execPath, ["-e", program], { env });
    let [out, err] = ["", ""];
    child.stdout.on("data", (text) => (out += text));
    child.stderr.on("data", (text) => (err += text));
    child.on("close", (code) => done({ code, out, err, ms: performance.now() - began, pid: child.pid }));
  });
}

const names = () => starts.map((s) => s.name);

describe("the start helper for Node", () => {
  it("tells Auxin which spans are still open, and what they are", async () => {
    const result = await run(`${SDK}
      const span = tracer.startSpan("GET", {
        kind: 1, parentSpanContext: { spanId: "00f067aa0ba902b7" },
        links: [{ context: { traceId: "${TRACE}", spanId: "00f067aa0ba902b8" } }, { context: { traceId: "${"0".repeat(32)}", spanId: "${"0".repeat(16)}" } }],
      });
      span.attributes["http.route"] = "/users";
      span.name = "GET /users"; // The route is known only once a framework has matched it.
      setTimeout(() => span.end(), 300);
    `);
    expect(result).toMatchObject({ code: 0, out: "", err: "" });
    expect(requests).toMatchObject([{ url: "/v1/auxin/start", type: "application/json" }]);
    expect(starts).toEqual([
      {
        traceId: TRACE,
        spanId: "00f067aa0ba902b1",
        parentSpanId: "00f067aa0ba902b7",
        name: "GET /users",
        kind: "server",
        service: "jobs",
        startMs: 1_700_000_000_000.5,
        attributes: [["http.route", "/users"]],
        links: [{ traceId: TRACE, spanId: "00f067aa0ba902b8" }],
        pid: result.pid,
      },
    ]);
  });

  it("reads version 1 of the SDK, also while it is still finding out where it runs", async () => {
    await run(`${SDK}
      const early = { asyncAttributesPending: true, _syncAttributes: { "service.name": "early" }, get attributes() { console.log("read too early"); return {}; } };
      tracer.startSpan("job", { parentSpanId: "00f067aa0ba902b7", resource: early });
      setTimeout(() => {}, 200);
    `).then((r) => expect(r.out).toBe(""));
    expect(starts).toMatchObject([{ parentSpanId: "00f067aa0ba902b7", service: "early" }]);
  });

  it("takes the service's name from version 2 before its other details are known", async () => {
    await run(`${SDK}
      const raw = [["service.name", Promise.resolve("x")], ["service.name", "first"], ["service.name", "unknown_service:node"]];
      tracer.startSpan("job", { resource: { getRawAttributes: () => raw, get attributes() { console.log("read too early"); return {}; } } });
      setTimeout(() => {}, 200);
    `).then((r) => expect(r.out).toBe(""));
    expect(starts).toMatchObject([{ service: "first" }]);
  });

  it("keeps quiet about spans whose end Auxin gets at once, or never", async () => {
    await run(`${SDK}
      const through = (more, url = TO_AUXIN) => ({ _spanProcessor: { _spanProcessors: [{ ...exportingTo(url), ...more }] } });
      const id = tracer.startSpan("x").spanContext();
      tracer.startSpan("over already").end();
      tracer.startSpan("not sampled", { spanContext: () => ({ ...id, traceFlags: 0 }) });
      tracer.startSpan("sent elsewhere", through({}, "http://127.0.0.1:9/v1/traces"));
      tracer.startSpan("sent to a longer port", through({}, TO_AUXIN.replace("/v1", "0/v1")));
      tracer.startSpan("printed", { _spanProcessor: { _spanProcessors: [{ _exporter: {} }] } });
      tracer.startSpan("left out by Langfuse", through({ shouldExportSpan: () => false }));
      tracer.startSpan("hidden by Langfuse", through({ mask: () => "***" }));
      tracer.startSpan("kept by Langfuse", through({ shouldExportSpan: ({ otelSpan }) => otelSpan.name.startsWith("kept") }));
      setTimeout(() => {}, 200);
    `);
    expect(names()).toEqual(["x", "kept by Langfuse"]);
  });

  it("counts Auxin's pass-through to Langfuse as Auxin", async () => {
    const span = `tracer.startSpan("answer", { _spanProcessor: exportingTo("http://127.0.0.1:41000/api/public/otel/v1/traces") });`;
    await run(`${SDK} ${span} setTimeout(() => {}, 200);`, { ports: `${port()},41000` });
    expect(names()).toEqual(["answer"]);
  });

  it("finds an SDK that was there first", async () => {
    // As with NODE_OPTIONS="--require ./tracing.js" on the service: that file is loaded before the helper.
    await run(`${SDK} require(${JSON.stringify(HELPER)}); tracer.startSpan("job"); setTimeout(() => {}, 200);`, { options: "" });
    expect(names()).toEqual(["job"]);
  });

  it("shortens very long texts, and always sends valid JSON", async () => {
    await run(`${SDK}
      tracer.startSpan("prompt", { attributes: { "input.value": "a".repeat(32 * 1024 - 1) + "\\u{1F600}" + "b".repeat(1e6) } });
      // Texts that look like half an emoji in JSON, the last one because of where it is cut.
      tracer.startSpan("path", { attributes: { path: "C:\\\\ud8", tags: ["\\\\ud83d\\\\ude00", "\\u{1F600}"], cut: "a".repeat(32 * 1024 - 4) + "\\\\ud83d" } });
      setTimeout(() => {}, 200);
    `);
    const [[[, prompt]], path] = starts.map((s) => s.attributes as [string, unknown][]);
    expect(prompt).toBe("a".repeat(32 * 1024 - 1) + "\ufffd");
    expect(path).toEqual([
      ["path", "C:\\ud8"],
      ["tags", ["\\ud83d\\ude00", "\u{1F600}"]],
      ["cut", "a".repeat(32 * 1024 - 4) + "\\ud8"],
    ]);
  });

  it("limits what it holds, and what it sends at once", async () => {
    const many = (text: string) =>
      run(`${SDK} for (let i = 0; i < 3000; i++) tracer.startSpan("job", { attributes: { text: ${text} } }); setTimeout(() => {}, 300);`);
    await many(`""`);
    expect(starts).toHaveLength(2048);
    starts = [];
    // 2048 of these are 6 MB. Auxin refuses more than 8 MB, so the helper stops well before that.
    await many(`"x".repeat(3000)`);
    expect(JSON.stringify(starts).length).toBeLessThan(4 * 1024 * 1024);
    expect(starts.length).toBeGreaterThan(1000);
    starts = [];
    // The same number of characters, but three times the size.
    await many(`"\u8a9e".repeat(3000)`);
    expect(Buffer.byteLength(JSON.stringify(starts))).toBeLessThan(4 * 1024 * 1024);
    expect(starts.length).toBeGreaterThan(300);
  });

  it("sends the others when one span can't be read", async () => {
    await run(`${SDK}
      tracer.startSpan("bad", { links: [{}] });
      tracer.startSpan("big", { attributes: { n: 1n } });
      tracer.startSpan("good");
      setTimeout(() => {}, 200);
    `).then((r) => expect(r).toMatchObject({ code: 0, out: "", err: "" }));
    expect(names()).toEqual(["good"]);
  });
});

describe("a program with the helper runs as it would without", () => {
  it("when it has no SDK", async () => {
    expect(await run(`console.log("hi"); console.error("oops"); process.exitCode = 3;`)).toMatchObject({ code: 3, out: "hi\n", err: "oops\n" });
    expect(await run(`console.log(require("http").request.name, Object.keys(globalThis).includes("ports"))`)).toMatchObject({ out: "request false\n" });
    expect(requests).toEqual([]);
  });

  it("when Auxin isn't there", async () => {
    const closed = { ports: String(port()) };
    await new Promise((done) => auxin.close(done));
    const result = await run(
      `${SDK} tracer.startSpan("job"); setTimeout(() => { tracer.startSpan("job"); }, 150); setTimeout(() => console.log("done"), 300);`,
      closed,
    );
    expect(result).toMatchObject({ code: 0, out: "done\n", err: "" });
  });

  it("when Auxin doesn't answer: it ends when its own work does", async () => {
    answer = false;
    const result = await run(`${SDK} tracer.startSpan("job"); setTimeout(() => console.log("done"), 200);`);
    expect(result).toMatchObject({ code: 0, out: "done\n", err: "" });
    expect(names()).toEqual(["job"]);
    // The helper would give up on the answer after 2 s.
    expect(result.ms).toBeLessThan(1800);
  });

  it("when Auxin is slow: it is asked one thing at a time, and given up on after 2 s", async () => {
    answer = false;
    await run(`${SDK} tracer.startSpan("one"); setTimeout(() => tracer.startSpan("two"), 150); setTimeout(() => {}, 2500);`);
    expect(names()).toEqual(["one", "two"]);
    expect(requests[1].at - requests[0].at).toBeGreaterThan(1500);
  });

  it("when it is over at once: it doesn't stay for the helper", async () => {
    expect(await run(`${SDK} tracer.startSpan("job");`)).toMatchObject({ code: 0, out: "", err: "" });
    expect(requests).toEqual([]);
  });

  it("when its SDK isn't what the helper expects", async () => {
    const odd = await run(`${PARTS}
      const span = { isRecording() { throw new Error("odd"); } };
      class Odd { startSpan(name) { if (!name) throw new Error("the SDK's own"); return span; } }
      const odd = new Odd();
      register({ getTracer: () => odd });
      console.log(odd.startSpan("job") === span);
      try { odd.startSpan(); } catch (e) { console.log(e.message); }
      setTimeout(() => {}, 100);
    `);
    expect(odd).toMatchObject({ code: 0, out: "true\nthe SDK's own\n", err: "" });
    for (const provider of ["{ getTracer() { throw new Error('odd'); } }", "{ getTracer: () => ({}) }", "{}"]) {
      expect(await run(`${PARTS} register(${provider}); console.log("startSpan" in {});`)).toMatchObject({ code: 0, out: "false\n", err: "" });
    }
  });
});
