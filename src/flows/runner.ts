/**
 * Sending requests and running flows (docs/flows-spec.md §3, §5, §6): variables
 * from earlier responses, polling, checks, extraction, trace headers, the trace
 * itself (followed until its work goes quiet), run history, and the connection
 * sampler during runs.
 */
import { api, type HttpResponse, type Span } from "../lib/api";
import { getLogs } from "../state/logs";
import { selectServices, serviceForSpan, toast, tracesReachAuxin, useStore } from "../state/store";
import { hiddenValues, mask, prepareRequest, redactBody, redactHeaders, redactText, runHttpStep, runItems, validateFlow, type Issue } from "./engine";
import type { CheckResult } from "./eval";
import { serviceKey } from "../map/model";
import { knownNodes, recordObserved } from "../map/store";
import { buildJourney, failedWork, type JourneyKind, type JourneyStep } from "./journey";
import { spanHops, spanLinks } from "./spans";
import { namesNoQueue, targetNode } from "./targets";
import { allSteps, DEFAULT_NETWORK, mapSteps, parseFlow, serializeFlow, slugify, type FlowDoc, type FlowStep, type KV } from "./model";
import { activeEnvName, rk, serviceIdFor, servicePorts, sliceOf, updateSlice, useFlows, varSources, writeTo } from "./store";
import type { VarSources } from "./vars";
import { computeTrace, correlationValues, isCorrelationValue, type Hop, type TraceResult, type TraceService } from "./trace";
import { hasUnreadMessages, mergeSpans, ownSpans, watchTrace, type JourneyState } from "./watch";

export type StepState = "queued" | "sending" | "polling" | "passed" | "failed" | "error" | "skipped" | "cancelled";

export interface StepOutcome {
  state: StepState;
  reqId: string;
  sentAt: number;
  finishedAt?: number;
  /** What actually went out, with secrets masked. */
  method: string;
  url: string;
  headers: [string, string][];
  /** The request body or message as sent, masked the same way; none for a file body. */
  body?: string;
  tries?: number;
  /** Attempts under the request's retry rule, and the one about to be sent while waiting. */
  attempts?: number;
  retrying?: { attempt: number; of: number };
  res?: HttpResponse;
  error?: string;
  /** Port of the target when the connection failed, to offer starting its service. */
  refusedPort?: number;
  /** A {{service}} that couldn't resolve because its port isn't known yet. */
  missingService?: string;
  checks: CheckResult[];
  extracted: KV[];
  requestId?: string;
  traceId?: string;
  /** Log lines are matched after the grace period; `tracing` covers that wait. */
  tracing?: boolean;
  trace?: TraceResult;
  /** OpenTelemetry spans of this step's trace and the traces linked to it, growing while `journeyState` is live. */
  spans?: Span[];
  /** Whether spans are still being collected; none while no span came and no running service of the flow sends any. */
  journeyState?: JourneyState;
}

export interface FlowRunState {
  runId: string;
  status: "running" | "passed" | "failed" | "cancelled";
  /** The lane each if block took in this run. */
  branches?: Record<string, "then" | "else">;
  /** The run this one replays. */
  replayOf?: string;
  startedAt: number;
  finishedAt?: number;
  env: string;
  /** When a run of this flow was last written to its history; not always this run. */
  historySavedAt?: number;
}

const get = useFlows.getState;

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
const newId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * Outcomes are keyed by `rk(path, stepId)` within a workspace. Sends and runs
 * write to the workspace they started in, even after you switch to another.
 */
function setOutcome(root: string, key: string, o: StepOutcome) {
  updateSlice(root, (s) => ({ responses: { ...s.responses, [key]: o } }));
}

function patchOutcome(root: string, key: string, reqId: string, patch: Partial<StepOutcome>) {
  const cur = sliceOf(root)?.responses[key];
  if (cur?.reqId === reqId) setOutcome(root, key, { ...cur, ...patch });
}

/* ---------- one request ---------- */

interface ExecContext {
  /** The workspace this send or run belongs to. */
  root: string;
  /** The environment this send or run uses. */
  env: string;
  /** Variable sources when it started; used if you've since switched workspace. */
  base: VarSources;
  extra: Record<string, string>;
  jar: string;
  cancelled: () => boolean;
  /** Called with each in-flight HTTP id so a run can cancel it. */
  onInflight?: (id: string | null) => void;
  /** Called as the request is sent, so a run can record its trace. */
  onFollow?: (f: Follow) => void;
  /** Given by a run that is waited for: whether all its requests are over. */
  runOver?: () => boolean;
}

