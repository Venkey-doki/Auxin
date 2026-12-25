// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { HttpRequest, HttpResponse, Span } from "../lib/api";

const http = vi.hoisted(() => ({
  handler: (_r: HttpRequest): Promise<HttpResponse> => Promise.reject("unset"),
  sent: [] as HttpRequest[],
  writes: [] as [string, string][],
  disk: [] as [string, string][],
  filesChanged: null as null | ((root: string) => void),
}));

vi.mock("../lib/api", () => ({
  api: {
    httpSend: vi.fn((req: HttpRequest) => {
      http.sent.push(req);
      return http.handler(req);
    }),
    httpCancel: vi.fn(async () => true),
    httpDropJar: vi.fn(async () => undefined),
    auxinWrite: vi.fn(async (_root: string, path: string, text: string) => void http.writes.push([path, text])),
    auxinListDir: vi.fn(async () => []),
    auxinDelete: vi.fn(async () => undefined),
    auxinRead: vi.fn(async () => "{}"),
    auxinList: vi.fn(async () => http.disk.map(([path, text]) => ({ path, text }))),
    auxinWatch: vi.fn(async () => undefined),
    onFilesChanged: vi.fn(async (cb: (root: string) => void) => {
      http.filesChanged = cb;
      return () => undefined;
    }),
    sampleConnections: vi.fn(async () => []),
    discoverTopology: vi.fn(async () => ({ nodes: [], edges: [] })),
    saveConfig: vi.fn(async () => undefined),
  },
}));

import { api } from "../lib/api";
import { edgeKey, emptyTopology, mergeTopology } from "../map/model";
import { editTopology, knownNodes, loadTopology, useMap } from "../map/store";
import { appendLogs } from "../state/logs";
import { selectServices, useStore } from "../state/store";
import aiSdk6 from "./fixtures/ai/ai-sdk-6.json";
import aiSdk7 from "./fixtures/ai/ai-sdk-7.json";
import langfuse from "./fixtures/ai/langfuse-5.json";
import {
  blankBlock,
  blankStep,
  isStep,
  newFlow,
  parseEnv,
  serializeFlow,
  type FlowDoc,
  type FlowItem,
  type FlowStep,
  type IfBlock,
  type ParallelBlock,
} from "./model";
import { cancelRun, cancelStep, replayRun, runFlow, sendStep, type RunRecord } from "./runner";
import flowSchema from "./flow-2.schema.json";
import { activeEnvName, createFlow, rk, saveEnv, saveEnvIn, sliceOf, syncWorkspace, updateFlow, useFlows, writeTo } from "./store";

const ROOT = "/w";
const res = (status: number, body: unknown, extra: Partial<HttpResponse> = {}): HttpResponse => {
  const text = JSON.stringify(body);
  return {
    status,
    statusText: "",
    headers: [["content-type", "application/json"]],
    contentType: "application/json",
    bodyText: text,
    bodyBase64: null,
    size: text.length,
    truncated: false,
    fullBodyPath: null,
    firstByteMs: 5,
    totalMs: 12,
    ...extra,
  };
};
const step = (p: Partial<FlowStep>): FlowStep => ({ ...blankStep(1), ...p });

function setup(steps: FlowItem[], opts: Partial<FlowDoc> = {}) {
  const doc: FlowDoc = { ...newFlow("flows/e2e.flow.json", "E2E"), graceMs: 0, steps, ...opts };
  useStore.setState({
    config: { version: 1, activeWorkspaceId: "w", workspaces: [{ id: "w", root: ROOT, name: "w", overrides: {}, manual: [], hidden: [], groups: [] }] },
    detected: [
      {
        id: `${ROOT}/gw`,
        name: "gw",
        path: `${ROOT}/gw`,
        kind: "node",
        framework: null,
        suggestions: [],
        defaultCommand: "x",
        venv: null,
        portHint: 4000,
        otel: true,
      },
      {
        id: `${ROOT}/model`,
        name: "model",
        path: `${ROOT}/model`,
        kind: "python",
        framework: null,
        suggestions: [],
        defaultCommand: "x",
        venv: null,
        portHint: 8000,
        otel: true,
      },
    ],
    runtime: { [`${ROOT}/gw`]: { status: "running", pid: 1 }, [`${ROOT}/model`]: { status: "running", pid: 2 } },
  });
  useFlows.setState({
    root: ROOT,
    loaded: true,
    flows: { [doc.path]: doc },
    envs: { local: { ...parseEnv("local"), vars: { region: "EU" }, secrets: { token: "s3cret-token" } } },
    responses: {},
    runs: {},
    extracted: {},
    invalid: {},
    broken: {},
  });
  return doc;
}

const out = (id: string) => useFlows.getState().responses[rk("flows/e2e.flow.json", id)];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  // The map shows the workspace the runs belong to, as after the workspace loads.
  useMap.setState({ root: ROOT, observed: [], broken: null });
  http.sent = [];
  http.writes = [];
  http.disk = [];
});

describe("runFlow", () => {
  it("chains extracted values, polls until done, checks, and records history", async () => {
    let polls = 0;
    http.handler = async (r) => {
      if (r.method === "POST") return res(202, { jobId: "8f2c1e" });
      if (r.url.endsWith("/jobs/8f2c1e")) return res(200, { status: ++polls >= 3 ? "done" : "running" });
      return res(200, { items: new Array(24).fill(1) });
    };
    const doc = setup([
      step({
        id: "a",
        method: "POST",
        url: "{{gw}}/jobs",
        headers: [{ key: "Authorization", value: "Bearer {{token}}" }],
        body: { kind: "json", text: '{"region":"{{region}}"}', form: [], file: "" },
        extract: [{ key: "jobId", value: "body.jobId" }],
        checks: [{ left: "status", op: "==", right: "202" }],
      }),
      step({ id: "b", url: "{{model}}/jobs/{{jobId}}", poll: { until: [{ left: "body.status", op: "==", right: '"done"' }], everyMs: 10, maxTries: 5 } }),
      step({ id: "c", url: "{{gw}}/results/{{jobId}}", checks: [{ left: "body.items", op: "length ==", right: "24" }] }),
    ]);
    await runFlow(doc.path);

    expect(useFlows.getState().runs[doc.path].status).toBe("passed");
    expect(http.sent[0]).toMatchObject({ method: "POST", url: "http://localhost:4000/jobs", body: { kind: "text", value: '{"region":"EU"}' } });
    expect(http.sent[1].url).toBe("http://localhost:8000/jobs/8f2c1e");
    expect(out("b").tries).toBe(3);
    expect(http.sent.filter((r) => r.url.endsWith("/jobs/8f2c1e"))).toHaveLength(3);
    expect(out("c").state).toBe("passed");
    // Trace headers and a shared cookie jar for the run.
    const h = Object.fromEntries(http.sent[0].headers);
    expect(h["X-Request-ID"]).toMatch(/^aux-[0-9a-f]{8}$/);
    expect(h.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(new Set(http.sent.map((r) => r.cookieJar)).size).toBe(1);
    // Secrets go out for real but are masked in what the UI shows.
    expect(h.Authorization).toBe("Bearer s3cret-token");
    expect(out("a").headers.find(([k]) => k === "Authorization")?.[1]).toBe("Bearer ••••••");
    // History: one record, values not stored (only extracted names).
    const hist = http.writes.find(([p]) => p.startsWith("runs/e2e/"));
    expect(hist).toBeTruthy();
    const rec = JSON.parse(hist![1]);
    expect(rec.status).toBe("passed");
    expect(rec.steps[0].extracted).toEqual(["jobId"]);
    expect(hist![1]).not.toContain("s3cret-token");
  });

  it("stops at the first failing check and skips the rest", async () => {
    http.handler = async () => res(500, { error: "boom" });
    const doc = setup([step({ id: "a", url: "{{gw}}/x" }), step({ id: "b", url: "{{gw}}/y" })]);
    await runFlow(doc.path);
    expect(out("a")).toMatchObject({ state: "failed", checks: [{ label: "status < 400", ok: false, got: "500" }] });
    expect(out("b").state).toBe("skipped");
    expect(useFlows.getState().runs[doc.path].status).toBe("failed");
    expect(http.sent).toHaveLength(1);
  });

  it("fails a poll that never meets its condition, saying how many tries", async () => {
    http.handler = async () => res(200, { status: "running" });
    const doc = setup([
      step({ id: "a", url: "{{gw}}/jobs/1", poll: { until: [{ left: "body.status", op: "==", right: '"done"' }], everyMs: 5, maxTries: 3 } }),
    ]);
    await runFlow(doc.path);
    expect(http.sent).toHaveLength(3);
    expect(out("a").state).toBe("failed");
    expect(out("a").checks[0]).toMatchObject({ ok: false, got: expect.stringContaining("not met after 3 tries") });
  });

  it("fails when an extract path is missing, so later requests don't run with a hole", async () => {
    http.handler = async () => res(200, { other: 1 });
    const doc = setup([step({ id: "a", url: "{{gw}}/a", extract: [{ key: "jobId", value: "body.jobId" }] }), step({ id: "b", url: "{{gw}}/b/{{jobId}}" })]);
    await runFlow(doc.path);
    expect(out("a").checks[out("a").checks.length - 1]).toMatchObject({ label: "extract jobId", ok: false });
    expect(out("b").state).toBe("skipped");
  });

  it("explains a connection refusal and remembers the port", async () => {
    http.handler = async () => Promise.reject("Couldn't connect to localhost:4000. Is the service running?");
    const doc = setup([step({ id: "a", url: "{{gw}}/a" })]);
    await runFlow(doc.path);
    expect(out("a")).toMatchObject({ state: "error", refusedPort: 4000 });
  });

  it("can be cancelled mid-poll", async () => {
    http.handler = async () => res(200, { status: "running" });
    const doc = setup([
      step({ id: "a", url: "{{gw}}/jobs/1", poll: { until: [{ left: "body.status", op: "==", right: '"done"' }], everyMs: 50, maxTries: 100 } }),
      step({ id: "b", url: "{{gw}}/b" }),
    ]);
    const p = runFlow(doc.path);
    await new Promise((r) => setTimeout(r, 80));
    cancelRun(doc.path);
    await p;
    expect(out("a").state).toBe("cancelled");
    expect(out("b").state).toBe("cancelled");
    expect(useFlows.getState().runs[doc.path].status).toBe("cancelled");
    expect(http.sent.length).toBeLessThan(10);
  });

  it("traces through the services' logs and records the link it saw", async () => {
    http.handler = async (r) => {
      const rid = r.headers.find(([k]) => k === "X-Request-ID")![1];
      appendLogs([
        { id: `${ROOT}/gw`, stream: "stdout", text: `POST /jobs req=${rid}`, ts: Date.now() },
        { id: `${ROOT}/model`, stream: "stdout", text: `model got req=${rid}`, ts: Date.now() + 2 },
        { id: `${ROOT}/model`, stream: "stderr", text: "ERROR job 8f2c1e failed", ts: Date.now() + 4 },
      ]);
      return res(202, { jobId: "8f2c1e" });
    };
    const doc = setup([step({ id: "a", method: "POST", url: "{{gw}}/jobs" })], {
      services: [
        { ref: "gw", alias: "gw" },
        { ref: "model", alias: "model" },
      ],
      graceMs: 5,
    });
    await runFlow(doc.path);
    const t = out("a").trace!;
    expect(t.hops.map((h) => [h.alias, h.ok])).toEqual([
      ["gw", true],
      ["model", false],
    ]);
    expect(t.lines).toHaveLength(3);
    expect(t.traffic).toEqual([["gw", "model"]]);
    await new Promise((r) => setTimeout(r, 350)); // flow file edits are debounced
    // The link the trace showed goes to the project map, by service folder.
    expect(useMap.getState().observed).toEqual([expect.objectContaining({ from: "gw", to: "model", source: "traffic" })]);
  });

  it("says that it can't see the log of a service that runs outside Auxin", async () => {
    http.handler = async () => res(200, {});
    const services = ["gw", "model"].map((ref) => ({ ref, alias: ref }));
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services });
    useStore.setState((s) => ({ runtime: { ...s.runtime, [`${ROOT}/model`]: { status: "running", external: true } } }));
    await runFlow(doc.path);
    await vi.waitFor(() => expect(out("a").trace?.unavailable).toEqual(["model"]));
  });
});

