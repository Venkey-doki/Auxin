/**
 * Records what real queue libraries send, for the tests in src/flows: runs the services here against
 * real brokers, has Auxin's own receiver take their spans, and writes each request's spans to
 * src/flows/fixtures/queues/<case>.json.
 *
 *   node fixtures/journey/capture.mjs
 *
 * Needs Docker, uv and Rust. Everything is installed in a temporary folder, listens on free ports and
 * is removed at the end. SQS is a small stand-in for the real one (goaws).
 */
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "../..");
const out = join(root, "src/flows/fixtures/queues");
const run = promisify(execFile);

const children = [];
const containers = [];
let dir;
let cleaned;
const cleanUp = () => (cleaned ??= removeAll());
async function removeAll() {
  for (const { pid } of children) {
    try {
      process.kill(-pid, "SIGKILL"); // With the programs it started.
    } catch {
      // It has ended already.
    }
  }
  if (containers.length) await run("docker", ["rm", "-f", ...containers]);
  if (dir) await rm(dir, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void cleanUp().finally(() => process.exit(1)));

const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

/** Starts a container and gives the port on this machine that leads to its `port`. */
async function container(name, image, port, command = [], host = "") {
  const full = `auxin-lf-journey-${name}`;
  containers.push(full);
  await run("docker", ["run", "-d", "--rm", "--name", full, "-p", `127.0.0.1:${host}:${port}`, image, ...command]);
  const { stdout } = await run("docker", ["port", full, `${port}`]);
  return Number(stdout.trim().split(":").pop());
}

/** Runs a command again until it works. */
async function until(what, attempt, tries = 120) {
  for (let i = 0; ; i++) {
    try {
      return await attempt();
    } catch (e) {
      if (i >= tries) throw new Error(`${what}: ${e.stderr || e.message}`, { cause: e });
      await sleep(500);
    }
  }
}

/** Starts a program that goes on running, once it prints a line that `ready` matches. Gives what matched, and a way to ask it something. */
function start(name, command, args, ready, options) {
  const child = spawn(command, args, { cwd: dir, detached: true, ...options });
  children.push(child);
  const waiting = [];
  return new Promise((done, failed) => {
    let said = "";
    const take = (line) => {
      said += `${line}\n`;
      const match = ready.exec(line);
      if (match) done({ match, ask });
      if (line.startsWith("answer ")) waiting.shift()(line.slice(7));
    };
    const ask = (question) =>
      new Promise((answer) => {
        waiting.push(answer);
        child.stdin.write(`${question}\n`);
      });
    createInterface({ input: child.stdout }).on("line", take);
    createInterface({ input: child.stderr }).on("line", take);
    child.on("error", failed);
    child.on("exit", (code) => failed(new Error(`${name} ended with ${code}:\n${said}`)));
    // The receiver may have to be compiled first.
    setTimeout(() => failed(new Error(`${name} isn't ready:\n${said}`)), name === "receiver" ? 600_000 : 60_000).unref();
  });
}

/** Asks for a case the way Auxin sends a request, and gives its spans, as JSON, once no more arrive. */
async function capture(port, path, ask) {
  const trace = randomBytes(16).toString("hex");
  const res = await fetch(`http://127.0.0.1:${port}/${path}`, { method: "POST", headers: { traceparent: `00-${trace}-${randomBytes(8).toString("hex")}-01` } });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  let spans = "[]";
  for (let quiet = 0; quiet < 12; quiet++) {
    await sleep(250);
    const now = await ask(trace);
    if (now !== spans) quiet = 0;
    spans = now;
  }
  return spans;
}

/** The name of this computer and the folder are in some attributes, and nobody else's business. */
const save = (name, spans) => writeFile(join(out, `${name}.json`), spans.replaceAll(hostname(), "localhost").replaceAll(dir, "/app"));

async function main() {
  dir = await realpath(await mkdtemp(join(tmpdir(), "auxin-journey-")));
  await cp(here, dir, { recursive: true });
  const kafkaPort = await freePort();
  const [redis, rabbit, , sqs, receiver] = await Promise.all([
    container("redis", "redis:7", 6379),
    container("rabbitmq", "rabbitmq:3-management", 5672),
    container(
      "kafka",
      "redpandadata/redpanda:v26.2.4",
      kafkaPort,
      ["redpanda", "start", "--mode=dev-container", "--smp=1", `--kafka-addr=0.0.0.0:${kafkaPort}`, `--advertise-kafka-addr=127.0.0.1:${kafkaPort}`],
      kafkaPort,
    ),
    container("sqs", "admiralpiett/goaws:v0.5.4", 4100),
    start(
      "receiver",
      "cargo",
      ["test", "--manifest-path", join(root, "src-tauri/Cargo.toml"), "--lib", "--", "--ignored", "--nocapture", "receiver_for_captures"],
      /receiver (\d+)/,
    ),
    run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dir }),
    run("uv", ["venv", "--quiet", "--python", "3.13", ".venv"], { cwd: dir }).then(() =>
      run(
        "sh",
        [
          "-c",
          // The second line installs what `opentelemetry-bootstrap -a install` would.
          `uv pip install --quiet --python .venv/bin/python -r requirements.txt
          .venv/bin/opentelemetry-bootstrap -a requirements | uv pip install --quiet --python .venv/bin/python -r -`,
        ],
        { cwd: dir },
      ),
    ),
  ]);
  await until("RabbitMQ", () => run("docker", ["exec", "auxin-lf-journey-rabbitmq", "rabbitmq-diagnostics", "check_port_connectivity"]));
  await until("Kafka", () =>
    run("docker", ["exec", "auxin-lf-journey-kafka", "rpk", "topic", "create", "emails", "emails-batch", "-X", `brokers=127.0.0.1:${kafkaPort}`]),
  );
  const sqsUrl = `http://127.0.0.1:${sqs}`;
  for (const name of ["emails", "emails-continued", "python-emails"])
    await until("SQS", async () => {
      const res = await fetch(sqsUrl, { method: "POST", body: new URLSearchParams({ Action: "CreateQueue", QueueName: name }) });
      if (!res.ok) throw new Error(await res.text());
    });

  const redisUrl = `redis://127.0.0.1:${redis}`;
  const amqpUrl = `amqp://guest:guest@127.0.0.1:${rabbit}`;
  // What Auxin gives a service it starts, and what the services here need.
  const env = (name, more) => ({
    env: {
      ...process.env,
      PATH: `${join(dir, ".venv/bin")}:${process.env.PATH}`,
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${receiver.match[1]}`,
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
      OTEL_SERVICE_NAME: name,
      OTEL_BSP_SCHEDULE_DELAY: "200",
      OTEL_METRICS_EXPORTER: "none",
      OTEL_LOGS_EXPORTER: "none",
      // The other detectors ask the network whether this is a cloud's machine, which takes seconds.
      OTEL_NODE_RESOURCE_DETECTORS: "env,host,os,process",
      // It takes over Python's logs, and the lines in which Flask and Celery say that they are ready get lost.
      OTEL_PYTHON_DISABLED_INSTRUMENTATIONS: "logging",
      REDIS_URL: redisUrl,
      AMQP_URL: amqpUrl,
      KAFKA_BROKER: `127.0.0.1:${kafkaPort}`,
      SQS_URL: `${sqsUrl}/000000000000`,
      CELERY_BROKER: `${redisUrl}/1`,
      AWS_ENDPOINT_URL: sqsUrl,
      AWS_REGION: "us-east-1",
      AWS_DEFAULT_REGION: "us-east-1",
      AWS_ACCESS_KEY_ID: "test",
      AWS_SECRET_ACCESS_KEY: "test",
      ...more,
    },
  });
  const node = (name, more) =>
    start(name, "node", ["--require", "@opentelemetry/auto-instrumentations-node/register", `${name}.js`], /^ready/, env(name, more));
  const python = (name, args, ready, more) => start(name, "opentelemetry-instrument", args, ready, env(name, more));
  const celery = ["celery", "-A", "app", "worker", "--concurrency=1", "--loglevel=info"];
  const flask = (port, more) => python("api", ["flask", "--app", "app", "run", "--port", `${port}`], /Running on/, more);
  const rabbitBroker = { CELERY_BROKER: amqpUrl };
  const botocoreOnly = { OTEL_PYTHON_DISABLED_INSTRUMENTATIONS: "logging,boto3" };
  const [nodePort, pyPort, pyRabbitPort, pyBotocorePort] = await Promise.all([freePort(), freePort(), freePort(), freePort()]);
  await Promise.all([
    node("worker"),
    node("mailer"),
    node("api", { PORT: `${nodePort}` }),
    python("worker", ["python", "-c", "import app; app.read_list()"], /^ready/),
    python("worker", ["python", "-c", "import app; app.read_sqs()"], /^ready/),
    python("worker", celery, /ready\.$/),
    python("worker", celery, /ready\.$/, rabbitBroker),
    flask(pyPort),
    flask(pyRabbitPort, rabbitBroker),
    flask(pyBotocorePort, botocoreOnly),
  ]);

  const nodeCases = [
    "redis-list",
    "redis-list-continued",
    "redis-list-chain",
    "redis-list-node-redis",
    "rabbitmq",
    "rabbitmq-retried",
    "rabbitmq-dead-letter",
    "kafka",
    "kafka-batch",
    "sqs",
    "sqs-continued",
  ];
  const bullmqCases = ["bullmq", "bullmq-otel", "bullmq-otel-queue-only", "bullmq-otel-retried", "bullmq-otel-failed"];
  const cases = [
    ...[...nodeCases, ...bullmqCases].map((path) => [path, nodePort, path]),
    ...["redis-list", "redis-list-continued", "sqs"].map((path) => [`python-${path}`, pyPort, path]),
    ["python-sqs-botocore-only", pyBotocorePort, "sqs"],
    ["celery-redis", pyPort, "celery"],
    ...["celery-retried", "celery-failed", "celery-handed-on"].map((path) => [path, pyPort, path]),
    ["celery-rabbitmq", pyRabbitPort, "celery"],
  ];
  await mkdir(out, { recursive: true });
  // Each has a trace of its own, so they can run side by side.
  await Promise.all(
    cases.map(async ([name, port, path]) => {
      const spans = await capture(port, path, receiver.ask);
      await save(name, spans);
      console.log(
        `${name}: ${JSON.parse(spans)
          .map((s) => `${s.service} ${s.name}`)
          .join(", ")}`,
      );
    }),
  );
  // The workers that took the items from the lists, which some libraries tell in a trace of its own.
  const pops = JSON.parse(await receiver.ask("recent")).filter((t) => /POP$/i.test(t.rootName));
  const readers = await Promise.all(pops.map((t) => receiver.ask(t.traceId)));
  await save("list-readers", JSON.stringify(readers.flatMap((spans) => JSON.parse(spans))));
  await run("npx", ["prettier", "--write", out], { cwd: root });
}

let code = 0;
await main().catch((e) => {
  console.error(e);
  code = 1;
});
await cleanUp();
process.exit(code);