/** Sends a step through the engine and mirrors its progress into the UI state. */
async function execute(doc: FlowDoc, step: FlowStep, ctx: ExecContext): Promise<StepOutcome> {
  const key = rk(doc.path, step.id);
  const src = sources(ctx, doc);
  const reqId = newId();
  const req = prepareRequest(step, src, doc.injectHeaders);
  const shown = {
    method: req.method,
    url: mask(req.url, req.usedSecrets, src),
    headers: req.headers.map(([k, v]): [string, string] => [k, mask(v, req.usedSecrets, src)]),
    body: req.body.kind === "file" ? undefined : mask(req.bodyText, req.usedSecrets, src),
  };
  const base: StepOutcome = {
    state: "sending",
    reqId,
    sentAt: Date.now(),
    ...shown,
    checks: [],
    extracted: [],
    requestId: req.requestId,
    traceId: req.traceId,
  };

  if (req.missing.length) {
    const missing = req.missing;
    const names = missing.map((m) => `{{${m}}}`).join(", ");
    const svc = missing.map((m) => serviceWithoutPort(doc, m)).find(Boolean);
    const earlier = missing.filter((m) => allSteps(doc.steps).some((st) => st.extract.some((e) => e.key === m)));
    const error = svc
      ? `Not sent: ${portUnknown(svc)}`
      : earlier.length
        ? `Not sent: ${earlier.map((m) => `{{${m}}}`).join(", ")} comes from an earlier request. Send that one first, or press Run flow.`
        : `Not sent: ${names} ${missing.length > 1 ? "have" : "has"} no value in “${ctx.env}”. Add ${missing.length > 1 ? "them" : "it"} under Environment.`;
    const o: StepOutcome = { ...base, state: "error", finishedAt: Date.now(), error, missingService: svc };
    setOutcome(ctx.root, key, o);
    return o;
  }

  setOutcome(ctx.root, key, base);
  const follow = followTrace(ctx.root, doc, key, base, ctx.runOver);
  ctx.onFollow?.(follow);
  const envName = ctx.env;
  const env = sliceOf(ctx.root)?.envs[envName];
  const result = await runHttpStep(
    step,
    req,
    { reqId, jar: ctx.jar, insecureTls: env?.insecureTls ?? false, root: ctx.root, policy: { ...(env?.network ?? DEFAULT_NETWORK), env: envName } },
    {
      send: api.httpSend,
      cancelled: ctx.cancelled,
      sleep,
      onPoll: ({ tries, res }) => patchOutcome(ctx.root, key, reqId, res ? { res, tries } : { state: "polling", tries }),
      onRetry: ({ attempt, of, last }) =>
        patchOutcome(ctx.root, key, reqId, {
          state: "sending",
          retrying: { attempt, of },
          res: last.res,
          error: last.error ? mask(last.error, req.usedSecrets, src) : undefined,
        }),
      onInflight: ctx.onInflight,
    },
  ).finally(() => (follow.responded = true));

  const latest = sliceOf(ctx.root)?.responses[key];
  const current = latest?.reqId === reqId ? latest : base;
  const o: StepOutcome = { ...current, ...result, retrying: undefined, finishedAt: Date.now() };
  // Error text can echo the URL (and any secret resolved into it).
  if (o.error) o.error = mask(o.error, req.usedSecrets, src);
  if (o.state !== "cancelled" && (o.res || o.state === "error")) o.tracing = !!o.res;
  setOutcome(ctx.root, key, o);
  // Only secrets this request used, and long enough to be distinctive.
  if (o.res)
    follow.matched = matchLogs(
      follow,
      ctx.root,
      doc,
      step,
      o,
      req.bodyText,
      req.usedSecrets.map((n) => src.secrets[n]).filter((v) => v && v.length >= 4),
      ctx.env,
    );
  return o;
}

/** Variable sources for a step: live while its workspace is open, else as they were when it started. */
function sources(ctx: ExecContext, doc: FlowDoc): VarSources {
  return get().root === ctx.root ? varSources(doc, ctx.extra, ctx.env) : { ...ctx.base, extra: ctx.extra };
}

/** The service a `{{name}}` refers to when it has no URL because its port isn't known yet. */
function serviceWithoutPort(doc: FlowDoc, name: string): string | undefined {
  const services = selectServices(useStore.getState());
  const ref = doc.services.find((f) => f.alias === name)?.ref;
  return (services.find((x) => x.name === name) ?? (ref ? services.find((x) => x.id === serviceIdFor(ref)) : undefined))?.name;
}

const portUnknown = (svc: string) => `Auxin doesn't know ${svc}'s port yet. Start it once and its port is remembered, or set its URL under Environment.`;

/** What would stop this flow from running, checked without sending anything. */
export function flowIssues(doc: FlowDoc, envName = activeEnvName()): Issue[] {
  return validateFlow(doc.steps, {
    src: varSources(doc, {}, envName),
    envName,
    explain: (name) => {
      const svc = serviceWithoutPort(doc, name);
      return svc ? portUnknown(svc) : undefined;
    },
  });
}

/* ---------- tracing ---------- */

/**
 * One send's trace while it's collected. Kept apart from the step's outcome, which
 * the next send replaces, so a run can still record what its own requests did.
 */
interface Follow {
  traceId?: string;
  spans: Span[];
  /** The services in its spans. A request without a response has these and no `trace`. */
  hops: Hop[];
  /** Set once the log lines are matched; its hops come from the spans when there are any. */
  trace?: TraceResult;
  /** Log lines are matched, or were skipped. */
  matched: Promise<void>;
  /** The request is over, with a response or without one. */
  responded: boolean;
  /**
   * "live" while its spans are read, then how that ended; none when there was nothing to read. "stopped" means not
   * followed to the end: the step was sent again, newer requests needed the room, or its workspace wasn't open.
   */
  state?: JourneyState;
  /** No more spans will be added. */
  ended: Promise<void>;
}