describe("sendStep", () => {
  it("explains a value that comes from an earlier request, and uses it once that request was sent", async () => {
    http.handler = async (r) => (r.url.endsWith("/a") ? res(200, { id: "abc12345" }) : res(200, {}));
    const doc = setup([step({ id: "a", url: "{{gw}}/a", extract: [{ key: "jobId", value: "body.id" }] }), step({ id: "b", url: "{{gw}}/b/{{jobId}}" })]);
    await sendStep(doc.path, doc.steps.filter(isStep)[1]);
    expect(out("b")).toMatchObject({ state: "error", error: expect.stringContaining("comes from an earlier request") });
    expect(http.sent).toHaveLength(0);
    await sendStep(doc.path, doc.steps.filter(isStep)[0]);
    await sendStep(doc.path, doc.steps.filter(isStep)[1]);
    expect(http.sent[http.sent.length - 1].url).toBe("http://localhost:4000/b/abc12345");
  });
});

describe("review regressions", () => {
  it("keeps secrets out of error text and run history", async () => {
    http.handler = async (r) => Promise.reject(`Request to localhost:4000 failed: connection closed (${r.url})`);
    const doc = setup([step({ id: "a", url: "{{gw}}/x?key={{token}}", checks: [{ left: "body.token", op: "exists", right: "" }] })]);
    await runFlow(doc.path);
    expect(out("a").error).not.toContain("s3cret-token");
    expect(out("a").error).toContain("••••••");
    const hist = http.writes.find(([p]) => p.startsWith("runs/"))![1];
    expect(hist).not.toContain("s3cret-token");
  });

  it("history stores status/time readings but not other response values", async () => {
    http.handler = async () => res(200, { accessToken: "tok_live_ABCDEF123456" });
    const doc = setup([
      step({
        id: "a",
        url: "{{gw}}/login",
        checks: [
          { left: "status", op: "==", right: "200" },
          { left: "body.accessToken", op: "==", right: '"x"' },
        ],
      }),
    ]);
    await runFlow(doc.path);
    const rec = JSON.parse(http.writes.find(([p]) => p.startsWith("runs/"))![1]);
    expect(rec.steps[0].checks[0].got).toBe("200");
    expect(rec.steps[0].checks[1].got).toBe("");
    expect(JSON.stringify(rec)).not.toContain("tok_live");
  });

  it("history keeps the body as sent, and hides tokens extracted into later URLs", async () => {
    http.handler = async (r) => (r.url.endsWith("/login") ? res(200, { accessToken: "tok_live_ABCDEF123456" }) : res(200, {}));
    const doc = setup([
      step({
        id: "a",
        url: "{{gw}}/login",
        method: "POST",
        body: { kind: "json", text: '{"region": "{{region}}", "key": "{{token}}"}', form: [], file: "" },
        extract: [{ key: "accessToken", value: "body.accessToken" }],
      }),
      step({ id: "b", url: "{{gw}}/me?access_token={{accessToken}}" }),
    ]);
    await runFlow(doc.path);
    expect(http.sent[1].url).toContain("tok_live_ABCDEF123456");
    expect(out("b").url).toBe("http://localhost:4000/me?access_token=••••••");
    const rec = JSON.parse(http.writes.find(([p]) => p.startsWith("runs/"))![1]);
    expect(rec.steps[0].request.body).toBe('{"region": "EU", "key": "••••••"}');
    expect(JSON.stringify(rec)).not.toContain("tok_live");
  });

  describe("a token taken from a response", () => {
    const login = (body: string, headers: [string, string][] = []) => res(200, {}, { bodyText: body, headers });
    const extract = [
      { key: "accessToken", value: "body.value" },
      { key: "sessionId", value: "header.x-session" },
    ];
    const saved = () => JSON.parse(http.writes.filter(([p]) => p.startsWith("runs/")).pop()![1]) as RunRecord;

    it("is hidden wherever the record has it, also in that response, and still works in the requests after it", async () => {
      const token = "tok-abcdef-123456";
      http.handler = async (r) =>
        r.url.endsWith("/login")
          ? login(`{"value":"${token}","user":"ann"}`, [["x-session", "sess-98765432"]])
          : login(`{"you sent":"${token} and sess-98765432"}`, [["x-echo", `Bearer ${token}`]]);
      const doc = setup([
        step({ id: "a", url: "{{gw}}/login", extract }),
        step({ id: "b", url: "{{gw}}/me?t={{accessToken}}", headers: [{ key: "X-Session", value: "{{sessionId}}" }] }),
      ]);
      const { record } = (await runFlow(doc.path))!;
      for (const text of [JSON.stringify(record), JSON.stringify(saved())]) {
        expect(text).not.toContain(token);
        expect(text).not.toContain("sess-98765432");
      }
      expect(JSON.parse(record.steps[0].response!.body!)).toEqual({ value: "••••••", user: "ann" });
      expect(record.steps[0].response!.headers).toEqual([["x-session", "••••••"]]);
      expect(JSON.parse(record.steps[1].response!.body!)).toEqual({ "you sent": "•••••• and ••••••" });
      expect(record.steps[1].response!.headers).toEqual([["x-echo", "Bearer ••••••"]]);
      // On screen the response is what came back.
      expect(out("a").res!.bodyText).toContain(token);
      expect(out("a").res!.headers).toEqual([["x-session", "sess-98765432"]]);

      const sent = () => http.sent.map((r) => [r.url, r.headers.find(([k]) => k === "X-Session")?.[1]]);
      const both = [
        ["http://localhost:4000/login", undefined],
        [`http://localhost:4000/me?t=${token}`, "sess-98765432"],
      ];
      expect(sent()).toEqual(both);
      // A replay takes its own token from the response, not from the record.
      http.sent = [];
      await replayRun(doc.path, saved());
      expect(sent()).toEqual(both);
    });

    it("stays hidden once a later request has replaced it", async () => {
      http.handler = async (r) => login(r.url.endsWith("/login") ? '{"value":"first-token"}' : '{"value":"second-token"}');
      const doc = setup(["login", "refresh"].map((id) => step({ id, url: `{{gw}}/${id}`, extract: extract.slice(0, 1) })));
      const { record } = (await runFlow(doc.path))!;
      expect(record.steps.map((s) => JSON.parse(s.response!.body!))).toEqual([{ value: "••••••" }, { value: "••••••" }]);
    });

    it("counts as a secret when it goes by the name of one", async () => {
      http.handler = async (r) => login(r.url.endsWith("/login") ? '{"value":"rotated-98765"}' : "your pin is rotated-98765");
      const doc = setup([
        step({ id: "a", url: "{{gw}}/login", extract: [{ key: "pin", value: "body.value" }] }),
        step({ id: "b", url: "{{gw}}/x?p={{pin}}", method: "POST", body: { kind: "text", text: "{{pin}}", form: [], file: "" } }),
      ]);
      useFlows.setState((s) => ({ envs: { local: { ...s.envs.local, secrets: { pin: "1234-old" } } } }));
      const { record } = (await runFlow(doc.path))!;
      expect(http.sent[1]).toMatchObject({ url: "http://localhost:4000/x?p=rotated-98765", body: { value: "rotated-98765" } });
      expect(out("b")).toMatchObject({ url: "http://localhost:4000/x?p=••••••", body: "••••••" });
      expect(JSON.stringify(record)).not.toContain("rotated-98765");
      expect(record.steps[1].response!.body).toBe("your pin is ••••••");
    });
  });

  it("refuses single sends during a run, and Cancel during a run stops the run without poisoning later sends", async () => {
    let n = 0;
    http.handler = async () => {
      n++;
      await sleep(60);
      return res(200, {});
    };
    const doc = setup([step({ id: "a", url: "{{gw}}/a" }), step({ id: "b", url: "{{gw}}/b" })]);
    const p = runFlow(doc.path);
    await sleep(10);
    await sendStep(doc.path, doc.steps.filter(isStep)[0]); // ignored: the flow is running
    cancelStep(doc.path, "a"); // routes to the run
    await p;
    expect(useFlows.getState().runs[doc.path].status).toBe("cancelled");
    expect(n).toBe(1);
    await sendStep(doc.path, doc.steps.filter(isStep)[0]);
    expect(out("a").state).toBe("passed");
  });

  it("history records the run's own outcome, not a send made during the trace grace period", async () => {
    let calls = 0;
    http.handler = async () => (++calls === 1 ? res(200, {}) : res(500, {}));
    const doc = setup([step({ id: "a", url: "{{gw}}/a" })], { graceMs: 80 });
    const p = runFlow(doc.path);
    await sleep(40);
    await sendStep(doc.path, doc.steps.filter(isStep)[0]); // run has finished its requests; this one returns 500
    await p;
    const rec = JSON.parse(http.writes.find(([q]) => q.startsWith("runs/"))![1]);
    expect(rec.status).toBe("passed");
    expect(rec.steps[0].status).toBe(200);
  });

  it("doesn't use common words from extracted values as trace matches", async () => {
    http.handler = async (r) => {
      appendLogs([{ id: `${ROOT}/model`, stream: "stdout", text: "worker still running", ts: Date.now() }]);
      return r.url.endsWith("/a") ? res(200, { status: "running" }) : res(200, {});
    };
    const doc = setup([step({ id: "a", url: "{{gw}}/a", extract: [{ key: "st", value: "body.status" }] })], {
      services: [
        { ref: "gw", alias: "gw" },
        { ref: "model", alias: "model" },
      ],
      graceMs: 5,
    });
    await runFlow(doc.path);
    expect(out("a").trace!.lines).toEqual([]);
  });

  it("a running service wins its port over a stopped service's hint", async () => {
    setup([]);
    useStore.setState((s) => ({
      detected: [
        ...s.detected,
        { id: `${ROOT}/ml`, name: "ml", path: `${ROOT}/ml`, kind: "python", framework: null, suggestions: [], defaultCommand: "x", venv: null, portHint: 9000 },
      ],
      runtime: { ...s.runtime, [`${ROOT}/model`]: { status: "running", pid: 2, port: 9000 } },
    }));
    const { servicePorts } = await import("./store");
    expect(servicePorts().portToService[9000]).toBe("model");
  });
});

