// Runs real Python programs with the helper on their path, the way Auxin puts it there. Their SDK here is a
// stand-in with the parts the helper touches; `real_python_sdk_says_when_a_job_begins` in process.rs uses the
// real one. PYTHON names another Python to run them with.
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SOURCE = fileURLToPath(new URL("./sitecustomize.py", import.meta.url));
const PYTHON = process.env.PYTHON || "python3";
/** It has no fork and no SIGPIPE, and rarely a `python3`. */
const WINDOWS = process.platform === "win32";
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";

const SDK = `
import os
from types import SimpleNamespace as Some

TO_AUXIN = "http://127.0.0.1:%s/v1/traces" % os.environ.get("AUXIN_LIVE_PORTS", "").split(",")[0]

def through(url=TO_AUXIN, exporter={}, **more):
    return Some(_span_processors=(Some(span_exporter=Some(**dict(dict(_endpoint=url), **exporter)), **more),))

class Span(Some):
    def is_recording(self):
        return self.end_time is None
    def get_span_context(self):
        return self.context
    def end(self):
        self.end_time = 1

class Tracer:
    count = 0
    def start_span(self, name, **more):
        Tracer.count += 1
        context = Some(trace_id=0x${TRACE}, span_id=0x00F067AA0BA902B0 + Tracer.count, trace_flags=1, is_valid=True)
        usual = dict(
            name=name, kind=Some(name="INTERNAL"), context=context, parent=None, start_time=1700000000000500000, end_time=None,
            attributes={}, links=(), resource=Some(attributes={"service.name": "jobs"}), instrumentation_scope=Some(name="app"),
            _span_processor=through(),
        )
        return Span(**dict(usual, **more))
`;
/** What opentelemetry-instrument does: put its folder first on the path, become the program, and start an SDK there. */
const LAUNCHER = `
import sys
from os import environ, execl, pathsep
from os.path import dirname

def run():
    environ["PYTHONPATH"] = dirname(__file__) + pathsep + environ["PYTHONPATH"]
    execl(sys.executable, sys.executable, *sys.argv[1:])

def initialize():
    own = dirname(__file__) + pathsep
    environ["PYTHONPATH"] = environ["PYTHONPATH"].replace(own, "")
    import opentelemetry.sdk.trace
    environ["PYTHONPATH"] = own + environ["PYTHONPATH"]
`;
const START = `import os, time
from opentelemetry.sdk.trace import *
tracer = Tracer()
`;

let dir: string;
/** Where the helper is, in a folder like the one Auxin uses, and the stand-in SDK. */
let helper: string;
let sdk: string;

function file(path: string, text = "") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "auxin-python-")));
  helper = join(dir, "Application Support", "python");
  sdk = join(dir, "sdk");
  mkdirSync(helper, { recursive: true });
  copyFileSync(SOURCE, join(helper, "sitecustomize.py"));
  file(join(sdk, "opentelemetry/sdk/trace/__init__.py"), SDK);
  file(join(sdk, "opentelemetry/instrumentation/auto_instrumentation/__init__.py"), LAUNCHER);
  file(
    join(sdk, "opentelemetry/instrumentation/auto_instrumentation/sitecustomize.py"),
    "from opentelemetry.instrumentation.auto_instrumentation import initialize\ninitialize()\n",
  );
});
afterAll(() => rmSync(dir, { recursive: true }));

let auxin: Server;
let starts: Record<string, unknown>[];
let requests: { url?: string; type?: string; size: number; at: number }[];
let answer: boolean;
const sockets = new Set<Socket>();