/** Requests whose spans are being read, oldest first, by workspace and step. Without those of a run that is waited for. */
const watching = new Map<string, Follow>();
const MAX_WATCHES = 20;

function dropWatch(id: string) {
  const f = watching.get(id);
  if (f) f.state = "stopped";
  watching.delete(id);
}

/**
 * Reads a request's spans from the moment it's sent, so a slow one shows progress, until its work goes quiet (§5.0).
 * With `runOver` not before that either: a later request may be what gives the work its time. Nothing else ends it then,
 * because how the run went depends on it.
 */
function followTrace(root: string, doc: FlowDoc, key: string, o: StepOutcome, runOver?: () => boolean): Follow {
  const { traceId } = o;
  const f: Follow = { traceId, spans: [], hops: [], matched: Promise.resolve(), responded: false, ended: Promise.resolve() };
  const id = `${root}\u0000${key}`;
  dropWatch(id);
  if (!traceId || !useStore.getState().otel?.port) return f;
  if (get().root !== root) {
    // Not followed, but its spans are read with its log lines if the workspace is open again by then.
    f.state = "stopped";
    return f;
  }
  if (!runOver) {
    if (watching.size >= MAX_WATCHES) dropWatch(watching.keys().next().value!);
    watching.set(id, f);
  }
  // Without OpenTelemetry there's nothing to listen for, so nothing is said until a span comes after all.
  const expected = sendsSpans(doc);
  const setState = (journeyState: JourneyState) => {
    f.state = journeyState;
    if (expected || f.spans.length) patchOutcome(root, key, o.reqId, { journeyState });
  };
  setState("live");
  let revision: number | undefined;
  f.ended = watchTrace({
    fetch: async () => {
      const latest = await api.otelRevision([traceId]);
      if (latest === revision) return [];
      const spans = await api.otelSpans([traceId]);
      revision = latest;
      return spans;
    },
    onSpans: (spans) => addSpans(f, root, doc, key, o, spans),
    pending: (spans) => hasUnreadMessages(ownSpans(spans, traceId), [traceId]),
    responded: () => f.responded && (!runOver || runOver()),
    // Spans are matched to the services of the open workspace, so leaving it ends this for good.
    cancelled: () => {
      if (get().root !== root) f.state = "stopped";
      return f.state === "stopped";
    },
    sleep,
    now: Date.now,
  })
    .then(setState)
    .finally(() => watching.get(id) === f && watching.delete(id));
  return f;
}

/** Whether a running service of this flow is set to send its spans to Auxin. */
function sendsSpans(doc: FlowDoc): boolean {
  const s = useStore.getState();
  const flowIds = new Set(doc.services.map((f) => serviceIdFor(f.ref)));
  // Without a service map, every running service counts as part of the flow.
  return selectServices(s).some((x) => tracesReachAuxin(x) && s.runtime[x.id]?.status === "running" && (!flowIds.size || flowIds.has(x.id)));
}

function addSpans(f: Follow, root: string, doc: FlowDoc, key: string, o: StepOutcome, spans: Span[]) {
  f.spans = spans;
  f.hops = spanHops(spans, (name) => flowServiceNamed(doc, name));
  if (f.trace) f.trace = withSpanHops(f.trace, f.hops);
  patchOutcome(root, key, o.reqId, { spans, journeyState: f.state, ...(f.trace ? { trace: f.trace } : {}) });
  observeSpans(root, spans, o);
}

/** Spans, when the services send them, replace the log hops with measured ones. The same hops keep the same trace, so nothing drawn from it is redrawn. */
function withSpanHops(trace: TraceResult, hops: Hop[]): TraceResult {
  return !hops.length || (trace.source === "otel" && sameHops(hops, trace.hops)) ? trace : { ...trace, hops, source: "otel" };
}

const sameHops = (a: Pick<Hop, "alias" | "ms" | "ok">[], b: Pick<Hop, "alias" | "ms" | "ok">[]) =>
  a.length === b.length && a.every((h, i) => h.alias === b[i].alias && h.ms === b[i].ms && h.ok === b[i].ok);

/** The last read of a request's spans can't be made, as its workspace isn't open any more: nobody saw how its work ended. */
function endUnseen(f: Follow, root: string, key: string, reqId: string) {
  if (!f.state) return;
  f.state = "stopped";
  if (sliceOf(root)?.responses[key]?.journeyState) patchOutcome(root, key, reqId, { journeyState: f.state });
}