describe("disk sync", () => {
  const FLOW = "flows/e2e.flow.json";

  it("a reload never drops edits that haven't been saved yet", async () => {
    http.disk = [[FLOW, JSON.stringify({ version: 1, name: "From disk", steps: [] })]];
    await syncWorkspace(null);
    await syncWorkspace(ROOT);
    expect(useFlows.getState().flows[FLOW].name).toBe("From disk");
    updateFlow(FLOW, (f) => ({ ...f, name: "Typed by me" }));
    // Another file in .auxin changes (say, a run's history) before our save fires.
    http.disk.push(["env/local.json", "{}"]);
    http.filesChanged!(ROOT);
    await sleep(270); // the watcher's debounce, then the reload
    expect(useFlows.getState().flows[FLOW].name).toBe("Typed by me");
    await sleep(150);
    expect(http.writes.some(([p, t]) => p === FLOW && t.includes("Typed by me"))).toBe(true);
  });

  it.each([
    { root: ROOT, model: `${ROOT}/model/` },
    { root: "C:\\shop", model: "C:\\shop\\model" },
  ])("files that name services in $root by their whole path go on working, and aren't written for that", async ({ root, model }) => {
    setup([]);
    const at = (path: string, name: string, portHint: number) => ({ ...useStore.getState().detected[0], id: path, path, name, portHint });
    const modelPath = model.replace(/\/$/, "");
    const { config } = useStore.getState();
    useStore.setState({
      config: { ...config, workspaces: [{ ...config.workspaces[0], root }] },
      detected: [at(root, "shop", 4000), at(modelPath, "model", 8000)],
      runtime: { [root]: { status: "running", pid: 1 }, [modelPath]: { status: "running", pid: 2 } },
    });
    http.handler = async (r) => {
      const rid = r.headers.find(([k]) => k === "X-Request-ID")![1];
      appendLogs([root, modelPath].map((id, i) => ({ id, stream: "stdout" as const, text: `got ${rid}`, ts: Date.now() + i })));
      return res(200, {});
    };
    const services = [{ ref: root }, { ref: model, alias: "model" }];
    http.disk = [[FLOW, JSON.stringify({ version: 2, name: "Old", services, trace: { graceMs: 5 }, steps: [step({ id: "a", url: "{{shop}}/jobs" })] })]];
    onTestFinished(() => void vi.mocked(api.auxinRead).mockImplementation(async () => "{}"));
    const topology = { edges: [{ from: model, to: root, kind: "http" }], removed: [`${root}→${model}`], positions: { [root]: { x: 1, y: 2 } } };
    vi.mocked(api.auxinRead).mockImplementation(async (_root, path) => (path === "topology.json" ? JSON.stringify(topology) : "{}"));
    await syncWorkspace(null);
    await syncWorkspace(root);
    await vi.waitFor(() => expect(useMap.getState().file.edges).toHaveLength(1));

    expect(useFlows.getState().flows[FLOW].services).toEqual([
      { ref: ".", alias: root === ROOT ? "w" : "shop" },
      { ref: "model", alias: "model" },
    ]);
    expect(useMap.getState().file).toMatchObject({ edges: [{ from: "model", to: "." }], removed: [".→model"], positions: { ".": { x: 1, y: 2 } } });
    await runFlow(FLOW);
    expect(http.sent.map((r) => r.url)).toEqual(["http://localhost:4000/jobs"]);
    expect(out("a").trace!.hops.map((h) => h.service)).toEqual([root, modelPath]);
    expect(useMap.getState().observed).toEqual([expect.objectContaining({ from: ".", to: "model", source: "traffic" })]);
    expect(knownNodes().map((n) => [n.key, n.service?.name])).toEqual([
      [".", "shop"],
      ["model", "model"],
    ]);
    await sleep(400);
    expect(http.writes.filter(([path]) => [FLOW, "topology.json"].includes(path))).toEqual([]);
  });

  it("removing the last secret rewrites the secret file instead of leaving it", async () => {
    http.disk = [
      ["env/local.json", JSON.stringify({ vars: {} })],
      ["env/local.secret.json", JSON.stringify({ vars: { token: "old" } })],
    ];
    await syncWorkspace(null);
    await syncWorkspace(ROOT);
    expect(useFlows.getState().envs.local.secrets).toEqual({ token: "old" });
    await saveEnv({ ...useFlows.getState().envs.local, secrets: {} });
    const w = http.writes.find(([p]) => p === "env/local.secret.json");
    expect(w && JSON.parse(w[1])).toEqual({ vars: {} });
  });
});

describe("control flow, history and replay", () => {
  const ifBlock = (p: Partial<IfBlock>): IfBlock => ({ ...(blankBlock("if") as IfBlock), ...p });
  const parallel = (p: Partial<ParallelBlock>): ParallelBlock => ({ ...(blankBlock("parallel") as ParallelBlock), ...p });
  const record = () => JSON.parse(http.writes.filter(([p]) => p.startsWith("runs/")).slice(-1)[0][1]);

  it("won't start a run that validation rejects, and sends nothing", async () => {
    http.handler = async () => res(200, {});
    const doc = setup([step({ id: "a", url: "{{gw}}/x/{{nope}}" })]);
    await runFlow(doc.path);
    expect(http.sent).toHaveLength(0);
    expect(useFlows.getState().runs[doc.path]).toBeUndefined();
  });

  it("takes an if lane, runs a parallel block, and records both in history", async () => {
    http.handler = async (r) => (r.url.endsWith("/find") ? res(404, {}) : res(201, { token: "tok_live_123456" }));
    const doc = setup([
      step({ id: "find", url: "{{gw}}/find", onFailure: "continue" }),
      ifBlock({
        id: "if1",
        when: [{ left: "status", op: "==", right: "404" }],
        then: [step({ id: "create", method: "POST", url: "{{gw}}/create" })],
        else: [step({ id: "read", url: "{{gw}}/read" })],
      }),
      parallel({ id: "p1", steps: [step({ id: "p", url: "{{gw}}/p" }), step({ id: "q", url: "{{gw}}/q" })] }),
    ]);
    await runFlow(doc.path);
    expect(http.sent.map((r) => r.url.replace("http://localhost:4000", ""))).toEqual(["/find", "/create", "/p", "/q"]);
    expect(out("read").state).toBe("skipped");
    const run = useFlows.getState().runs[doc.path];
    expect(run.branches).toEqual({ if1: "then" });
    // find failed (404) but continues, so the run is failed overall.
    expect(run.status).toBe("failed");
    const rec = record();
    expect(rec).toMatchObject({
      version: 2,
      branches: { if1: "then" },
      snapshot: { version: 2, steps: [{ id: "find" }, { id: "if1", type: "if" }, { id: "p1", type: "parallel" }] },
    });
    const created = rec.steps.find((s: { id: string }) => s.id === "create");
    expect(created.response).toMatchObject({ status: 201 });
    expect(created.response.body).toContain("••••••");
    expect(JSON.stringify(rec)).not.toContain("tok_live");
  });

  it("sends the environment's network rules with every request", async () => {
    http.handler = async () => res(200, {});
    const doc = setup([step({ id: "a", url: "{{gw}}/x" })]);
    useFlows.setState((s) => ({ envs: { local: { ...s.envs.local, network: { allowPrivate: false, allowHosts: ["*.example.com"] } } } }));
    await runFlow(doc.path);
    expect(http.sent[0].policy).toEqual({ allowPrivate: false, allowHosts: ["*.example.com"], env: "local" });
  });

  it("replays the flow as it was recorded, even after it was edited", async () => {
    http.handler = async () => res(200, {});
    const doc = setup([step({ id: "a", url: "{{gw}}/original" })]);
    await runFlow(doc.path);
    const rec = record();
    updateFlow(doc.path, (f) => ({ ...f, steps: [step({ id: "a", url: "{{gw}}/edited" })] }));
    http.sent = [];
    await replayRun(doc.path, rec);
    expect(http.sent.map((r) => r.url)).toEqual(["http://localhost:4000/original"]);
    expect(record().replayOf).toBe(rec.runId);
  });

  it("a replay of a run that was saved with whole paths shows its links on the map", async () => {
    http.handler = async (r) => {
      const rid = r.headers.find(([k]) => k === "X-Request-ID")![1];
      appendLogs(["gw", "model"].map((name, i) => ({ id: `${ROOT}/${name}`, stream: "stdout" as const, text: `got ${rid}`, ts: Date.now() + i })));
      return res(200, {});
    };
    const services = ["gw", "model"].map((name) => ({ ref: `${ROOT}/${name}`, alias: name }));
    const doc = setup([step({ id: "a", url: "{{gw}}/x" })], { services, graceMs: 5 });
    await runFlow(doc.path);
    useMap.setState({ observed: [] });
    await replayRun(doc.path, record());
    expect(useMap.getState().observed).toEqual([expect.objectContaining({ from: "gw", to: "model" })]);
  });

  it("records the requests as this run sent them, so a replay sends the same", async () => {
    let edited = false;
    http.handler = async (r) => {
      if (!edited && r.url.endsWith("/a")) {
        edited = true;
        updateFlow("flows/e2e.flow.json", (f) => ({ ...f, steps: [f.steps[0], step({ id: "b", url: "{{gw}}/b-edited" })] }));
      }
      return res(200, {});
    };
    const doc = setup([step({ id: "a", url: "{{gw}}/a" }), step({ id: "b", url: "{{gw}}/b" })]);
    await runFlow(doc.path);
    expect(http.sent.map((r) => r.url)).toEqual(["http://localhost:4000/a", "http://localhost:4000/b-edited"]);
    const rec = record();
    expect(rec.snapshot.steps[1].http.url).toBe("{{gw}}/b-edited");
    http.sent = [];
    await replayRun(doc.path, rec);
    expect(http.sent.map((r) => r.url)).toEqual(["http://localhost:4000/a", "http://localhost:4000/b-edited"]);
  });

  it("Stop cancels every request a parallel block has in flight", async () => {
    http.handler = async () => {
      await sleep(200);
      return res(200, {});
    };
    const cancel = vi.mocked(api.httpCancel);
    cancel.mockClear();
    const doc = setup([parallel({ id: "p1", steps: [step({ id: "p", url: "{{gw}}/p" }), step({ id: "q", url: "{{gw}}/q" })] })]);
    const p = runFlow(doc.path);
    await sleep(20);
    cancelRun(doc.path);
    await p;
    expect(new Set(cancel.mock.calls.map(([id]) => id)).size).toBe(2);
    expect(useFlows.getState().runs[doc.path].status).toBe("cancelled");
  });
});