beforeEach(async () => {
  [starts, requests, answer] = [[], [], true];
  auxin = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      requests.push({ url: req.url, type: req.headers["content-type"], size: body.length, at: performance.now() });
      starts.push(...(JSON.parse(body.toString()) as typeof starts));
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

function run(program: string, { ports = String(port()), path = [helper, sdk], options = [] as string[] } = {}) {
  return new Promise<{ code: number | null; out: string; err: string; ms: number; pid?: number }>((done) => {
    const began = performance.now();
    const env = { ...process.env, PYTHONPATH: path.join(delimiter), AUXIN_LIVE_PORTS: ports };
    const child = spawn(PYTHON, [...options, "-c", program], { env });
    let [out, err] = ["", ""];
    child.stdout.on("data", (text) => (out += text));
    child.stderr.on("data", (text) => (err += text));
    child.on("close", (code) => done({ code, out, err, ms: performance.now() - began, pid: child.pid }));
  });
}

const names = () => starts.map((s) => s.name);

describe.skipIf(WINDOWS)("the start helper for Python", () => {
  it("tells Auxin which spans are still open, and what they are", async () => {
    const result = await run(`${START}
context = lambda span_id: Some(trace_id=0x${TRACE}, span_id=span_id, is_valid=span_id != 0)
span = tracer.start_span("GET", kind=Some(name="SERVER"), parent=context(0xB7), links=[Some(context=context(0xB8)), Some(context=context(0))])
span.attributes["http.route"] = "/users"
span.attributes["tags"] = ("a", 1, {"b": None})
span.name = "GET /users"  # The route is known only once a framework has matched it.
time.sleep(0.3)
span.end()
time.sleep(0.1)`);
    expect(result).toMatchObject({ code: 0, out: "", err: "" });
    expect(requests).toMatchObject([{ url: "/v1/auxin/start", type: "application/json" }]);
    expect(starts).toEqual([
      {
        traceId: TRACE,
        spanId: "00f067aa0ba902b1",
        parentSpanId: "00000000000000b7",
        name: "GET /users",
        kind: "server",
        service: "jobs",
        startMs: 1_700_000_000_000.5,
        attributes: [
          ["http.route", "/users"],
          ["tags", ["a", 1, { b: null }]],
        ],
        links: [{ traceId: TRACE, spanId: "00000000000000b8" }],
        pid: result.pid,
      },
    ]);
  });

  it("keeps quiet about spans whose end Auxin gets at once, or never", async () => {
    await run(`${START}
def start(name, *args, **kwargs):
    tracer.start_span(name, _span_processor=through(*args, **kwargs))
quick = tracer.start_span("over soon"); time.sleep(0.005); quick.end()
span = tracer.start_span("x")
tracer.start_span("over already").end()
tracer.start_span("not sampled", context=Some(**dict(vars(span.context), trace_flags=2)))
start("sent elsewhere", "http://127.0.0.1:9/v1/traces")
start("sent to a longer port", TO_AUXIN.replace("/v1", "0/v1"))
start("sent by gRPC", "localhost:4317")
tracer.start_span("printed", _span_processor=Some(_span_processors=(Some(span_exporter=Some()), Some())))
start("left out by Langfuse", _should_export_span=lambda span: False)
start("blocked in Langfuse", blocked_instrumentation_scopes=["app"])
start("hidden by Langfuse", None, dict(_exporter=Some(_endpoint=TO_AUXIN), _mask_otel_spans=lambda spans: None))
start("kept by Langfuse", None, dict(_exporter=Some(_endpoint=TO_AUXIN), _mask_otel_spans=None),
      _should_export_span=lambda span: span.name.startswith("kept"), blocked_instrumentation_scopes=["other"])
time.sleep(0.2)`);
    expect(names()).toEqual(["x", "kept by Langfuse"]);
  });

  it("counts Auxin's pass-through to Langfuse as Auxin", async () => {
    // Also with a processor that isn't one of several.
    const span = `tracer.start_span("answer", _span_processor=through("http://localhost:41000/api/public/otel/v1/traces")._span_processors[0])`;
    await run(`${START}${span}\ntime.sleep(0.2)`, { ports: `${port()},41000` });
    expect(names()).toEqual(["answer"]);
  });

  it("finds an SDK that was there first", async () => {
    // As when a .pth file of the service loads it, which Python does before anything else.
    await run(
      `import sys; import opentelemetry.sdk.trace
sys.path.insert(0, ${JSON.stringify(helper)})
sys.modules.pop("sitecustomize", None)
import sitecustomize
${START}tracer.start_span("job"); time.sleep(0.2)`,
      { path: [sdk] },
    );
    expect(names()).toEqual(["job"]);
  });

  it.each(["before", "after"])("reports a span once when others watch for the SDK too, asked %s the helper", async (order) => {
    // wrapt's import hooks, which many tools use, find a module by asking everyone again.
    const result = await run(`import sys, importlib.util
class Other:
    busy = False
    def find_spec(self, name, path=None, target=None):
        if self.busy or name != "opentelemetry.sdk.trace": return None
        self.busy = True
        spec = importlib.util.find_spec(name)
        class Loader:
            create_module = spec.loader.create_module
            exec_module = spec.loader.exec_module
        spec.loader = Loader()
        return spec
class Old:  # From before Python 3.4, as six had until 2021.
    find_module = lambda *args: None
assert importlib.util.find_spec("opentelemetry.sdk.trace")  # Asking whether it is there isn't loading it.
sys.meta_path.insert(${order === "before" ? 0 : 1}, Other())
sys.meta_path.insert(1, Old())
${START}tracer.start_span("job"); time.sleep(0.2)`);
    expect(result).toMatchObject({ code: 0, out: "", err: "" });
    expect(names()).toEqual(["job"]);
  });

  it("reports from a forked process too, and before the fork what has begun by then", async () => {
    // As gunicorn and Celery run their workers. New Pythons warn about a fork when there is another thread, so
    // the helper's own has to be gone by then.
    const result = await run(`${START}
def fork(name):
    tracer.start_span(name + " parent")
    if os.fork() == 0:
        tracer.start_span(name + " child"); time.sleep(0.2)
        os._exit(0)
    print(os.wait()[0])
fork("first")
time.sleep(0.2)
fork("second")
tracer.start_span("after"); time.sleep(0.2)`);
    expect(result).toMatchObject({ code: 0, err: "" });
    // Each once and with its own process: a worker can crash while the others go on.
    const [first, second] = result.out.split("\n").map(Number);
    expect(starts.map((s) => [s.name, s.pid])).toEqual([
      ["first parent", result.pid],
      ["first child", first],
      ["second parent", result.pid],
      ["second child", second],
      ["after", result.pid],
    ]);
  });

  it("reports from a forked process while another thread keeps starting spans", async () => {
    await run(`${START}import threading
def work():
    while True: tracer.start_span("quick").end(); time.sleep(0.0001)
threading.Thread(target=work, daemon=True).start()
for i in range(5):
    time.sleep(0.1)
    if os.fork() == 0:
        tracer.start_span("child"); time.sleep(0.3)
        os._exit(0)
for i in range(5): os.wait()`);
    // On a busy machine, a quick one can be open for long enough to be reported.
    expect(names().filter((name) => name !== "quick")).toEqual(Array(5).fill("child"));
  });

  it("shortens very long texts, and always sends valid JSON", async () => {
    await run(`${START}
tracer.start_span("prompt", attributes={"input": "a" * (32 * 1024 - 1) + "\\U0001F600" + "b" * 10**6, "parts": ["b" * 10**6, {"c": "c" * 10**6}], "file": "half \\ud83d", "raw": b"x"})
time.sleep(0.2)`);
    const values = Object.fromEntries(starts[0].attributes as [string, unknown][]);
    expect(values.input).toBe("a".repeat(32 * 1024 - 1) + "\u{1F600}");
    expect(values.parts).toEqual(["b".repeat(32 * 1024), { c: "c".repeat(32 * 1024) }]);
    expect(values).toMatchObject({ file: "half ?", raw: "b'x'" });
  });

  it("limits what it holds", async () => {
    // It waits 2 s for an answer to the first one, while the others begin.
    answer = false;
    await run(`${START}tracer.start_span("first"); time.sleep(0.2)\nfor i in range(3000): tracer.start_span("job")\ntime.sleep(2.5)`);
    expect(starts).toHaveLength(1 + 2048);
  });

  it("limits what it sends at once", async () => {
    // These are 6 MB. Auxin refuses more than 8 MB, so the helper stops well before that.
    await run(`${START}for i in range(2000): tracer.start_span("job", attributes={"text": "x" * 3000})\ntime.sleep(0.5)`);
    expect(Math.max(...requests.map((r) => r.size))).toBeLessThan(4 * 1024 * 1024);
    expect(starts.length).toBeGreaterThan(1000);
  });

  it("lets go of a span once it has looked at it", async () => {
    const result = await run(`import weakref
${START}
span = tracer.start_span("job"); seen = weakref.ref(span)
span.end(); del span; time.sleep(0.2); print(seen())`);
    expect(result).toMatchObject({ out: "None\n", err: "" });
  });

  it("sends the others when one span can't be read", async () => {
    const result = await run(`${START}
tracer.start_span("bad", links=[Some()])
tracer.start_span("not a number", attributes={"n": float("nan")})
tracer.start_span(5)
tracer.start_span("good")
time.sleep(0.2)`);
    expect(result).toMatchObject({ code: 0, out: "", err: "" });
    expect(names()).toEqual(["5", "good"]);
  });
});

describe.skipIf(WINDOWS)("a program started by opentelemetry-instrument", () => {
  const launch = (program: string, path?: string[]) =>
    run(
      `import sys; sys.argv = ["opentelemetry-instrument", "-c", ${JSON.stringify(program)}]
from opentelemetry.instrumentation.auto_instrumentation import run; run()`,
      { path },
    );

  it("has the helper, although its launcher puts itself first", async () => {
    expect(await launch(`${START}tracer.start_span("job"); time.sleep(0.2)`)).toMatchObject({ code: 0, out: "", err: "" });
    expect(names()).toEqual(["job"]);
  });

  it("has it in the programs it starts, as with uvicorn --reload", async () => {
    const child = `import sys; print("opentelemetry.sdk.trace" in sys.modules)\n${START}tracer.start_span("job"); time.sleep(0.2)`;
    const result = await launch(`import subprocess, sys; subprocess.run([sys.executable, "-c", ${JSON.stringify(child)}])`);
    // The launcher's own part, which starts the SDK, still ran there.
    expect(result).toMatchObject({ code: 0, out: "True\n", err: "" });
    expect(names()).toEqual(["job"]);
  });
});

describe.skipIf(WINDOWS)("a program with the helper runs as it would without", () => {
  /** What a program does with the helper and without it, in turn. */
  const both = async (program: string, path: string[], options?: string[]) => [
    await run(program, { path: [helper, ...path], options }),
    await run(program, { path, options }),
  ];

  it("when it has no SDK", async () => {
    const program = `import sys; print("hi"); sys.stderr.write("oops\\n"); sys.exit(3)`;
    expect(await run(program, { path: [helper] })).toMatchObject({ code: 3, out: "hi\n", err: "oops\n" });
    expect(requests).toEqual([]);
  });

  it("with the same path, and the same modules but for the helper's", async () => {
    const own = join(dir, "own");
    file(join(own, "mine.py"));
    const program = `import sys, mine; print(sys.path); print(sorted(set(sys.modules) - {"sitecustomize"}))`;
    const [helped, plain] = await both(program, [own, ""]);
    expect(plain).toMatchObject({ code: 0, err: "" });
    expect(helped).toMatchObject({ code: 0, out: plain.out, err: "" });
  });

  it("when there is no other sitecustomize", async () => {
    // Homebrew's and Ubuntu's Pythons come with one, so this looks nowhere else.
    const program = `import os, sys; sys.path[:] = [${JSON.stringify(helper)}]; import sitecustomize; print(sys.path)`;
    expect(await run(program, { path: [], options: ["-S"] })).toMatchObject({ code: 0, out: "[]\n", err: "" });
  });

  it("with a sitecustomize of its own, also one that fails", async () => {
    const print = `import os, sys; print(sys.modules["sitecustomize"].__file__, sys.greeting, os.environ.get("PYTHONPATH"))`;
    for (const [name, text] of Object.entries({
      // Programs that this one starts are to have no path, so not the helper either.
      works: "import os, sys; sys.greeting = 'hello'; del os.environ['PYTHONPATH']",
      "lacks a module": "import not_there",
      breaks: "raise ValueError('its own')",
    })) {
      const own = join(dir, name);
      file(join(own, "sitecustomize.py"), text);
      const [helped, plain] = await both(name === "works" ? print : "print('up')", [own]);
      expect(helped).toMatchObject({ code: 0, out: plain.out, err: plain.err });
      expect(plain.out).toContain(name === "works" ? "hello" : "up");
      if (name !== "works") expect(plain.err).toContain("sitecustomize");
    }
  });

  it("when it doesn't want a path, as with python -I", async () => {
    const [helped, plain] = await both(`import sys; print(sys.path, "sitecustomize" in sys.modules)`, [], ["-I"]);
    expect(helped).toMatchObject({ code: 0, out: plain.out, err: "" });
  });

  it("when its Python is an old one", async () => {
    // A file Python can't read makes it print an error at every start.
    const check = `import ast, sys; ast.parse(open(sys.argv[1], encoding="ascii").read(), feature_version=(3, 4))`;
    const program = `import sys; sys.argv.append(${JSON.stringify(SOURCE)}); ${check}`;
    expect(await run(program, { path: [] })).toMatchObject({ code: 0, err: "" });
    expect(readFileSync(SOURCE, "utf8")).not.toMatch(/\bnonlocal\b|\byield from\b/);
  });

  it("when Auxin isn't there", async () => {
    const closed = { ports: String(port()) };
    await new Promise((done) => auxin.close(done));
    const result = await run(`${START}tracer.start_span("job"); time.sleep(0.15); tracer.start_span("job"); time.sleep(0.15); print("done")`, closed);
    expect(result).toMatchObject({ code: 0, out: "done\n", err: "" });
  });

  it("when Auxin hangs up on it, although that would end the program if it had written to it itself", async () => {
    const rude = createTcpServer((socket) => socket.on("error", () => undefined).once("data", () => socket.destroy()));
    await new Promise<void>((ready) => rude.listen(0, "127.0.0.1", ready));
    const program = `import signal; signal.signal(signal.SIGPIPE, signal.SIG_DFL)
${START}
for i in range(10):
    for j in range(100): tracer.start_span("job", attributes={"text": "x" * 30000})
    time.sleep(0.07)
print("done")`;
    const result = await run(program, { ports: String((rude.address() as AddressInfo).port) });
    rude.close();
    expect(result).toMatchObject({ code: 0, out: "done\n", err: "" });
  });

  it("when Auxin doesn't answer: it ends when its own work does", async () => {
    answer = false;
    const result = await run(`${START}tracer.start_span("job"); time.sleep(0.2); print("done")`);
    expect(result).toMatchObject({ code: 0, out: "done\n", err: "" });
    expect(names()).toEqual(["job"]);
    // The helper would give up on the answer after 2 s.
    expect(result.ms).toBeLessThan(1800);
  });

  it("when Auxin is slow: it is asked one thing at a time, and given up on after 2 s", async () => {
    answer = false;
    await run(`${START}tracer.start_span("one"); time.sleep(0.15); tracer.start_span("two"); time.sleep(2.5)`);
    expect(names()).toEqual(["one", "two"]);
    expect(requests[1].at - requests[0].at).toBeGreaterThan(1500);
  });

  it("when it forks while Auxin doesn't answer: that isn't held up for long", async () => {
    answer = false;
    const result = await run(`${START}tracer.start_span("job"); time.sleep(0.2)
began = time.time()
if os.fork() == 0: os._exit(0)
os.wait(); print(time.time() - began < 1)`);
    expect(result).toMatchObject({ code: 0, out: "True\n" });
  });

  it("when it is over at once: it doesn't stay for the helper", async () => {
    expect(await run(`${START}tracer.start_span("job")`)).toMatchObject({ code: 0, out: "", err: "" });
    expect(requests).toEqual([]);
  });

  it("when its SDK isn't what the helper expects", async () => {
    const odd = join(dir, "odd");
    file(join(odd, "opentelemetry/sdk/trace/__init__.py"), "class Tracer: pass");
    expect(await run("import opentelemetry.sdk.trace; print('up')", { path: [helper, odd] })).toMatchObject({ code: 0, out: "up\n", err: "" });
    file(
      join(odd, "opentelemetry/sdk/trace/__init__.py"),
      "class Tracer:\n  def start_span(self, name):\n    'Its own help.'\n    if not name: raise ValueError('its own')\n    return name",
    );
    const program = `from opentelemetry.sdk.trace import Tracer
print(Tracer().start_span("job"), Tracer.start_span.__doc__)
try: Tracer().start_span("")
except ValueError as error: print(error)`;
    expect(await run(program, { path: [helper, odd] })).toMatchObject({ code: 0, out: "job Its own help.\nits own\n", err: "" });
  });
});