/** Waits the grace period (late log lines), then matches lines (§5). */
async function matchLogs(f: Follow, root: string, doc: FlowDoc, step: FlowStep, o: StepOutcome, requestBody: string, secretValues: string[], envName: string) {
  const key = rk(doc.path, step.id);
  await sleep(doc.graceMs);
  // Logs, services and spans on screen belong to the open workspace; a run left running elsewhere goes without a trace.
  if (get().root !== root) {
    endUnseen(f, root, key, o.reqId);
    return patchOutcome(root, key, o.reqId, { tracing: false });
  }
  const s = useStore.getState();
  const services = selectServices(s);
  const flowIds = new Set(doc.services.map((f) => serviceIdFor(f.ref)));
  const aliasOf = (id: string) => doc.services.find((f) => serviceIdFor(f.ref) === id)?.alias ?? services.find((x) => x.id === id)?.name ?? id;
  const { portToService } = servicePorts(doc, envName);
  let entry: string | undefined;
  try {
    const port = Number(new URL(o.url.replace("••••••", "x")).port || 0);
    const name = portToService[port];
    entry = name ? (services.find((x) => x.name === name)?.id ?? [...flowIds].find((id) => aliasOf(id) === name)) : undefined;
  } catch {
    entry = undefined;
  }
  const tsvcs: TraceService[] = services.map((x) => ({
    id: x.id,
    alias: aliasOf(x.id),
    // Without a service map, every running service counts as part of the flow.
    inFlow: flowIds.size ? flowIds.has(x.id) : s.runtime[x.id]?.status === "running",
    managed: !s.runtime[x.id]?.external && (!!s.runtime[x.id] || getLogs(x.id).length > 0),
  }));
  const linesByService: Record<string, ReturnType<typeof getLogs>> = {};
  for (const x of tsvcs) if (x.managed) linesByService[x.id] = getLogs(x.id);
  const ports = Object.keys(portToService).map(Number);
  const trace = computeTrace({
    requestId: o.requestId ?? "\u0000none",
    traceId: o.traceId ?? "",
    windowStart: o.sentAt - 50,
    windowEnd: (o.finishedAt ?? Date.now()) + doc.graceMs,
    entry,
    responseMs: o.res?.totalMs,
    services: tsvcs,
    linesByService,
    // Secrets never become match values (they'd show in "Matched by").
    values: correlationValues({
      url: o.url,
      requestBody,
      responseBody: o.res?.bodyText,
      extracted: o.extracted.map((e) => e.value).filter((v) => isCorrelationValue(v, new Set(ports))),
      ports,
    }).filter((v) => !secretValues.some((sv) => sv && (v.includes(sv) || sv.includes(v)))),
  });
  f.trace = withSpanHops(trace, f.hops);
  patchOutcome(root, key, o.reqId, { tracing: false, trace: f.trace });
  observe(root, doc, trace.traffic, "traffic", (from, to) => `Request ${o.requestId} was logged by ${from}, then by ${to}`);
  // Once its spans are no longer read (stopped, or quiet before a long grace period ended), more may have come since, so read once more.
  if (f.state && f.state !== "live" && o.traceId) {
    const read = await api.otelSpans([o.traceId]).catch(() => []);
    if (get().root !== root) return endUnseen(f, root, key, o.reqId);
    const spans = mergeSpans(f.spans, read);
    if (spans !== f.spans) addSpans(f, root, doc, key, o, spans);
  }
}

/** The flow service a span's `service.name` belongs to: its own OTEL_SERVICE_NAME, else its name in Auxin. */
function flowServiceNamed(doc: FlowDoc, name: string): { id: string; alias: string } | undefined {
  const svc = serviceForSpan(selectServices(useStore.getState()), name);
  if (!svc) return undefined;
  const fs = doc.services.find((f) => serviceIdFor(f.ref) === svc.id);
  return { id: svc.id, alias: fs?.alias ?? svc.name };
}

const journeys = new WeakMap<Span[], JourneyStep[]>();
/** A request's journey so far. Kept for as long as its spans are the same, because the maps and the run history all read it. */
export function journeyOf({ spans, traceId }: Pick<StepOutcome, "spans" | "traceId">): JourneyStep[] {
  if (!spans) return [];
  if (!journeys.has(spans)) journeys.set(spans, buildJourney(spans, traceId ? [traceId] : []));
  return journeys.get(spans)!;
}

/** What the spans prove goes to the project map, by service folder: links between services, the databases, caches and queues each one used, and the providers of the models it asked. */
function observeSpans(root: string, spans: Span[], { requestId = "a request", traceId }: StepOutcome) {
  if (!spans.length || get().root !== root) return;
  const services = selectServices(useStore.getState());
  const key = (name: string) => {
    const svc = serviceForSpan(services, name);
    return svc ? serviceKey(svc, root) : undefined;
  };
  const nodes = knownNodes();
  const used = journeyOf({ spans, traceId }).flatMap(({ kind, service, target }) => {
    const from = key(service);
    // Of the outside calls only those to a model: until the rest of its spans arrive, any other can be a call to a
    // service here, or how a message was sent.
    if (!from || !target || (target.kind === "external" && kind !== "model") || namesNoQueue(target)) return [];
    const node = targetNode(target, nodes);
    const what = target.kind === "queue" ? `queue ${target.label}` : target.label;
    return [
      { from, to: node.key, source: "otel" as const, detail: `${service} ${kind === "model" ? "asked" : "used"} ${what} in the spans of ${requestId}`, node },
    ];
  });
  // Two services that use one queue have it between them, so there is no link past it for a message.
  const queuesOf = (from: string) => used.filter((u) => u.from === from && u.node.kind === "queue").map((u) => u.to);
  const direct = spanLinks(spans).flatMap(({ from: a, to: b, isCall }) => {
    const [from, to] = [key(a), key(b)];
    if (!from || !to || (!isCall && queuesOf(from).some((q) => queuesOf(to).includes(q)))) return [];
    return [{ from, to, source: "otel" as const, detail: `${isCall ? `${a} called ${b}` : `${b} did work for ${a}`} in the spans of ${requestId}` }];
  });
  recordObserved(root, [...direct, ...used]);
}