describe("project map handover", () => {
  it("moves links kept in an old flow file to topology.json, and writes the flow without them", async () => {
    useMap.setState({ root: null, file: { version: 1, nodes: [], edges: [], removed: [], positions: {} } });
    http.disk = [
      [
        "flows/old.flow.json",
        JSON.stringify({
          version: 1,
          name: "Old",
          services: [
            { ref: "gw", alias: "gateway" },
            { ref: "model", alias: "model" },
          ],
          directions: [
            { from: "gateway", to: "model", source: "env", evidence: "x", confirmed: true },
            { from: "model", to: "gateway", source: "code", evidence: "y", confirmed: false },
          ],
          dismissed: [{ from: "model", to: "gateway" }],
          steps: [],
        }),
      ],
    ];
    await syncWorkspace(null);
    await syncWorkspace(ROOT);
    await sleep(400);
    expect(useMap.getState().file).toMatchObject({ edges: [{ from: "gw", to: "model" }], removed: ["model→gw"] });
    const flow = http.writes.filter(([p]) => p === "flows/old.flow.json").slice(-1)[0];
    expect(JSON.parse(flow[1])).not.toHaveProperty("directions");
    expect(http.writes.some(([p, t]) => p === "topology.json" && t.includes('"from": "gw"'))).toBe(true);
  });
});

describe("OpenTelemetry spans", () => {
  it("a step's spans replace log hops with measured ones and add links to the map", async () => {
    useStore.setState({ otel: { port: 4318, fallback: false, error: null, spans: 2 } });
    useMap.setState({ root: ROOT, observed: [] });
    let asked: string[] = [];
    vi.mocked(api).otelRevision = vi.fn(async () => 1);
    vi.mocked(api).otelSpans = vi.fn(async (ids: string[]) => {
      asked = ids;
      const base = { parentSpanId: null, kind: "server" as const, status: "unset" as const, statusMessage: null, attributes: [], links: [] };
      return [
        { ...base, traceId: ids[0], spanId: "s1", name: "POST /jobs", service: "gw", startMs: 1, durationMs: 40 },
        { ...base, traceId: ids[0], spanId: "s2", parentSpanId: "s1", name: "score", service: "model", startMs: 5, durationMs: 30, status: "error" as const },
      ];
    }) as never;
    http.handler = async () => res(200, {});
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], {
      services: [
        { ref: "gw", alias: "gateway" },
        { ref: "model", alias: "model" },
      ],
      graceMs: 5,
    });
    await runFlow(doc.path);
    expect(asked).toEqual([out("a").traceId]);
    expect(out("a").trace).toMatchObject({
      source: "otel",
      hops: [
        { alias: "gateway", ms: 40, ok: true, approx: false },
        { alias: "model", ms: 30, ok: false },
      ],
    });
    expect(out("a").spans).toHaveLength(2);
    expect(useMap.getState().observed).toEqual([expect.objectContaining({ from: "gw", to: "model", source: "otel" })]);
    useStore.setState({ otel: null });
  });
});