/** Hands links a run showed (by alias) to the project map (by service folder). */
function observe(root: string, doc: FlowDoc, pairs: [string, string][], source: "traffic" | "connection", detail: (from: string, to: string) => string) {
  const ref = (alias: string) => doc.services.find((f) => f.alias === alias)?.ref;
  recordObserved(
    root,
    pairs.flatMap(([a, b]) => (ref(a) && ref(b) ? [{ from: ref(a)!, to: ref(b)!, source, detail: detail(a, b) }] : [])),
  );
}

/* ---------- single send ---------- */

const sessionJar = (path: string) => `flow:${get().root}:${path}`;
/** In-flight HTTP id per single send, keyed by `rk(path, step)`. */
const inflight = new Map<string, string>();

export function isBusy(path: string, stepId: string): boolean {
  const st = get().responses[rk(path, stepId)]?.state;
  return st === "sending" || st === "polling";
}

export async function sendStep(path: string, step: FlowStep) {
  const doc = get().flows[path];
  // One request at a time per step, and never alongside a run of the same flow.
  if (!doc || isRunning(path) || isBusy(path, step.id)) return;
  const key = rk(path, step.id);
  const root = get().root!;
  const env = activeEnvName();
  cancelledSteps.delete(key);
  const o = await execute(doc, step, {
    root,
    env,
    base: varSources(doc, {}, env),
    extra: get().extracted[path] ?? {},
    jar: sessionJar(path),
    cancelled: () => cancelledSteps.has(key),
    onInflight: (id) => {
      if (id) inflight.set(key, id);
      else inflight.delete(key);
    },
  });
  cancelledSteps.delete(key);
  // Values from a single send feed later sends, so steps can be tried one by one.
  if (o.extracted.length)
    updateSlice(root, (s) => ({
      extracted: { ...s.extracted, [path]: { ...s.extracted[path], ...Object.fromEntries(o.extracted.map((e) => [e.key, e.value])) } },
    }));
}

const cancelledSteps = new Set<string>();

/** Cancels a single send; during a run, cancels the run instead. */
export function cancelStep(path: string, stepId: string) {
  if (isRunning(path)) return cancelRun(path);
  const key = rk(path, stepId);
  if (!isBusy(path, stepId)) return;
  cancelledSteps.add(key);
  const id = inflight.get(key);
  if (id) void api.httpCancel(id);
}

/* ---------- running a flow ---------- */

const runCancel = new Map<string, () => void>();

export function isRunning(path: string): boolean {
  return get().runs[path]?.status === "running";
}

/** What a run did, for whoever waits for it. */
export interface FinishedRun {
  record: RunRecord;
  /** What each request that was sent led to so far. Once it has `ended`, the lines, what failed and the record are final: `stopped` if not all of it was seen. */
  journeys: { step: string; lines: () => JourneyLine[]; failed: () => FailedWork[]; stopped: () => boolean; ended: Promise<void> }[];
}

export interface RunOptions {
  /** Runs the flow as it was saved in that run. */
  replay?: RunRecord;
  /** Runs it in another environment without changing the one picked in the top bar. */
  env?: string;
  /** Stops the run, as Stop does. */
  signal?: AbortSignal;
  /** For a caller that waits until each journey has ended: follows them all until then, also while the run goes on. */
  wait?: boolean;
  /** Called with each request's outcome, also when it isn't sent. */
  onStep?: (step: FlowStep, o: StepOutcome) => void;
}