describe("following a request's trace", () => {
  /** What the receiver holds, by trace id; a test adds spans as time passes. */
  let received: Record<string, Span[]>;
  /** Run files on disk. */
  let files: Map<string, string>;
  const asked = vi.fn();
  const SERVICES = [
    { ref: "gw", alias: "gw" },
    { ref: "model", alias: "model" },
  ];

  const span = (traceId: string, spanId: string, p: Partial<Span> = {}): Span => ({
    traceId,
    spanId,
    parentSpanId: null,
    name: spanId,
    kind: "server",
    service: "gw",
    startMs: 1,
    durationMs: 10,
    status: "unset",
    statusMessage: null,
    attributes: [],
    links: [],
    ...p,
  });
  const add = (...spans: Span[]) => spans.forEach((s) => (received[s.traceId] = [...(received[s.traceId] ?? []), s]));
  const spanIds = (id: string) => out(id).spans?.map((s) => s.spanId);
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const first = (doc: FlowDoc) => doc.steps.filter(isStep)[0];
  const records = () => [...files.values()].map((t) => JSON.parse(t) as RunRecord);
  const run = () => useFlows.getState().runs["flows/e2e.flow.json"];

  beforeEach(() => {
    vi.useFakeTimers();
    received = {};
    files = new Map();
    asked.mockClear();
    http.handler = async () => res(200, {});
    useStore.setState({ otel: { port: 4318, fallback: false, error: null, spans: 0 } });
    const versions: string[] = [];
    vi.mocked(api).otelRevision = vi.fn(async (ids: string[]) => {
      asked(ids[0]);
      const now = JSON.stringify([ids, received[ids[0]] ?? []]);
      if (!versions.includes(now)) versions.push(now);
      return versions.indexOf(now);
    });
    vi.mocked(api).otelSpans = vi.fn(async (ids: string[]) => {
      asked(ids[0]);
      return structuredClone(received[ids[0]] ?? []);
    });
    vi.mocked(api.auxinWrite).mockImplementation(async (_root, path, text) => {
      http.writes.push([path, text]);
      if (path.startsWith("runs/")) files.set(path, text);
    });
    vi.mocked(api.auxinListDir).mockImplementation(async (_root, dir) =>
      [...files.keys()].filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
    );
    vi.mocked(api.auxinDelete).mockImplementation(async (_root, path) => void files.delete(path));
  });
  afterEach(async () => {
    // Whatever is still being followed ends here, so tests don't share watches.
    useStore.setState({ otel: null });
    await syncWorkspace(null);
    await pass(130_000);
    vi.useRealTimers();
    vi.mocked(api.auxinWrite).mockImplementation(async (_root, path, text) => void http.writes.push([path, text]));
    vi.mocked(api.auxinListDir).mockImplementation(async () => []);
    vi.mocked(api.auxinDelete).mockImplementation(async () => undefined);
  });

  it("shows spans while a slow request is still being answered", async () => {
    http.handler = async (r) => {
      const trace = r.headers.find(([k]) => k === "traceparent")![1].split("-")[1];
      add(span(trace, "query"));
      await sleep(20_000);
      return res(200, {});
    };
    const doc = setup([step({ id: "a", url: "{{gw}}/slow" })]);
    const sending = sendStep(doc.path, first(doc));
    await pass(300);
    expect(out("a")).toMatchObject({ state: "sending", journeyState: "live" });
    expect(spanIds("a")).toEqual(["query"]);
    // Quiet for far longer than 6 s, but not answered yet.
    await pass(15_000);
    expect(out("a").journeyState).toBe("live");
    await pass(5_000);
    await sending;
    expect(out("a")).toMatchObject({ state: "passed", journeyState: "live" });
    expect(spanIds("a")).toEqual(["query"]);
    await pass(6_500);
    expect(out("a").journeyState).toBe("done");
  });

  it("adds late spans and their hops to a request that already finished, without touching it when nothing is new", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 100 });
    await sendStep(doc.path, first(doc));
    add(span(out("a").traceId!, "server", { durationMs: 40 }));
    await pass(1000);
    expect(out("a")).toMatchObject({ tracing: false, journeyState: "live", trace: { source: "otel", hops: [{ alias: "gw", ms: 40 }] } });

    const before = out("a");
    let renders = 0;
    const unsub = useFlows.subscribe(() => renders++);
    await pass(2000);
    unsub();
    expect(out("a")).toBe(before);
    expect(renders).toBe(0);

    // A span that changes no hop leaves the trace as it is.
    add(span(out("a").traceId!, "db", { parentSpanId: "server", kind: "client", durationMs: 3 }));
    await pass(300);
    expect(spanIds("a")).toEqual(["server", "db"]);
    expect(out("a").trace).toBe(before.trace);

    add(span(out("a").traceId!, "score", { parentSpanId: "server", service: "model", startMs: 5, durationMs: 30 }));
    await pass(300);
    expect(out("a").trace!.hops.map((h) => [h.alias, h.ms])).toEqual([
      ["gw", 40],
      ["model", 30],
    ]);
    expect(useMap.getState().observed).toEqual([expect.objectContaining({ from: "gw", to: "model", source: "otel" })]);
  });

  it("reads the spans again only when there is something new, and tries again when that fails", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/ask" })]);
    await sendStep(doc.path, first(doc));
    const reads = vi.mocked(api.otelSpans);
    add(span(out("a").traceId!, "agent", { inProgress: true, durationMs: 0 }));
    await pass(10_000);
    expect(spanIds("a")).toEqual(["agent"]);
    // Once when the request was sent, before there was anything.
    expect(reads).toHaveBeenCalledTimes(2);

    received[out("a").traceId!] = [span(out("a").traceId!, "agent")];
    reads.mockRejectedValueOnce(new Error("busy"));
    await pass(1000);
    expect(reads).toHaveBeenCalledTimes(4);
    expect(out("a").spans).toMatchObject([{ durationMs: 10 }]);
    await pass(6000);
    expect(out("a").journeyState).toBe("done");
    expect(reads).toHaveBeenCalledTimes(4);
  });

  /** What a real SDK sent, as if the service "gw" had sent it for request "a". */
  const captured = (fixture: unknown) => (fixture as Span[]).map((s) => ({ ...s, traceId: out("a").traceId!, service: "gw" }));

  it.each([
    ["GenAI", aiSdk7],
    ["AI SDK 6", aiSdk6],
    ["Langfuse", langfuse],
  ])("prompts and answers reach the screen, but no file (%s)", async (_, fixture) => {
    const said = /order 42|warehouse|shipped|You help customers/;
    const doc = setup([step({ id: "a", url: "{{gw}}/ask" })], { services: SERVICES, graceMs: 300 });
    const p = runFlow(doc.path);
    await pass(20);
    // Some before the run is saved and some after, so the update is covered too.
    const spans = captured(fixture);
    add(...spans.slice(0, 3));
    await pass(400);
    await p;
    add(...spans.slice(3), span(out("a").traceId!, "score", { service: "model", parentSpanId: spans[0].spanId }));
    await pass(8000);
    expect(out("a").journeyState).toBe("done");
    expect(JSON.stringify(out("a").spans)).toMatch(said);
    const written = http.writes.map(([path]) => path);
    expect(written.filter((path) => path.startsWith("runs/e2e/"))).toHaveLength(2);
    expect(written).toContain("runs/observed.json");
    expect(http.writes.filter(([, text]) => said.test(text))).toEqual([]);
  });

  it("puts the providers of the models in the spans on the map, as outside services", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/ask" })], { services: SERVICES, graceMs: 100 });
    await sendStep(doc.path, first(doc));
    const nobody = { "gen_ai.operation.name": "chat", "gen_ai.provider.name": "mistral" };
    add(...captured(aiSdk7), span(out("a").traceId!, "elsewhere", { service: "not-here", attributes: Object.entries(nobody) }));
    await pass(300);
    const { observed } = useMap.getState();
    const map = mergeTopology({ root: ROOT, services: selectServices(useStore.getState()), discovery: null, observed, file: emptyTopology() });
    expect(map.nodes.filter((n) => !n.service).map((n) => [n.key, n.kind, n.label])).toEqual([
      ["ext:anthropic", "external", "anthropic"],
      ["ext:openai", "external", "openai"],
    ]);
    expect(map.edges.map((e) => [e.from, e.to, e.confidence])).toEqual([
      ["gw", "ext:anthropic", "observed"],
      ["gw", "ext:openai", "observed"],
    ]);
  });

  it("a model whose provider nobody names adds nothing to the map", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/ask" })], { services: SERVICES, graceMs: 100 });
    await sendStep(doc.path, first(doc));
    add(...captured(langfuse));
    await pass(300);
    expect(spanIds("a")).toHaveLength(langfuse.length);
    expect(useMap.getState().observed).toEqual([]);
  });

  it("puts the caches, databases and queues in the spans on the map, once each, as the spans arrive", async () => {
    const client = (spanId: string, service: string, attributes: Record<string, string>, p: Partial<Span> = {}) =>
      span(out("a").traceId!, spanId, { kind: "client", service, attributes: Object.entries(attributes), ...p });
    const redis = { "db.system": "redis", "db.statement": "GET user:42", "net.peer.name": "localhost", "net.peer.port": "6379" };
    const sqs = { "messaging.system": "aws_sqs", "messaging.destination.name": "emails", "url.full": "https://sqs.us-east-1.amazonaws.com/1/emails" };
    useMap.setState({ file: emptyTopology(), discovery: { nodes: [], edges: [] } });
    const nodes = () =>
      knownNodes()
        .filter((n) => !n.service)
        .map((n) => n.key);
    /** Every set of nodes the map showed. */
    const shown: string[][] = [];
    const unsub = useMap.subscribe(() => shown.push(nodes()));
    const doc = setup([step({ id: "a", url: "{{gw}}/users" })], { services: SERVICES, graceMs: 100 });
    await sendStep(doc.path, first(doc));

    add(client("get", "gw", redis, { parentSpanId: "server", startMs: 2 }));
    await pass(300);
    add(span(out("a").traceId!, "server", { durationMs: 40 }), client("send", "gw", sqs, { parentSpanId: "server", kind: "producer", startMs: 5 }));
    await pass(300);
    // From here on the same places are seen again, by another name for this machine or from the other side.
    add(client("get-2", "model", { ...redis, "net.peer.name": "127.0.0.1" }, { startMs: 60 }));
    add(client("read", "model", sqs, { parentSpanId: "send", kind: "consumer", startMs: 50 }));
    // An outside call isn't one of these, and a service that isn't in the workspace has no place on the map.
    add(client("call", "gw", { "http.request.method": "POST", "url.full": "https://api.stripe.com/v1/charges" }, { startMs: 6 }));
    add(client("else", "elsewhere", { ...redis, "net.peer.port": "7000" }, { startMs: 7 }));
    await pass(300);
    unsub();

    expect(nodes()).toEqual(["redis@localhost:6379", "sqs@emails"]);
    // Nothing that appeared went away again.
    expect(shown.every((now, i) => i === 0 || shown[i - 1].every((key) => now.includes(key)))).toBe(true);
    const links = useMap.getState().observed.filter((o) => o.node);
    expect(links.map((o) => [o.from, o.to, o.source]).sort()).toEqual([
      ["gw", "redis@localhost:6379", "otel"],
      ["gw", "sqs@emails", "otel"],
      ["model", "redis@localhost:6379", "otel"],
      ["model", "sqs@emails", "otel"],
    ]);
    // Which key was read is the request's business, not the map's.
    expect(links[0].detail).toBe(`gw used redis in the spans of ${out("a").requestId}`);
    expect(JSON.stringify(links)).not.toContain("user:42");
  });

  it("links a server in the spans to the node discovery found for it, also one you removed", async () => {
    const cache = { key: "cache", kind: "cache" as const, label: "cache", tech: "redis", endpoint: "localhost:6379", evidence: [] };
    useMap.setState({ file: { ...emptyTopology(), removed: ["cache"] }, discovery: { nodes: [cache], edges: [] } });
    const doc = setup([step({ id: "a", url: "{{gw}}/users" })], { services: SERVICES, graceMs: 100 });
    await sendStep(doc.path, first(doc));
    const attributes: [string, string][] = [
      ["db.system.name", "redis"],
      ["server.address", "127.0.0.1"],
    ];
    add(span(out("a").traceId!, "get", { kind: "client", attributes }));
    await pass(300);
    // Recorded by its address, which stays the same when the container gets another name.
    const { root, observed, discovery } = useMap.getState();
    expect(observed).toEqual([expect.objectContaining({ from: "gw", to: "redis@localhost:6379" })]);
    expect(knownNodes().filter((n) => !n.service)).toHaveLength(1);
    const onMap = (file = emptyTopology()) =>
      mergeTopology({ root: root!, services: selectServices(useStore.getState()), discovery, observed, file }).edges.map(edgeKey);
    expect(onMap()).toEqual(["gw→cache"]);
    expect(onMap(useMap.getState().file)).toEqual([]);
    useMap.setState({ file: emptyTopology(), discovery: null });
  });

  describe("what the spans of a request put on the map", () => {
    const uses = (service: string, attributes: Record<string, string>, kind: Span["kind"] = "client") =>
      span("", `${service} ${Object.values(attributes).join(" ")}`, { kind, service, attributes: Object.entries(attributes) });
    const postgres = (host: string) => ({ "db.system": "postgresql", "server.address": host, "server.port": "5432" });
    /** The links there are after sending the request once for each batch of spans. */
    const linksAfter = async (...batches: Span[][]) => {
      const doc = setup([step({ id: "a", url: "{{gw}}/users" })], { services: SERVICES, graceMs: 100 });
      useMap.setState({ observed: [] });
      for (const batch of batches) {
        await sendStep(doc.path, first(doc));
        add(...batch.map((s) => ({ ...s, traceId: out("a").traceId! })));
        await pass(300);
      }
      const { root, file, observed, discovery } = useMap.getState();
      return mergeTopology({ root: root!, services: selectServices(useStore.getState()), discovery, observed, file }).edges.map(edgeKey);
    };

    beforeEach(() => useMap.setState({ file: emptyTopology(), discovery: { nodes: [], edges: [] } }));
    afterEach(() => useMap.setState({ file: emptyTopology(), discovery: null }));

    it.each([
      ["on the internet", "users-db.example.com", "orders-db.example.com"],
      ["in the office", "10.0.0.5", "10.0.0.6"],
      // Nothing says that these two are one.
      ["here and in a container", "localhost", "db"],
      ["here and in the office", "localhost", "10.0.0.5"],
    ])("two servers are two nodes, whether they are seen at once or one after the other: %s", async (_, one, other) => {
      const [a, b] = [uses("gw", postgres(one)), uses("model", postgres(other))];
      const both = [`gw→postgres@${one}:5432`, `model→postgres@${other}:5432`];
      expect(await linksAfter([a, b])).toEqual(both);
      expect(await linksAfter([a], [b])).toEqual(both);
      expect(await linksAfter([b], [a])).toEqual(both);
      useMap.setState({ file: { ...emptyTopology(), removed: [`postgres@${one}:5432`] } });
      expect(await linksAfter([a], [b])).toEqual([both[1]]);
    });

    it("a server that a file names isn't taken for another one", async () => {
      const db = (key: string, endpoint: string) => ({ key, kind: "database" as const, label: "postgres", tech: "postgres", endpoint, evidence: [] });
      // model's .env names a server in the office, and gw has one here that no file mentions.
      useMap.setState({ discovery: { nodes: [db("postgres@10.0.0.5:5432", "10.0.0.5:5432")], edges: [] } });
      const [here, office, other] = [uses("gw", postgres("localhost")), uses("model", postgres("10.0.0.5")), uses("gw", postgres("10.0.0.6"))];
      expect(await linksAfter([here, office])).toEqual(["gw→postgres@localhost:5432", "model→postgres@10.0.0.5:5432"]);
      // Compose has one here, and both use servers in the office.
      useMap.setState({ discovery: { nodes: [db("db", "localhost:5432")], edges: [] } });
      expect(await linksAfter([office], [other])).toEqual(["gw→postgres@10.0.0.6:5432", "model→postgres@10.0.0.5:5432"]);
    });

    const queues = import.meta.glob<Span[]>("./fixtures/queues/*.json", { eager: true, import: "default" });
    /** Recorded with real queues, as if "gw" and "model" had sent them. */
    const recorded = (name: string) => {
      const spans = queues[`./fixtures/queues/${name}.json`];
      const { traceId } = spans.find((s) => s.kind === "server")!;
      const own = (id: string) => (id === traceId ? out("a").traceId! : id);
      return spans.map((s) => ({
        ...s,
        traceId: own(s.traceId),
        links: s.links.map((l) => ({ ...l, traceId: own(l.traceId) })),
        service: s.service === "api" ? "gw" : "model",
      }));
    };
    const observedAfter = async (spansOf: () => Span[]) => {
      const doc = setup([step({ id: "a", url: "{{gw}}/users" })], { services: SERVICES, graceMs: 100 });
      useMap.setState({ observed: [] });
      await sendStep(doc.path, first(doc));
      received[out("a").traceId!] = spansOf();
      await pass(300);
      return useMap.getState().observed.map((o) => ({ link: `${o.from}→${o.to}`, detail: o.detail.replace(/ in the spans of .*/, "") }));
    };

    it.each(["rabbitmq", "kafka", "kafka-batch", "sqs", "celery-redis", "bullmq-otel"])("a queue stands between those who use it: %s", async (name) => {
      const links = (await observedAfter(() => recorded(name))).map((o) => o.link);
      const queue = links.find((l) => l.startsWith("gw→"))!.slice(3);
      expect(links).toContain(`model→${queue}`);
      expect(links).not.toContain("gw→model");
    });

    it("work that a service did for another one isn't told as a call, unless it was called", async () => {
      const between = async (spans: () => Span[]) => (await observedAfter(spans)).filter((o) => o.link === "gw→model").map((o) => o.detail);
      // A Redis list, whose readers get the trace from the application, is no queue on the map.
      expect(await between(() => recorded("redis-list-continued"))).toEqual(["model did work for gw"]);
      const own = (id: string, p: Partial<Span>) => span(out("a").traceId!, id, p);
      const call = () => [own("call", { kind: "client" }), own("answer", { service: "model", parentSpanId: "call" })];
      expect(await between(call)).toEqual(["gw called model"]);
      const both = () => [...call(), own("later", { service: "model", parentSpanId: "call", kind: "internal", startMs: 5 })];
      expect(await between(both)).toEqual(["gw called model"]);
    });

    it("a call to SQS or SNS that names no queue adds none", async () => {
      const sqs = { "messaging.system": "aws_sqs", "rpc.system": "aws-api", "rpc.service": "SQS" };
      const calls = [
        uses("gw", { ...sqs, "rpc.method": "GetQueueUrl" }),
        uses("gw", { ...sqs, "rpc.method": "SendMessage", "messaging.destination.name": "emails" }, "producer"),
        uses("model", { ...sqs, "rpc.method": "ReceiveMessage", "messaging.destination.name": "emails" }, "consumer"),
        uses("model", { ...sqs, "rpc.method": "ListQueues" }),
        uses("model", { "rpc.system": "aws-api", "rpc.service": "SNS", "rpc.method": "ListTopics" }),
      ];
      expect(await linksAfter([calls[0], calls[3], calls[4]])).toEqual([]);
      expect(await linksAfter(calls)).toEqual(["gw→sqs@emails", "model→sqs@emails"]);
    });
  });

  it("ends waiting when a message is never picked up", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })]);
    await sendStep(doc.path, first(doc));
    add(span(out("a").traceId!, "emails", { kind: "producer" }));
    await pass(119_000);
    expect(out("a").journeyState).toBe("live");
    await pass(1500);
    expect(out("a").journeyState).toBe("waiting");
    asked.mockClear();
    await pass(10_000);
    expect(asked).not.toHaveBeenCalled();
  });

  it("resending_a_step_stops_the_old_watch", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })]);
    await sendStep(doc.path, first(doc));
    const old = out("a").traceId!;
    await pass(500);
    // The old watch is in the middle of a read when the request is sent again.
    let answer: (spans: Span[]) => void = () => undefined;
    add(span(old, "late"));
    vi.mocked(api.otelSpans).mockImplementationOnce(() => new Promise((r) => (answer = r)));
    await pass(250);
    expect(api.otelSpans).toHaveBeenCalledTimes(2);
    await sendStep(doc.path, first(doc));
    const second = out("a");
    expect(second.traceId).not.toBe(old);
    answer([span(old, "late")]);
    add(span(old, "later"));
    asked.mockClear();
    await pass(3000);
    expect(new Set(asked.mock.calls.flat())).toEqual(new Set([second.traceId]));
    expect(out("a")).toMatchObject({ reqId: second.reqId, journeyState: "live" });
    expect(spanIds("a")).toBeUndefined();
    await pass(5000);
    expect(out("a").journeyState).toBe("done");
  });

  it("history_is_saved_without_waiting", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 300 });
    const p = runFlow(doc.path);
    await pass(20);
    add(span(out("a").traceId!, "server"), span(out("a").traceId!, "emails", { kind: "producer" }));
    await pass(400);
    await p;
    expect(run().historySavedAt).toBeTruthy();
    expect(out("a").journeyState).toBe("live");
    expect(records()[0].steps[0].hops).toEqual([{ alias: "gw", ms: 10, ok: true }]);
  });

  it("late_spans_update_the_saved_run", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" }), step({ id: "b", url: "{{gw}}/other" })], { services: SERVICES, graceMs: 100 });
    const p = runFlow(doc.path);
    await pass(200);
    await p;
    const savedAt = run().historySavedAt!;
    // Until spans come, all that's known is how long the service Auxin called took to answer.
    const fromLogs = [{ alias: "gw", ms: 12, ok: true }];
    expect(records()[0].steps.map((s) => s.hops)).toEqual([fromLogs, fromLogs]);
    add(span(out("a").traceId!, "server"), span(out("a").traceId!, "score", { service: "model", status: "error" }));
    await pass(8000);
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({ runId: run().runId, status: "passed" });
    expect(records()[0].steps.map((s) => s.hops)).toEqual([
      [
        { alias: "gw", ms: 10, ok: true },
        { alias: "model", ms: 10, ok: false },
      ],
      fromLogs,
    ]);
    // The history panel reloads on this.
    expect(run().historySavedAt).toBeGreaterThan(savedAt);
    // Written twice in all: "b" had nothing new, so it caused no write.
    expect(http.writes.filter(([path]) => path.startsWith("runs/"))).toHaveLength(2);
  });

  it("a grace period longer than the quiet time still brings in the spans that came during it", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 10_000 });
    const p = runFlow(doc.path);
    await pass(100);
    add(span(out("a").traceId!, "server"));
    await pass(7900);
    expect(out("a")).toMatchObject({ tracing: true, journeyState: "done" });
    // Work in the background that said nothing for 8 s.
    add(span(out("a").traceId!, "background", { parentSpanId: "server", service: "model", startMs: 5, durationMs: 7900 }));
    await pass(2500);
    await p;
    expect(spanIds("a")).toEqual(["server", "background"]);
    // Nothing listens any more, so it doesn't say it does.
    expect(out("a")).toMatchObject({ tracing: false, journeyState: "done" });
    const hops = [
      { alias: "gw", ms: 10, ok: true },
      { alias: "model", ms: 7900, ok: true },
    ];
    expect(out("a").trace!.hops).toMatchObject(hops);
    expect(records()[0].steps[0].hops).toEqual(hops);
    expect(useMap.getState().observed).toEqual([expect.objectContaining({ from: "gw", to: "model", source: "otel" })]);
  });

  it("the read at the end of a long grace period keeps spans the receiver has dropped since", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 10_000 });
    await sendStep(doc.path, first(doc));
    const trace = out("a").traceId!;
    add(span(trace, "server"), span(trace, "score", { service: "model", startMs: 2 }));
    await pass(7000);
    const { spans, journeyState } = out("a");
    expect(journeyState).toBe("done");
    received[trace] = received[trace].slice(1);
    asked.mockClear();
    await pass(4000);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(out("a").trace!.hops.map((h) => h.alias)).toEqual(["gw", "model"]);
    expect(out("a").spans).toBe(spans);
  });

  it("late spans don't bring back a run file that was pruned", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 100 });
    const p = runFlow(doc.path);
    await pass(200);
    await p;
    const savedAt = run().historySavedAt;
    const [file] = files.keys();
    files.delete(file);
    add(span(out("a").traceId!, "server"));
    await pass(8000);
    expect(out("a").journeyState).toBe("done");
    expect(files.size).toBe(0);
    expect(run().historySavedAt).toBe(savedAt);
  });

  it("a late update waits for the run that is pruning, so the file stays gone", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 100 });
    const p = runFlow(doc.path);
    await pass(200);
    await p;
    const [file] = files.keys();
    // 29 newer runs, so the next one pushes this one out.
    for (let i = 0; i < 29; i++) files.set(`runs/e2e/9999-${String(i).padStart(2, "0")}.json`, "{}");
    vi.mocked(api.auxinWrite).mockImplementation(async (_root, path, text) => {
      await sleep(500);
      files.set(path, text);
    });
    // The first journey ends at 6.25 s. By then the second run is saving its own file, and it prunes
    // the first one at 6.6 s: in the middle of the update's write, if that didn't wait.
    add(span(out("a").traceId!, "server"));
    await pass(5810);
    const again = runFlow(doc.path);
    await pass(10_000);
    await again;
    expect([...files.keys()]).not.toContain(file);
    expect(files.size).toBe(30);
  });

  it("the history panel hears of an older run's file while the flow runs again", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 100 });
    const p = runFlow(doc.path);
    await pass(50);
    http.handler = async () => {
      await sleep(5000);
      return res(200, {});
    };
    // Started again within the grace period, so before the first run's file is written.
    const again = runFlow(doc.path);
    expect(records()).toHaveLength(0);
    await pass(100);
    await p;
    expect(records()).toHaveLength(1);
    expect(run()).toMatchObject({ status: "running", historySavedAt: expect.any(Number) });
    expect(run().runId).not.toBe(records()[0].runId);
    await pass(5000);
    await again;
  });

  it("a send made after a run doesn't change what the run's history says", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 100 });
    const p = runFlow(doc.path);
    await pass(20);
    add(span(out("a").traceId!, "server", { durationMs: 77 }));
    await pass(30);
    // Within the run's grace period, before its history is written.
    await sendStep(doc.path, first(doc));
    add(span(out("a").traceId!, "other", { service: "model" }));
    await pass(9000);
    await p;
    expect(records()).toHaveLength(1);
    expect(records()[0].steps[0].hops).toEqual([{ alias: "gw", ms: 77, ok: true }]);
    expect(out("a").trace!.hops.map((h) => h.alias)).toEqual(["model"]);
  });

  it("switching_workspace_stops_watches", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 100 });
    http.disk = [[doc.path, serializeFlow(doc).text]];
    const p = runFlow(doc.path);
    await pass(200);
    await p;
    const trace = out("a").traceId!;
    await syncWorkspace("/other");
    add(span(trace, "late"));
    asked.mockClear();
    await pass(10_000);
    expect(asked).not.toHaveBeenCalled();
    expect(useFlows.getState().responses).toEqual({});
    await syncWorkspace(ROOT);
    expect(out("a").journeyState).toBe("stopped");
    expect(spanIds("a")).toBeUndefined();
  });

  it("a journey isn't over when its workspace is left before a long grace period has ended", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 40_000 });
    http.disk = [[doc.path, serializeFlow(doc).text]];
    const p = runFlow(doc.path, { wait: true });
    await pass(100);
    add(span(out("a").traceId!, "server"));
    await pass(9900);
    expect(out("a").journeyState).toBe("done");
    const trace = out("a").traceId!;
    await syncWorkspace("/other");
    // Nobody reads this one, so nobody can say that all went well.
    add(span(trace, "late", { service: "model", status: "error" }));
    await pass(35_000);
    const { journeys } = (await p)!;
    await journeys[0].ended;
    expect(journeys[0].stopped()).toBe(true);
    await syncWorkspace(ROOT);
    expect(out("a")).toMatchObject({ tracing: false, journeyState: "stopped" });
  });

  it("nor when it's left during the last read", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 10_000 });
    http.disk = [[doc.path, serializeFlow(doc).text]];
    const p = runFlow(doc.path, { wait: true });
    await pass(9000);
    expect(out("a").journeyState).toBe("done");
    let answer: (spans: Span[]) => void = () => undefined;
    vi.mocked(api.otelSpans).mockImplementation(() => new Promise((r) => (answer = r)));
    await pass(1500);
    const trace = out("a").traceId!;
    await syncWorkspace("/other");
    answer([span(trace, "late", { status: "error" })]);
    const { journeys } = (await p)!;
    expect(journeys[0].stopped()).toBe(true);
  });

  it("one that was read to its end stays so when you leave after that", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 100 });
    const p = runFlow(doc.path, { wait: true });
    await pass(8000);
    const { journeys } = (await p)!;
    await syncWorkspace("/other");
    await pass(5000);
    expect(journeys[0].stopped()).toBe(false);
  });

  it("a request sent while its workspace was closed gets its spans if you are back in time", async () => {
    http.handler = async () => {
      await sleep(3000);
      return res(200, {});
    };
    const doc = setup([step({ id: "a", url: "{{gw}}/slow" }), step({ id: "b", url: "{{gw}}/next" })], { services: SERVICES, graceMs: 100 });
    http.disk = [[doc.path, serializeFlow(doc).text]];
    const p = runFlow(doc.path);
    await pass(1000);
    await syncWorkspace("/other");
    await pass(3000);
    expect(http.sent).toHaveLength(2);
    await syncWorkspace(ROOT);
    add(span(out("b").traceId!, "server"));
    await pass(3000);
    await p;
    expect(spanIds("b")).toEqual(["server"]);
    // Read just once, so there may be more.
    expect(out("b")).toMatchObject({ journeyState: "stopped", trace: { source: "otel" } });
    // Measured, not the 12 ms the response took.
    expect(records()[0].steps[1].hops).toEqual([{ alias: "gw", ms: 10, ok: true }]);
  });

  it("doesn't wait for a message that an earlier request sent", async () => {
    const doc = setup([step({ id: "a", method: "POST", url: "{{gw}}/drain" })]);
    await sendStep(doc.path, first(doc));
    const own = out("a").traceId!;
    const earlier = "e".repeat(32);
    // The receiver also returns the trace this one links back to, but not who read its other message.
    received[own] = [
      span(earlier, "orders", { kind: "producer" }),
      span(earlier, "emails", { kind: "producer" }),
      span(own, "drain", { kind: "consumer", links: [{ traceId: earlier, spanId: "orders" }] }),
    ];
    await pass(7000);
    expect(out("a").journeyState).toBe("done");
  });

  it("doesn't wait for what a worker does for another request it took on in the same go", async () => {
    const doc = setup([step({ id: "a", method: "POST", url: "{{gw}}/orders" })]);
    await sendStep(doc.path, first(doc));
    const own = out("a").traceId!;
    const batch = "b".repeat(32);
    const taken = (spanId: string, traceId: string, p: Partial<Span> = {}) =>
      span(batch, spanId, { kind: "consumer", service: "model", links: [{ traceId, spanId: "order" }], ...p });
    received[own] = [
      span(own, "order", { kind: "producer" }),
      taken("ours", own, { inProgress: true, durationMs: 0 }),
      taken("theirs", "e".repeat(32), { inProgress: true, durationMs: 0 }),
    ];
    await pass(20_000);
    expect(out("a").journeyState).toBe("live");
    received[own][1] = taken("ours", own);
    await pass(6500);
    expect(out("a").journeyState).toBe("done");
  });

  it("follows at most 20 requests at once, and the oldest one still gets the spans of its grace period", async () => {
    const steps = Array.from({ length: 22 }, (_, i) => step({ id: `s${i}`, url: "{{gw}}/x" }));
    const doc = setup(steps, { services: SERVICES, graceMs: 1000 });
    const p = runFlow(doc.path);
    await pass(400);
    expect(steps.map((s) => out(s.id).journeyState).filter((s) => s === "stopped")).toHaveLength(2);
    expect([out("s0").journeyState, out("s1").journeyState, out("s2").journeyState]).toEqual(["stopped", "stopped", "live"]);
    asked.mockClear();
    await pass(250);
    expect(new Set(asked.mock.calls.flat()).size).toBe(20);
    // Sent after the watch gave way, but before the log lines are matched.
    add(span(out("s0").traceId!, "server"));
    await pass(1000);
    await p;
    expect(spanIds("s0")).toEqual(["server"]);
    expect(records()[0].steps[0].hops).toEqual([{ alias: "gw", ms: 10, ok: true }]);
  });

  describe("the journey kept in run history", () => {
    const journey = (i = 0) => records()[0].steps[i].journey;
    const client = (trace: string, spanId: string, attributes: Record<string, string>, p: Partial<Span> = {}) =>
      span(trace, spanId, { kind: "client", parentSpanId: "server", startMs: 5, durationMs: 1, attributes: Object.entries(attributes), ...p });
    const emails = { "messaging.system": "aws_sqs", "messaging.destination.name": "emails" };

    it("is what happened and how long it took, and nothing else from the spans", async () => {
      const doc = setup([step({ id: "a", method: "POST", url: "{{gw}}/users" })], { services: SERVICES, graceMs: 300 });
      const p = runFlow(doc.path);
      await pass(20);
      const trace = out("a").traceId!;
      add(
        span(trace, "server", {
          durationMs: 41.6,
          attributes: Object.entries({ "http.request.method": "POST", "http.route": "/users", "user.email": "jo@example.com" }),
        }),
        client(trace, "set", { "db.system": "redis", "db.statement": "SET user:42 classified" }),
        client(
          trace,
          "insert",
          { "db.system": "postgresql", "db.statement": "INSERT INTO users(name) VALUES('Jo')" },
          { startMs: 7, status: "error", statusMessage: "duplicate key (name)=(Jo)" },
        ),
        client(
          trace,
          "ask",
          { "gen_ai.operation.name": "chat", "gen_ai.request.model": "gpt-4o", "gen_ai.input.messages": "Write to Jo", "gen_ai.output.messages": "Dear Jo" },
          { startMs: 9, durationMs: 20 },
        ),
        client(trace, "send", emails, { kind: "producer", startMs: 30 }),
      );
      await pass(400);
      await p;
      expect(journey()).toEqual([
        { service: "gw", kind: "received", text: "received POST /users", ms: 42, ok: true },
        { service: "gw", kind: "cache", text: "stored user:42 in redis", ms: 1, ok: true },
        { service: "gw", kind: "database", text: "saved in postgres (INSERT users)", ms: 1, ok: false },
        { service: "gw", kind: "model", text: "asked gpt-4o", ms: 20, ok: true },
        { service: "gw", kind: "sent", text: 'sent a message to "emails" (SQS)', ms: 1, ok: true },
        { service: "gw", kind: "wait", text: "nobody seen picking it up yet", ms: null, ok: true },
      ]);
      expect([...files.values()][0]).not.toMatch(/classified|jo@|Jo\b|duplicate|db\.|gen_ai/);
    });

    it("goes on with the work that came after the run was saved", async () => {
      const doc = setup([step({ id: "a", url: "{{gw}}/users" })], { services: SERVICES, graceMs: 300 });
      const p = runFlow(doc.path);
      await pass(20);
      const trace = out("a").traceId!;
      add(span(trace, "server"), client(trace, "send", emails, { kind: "producer" }));
      await pass(400);
      await p;
      expect(journey()!.map((l) => l.text)).toEqual(["server", 'sent a message to "emails" (SQS)', "nobody seen picking it up yet"]);
      const savedAt = run().historySavedAt!;
      // From the service that has the hop already, with the same time, so only the journey is news.
      add(client(trace, "work", emails, { kind: "consumer", parentSpanId: "send", startMs: 306, durationMs: 9 }));
      await pass(8000);
      expect(journey()!.slice(2)).toEqual([
        { service: "gw", kind: "wait", text: 'waited 300 ms in "emails"', ms: 300, ok: true },
        { service: "gw", kind: "picked-up", text: 'picked up a message from "emails" (SQS)', ms: 9, ok: true },
      ]);
      expect(run().historySavedAt).toBeGreaterThan(savedAt);
    });

    it("is kept for a request that got no answer, with its hops", async () => {
      http.handler = async () => {
        await sleep(3000);
        throw "Request to localhost:4000 timed out";
      };
      const doc = setup([step({ id: "a", url: "{{gw}}/slow" })], { services: SERVICES, graceMs: 300 });
      const p = runFlow(doc.path);
      await pass(100);
      const trace = out("a").traceId!;
      add(span(trace, "server", { service: "model", status: "error" }));
      await pass(3000);
      await p;
      expect(records()[0].steps[0]).toMatchObject({
        state: "error",
        hops: [{ alias: "model", ms: 10, ok: false }],
        journey: [{ service: "model", text: "server", ok: false }],
      });
      // Its own span is sent once it gives up, after the run.
      add(span(trace, "late", { startMs: 0, durationMs: 3500 }));
      await pass(8000);
      expect(records()[0].steps[0].hops.map((h) => h.alias)).toEqual(["gw", "model"]);
      expect(journey()).toHaveLength(2);
    });

    it("hides secrets, and what was extracted as a token, wherever a key or a path has them", async () => {
      http.handler = async (r) => (r.url.endsWith("/login") ? res(200, { t: "abcd/1234" }) : res(200, {}));
      const doc = setup([step({ id: "a", url: "{{gw}}/login", extract: [{ key: "accessToken", value: "body.t" }] }), step({ id: "b", url: "{{gw}}/verify" })], {
        services: SERVICES,
        graceMs: 300,
      });
      const p = runFlow(doc.path);
      await pass(50);
      const trace = out("b").traceId!;
      add(
        span(trace, "server", { attributes: Object.entries({ "http.request.method": "GET", "url.path": "/verify/abcd%2F1234" }) }),
        client(trace, "get", { "db.system": "redis", "db.statement": "GET session:s3cret-token" }),
        client(trace, "get-2", { "db.system": "redis", "db.statement": "GET token:abcd/1234" }),
      );
      await pass(400);
      await p;
      expect(journey(1)!.map((l) => l.text)).toEqual(["received GET /verify/••••••", "read session:•••••• from redis", "read token:•••••• from redis"]);
    });

    it("says how often a repeated command ran, and stops at 500 steps", async () => {
      const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 300 });
      const p = runFlow(doc.path);
      await pass(20);
      const trace = out("a").traceId!;
      const gets = Array.from({ length: 300 }, (_, i) => client(trace, `get${i}`, { "db.system": "redis", "db.statement": "GET a" }, { startMs: 10 + i }));
      const calls = Array.from({ length: 600 }, (_, i) =>
        span(trace, `call${i}`, { kind: "internal", parentSpanId: "server", startMs: 400 + i, durationMs: 1 }),
      );
      add(span(trace, "server", { durationMs: 2000 }), ...gets, ...calls);
      await pass(400);
      await p;
      expect(journey()![1]).toEqual({ service: "gw", kind: "cache", text: "read a from redis × 300", ms: 300, ok: true });
      expect(journey()).toHaveLength(500);
    });

    it("isn't there without spans", async () => {
      const doc = setup([step({ id: "a", url: "{{gw}}/jobs" })], { services: SERVICES, graceMs: 300 });
      const p = runFlow(doc.path);
      await pass(8000);
      await p;
      expect(records()[0].steps[0]).not.toHaveProperty("journey");
      expect(http.writes.filter(([path]) => path.startsWith("runs/"))).toHaveLength(1);
    });
  });

  describe("when no running service of the flow sends traces", () => {
    const noSdk = (...names: string[]) => useStore.setState((s) => ({ detected: s.detected.map((d) => (names.includes(d.name) ? { ...d, otel: false } : d)) }));
    /** Every journey state the step had while `act` went on. */
    const statesDuring = async (id: string, act: () => Promise<unknown>) => {
      const seen = new Set<string | undefined>();
      const unsub = useFlows.subscribe(() => seen.add(out(id)?.journeyState));
      await act();
      unsub();
      return [...seen];
    };

    it("never says it is listening, or that it stopped early", async () => {
      const steps = Array.from({ length: 25 }, (_, i) => step({ id: `s${i}`, url: "{{gw}}/x" }));
      const doc = setup(steps, { services: SERVICES, graceMs: 100 });
      http.disk = [[doc.path, serializeFlow(doc).text]];
      noSdk("gw", "model");
      const seen = await statesDuring("s0", async () => {
        const p = runFlow(doc.path);
        await pass(1000);
        await p;
        await syncWorkspace("/other");
        await pass(1000);
        await syncWorkspace(ROOT);
      });
      expect(out("s0").state).toBe("passed");
      expect(seen).toEqual([undefined]);
      expect(new Set(steps.map((s) => out(s.id).journeyState))).toEqual(new Set([undefined]));
    });

    it("goes by the flow's own services, and only by running ones", async () => {
      const doc = setup([step({ id: "a", url: "{{gw}}/x" })], { services: [SERVICES[0]] });
      noSdk("gw"); // "model" has one, but isn't part of this flow
      expect(await statesDuring("a", () => sendStep(doc.path, first(doc)))).toEqual([undefined]);

      const all = setup([step({ id: "a", url: "{{gw}}/x" })]);
      noSdk("gw");
      expect(await statesDuring("a", () => sendStep(all.path, first(all)))).toContain("live");
      useStore.setState((s) => ({ runtime: { ...s.runtime, [`${ROOT}/model`]: { status: "stopped" } } }));
      expect(await statesDuring("a", () => sendStep(all.path, first(all)))).not.toContain("live");
    });

    it("a service that only sends its Langfuse traces to Auxin is one that does", async () => {
      const doc = setup([step({ id: "a", url: "{{gw}}/x" })]);
      const set = (langfuseKeys: boolean, mode?: "receive" | "proxy") =>
        useStore.setState((s) => ({
          detected: s.detected.map((d) => ({ ...d, otel: false, langfuse: d.name === "model", langfuseKeys })),
          config: { ...s.config, workspaces: s.config.workspaces.map((w) => ({ ...w, overrides: { [`${ROOT}/model`]: { langfuse: mode } } })) },
        }));
      for (const [keys, mode] of [[false, "receive"] as const, [true, "proxy"] as const]) {
        // Its Langfuse traces go nowhere, or only to its own server.
        set(keys);
        expect(await statesDuring("a", () => sendStep(doc.path, first(doc))), mode).toEqual([undefined]);
        set(keys, mode);
        await sendStep(doc.path, first(doc));
        await pass(3000);
        expect(out("a").journeyState, mode).toBe("live");
        await pass(6500);
        expect(out("a").journeyState, mode).toBe("done");
      }
    });

    it("says so once a span comes anyway, as from a container set up by hand", async () => {
      const doc = setup([step({ id: "a", url: "{{gw}}/x" })]);
      noSdk("gw", "model");
      await sendStep(doc.path, first(doc));
      await pass(3000);
      expect(out("a").journeyState).toBeUndefined();
      add(span(out("a").traceId!, "late"));
      await pass(300);
      expect(out("a").journeyState).toBe("live");
      await pass(6500);
      expect(out("a").journeyState).toBe("done");
    });
  });

  it("reads nothing when the receiver is off or the flow sends no trace headers", async () => {
    const doc = setup([step({ id: "a", url: "{{gw}}/x" })], { injectHeaders: false });
    await sendStep(doc.path, first(doc));
    await pass(1000);
    expect(out("a")).toMatchObject({ state: "passed", tracing: false });
    useStore.setState({ otel: { port: null, fallback: false, error: "taken", spans: 0 } });
    const doc2 = setup([step({ id: "a", url: "{{gw}}/x" })]);
    await sendStep(doc2.path, first(doc2));
    await pass(1000);
    expect(out("a").journeyState).toBeUndefined();
    expect(asked).not.toHaveBeenCalled();
  });

  it("keeps the spans of a request that got no answer", async () => {
    http.handler = async () => {
      await sleep(3000);
      throw "Request to localhost:4000 timed out";
    };
    const doc = setup([step({ id: "a", url: "{{gw}}/slow" })]);
    const p = sendStep(doc.path, first(doc));
    await pass(100);
    add(span(out("a").traceId!, "stuck"));
    await pass(3000);
    await p;
    expect(out("a")).toMatchObject({ state: "error", journeyState: "live" });
    expect(spanIds("a")).toEqual(["stuck"]);
    await pass(6500);
    expect(out("a").journeyState).toBe("done");
  });
});