/** Runs a flow, and returns once its record is saved; nothing if it can't run now. */
export async function runFlow(path: string, opts: RunOptions = {}): Promise<FinishedRun | undefined> {
  const replay = opts.replay;
  const current = get().flows[path];
  // A replay runs the flow as it was saved in that run.
  const doc = replay?.snapshot ? parseFlow(path, JSON.stringify(replay.snapshot), get().root ?? "") : current;
  if (!doc || !doc.steps.length || isRunning(path)) return;
  const steps = allSteps(doc.steps);
  // A single send still in flight would overwrite its step's result mid-run.
  if (steps.some((st) => isBusy(path, st.id))) {
    toast("info", "A request in this flow is still sending", "Wait for it, or cancel it, then run the flow.");
    return;
  }
  const env = opts.env ?? activeEnvName();
  const errors = flowIssues(doc, env).filter((i) => i.level === "error");
  if (errors.length) {
    toast("error", errors.length === 1 ? "Fix this before running the flow" : `Fix ${errors.length} problems before running the flow`, errors[0].message);
    return;
  }
  const runId = newId();
  const startedAt = Date.now();
  const root = get().root!;
  const base = varSources(doc, {}, env);
  let cancelled = false;
  const inflightIds = new Set<string>();
  const cancel = () => {
    cancelled = true;
    inflightIds.forEach((id) => void api.httpCancel(id));
  };
  runCancel.set(runKey(root, path), cancel);
  opts.signal?.addEventListener("abort", cancel);
  updateSlice(root, (s) => ({
    runs: { ...s.runs, [path]: { runId, status: "running", startedAt, env, branches: {}, replayOf: replay?.runId } },
    responses: {
      ...s.responses,
      ...Object.fromEntries(
        steps.map((st) => [
          rk(path, st.id),
          { state: "queued", reqId: `${runId}-q`, sentAt: startedAt, method: st.method, url: st.url, headers: [], checks: [], extracted: [] } as StepOutcome,
        ]),
      ),
    },
  }));

  const stopSampler = startConnectionSampler(path, root);
  const jar = `run:${runId}`;
  const extra: Record<string, string> = {};
  /** Each request's trace, by step id. */
  const follows = new Map<string, Follow>();
  // Each request as it was sent, so the record's snapshot (what Replay runs) matches what this run did.
  const sentAs = new Map<string, FlowStep>();
  let over = false;
  const { outcomes, branches, status } = await runItems<StepOutcome>(doc.steps, {
    run: async (step) => {
      // Edits made while running apply to requests not sent yet (not in a replay).
      const live = sliceOf(root)?.flows[path];
      const latest = (!replay && allSteps(live?.steps ?? []).find((s) => s.id === step.id)) || step;
      sentAs.set(step.id, latest);
      let mine: string | null = null;
      const runDoc = replay ? doc : (live ?? doc);
      const o = await execute(runDoc, latest, {
        root,
        env,
        base,
        extra,
        jar,
        cancelled: () => cancelled,
        onInflight: (id) => {
          if (mine) inflightIds.delete(mine);
          mine = id;
          if (id) inflightIds.add(id);
        },
        onFollow: (f) => follows.set(step.id, f),
        runOver: opts.wait ? () => over : undefined,
      });
      for (const e of o.extracted) extra[e.key] = e.value;
      opts.onStep?.(latest, o);
      return o;
    },
    notRun: (step, why) => {
      // Every step got a "queued" outcome when the run started.
      const o = { ...sliceOf(root)?.responses[rk(path, step.id)], state: why } as StepOutcome;
      setOutcome(root, rk(path, step.id), o);
      opts.onStep?.(step, o);
      return o;
    },
    isCancelled: () => cancelled,
  }).finally(() => (over = true));
  stopSampler();
  runCancel.delete(runKey(root, path));
  void api.httpDropJar(jar).catch(() => undefined);

  const finishedAt = Date.now();
  updateSlice(root, (s) => ({
    runs: { ...s.runs, [path]: { ...s.runs[path], status, branches, finishedAt } },
    extracted: { ...s.extracted, [path]: { ...s.extracted[path], ...extra } },
  }));

  // History includes each step's trace summary, so wait for the log lines, but not for work
  // that goes on after them. It has this run's own traces: a send made meanwhile must not leak in.
  await Promise.all([...follows.values()].map((f) => f.matched));
  // All of them, because a later request can have replaced a token (`extra` has only the last one).
  const extracted = [...outcomes.values()].flatMap((o) => o.extracted);
  const hidden = hiddenValues(sliceOf(root)?.envs[env]?.secrets ?? {}, extracted);
  const final = steps.map((st) => {
    const o = outcomes.get(st.id);
    return o && { ...o, ...recordedTrace(follows.get(st.id), hidden) };
  });
  const { file, rec } = await saveHistory(
    root,
    path,
    { ...doc, steps: mapSteps(doc.steps, (s) => sentAs.get(s.id) ?? s) },
    runId,
    env,
    startedAt,
    finishedAt,
    status,
    final,
    branches,
    hidden,
    replay?.runId,
  );
  // The flow may be running again by now. The history panel must still hear of this run's file.
  const saved = () => updateSlice(root, (s) => ({ runs: { ...s.runs, [path]: { ...s.runs[path], historySavedAt: Date.now() } } }));
  saved();
  // Spans that come later are added to the saved run as each request's journey ends.
  for (const st of rec.steps) {
    const f = follows.get(st.id);
    void f?.ended.then(async () => {
      const { hops, journey } = recordedTrace(f, hidden);
      if (JSON.stringify([hops, journey]) === JSON.stringify([st.hops, st.journey])) return;
      Object.assign(st, { hops, journey });
      if (await updateHistory(root, file, rec)) saved();
    });
  }
  const journeys = rec.steps.flatMap(({ id, name }) => {
    const f = follows.get(id);
    return f
      ? [
          {
            step: name,
            lines: () => journeyLines(f, hidden),
            failed: () => failedBehind(name, f, hidden),
            stopped: () => f.state === "stopped",
            ended: f.ended,
          },
        ]
      : [];
  });
  return { record: rec, journeys };
}

/** Runs the flow as it was saved in `rec`, with the current environment. */
export function replayRun(path: string, rec: RunRecord) {
  return runFlow(path, { replay: rec });
}

export function cancelRun(path: string) {
  runCancel.get(runKey(get().root ?? "", path))?.();
}

const runKey = (root: string, path: string) => `${root}\u0000${path}`;

/* ---------- run history (§2: .auxin/runs/<flow>/, last 30) ---------- */