describe("running in another environment", () => {
  it("uses that environment's values and network rules, records it, and leaves the active one alone", async () => {
    http.handler = async () => res(200, {});
    const doc = setup([step({ id: "a", url: "{{gw}}/x/{{region}}" })]);
    useFlows.setState((s) => ({
      envs: {
        ...s.envs,
        staging: {
          ...parseEnv("staging"),
          vars: { region: "US" },
          baseUrls: { gw: "https://staging.example.com" },
          network: { allowPrivate: false, allowHosts: ["*.example.com"] },
        },
      },
    }));
    await runFlow(doc.path, { env: "staging" });
    expect(http.sent[0].url).toBe("https://staging.example.com/x/US");
    expect(http.sent[0].policy).toMatchObject({ env: "staging", allowPrivate: false });
    expect(useFlows.getState().runs[doc.path].env).toBe("staging");
    expect(JSON.parse(http.writes.find(([p]) => p.startsWith("runs/"))![1]).env).toBe("staging");
    expect(activeEnvName()).toBe("local");
  });
});

describe("switching workspaces", () => {
  it("a run keeps going in its own workspace, and its results are there when you come back", async () => {
    http.handler = async () => {
      await sleep(80);
      return res(200, {});
    };
    const doc = setup([step({ id: "a", url: "{{gw}}/slow" }), step({ id: "b", url: "{{gw}}/next" })]);
    http.disk = [[doc.path, serializeFlow(doc).text]];
    const write = vi.mocked(api.auxinWrite);
    write.mockClear();
    const p = runFlow(doc.path);
    await sleep(20);
    await syncWorkspace("/other");
    // The other workspace starts clean: nothing of the first one's run shows there.
    expect(useFlows.getState().root).toBe("/other");
    expect(useFlows.getState().runs[doc.path]).toBeUndefined();
    await p;
    expect(http.sent).toHaveLength(2);
    // History went to the workspace the run belongs to.
    expect(write.mock.calls.filter(([, path]) => path.startsWith("runs/e2e/")).map(([root]) => root)).toEqual([ROOT]);
    // Nothing of it was written into the other workspace.
    expect(write.mock.calls.filter(([root]) => root === "/other")).toEqual([]);
    await syncWorkspace(ROOT);
    expect(useFlows.getState().runs[doc.path]).toMatchObject({ status: "passed" });
    expect(out("a").state).toBe("passed");
    expect(out("b").state).toBe("passed");
  });
});

describe("saving to the right workspace", () => {
  it("a map edit made just before switching is saved to the workspace it was made in", async () => {
    setup([step({ id: "a", url: "{{gw}}/x" })]);
    const write = vi.mocked(api.auxinWrite);
    write.mockClear();
    editTopology((t) => ({ ...t, positions: { gw: { x: 1, y: 2 } } }));
    await syncWorkspace("/other");
    await sleep(400);
    const topo = write.mock.calls.filter(([, path]) => path === "topology.json");
    expect(topo.map(([root]) => root)).toEqual([ROOT]);
    expect(JSON.parse(topo[0][2]).positions).toEqual({ gw: { x: 1, y: 2 } });
  });

  it("an environment saved for a workspace you've left goes to that workspace, not the open one", async () => {
    setup([step({ id: "a", url: "{{gw}}/x" })]);
    await syncWorkspace("/other");
    const write = vi.mocked(api.auxinWrite);
    write.mockClear();
    await saveEnvIn(ROOT, { ...parseEnv("local"), vars: { region: "EU-2" } });
    expect(write.mock.calls.map(([root, path]) => [root, path])).toEqual([[ROOT, "env/local.json"]]);
    expect(useFlows.getState().envs.local).toBeUndefined();
    expect(sliceOf(ROOT)?.envs.local.vars).toEqual({ region: "EU-2" });
  });

  it("a topology.json that won't parse is never written over, and old flow links wait in their files", async () => {
    vi.mocked(api.auxinRead).mockImplementation(async (_root: string, path: string) => (path === "topology.json" ? "<<<<<<< HEAD\n{}" : "{}"));
    http.disk = [
      [
        "flows/old.flow.json",
        JSON.stringify({
          version: 1,
          name: "Old",
          services: [
            { ref: "gw", alias: "gw" },
            { ref: "model", alias: "model" },
          ],
          directions: [{ from: "gw", to: "model", confirmed: true }],
          steps: [],
        }),
      ],
    ];
    const write = vi.mocked(api.auxinWrite);
    await syncWorkspace(null);
    write.mockClear();
    await syncWorkspace(ROOT);
    await sleep(50);
    expect(useMap.getState().broken).toBeTruthy();
    editTopology((t) => ({ ...t, positions: { gw: { x: 9, y: 9 } } }));
    await sleep(400);
    expect(write.mock.calls.filter(([, path]) => path === "topology.json")).toEqual([]);
    // The flow keeps its links until the map can take them.
    expect(write.mock.calls.filter(([, path]) => path === "flows/old.flow.json")).toEqual([]);
    vi.mocked(api.auxinRead).mockImplementation(async () => "{}");
  });
});