export interface RecordedMessage {
  headers: [string, string][];
  /** Redacted and capped (engine `redactBody`). */
  body?: string;
  truncated?: boolean;
}

/** One step of a journey, as kept: none of the attributes, prompts or values its spans had. */
export interface JourneyLine {
  service: string;
  kind: JourneyKind;
  /** With the count of a repeated command. */
  text: string;
  /** null when it hadn't finished. */
  ms: number | null;
  ok: boolean;
}

/** A message a request led to, whose handling failed in the end or was still going on. The error isn't in there: it can hold values. */
export interface FailedWork {
  /** The request. */
  step: string;
  service: string;
  /** As in its journey line. */
  text: string;
  state: "failed" | "unfinished";
}

export interface RunRecord {
  version: 1 | 2;
  flow: string;
  runId: string;
  /** The run this one replayed. */
  replayOf?: string;
  env: string;
  startedAt: string;
  finishedAt: string;
  status: FlowRunState["status"];
  /** The flow file as it was when the run started; what Replay runs. Version 2 records only. */
  snapshot?: unknown;
  branches?: Record<string, "then" | "else">;
  steps: {
    id: string;
    name: string;
    method: string;
    url: string;
    state: StepState;
    status?: number;
    ms?: number;
    tries?: number;
    attempts?: number;
    error?: string;
    checks: CheckResult[];
    extracted: string[];
    hops: { alias: string; ms: number; ok: boolean }[];
    /** What its spans say happened, at most `JOURNEY_LIMIT` steps. None without spans, and in older records. */
    journey?: JourneyLine[];
    request?: RecordedMessage;
    response?: RecordedMessage & { status: number };
  }[];
}

const KEEP_RUNS = 30;
export const JOURNEY_LIMIT = 500;

/** The work a request started that hasn't ended well so far. What a worker did meanwhile for other requests isn't this one's. */
function failedBehind(step: string, { spans, traceId = "" }: Follow, hidden: string[]): FailedWork[] {
  return failedWork(buildJourney(ownSpans(spans, traceId), [traceId])).map(({ service, text, state }) => ({
    step,
    service: redactText(service, hidden),
    text: redactText(text, hidden),
    state: state === "error" ? "failed" : "unfinished",
  }));
}

/** What a request led to so far, a line for each step. `hidden` can be in a cache key or in the path of a request. */
function journeyLines(f: Follow, hidden: string[]): JourneyLine[] {
  return journeyOf(f).map(({ service, kind, text, count, startMs, endMs, state }) => ({
    service,
    kind,
    text: redactText(count > 1 ? `${text} × ${count}` : text, hidden),
    ms: endMs === null ? null : Math.round(endMs - startMs),
    ok: state !== "error",
  }));
}

/** What a run keeps of a request's trace so far. */
function recordedTrace(f: Follow | undefined, hidden: string[]): Pick<RunRecord["steps"][number], "hops" | "journey"> {
  const journey = f ? journeyLines(f, hidden).slice(0, JOURNEY_LIMIT) : [];
  return {
    hops: (f?.trace?.hops ?? f?.hops ?? []).map((h) => ({ alias: h.alias, ms: h.ms, ok: h.ok })),
    journey: journey.length ? journey : undefined,
  };
}

const recordText = (rec: RunRecord) => JSON.stringify(rec, null, 2) + "\n";
const runsDir = (path: string) => `runs/${slugify(path.replace(/^flows\//, "").replace(/\.flow\.json$/, ""))}`;

/** What a check read, if that can be kept or sent on: a value from the response can be a token. */
export const harmlessGot = (c: CheckResult) => (/^(status|time)\b/.test(c.label) ? c.got : "");

/**
 * `doc` is the flow the run used, so a mid-run edit can't misalign outcomes;
 * `outcomes` follows `allSteps(doc.steps)`. Requests and responses are kept
 * redacted: the `hidden` values and token-like JSON fields don't show, and each
 * body is capped.
 * Returns the record and where it was written, for spans that come later.
 */