describe("map discovery across a workspace switch", () => {
  it("a scan still running for the old workspace doesn't block or leak into the new one", async () => {
    setup([]);
    const pending: Record<string, (d: unknown) => void> = {};
    vi.mocked(api.discoverTopology).mockImplementation((root: string) => new Promise((r) => (pending[root] = r as never)));
    useMap.setState({ root: null, discovery: null, discovering: false });
    useFlows.setState({ root: "/a" });
    await loadTopology("/a");
    expect(useMap.getState().discovering).toBe(true);

    useFlows.setState({ root: "/b" });
    await loadTopology("/b");
    expect(Object.keys(pending)).toEqual(["/a", "/b"]);
    expect(useMap.getState().discovering).toBe(true);

    pending["/a"]({ nodes: [{ key: "a-only" }], edges: [] });
    await sleep(0);
    expect(useMap.getState()).toMatchObject({ root: "/b", discovery: null, discovering: true });

    pending["/b"]({ nodes: [], edges: [] });
    await sleep(0);
    expect(useMap.getState()).toMatchObject({ discovery: { nodes: [], edges: [] }, discovering: false });
    vi.mocked(api.discoverTopology).mockImplementation(async () => ({ nodes: [], edges: [] }) as never);
  });
});

describe("environment files that can't be read", () => {
  it("are never written over, by a new flow or by a save", async () => {
    setup([]);
    http.disk = [
      ["env/local.json", "<<<<<<< HEAD\n{}"],
      ["env/local.secret.json", JSON.stringify({ secrets: { token: "keep-me" } })],
    ];
    await syncWorkspace(null);
    await syncWorkspace(ROOT);
    expect(useFlows.getState().broken["env/local.json"]).toBeTruthy();
    http.writes = [];
    await createFlow("Fresh");
    await saveEnv(parseEnv("local"));
    expect(http.writes.map(([p]) => p)).toEqual(["flows/fresh.flow.json"]);
  });
});

describe("the flow schema in each project", () => {
  const schemaWrites = (root: string) => vi.mocked(api.auxinWrite).mock.calls.filter(([r, p]) => r === root && p === "schema/flow-2.json");

  it("is written with the first flow saved, then left alone, and updated when it differs", async () => {
    setup([]);
    vi.mocked(api.auxinWrite).mockClear();
    await writeTo("/fresh", "flows/a.flow.json", "{}");
    await writeTo("/fresh", "flows/b.flow.json", "{}");
    await sleep(0);
    expect(schemaWrites("/fresh")).toHaveLength(1);
    expect(JSON.parse(schemaWrites("/fresh")[0][2])).toEqual(flowSchema);

    // Already up to date: not rewritten. Env files alone don't write it.
    vi.mocked(api.auxinRead).mockImplementationOnce(async () => schemaWrites("/fresh")[0][2]);
    await writeTo("/current", "flows/a.flow.json", "{}");
    await writeTo("/noflows", "env/local.json", "{}");
    await sleep(0);
    expect(schemaWrites("/current")).toHaveLength(0);
    expect(schemaWrites("/noflows")).toHaveLength(0);
  });
});