async function saveHistory(
  root: string,
  path: string,
  doc: FlowDoc,
  runId: string,
  env: string,
  startedAt: number,
  finishedAt: number,
  status: FlowRunState["status"],
  outcomes: ((StepOutcome & ReturnType<typeof recordedTrace>) | undefined)[],
  branches: Record<string, "then" | "else">,
  hidden: string[],
  replayOf?: string,
) {
  const rec: RunRecord = {
    version: 2,
    flow: doc.name,
    runId,
    ...(replayOf ? { replayOf } : {}),
    env,
    startedAt: new Date(startedAt).toISOString(),
    // When the last step finished, not when the traces were collected after it.
    finishedAt: new Date(finishedAt).toISOString(),
    status,
    snapshot: JSON.parse(serializeFlow(doc).text),
    branches,
    steps: allSteps(doc.steps).map((st, i) => {
      const o = outcomes[i];
      const reqBody = o?.res || o?.state === "error" ? redactBody(o?.body ?? requestBodyText(st), hidden) : undefined;
      const resBody = redactBody(o?.res?.bodyText, hidden);
      return {
        id: st.id,
        name: st.name,
        method: st.method,
        url: redactText(o?.url ?? st.url, hidden),
        state: o?.state ?? "skipped",
        status: o?.res?.status,
        ms: o?.res?.totalMs,
        tries: o?.tries,
        attempts: o?.attempts,
        error: o?.error && redactText(o.error, hidden),
        // Only status/time readings are kept; other "got" values can be tokens.
        checks: (o?.checks ?? []).map((c) => ({ label: c.label, ok: c.ok, got: harmlessGot(c) })),
        // Names only: values can be tokens returned by a login call.
        extracted: (o?.extracted ?? []).map((e) => e.key),
        hops: o?.hops ?? [],
        journey: o?.journey,
        ...(o && o.state !== "queued" && o.state !== "skipped" && o.state !== "cancelled"
          ? { request: { headers: redactHeaders(o.headers, hidden), ...(reqBody ? { body: reqBody.body, truncated: reqBody.truncated } : {}) } }
          : {}),
        ...(o?.res
          ? {
              response: {
                status: o.res.status,
                headers: redactHeaders(o.res.headers, hidden),
                ...(resBody ? { body: resBody.body, truncated: resBody.truncated || o.res.truncated } : {}),
              },
            }
          : {}),
      };
    }),
  };
  const dir = runsDir(path);
  const file = { dir, name: `${rec.startedAt.replace(/[:.]/g, "-")}.json` };
  await oneAtATime(async () => {
    await writeTo(root, `${dir}/${file.name}`, recordText(rec));
    try {
      const names = (await api.auxinListDir(root, dir)).filter((n) => n.endsWith(".json")).sort();
      for (const old of names.slice(0, Math.max(0, names.length - KEEP_RUNS))) await api.auxinDelete(root, `${dir}/${old}`);
    } catch {
      /* pruning is best-effort */
    }
  });
  return { file, rec };
}

/** Writes a saved run again, unless its file has been pruned or deleted since. Returns whether it did. */
function updateHistory(root: string, { dir, name }: { dir: string; name: string }, rec: RunRecord): Promise<boolean> {
  return oneAtATime(async () => {
    const names = await api.auxinListDir(root, dir).catch((): string[] => []);
    if (!names.includes(name)) return false;
    await writeTo(root, `${dir}/${name}`, recordText(rec));
    return true;
  });
}

let historyJob: Promise<unknown> = Promise.resolve();
/** Run files are written and pruned in turn, so a late update can't bring back a file another run is pruning. */
function oneAtATime<T>(job: () => Promise<T>): Promise<T> {
  const p = historyJob.then(job);
  historyJob = p.catch(() => undefined);
  return p;
}

export async function loadHistory(path: string): Promise<RunRecord[]> {
  const root = get().root;
  if (!root) return [];
  const dir = runsDir(path);
  try {
    const names = (await api.auxinListDir(root, dir))
      .filter((n) => n.endsWith(".json"))
      .sort()
      .reverse();
    const recs = await Promise.all(
      names.map((n) =>
        api
          .auxinRead(root, `${dir}/${n}`)
          .then((t) => JSON.parse(t) as RunRecord)
          .catch(() => null),
      ),
    );
    return recs.filter((r): r is RunRecord => !!r);
  } catch {
    return [];
  }
}

/** The request body as written in the flow (variables unresolved, so no secret values). */
function requestBodyText(st: FlowStep): string | undefined {
  if (st.body.kind === "json" || st.body.kind === "text") return st.body.text;
  if (st.body.kind === "form") return st.body.form.map((f) => `${f.key}=${f.value}`).join("&");
  if (st.body.kind === "file") return `@${st.body.file}`;
  return undefined;
}

/* ---------- connection sampling during runs (§4.4) ---------- */

function startConnectionSampler(path: string, root: string): () => void {
  const doc = get().flows[path];
  if (!doc || doc.services.length < 2) return () => undefined;
  let stopped = false;
  const seen = new Set<string>();
  const tick = async () => {
    while (!stopped) {
      const s = useStore.getState();
      const groups: [string, number][] = [];
      const portOwner: Record<number, string> = {};
      const all = selectServices(s);
      // Hints first, then live ports, so a running service always owns its port.
      for (const f of doc.services) {
        const hint = all.find((x) => x.id === serviceIdFor(f.ref))?.portHint;
        if (hint) portOwner[hint] = f.alias;
      }
      for (const f of doc.services) {
        const rt = s.runtime[serviceIdFor(f.ref)];
        if (rt?.pid) groups.push([f.alias, rt.pid]);
        if (rt?.port) portOwner[rt.port] = f.alias;
      }
      if (groups.length) {
        try {
          const pairs = await api.sampleConnections(groups, portOwner);
          const fresh = pairs.filter(([a, b]) => !seen.has(`${a}→${b}`));
          fresh.forEach(([a, b]) => seen.add(`${a}→${b}`));
          // Connections are only meaningful for the services of the open workspace.
          observe(root, doc, fresh, "connection", (from, to) => `${from} held a TCP connection to ${to}'s port during a run`);
        } catch {
          stopped = true; // sampling is optional; never break a run over it
        }
      }
      await sleep(250);
    }
  };
  void tick();
  return () => (stopped = true);
}
